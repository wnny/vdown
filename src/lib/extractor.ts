import crypto from 'node:crypto';
import * as cheerio from 'cheerio';
import type { EmbedItem, ExtractResponse, VideoFormat, VideoItem, VideoSource } from './types';
import {
  DEFAULT_USER_AGENT,
  assertSafeRemoteUrl,
  sanitizeFilename,
} from './url-safety';

const DIRECT_VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'mov', 'm4v', 'ogv', 'mkv', 'm3u8']);

const VIDEO_EXT_REGEX =
  /(?:https?:\/\/|\/\/|\/)[^\s"'<>\\()]+?\.(?:mp4|webm|mov|m4v|ogv|m3u8)(?:\?[^\s"'<>\\()]*)?/gi;

const REQUEST_TIMEOUT_MS = 12000;
const HEAD_TIMEOUT_MS = 4500;
const MAX_HTML_BYTES = 5 * 1024 * 1024; // 5 MB
const MAX_PROBE_COUNT = 10;

interface CandidateVideo {
  url: string;
  title?: string | null;
  mimeType?: string | null;
  source: VideoSource;
  width?: number | null;
  height?: number | null;
  bandwidth?: number | null;
  durationSeconds?: number | null;
  poster?: string | null;
  parentPlaylistUrl?: string;
}

function makeId(url: string): string {
  return crypto.createHash('sha1').update(url).digest('hex').slice(0, 12);
}

function detectFormatFromUrlOrMime(url: string, mimeType?: string | null): VideoFormat {
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    const extMatch = pathname.match(/\.([a-z0-9]+)$/);
    if (extMatch) {
      const ext = extMatch[1];
      if (DIRECT_VIDEO_EXTENSIONS.has(ext)) {
        return ext as VideoFormat;
      }
    }
  } catch {
    // ignore invalid URL
  }

  if (mimeType) {
    const lower = mimeType.toLowerCase();
    if (lower.includes('mpegurl') || lower.includes('m3u8')) return 'm3u8';
    if (lower.includes('mp4')) return 'mp4';
    if (lower.includes('webm')) return 'webm';
    if (lower.includes('quicktime')) return 'mov';
    if (lower.includes('ogg')) return 'ogv';
    if (lower.includes('matroska')) return 'mkv';
  }

  return 'unknown';
}

function extractFilenameFromUrl(url: string, fallbackTitle: string, format: VideoFormat): string {
  try {
    const pathname = new URL(url).pathname;
    const rawSegment = pathname.split('/').filter(Boolean).pop();
    if (rawSegment) {
      const decoded = decodeURIComponent(rawSegment);
      if (/\.(mp4|webm|mov|m4v|ogv|mkv|m3u8)$/i.test(decoded)) {
        return sanitizeFilename(decoded, format === 'm3u8' ? 'm3u8' : format === 'unknown' ? 'mp4' : format);
      }
    }
  } catch {
    // ignore
  }
  const ext = format === 'unknown' ? 'mp4' : format;
  return sanitizeFilename(fallbackTitle || 'video', ext);
}

function resolveUrl(raw: string | undefined | null, baseUrl: string): string | null {
  if (!raw) return null;
  const cleaned = raw
    .trim()
    .replace(/&amp;/g, '&')
    .replace(/\\u002F/gi, '/')
    .replace(/\\u0026/gi, '&')
    .replace(/\\\//g, '/');
  if (!cleaned || cleaned.startsWith('data:') || cleaned.startsWith('blob:') || cleaned.startsWith('javascript:')) {
    return null;
  }
  try {
    const resolved = new URL(cleaned, baseUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
      return null;
    }
    return resolved.toString();
  } catch {
    return null;
  }
}

function parseIsoDuration(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const match = raw.match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/i);
  if (!match) return null;
  const days = Number(match[1] || 0);
  const hours = Number(match[2] || 0);
  const minutes = Number(match[3] || 0);
  const seconds = Number(match[4] || 0);
  const total = days * 86400 + hours * 3600 + minutes * 60 + seconds;
  return total > 0 ? total : null;
}

function formatResolutionLabel(width: number | null, height: number | null): string | null {
  if (height && height > 0) return `${height}p`;
  if (width && width > 0) return `${width}w`;
  return null;
}

function isLikelyVideoAsset(url: string, mimeType?: string | null): boolean {
  const lowerUrl = url.toLowerCase();
  if (
    lowerUrl.endsWith('.jpg') ||
    lowerUrl.endsWith('.jpeg') ||
    lowerUrl.endsWith('.png') ||
    lowerUrl.endsWith('.gif') ||
    lowerUrl.endsWith('.webp') ||
    lowerUrl.endsWith('.svg') ||
    lowerUrl.endsWith('.css') ||
    lowerUrl.endsWith('.js')
  ) {
    return false;
  }
  const format = detectFormatFromUrlOrMime(url, mimeType);
  if (format !== 'unknown') return true;
  if (mimeType && mimeType.toLowerCase().startsWith('video/')) return true;
  return false;
}

function detectEmbedProvider(iframeUrl: string): { provider: string; note: string } | null {
  try {
    const host = new URL(iframeUrl).hostname.toLowerCase();
    if (host.includes('youtube.com') || host.includes('youtube-nocookie.com') || host.includes('youtu.be')) {
      return {
        provider: 'YouTube',
        note: 'YouTube 임베드 영상은 서버리스 환경에서 직접 추출할 수 없습니다.',
      };
    }
    if (host.includes('vimeo.com')) {
      return {
        provider: 'Vimeo',
        note: 'Vimeo 임베드 플레이어는 플랫폼 보호 정책으로 직접 파일 추출이 제한될 수 있습니다.',
      };
    }
    if (host.includes('dailymotion.com')) {
      return {
        provider: 'Dailymotion',
        note: 'Dailymotion 임베드 플레이어는 직접 파일 추출이 제한될 수 있습니다.',
      };
    }
    if (host.includes('tiktok.com')) {
      return {
        provider: 'TikTok',
        note: 'TikTok 임베드 영상은 서버리스 환경에서 직접 추출할 수 없습니다.',
      };
    }
    if (host.includes('twitch.tv')) {
      return {
        provider: 'Twitch',
        note: 'Twitch 임베드 영상은 DRM/토큰 보호로 직접 추출이 제한됩니다.',
      };
    }
    if (host.includes('naver.com') && iframeUrl.includes('video')) {
      return {
        provider: 'Naver Video',
        note: '네이버 임베드 동영상은 보호 정책으로 직접 추출이 제한될 수 있습니다.',
      };
    }
    if (host.includes('tv.kakao.com')) {
      return {
        provider: 'KakaoTV',
        note: 'KakaoTV 임베드 동영상은 직접 추출이 제한될 수 있습니다.',
      };
    }
  } catch {
    return null;
  }
  return null;
}

function walkJsonForVideos(node: unknown, baseUrl: string, out: CandidateVideo[], pageTitle: string): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) {
      walkJsonForVideos(item, baseUrl, out, pageTitle);
    }
    return;
  }

  const record = node as Record<string, unknown>;
  const typeVal = record['@type'];
  const types = Array.isArray(typeVal) ? typeVal : [typeVal];
  const isVideoObject = types.some((t) => typeof t === 'string' && t.toLowerCase() === 'videoobject');

  if (isVideoObject) {
    const contentUrl = resolveUrl(typeof record.contentUrl === 'string' ? record.contentUrl : null, baseUrl);
    if (contentUrl) {
      const thumb = Array.isArray(record.thumbnailUrl)
        ? resolveUrl(String(record.thumbnailUrl[0] ?? ''), baseUrl)
        : resolveUrl(typeof record.thumbnailUrl === 'string' ? record.thumbnailUrl : null, baseUrl);
      out.push({
        url: contentUrl,
        title: typeof record.name === 'string' ? record.name : pageTitle,
        mimeType: typeof record.encodingFormat === 'string' ? record.encodingFormat : null,
        source: 'json-ld',
        durationSeconds: parseIsoDuration(record.duration),
        poster: thumb,
      });
    }
  }

  for (const val of Object.values(record)) {
    if (val && typeof val === 'object') {
      walkJsonForVideos(val, baseUrl, out, pageTitle);
    }
  }
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
      redirect: 'follow',
    });
  } finally {
    clearTimeout(timer);
  }
}

async function parseHlsMasterPlaylist(
  playlistUrl: string,
  referer: string,
  basePoster: string | null,
  baseTitle: string
): Promise<CandidateVideo[]> {
  try {
    await assertSafeRemoteUrl(playlistUrl);
    const res = await fetchWithTimeout(
      playlistUrl,
      {
        headers: {
          'User-Agent': DEFAULT_USER_AGENT,
          Referer: referer,
          Accept: 'application/vnd.apple.mpegurl, application/x-mpegURL, text/plain, */*',
        },
      },
      HEAD_TIMEOUT_MS
    );
    if (!res.ok) return [];
    const text = await res.text();
    if (!text.includes('#EXTM3U') || !text.includes('#EXT-X-STREAM-INF')) {
      return [];
    }

    const lines = text.split(/\r?\n/).map((line) => line.trim());
    const variants: CandidateVideo[] = [];

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;
      const attrs = line.slice('#EXT-X-STREAM-INF:'.length);
      const nextLine = lines.slice(i + 1).find((l) => l && !l.startsWith('#'));
      if (!nextLine) continue;

      const variantUrl = resolveUrl(nextLine, playlistUrl);
      if (!variantUrl) continue;

      const resMatch = attrs.match(/RESOLUTION=(\d+)x(\d+)/i);
      const bwMatch = attrs.match(/BANDWIDTH=(\d+)/i);
      const width = resMatch ? Number(resMatch[1]) : null;
      const height = resMatch ? Number(resMatch[2]) : null;
      const bandwidth = bwMatch ? Number(bwMatch[1]) : null;

      variants.push({
        url: variantUrl,
        title: height ? `${baseTitle} (${height}p)` : baseTitle,
        mimeType: 'application/vnd.apple.mpegurl',
        source: 'hls-variant',
        width,
        height,
        bandwidth,
        poster: basePoster,
        parentPlaylistUrl: playlistUrl,
      });
    }

    return variants.sort((a, b) => (b.height || 0) - (a.height || 0) || (b.bandwidth || 0) - (a.bandwidth || 0));
  } catch {
    return [];
  }
}

async function probeMediaMetadata(
  url: string,
  referer: string
): Promise<{ sizeBytes: number | null; mimeType: string | null; ok: boolean }> {
  try {
    await assertSafeRemoteUrl(url);
    const headRes = await fetchWithTimeout(
      url,
      {
        method: 'HEAD',
        headers: {
          'User-Agent': DEFAULT_USER_AGENT,
          Referer: referer,
        },
      },
      HEAD_TIMEOUT_MS
    );

    if (headRes.ok) {
      const lenHeader = headRes.headers.get('content-length');
      const sizeBytes = lenHeader ? Number(lenHeader) : null;
      const mimeType = headRes.headers.get('content-type');
      return {
        sizeBytes: sizeBytes && Number.isFinite(sizeBytes) && sizeBytes > 0 ? sizeBytes : null,
        mimeType: mimeType ? mimeType.split(';')[0].trim() : null,
        ok: true,
      };
    }

    // Some CDNs reject HEAD (403/405); try 1-byte Range GET
    if (headRes.status === 405 || headRes.status === 403 || headRes.status === 400) {
      const rangeRes = await fetchWithTimeout(
        url,
        {
          method: 'GET',
          headers: {
            'User-Agent': DEFAULT_USER_AGENT,
            Referer: referer,
            Range: 'bytes=0-0',
          },
        },
        HEAD_TIMEOUT_MS
      );
      if (rangeRes.ok || rangeRes.status === 206) {
        const contentRange = rangeRes.headers.get('content-range');
        const totalMatch = contentRange?.match(/\/(\d+)$/);
        const lenHeader = rangeRes.headers.get('content-length');
        const sizeBytes = totalMatch ? Number(totalMatch[1]) : lenHeader ? Number(lenHeader) : null;
        const mimeType = rangeRes.headers.get('content-type');
        await rangeRes.body?.cancel().catch(() => undefined);
        return {
          sizeBytes: sizeBytes && Number.isFinite(sizeBytes) && sizeBytes > 0 ? sizeBytes : null,
          mimeType: mimeType ? mimeType.split(';')[0].trim() : null,
          ok: true,
        };
      }
      return { sizeBytes: null, mimeType: null, ok: false };
    }

    return { sizeBytes: null, mimeType: null, ok: headRes.status !== 404 && headRes.status !== 410 };
  } catch {
    return { sizeBytes: null, mimeType: null, ok: true }; // keep candidate even if probe timed out
  }
}

function isBotChallengeResponse(response: Response, bodyPreview?: string): boolean {
  const cfMitigated = response.headers.get('cf-mitigated')?.toLowerCase();
  if (cfMitigated === 'challenge') return true;
  if (!bodyPreview) return false;
  return /cf-browser-verification|challenges\.cloudflare\.com|__cf_chl_|just a moment\.\.\.|attention required!\s*\|\s*cloudflare|g-recaptcha|hcaptcha/i.test(
    bodyPreview
  );
}

export async function extractVideosFromUrl(
  rawUrl: string,
  referer?: string
): Promise<ExtractResponse> {
  const safeUrl = await assertSafeRemoteUrl(rawUrl);
  safeUrl.hash = '';
  const pageUrl = safeUrl.toString();
  const warnings: string[] = [];

  const requestHeaders: Record<string, string> = {
    'User-Agent': DEFAULT_USER_AGENT,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,video/*,*/*;q=0.8',
    'Accept-Language': 'ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7',
  };

  let effectiveReferer: string | undefined;
  if (referer && referer.trim()) {
    try {
      const refUrl = new URL(
        /^https?:\/\//i.test(referer.trim()) ? referer.trim() : `https://${referer.trim()}`
      );
      if (refUrl.protocol === 'http:' || refUrl.protocol === 'https:') {
        effectiveReferer = refUrl.toString();
        requestHeaders.Referer = refUrl.toString();
        requestHeaders.Origin = refUrl.origin;
      }
    } catch {
      // ignore invalid referer
    }
  }

  const response = await fetchWithTimeout(
    pageUrl,
    {
      method: 'GET',
      headers: requestHeaders,
    },
    REQUEST_TIMEOUT_MS
  );

  if (isBotChallengeResponse(response)) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(
      '이 웹사이트는 봇 차단 보안 확인(Cloudflare 등)을 요구하여 서버에서 자동으로 분석할 수 없습니다. 브라우저에서 직접 접근한 뒤 개발자 도구(Network 탭)에서 확인한 .m3u8 또는 .mp4 주소를 입력해 보세요.'
    );
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 403) {
      throw new Error(
        effectiveReferer
          ? '원본 서버가 요청을 거부했습니다 (HTTP 403). 해당 CDN이 서버 IP, 서명 토큰 또는 브라우저 쿠키를 요구할 수 있습니다.'
          : '웹사이트에 접근할 수 없습니다 (HTTP 403). 직접 미디어 주소(.m3u8/.mp4)인 경우 원본 페이지의 Referer가 필요할 수 있으니 북마클릿 또는 HTML 붙여넣기 모드를 이용해 보세요.'
      );
    }
    throw new Error(`웹사이트에 접근할 수 없습니다 (HTTP ${response.status}).`);
  }

  const finalUrl = response.url || pageUrl;
  await assertSafeRemoteUrl(finalUrl);

  const rawContentType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();

  // Case 1: User directly entered a video file URL
  if (rawContentType.startsWith('video/') || detectFormatFromUrlOrMime(finalUrl, rawContentType) !== 'unknown') {
    const format = detectFormatFromUrlOrMime(finalUrl, rawContentType);
    const isHls = format === 'm3u8';
    const lenHeader = response.headers.get('content-length');
    const sizeBytes = lenHeader ? Number(lenHeader) : null;
    await response.body?.cancel().catch(() => undefined);

    const parsed = new URL(finalUrl);
    const baseTitle = decodeURIComponent(parsed.pathname.split('/').pop() || parsed.hostname);
    const candidates: CandidateVideo[] = [];

    if (isHls) {
      const variants = await parseHlsMasterPlaylist(
        finalUrl,
        effectiveReferer || parsed.origin,
        null,
        baseTitle
      );
      if (variants.length > 0) {
        candidates.push(...variants);
      }
    }

    if (candidates.length === 0) {
      candidates.push({
        url: finalUrl,
        title: baseTitle,
        mimeType: rawContentType || null,
        source: 'direct',
      });
    }

    const videos: VideoItem[] = candidates.map((c) => {
      const fmt = detectFormatFromUrlOrMime(c.url, c.mimeType);
      return {
        id: makeId(c.url),
        url: c.url,
        title: c.title || baseTitle,
        filename: extractFilenameFromUrl(c.url, c.title || baseTitle, fmt),
        format: fmt,
        mimeType: c.mimeType || rawContentType || null,
        source: c.source,
        isHls: fmt === 'm3u8',
        width: c.width ?? null,
        height: c.height ?? null,
        resolutionLabel: formatResolutionLabel(c.width ?? null, c.height ?? null),
        bandwidth: c.bandwidth ?? null,
        sizeBytes: fmt === 'm3u8' ? null : sizeBytes && Number.isFinite(sizeBytes) ? sizeBytes : null,
        durationSeconds: null,
        poster: null,
        parentPlaylistUrl: c.parentPlaylistUrl,
      };
    });

    return {
      pageUrl: finalUrl,
      pageTitle: baseTitle,
      siteName: parsed.hostname,
      favicon: `${parsed.origin}/favicon.ico`,
      thumbnail: null,
      videos,
      embeds: [],
      warnings,
      scannedAt: new Date().toISOString(),
    };
  }

  // Case 2: HTML document
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  if (reader) {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > MAX_HTML_BYTES) {
          warnings.push('페이지 크기가 커서 앞부분 5MB만 분석했습니다.');
          chunks.push(value.subarray(0, value.byteLength - (totalBytes - MAX_HTML_BYTES)));
          await reader.cancel().catch(() => undefined);
          break;
        }
        chunks.push(value);
      }
    }
  }

  const decoder = new TextDecoder('utf-8', { fatal: false });
  const html = decoder.decode(Buffer.concat(chunks));

  if (isBotChallengeResponse(response, html.slice(0, 10_000))) {
    throw new Error(
      '이 웹사이트는 봇 차단 보안 확인(Cloudflare 등)을 요구하여 서버에서 자동으로 분석할 수 없습니다. 브라우저에서 직접 접근한 뒤 개발자 도구(Network 탭)에서 확인한 .m3u8 또는 .mp4 주소를 입력해 보세요.'
    );
  }

  return extractVideosFromHtml(html, finalUrl, warnings);
}

export async function extractVideosFromHtml(
  html: string,
  baseUrl?: string,
  initialWarnings: string[] = []
): Promise<ExtractResponse> {
  const warnings = [...initialWarnings];
  const fallbackOrigin = 'https://example.invalid';
  let finalUrl = fallbackOrigin;
  let parsedFinal: URL | null = null;

  if (baseUrl && baseUrl.trim()) {
    try {
      const normalized = new URL(
        /^https?:\/\//i.test(baseUrl.trim()) ? baseUrl.trim() : `https://${baseUrl.trim()}`
      );
      if (normalized.protocol === 'http:' || normalized.protocol === 'https:') {
        normalized.hash = '';
        finalUrl = normalized.toString();
        parsedFinal = normalized;
      }
    } catch {
      warnings.push('기준 URL 형식이 올바르지 않아 절대 경로 동영상만 추출합니다.');
    }
  }

  const $ = cheerio.load(html);

  const baseHref = $('base[href]').first().attr('href');
  const effectiveBaseUrl = resolveUrl(baseHref, finalUrl) || finalUrl;

  const pageTitle =
    $('meta[property="og:title"]').attr('content')?.trim() ||
    $('title').first().text().trim() ||
    parsedFinal?.hostname ||
    '붙여넣은 HTML 분석 결과';

  const siteName =
    $('meta[property="og:site_name"]').attr('content')?.trim() ||
    parsedFinal?.hostname ||
    'HTML 소스';

  const pageThumbnail =
    resolveUrl($('meta[property="og:image"]').attr('content'), effectiveBaseUrl) ||
    resolveUrl($('meta[name="twitter:image"]').attr('content'), effectiveBaseUrl) ||
    null;

  const favicon =
    resolveUrl($('link[rel="icon"]').attr('href'), effectiveBaseUrl) ||
    resolveUrl($('link[rel="shortcut icon"]').attr('href'), effectiveBaseUrl) ||
    (parsedFinal ? `${parsedFinal.origin}/favicon.ico` : null);

  const candidates: CandidateVideo[] = [];
  const embeds: EmbedItem[] = [];
  const seenEmbedUrls = new Set<string>();

  // 1) <video> and <source>
  $('video').each((idx, el) => {
    const $video = $(el);
    const poster = resolveUrl($video.attr('poster'), effectiveBaseUrl) || pageThumbnail;
    const label =
      $video.attr('title') ||
      $video.attr('aria-label') ||
      (idx === 0 ? pageTitle : `${pageTitle} #${idx + 1}`);
    const width = Number($video.attr('width')) || null;
    const height = Number($video.attr('height')) || null;

    const directSrc = resolveUrl($video.attr('src') || $video.attr('data-src'), effectiveBaseUrl);
    if (directSrc) {
      candidates.push({
        url: directSrc,
        title: label,
        source: 'video-tag',
        width,
        height,
        poster,
      });
    }

    $video.find('source').each((_, sourceEl) => {
      const $src = $(sourceEl);
      const srcUrl = resolveUrl($src.attr('src') || $src.attr('data-src'), effectiveBaseUrl);
      if (srcUrl) {
        candidates.push({
          url: srcUrl,
          title: label,
          mimeType: $src.attr('type') || null,
          source: 'video-tag',
          width,
          height,
          poster,
        });
      }
    });
  });

  // Standalone <source> tags outside <video>
  $('source').each((_, el) => {
    if ($(el).parents('video').length > 0) return;
    const type = $(el).attr('type') || null;
    const srcUrl = resolveUrl($(el).attr('src') || $(el).attr('data-src'), effectiveBaseUrl);
    if (srcUrl && isLikelyVideoAsset(srcUrl, type)) {
      candidates.push({
        url: srcUrl,
        title: pageTitle,
        mimeType: type,
        source: 'video-tag',
        poster: pageThumbnail,
      });
    }
  });

  // 2) OpenGraph meta tags
  const ogWidth = Number($('meta[property="og:video:width"]').attr('content')) || null;
  const ogHeight = Number($('meta[property="og:video:height"]').attr('content')) || null;
  const ogType = $('meta[property="og:video:type"]').attr('content') || null;

  $('meta[property="og:video"], meta[property="og:video:url"], meta[property="og:video:secure_url"]').each(
    (_, el) => {
      const content = $(el).attr('content');
      const url = resolveUrl(content, effectiveBaseUrl);
      if (!url) return;
      if (isLikelyVideoAsset(url, ogType)) {
        candidates.push({
          url,
          title: pageTitle,
          mimeType: ogType,
          source: 'opengraph',
          width: ogWidth,
          height: ogHeight,
          poster: pageThumbnail,
        });
      } else {
        const providerInfo = detectEmbedProvider(url);
        if (providerInfo && !seenEmbedUrls.has(url)) {
          seenEmbedUrls.add(url);
          embeds.push({ ...providerInfo, url, title: pageTitle });
        }
      }
    }
  );

  // 3) Twitter Card stream meta
  const twStream = resolveUrl($('meta[name="twitter:player:stream"]').attr('content'), effectiveBaseUrl);
  const twStreamType = $('meta[name="twitter:player:stream:content_type"]').attr('content') || null;
  if (twStream && isLikelyVideoAsset(twStream, twStreamType)) {
    candidates.push({
      url: twStream,
      title: pageTitle,
      mimeType: twStreamType,
      source: 'twitter-card',
      poster: pageThumbnail,
    });
  }

  // 4) Microdata itemprop="contentUrl"
  $('meta[itemprop="contentUrl"]').each((_, el) => {
    const url = resolveUrl($(el).attr('content'), effectiveBaseUrl);
    if (url && isLikelyVideoAsset(url)) {
      candidates.push({
        url,
        title: pageTitle,
        source: 'json-ld',
        poster: pageThumbnail,
      });
    }
  });

  // 5) JSON-LD VideoObject
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).text().trim();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      walkJsonForVideos(parsed, effectiveBaseUrl, candidates, pageTitle);
    } catch {
      // ignore malformed JSON-LD
    }
  });

  // 6) Direct download links <a href="...">
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href');
    const url = resolveUrl(href, effectiveBaseUrl);
    if (!url) return;
    if (isLikelyVideoAsset(url)) {
      const text = $(el).text().trim();
      candidates.push({
        url,
        title: text && text.length < 100 ? text : pageTitle,
        source: 'link',
        poster: pageThumbnail,
      });
    }
  });

  // 7) Inline <script> and raw text URL scanner (catches __NEXT_DATA__, hydration JSON, HLS manifests, pasted lists)
  $('script').each((_, el) => {
    const text = $(el).text();
    if (!text || text.length < 10) return;
    const unescaped = text.replace(/\\u002F/gi, '/').replace(/\\u0026/gi, '&').replace(/\\\//g, '/');
    const matches = unescaped.match(VIDEO_EXT_REGEX);
    if (!matches) return;
    for (const match of matches) {
      const url = resolveUrl(match, effectiveBaseUrl);
      if (url && !url.startsWith(fallbackOrigin) && isLikelyVideoAsset(url)) {
        candidates.push({
          url,
          title: pageTitle,
          source: 'script',
          poster: pageThumbnail,
        });
      }
    }
  });

  const rawUnescaped = html.replace(/\\u002F/gi, '/').replace(/\\u0026/gi, '&').replace(/\\\//g, '/');
  const rawMatches = rawUnescaped.match(VIDEO_EXT_REGEX);
  if (rawMatches) {
    for (const match of rawMatches) {
      const url = resolveUrl(match, effectiveBaseUrl);
      if (url && !url.startsWith(fallbackOrigin) && isLikelyVideoAsset(url)) {
        candidates.push({
          url,
          title: pageTitle,
          source: 'script',
          poster: pageThumbnail,
        });
      }
    }
  }

  // 8) Embedded <iframe> players
  $('iframe[src]').each((_, el) => {
    const src = resolveUrl($(el).attr('src'), effectiveBaseUrl);
    if (!src || seenEmbedUrls.has(src)) return;
    const providerInfo = detectEmbedProvider(src);
    if (providerInfo) {
      seenEmbedUrls.add(src);
      embeds.push({
        ...providerInfo,
        url: src,
        title: $(el).attr('title')?.trim() || null,
      });
    }
  });

  // Deduplicate candidates while preferring higher-signal sources
  const sourcePriority: Record<VideoSource, number> = {
    direct: 0,
    'hls-variant': 1,
    'video-tag': 2,
    'json-ld': 3,
    opengraph: 4,
    'twitter-card': 5,
    link: 6,
    script: 7,
  };

  const byUrl = new Map<string, CandidateVideo>();
  for (const cand of candidates) {
    const existing = byUrl.get(cand.url);
    if (!existing) {
      byUrl.set(cand.url, cand);
    } else if (sourcePriority[cand.source] < sourcePriority[existing.source]) {
      byUrl.set(cand.url, {
        ...existing,
        ...cand,
        poster: cand.poster || existing.poster,
        width: cand.width || existing.width,
        height: cand.height || existing.height,
        durationSeconds: cand.durationSeconds || existing.durationSeconds,
      });
    }
  }

  let deduped = Array.from(byUrl.values());

  // Expand HLS master playlists (up to 3) to expose resolution variants
  const hlsCandidates = deduped.filter((c) => detectFormatFromUrlOrMime(c.url, c.mimeType) === 'm3u8').slice(0, 3);
  if (hlsCandidates.length > 0) {
    const variantResults = await Promise.all(
      hlsCandidates.map((c) =>
        parseHlsMasterPlaylist(c.url, finalUrl, c.poster || pageThumbnail, c.title || pageTitle)
      )
    );
    for (const variants of variantResults) {
      for (const v of variants) {
        if (!byUrl.has(v.url)) {
          byUrl.set(v.url, v);
        }
      }
    }
    deduped = Array.from(byUrl.values());
  }

  // Sort: direct downloadable videos first, then HLS variants, then source priority
  deduped.sort((a, b) => {
    const aHls = detectFormatFromUrlOrMime(a.url, a.mimeType) === 'm3u8' ? 1 : 0;
    const bHls = detectFormatFromUrlOrMime(b.url, b.mimeType) === 'm3u8' ? 1 : 0;
    if (aHls !== bHls) return aHls - bHls;
    const pDiff = sourcePriority[a.source] - sourcePriority[b.source];
    if (pDiff !== 0) return pDiff;
    return (b.height || 0) - (a.height || 0);
  });

  // Cap total results and probe top direct video URLs for size/type
  const capped = deduped.slice(0, 30);
  const directToProbe = capped
    .filter((c) => detectFormatFromUrlOrMime(c.url, c.mimeType) !== 'm3u8')
    .slice(0, MAX_PROBE_COUNT);

  const probeMap = new Map<string, { sizeBytes: number | null; mimeType: string | null; ok: boolean }>();
  await Promise.all(
    directToProbe.map(async (cand) => {
      const info = await probeMediaMetadata(cand.url, finalUrl);
      probeMap.set(cand.url, info);
    })
  );

  const videos: VideoItem[] = [];
  for (const cand of capped) {
    const probe = probeMap.get(cand.url);
    if (probe && !probe.ok) continue; // skip 404/410 dead links

    const mimeType = probe?.mimeType || cand.mimeType || null;
    const format = detectFormatFromUrlOrMime(cand.url, mimeType);
    const isHls = format === 'm3u8';
    const title = cand.title || pageTitle;

    videos.push({
      id: makeId(cand.url),
      url: cand.url,
      title,
      filename: extractFilenameFromUrl(cand.url, title, format),
      format,
      mimeType,
      source: cand.source,
      isHls,
      width: cand.width ?? null,
      height: cand.height ?? null,
      resolutionLabel: formatResolutionLabel(cand.width ?? null, cand.height ?? null),
      bandwidth: cand.bandwidth ?? null,
      sizeBytes: isHls ? null : (probe?.sizeBytes ?? null),
      durationSeconds: cand.durationSeconds ?? null,
      poster: cand.poster || pageThumbnail,
      parentPlaylistUrl: cand.parentPlaylistUrl,
    });
  }

  return {
    pageUrl: finalUrl,
    pageTitle,
    siteName,
    favicon,
    thumbnail: pageThumbnail,
    videos,
    embeds,
    warnings,
    scannedAt: new Date().toISOString(),
  };
}

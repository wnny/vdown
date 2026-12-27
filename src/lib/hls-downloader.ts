export interface HlsProgress {
  completed: number;
  total: number;
  bytes: number;
  mode: 'direct' | 'proxy';
}

function buildProxyUrl(url: string, referer: string): string {
  const params = new URLSearchParams({ url, referer });
  return `/api/proxy?${params.toString()}`;
}

function resolveSegmentUrl(line: string, baseUrl: string): string {
  return new URL(line.trim(), baseUrl).toString();
}

export async function downloadHlsStream(options: {
  playlistUrl: string;
  referer: string;
  filename: string;
  signal?: AbortSignal;
  onProgress?: (progress: HlsProgress) => void;
}): Promise<{ filename: string; bytes: number; segmentCount: number; mode: 'direct' | 'proxy' }> {
  const { playlistUrl, referer, filename, signal, onProgress } = options;

  let mode: 'direct' | 'proxy' = 'direct';

  const smartFetch = async (url: string): Promise<Response> => {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    if (mode === 'direct') {
      try {
        const directRes = await fetch(url, { signal, mode: 'cors' });
        if (directRes.ok) {
          return directRes;
        }
        // If CDN requires Referer/Origin (e.g. 403/401), switch to proxy
        mode = 'proxy';
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          throw err;
        }
        // Likely CORS block or network restriction; switch to proxy for all remaining requests
        mode = 'proxy';
      }
    }

    return fetch(buildProxyUrl(url, referer), { signal });
  };

  const fetchText = async (url: string): Promise<string> => {
    const res = await smartFetch(url);
    if (!res.ok) {
      throw new Error(`플레이리스트를 가져올 수 없습니다 (HTTP ${res.status}).`);
    }
    return res.text();
  };

  let currentPlaylistUrl = playlistUrl;
  let playlistText = await fetchText(currentPlaylistUrl);

  if (!playlistText.includes('#EXTM3U')) {
    throw new Error('유효한 HLS(.m3u8) 플레이리스트가 아닙니다.');
  }

  // If this is a master playlist, pick the highest-bandwidth variant automatically
  if (playlistText.includes('#EXT-X-STREAM-INF')) {
    const lines = playlistText.split(/\r?\n/).map((l) => l.trim());
    let bestUrl: string | null = null;
    let bestBandwidth = -1;

    for (let i = 0; i < lines.length; i += 1) {
      if (!lines[i].startsWith('#EXT-X-STREAM-INF:')) continue;
      const bwMatch = lines[i].match(/BANDWIDTH=(\d+)/i);
      const bw = bwMatch ? Number(bwMatch[1]) : 0;
      const nextUri = lines.slice(i + 1).find((l) => l && !l.startsWith('#'));
      if (nextUri && bw >= bestBandwidth) {
        bestBandwidth = bw;
        bestUrl = resolveSegmentUrl(nextUri, currentPlaylistUrl);
      }
    }

    if (!bestUrl) {
      throw new Error('HLS 마스터 플레이리스트에서 스트림을 찾을 수 없습니다.');
    }

    currentPlaylistUrl = bestUrl;
    playlistText = await fetchText(currentPlaylistUrl);
  }

  // Check encryption
  if (/^#EXT-X-KEY:(?!.*METHOD=NONE)/im.test(playlistText)) {
    throw new Error('암호화된(DRM/AES-128) HLS 스트림은 브라우저에서 병합할 수 없습니다.');
  }

  const lines = playlistText.split(/\r?\n/).map((l) => l.trim());
  const segments: string[] = [];
  let initSegmentUrl: string | null = null;
  let isFmp4 = false;

  for (const line of lines) {
    if (!line) continue;
    if (line.startsWith('#EXT-X-MAP:')) {
      const uriMatch = line.match(/URI="([^"]+)"/i);
      if (uriMatch) {
        initSegmentUrl = resolveSegmentUrl(uriMatch[1], currentPlaylistUrl);
        isFmp4 = true;
      }
      continue;
    }
    if (line.startsWith('#')) continue;
    segments.push(resolveSegmentUrl(line, currentPlaylistUrl));
  }

  if (segments.length === 0) {
    throw new Error('다운로드할 HLS 세그먼트를 찾을 수 없습니다.');
  }

  const allUrls = initSegmentUrl ? [initSegmentUrl, ...segments] : segments;
  const buffers: ArrayBuffer[] = new Array(allUrls.length);
  let completed = 0;
  let totalBytes = 0;
  let nextIndex = 0;
  const concurrency = Math.min(4, allUrls.length);

  // Probe the first segment sequentially to decide direct vs proxy once
  // before launching concurrent workers.
  const firstRes = await smartFetch(allUrls[0]);
  if (!firstRes.ok) {
    throw new Error(`세그먼트 #1 다운로드 실패 (HTTP ${firstRes.status})`);
  }
  const firstBuf = await firstRes.arrayBuffer();
  buffers[0] = firstBuf;
  completed = 1;
  totalBytes = firstBuf.byteLength;
  nextIndex = 1;
  onProgress?.({ completed, total: allUrls.length, bytes: totalBytes, mode });

  async function worker() {
    while (true) {
      const idx = nextIndex;
      nextIndex += 1;
      if (idx >= allUrls.length) return;
      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      const res = await smartFetch(allUrls[idx]);
      if (!res.ok) {
        throw new Error(`세그먼트 #${idx + 1} 다운로드 실패 (HTTP ${res.status})`);
      }
      const buf = await res.arrayBuffer();
      buffers[idx] = buf;
      completed += 1;
      totalBytes += buf.byteLength;
      onProgress?.({ completed, total: allUrls.length, bytes: totalBytes, mode });
    }
  }

  if (allUrls.length > 1) {
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
  }

  const baseName = filename.replace(/\.(m3u8|ts|mp4)$/i, '') || 'video';
  const finalExt = isFmp4 ? 'mp4' : 'ts';
  const finalFilename = `${baseName}.${finalExt}`;
  const mimeType = isFmp4 ? 'video/mp4' : 'video/mp2t';

  const blob = new Blob(buffers, { type: mimeType });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = finalFilename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);

  return { filename: finalFilename, bytes: totalBytes, segmentCount: allUrls.length, mode };
}

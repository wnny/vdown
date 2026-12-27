export interface HlsProgress {
  completed: number;
  total: number;
  bytes: number;
  mode: 'direct' | 'proxy';
  stage: 'downloading' | 'remuxing';
  bytesPerSec: number;
  etaSeconds: number | null;
}

export interface LargeDownloadInfo {
  segmentCount: number;
  estimatedBytes: number | null;
  totalDurationSec: number | null;
}

export interface HlsDownloadResult {
  filename: string;
  bytes: number;
  segmentCount: number;
  mode: 'direct' | 'proxy';
  remuxedToMp4: boolean;
}

function buildProxyUrl(url: string, referer: string): string {
  const params = new URLSearchParams({ url, referer });
  return `/api/proxy?${params.toString()}`;
}

function resolveSegmentUrl(line: string, baseUrl: string): string {
  return new URL(line.trim(), baseUrl).toString();
}

function parseTotalDuration(lines: string[]): number | null {
  let total = 0;
  let found = false;
  for (const line of lines) {
    if (line.startsWith('#EXTINF:')) {
      const val = parseFloat(line.slice('#EXTINF:'.length));
      if (Number.isFinite(val) && val > 0) {
        total += val;
        found = true;
      }
    }
  }
  return found ? total : null;
}

async function transmuxTsToMp4(buffers: ArrayBuffer[]): Promise<Blob | null> {
  try {
    const muxModule = await import('mux.js');
    const mp4 = muxModule.mp4 ?? muxModule.default?.mp4;
    if (!mp4?.Transmuxer) return null;

    const transmuxer = new mp4.Transmuxer({
      keepOriginalTimestamps: false,
      remux: true,
    });

    const parts: BlobPart[] = [];
    let initAdded = false;

    transmuxer.on('data', (segment) => {
      if (!initAdded && segment.initSegment && segment.initSegment.byteLength > 0) {
        parts.push(new Uint8Array(segment.initSegment));
        initAdded = true;
      }
      if (segment.data && segment.data.byteLength > 0) {
        parts.push(new Uint8Array(segment.data));
      }
    });

    for (const buf of buffers) {
      transmuxer.push(new Uint8Array(buf));
    }
    transmuxer.flush();

    if (parts.length === 0) return null;
    return new Blob(parts, { type: 'video/mp4' });
  } catch {
    return null;
  }
}

export async function downloadHlsStream(options: {
  playlistUrl: string;
  referer: string;
  filename: string;
  bandwidth?: number | null;
  remuxToMp4?: boolean;
  directOnly?: boolean;
  signal?: AbortSignal;
  onProxyRequired?: () => Promise<boolean>;
  onLargeDownload?: (info: LargeDownloadInfo) => Promise<boolean>;
  onProgress?: (progress: HlsProgress) => void;
}): Promise<HlsDownloadResult> {
  const {
    playlistUrl,
    referer,
    filename,
    bandwidth = null,
    remuxToMp4 = true,
    directOnly = false,
    signal,
    onProxyRequired,
    onLargeDownload,
    onProgress,
  } = options;

  let mode: 'direct' | 'proxy' = 'direct';
  let proxyConfirmed = !directOnly;

  const switchToProxy = async (): Promise<void> => {
    if (mode === 'proxy') return;
    if (directOnly && !proxyConfirmed) {
      if (onProxyRequired) {
        const ok = await onProxyRequired();
        if (!ok) {
          throw new DOMException('Aborted', 'AbortError');
        }
        proxyConfirmed = true;
      } else {
        throw new Error(
          '직접 다운로드 전용 모드가 켜져 있어 프록시 폴백을 중단했습니다. 설정에서 프록시를 허용해 주세요.'
        );
      }
    }
    mode = 'proxy';
  };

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
        await switchToProxy();
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          throw err;
        }
        await switchToProxy();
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

  let selectedBandwidth = bandwidth;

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

    if (bestBandwidth > 0) {
      selectedBandwidth = bestBandwidth;
    }
    currentPlaylistUrl = bestUrl;
    playlistText = await fetchText(currentPlaylistUrl);
  }

  // Check encryption
  if (/^#EXT-X-KEY:(?!.*METHOD=NONE)/im.test(playlistText)) {
    throw new Error('암호화된(DRM/AES-128) HLS 스트림은 브라우저에서 병합할 수 없습니다.');
  }

  const lines = playlistText.split(/\r?\n/).map((l) => l.trim());
  const totalDurationSec = parseTotalDuration(lines);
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
  const startedAt = performance.now();

  // Probe the first segment sequentially to decide direct vs proxy and estimate total size
  const firstRes = await smartFetch(allUrls[0]);
  if (!firstRes.ok) {
    throw new Error(`세그먼트 #1 다운로드 실패 (HTTP ${firstRes.status})`);
  }
  const firstBuf = await firstRes.arrayBuffer();
  buffers[0] = firstBuf;

  const estimatedFromBandwidth =
    totalDurationSec && selectedBandwidth
      ? Math.round((totalDurationSec * selectedBandwidth) / 8)
      : null;
  const estimatedFromFirstSeg =
    !initSegmentUrl && firstBuf.byteLength > 0
      ? firstBuf.byteLength * allUrls.length
      : null;
  const estimatedBytes = estimatedFromBandwidth ?? estimatedFromFirstSeg;

  const LARGE_BYTES_THRESHOLD = 300 * 1024 * 1024; // 300 MB
  const LARGE_SEGMENT_THRESHOLD = 200;

  if (
    onLargeDownload &&
    ((estimatedBytes !== null && estimatedBytes >= LARGE_BYTES_THRESHOLD) ||
      allUrls.length >= LARGE_SEGMENT_THRESHOLD)
  ) {
    const proceed = await onLargeDownload({
      segmentCount: allUrls.length,
      estimatedBytes,
      totalDurationSec,
    });
    if (!proceed) {
      throw new DOMException('Aborted', 'AbortError');
    }
  }

  let completed = 1;
  let totalBytes = firstBuf.byteLength;
  let nextIndex = 1;
  const concurrency = Math.min(4, allUrls.length);

  const emitProgress = (stage: 'downloading' | 'remuxing') => {
    const elapsedSec = Math.max(0.2, (performance.now() - startedAt) / 1000);
    const bytesPerSec = totalBytes / elapsedSec;
    const remainingSegs = Math.max(0, allUrls.length - completed);
    const segsPerSec = completed / elapsedSec;
    const etaSeconds =
      stage === 'downloading' && segsPerSec > 0 && remainingSegs > 0
        ? remainingSegs / segsPerSec
        : null;

    onProgress?.({
      completed,
      total: allUrls.length,
      bytes: totalBytes,
      mode,
      stage,
      bytesPerSec,
      etaSeconds,
    });
  };

  emitProgress('downloading');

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
      emitProgress('downloading');
    }
  }

  if (allUrls.length > 1) {
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
  }

  const baseName = filename.replace(/\.(m3u8|ts|mp4|webm|mov|m4v)$/i, '') || 'video';
  let finalBlob: Blob;
  let finalExt: 'mp4' | 'ts';
  let remuxedToMp4 = false;

  if (isFmp4) {
    finalBlob = new Blob(buffers, { type: 'video/mp4' });
    finalExt = 'mp4';
  } else if (remuxToMp4) {
    emitProgress('remuxing');
    const mp4Blob = await transmuxTsToMp4(buffers);
    if (mp4Blob && mp4Blob.size > 0) {
      finalBlob = mp4Blob;
      finalExt = 'mp4';
      remuxedToMp4 = true;
    } else {
      finalBlob = new Blob(buffers, { type: 'video/mp2t' });
      finalExt = 'ts';
    }
  } else {
    finalBlob = new Blob(buffers, { type: 'video/mp2t' });
    finalExt = 'ts';
  }

  const finalFilename = `${baseName}.${finalExt}`;
  const objectUrl = URL.createObjectURL(finalBlob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = finalFilename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);

  return {
    filename: finalFilename,
    bytes: finalBlob.size,
    segmentCount: allUrls.length,
    mode,
    remuxedToMp4,
  };
}

import type { VideoSource } from './types';

export function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes <= 0) return '크기 미상';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value >= 10 || unitIndex === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unitIndex]}`;
}

export function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 KB/s';
  if (bytesPerSec >= 1024 * 1024) {
    return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
  }
  return `${Math.round(bytesPerSec / 1024)} KB/s`;
}

export function formatEta(seconds: number | null): string | null {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return null;
  const total = Math.ceil(seconds);
  if (total < 60) return `약 ${total}초 남음`;
  const m = Math.floor(total / 60);
  const s = total % 60;
  return s > 0 ? `약 ${m}분 ${s}초 남음` : `약 ${m}분 남음`;
}

export function formatDuration(seconds: number | null): string | null {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return null;
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatBandwidth(bps: number | null): string | null {
  if (bps === null || !Number.isFinite(bps) || bps <= 0) return null;
  if (bps >= 1_000_000) {
    return `${(bps / 1_000_000).toFixed(1)} Mbps`;
  }
  return `${Math.round(bps / 1000)} kbps`;
}

export function formatRelativeDate(iso: string): string {
  try {
    const date = new Date(iso);
    const diffMin = Math.floor((Date.now() - date.getTime()) / 60000);
    if (diffMin < 1) return '방금 전';
    if (diffMin < 60) return `${diffMin}분 전`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr}시간 전`;
    return `${date.getMonth() + 1}/${date.getDate()}`;
  } catch {
    return '';
  }
}

export function getSourceLabel(source: VideoSource): string {
  switch (source) {
    case 'direct':
      return '직접 URL';
    case 'video-tag':
      return '<video> 태그';
    case 'opengraph':
      return 'OpenGraph';
    case 'twitter-card':
      return 'Twitter Card';
    case 'json-ld':
      return 'JSON-LD';
    case 'link':
      return '링크';
    case 'script':
      return '스크립트';
    case 'hls-variant':
      return 'HLS 화질';
    default:
      return source;
  }
}

export function getHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function shellEscapeDouble(value: string): string {
  return value.replace(/(["\\$`])/g, '\\$1');
}

export function buildFfmpegCommand(url: string, referer: string, filename: string): string {
  const safeBase = filename.replace(/\.(m3u8|ts|mp4|webm|mov|m4v)$/i, '') || 'video';
  const outFile = `${safeBase}.mp4`;
  let origin = '';
  try {
    origin = new URL(referer).origin;
  } catch {
    origin = '';
  }
  const headerLines = origin
    ? `Referer: ${referer}\\r\\nOrigin: ${origin}\\r\\n`
    : `Referer: ${referer}\\r\\n`;
  return `ffmpeg -headers "${shellEscapeDouble(headerLines)}" -i "${shellEscapeDouble(url)}" -c copy "${shellEscapeDouble(outFile)}"`;
}

export function buildYtDlpCommand(url: string, referer: string, filename: string): string {
  const safeBase = filename.replace(/\.(m3u8|ts|mp4|webm|mov|m4v)$/i, '') || 'video';
  return `yt-dlp --add-header "Referer:${shellEscapeDouble(referer)}" -o "${shellEscapeDouble(safeBase)}.%(ext)s" "${shellEscapeDouble(url)}"`;
}

export function extractFirstUrlFromText(text: string): string | null {
  const match = text.match(/https?:\/\/[^\s"'<>]+/i);
  return match ? match[0] : null;
}

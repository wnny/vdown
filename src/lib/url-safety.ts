import dns from 'node:dns/promises';
import net from 'node:net';

export const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export function normalizeInputUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('URL을 입력해 주세요.');
  }
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error('올바른 웹사이트 URL 형식이 아닙니다.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('http:// 또는 https:// URL만 지원합니다.');
  }
  if (!parsed.hostname) {
    throw new Error('유효한 호스트 이름이 없습니다.');
  }
  return parsed.toString();
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isPrivateIpv6(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (normalized === '::' || normalized === '::1') return true;
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // unique local
  if (normalized.startsWith('fe80:')) return true; // link-local
  if (normalized.startsWith('ff')) return true; // multicast
  // IPv4-mapped IPv6 e.g. ::ffff:127.0.0.1
  if (normalized.startsWith('::ffff:')) {
    const v4 = normalized.slice(7);
    if (net.isIPv4(v4)) {
      return isPrivateIpv4(v4);
    }
  }
  return false;
}

export function isBlockedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/\.$/, '');
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower === 'metadata.google.internal'
  ) {
    return true;
  }
  const unbracketed = lower.replace(/^\[|\]$/g, '');
  const ipVersion = net.isIP(unbracketed);
  if (ipVersion === 4) {
    return isPrivateIpv4(unbracketed);
  }
  if (ipVersion === 6) {
    return isPrivateIpv6(unbracketed);
  }
  return false;
}

export async function assertSafeRemoteUrl(rawUrl: string): Promise<URL> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('허용되지 않는 프로토콜입니다.');
  }
  if (isBlockedHostname(parsed.hostname)) {
    throw new Error('로컬 또는 내부 네트워크 주소에는 접근할 수 없습니다.');
  }

  const unbracketed = parsed.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(unbracketed) === 0) {
    try {
      const addresses = await dns.lookup(unbracketed, { all: true, verbatim: true });
      for (const addr of addresses) {
        if (addr.family === 4 && isPrivateIpv4(addr.address)) {
          throw new Error('내부 네트워크 IP로 연결되는 주소는 차단됩니다.');
        }
        if (addr.family === 6 && isPrivateIpv6(addr.address)) {
          throw new Error('내부 네트워크 IP로 연결되는 주소는 차단됩니다.');
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('차단')) {
        throw err;
      }
      // If DNS lookup fails here, let fetch throw the canonical network error
    }
  }

  return parsed;
}

export function sanitizeFilename(name: string, fallbackExt = 'mp4'): string {
  const cleaned = name
    .replace(/[\r\n\t<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);

  if (!cleaned) {
    return `video.${fallbackExt}`;
  }

  if (/\.(mp4|webm|mov|m4v|ogv|mkv|ts|m3u8)$/i.test(cleaned)) {
    return cleaned;
  }

  return `${cleaned}.${fallbackExt}`;
}

export function encodeContentDisposition(filename: string): string {
  const asciiFallback = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '');
  const utf8Encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `attachment; filename="${asciiFallback || 'video.mp4'}"; filename*=UTF-8''${utf8Encoded}`;
}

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

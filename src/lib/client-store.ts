import type { VideoFormat, VideoItem } from './types';

export interface HistoryEntry {
  url: string;
  title: string;
}

export interface DownloadRecord {
  id: string;
  url: string;
  referer: string;
  filename: string;
  format: VideoFormat;
  resolutionLabel: string | null;
  sizeBytes: number | null;
  isHls: boolean;
  mode: 'direct' | 'proxy';
  downloadedAt: string;
}

export interface FavoriteVideo {
  id: string;
  url: string;
  referer: string;
  filename: string;
  title: string;
  format: VideoFormat;
  resolutionLabel: string | null;
  sizeBytes: number | null;
  isHls: boolean;
  poster: string | null;
  savedAt: string;
}

export type ThemePreference = 'system' | 'light' | 'dark';

export interface UserPreferences {
  directOnly: boolean;
  remuxToMp4: boolean;
  theme: ThemePreference;
}

export const DEFAULT_PREFS: UserPreferences = {
  directOnly: false,
  remuxToMp4: true,
  theme: 'system',
};

const STORE_EVENT = 'vdown:store-change';

const KEYS = {
  history: 'vdown:history:v1',
  downloads: 'vdown:downloads:v1',
  favorites: 'vdown:favorites:v1',
  prefs: 'vdown:prefs:v1',
} as const;

const EMPTY_HISTORY: HistoryEntry[] = [];
const EMPTY_DOWNLOADS: DownloadRecord[] = [];
const EMPTY_FAVORITES: FavoriteVideo[] = [];

const cache: {
  historyRaw?: string | null;
  historyVal: HistoryEntry[];
  downloadsRaw?: string | null;
  downloadsVal: DownloadRecord[];
  favoritesRaw?: string | null;
  favoritesVal: FavoriteVideo[];
  prefsRaw?: string | null;
  prefsVal: UserPreferences;
} = {
  historyVal: EMPTY_HISTORY,
  downloadsVal: EMPTY_DOWNLOADS,
  favoritesVal: EMPTY_FAVORITES,
  prefsVal: DEFAULT_PREFS,
};

function notifyStore(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(STORE_EVENT));
  }
}

export function subscribeClientStore(onStoreChange: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const handler = () => onStoreChange();
  window.addEventListener('storage', handler);
  window.addEventListener(STORE_EVENT, handler);
  return () => {
    window.removeEventListener('storage', handler);
    window.removeEventListener(STORE_EVENT, handler);
  };
}

// Search History
export function getHistorySnapshot(): HistoryEntry[] {
  if (typeof window === 'undefined') return EMPTY_HISTORY;
  try {
    const raw = window.localStorage.getItem(KEYS.history);
    if (raw !== cache.historyRaw) {
      cache.historyRaw = raw;
      const parsed = raw ? (JSON.parse(raw) as unknown) : null;
      cache.historyVal = Array.isArray(parsed) ? (parsed as HistoryEntry[]).slice(0, 6) : EMPTY_HISTORY;
    }
    return cache.historyVal;
  } catch {
    return EMPTY_HISTORY;
  }
}

export function getServerHistorySnapshot(): HistoryEntry[] {
  return EMPTY_HISTORY;
}

export function addHistoryEntry(entry: HistoryEntry): void {
  if (typeof window === 'undefined') return;
  try {
    const next = [entry, ...getHistorySnapshot().filter((i) => i.url !== entry.url)].slice(0, 6);
    const raw = JSON.stringify(next);
    window.localStorage.setItem(KEYS.history, raw);
    cache.historyRaw = raw;
    cache.historyVal = next;
    notifyStore();
  } catch {
    // ignore storage errors
  }
}

export function clearHistoryEntries(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(KEYS.history);
    cache.historyRaw = null;
    cache.historyVal = EMPTY_HISTORY;
    notifyStore();
  } catch {
    // ignore
  }
}

// Download Records
export function getDownloadsSnapshot(): DownloadRecord[] {
  if (typeof window === 'undefined') return EMPTY_DOWNLOADS;
  try {
    const raw = window.localStorage.getItem(KEYS.downloads);
    if (raw !== cache.downloadsRaw) {
      cache.downloadsRaw = raw;
      const parsed = raw ? (JSON.parse(raw) as unknown) : null;
      cache.downloadsVal = Array.isArray(parsed)
        ? (parsed as DownloadRecord[]).slice(0, 30)
        : EMPTY_DOWNLOADS;
    }
    return cache.downloadsVal;
  } catch {
    return EMPTY_DOWNLOADS;
  }
}

export function getServerDownloadsSnapshot(): DownloadRecord[] {
  return EMPTY_DOWNLOADS;
}

export function addDownloadRecord(record: Omit<DownloadRecord, 'downloadedAt'>): void {
  if (typeof window === 'undefined') return;
  try {
    const entry: DownloadRecord = {
      ...record,
      downloadedAt: new Date().toISOString(),
    };
    const next = [entry, ...getDownloadsSnapshot().filter((i) => i.url !== entry.url)].slice(0, 30);
    const raw = JSON.stringify(next);
    window.localStorage.setItem(KEYS.downloads, raw);
    cache.downloadsRaw = raw;
    cache.downloadsVal = next;
    notifyStore();
  } catch {
    // ignore
  }
}

export function clearDownloadRecords(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(KEYS.downloads);
    cache.downloadsRaw = null;
    cache.downloadsVal = EMPTY_DOWNLOADS;
    notifyStore();
  } catch {
    // ignore
  }
}

// Favorites
export function getFavoritesSnapshot(): FavoriteVideo[] {
  if (typeof window === 'undefined') return EMPTY_FAVORITES;
  try {
    const raw = window.localStorage.getItem(KEYS.favorites);
    if (raw !== cache.favoritesRaw) {
      cache.favoritesRaw = raw;
      const parsed = raw ? (JSON.parse(raw) as unknown) : null;
      cache.favoritesVal = Array.isArray(parsed)
        ? (parsed as FavoriteVideo[]).slice(0, 50)
        : EMPTY_FAVORITES;
    }
    return cache.favoritesVal;
  } catch {
    return EMPTY_FAVORITES;
  }
}

export function getServerFavoritesSnapshot(): FavoriteVideo[] {
  return EMPTY_FAVORITES;
}

export function toggleFavoriteVideo(video: VideoItem, referer: string, customFilename?: string): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const current = getFavoritesSnapshot();
    const exists = current.some((item) => item.url === video.url);
    const next = exists
      ? current.filter((item) => item.url !== video.url)
      : [
          {
            id: video.id,
            url: video.url,
            referer,
            filename: customFilename || video.filename,
            title: video.title,
            format: video.format,
            resolutionLabel: video.resolutionLabel,
            sizeBytes: video.sizeBytes,
            isHls: video.isHls,
            poster: video.poster,
            savedAt: new Date().toISOString(),
          },
          ...current,
        ].slice(0, 50);
    const raw = JSON.stringify(next);
    window.localStorage.setItem(KEYS.favorites, raw);
    cache.favoritesRaw = raw;
    cache.favoritesVal = next;
    notifyStore();
    return !exists;
  } catch {
    return false;
  }
}

export function removeFavoriteByUrl(url: string): void {
  if (typeof window === 'undefined') return;
  try {
    const next = getFavoritesSnapshot().filter((item) => item.url !== url);
    const raw = JSON.stringify(next);
    window.localStorage.setItem(KEYS.favorites, raw);
    cache.favoritesRaw = raw;
    cache.favoritesVal = next;
    notifyStore();
  } catch {
    // ignore
  }
}

// Preferences
export function getPrefsSnapshot(): UserPreferences {
  if (typeof window === 'undefined') return DEFAULT_PREFS;
  try {
    const raw = window.localStorage.getItem(KEYS.prefs);
    if (raw !== cache.prefsRaw) {
      cache.prefsRaw = raw;
      if (!raw) {
        cache.prefsVal = DEFAULT_PREFS;
      } else {
        const parsed = JSON.parse(raw) as Partial<UserPreferences>;
        cache.prefsVal = {
          directOnly: Boolean(parsed.directOnly),
          remuxToMp4: parsed.remuxToMp4 !== undefined ? Boolean(parsed.remuxToMp4) : true,
          theme:
            parsed.theme === 'dark' || parsed.theme === 'light' || parsed.theme === 'system'
              ? parsed.theme
              : 'system',
        };
      }
    }
    return cache.prefsVal;
  } catch {
    return DEFAULT_PREFS;
  }
}

export function getServerPrefsSnapshot(): UserPreferences {
  return DEFAULT_PREFS;
}

export function updatePrefs(patch: Partial<UserPreferences>): UserPreferences {
  const next: UserPreferences = {
    ...getPrefsSnapshot(),
    ...patch,
  };
  if (typeof window !== 'undefined') {
    try {
      const raw = JSON.stringify(next);
      window.localStorage.setItem(KEYS.prefs, raw);
      cache.prefsRaw = raw;
      cache.prefsVal = next;
      notifyStore();
    } catch {
      // ignore
    }
  }
  return next;
}

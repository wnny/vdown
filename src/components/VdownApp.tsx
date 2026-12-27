'use client';

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDownToLine,
  Bookmark,
  Check,
  ClipboardPaste,
  Code2,
  Copy,
  ExternalLink,
  Film,
  History,
  Info,
  Layers,
  Link2,
  Loader2,
  Monitor,
  Moon,
  Pencil,
  Play,
  RotateCw,
  ShieldCheck,
  Star,
  Sun,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type { ExtractResponse, VideoItem } from '@/lib/types';
import {
  buildFfmpegCommand,
  buildYtDlpCommand,
  extractFirstUrlFromText,
  formatBandwidth,
  formatBytes,
  formatDuration,
  formatEta,
  formatRelativeDate,
  formatSpeed,
  getHostname,
  getSourceLabel,
} from '@/lib/format-client';
import { downloadHlsStream, type HlsProgress } from '@/lib/hls-downloader';
import {
  addDownloadRecord,
  addHistoryEntry,
  clearDownloadRecords,
  clearHistoryEntries,
  getDownloadsSnapshot,
  getFavoritesSnapshot,
  getHistorySnapshot,
  getPrefsSnapshot,
  getServerDownloadsSnapshot,
  getServerFavoritesSnapshot,
  getServerHistorySnapshot,
  getServerPrefsSnapshot,
  removeFavoriteByUrl,
  subscribeClientStore,
  toggleFavoriteVideo,
  updatePrefs,
  type ThemePreference,
} from '@/lib/client-store';

type InputMode = 'url' | 'batch' | 'html';
type FilterMode = 'all' | 'direct' | 'hls' | 'mp4' | 'webm';
type SortMode = 'default' | 'resolution' | 'size';
type LibraryTab = 'favorites' | 'downloads';

interface ConfirmDialogState {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  resolve: (confirmed: boolean) => void;
}

const MAX_BATCH_URLS = 10;

function buildBookmarkletCode(origin: string): string {
  const safeOrigin = origin.replace(/\/+$/, '');
  const script = `(()=>{const u=new Set(),re=/\\.(m3u8|mp4|webm|mov|m4v)(\\?|$)/i;document.querySelectorAll('video,video source,a[href]').forEach(el=>{const s=el.currentSrc||el.src||el.href;if(s&&/^https?:/i.test(s)&&re.test(s))u.add(s)});performance.getEntriesByType('resource').forEach(e=>{if(e.name&&/^https?:/i.test(e.name)&&re.test(e.name))u.add(e.name)});const list=[...u].sort((a,b)=>((/master|playlist/i.test(b)?1:0)-(/master|playlist/i.test(a)?1:0))).slice(0,15);if(!list.length){alert('현재 페이지에서 로드된 동영상(.m3u8/.mp4)을 찾지 못했습니다.');return}const ref=encodeURIComponent(location.href);const target=list.length===1?'${safeOrigin}/?url='+encodeURIComponent(list[0])+'&ref='+ref:'${safeOrigin}/?urls='+encodeURIComponent(list.join('\\n'))+'&ref='+ref;window.open(target,'_blank','noopener')})()`;
  return `javascript:${encodeURIComponent(script)}`;
}

function getResolutionScore(v: VideoItem): number {
  if (v.height && v.height > 0) return v.height;
  if (v.width && v.width > 0) return Math.round((v.width * 9) / 16);
  const match = `${v.filename} ${v.url}`.match(/(\d{3,4})p\b/i);
  return match ? Number(match[1]) : 0;
}

function applyThemeToDocument(theme: ThemePreference): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  const isDark =
    theme === 'dark' ||
    (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  if (isDark) {
    document.documentElement.dataset.theme = 'dark';
  } else {
    delete document.documentElement.dataset.theme;
  }
}

export default function VdownApp() {
  const [inputMode, setInputMode] = useState<InputMode>('url');
  const [urlInput, setUrlInput] = useState('');
  const [batchInput, setBatchInput] = useState('');
  const [htmlInput, setHtmlInput] = useState('');
  const [baseUrlInput, setBaseUrlInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{ current: number; total: number } | null>(
    null
  );
  const [batchErrors, setBatchErrors] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ExtractResponse | null>(null);

  // Filter / sort / dedupe state
  const [filter, setFilter] = useState<FilterMode>('all');
  const [sortMode, setSortMode] = useState<SortMode>('default');
  const [collapseLowQuality, setCollapseLowQuality] = useState(false);

  // Inline filename editing state
  const [customFilenames, setCustomFilenames] = useState<Record<string, string>>({});
  const [editingFilenameId, setEditingFilenameId] = useState<string | null>(null);

  // Persistent client stores
  const history = useSyncExternalStore(
    subscribeClientStore,
    getHistorySnapshot,
    getServerHistorySnapshot
  );
  const downloads = useSyncExternalStore(
    subscribeClientStore,
    getDownloadsSnapshot,
    getServerDownloadsSnapshot
  );
  const favorites = useSyncExternalStore(
    subscribeClientStore,
    getFavoritesSnapshot,
    getServerFavoritesSnapshot
  );
  const prefs = useSyncExternalStore(
    subscribeClientStore,
    getPrefsSnapshot,
    getServerPrefsSnapshot
  );

  // Modals & transient UI state
  const [previewVideo, setPreviewVideo] = useState<VideoItem | null>(null);
  const [showBookmarklet, setShowBookmarklet] = useState(false);
  const [showLibrary, setShowLibrary] = useState(false);
  const [libraryTab, setLibraryTab] = useState<LibraryTab>('favorites');
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copiedBookmarklet, setCopiedBookmarklet] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [hlsStates, setHlsStates] = useState<Record<string, HlsProgress | 'error' | null>>({});
  const [hlsModes, setHlsModes] = useState<Record<string, 'direct' | 'proxy'>>({});

  const hlsAbortRefs = useRef<Record<string, AbortController>>({});
  const toastTimerRef = useRef<number | null>(null);
  const initialQueryHandledRef = useRef(false);

  const origin = useSyncExternalStore(
    () => () => undefined,
    () => window.location.origin,
    () => 'https://vdown.vercel.app'
  );

  const bookmarkletHref = useMemo(() => buildBookmarkletCode(origin), [origin]);

  const favoriteUrlSet = useMemo(() => new Set(favorites.map((f) => f.url)), [favorites]);

  // Register lightweight PWA service worker
  useEffect(() => {
    if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => undefined);
    }
  }, []);

  // Sync dark/light/system theme with document
  useEffect(() => {
    applyThemeToDocument(prefs.theme);
    if (prefs.theme !== 'system') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = () => applyThemeToDocument('system');
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, [prefs.theme]);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, 2800);
  }, []);

  const askConfirm = useCallback(
    (opts: Omit<ConfirmDialogState, 'resolve'>): Promise<boolean> => {
      return new Promise((resolve) => {
        setConfirmDialog({ ...opts, resolve });
      });
    },
    []
  );

  const closeConfirm = (confirmed: boolean) => {
    if (confirmDialog) {
      confirmDialog.resolve(confirmed);
      setConfirmDialog(null);
    }
  };

  const cycleTheme = () => {
    const order: ThemePreference[] = ['system', 'light', 'dark'];
    const next = order[(order.indexOf(prefs.theme) + 1) % order.length];
    updatePrefs({ theme: next });
    const label = next === 'dark' ? '다크 모드' : next === 'light' ? '라이트 모드' : '시스템 테마';
    showToast(`테마 변경: ${label}`);
  };

  const getVideoFilename = (video: VideoItem): string => {
    const custom = customFilenames[video.id]?.trim();
    return custom || video.filename;
  };

  const getEffectiveReferer = useCallback(
    (fallbackUrl: string): string => {
      const trimmedRef = baseUrlInput.trim();
      if (trimmedRef) return trimmedRef;
      if (result?.pageUrl && result.pageUrl !== 'https://example.invalid') {
        return result.pageUrl;
      }
      return fallbackUrl;
    },
    [baseUrlInput, result]
  );

  const runExtractUrl = useCallback(async (targetUrl: string, refererOverride?: string) => {
    const trimmed = targetUrl.trim();
    if (!trimmed) {
      setError('분석할 웹사이트 또는 동영상 URL을 입력해 주세요.');
      return;
    }

    setLoading(true);
    setError(null);
    setBatchErrors([]);
    setFilter('all');
    setCustomFilenames({});
    setEditingFilenameId(null);

    try {
      const res = await fetch('/api/extract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: trimmed,
          referer: refererOverride?.trim() || undefined,
        }),
      });

      const data = (await res.json()) as ExtractResponse & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || '동영상을 찾는 중 오류가 발생했습니다.');
      }

      setResult(data);
      setUrlInput(data.pageUrl);
      if (refererOverride?.trim()) {
        setBaseUrlInput(refererOverride.trim());
      }
      addHistoryEntry({
        url: data.pageUrl,
        title: data.pageTitle || getHostname(data.pageUrl),
      });
    } catch (err) {
      setResult(null);
      setError(err instanceof Error ? err.message : '요청을 처리하지 못했습니다.');
    } finally {
      setLoading(false);
    }
  }, []);

  const runExtractBatch = useCallback(async () => {
    const urls = Array.from(
      new Set(
        batchInput
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line.length > 0)
      )
    ).slice(0, MAX_BATCH_URLS);

    if (urls.length === 0) {
      setError('일괄 분석할 URL을 한 줄에 하나씩 입력해 주세요.');
      return;
    }

    setLoading(true);
    setError(null);
    setBatchErrors([]);
    setFilter('all');
    setCustomFilenames({});
    setEditingFilenameId(null);
    setBatchProgress({ current: 0, total: urls.length });

    const mergedVideos = new Map<string, VideoItem>();
    const mergedEmbeds = new Map<string, ExtractResponse['embeds'][number]>();
    const errors: string[] = [];
    const warnings: string[] = [];

    for (let i = 0; i < urls.length; i += 1) {
      setBatchProgress({ current: i + 1, total: urls.length });
      const target = urls[i];
      try {
        const res = await fetch('/api/extract', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: target }),
        });
        const data = (await res.json()) as ExtractResponse & { error?: string };
        if (!res.ok) {
          errors.push(`${getHostname(target)}: ${data.error || '분석 실패'}`);
          continue;
        }
        for (const v of data.videos) {
          if (!mergedVideos.has(v.url)) {
            mergedVideos.set(v.url, v);
          }
        }
        for (const emb of data.embeds) {
          if (!mergedEmbeds.has(emb.url)) {
            mergedEmbeds.set(emb.url, emb);
          }
        }
        for (const w of data.warnings) {
          warnings.push(`${getHostname(target)}: ${w}`);
        }
      } catch (err) {
        errors.push(
          `${getHostname(target)}: ${err instanceof Error ? err.message : '네트워크 오류'}`
        );
      }
    }

    setBatchProgress(null);
    setBatchErrors(errors);
    setLoading(false);

    if (mergedVideos.size === 0 && mergedEmbeds.size === 0 && errors.length === urls.length) {
      setResult(null);
      setError('입력한 모든 URL에서 동영상을 추출하지 못했습니다.');
      return;
    }

    setResult({
      pageUrl: 'https://example.invalid',
      pageTitle: `일괄 분석 결과 (${urls.length}개 URL)`,
      siteName: '일괄 분석',
      favicon: null,
      thumbnail: null,
      videos: Array.from(mergedVideos.values()),
      embeds: Array.from(mergedEmbeds.values()),
      warnings,
      scannedAt: new Date().toISOString(),
    });
  }, [batchInput]);

  const runExtractHtml = useCallback(
    async (htmlOverride?: string, baseUrlOverride?: string) => {
      const trimmed = (htmlOverride ?? htmlInput).trim();
      if (!trimmed) {
        setError('분석할 HTML 소스 또는 미디어 URL이 포함된 텍스트를 붙여넣어 주세요.');
        return;
      }

      setLoading(true);
      setError(null);
      setBatchErrors([]);
      setFilter('all');
      setCustomFilenames({});
      setEditingFilenameId(null);

      try {
        const res = await fetch('/api/extract', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            html: trimmed,
            baseUrl: (baseUrlOverride ?? baseUrlInput).trim() || undefined,
          }),
        });

        const data = (await res.json()) as ExtractResponse & { error?: string };
        if (!res.ok) {
          throw new Error(data.error || 'HTML을 분석하는 중 오류가 발생했습니다.');
        }

        setResult(data);
      } catch (err) {
        setResult(null);
        setError(err instanceof Error ? err.message : 'HTML 분석에 실패했습니다.');
      } finally {
        setLoading(false);
      }
    },
    [htmlInput, baseUrlInput]
  );

  // Auto-extract if opened via bookmarklet (?url=..., ?urls=...) or PWA Web Share Target (?text=...)
  useEffect(() => {
    if (initialQueryHandledRef.current) return;
    initialQueryHandledRef.current = true;
    const params = new URLSearchParams(window.location.search);
    const initialUrls = params.get('urls');
    const initialUrl = params.get('url');
    const sharedText = params.get('text');
    const refUrl = params.get('ref') || undefined;

    if (initialUrls && initialUrls.trim()) {
      const timer = window.setTimeout(() => {
        setInputMode('html');
        setHtmlInput(initialUrls.trim());
        if (refUrl) setBaseUrlInput(refUrl);
        void runExtractHtml(initialUrls.trim(), refUrl);
      }, 0);
      return () => window.clearTimeout(timer);
    }

    const resolvedSingleUrl =
      (initialUrl && initialUrl.trim()) ||
      (sharedText ? extractFirstUrlFromText(sharedText) : null);

    if (resolvedSingleUrl) {
      const timer = window.setTimeout(() => {
        setInputMode('url');
        setUrlInput(resolvedSingleUrl);
        if (refUrl) setBaseUrlInput(refUrl);
        void runExtractUrl(resolvedSingleUrl, refUrl);
      }, 0);
      return () => window.clearTimeout(timer);
    }
  }, [runExtractUrl, runExtractHtml]);

  const handleUrlSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runExtractUrl(urlInput);
  };

  const handleBatchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runExtractBatch();
  };

  const handleHtmlSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runExtractHtml();
  };

  const handlePasteUrl = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text.trim()) {
        setUrlInput(text.trim());
        setError(null);
      }
    } catch {
      showToast('클립보드 접근 권한이 없습니다. 직접 붙여넣기(Ctrl+V) 해주세요.');
    }
  };

  const copyText = async (text: string, feedback: string, idKey?: string) => {
    try {
      await navigator.clipboard.writeText(text);
      if (idKey) {
        setCopiedId(idKey);
        window.setTimeout(() => {
          setCopiedId((prev) => (prev === idKey ? null : prev));
        }, 1800);
      }
      showToast(feedback);
    } catch {
      showToast('클립보드 복사에 실패했습니다.');
    }
  };

  const handleCopyBookmarklet = async () => {
    try {
      await navigator.clipboard.writeText(bookmarkletHref);
      setCopiedBookmarklet(true);
      showToast('북마클릿 코드를 복사했습니다.');
      window.setTimeout(() => setCopiedBookmarklet(false), 2000);
    } catch {
      showToast('북마클릿 복사에 실패했습니다.');
    }
  };

  const handleDirectDownload = async (video: VideoItem, refererOverride?: string) => {
    const filename = getVideoFilename(video);
    const referer = refererOverride || getEffectiveReferer(video.url);

    if (prefs.directOnly) {
      const proceed = await askConfirm({
        title: 'Vercel 프록시 다운로드 확인',
        message:
          '직접 파일 다운로드는 Referer 유지 및 파일명 지정을 위해 Vercel 서버(/api/download)를 경유합니다. 계속 진행할까요? (취소 시 원본 URL을 새 탭으로 열 수 있습니다.)',
        confirmLabel: '프록시로 다운로드',
        cancelLabel: '취소',
      });
      if (!proceed) return;
    }

    const params = new URLSearchParams({
      url: video.url,
      filename,
      referer,
    });
    const downloadUrl = `/api/download?${params.toString()}`;
    const anchor = document.createElement('a');
    anchor.href = downloadUrl;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();

    addDownloadRecord({
      id: video.id,
      url: video.url,
      referer,
      filename,
      format: video.format,
      resolutionLabel: video.resolutionLabel,
      sizeBytes: video.sizeBytes,
      isHls: false,
      mode: 'proxy',
    });

    showToast(`다운로드를 시작했습니다: ${filename}`);
  };

  const handleHlsDownload = async (video: VideoItem, refererOverride?: string) => {
    if (hlsAbortRefs.current[video.id]) {
      hlsAbortRefs.current[video.id].abort();
      delete hlsAbortRefs.current[video.id];
      setHlsStates((prev) => ({ ...prev, [video.id]: null }));
      showToast('HLS 다운로드를 취소했습니다.');
      return;
    }

    const filename = getVideoFilename(video);
    const referer = refererOverride || getEffectiveReferer(video.url);
    const controller = new AbortController();
    hlsAbortRefs.current[video.id] = controller;

    setHlsStates((prev) => ({
      ...prev,
      [video.id]: {
        completed: 0,
        total: 1,
        bytes: 0,
        mode: 'direct',
        stage: 'downloading',
        bytesPerSec: 0,
        etaSeconds: null,
      },
    }));
    setHlsModes((prev) => {
      const next = { ...prev };
      delete next[video.id];
      return next;
    });

    try {
      const done = await downloadHlsStream({
        playlistUrl: video.url,
        referer,
        filename,
        bandwidth: video.bandwidth,
        remuxToMp4: prefs.remuxToMp4,
        directOnly: prefs.directOnly,
        signal: controller.signal,
        onProxyRequired: () =>
          askConfirm({
            title: '프록시 폴백 전환 확인',
            message:
              '이 영상 CDN이 CORS 또는 Referer 제한으로 브라우저 직접 다운로드를 차단했습니다. Vercel 서버 프록시를 경유해 다운로드할까요? (Vercel Fast Origin Transfer가 소모됩니다.)',
            confirmLabel: '프록시로 계속',
            cancelLabel: '중단',
          }),
        onLargeDownload: (info) =>
          askConfirm({
            title: '대용량 HLS 스트림 경고',
            message: `세그먼트 ${info.segmentCount}개${
              info.estimatedBytes ? ` (예상 약 ${formatBytes(info.estimatedBytes)})` : ''
            }의 대용량 영상입니다. 모바일 브라우저에서는 메모리 부족으로 중단될 수 있으며, PC 또는 ffmpeg 명령어 사용을 권장합니다. 계속할까요?`,
            confirmLabel: '계속 다운로드',
            cancelLabel: '취소',
          }),
        onProgress: (progress) => {
          setHlsStates((prev) => ({ ...prev, [video.id]: progress }));
          setHlsModes((prev) =>
            prev[video.id] === progress.mode ? prev : { ...prev, [video.id]: progress.mode }
          );
        },
      });

      setHlsModes((prev) => ({ ...prev, [video.id]: done.mode }));
      addDownloadRecord({
        id: video.id,
        url: video.url,
        referer,
        filename: done.filename,
        format: done.remuxedToMp4 ? 'mp4' : video.format,
        resolutionLabel: video.resolutionLabel,
        sizeBytes: done.bytes,
        isHls: true,
        mode: done.mode,
      });

      const modeLabel =
        done.mode === 'direct' ? '브라우저 직접 (Vercel 0B)' : '프록시 폴백';
      const remuxNote = done.remuxedToMp4 ? ' · MP4 변환' : '';
      showToast(`${modeLabel}${remuxNote} 완료 (${formatBytes(done.bytes)}): ${done.filename}`);
      setHlsStates((prev) => ({ ...prev, [video.id]: null }));
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setHlsStates((prev) => ({ ...prev, [video.id]: null }));
        return;
      }
      setHlsStates((prev) => ({ ...prev, [video.id]: 'error' }));
      showToast(err instanceof Error ? err.message : 'HLS 다운로드에 실패했습니다.');
    } finally {
      delete hlsAbortRefs.current[video.id];
    }
  };

  // Filtered, deduplicated, and sorted video list
  const { visibleVideos, collapsedCount, counts } = useMemo(() => {
    const all = result?.videos ?? [];
    const directCount = all.filter((v) => !v.isHls).length;
    const hlsCount = all.filter((v) => v.isHls).length;
    const mp4Count = all.filter((v) => v.format === 'mp4').length;
    const webmCount = all.filter((v) => v.format === 'webm').length;

    let list = all.filter((v) => {
      if (filter === 'direct') return !v.isHls;
      if (filter === 'hls') return v.isHls;
      if (filter === 'mp4') return v.format === 'mp4';
      if (filter === 'webm') return v.format === 'webm';
      return true;
    });

    let collapsed = 0;
    if (collapseLowQuality && list.length > 1) {
      const grouped = new Map<string, VideoItem>();
      for (const item of list) {
        const key = item.parentPlaylistUrl || `${item.isHls ? 'hls' : 'dir'}:${item.title}`;
        const prev = grouped.get(key);
        if (!prev) {
          grouped.set(key, item);
        } else {
          const itemScore = getResolutionScore(item) * 1_000_000 + (item.bandwidth || item.sizeBytes || 0);
          const prevScore = getResolutionScore(prev) * 1_000_000 + (prev.bandwidth || prev.sizeBytes || 0);
          if (itemScore > prevScore) {
            grouped.set(key, item);
          }
          collapsed += 1;
        }
      }
      list = Array.from(grouped.values());
    }

    if (sortMode === 'resolution') {
      list = [...list].sort(
        (a, b) =>
          getResolutionScore(b) - getResolutionScore(a) ||
          (b.bandwidth || b.sizeBytes || 0) - (a.bandwidth || a.sizeBytes || 0)
      );
    } else if (sortMode === 'size') {
      list = [...list].sort(
        (a, b) =>
          (b.sizeBytes || b.bandwidth || 0) - (a.sizeBytes || a.bandwidth || 0)
      );
    }

    return {
      visibleVideos: list,
      collapsedCount: collapsed,
      counts: {
        all: all.length,
        direct: directCount,
        hls: hlsCount,
        mp4: mp4Count,
        webm: webmCount,
      },
    };
  }, [result, filter, sortMode, collapseLowQuality]);

  const previewSrc = useMemo(() => {
    if (!previewVideo) return '';
    const params = new URLSearchParams({
      url: previewVideo.url,
      referer: getEffectiveReferer(previewVideo.url),
    });
    return `/api/proxy?${params.toString()}`;
  }, [previewVideo, getEffectiveReferer]);

  const isCompact = Boolean(result || loading);
  const hasRealPageUrl = Boolean(result && result.pageUrl !== 'https://example.invalid');
  const libraryBadgeCount = favorites.length + downloads.length;

  return (
    <div className="app-shell">
      <header className="topbar">
        <button
          type="button"
          className="brand"
          style={{ background: 'none', border: 'none', cursor: 'pointer' }}
          onClick={() => {
            setResult(null);
            setError(null);
            setBatchErrors([]);
            setUrlInput('');
            setHtmlInput('');
            setBatchInput('');
          }}
        >
          <span className="brand-mark" aria-hidden="true">
            <ArrowDownToLine size={16} strokeWidth={2.4} />
          </span>
          <span>vdown</span>
        </button>

        <div className="topbar-actions">
          <button
            type="button"
            id="open-library-btn"
            className="topbar-btn"
            onClick={() => setShowLibrary(true)}
            title="즐겨찾기 및 다운로드 기록"
          >
            <History size={14} />
            <span className="hide-mobile">보관함</span>
            {libraryBadgeCount > 0 && <span className="badge-count">{libraryBadgeCount}</span>}
          </button>

          <button
            type="button"
            id="open-bookmarklet-btn"
            className="topbar-btn"
            onClick={() => setShowBookmarklet(true)}
            title="브라우저 북마클릿"
          >
            <Bookmark size={14} />
            <span className="hide-mobile">북마클릿</span>
          </button>

          <button
            type="button"
            id="theme-toggle-btn"
            className="icon-btn"
            onClick={cycleTheme}
            title={`테마 전환 (현재: ${
              prefs.theme === 'dark' ? '다크' : prefs.theme === 'light' ? '라이트' : '시스템'
            })`}
            aria-label="테마 전환"
          >
            {prefs.theme === 'dark' ? (
              <Moon size={16} />
            ) : prefs.theme === 'light' ? (
              <Sun size={16} />
            ) : (
              <Monitor size={16} />
            )}
          </button>
        </div>
      </header>

      <main className="main-container">
        <section className={`hero ${isCompact ? 'compact' : ''}`}>
          <h1 className="hero-title">
            {isCompact ? '다른 동영상 찾기' : '웹사이트의 동영상을 찾아 바로 다운로드하세요.'}
          </h1>
          <p className="hero-subtitle">
            웹페이지 주소나 직접 미디어 링크를 붙여넣으면 MP4, WebM, MOV, HLS(.m3u8) 영상을
            자동으로 추출합니다. 일괄 분석, HLS→MP4 변환, 북마클릿 및 PWA 공유를 지원합니다.
          </p>

          <div className="mode-switch" role="tablist" aria-label="분석 모드">
            <button
              type="button"
              id="mode-url-btn"
              role="tab"
              aria-selected={inputMode === 'url'}
              className={`mode-tab ${inputMode === 'url' ? 'active' : ''}`}
              onClick={() => {
                setInputMode('url');
                setError(null);
              }}
            >
              <Link2 size={14} />
              URL 분석
            </button>
            <button
              type="button"
              id="mode-batch-btn"
              role="tab"
              aria-selected={inputMode === 'batch'}
              className={`mode-tab ${inputMode === 'batch' ? 'active' : ''}`}
              onClick={() => {
                setInputMode('batch');
                setError(null);
              }}
            >
              <Layers size={14} />
              일괄 분석
            </button>
            <button
              type="button"
              id="mode-html-btn"
              role="tab"
              aria-selected={inputMode === 'html'}
              className={`mode-tab ${inputMode === 'html' ? 'active' : ''}`}
              onClick={() => {
                setInputMode('html');
                setError(null);
              }}
            >
              <Code2 size={14} />
              HTML 붙여넣기
            </button>
          </div>

          {inputMode === 'url' && (
            <form className="search-form" onSubmit={handleUrlSubmit}>
              <Link2 size={18} className="search-icon" aria-hidden="true" />
              <input
                id="url-input"
                type="text"
                inputMode="url"
                autoComplete="url"
                spellCheck={false}
                className="search-input"
                placeholder="https://example.com/page-with-video 또는 .m3u8 / .mp4"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                aria-label="동영상을 찾을 웹사이트 URL"
              />
              {urlInput && (
                <button
                  type="button"
                  id="clear-url-btn"
                  className="icon-btn"
                  onClick={() => setUrlInput('')}
                  title="입력 지우기"
                  aria-label="입력 지우기"
                >
                  <X size={16} />
                </button>
              )}
              <button
                type="button"
                id="paste-url-btn"
                className="icon-btn"
                onClick={handlePasteUrl}
                title="클립보드 붙여넣기"
                aria-label="클립보드 붙여넣기"
              >
                <ClipboardPaste size={16} />
              </button>
              <button type="submit" id="extract-btn" className="btn-primary" disabled={loading}>
                {loading ? (
                  <>
                    <Loader2 size={16} className="spin" />
                    분석 중…
                  </>
                ) : (
                  '동영상 찾기'
                )}
              </button>
            </form>
          )}

          {inputMode === 'batch' && (
            <form className="html-form" onSubmit={handleBatchSubmit}>
              <textarea
                id="batch-input"
                className="html-textarea"
                style={{ minHeight: 120 }}
                spellCheck={false}
                placeholder={`분석할 URL을 한 줄에 하나씩 입력하세요 (최대 ${MAX_BATCH_URLS}개)\nhttps://example.com/video-1\nhttps://example.com/video-2`}
                value={batchInput}
                onChange={(e) => setBatchInput(e.target.value)}
              />
              <div className="html-form-footer">
                <span className="html-form-hint">
                  여러 페이지나 미디어 링크를 순서대로 분석해 한 목록으로 모읍니다.
                </span>
                <button
                  type="submit"
                  id="extract-batch-btn"
                  className="btn-primary"
                  disabled={loading}
                >
                  {loading && batchProgress ? (
                    <>
                      <Loader2 size={16} className="spin" />
                      {batchProgress.current}/{batchProgress.total} 분석 중…
                    </>
                  ) : (
                    '일괄 분석 시작'
                  )}
                </button>
              </div>
            </form>
          )}

          {inputMode === 'html' && (
            <form className="html-form" onSubmit={handleHtmlSubmit}>
              <div className="base-url-row">
                <Link2 size={14} className="search-icon" aria-hidden="true" />
                <input
                  id="base-url-input"
                  type="text"
                  inputMode="url"
                  spellCheck={false}
                  className="base-url-input"
                  placeholder="기준 페이지 URL (선택, 상대 경로 해석 및 Referer용)"
                  value={baseUrlInput}
                  onChange={(e) => setBaseUrlInput(e.target.value)}
                />
              </div>
              <textarea
                id="html-input"
                className="html-textarea"
                spellCheck={false}
                placeholder="브라우저에서 복사한 HTML 소스(Ctrl+U)나 .mp4 / .m3u8 URL이 포함된 텍스트를 붙여넣으세요…"
                value={htmlInput}
                onChange={(e) => setHtmlInput(e.target.value)}
              />
              <div className="html-form-footer">
                <span className="html-form-hint">
                  봇 차단·로그인 페이지도 본인 브라우저의 HTML 소스를 붙여넣으면 분석할 수 있습니다.
                </span>
                <button
                  type="submit"
                  id="extract-html-btn"
                  className="btn-primary"
                  disabled={loading}
                >
                  {loading ? (
                    <>
                      <Loader2 size={16} className="spin" />
                      분석 중…
                    </>
                  ) : (
                    'HTML에서 동영상 찾기'
                  )}
                </button>
              </div>
            </form>
          )}

          {/* Compact download preferences bar */}
          <div className="prefs-bar">
            <label
              className={`pref-toggle ${prefs.directOnly ? 'active' : ''}`}
              title="켜면 프록시 폴백이 필요할 때 자동으로 진행하지 않고 먼저 확인창을 띄웁니다."
            >
              <input
                type="checkbox"
                checked={prefs.directOnly}
                onChange={(e) => updatePrefs({ directOnly: e.target.checked })}
              />
              <ShieldCheck size={13} />
              <span>프록시 사용 전 확인 (Vercel 절약)</span>
            </label>

            <label
              className={`pref-toggle ${prefs.remuxToMp4 ? 'active' : ''}`}
              title="HLS(.ts) 스트림을 브라우저에서 무손실로 .mp4 컨테이너로 변환해 저장합니다."
            >
              <input
                type="checkbox"
                checked={prefs.remuxToMp4}
                onChange={(e) => updatePrefs({ remuxToMp4: e.target.checked })}
              />
              <Film size={13} />
              <span>HLS → MP4 무손실 변환</span>
            </label>
          </div>

          {!isCompact && (
            <>
              <div className="hint-row">
                <div className="hint-formats">
                  <span>지원 형식</span>
                  <span className="mono-chip">MP4</span>
                  <span className="mono-chip">WEBM</span>
                  <span className="mono-chip">MOV</span>
                  <span className="mono-chip">M3U8 (HLS)</span>
                </div>
                <span>홈 화면에 추가(PWA)하면 모바일 공유 메뉴로 바로 열 수 있습니다.</span>
              </div>

              {inputMode === 'url' && history.length > 0 && (
                <div className="history-row">
                  <span className="history-label">최근 검색</span>
                  {history.map((item) => (
                    <button
                      key={item.url}
                      type="button"
                      className="history-chip"
                      onClick={() => {
                        setUrlInput(item.url);
                        void runExtractUrl(item.url);
                      }}
                      title={item.url}
                    >
                      <span>{getHostname(item.url)}</span>
                    </button>
                  ))}
                  <button type="button" className="history-clear" onClick={clearHistoryEntries}>
                    기록 삭제
                  </button>
                </div>
              )}

              <div className="capabilities">
                <div className="cap-item">
                  <h2 className="cap-title">HLS → MP4 무손실 변환</h2>
                  <p className="cap-desc">
                    <code>.m3u8</code> 스트림을 브라우저에서 병합하면서 <code>.mp4</code>로 바로
                    변환해 모바일·PC 기본 플레이어에서 즉시 재생할 수 있습니다.
                  </p>
                </div>
                <div className="cap-item">
                  <h2 className="cap-title">Vercel 한도 보호 & CLI 복사</h2>
                  <p className="cap-desc">
                    직접 전송을 우선 시도하고 프록시 전 확인 옵션을 제공합니다.{' '}
                    <code>ffmpeg</code> / <code>yt-dlp</code> 명령어도 원클릭 복사할 수 있습니다.
                  </p>
                </div>
                <div className="cap-item">
                  <h2 className="cap-title">일괄 분석 · 북마클릿 · PWA</h2>
                  <p className="cap-desc">
                    여러 URL 동시 분석, 북마클릿, 모바일 공유(Share Target)까지 한 곳에서
                    처리합니다.
                  </p>
                </div>
              </div>
            </>
          )}
        </section>

        {error && (
          <div className="alert-error" role="alert">
            <AlertCircle size={18} style={{ flexShrink: 0, marginTop: 1 }} />
            <div>{error}</div>
          </div>
        )}

        {loading && batchProgress && (
          <div className="batch-status">
            <span>
              일괄 분석 진행 중 ({batchProgress.current} / {batchProgress.total})
            </span>
            <Loader2 size={16} className="spin" />
          </div>
        )}

        {loading && (
          <div className="skeleton-wrap" aria-label="동영상을 분석하는 중">
            <div className="skeleton-card" style={{ height: 68 }} />
            <div className="skeleton-card" />
            <div className="skeleton-card" />
          </div>
        )}

        {!loading && batchErrors.length > 0 && (
          <div className="batch-errors" role="status">
            <strong>일부 URL에서 오류가 발생했습니다 ({batchErrors.length}건):</strong>
            {batchErrors.map((msg, idx) => (
              <div key={idx}>• {msg}</div>
            ))}
          </div>
        )}

        {!loading && result && (
          <section aria-live="polite">
            <div className="results-header">
              <div className="page-meta">
                {result.favicon && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={result.favicon}
                    alt=""
                    className="page-favicon"
                    onError={(e) => {
                      e.currentTarget.style.display = 'none';
                    }}
                  />
                )}
                <div className="page-meta-text">
                  <div className="page-title">{result.pageTitle}</div>
                  {hasRealPageUrl ? (
                    <a
                      href={result.pageUrl}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="page-url"
                    >
                      {result.pageUrl}
                    </a>
                  ) : (
                    <span className="page-url">{result.siteName || '분석 결과'}</span>
                  )}
                </div>
              </div>

              <div className="page-actions">
                <span className={`count-pill ${result.videos.length === 0 ? 'zero' : ''}`}>
                  {result.videos.length > 0
                    ? `${result.videos.length}개 동영상 발견`
                    : '직접 파일 없음'}
                </span>
                {hasRealPageUrl && inputMode === 'url' && (
                  <button
                    type="button"
                    id="rescan-btn"
                    className="btn-secondary"
                    onClick={() => void runExtractUrl(result.pageUrl, baseUrlInput || undefined)}
                  >
                    <RotateCw size={14} />
                    다시 분석
                  </button>
                )}
              </div>
            </div>

            {result.warnings.map((warning, idx) => (
              <div key={idx} className="alert-warning">
                <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                <span>{warning}</span>
              </div>
            ))}

            {result.videos.length > 0 && (
              <div className="controls-bar">
                <div className="filter-bar" role="tablist" aria-label="동영상 형식 필터">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={filter === 'all'}
                    className={`filter-tab ${filter === 'all' ? 'active' : ''}`}
                    onClick={() => setFilter('all')}
                  >
                    전체 ({counts.all})
                  </button>
                  {counts.direct > 0 && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={filter === 'direct'}
                      className={`filter-tab ${filter === 'direct' ? 'active' : ''}`}
                      onClick={() => setFilter('direct')}
                    >
                      직접 ({counts.direct})
                    </button>
                  )}
                  {counts.mp4 > 0 && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={filter === 'mp4'}
                      className={`filter-tab ${filter === 'mp4' ? 'active' : ''}`}
                      onClick={() => setFilter('mp4')}
                    >
                      MP4 ({counts.mp4})
                    </button>
                  )}
                  {counts.webm > 0 && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={filter === 'webm'}
                      className={`filter-tab ${filter === 'webm' ? 'active' : ''}`}
                      onClick={() => setFilter('webm')}
                    >
                      WEBM ({counts.webm})
                    </button>
                  )}
                  {counts.hls > 0 && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={filter === 'hls'}
                      className={`filter-tab ${filter === 'hls' ? 'active' : ''}`}
                      onClick={() => setFilter('hls')}
                    >
                      HLS ({counts.hls})
                    </button>
                  )}
                </div>

                <div className="controls-right">
                  {result.videos.length > 1 && (
                    <label className={`pref-toggle ${collapseLowQuality ? 'active' : ''}`}>
                      <input
                        type="checkbox"
                        checked={collapseLowQuality}
                        onChange={(e) => setCollapseLowQuality(e.target.checked)}
                      />
                      <span>
                        중복 저화질 접기
                        {collapsedCount > 0 ? ` (${collapsedCount})` : ''}
                      </span>
                    </label>
                  )}

                  <select
                    aria-label="정렬 기준"
                    className="sort-select"
                    value={sortMode}
                    onChange={(e) => setSortMode(e.target.value as SortMode)}
                  >
                    <option value="default">기본 정렬</option>
                    <option value="resolution">해상도 높은 순</option>
                    <option value="size">파일 크기/비트레이트 순</option>
                  </select>
                </div>
              </div>
            )}

            {visibleVideos.length > 0 ? (
              <div className="video-list">
                {visibleVideos.map((video) => {
                  const hlsState = hlsStates[video.id];
                  const isHlsDownloading =
                    hlsState !== null && hlsState !== undefined && hlsState !== 'error';
                  const durationLabel = formatDuration(video.durationSeconds);
                  const bwLabel = formatBandwidth(video.bandwidth);
                  const percent =
                    isHlsDownloading && hlsState.total > 0
                      ? Math.round((hlsState.completed / hlsState.total) * 100)
                      : 0;
                  const etaLabel = isHlsDownloading ? formatEta(hlsState.etaSeconds) : null;
                  const currentFilename = getVideoFilename(video);
                  const isEditingName = editingFilenameId === video.id;
                  const isStarred = favoriteUrlSet.has(video.url);
                  const refererForVideo = getEffectiveReferer(video.url);

                  return (
                    <article key={video.id} className="video-card">
                      <button
                        type="button"
                        className="thumb-wrap"
                        onClick={() => {
                          if (!video.isHls) {
                            setPreviewVideo(video);
                          } else {
                            window.open(video.url, '_blank', 'noopener,noreferrer');
                          }
                        }}
                        title={video.isHls ? '플레이리스트 새 탭에서 열기' : '미리보기'}
                      >
                        {video.poster ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={video.poster}
                            alt={video.title}
                            className="thumb-img"
                            loading="lazy"
                            onError={(e) => {
                              e.currentTarget.style.display = 'none';
                            }}
                          />
                        ) : (
                          <Film size={24} className="thumb-placeholder" />
                        )}
                        <span className="thumb-play">
                          <span className="thumb-play-circle">
                            {video.isHls ? (
                              <ExternalLink size={15} />
                            ) : (
                              <Play size={15} fill="white" />
                            )}
                          </span>
                        </span>
                        {durationLabel && <span className="thumb-duration">{durationLabel}</span>}
                      </button>

                      <div className="video-info">
                        <div className="filename-row">
                          {isEditingName ? (
                            <input
                              type="text"
                              className="filename-input"
                              value={customFilenames[video.id] ?? video.filename}
                              autoFocus
                              aria-label="저장할 파일명 편집"
                              onChange={(e) =>
                                setCustomFilenames((prev) => ({
                                  ...prev,
                                  [video.id]: e.target.value,
                                }))
                              }
                              onBlur={() => setEditingFilenameId(null)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === 'Escape') {
                                  setEditingFilenameId(null);
                                }
                              }}
                            />
                          ) : (
                            <>
                              <div className="video-title" title={currentFilename}>
                                {currentFilename}
                              </div>
                              <button
                                type="button"
                                className="filename-edit-btn"
                                onClick={() => setEditingFilenameId(video.id)}
                                title="파일명 수정"
                                aria-label="파일명 수정"
                              >
                                <Pencil size={13} />
                              </button>
                            </>
                          )}
                        </div>

                        <div className="video-url" title={video.url}>
                          {video.url}
                        </div>

                        <div className="badge-row">
                          <span className={`badge format ${video.isHls ? 'hls' : ''}`}>
                            {video.format === 'unknown' ? 'VIDEO' : video.format}
                          </span>
                          {video.resolutionLabel && (
                            <span className="badge">{video.resolutionLabel}</span>
                          )}
                          {!video.isHls && (
                            <span className="badge">{formatBytes(video.sizeBytes)}</span>
                          )}
                          {video.isHls && bwLabel && <span className="badge">{bwLabel}</span>}
                          <span className="badge source">{getSourceLabel(video.source)}</span>
                          {video.isHls &&
                            (hlsModes[video.id] || (isHlsDownloading ? hlsState.mode : null)) && (
                              <span
                                className={`badge ${
                                  (isHlsDownloading ? hlsState.mode : hlsModes[video.id]) ===
                                  'direct'
                                    ? 'mode-direct'
                                    : 'mode-proxy'
                                }`}
                                title={
                                  (isHlsDownloading ? hlsState.mode : hlsModes[video.id]) ===
                                  'direct'
                                    ? '브라우저가 CDN에서 직접 받아 Vercel 전송량을 소모하지 않습니다.'
                                    : 'CORS 또는 헤더 제한으로 Vercel 서버 프록시를 경유합니다.'
                                }
                              >
                                {(isHlsDownloading ? hlsState.mode : hlsModes[video.id]) ===
                                'direct'
                                  ? '브라우저 직접 · Vercel 0B'
                                  : '프록시 폴백 · Vercel 경유'}
                              </span>
                            )}
                        </div>

                        <div className="card-cli-row">
                          <button
                            type="button"
                            className="cli-chip-btn"
                            onClick={() =>
                              void copyText(
                                buildFfmpegCommand(video.url, refererForVideo, currentFilename),
                                'ffmpeg 명령어를 복사했습니다 (Referer 포함).',
                                `ff:${video.id}`
                              )
                            }
                            title="PC / Termux / a-Shell용 ffmpeg 명령어 복사"
                          >
                            {copiedId === `ff:${video.id}` ? (
                              <Check size={11} />
                            ) : (
                              <Terminal size={11} />
                            )}
                            ffmpeg 복사
                          </button>
                          <button
                            type="button"
                            className="cli-chip-btn"
                            onClick={() =>
                              void copyText(
                                buildYtDlpCommand(video.url, refererForVideo, currentFilename),
                                'yt-dlp 명령어를 복사했습니다.',
                                `yt:${video.id}`
                              )
                            }
                            title="yt-dlp 명령어 복사"
                          >
                            {copiedId === `yt:${video.id}` ? (
                              <Check size={11} />
                            ) : (
                              <Terminal size={11} />
                            )}
                            yt-dlp 복사
                          </button>
                        </div>

                        {isHlsDownloading && (
                          <div className="hls-progress">
                            <div className="progress-track">
                              <div
                                className={`progress-fill ${hlsState.mode}`}
                                style={{ width: `${hlsState.stage === 'remuxing' ? 100 : percent}%` }}
                              />
                            </div>
                            <div className="progress-label">
                              <span>
                                {hlsState.stage === 'remuxing'
                                  ? 'MP4 컨테이너로 무손실 변환 중…'
                                  : `${
                                      hlsState.mode === 'direct'
                                        ? '브라우저 직접'
                                        : '프록시 폴백'
                                    } · ${hlsState.completed}/${hlsState.total} (${formatSpeed(
                                      hlsState.bytesPerSec
                                    )})`}
                              </span>
                              <span>
                                {percent}% · {formatBytes(hlsState.bytes)}
                                {etaLabel ? ` · ${etaLabel}` : ''}
                              </span>
                            </div>
                          </div>
                        )}
                      </div>

                      <div className="video-actions">
                        <button
                          type="button"
                          className={`btn-secondary star-btn ${isStarred ? 'starred' : ''}`}
                          onClick={() => {
                            const added = toggleFavoriteVideo(
                              video,
                              refererForVideo,
                              currentFilename
                            );
                            showToast(added ? '즐겨찾기에 추가했습니다.' : '즐겨찾기에서 제거했습니다.');
                          }}
                          title={isStarred ? '즐겨찾기 해제' : '즐겨찾기 추가'}
                          aria-label={isStarred ? '즐겨찾기 해제' : '즐겨찾기 추가'}
                        >
                          <Star size={14} fill={isStarred ? 'currentColor' : 'none'} />
                        </button>

                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={() =>
                            void copyText(video.url, '동영상 URL을 복사했습니다.', video.id)
                          }
                          title="원본 URL 복사"
                          aria-label="원본 URL 복사"
                        >
                          {copiedId === video.id ? <Check size={14} /> : <Copy size={14} />}
                        </button>

                        {!video.isHls && (
                          <button
                            type="button"
                            className="btn-secondary"
                            onClick={() => setPreviewVideo(video)}
                            title="미리보기"
                          >
                            <Play size={13} />
                            미리보기
                          </button>
                        )}

                        {video.isHls ? (
                          <button
                            type="button"
                            className="btn-download"
                            onClick={() => void handleHlsDownload(video)}
                          >
                            {isHlsDownloading ? (
                              <>
                                <X size={14} />
                                취소
                              </>
                            ) : (
                              <>
                                <ArrowDownToLine size={14} />
                                {prefs.remuxToMp4 ? 'MP4 저장' : 'TS 저장'}
                              </>
                            )}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn-download"
                            onClick={() => void handleDirectDownload(video)}
                          >
                            <ArrowDownToLine size={14} />
                            다운로드
                          </button>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            ) : (
              <div className="empty-results">
                <h3>조건에 맞는 동영상이 없습니다.</h3>
                <p>
                  필터를 초기화하거나, 상단의 <strong>북마클릿</strong> /{' '}
                  <strong>HTML 붙여넣기</strong> 모드를 이용해 보세요.
                </p>
              </div>
            )}

            {result.embeds.length > 0 && (
              <div className="embed-section">
                <div className="embed-heading">
                  <Info size={15} />
                  감지된 외부 임베드 플레이어 ({result.embeds.length})
                </div>
                <div className="embed-list">
                  {result.embeds.map((embed) => (
                    <div key={embed.url} className="embed-item">
                      <div className="embed-info">
                        <div className="embed-provider">{embed.provider}</div>
                        <div className="embed-note">{embed.note}</div>
                      </div>
                      <a
                        href={embed.url}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="btn-secondary"
                      >
                        <ExternalLink size={13} />
                        원본 열기
                      </a>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}
      </main>

      <footer className="footer">
        <span>vdown · Vercel 서버리스 호환 Next.js PWA</span>
        <span>저작권 및 각 웹사이트의 이용 약관을 준수하여 사용해 주세요.</span>
      </footer>

      {/* Video Preview Modal */}
      {previewVideo && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="동영상 미리보기"
          onClick={() => setPreviewVideo(null)}
        >
          <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="modal-title">{getVideoFilename(previewVideo)}</div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setPreviewVideo(null)}
                aria-label="닫기"
              >
                <X size={18} />
              </button>
            </div>
            <div className="modal-video-wrap">
              <video
                src={previewSrc}
                poster={previewVideo.poster || undefined}
                controls
                autoPlay
                playsInline
                className="modal-video"
              />
            </div>
            <div className="modal-footer">
              <span className="mono-chip">
                {previewVideo.format.toUpperCase()}
                {previewVideo.resolutionLabel ? ` · ${previewVideo.resolutionLabel}` : ''}
                {previewVideo.sizeBytes ? ` · ${formatBytes(previewVideo.sizeBytes)}` : ''}
              </span>
              <button
                type="button"
                className="btn-download"
                onClick={() => void handleDirectDownload(previewVideo)}
              >
                <ArrowDownToLine size={14} />
                이 파일 다운로드
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bookmarklet Modal */}
      {showBookmarklet && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="브라우저 북마클릿"
          onClick={() => setShowBookmarklet(false)}
        >
          <div
            className="modal-panel"
            style={{ maxWidth: 620 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <div className="modal-title">vdown 브라우저 북마클릿</div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setShowBookmarklet(false)}
                aria-label="닫기"
              >
                <X size={18} />
              </button>
            </div>
            <div className="modal-body">
              <p>
                현재 브라우저 탭에서 이미 재생·로드된 <code>.m3u8</code> / <code>.mp4</code>{' '}
                주소를 모두 찾아 <code>vdown</code>으로 한 번에 넘겨줍니다.
              </p>

              <ol className="bookmarklet-steps">
                <li>PC: 아래 빨간 버튼을 북마크 바로 드래그하세요.</li>
                <li>모바일: <strong>코드 복사</strong> 후 아무 북마크의 URL을 교체해 저장하세요.</li>
                <li>영상을 재생한 페이지에서 북마크를 실행하면 <code>vdown</code>이 자동 분석합니다.</li>
              </ol>

              <div className="bookmarklet-drag-row">
                <a
                  href={bookmarkletHref}
                  className="bookmarklet-drag-link"
                  onClick={(e) => {
                    e.preventDefault();
                    showToast('이 버튼을 브라우저 북마크 바로 드래그하거나 코드를 복사하세요.');
                  }}
                >
                  <Bookmark size={14} />
                  vdown 추출
                </a>
                <button
                  type="button"
                  id="copy-bookmarklet-btn"
                  className="btn-secondary"
                  onClick={() => void handleCopyBookmarklet()}
                >
                  {copiedBookmarklet ? <Check size={14} /> : <Copy size={14} />}
                  {copiedBookmarklet ? '복사됨' : '코드 복사'}
                </button>
              </div>

              <textarea
                className="bookmarklet-code"
                readOnly
                value={bookmarkletHref}
                aria-label="북마클릿 코드"
                onFocus={(e) => e.currentTarget.select()}
              />

              <p className="bookmarklet-note">
                현재 접속 주소(<code>{origin}</code>) 기준으로 생성됩니다.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Library Modal (Favorites & Download History) */}
      {showLibrary && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="보관함"
          onClick={() => setShowLibrary(false)}
        >
          <div
            className="modal-panel"
            style={{ maxWidth: 660 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <div className="modal-title">보관함 (즐겨찾기 & 다운로드 기록)</div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setShowLibrary(false)}
                aria-label="닫기"
              >
                <X size={18} />
              </button>
            </div>

            <div className="library-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={libraryTab === 'favorites'}
                className={`filter-tab ${libraryTab === 'favorites' ? 'active' : ''}`}
                onClick={() => setLibraryTab('favorites')}
              >
                즐겨찾기 ({favorites.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={libraryTab === 'downloads'}
                className={`filter-tab ${libraryTab === 'downloads' ? 'active' : ''}`}
                onClick={() => setLibraryTab('downloads')}
              >
                다운로드 기록 ({downloads.length})
              </button>
            </div>

            <div className="library-list">
              {libraryTab === 'favorites' ? (
                favorites.length > 0 ? (
                  favorites.map((fav) => (
                    <div key={fav.url} className="library-item">
                      <div className="library-item-info">
                        <div className="library-item-title" title={fav.filename}>
                          {fav.filename}
                        </div>
                        <div className="library-item-meta">
                          <span>{fav.format.toUpperCase()}</span>
                          {fav.resolutionLabel && <span>· {fav.resolutionLabel}</span>}
                          <span>· {getHostname(fav.url)}</span>
                          <span>· {formatRelativeDate(fav.savedAt)}</span>
                        </div>
                      </div>
                      <div className="library-item-actions">
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={() =>
                            void copyText(
                              buildFfmpegCommand(fav.url, fav.referer, fav.filename),
                              'ffmpeg 명령어를 복사했습니다.'
                            )
                          }
                          title="ffmpeg 명령어 복사"
                        >
                          <Terminal size={13} />
                        </button>
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={() => {
                            setShowLibrary(false);
                            setInputMode('url');
                            setUrlInput(fav.url);
                            setBaseUrlInput(fav.referer);
                            void runExtractUrl(fav.url, fav.referer);
                          }}
                          title="다시 열기"
                        >
                          <RotateCw size={13} />
                          열기
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          onClick={() => removeFavoriteByUrl(fav.url)}
                          title="삭제"
                          aria-label="즐겨찾기 삭제"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="library-empty">
                    저장된 즐겨찾기가 없습니다. 영상 카드의 별표(★) 버튼으로 추가해 보세요.
                  </div>
                )
              ) : downloads.length > 0 ? (
                <>
                  {downloads.map((rec) => (
                    <div key={`${rec.url}:${rec.downloadedAt}`} className="library-item">
                      <div className="library-item-info">
                        <div className="library-item-title" title={rec.filename}>
                          {rec.filename}
                        </div>
                        <div className="library-item-meta">
                          <span>{rec.format.toUpperCase()}</span>
                          {rec.resolutionLabel && <span>· {rec.resolutionLabel}</span>}
                          {rec.sizeBytes && <span>· {formatBytes(rec.sizeBytes)}</span>}
                          <span>· {rec.mode === 'direct' ? '브라우저 직접' : '프록시'}</span>
                          <span>· {formatRelativeDate(rec.downloadedAt)}</span>
                        </div>
                      </div>
                      <div className="library-item-actions">
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={() =>
                            void copyText(
                              buildFfmpegCommand(rec.url, rec.referer, rec.filename),
                              'ffmpeg 명령어를 복사했습니다.'
                            )
                          }
                          title="ffmpeg 명령어 복사"
                        >
                          <Terminal size={13} />
                        </button>
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={() => {
                            setShowLibrary(false);
                            setInputMode('url');
                            setUrlInput(rec.url);
                            setBaseUrlInput(rec.referer);
                            void runExtractUrl(rec.url, rec.referer);
                          }}
                        >
                          <ArrowDownToLine size={13} />
                          다시 받기
                        </button>
                      </div>
                    </div>
                  ))}
                  <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 6 }}>
                    <button
                      type="button"
                      className="history-clear"
                      onClick={() => {
                        clearDownloadRecords();
                        showToast('다운로드 기록을 모두 삭제했습니다.');
                      }}
                    >
                      기록 전체 삭제
                    </button>
                  </div>
                </>
              ) : (
                <div className="library-empty">아직 다운로드 기록이 없습니다.</div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Modal (Proxy Guard & Large Download Warning) */}
      {confirmDialog && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={confirmDialog.title}
          onClick={() => closeConfirm(false)}
        >
          <div
            className="modal-panel"
            style={{ maxWidth: 460 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <div className="modal-title">{confirmDialog.title}</div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => closeConfirm(false)}
                aria-label="닫기"
              >
                <X size={18} />
              </button>
            </div>
            <div className="modal-body">
              <p>{confirmDialog.message}</p>
            </div>
            <div className="confirm-actions">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => closeConfirm(false)}
              >
                {confirmDialog.cancelLabel}
              </button>
              <button
                type="button"
                className="btn-primary"
                onClick={() => closeConfirm(true)}
              >
                {confirmDialog.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className="toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  );
}

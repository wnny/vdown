'use client';

import React, { useCallback, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDownToLine,
  Check,
  ClipboardPaste,
  Copy,
  ExternalLink,
  Film,
  Info,
  Link2,
  Loader2,
  Play,
  RotateCw,
  X,
} from 'lucide-react';
import type { ExtractResponse, VideoItem } from '@/lib/types';
import {
  formatBandwidth,
  formatBytes,
  formatDuration,
  getHostname,
  getSourceLabel,
} from '@/lib/format-client';
import { downloadHlsStream, type HlsProgress } from '@/lib/hls-downloader';

const HISTORY_STORAGE_KEY = 'vdown:history:v1';
const HISTORY_EVENT = 'vdown:history-change';
const MAX_HISTORY = 5;
const EMPTY_HISTORY: HistoryEntry[] = [];

interface HistoryEntry {
  url: string;
  title: string;
}

type FilterMode = 'all' | 'direct' | 'hls';

let cachedRawHistory: string | null | undefined;
let cachedParsedHistory: HistoryEntry[] = EMPTY_HISTORY;

function subscribeHistory(onStoreChange: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const handler = () => onStoreChange();
  window.addEventListener('storage', handler);
  window.addEventListener(HISTORY_EVENT, handler);
  return () => {
    window.removeEventListener('storage', handler);
    window.removeEventListener(HISTORY_EVENT, handler);
  };
}

function getHistorySnapshot(): HistoryEntry[] {
  if (typeof window === 'undefined') return EMPTY_HISTORY;
  try {
    const raw = window.localStorage.getItem(HISTORY_STORAGE_KEY);
    if (raw !== cachedRawHistory) {
      cachedRawHistory = raw;
      if (!raw) {
        cachedParsedHistory = EMPTY_HISTORY;
      } else {
        const parsed = JSON.parse(raw) as unknown;
        cachedParsedHistory = Array.isArray(parsed)
          ? (parsed as HistoryEntry[]).slice(0, MAX_HISTORY)
          : EMPTY_HISTORY;
      }
    }
    return cachedParsedHistory;
  } catch {
    return EMPTY_HISTORY;
  }
}

function getServerHistorySnapshot(): HistoryEntry[] {
  return EMPTY_HISTORY;
}

export default function VdownApp() {
  const [urlInput, setUrlInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ExtractResponse | null>(null);
  const [filter, setFilter] = useState<FilterMode>('all');
  const history = useSyncExternalStore(
    subscribeHistory,
    getHistorySnapshot,
    getServerHistorySnapshot
  );
  const [previewVideo, setPreviewVideo] = useState<VideoItem | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [hlsStates, setHlsStates] = useState<Record<string, HlsProgress | 'error' | null>>({});

  const hlsAbortRefs = useRef<Record<string, AbortController>>({});
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, 2600);
  }, []);

  const saveHistory = useCallback((entry: HistoryEntry) => {
    try {
      const current = getHistorySnapshot();
      const next = [entry, ...current.filter((item) => item.url !== entry.url)].slice(0, MAX_HISTORY);
      const raw = JSON.stringify(next);
      window.localStorage.setItem(HISTORY_STORAGE_KEY, raw);
      cachedRawHistory = raw;
      cachedParsedHistory = next;
      window.dispatchEvent(new Event(HISTORY_EVENT));
    } catch {
      // ignore storage errors
    }
  }, []);

  const clearHistory = useCallback(() => {
    try {
      window.localStorage.removeItem(HISTORY_STORAGE_KEY);
      cachedRawHistory = null;
      cachedParsedHistory = EMPTY_HISTORY;
      window.dispatchEvent(new Event(HISTORY_EVENT));
    } catch {
      // ignore
    }
  }, []);

  const runExtract = useCallback(
    async (targetUrl: string) => {
      const trimmed = targetUrl.trim();
      if (!trimmed) {
        setError('분석할 웹사이트 또는 동영상 URL을 입력해 주세요.');
        return;
      }

      setLoading(true);
      setError(null);
      setFilter('all');

      try {
        const res = await fetch('/api/extract', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: trimmed }),
        });

        const data = (await res.json()) as ExtractResponse & { error?: string };
        if (!res.ok) {
          throw new Error(data.error || '동영상을 찾는 중 오류가 발생했습니다.');
        }

        setResult(data);
        setUrlInput(data.pageUrl);
        saveHistory({
          url: data.pageUrl,
          title: data.pageTitle || getHostname(data.pageUrl),
        });
      } catch (err) {
        setResult(null);
        setError(err instanceof Error ? err.message : '요청을 처리하지 못했습니다.');
      } finally {
        setLoading(false);
      }
    },
    [saveHistory]
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runExtract(urlInput);
  };

  const handlePaste = async () => {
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

  const handleCopyUrl = async (video: VideoItem) => {
    try {
      await navigator.clipboard.writeText(video.url);
      setCopiedId(video.id);
      showToast('동영상 URL을 복사했습니다.');
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === video.id ? null : prev));
      }, 1800);
    } catch {
      showToast('URL 복사에 실패했습니다.');
    }
  };

  const handleDirectDownload = (video: VideoItem) => {
    const params = new URLSearchParams({
      url: video.url,
      filename: video.filename,
      referer: result?.pageUrl || video.url,
    });
    const downloadUrl = `/api/download?${params.toString()}`;
    const anchor = document.createElement('a');
    anchor.href = downloadUrl;
    anchor.download = video.filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    showToast(`다운로드를 시작했습니다: ${video.filename}`);
  };

  const handleHlsDownload = async (video: VideoItem) => {
    // Cancel if already running
    if (hlsAbortRefs.current[video.id]) {
      hlsAbortRefs.current[video.id].abort();
      delete hlsAbortRefs.current[video.id];
      setHlsStates((prev) => ({ ...prev, [video.id]: null }));
      showToast('HLS 다운로드를 취소했습니다.');
      return;
    }

    const controller = new AbortController();
    hlsAbortRefs.current[video.id] = controller;
    setHlsStates((prev) => ({
      ...prev,
      [video.id]: { completed: 0, total: 1, bytes: 0 },
    }));

    try {
      const done = await downloadHlsStream({
        playlistUrl: video.url,
        referer: result?.pageUrl || video.url,
        filename: video.filename,
        signal: controller.signal,
        onProgress: (progress) => {
          setHlsStates((prev) => ({ ...prev, [video.id]: progress }));
        },
      });
      showToast(`병합 완료 (${formatBytes(done.bytes)}): ${done.filename}`);
      setHlsStates((prev) => ({ ...prev, [video.id]: null }));
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      setHlsStates((prev) => ({ ...prev, [video.id]: 'error' }));
      showToast(err instanceof Error ? err.message : 'HLS 다운로드에 실패했습니다.');
    } finally {
      delete hlsAbortRefs.current[video.id];
    }
  };

  const filteredVideos = useMemo(() => {
    if (!result) return [];
    if (filter === 'direct') return result.videos.filter((v) => !v.isHls);
    if (filter === 'hls') return result.videos.filter((v) => v.isHls);
    return result.videos;
  }, [result, filter]);

  const directCount = useMemo(
    () => (result ? result.videos.filter((v) => !v.isHls).length : 0),
    [result]
  );
  const hlsCount = useMemo(
    () => (result ? result.videos.filter((v) => v.isHls).length : 0),
    [result]
  );

  const previewSrc = useMemo(() => {
    if (!previewVideo) return '';
    const params = new URLSearchParams({
      url: previewVideo.url,
      referer: result?.pageUrl || previewVideo.url,
    });
    return `/api/proxy?${params.toString()}`;
  }, [previewVideo, result]);

  const isCompact = Boolean(result || loading);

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
            setUrlInput('');
          }}
        >
          <span className="brand-mark" aria-hidden="true">
            <ArrowDownToLine size={16} strokeWidth={2.4} />
          </span>
          <span>vdown</span>
        </button>
        <div className="topbar-meta">
          <span>웹 동영상 추출 도구</span>
        </div>
      </header>

      <main className="main-container">
        <section className={`hero ${isCompact ? 'compact' : ''}`}>
          <h1 className="hero-title">
            {isCompact ? '다른 웹사이트 URL 분석' : '웹사이트의 동영상을 찾아 바로 다운로드하세요.'}
          </h1>
          <p className="hero-subtitle">
            웹페이지 주소나 직접 미디어 링크를 붙여넣으면 MP4, WebM, MOV, HLS(.m3u8) 영상을
            자동으로 추출하고 미리보기 및 다운로드를 지원합니다.
          </p>

          <form className="search-form" onSubmit={handleSubmit}>
            <Link2 size={18} className="search-icon" aria-hidden="true" />
            <input
              id="url-input"
              type="text"
              inputMode="url"
              autoComplete="url"
              spellCheck={false}
              className="search-input"
              placeholder="https://example.com/page-with-video"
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
              onClick={handlePaste}
              title="클립보드 붙여넣기"
              aria-label="클립보드 붙여넣기"
            >
              <ClipboardPaste size={16} />
            </button>
            <button
              type="submit"
              id="extract-btn"
              className="btn-primary"
              disabled={loading}
            >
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
                <span>직접 동영상 URL도 바로 붙여넣을 수 있습니다.</span>
              </div>

              {history.length > 0 && (
                <div className="history-row">
                  <span className="history-label">최근 검색</span>
                  {history.map((item) => (
                    <button
                      key={item.url}
                      type="button"
                      className="history-chip"
                      onClick={() => {
                        setUrlInput(item.url);
                        void runExtract(item.url);
                      }}
                      title={item.url}
                    >
                      <span>{getHostname(item.url)}</span>
                    </button>
                  ))}
                  <button type="button" className="history-clear" onClick={clearHistory}>
                    기록 삭제
                  </button>
                </div>
              )}

              <div className="capabilities">
                <div className="cap-item">
                  <h2 className="cap-title">다중 추출 엔진</h2>
                  <p className="cap-desc">
                    HTML <code>&lt;video&gt;</code>, <code>&lt;source&gt;</code>, OpenGraph, JSON-LD,
                    인라인 스크립트를 함께 스캔해 숨겨진 영상까지 찾습니다.
                  </p>
                </div>
                <div className="cap-item">
                  <h2 className="cap-title">HLS 화질 선택 & 병합</h2>
                  <p className="cap-desc">
                    <code>.m3u8</code> 마스터 플레이리스트를 분석해 해상도별 목록을 보여주고,
                    브라우저에서 세그먼트를 하나로 병합해 저장합니다.
                  </p>
                </div>
                <div className="cap-item">
                  <h2 className="cap-title">즉시 미리보기 & 스트리밍</h2>
                  <p className="cap-desc">
                    다운로드 전에 인페이지 플레이어로 영상을 먼저 확인하고, Referer 헤더를 유지해
                    안정적으로 내려받습니다.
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

        {loading && (
          <div className="skeleton-wrap" aria-label="동영상을 분석하는 중">
            <div className="skeleton-card" style={{ height: 68 }} />
            <div className="skeleton-card" />
            <div className="skeleton-card" />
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
                  <a
                    href={result.pageUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="page-url"
                  >
                    {result.pageUrl}
                  </a>
                </div>
              </div>

              <div className="page-actions">
                <span className={`count-pill ${result.videos.length === 0 ? 'zero' : ''}`}>
                  {result.videos.length > 0
                    ? `${result.videos.length}개 동영상 발견`
                    : '직접 파일 없음'}
                </span>
                <button
                  type="button"
                  id="rescan-btn"
                  className="btn-secondary"
                  onClick={() => void runExtract(result.pageUrl)}
                >
                  <RotateCw size={14} />
                  다시 분석
                </button>
              </div>
            </div>

            {result.warnings.map((warning, idx) => (
              <div key={idx} className="alert-warning">
                <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                <span>{warning}</span>
              </div>
            ))}

            {result.videos.length > 0 && directCount > 0 && hlsCount > 0 && (
              <div className="filter-bar" role="tablist" aria-label="동영상 형식 필터">
                <button
                  type="button"
                  role="tab"
                  aria-selected={filter === 'all'}
                  className={`filter-tab ${filter === 'all' ? 'active' : ''}`}
                  onClick={() => setFilter('all')}
                >
                  전체 ({result.videos.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={filter === 'direct'}
                  className={`filter-tab ${filter === 'direct' ? 'active' : ''}`}
                  onClick={() => setFilter('direct')}
                >
                  직접 파일 ({directCount})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={filter === 'hls'}
                  className={`filter-tab ${filter === 'hls' ? 'active' : ''}`}
                  onClick={() => setFilter('hls')}
                >
                  HLS 스트림 ({hlsCount})
                </button>
              </div>
            )}

            {filteredVideos.length > 0 ? (
              <div className="video-list">
                {filteredVideos.map((video) => {
                  const hlsState = hlsStates[video.id];
                  const isHlsDownloading =
                    hlsState !== null && hlsState !== undefined && hlsState !== 'error';
                  const durationLabel = formatDuration(video.durationSeconds);
                  const bwLabel = formatBandwidth(video.bandwidth);
                  const percent =
                    isHlsDownloading && hlsState.total > 0
                      ? Math.round((hlsState.completed / hlsState.total) * 100)
                      : 0;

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
                            {video.isHls ? <ExternalLink size={15} /> : <Play size={15} fill="white" />}
                          </span>
                        </span>
                        {durationLabel && <span className="thumb-duration">{durationLabel}</span>}
                      </button>

                      <div className="video-info">
                        <div className="video-title" title={video.filename}>
                          {video.filename}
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
                          {!video.isHls && <span className="badge">{formatBytes(video.sizeBytes)}</span>}
                          {video.isHls && bwLabel && <span className="badge">{bwLabel}</span>}
                          <span className="badge source">{getSourceLabel(video.source)}</span>
                        </div>

                        {isHlsDownloading && (
                          <div className="hls-progress">
                            <div className="progress-track">
                              <div className="progress-fill" style={{ width: `${percent}%` }} />
                            </div>
                            <div className="progress-label">
                              <span>
                                세그먼트 병합 중 ({hlsState.completed}/{hlsState.total})
                              </span>
                              <span>
                                {percent}% · {formatBytes(hlsState.bytes)}
                              </span>
                            </div>
                          </div>
                        )}
                      </div>

                      <div className="video-actions">
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={() => void handleCopyUrl(video)}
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
                                HLS 저장
                              </>
                            )}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn-download"
                            onClick={() => handleDirectDownload(video)}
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
                <h3>직접 다운로드 가능한 동영상을 찾지 못했습니다.</h3>
                <p>
                  동영상이 JavaScript로 동적으로 로드되거나(SPA), 로그인/토큰 인증 또는 DRM 보호가
                  적용된 페이지일 수 있습니다. 개발자 도구 네트워크 탭에서 찾은{' '}
                  <code>.mp4</code> 또는 <code>.m3u8</code> 주소를 직접 붙여넣어 보세요.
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
        <span>vdown · Vercel 서버리스 호환 Next.js 웹 앱</span>
        <span>저작권 및 각 웹사이트의 이용 약관을 준수하여 사용해 주세요.</span>
      </footer>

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
              <div className="modal-title">{previewVideo.filename}</div>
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
                onClick={() => handleDirectDownload(previewVideo)}
              >
                <ArrowDownToLine size={14} />
                이 파일 다운로드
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

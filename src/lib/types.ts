export type VideoFormat = 'mp4' | 'webm' | 'mov' | 'm4v' | 'ogv' | 'm3u8' | 'mkv' | 'unknown';

export type VideoSource =
  | 'direct'
  | 'video-tag'
  | 'opengraph'
  | 'twitter-card'
  | 'json-ld'
  | 'link'
  | 'script'
  | 'hls-variant';

export interface VideoItem {
  id: string;
  url: string;
  title: string;
  filename: string;
  format: VideoFormat;
  mimeType: string | null;
  source: VideoSource;
  isHls: boolean;
  width: number | null;
  height: number | null;
  resolutionLabel: string | null;
  bandwidth: number | null;
  sizeBytes: number | null;
  durationSeconds: number | null;
  poster: string | null;
  parentPlaylistUrl?: string;
}

export interface EmbedItem {
  provider: string;
  url: string;
  title: string | null;
  note: string;
}

export interface ExtractResponse {
  pageUrl: string;
  pageTitle: string;
  siteName: string | null;
  favicon: string | null;
  thumbnail: string | null;
  videos: VideoItem[];
  embeds: EmbedItem[];
  warnings: string[];
  scannedAt: string;
}

export interface ExtractErrorResponse {
  error: string;
  details?: string;
}

import { NextRequest, NextResponse } from 'next/server';
import {
  DEFAULT_USER_AGENT,
  assertSafeRemoteUrl,
  encodeContentDisposition,
  sanitizeFilename,
} from '@/lib/url-safety';

export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const targetUrl = request.nextUrl.searchParams.get('url');
  const filenameParam = request.nextUrl.searchParams.get('filename') || 'video.mp4';
  const refererParam = request.nextUrl.searchParams.get('referer');

  if (!targetUrl) {
    return NextResponse.json({ error: '다운로드할 URL이 없습니다.' }, { status: 400 });
  }

  try {
    const safeTarget = await assertSafeRemoteUrl(targetUrl);
    const headers: Record<string, string> = {
      'User-Agent': DEFAULT_USER_AGENT,
      Accept: '*/*',
    };

    if (refererParam) {
      try {
        const refUrl = new URL(refererParam);
        headers.Referer = refUrl.toString();
        headers.Origin = refUrl.origin;
      } catch {
        headers.Referer = safeTarget.origin;
      }
    } else {
      headers.Referer = safeTarget.origin;
    }

    const upstream = await fetch(safeTarget.toString(), {
      method: 'GET',
      headers,
      redirect: 'follow',
    });

    if (!upstream.ok || !upstream.body) {
      return NextResponse.json(
        { error: `원본 서버에서 파일을 가져올 수 없습니다 (HTTP ${upstream.status}).` },
        { status: upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502 }
      );
    }

    const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
    const contentLength = upstream.headers.get('content-length');
    const filename = sanitizeFilename(filenameParam);

    const responseHeaders = new Headers({
      'Content-Type': contentType,
      'Content-Disposition': encodeContentDisposition(filename),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });

    if (contentLength) {
      responseHeaders.set('Content-Length', contentLength);
    }

    return new Response(upstream.body, {
      status: 200,
      headers: responseHeaders,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : '다운로드 중 오류가 발생했습니다.';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

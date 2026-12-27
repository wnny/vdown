import { NextRequest, NextResponse } from 'next/server';
import { DEFAULT_USER_AGENT, assertSafeRemoteUrl } from '@/lib/url-safety';

export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const targetUrl = request.nextUrl.searchParams.get('url');
  const refererParam = request.nextUrl.searchParams.get('referer');

  if (!targetUrl) {
    return NextResponse.json({ error: '프록시할 URL이 없습니다.' }, { status: 400 });
  }

  try {
    const safeTarget = await assertSafeRemoteUrl(targetUrl);
    const headers: Record<string, string> = {
      'User-Agent': DEFAULT_USER_AGENT,
      Accept: '*/*',
    };

    const range = request.headers.get('range');
    if (range) {
      headers.Range = range;
    }

    if (refererParam) {
      try {
        const refUrl = new URL(refererParam);
        headers.Referer = refUrl.toString();
        headers.Origin = refUrl.origin;
      } catch {
        headers.Referer = safeTarget.origin;
        headers.Origin = safeTarget.origin;
      }
    } else {
      headers.Referer = safeTarget.origin;
      headers.Origin = safeTarget.origin;
    }

    const upstream = await fetch(safeTarget.toString(), {
      method: 'GET',
      headers,
      redirect: 'follow',
    });

    if (!upstream.ok && upstream.status !== 206) {
      return NextResponse.json(
        { error: `원본 요청 실패 (HTTP ${upstream.status}).` },
        { status: upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502 }
      );
    }

    const responseHeaders = new Headers({
      'Content-Type': upstream.headers.get('content-type') || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });

    const passthrough = ['content-length', 'content-range', 'accept-ranges'];
    for (const key of passthrough) {
      const val = upstream.headers.get(key);
      if (val) responseHeaders.set(key, val);
    }

    return new Response(upstream.body, {
      status: upstream.status,
      headers: responseHeaders,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : '프록시 요청 중 오류가 발생했습니다.';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

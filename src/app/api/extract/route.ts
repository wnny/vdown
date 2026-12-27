import { NextRequest, NextResponse } from 'next/server';
import { extractVideosFromHtml, extractVideosFromUrl } from '@/lib/extractor';
import { normalizeInputUrl } from '@/lib/url-safety';

export const maxDuration = 30;
const MAX_PASTED_HTML_CHARS = 5 * 1024 * 1024;

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => null)) as {
      url?: unknown;
      referer?: unknown;
      html?: unknown;
      baseUrl?: unknown;
    } | null;

    if (!body) {
      return NextResponse.json({ error: '요청 본문이 비어 있습니다.' }, { status: 400 });
    }

    if (typeof body.html === 'string' && body.html.trim().length > 0) {
      if (body.html.length > MAX_PASTED_HTML_CHARS) {
        return NextResponse.json(
          { error: '붙여넣은 HTML 크기가 너무 큽니다 (최대 5MB).' },
          { status: 400 }
        );
      }
      const baseUrl = typeof body.baseUrl === 'string' ? body.baseUrl : undefined;
      const result = await extractVideosFromHtml(body.html, baseUrl);
      return NextResponse.json(result, { status: 200 });
    }

    if (typeof body.url !== 'string') {
      return NextResponse.json({ error: 'URL 또는 HTML 소스를 입력해 주세요.' }, { status: 400 });
    }

    const normalizedUrl = normalizeInputUrl(body.url);
    const referer = typeof body.referer === 'string' ? body.referer : undefined;
    const result = await extractVideosFromUrl(normalizedUrl, referer);
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    const message =
      err instanceof Error
        ? err.name === 'AbortError'
          ? '요청 시간이 초과되었습니다. 잠시 후 다시 시도해 주세요.'
          : err.message
        : '동영상 정보를 가져오는 중 오류가 발생했습니다.';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

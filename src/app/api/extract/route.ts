import { NextRequest, NextResponse } from 'next/server';
import { extractVideosFromUrl } from '@/lib/extractor';
import { normalizeInputUrl } from '@/lib/url-safety';

export const maxDuration = 30;

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => null)) as { url?: unknown } | null;
    if (!body || typeof body.url !== 'string') {
      return NextResponse.json({ error: 'URL을 입력해 주세요.' }, { status: 400 });
    }

    const normalizedUrl = normalizeInputUrl(body.url);
    const result = await extractVideosFromUrl(normalizedUrl);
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

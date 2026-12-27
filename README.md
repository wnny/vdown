# vdown

웹사이트 URL을 입력하면 페이지에 포함된 동영상을 자동으로 찾아 미리보기 및 다운로드할 수 있는 **Next.js (App Router, TypeScript)** 웹 앱입니다. Vercel 서버리스 환경에 별도 바이너리(`yt-dlp`, `ffmpeg`) 없이 바로 배포할 수 있도록 설계되었습니다.

## 주요 기능

- **다중 동영상 추출 엔진 (`/api/extract`)**
  - 직접 미디어 URL(`.mp4`, `.webm`, `.mov`, `.m4v`, `.ogv`, `.m3u8`) 즉시 분석
  - HTML `<video>`, `<source>`, `<a>` 다운로드 링크 파싱
  - OpenGraph(`og:video*`), Twitter Card(`twitter:player:stream`), microdata(`itemprop="contentUrl"`), JSON-LD(`VideoObject`) 추출
  - 인라인 `<script>` 내 이스케이프된 영상 URL 탐색
  - HLS(`.m3u8`) 마스터 플레이리스트의 해상도별 화질 변형(variant) 목록 추출
  - `HEAD` / `Range` 프로브를 통한 실제 파일 크기 및 MIME 타입 확인
- **스트리밍 다운로드 (`/api/download`)**
  - `Referer` 헤더를 유지하며 원본 서버에서 브라우저로 바로 스트리밍
  - 안전한 파일명 정리 및 UTF-8 `Content-Disposition` 지원
- **미리보기 & HLS 병합 (`/api/proxy` + 클라이언트 병합기)**
  - `Range` 헤더를 전달해 인페이지 `<video>` 플레이어에서 즉시 탐색/미리보기
  - 비암호화 HLS(`.m3u8`) 스트림을 브라우저에서 병렬 다운로드 후 단일 파일(`.ts` / `.mp4`)로 병합 저장
- **보안**
  - SSRF 방지: `localhost`, 루프백, 사설 IP 대역, 링크-로컬/메타데이터 주소 차단 및 DNS 해석 검증

## 제한 사항

- Vercel 서버리스 환경 특성상 **YouTube, Vimeo, TikTok, Twitch** 등 플랫폼 보호/DRM이 적용된 임베드 플레이어는 직접 파일 추출이 불가하며, 감지 시 별도 안내 카드가 표시됩니다.
- AES-128/DRM으로 암호화된 HLS 스트림은 브라우저 병합을 지원하지 않습니다.

## 로컬 실행

```bash
npm install
npm run dev
```

브라우저에서 `http://localhost:3000`을 열어 확인합니다.

## Vercel 배포

1. [Vercel](https://vercel.com)에 로그인하고 `wnny/vdown` GitHub 리포지토리를 Import합니다.
2. 프레임워크 프리셋이 **Next.js**로 자동 감지됩니다.
3. 별도 환경 변수 없이 **Deploy** 버튼을 누르면 배포가 완료됩니다.

## 라이선스 및 주의사항

저작권이 있는 콘텐츠 및 각 웹사이트의 이용 약관을 준수하여 사용해 주세요.

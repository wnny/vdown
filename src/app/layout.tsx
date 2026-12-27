import type { Metadata } from 'next';
import { Inter, JetBrains_Mono, Noto_Sans_KR } from 'next/font/google';
import './globals.css';

const inter = Inter({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-inter',
  display: 'swap',
});

const notoSansKr = Noto_Sans_KR({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-noto-kr',
  display: 'swap',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500'],
  variable: '--font-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'vdown — 웹 동영상 추출 및 다운로드',
  description:
    '웹사이트 URL을 입력하면 페이지의 MP4, WebM, MOV, HLS(.m3u8) 동영상을 자동으로 찾아 미리보고 다운로드할 수 있는 가벼운 웹 앱입니다.',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ko" className={`${inter.variable} ${notoSansKr.variable} ${jetbrainsMono.variable}`}>
      <body>{children}</body>
    </html>
  );
}

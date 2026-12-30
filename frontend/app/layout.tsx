import type { Metadata, Viewport } from "next";
import "./globals.css";
import Script from "next/script";
import { Providers } from "./providers";
import HistoryTracker from "@/components/HistoryTracker";
import SignupWelcomeModal from "@/components/SignupWelcomeModal";
import { createDefaultOgImage, DEFAULT_OG_IMAGE_PATH } from "@/lib/constants/seo";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
};

export const metadata: Metadata = {
  metadataBase: new URL("https://checkjari.com"),
  title: {
    default: "주변 도서관 그림책 대출 + 연령별 큐레이션 | 책자리",
    template: "%s | 책자리"
  },
  description: "우리 동네 도서관에 이 책이 있을까? 전국 도서관 대출 상태와 청구기호를 실시간으로 확인하고, 초등 1~6학년 국어 교과서 수록도서 및 연령/정서별 엄선된 그림책 큐레이션을 만나보세요!",
  keywords: ["그림책 큐레이션", "그림책 추천", "어린이 도서", "2026 겨울방학 추천도서", "겨울방학 권장도서", "초등 겨울방학 필독서", "초등 교과서 수록도서", "초등 1학년 국어 교과서 수록도서", "초등 2학년 국어 교과서 수록도서", "교과서 수록도서", "초등 국어 교과서", "초등 필독서", "잠자리 동화", "사회성 그림책", "감정조절 그림책", "크리스마스 그림책", "새해 그림책", "책자리", "육아도서", "주변 도서관 책 검색", "도서관 대출"],
  authors: [{ name: "책자리" }],
  icons: {
    icon: '/logo.png',
    apple: '/logo.png',
  },
  openGraph: {
    title: "주변 도서관 그림책 대출 + 연령별 큐레이션 | 책자리",
    description: "우리 동네 도서관에 이 책이 있을까? 전국 도서관 대출 상태와 청구기호를 실시간으로 확인하고, 연령/정서별 엄선된 그림책 큐레이션을 만나보세요!",
    url: "https://checkjari.com",
    siteName: "책자리",
    images: [createDefaultOgImage("책자리 그림책 큐레이션")],
    locale: "ko_KR",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "주변 도서관 그림책 대출 + 연령별 큐레이션 | 책자리",
    description: "우리 동네 도서관에 이 책이 있을까? 전국 도서관 대출 상태와 청구기호를 실시간으로 확인하고, 연령/정서별 엄선된 그림책 큐레이션을 만나보세요!",
    images: [DEFAULT_OG_IMAGE_PATH],
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
    },
  },
  verification: {
    google: "yLipdtFnNl8hGiWx_zjWZY3paRWUaZhkxs7AotPaCq4",
    other: {
      "naver-site-verification": ["d2c8b82224a9887592cdbcf4e8caa29a", "d697e7d21ac1762af40d7b1fa9902c06"],
    },
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ko">
      <head>
        <link rel="preconnect" href="https://cdn.jsdelivr.net" crossOrigin="anonymous" />
        <link
          rel="stylesheet"
          crossOrigin="anonymous"
          href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css"
        />
        <link rel="preconnect" href="https://image.aladin.co.kr" />
        <link rel="dns-prefetch" href="https://image.aladin.co.kr" />
      </head>
      <body className="bg-[#F7F7F7] min-h-screen text-gray-900 overflow-x-hidden">
        {/* Google Analytics 차단 최우선 처리 스크립트 (동기식 실행하여 경쟁 상태 해결) */}
        <script
          dangerouslySetInnerHTML={{
            __html: `
              (function() {
                try {
                  var isBot = false;
                  if (typeof navigator !== "undefined") {
                    if (navigator.webdriver) isBot = true;
                    var ua = navigator.userAgent.toLowerCase();
                    var botPatterns = ['headless', 'phantom', 'selenium', 'puppeteer', 'playwright', 'chrome-lighthouse', 'bot', 'crawler'];
                    for (var i = 0; i < botPatterns.length; i++) {
                      if (ua.indexOf(botPatterns[i]) !== -1) { isBot = true; break; }
                    }
                  }
                  
                  var hasIgnore = false;
                  if (typeof window !== "undefined" && window.location && window.location.search) {
                    if (window.location.search.indexOf("ignore=true") !== -1) {
                      hasIgnore = true;
                      localStorage.setItem("checkjari_ignore_tracking", "true");
                    }
                  }
                  
                  if (typeof localStorage !== "undefined") {
                    if (localStorage.getItem("checkjari_ignore_tracking") === "true") {
                      hasIgnore = true;
                    }
                  }
                  
                  if (hasIgnore || isBot) {
                    window['ga-disable-G-FG2WYB82L9'] = true;
                    console.log("🚫 [GA4] Tracking Disabled (ga-disable-G-FG2WYB82L9 = true)");
                  }
                } catch (e) {
                  console.error("GA Ignore check error:", e);
                }
              })();
            `
          }}
        />
        {/* Google Analytics */}
        <Script
          src="https://www.googletagmanager.com/gtag/js?id=G-FG2WYB82L9"
          strategy="afterInteractive"
        />
        <Script id="google-analytics" strategy="afterInteractive">
          {`
            if (!window['ga-disable-G-FG2WYB82L9']) {
              window.dataLayer = window.dataLayer || [];
              function gtag(){dataLayer.push(arguments);}
              window.gtag = gtag;
              gtag('js', new Date());
              gtag('config', 'G-FG2WYB82L9');
              console.log("✅ [GA4] Tracking Enabled");
            }
          `}
        </Script>
        <Providers>
          <HistoryTracker />
          <SignupWelcomeModal />
          {children}
        </Providers>
      </body>
    </html>
  );
}

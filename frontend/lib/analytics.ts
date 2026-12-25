/**
 * Google Analytics 4 Event Tracking Utility
 */

export const GA_TRACKING_ID = "G-FG2WYB82L9";

// Extend the Window interface to include dataLayer
declare global {
    interface Window {
        dataLayer: any[];
        gtag: (...args: any[]) => void;
    }
}

/**
 * Detects if the current browser is a bot or automation tool
 */
const isBotOrAutomation = (): boolean => {
    if (typeof window === "undefined" || typeof navigator === "undefined") return true;

    // 1. Check for headless browsers
    if (navigator.webdriver) {
        console.log("🤖 Bot detected: WebDriver flag");
        return true;
    }

    // 2. Check User-Agent for common bot patterns
    const userAgent = navigator.userAgent.toLowerCase();
    const botPatterns = [
        'headless',
        'phantom',
        'selenium',
        'puppeteer',
        'playwright',
        'chrome-lighthouse',
        'bot',
        'crawler',
        'spider',
        'scraper',
    ];

    for (const pattern of botPatterns) {
        if (userAgent.includes(pattern)) {
            console.log(`🤖 Bot detected: User-Agent contains "${pattern}"`);
            return true;
        }
    }

    // 4. Check for automation-specific properties
    if ((window as any).__nightmare || (window as any)._phantom || (window as any).callPhantom) {
        console.log("🤖 Bot detected: Automation framework detected");
        return true;
    }

    return false;
};

/**
 * Checks if the current session should be ignored for tracking
 */
const shouldIgnoreTracking = () => {
    if (typeof window === "undefined") return true;

    // Check if URL has ?ignore=true
    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.get("ignore") === "true") {
        localStorage.setItem("checkjari_ignore_tracking", "true");
        return true;
    }

    // Check localStorage
    if (localStorage.getItem("checkjari_ignore_tracking") === "true") {
        return true;
    }

    // Check for bot/automation
    if (isBotOrAutomation()) {
        return true;
    }

    return false;
};

/**
 * GA4 gtag('event', ...)에서 'source', 'medium', 'campaign' 키는 트래픽 소스(utm_*) 오버라이드
 * 예약어로 해석되어 기존 유입 세션(threads/social 등)을 끊고 Unassigned 새 세션을 생성한다.
 * 실수로 전달되더라도 안전한 커스텀 파라미터명으로 자동 치환해 세션 오염을 원천 차단한다.
 */
export const sanitizeGAEventParams = (
    eventParams?: Record<string, any>
): Record<string, any> | undefined => {
    if (!eventParams) return undefined;
    const sanitized: Record<string, any> = { ...eventParams };

    if ('source' in sanitized) {
        if (sanitized.entry_point === undefined) {
            sanitized.entry_point = sanitized.source;
        }
        delete sanitized.source;
    }
    if ('medium' in sanitized) {
        if (sanitized.event_medium === undefined) {
            sanitized.event_medium = sanitized.medium;
        }
        delete sanitized.medium;
    }
    if ('campaign' in sanitized) {
        if (sanitized.event_campaign === undefined) {
            sanitized.event_campaign = sanitized.campaign;
        }
        delete sanitized.campaign;
    }

    return sanitized;
};

export const sendGAEvent = (eventName: string, eventParams?: Record<string, any>) => {
    const ignored = shouldIgnoreTracking();
    const safeParams = sanitizeGAEventParams(eventParams);

    // 개발 환경에서는 차단 여부와 관계없이 콘솔에 로그를 출력하여 이벤트를 검증할 수 있도록 함
    if (process.env.NODE_ENV === "development") {
        console.log(`📢 [GA4 Event] ${eventName}`, safeParams, ignored ? "(Ignored by tracking policy)" : "");
    }

    if (ignored) return;

    if (typeof window !== "undefined" && typeof window.gtag === "function") {
        window.gtag("event", eventName, safeParams);
    } else if (typeof window !== "undefined") {
        // gtag('config', ...) 실행 전 dataLayer에 event가 먼저 들어가면 GA4가 드롭하므로
        // afterInteractive 스크립트가 window.gtag를 초기화할 때까지 잠시 대기 후 전송
        let attempts = 0;
        const maxAttempts = 30; // 최대 3초 대기 (100ms * 30)
        const timer = setInterval(() => {
            attempts += 1;
            if (typeof window.gtag === "function") {
                clearInterval(timer);
                window.gtag("event", eventName, safeParams);
            } else if (attempts >= maxAttempts) {
                clearInterval(timer);
                window.dataLayer = window.dataLayer || [];
                function gtagFallback(..._args: any[]) {
                    window.dataLayer.push(arguments);
                }
                gtagFallback("event", eventName, { ...safeParams, send_to: GA_TRACKING_ID });
            }
        }, 100);
    }
};

/**
 * GA 이벤트 전송 후 페이지 이동 — OAuth 콜백처럼 이벤트 직후 리다이렉트하는 상황에서 사용.
 * gtag의 event_callback으로 전송 완료를 기다린 뒤 navigate하여 이벤트 유실을 방지한다.
 * gtag 미초기화 시 dataLayer 큐에 표준 arguments 형태로 적재 후 350ms 대기 뒤 이동.
 */
export const sendGAEventAndRedirect = (
    eventName: string,
    eventParams: Record<string, any>,
    redirectUrl: string
) => {
    const ignored = shouldIgnoreTracking();
    const safeParams = sanitizeGAEventParams(eventParams) || {};

    if (process.env.NODE_ENV === "development") {
        console.log(`📢 [GA4 Event+Redirect] ${eventName}`, safeParams, `→ ${redirectUrl}`, ignored ? "(Ignored)" : "");
    }

    const doRedirect = () => window.location.replace(redirectUrl);

    if (ignored || typeof window === "undefined") {
        doRedirect();
        return;
    }

    let redirected = false;
    const safeRedirect = () => {
        if (redirected) return;
        redirected = true;
        doRedirect();
    };

    // 전송 완료 콜백으로 리다이렉트, 350ms 타임아웃 안전장치
    const timer = setTimeout(safeRedirect, 350);
    const payload = {
        ...safeParams,
        event_callback: () => {
            clearTimeout(timer);
            safeRedirect();
        },
    };

    if (window.gtag) {
        window.gtag("event", eventName, payload);
    } else {
        window.dataLayer = window.dataLayer || [];
        function gtagQueue(..._args: any[]) {
            window.dataLayer.push(arguments);
        }
        gtagQueue("event", eventName, payload);
    }
};

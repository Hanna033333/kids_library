import { shouldIgnoreClientNetworkAlert, type BlockingAlertCode } from './alert-config';

const PROD_HOSTNAMES = new Set(['checkjari.com', 'www.checkjari.com']);

let isPageUnloading = false;
let lifecycleBound = false;

function ensurePageLifecycleListeners(): void {
  if (lifecycleBound || typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return;
  }
  lifecycleBound = true;
  window.addEventListener('beforeunload', () => {
    isPageUnloading = true;
  });
  window.addEventListener('pagehide', () => {
    isPageUnloading = true;
  });
  window.addEventListener('pageshow', () => {
    isPageUnloading = false;
  });
}

/**
 * 상용 환경(checkjari.com)에서 서비스 차단 오류 발생 시
 * Vercel Next.js 서버(/api/alert)로 비동기 리포팅한다.
 * 백엔드가 완전히 죽어 있어도 텔레그램 알림이 도달하며, 실패해도 사용자 UX에 영향을 주지 않는다.
 */
export function reportBlockingError(code: BlockingAlertCode, detail?: string): void {
  if (typeof window === 'undefined') return;
  if (!PROD_HOSTNAMES.has(window.location.hostname)) return;

  ensurePageLifecycleListeners();

  if (
    shouldIgnoreClientNetworkAlert(code, {
      isUnloading: isPageUnloading,
      visibilityState: typeof document !== 'undefined' ? document.visibilityState : undefined,
      onLine: typeof navigator !== 'undefined' ? navigator.onLine : undefined,
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : undefined,
      webdriver: typeof navigator !== 'undefined' ? Boolean(navigator.webdriver) : false,
    })
  ) {
    return;
  }

  try {
    void fetch('/api/alert', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code,
        detail: detail ? detail.slice(0, 120) : undefined,
      }),
      keepalive: true,
    }).catch(() => {
      // 알림 전송 실패는 무시 (UX 비차단)
    });
  } catch {
    // 무시
  }
}

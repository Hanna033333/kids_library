import {
  getGoogleClientId,
  generateRandomHex,
  sha256Hex,
} from '@/lib/google-oauth';

export const GOOGLE_GSI_SCRIPT_SRC = 'https://accounts.google.com/gsi/client';

export interface PromptMomentNotification {
  isDisplayed?: () => boolean;
  isNotDisplayed: () => boolean;
  getNotDisplayedReason?: () => string;
  isSkippedMoment: () => boolean;
  getSkippedReason?: () => string;
  isDismissedMoment: () => boolean;
  getDismissedReason?: () => string;
}

export interface GoogleIdInitializeConfig {
  client_id: string;
  nonce: string;
  callback: (response: { credential?: string }) => void;
  cancel_on_tap_outside?: boolean;
  use_fedcm_for_prompt?: boolean;
  itp_support?: boolean;
}

export interface GoogleIdApi {
  initialize: (config: GoogleIdInitializeConfig) => void;
  prompt: (momentListener?: (notification: PromptMomentNotification) => void) => void;
  cancel: () => void;
}

export type GoogleOneTapResult =
  | { status: 'credential'; idToken: string; rawNonce: string }
  | { status: 'dismissed' }
  | { status: 'unavailable'; reason: string };

declare global {
  interface Window {
    google?: {
      accounts?: {
        id?: GoogleIdApi;
      };
    };
    IdentityCredential?: unknown;
  }
}

let gsiLoadPromise: Promise<GoogleIdApi | null> | null = null;

function getWindowGoogleIdApi(): GoogleIdApi | null {
  if (typeof window === 'undefined') return null;
  return window.google?.accounts?.id ?? null;
}

export function loadBrowserGoogleIdApi(timeoutMs: number = 3500): Promise<GoogleIdApi | null> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.resolve(null);
  }

  const existingApi = getWindowGoogleIdApi();
  if (existingApi) {
    return Promise.resolve(existingApi);
  }

  if (gsiLoadPromise) {
    return gsiLoadPromise;
  }

  gsiLoadPromise = new Promise<GoogleIdApi | null>((resolve) => {
    let settled = false;
    const finish = (api: GoogleIdApi | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!api) {
        gsiLoadPromise = null;
      }
      resolve(api);
    };

    const timer = setTimeout(() => {
      finish(getWindowGoogleIdApi());
    }, timeoutMs);

    const existingScript = document.querySelector<HTMLScriptElement>(
      `script[src="${GOOGLE_GSI_SCRIPT_SRC}"]`
    );

    if (existingScript) {
      existingScript.addEventListener('load', () => finish(getWindowGoogleIdApi()), {
        once: true,
      });
      existingScript.addEventListener('error', () => finish(null), { once: true });
      return;
    }

    const script = document.createElement('script');
    script.src = GOOGLE_GSI_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.onload = () => finish(getWindowGoogleIdApi());
    script.onerror = () => finish(null);
    document.head.appendChild(script);
  });

  return gsiLoadPromise;
}

export async function preloadGoogleOneTapScript(): Promise<boolean> {
  const api = await loadBrowserGoogleIdApi();
  return Boolean(api);
}

export async function requestGoogleOneTapIdToken(options?: {
  clientId?: string;
  promptTimeoutMs?: number;
  hasNativeFedCm?: boolean;
  fedCmDisplayThresholdMs?: number;
  getGoogleIdApi?: () => Promise<GoogleIdApi | null>;
}): Promise<GoogleOneTapResult> {
  const resolveApi = options?.getGoogleIdApi ?? (() => loadBrowserGoogleIdApi());
  const googleId = await resolveApi();

  if (!googleId) {
    return { status: 'unavailable', reason: 'script_load_failed' };
  }

  const rawNonce = generateRandomHex(32);
  const hashedNonce = await sha256Hex(rawNonce);
  const clientId = options?.clientId || getGoogleClientId();

  // FedCM 지원 브라우저(Chrome 등)에서는 네이티브 바텀시트가 열려 있는 동안 isDisplayed()가
  // 먼저 호출되지 않을 수 있으며, 유저가 X를 눌러 닫을 때도 프라이버시 보호를 위해 일반
  // not_displayed / skipped 사유로 통지된다. 따라서 팝업이 화면에 떠서 유저가 조작할 수 있는
  // 시간(기본 500ms) 이후의 종료는 유저 닫기(dismissed)로 판정하여 원치 않는 페이지 이동을 막는다.
  const hasNativeFedCm =
    options?.hasNativeFedCm ??
    (typeof window !== 'undefined' && typeof window.IdentityCredential !== 'undefined');
  const fedCmDisplayThresholdMs = options?.fedCmDisplayThresholdMs ?? 500;
  const defaultTimeoutMs = hasNativeFedCm ? 60000 : 1500;
  const promptTimeoutMs = options?.promptTimeoutMs ?? defaultTimeoutMs;

  try {
    googleId.cancel();
  } catch {
    // 이전 프롬프트 취소 중 예외 무시
  }

  return new Promise<GoogleOneTapResult>((resolve) => {
    let settled = false;
    let wasDisplayed = false;
    const promptStartedAt = Date.now();

    const wasShownAndClosedByUser = () =>
      wasDisplayed || (hasNativeFedCm && Date.now() - promptStartedAt >= fedCmDisplayThresholdMs);

    let displayTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        googleId.cancel();
      } catch {
        // ignore
      }
      resolve({ status: 'unavailable', reason: 'prompt_timeout' });
    }, promptTimeoutMs);

    const clearDisplayTimer = () => {
      if (displayTimer !== null) {
        clearTimeout(displayTimer);
        displayTimer = null;
      }
    };

    const settle = (result: GoogleOneTapResult) => {
      if (settled) return;
      settled = true;
      clearDisplayTimer();
      resolve(result);
    };

    try {
      googleId.initialize({
        client_id: clientId,
        nonce: hashedNonce,
        cancel_on_tap_outside: false,
        use_fedcm_for_prompt: true,
        itp_support: true,
        callback: (response) => {
          if (response?.credential) {
            settle({
              status: 'credential',
              idToken: response.credential,
              rawNonce,
            });
          } else {
            settle({ status: 'unavailable', reason: 'empty_credential' });
          }
        },
      });

      googleId.prompt((notification) => {
        if (!notification) return;

        if (notification.isDisplayed?.()) {
          // 바텀팝업이 실제 화면에 노출되었으므로 미응답 폴백 타이머 해제 후 유저 선택 대기
          wasDisplayed = true;
          clearDisplayTimer();
          return;
        }

        if (notification.isNotDisplayed()) {
          // isNotDisplayed()는 팝업이 아예 화면에 뜨지 않았음(쿨다운·미로그인 등)을 의미한다.
          // Chrome FedCM이 쿨다운 시 지연을 주더라도 반드시 unavailable을 반환해 계정 선택 화면으로 폴백시킨다.
          const reason = notification.getNotDisplayedReason?.() || 'not_displayed';
          settle({ status: 'unavailable', reason });
          return;
        }

        if (notification.isSkippedMoment()) {
          const reason = notification.getSkippedReason?.() || 'skipped';
          if (reason === 'user_cancel' || reason === 'tap_outside' || wasShownAndClosedByUser()) {
            settle({ status: 'dismissed' });
          } else {
            settle({ status: 'unavailable', reason });
          }
          return;
        }

        if (notification.isDismissedMoment()) {
          const reason = notification.getDismissedReason?.() || 'dismissed';
          // credential_returned일 때는 곧바로 initialize의 callback이 호출되므로 덮어쓰지 않음
          if (reason !== 'credential_returned') {
            settle({ status: 'dismissed' });
          } else {
            clearDisplayTimer();
          }
        }
      });
    } catch (err: any) {
      settle({
        status: 'unavailable',
        reason: err?.message || 'prompt_exception',
      });
    }
  });
}

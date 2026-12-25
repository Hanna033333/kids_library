import type { SupabaseClient } from '@supabase/supabase-js';
import type { GoogleOneTapResult } from '@/lib/google-one-tap';
import {
  detectInAppBrowser,
  buildExternalGoogleAuthUrl,
  buildExternalBrowserLaunchUrl,
  buildAuthCallbackRedirectUrl,
  persistAuthReturnContext,
} from '@/lib/inapp-browser';

export const DEFAULT_GOOGLE_CLIENT_ID =
  '868070836558-9qmh3rqu45hg2a7auvgmc0gr4cfj94o4.apps.googleusercontent.com';

export const GOOGLE_OAUTH_NONCE_KEY = 'google_oauth_nonce';
export const GOOGLE_OAUTH_STATE_KEY = 'google_oauth_state';
export const GOOGLE_ONETAP_SUPPRESSED_KEY = 'google_onetap_suppressed';

const DIRECT_GOOGLE_OAUTH_HOSTS = new Set<string>([
  'checkjari.com',
  'www.checkjari.com',
  'localhost',
  '127.0.0.1',
]);

export function getGoogleClientId(): string {
  return process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID || DEFAULT_GOOGLE_CLIENT_ID;
}

export function shouldUseDirectGoogleOAuth(hostname: string): boolean {
  if (!hostname) return false;
  return DIRECT_GOOGLE_OAUTH_HOSTS.has(hostname.toLowerCase());
}

export function generateRandomHex(byteLength: number = 32): string {
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function sha256Hex(input: string): Promise<string> {
  const encoded = new TextEncoder().encode(input);
  const hashBuffer = await globalThis.crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(hashBuffer), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function buildGoogleIdTokenAuthUrl(params: {
  origin: string;
  hashedNonce: string;
  state: string;
  clientId?: string;
}): string {
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.searchParams.set('client_id', params.clientId || getGoogleClientId());
  url.searchParams.set('redirect_uri', `${params.origin}/auth/callback`);
  url.searchParams.set('response_type', 'id_token');
  url.searchParams.set('scope', 'openid email profile');
  url.searchParams.set('nonce', params.hashedNonce);
  url.searchParams.set('state', params.state);
  return url.toString();
}

export type ParsedGoogleCallback =
  | { kind: 'id_token'; idToken: string; rawNonce: string }
  | { kind: 'cancelled' }
  | { kind: 'error'; reason: string }
  | { kind: 'none' };

export function parseGoogleOAuthCallback(params: {
  hash: string;
  search: string;
  expectedState: string | null;
  rawNonce: string | null;
}): ParsedGoogleCallback {
  const rawHash = params.hash.startsWith('#') ? params.hash.slice(1) : params.hash;
  const rawSearch = params.search.startsWith('?') ? params.search.slice(1) : params.search;
  const hashParams = new URLSearchParams(rawHash);
  const searchParams = new URLSearchParams(rawSearch);

  const idToken = hashParams.get('id_token');
  if (idToken) {
    const returnedState = hashParams.get('state');
    if (!params.expectedState || returnedState !== params.expectedState) {
      return { kind: 'error', reason: 'state_mismatch' };
    }
    if (!params.rawNonce) {
      return { kind: 'error', reason: 'missing_nonce' };
    }
    return {
      kind: 'id_token',
      idToken,
      rawNonce: params.rawNonce,
    };
  }

  // 직접 Google OAuth 흐름 중에 Google 측 에러/취소가 반환된 경우
  if (params.expectedState || params.rawNonce) {
    const oauthError = hashParams.get('error') || searchParams.get('error');
    if (oauthError === 'access_denied') {
      return { kind: 'cancelled' };
    }
    if (oauthError) {
      return { kind: 'error', reason: oauthError };
    }
  }

  return { kind: 'none' };
}

export function clearGoogleOAuthStorage(): void {
  if (typeof window === 'undefined') return;
  sessionStorage.removeItem(GOOGLE_OAUTH_NONCE_KEY);
  sessionStorage.removeItem(GOOGLE_OAUTH_STATE_KEY);
}

export type GoogleOAuthStartResult =
  | { outcome: 'redirected' }
  | { outcome: 'external_browser_launched' }
  | { outcome: 'dismissed' };

export interface GoogleOAuthFlowDeps {
  userAgent?: string;
  hostname?: string;
  origin?: string;
  currentPathWithQuery?: string;
  hasCryptoSubtle?: boolean;
  getSessionItem?: (key: string) => string | null;
  setSessionItem?: (key: string, value: string) => void;
  navigate?: (url: string) => void;
  replaceUrl?: (url: string) => void;
  requestOneTap?: () => Promise<GoogleOneTapResult>;
}

function resolveFlowDeps(deps: GoogleOAuthFlowDeps = {}): Required<GoogleOAuthFlowDeps> {
  const hasWindow = typeof window !== 'undefined';
  return {
    userAgent: deps.userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : ''),
    hostname: deps.hostname ?? (hasWindow ? window.location.hostname : ''),
    origin: deps.origin ?? (hasWindow ? window.location.origin : ''),
    currentPathWithQuery:
      deps.currentPathWithQuery ??
      (hasWindow ? window.location.pathname + window.location.search : '/'),
    hasCryptoSubtle: deps.hasCryptoSubtle ?? Boolean(globalThis.crypto?.subtle),
    getSessionItem: deps.getSessionItem ?? ((k) => (hasWindow ? sessionStorage.getItem(k) : null)),
    setSessionItem:
      deps.setSessionItem ?? ((k, v) => {
        if (hasWindow) sessionStorage.setItem(k, v);
      }),
    navigate:
      deps.navigate ?? ((url) => {
        if (hasWindow) window.location.href = url;
      }),
    replaceUrl:
      deps.replaceUrl ?? ((url) => {
        if (hasWindow) window.location.replace(url);
      }),
    requestOneTap:
      deps.requestOneTap ??
      (async () => {
        // google-one-tap.ts가 이 모듈을 import하므로 순환 참조 방지를 위해 동적 import
        const mod = await import('@/lib/google-one-tap');
        return mod.requestGoogleOneTapIdToken();
      }),
  };
}

async function redirectToGoogleAccountChooser(d: Required<GoogleOAuthFlowDeps>): Promise<void> {
  const rawNonce = generateRandomHex(32);
  const state = generateRandomHex(16);
  const hashedNonce = await sha256Hex(rawNonce);

  d.setSessionItem(GOOGLE_OAUTH_NONCE_KEY, rawNonce);
  d.setSessionItem(GOOGLE_OAUTH_STATE_KEY, state);

  d.navigate(buildGoogleIdTokenAuthUrl({ origin: d.origin, hashedNonce, state }));
}

/**
 * Google 로그인 단일 진입점 (유저가 Google 버튼을 직접 클릭했을 때만 호출).
 * 1) 외부 브라우저 전환 가능한 인앱(카톡 iOS·Android, 스레드 등 Android) → Safari/Chrome으로 브릿지
 * 2) 일반 브라우저 → Google One Tap 바텀팝업 → 미노출 시 계정 선택 화면 리다이렉트 폴백
 * 3) iOS 스레드 등 전환 불가 인앱 → 계정 선택 화면(OIDC) 리다이렉트
 * 4) Vercel Preview 등 비대상 호스트 → Supabase OAuth 폴백
 */
export async function startGoogleOAuthFlow(
  supabase: SupabaseClient,
  deps?: GoogleOAuthFlowDeps
): Promise<GoogleOAuthStartResult> {
  const d = resolveFlowDeps(deps);
  const inApp = detectInAppBrowser(d.userAgent);

  const activeReturnUrl = d.getSessionItem('returnUrl') || d.currentPathWithQuery;
  const activePendingAction = d.getSessionItem('pendingAction');
  persistAuthReturnContext({
    returnUrl: activeReturnUrl,
    pendingAction: activePendingAction,
  });

  // 1) 인앱 → 외부 브라우저 브릿지 (원래 보던 페이지·대기 액션 유지)
  if (inApp.canBreakOutToExternalBrowser && d.origin) {
    const bridgeUrl = buildExternalGoogleAuthUrl({
      origin: d.origin,
      returnUrl: activeReturnUrl,
      pendingAction: activePendingAction,
    });
    const launchUrl = buildExternalBrowserLaunchUrl(bridgeUrl, d.userAgent);
    if (launchUrl) {
      d.navigate(launchUrl);
      return { outcome: 'external_browser_launched' };
    }
  }

  const canUseDirect = shouldUseDirectGoogleOAuth(d.hostname) && d.hasCryptoSubtle;

  if (canUseDirect) {
    // 2) 일반 브라우저이고 현 세션에서 유저가 One Tap을 닫은 적이 없을 때만 바텀팝업 시도
    // (유저가 한 번 X를 누르면 Chrome 자체 쿨다운으로 바텀팝업이 어차피 차단되므로,
    //  재클릭 시에는 지연 없이 즉시 계정 선택 화면으로 이동시켜 무반응을 방지한다)
    const isOneTapSuppressedInSession = d.getSessionItem(GOOGLE_ONETAP_SUPPRESSED_KEY) === 'true';

    if (!inApp.isInApp && !isOneTapSuppressedInSession) {
      const oneTap = await d.requestOneTap();

      if (oneTap.status === 'credential') {
        const { error } = await supabase.auth.signInWithIdToken({
          provider: 'google',
          token: oneTap.idToken,
          nonce: oneTap.rawNonce,
        });
        if (error) throw error;
        d.replaceUrl(
          buildAuthCallbackRedirectUrl({
            returnUrl: activeReturnUrl,
            pendingAction: activePendingAction,
          })
        );
        return { outcome: 'redirected' };
      }

      if (oneTap.status === 'dismissed') {
        d.setSessionItem(GOOGLE_ONETAP_SUPPRESSED_KEY, 'true');
        return { outcome: 'dismissed' };
      }
      // unavailable → 아래 계정 선택 화면으로 즉시 폴백
    }

    // 3) 계정 선택 화면(직접 OIDC) 리다이렉트
    await redirectToGoogleAccountChooser(d);
    return { outcome: 'redirected' };
  }

  // 4) Vercel Preview(*.vercel.app) 등 와일드카드 도메인은 Supabase OAuth로 안전 폴백
  const { error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: buildAuthCallbackRedirectUrl({
        origin: d.origin,
        returnUrl: activeReturnUrl,
        pendingAction: activePendingAction,
      }),
    },
  });
  if (error) throw error;
  return { outcome: 'redirected' };
}

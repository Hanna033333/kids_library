export type InAppName =
  | 'kakaotalk'
  | 'threads'
  | 'instagram'
  | 'facebook'
  | 'naver'
  | 'line'
  | 'other';

export type MobileOS = 'ios' | 'android' | 'other';

export interface InAppBrowserInfo {
  isInApp: boolean;
  app: InAppName | null;
  os: MobileOS;
  canBreakOutToExternalBrowser: boolean;
}

function detectOS(ua: string): MobileOS {
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
  if (/Android/i.test(ua)) return 'android';
  return 'other';
}

export function detectInAppBrowser(userAgent: string): InAppBrowserInfo {
  const ua = userAgent || '';
  const os = detectOS(ua);

  let app: InAppName | null = null;
  if (/KAKAOTALK/i.test(ua)) {
    app = 'kakaotalk';
  } else if (/Barcelona|\bThreads\b/i.test(ua)) {
    app = 'threads';
  } else if (/Instagram/i.test(ua)) {
    app = 'instagram';
  } else if (/FBAN|FBAV|FB_IAB/i.test(ua)) {
    app = 'facebook';
  } else if (/NAVER\(/i.test(ua)) {
    app = 'naver';
  } else if (/\bLine\//i.test(ua)) {
    app = 'line';
  } else if (os === 'android' && /;\s*wv\)/i.test(ua)) {
    app = 'other';
  }

  if (!app) {
    return {
      isInApp: false,
      app: null,
      os,
      canBreakOutToExternalBrowser: false,
    };
  }

  // 카카오톡은 iOS/Android 모두 kakaotalk://web/openExternal 공식 스킴 지원.
  // 그 외 인앱 브라우저는 Android에서만 intent:// 스킴으로 외부 브라우저 전환 가능.
  const canBreakOutToExternalBrowser =
    app === 'kakaotalk' ? os === 'ios' || os === 'android' : os === 'android';

  return {
    isInApp: true,
    app,
    os,
    canBreakOutToExternalBrowser,
  };
}

export function sanitizeReturnUrl(raw: string | null | undefined): string {
  if (!raw || typeof raw !== 'string') return '/';
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/')) return '/';
  if (trimmed.startsWith('//') || trimmed.startsWith('/\\')) return '/';
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) return '/';
  if (trimmed === '/auth' || trimmed.startsWith('/auth?') || trimmed.startsWith('/auth/')) {
    return '/';
  }
  return trimmed;
}

const LIKE_BOOK_ACTION_RE = /^like_book_\d+$/;

export function sanitizePendingAction(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed === 'open_library_selector' || LIKE_BOOK_ACTION_RE.test(trimmed)) {
    return trimmed;
  }
  return null;
}

export function buildExternalGoogleAuthUrl(params: {
  origin: string;
  returnUrl?: string | null;
  pendingAction?: string | null;
}): string {
  const url = new URL('/auth', params.origin);
  url.searchParams.set('provider', 'google');

  const safeReturn = sanitizeReturnUrl(params.returnUrl);
  if (safeReturn !== '/') {
    url.searchParams.set('returnUrl', safeReturn);
  }

  const safePending = sanitizePendingAction(params.pendingAction);
  if (safePending) {
    url.searchParams.set('pendingAction', safePending);
  }

  return url.toString();
}

export function buildExternalBrowserLaunchUrl(
  targetUrl: string,
  userAgent: string
): string | null {
  if (!targetUrl) return null;
  const info = detectInAppBrowser(userAgent);
  if (!info.canBreakOutToExternalBrowser) return null;

  if (info.app === 'kakaotalk') {
    return `kakaotalk://web/openExternal?url=${encodeURIComponent(targetUrl)}`;
  }

  if (info.os === 'android') {
    let parsed: URL;
    try {
      parsed = new URL(targetUrl);
    } catch {
      return null;
    }
    const scheme = parsed.protocol.replace(':', '');
    if (scheme !== 'https' && scheme !== 'http') return null;
    const hostAndPath = targetUrl.replace(/^https?:\/\//i, '');
    return `intent://${hostAndPath}#Intent;scheme=${scheme};package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(targetUrl)};end`;
  }

  return null;
}

export const AUTH_RETURN_CONTEXT_STORAGE_KEY = 'checkjari_auth_return_ctx';
export const AUTH_RETURN_CONTEXT_TTL_MS = 10 * 60 * 1000;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function getDefaultSessionStore(): StorageLike | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function getDefaultLocalStore(): StorageLike | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * OAuth 콜백(`/auth/callback`) URL에 검증된 `returnUrl`과 `pendingAction`을 함께 포함해 조립한다.
 * 인앱 -> 외부 브라우저 전환이나 OAuth 리다이렉트 중 탭 `sessionStorage`가 초기화되어도 복귀 경로를 유지한다.
 */
export function buildAuthCallbackRedirectUrl(params: {
  origin?: string | null;
  returnUrl?: string | null;
  pendingAction?: string | null;
  step?: string;
}): string {
  const step = params.step ?? '2';
  const query = new URLSearchParams();
  if (step) {
    query.set('step', step);
  }

  const safeReturn = sanitizeReturnUrl(params.returnUrl);
  if (safeReturn !== '/') {
    query.set('returnUrl', safeReturn);
  }

  const safePending = sanitizePendingAction(params.pendingAction);
  if (safePending) {
    query.set('pendingAction', safePending);
  }

  const pathWithQuery = `/auth/callback?${query.toString()}`;
  if (!params.origin) {
    return pathWithQuery;
  }
  return new URL(pathWithQuery, params.origin).toString();
}

/**
 * 로그인 시작 전 현재 보던 페이지(`returnUrl`)와 대기 액션(`pendingAction`)을
 * `sessionStorage`와 10분 TTL `localStorage` 백업에 동시에 기록한다.
 */
export function persistAuthReturnContext(params: {
  returnUrl?: string | null;
  pendingAction?: string | null;
  sessionStore?: StorageLike | null;
  localStore?: StorageLike | null;
  now?: number;
}): void {
  const sessionStore =
    params.sessionStore !== undefined ? params.sessionStore : getDefaultSessionStore();
  const localStore =
    params.localStore !== undefined ? params.localStore : getDefaultLocalStore();
  const now = params.now ?? Date.now();

  const safeReturn = sanitizeReturnUrl(params.returnUrl);
  const safePending = sanitizePendingAction(params.pendingAction);

  try {
    if (sessionStore) {
      if (safeReturn !== '/') {
        sessionStore.setItem('returnUrl', safeReturn);
      }
      if (safePending) {
        sessionStore.setItem('pendingAction', safePending);
      }
    }
  } catch {
    // 스토리지 접근 제한 환경 무시
  }

  try {
    if (localStore && (safeReturn !== '/' || safePending)) {
      localStore.setItem(
        AUTH_RETURN_CONTEXT_STORAGE_KEY,
        JSON.stringify({
          returnUrl: safeReturn,
          pendingAction: safePending,
          savedAt: now,
        })
      );
    }
  } catch {
    // 스토리지 접근 제한 환경 무시
  }
}

export function clearAuthReturnContext(params?: {
  sessionStore?: StorageLike | null;
  localStore?: StorageLike | null;
}): void {
  const sessionStore =
    params?.sessionStore !== undefined ? params.sessionStore : getDefaultSessionStore();
  const localStore =
    params?.localStore !== undefined ? params.localStore : getDefaultLocalStore();

  try {
    sessionStore?.removeItem('returnUrl');
    sessionStore?.removeItem('pendingAction');
  } catch {
    // ignore
  }
  try {
    localStore?.removeItem(AUTH_RETURN_CONTEXT_STORAGE_KEY);
  } catch {
    // ignore
  }
}

function readLocalBackupContext(
  localStore: StorageLike | null,
  now: number
): { returnUrl: string; pendingAction: string | null } {
  if (!localStore) return { returnUrl: '/', pendingAction: null };
  try {
    const raw = localStore.getItem(AUTH_RETURN_CONTEXT_STORAGE_KEY);
    if (!raw) return { returnUrl: '/', pendingAction: null };
    const parsed = JSON.parse(raw) as {
      returnUrl?: string | null;
      pendingAction?: string | null;
      savedAt?: number;
    };
    if (
      typeof parsed?.savedAt !== 'number' ||
      now - parsed.savedAt > AUTH_RETURN_CONTEXT_TTL_MS ||
      now < parsed.savedAt - 60_000
    ) {
      localStore.removeItem(AUTH_RETURN_CONTEXT_STORAGE_KEY);
      return { returnUrl: '/', pendingAction: null };
    }
    return {
      returnUrl: sanitizeReturnUrl(parsed.returnUrl),
      pendingAction: sanitizePendingAction(parsed.pendingAction),
    };
  } catch {
    try {
      localStore.removeItem(AUTH_RETURN_CONTEXT_STORAGE_KEY);
    } catch {
      // ignore
    }
    return { returnUrl: '/', pendingAction: null };
  }
}

/**
 * `/auth/callback` 완료 시점에 복귀할 `returnUrl`과 `pendingAction`을 복원하고 일회성 백업을 정리한다.
 * 우선순위: 1) 콜백 URL 쿼리 -> 2) 현재 탭 `sessionStorage` -> 3) 10분 이내 `localStorage` 백업
 */
export function consumeAuthReturnContext(params?: {
  search?: string | null;
  sessionStore?: StorageLike | null;
  localStore?: StorageLike | null;
  now?: number;
}): { returnUrl: string; pendingAction: string | null } {
  const sessionStore =
    params?.sessionStore !== undefined ? params.sessionStore : getDefaultSessionStore();
  const localStore =
    params?.localStore !== undefined ? params.localStore : getDefaultLocalStore();
  const now = params?.now ?? Date.now();

  const rawSearch = (params?.search ?? '').replace(/^\?/, '');
  const searchParams = new URLSearchParams(rawSearch);

  const queryReturn = sanitizeReturnUrl(searchParams.get('returnUrl'));
  const queryPending = sanitizePendingAction(searchParams.get('pendingAction'));

  let sessionReturn = '/';
  let sessionPending: string | null = null;
  try {
    if (sessionStore) {
      sessionReturn = sanitizeReturnUrl(sessionStore.getItem('returnUrl'));
      sessionPending = sanitizePendingAction(sessionStore.getItem('pendingAction'));
      sessionStore.removeItem('returnUrl');
    }
  } catch {
    // ignore
  }

  const backup = readLocalBackupContext(localStore, now);
  try {
    localStore?.removeItem(AUTH_RETURN_CONTEXT_STORAGE_KEY);
  } catch {
    // ignore
  }

  const finalReturnUrl =
    queryReturn !== '/'
      ? queryReturn
      : sessionReturn !== '/'
        ? sessionReturn
        : backup.returnUrl;

  const finalPendingAction = queryPending || sessionPending || backup.pendingAction;

  if (finalPendingAction && sessionStore) {
    try {
      sessionStore.setItem('pendingAction', finalPendingAction);
    } catch {
      // ignore
    }
  }

  return {
    returnUrl: finalReturnUrl,
    pendingAction: finalPendingAction,
  };
}

/**
 * `/auth` 진입 시 이미 로그인된 상태(`if (user)`)일 때 이동할 최종 경로를 결정한다.
 * `AuthContext` 초기 로드 중 `user` 참조 갱신으로 이펙트가 2회 실행되더라도 URL 쿼리의 `bridgedReturnUrl`을
 * 최우선 보존하여 2차 실행이 홈(`/`)으로 덮어쓰는 레이스 컨디션(AU-05)을 원천 차단한다.
 */
export function resolveAuthenticatedRedirectTarget(params: {
  bridgedReturnUrl?: string | null;
  bridgedPendingAction?: string | null;
  sessionStore?: StorageLike | null;
  localStore?: StorageLike | null;
  now?: number;
}): string {
  const sessionStore =
    params.sessionStore !== undefined ? params.sessionStore : getDefaultSessionStore();
  const localStore =
    params.localStore !== undefined ? params.localStore : getDefaultLocalStore();
  const now = params.now ?? Date.now();

  const safeBridgedReturn = sanitizeReturnUrl(params.bridgedReturnUrl);
  const safeBridgedPending = sanitizePendingAction(params.bridgedPendingAction);

  const consumed = consumeAuthReturnContext({
    search: '',
    sessionStore,
    localStore,
    now,
  });

  const finalPending = safeBridgedPending || consumed.pendingAction;
  if (finalPending && sessionStore) {
    try {
      sessionStore.setItem('pendingAction', finalPending);
    } catch {
      // ignore
    }
  }

  if (safeBridgedReturn !== '/') {
    return safeBridgedReturn;
  }
  return consumed.returnUrl;
}

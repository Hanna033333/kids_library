import { describe, it, expect } from 'vitest';
import {
  detectInAppBrowser,
  sanitizeReturnUrl,
  sanitizePendingAction,
  buildExternalGoogleAuthUrl,
  buildExternalBrowserLaunchUrl,
  buildAuthCallbackRedirectUrl,
  persistAuthReturnContext,
  consumeAuthReturnContext,
  resolveAuthenticatedRedirectTarget,
} from '@/lib/inapp-browser';

const UA = {
  kakaoIos:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 KAKAOTALK 11.0.5',
  kakaoAndroid:
    'Mozilla/5.0 (Linux; Android 14; SM-S928N Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.0.0 Mobile Safari/537.36 KAKAOTALK/11.0.5',
  threadsIos:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22B83 Barcelona 356.0.0.38.95 (iPhone16,1; iOS 18_1; ko_KR; ko; scale=3.00; 1179x2556; 658291001)',
  threadsAndroid:
    'Mozilla/5.0 (Linux; Android 14; SM-S918N Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.6723.106 Mobile Safari/537.36 Barcelona 356.0.0.38.95 Android',
  instagramIos:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22B83 Instagram 357.0.0.28.92',
  instagramAndroid:
    'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.0.0 Mobile Safari/537.36 Instagram 357.0.0.28.92 Android',
  facebookAndroid:
    'Mozilla/5.0 (Linux; Android 14; SM-A546S; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.0.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/489.0.0.55.109;]',
  naverAndroid:
    'Mozilla/5.0 (Linux; Android 14; SM-S926N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Whale/1.0.0.0 CrossApp/0.1.0 NAVER(inapp; search; 2000; 12.9.2)',
  lineAndroid:
    'Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.0.0 Mobile Safari/537.36 Line/14.18.0',
  safariIos:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  chromeAndroid:
    'Mozilla/5.0 (Linux; Android 14; SM-S928N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
  chromeMac:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

describe('inapp-browser helper', () => {
  it('detects KakaoTalk in-app browser on both iOS and Android as breakout-capable', () => {
    expect(detectInAppBrowser(UA.kakaoIos)).toEqual({
      isInApp: true,
      app: 'kakaotalk',
      os: 'ios',
      canBreakOutToExternalBrowser: true,
    });
    expect(detectInAppBrowser(UA.kakaoAndroid)).toEqual({
      isInApp: true,
      app: 'kakaotalk',
      os: 'android',
      canBreakOutToExternalBrowser: true,
    });
  });

  it('detects Threads (Barcelona) in-app browser: Android can break out, iOS cannot', () => {
    expect(detectInAppBrowser(UA.threadsAndroid)).toEqual({
      isInApp: true,
      app: 'threads',
      os: 'android',
      canBreakOutToExternalBrowser: true,
    });
    expect(detectInAppBrowser(UA.threadsIos)).toEqual({
      isInApp: true,
      app: 'threads',
      os: 'ios',
      canBreakOutToExternalBrowser: false,
    });
  });

  it('detects Instagram, Facebook, Naver, and Line in-app browsers appropriately', () => {
    expect(detectInAppBrowser(UA.instagramAndroid)).toEqual({
      isInApp: true,
      app: 'instagram',
      os: 'android',
      canBreakOutToExternalBrowser: true,
    });
    expect(detectInAppBrowser(UA.instagramIos)).toEqual({
      isInApp: true,
      app: 'instagram',
      os: 'ios',
      canBreakOutToExternalBrowser: false,
    });
    expect(detectInAppBrowser(UA.facebookAndroid).canBreakOutToExternalBrowser).toBe(true);
    expect(detectInAppBrowser(UA.naverAndroid).canBreakOutToExternalBrowser).toBe(true);
    expect(detectInAppBrowser(UA.lineAndroid).canBreakOutToExternalBrowser).toBe(true);
  });

  it('marks standard Safari and Chrome browsers as non-in-app', () => {
    expect(detectInAppBrowser(UA.safariIos)).toEqual({
      isInApp: false,
      app: null,
      os: 'ios',
      canBreakOutToExternalBrowser: false,
    });
    expect(detectInAppBrowser(UA.chromeAndroid)).toEqual({
      isInApp: false,
      app: null,
      os: 'android',
      canBreakOutToExternalBrowser: false,
    });
    expect(detectInAppBrowser(UA.chromeMac)).toEqual({
      isInApp: false,
      app: null,
      os: 'other',
      canBreakOutToExternalBrowser: false,
    });
  });

  it('sanitizes returnUrl to block open redirects and auth loops', () => {
    expect(sanitizeReturnUrl('/collections/curation/caldecott?utm_source=threads')).toBe(
      '/collections/curation/caldecott?utm_source=threads'
    );
    expect(sanitizeReturnUrl('/book/10288')).toBe('/book/10288');

    // Open redirect attacks & invalid paths must fall back to '/'
    expect(sanitizeReturnUrl('https://evil.example.com/phish')).toBe('/');
    expect(sanitizeReturnUrl('//evil.example.com')).toBe('/');
    expect(sanitizeReturnUrl('/\\evil.example.com')).toBe('/');
    expect(sanitizeReturnUrl('javascript:alert(1)')).toBe('/');
    expect(sanitizeReturnUrl('/auth?provider=google')).toBe('/');
    expect(sanitizeReturnUrl('/auth/callback')).toBe('/');
    expect(sanitizeReturnUrl('')).toBe('/');
    expect(sanitizeReturnUrl(null)).toBe('/');
  });

  it('whitelists only valid pendingAction values', () => {
    expect(sanitizePendingAction('open_library_selector')).toBe('open_library_selector');
    expect(sanitizePendingAction('like_book_10288')).toBe('like_book_10288');

    expect(sanitizePendingAction('like_book_abc')).toBeNull();
    expect(sanitizePendingAction('arbitrary_script')).toBeNull();
    expect(sanitizePendingAction('')).toBeNull();
    expect(sanitizePendingAction(undefined)).toBeNull();
  });

  it('builds safe external Google auth bridge URL carrying returnUrl and pendingAction', () => {
    const urlStr = buildExternalGoogleAuthUrl({
      origin: 'https://checkjari.com',
      returnUrl: '/collections/curation/caldecott',
      pendingAction: 'open_library_selector',
    });
    const parsed = new URL(urlStr);
    expect(parsed.origin + parsed.pathname).toBe('https://checkjari.com/auth');
    expect(parsed.searchParams.get('provider')).toBe('google');
    expect(parsed.searchParams.get('returnUrl')).toBe('/collections/curation/caldecott');
    expect(parsed.searchParams.get('pendingAction')).toBe('open_library_selector');

    // Unsafe values are stripped cleanly
    const unsafeUrl = buildExternalGoogleAuthUrl({
      origin: 'https://checkjari.com',
      returnUrl: 'https://evil.com',
      pendingAction: 'hacked',
    });
    expect(unsafeUrl).toBe('https://checkjari.com/auth?provider=google');
  });

  it('builds kakaotalk:// external launch URL for KakaoTalk in-app and intent:// for Android Threads', () => {
    const target =
      'https://checkjari.com/auth?provider=google&returnUrl=%2Fcollections%2Fcuration%2Fcaldecott&pendingAction=open_library_selector';

    const kakaoLaunch = buildExternalBrowserLaunchUrl(target, UA.kakaoIos);
    expect(kakaoLaunch).toBe(`kakaotalk://web/openExternal?url=${encodeURIComponent(target)}`);

    const androidIntent = buildExternalBrowserLaunchUrl(target, UA.threadsAndroid);
    expect(androidIntent).toBe(
      `intent://checkjari.com/auth?provider=google&returnUrl=%2Fcollections%2Fcuration%2Fcaldecott&pendingAction=open_library_selector#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(target)};end`
    );

    // iOS Threads and normal browsers return null
    expect(buildExternalBrowserLaunchUrl(target, UA.threadsIos)).toBeNull();
    expect(buildExternalBrowserLaunchUrl(target, UA.chromeAndroid)).toBeNull();
  });

  it('carries sanitized returnUrl and pendingAction into OAuth callback redirectTo URL', () => {
    const callbackUrl = buildAuthCallbackRedirectUrl({
      origin: 'https://kids-library-git-dev-hannas-projects-23405f99.vercel.app',
      returnUrl: '/collections/curation/caldecott?utm_source=threads',
      pendingAction: 'like_book_10288',
    });
    const parsed = new URL(callbackUrl);
    expect(parsed.pathname).toBe('/auth/callback');
    expect(parsed.searchParams.get('step')).toBe('2');
    expect(parsed.searchParams.get('returnUrl')).toBe('/collections/curation/caldecott?utm_source=threads');
    expect(parsed.searchParams.get('pendingAction')).toBe('like_book_10288');

    const unsafeCallback = buildAuthCallbackRedirectUrl({
      origin: 'https://checkjari.com',
      returnUrl: 'https://evil.com',
      pendingAction: 'drop_table',
    });
    expect(unsafeCallback).toBe('https://checkjari.com/auth/callback?step=2');
  });

  it('persists return context across sessionStorage loss via TTL localStorage and callback query fallback', () => {
    const makeStore = () => {
      const map = new Map();
      return {
        getItem: (k) => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => map.set(k, String(v)),
        removeItem: (k) => map.delete(k),
      };
    };

    const sessionStore = makeStore();
    const localStore = makeStore();
    const now = 1_700_000_000_000;

    persistAuthReturnContext({
      returnUrl: '/book/10288',
      pendingAction: 'open_library_selector',
      sessionStore,
      localStore,
      now,
    });

    // 외부 브라우저 새 탭/OAuth 리다이렉트 중 sessionStorage가 초기화된 상황 시뮬레이션
    const freshTabSession = makeStore();
    const restored = consumeAuthReturnContext({
      search: '?step=2',
      sessionStore: freshTabSession,
      localStore,
      now: now + 60_000,
    });

    expect(restored).toEqual({
      returnUrl: '/book/10288',
      pendingAction: 'open_library_selector',
    });
    // 소비 직후 pendingAction이 현재 탭 sessionStorage에 복원되어 상세/목록 자동 액션이 실행되어야 함
    expect(freshTabSession.getItem('pendingAction')).toBe('open_library_selector');
    // 소비된 localStorage 백업은 즉시 정리되어 다음 로그인에 잔류하지 않아야 함
    expect(
      consumeAuthReturnContext({
        search: '?step=2',
        sessionStore: makeStore(),
        localStore,
        now: now + 61_000,
      })
    ).toEqual({ returnUrl: '/', pendingAction: null });
  });

  it('expires stale localStorage auth return context after 10 minutes and prefers URL query params', () => {
    const makeStore = () => {
      const map = new Map();
      return {
        getItem: (k) => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => map.set(k, String(v)),
        removeItem: (k) => map.delete(k),
      };
    };

    const sessionStore = makeStore();
    const localStore = makeStore();
    const now = 1_700_000_000_000;

    persistAuthReturnContext({
      returnUrl: '/book/999',
      pendingAction: 'like_book_999',
      sessionStore,
      localStore,
      now,
    });

    // 10분 초과 만료 검증
    const expired = consumeAuthReturnContext({
      search: '',
      sessionStore: makeStore(),
      localStore,
      now: now + 11 * 60 * 1000,
    });
    expect(expired).toEqual({ returnUrl: '/', pendingAction: null });

    // 콜백 URL 쿼리에 returnUrl/pendingAction이 있으면 sessionStorage/localStorage 유실과 무관하게 최우선 복원
    const freshSession = makeStore();
    const fromQuery = consumeAuthReturnContext({
      search: '?step=2&returnUrl=%2Fcollections%2Fcuration%2Fcaldecott&pendingAction=like_book_777',
      sessionStore: freshSession,
      localStore: makeStore(),
      now,
    });
    expect(fromQuery).toEqual({
      returnUrl: '/collections/curation/caldecott',
      pendingAction: 'like_book_777',
    });
    expect(freshSession.getItem('pendingAction')).toBe('like_book_777');
  });

  it('prevents AU-05 double-effect race condition from overwriting bridged returnUrl with home "/"', () => {
    const makeStore = () => {
      const map = new Map();
      return {
        getItem: (k) => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => map.set(k, String(v)),
        removeItem: (k) => map.delete(k),
      };
    };
    const sessionStore = makeStore();
    const localStore = makeStore();

    // 1차 실행에서 sessionStorage의 returnUrl이 소비(삭제)된 직후 2차 AuthContext 이벤트가 발생해도
    // URL 쿼리의 bridgedReturnUrl을 통해 여전히 원래 상세 페이지로 결정되어야 함
    const firstTarget = resolveAuthenticatedRedirectTarget({
      bridgedReturnUrl: '/book/10288',
      bridgedPendingAction: 'open_library_selector',
      sessionStore,
      localStore,
    });
    expect(firstTarget).toBe('/book/10288');
    expect(sessionStore.getItem('pendingAction')).toBe('open_library_selector');

    const secondTarget = resolveAuthenticatedRedirectTarget({
      bridgedReturnUrl: '/book/10288',
      bridgedPendingAction: 'open_library_selector',
      sessionStore,
      localStore,
    });
    expect(secondTarget).toBe('/book/10288');
  });
});

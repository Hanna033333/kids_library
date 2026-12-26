import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import {
  DEFAULT_GOOGLE_CLIENT_ID,
  shouldUseDirectGoogleOAuth,
  sha256Hex,
  buildGoogleIdTokenAuthUrl,
  parseGoogleOAuthCallback,
  startGoogleOAuthFlow,
} from '@/lib/google-oauth';

describe('google-oauth helper', () => {
  it('enables direct Google OAuth only on production and localhost hosts', () => {
    expect(shouldUseDirectGoogleOAuth('checkjari.com')).toBe(true);
    expect(shouldUseDirectGoogleOAuth('www.checkjari.com')).toBe(true);
    expect(shouldUseDirectGoogleOAuth('localhost')).toBe(true);
    expect(shouldUseDirectGoogleOAuth('127.0.0.1')).toBe(true);

    // 유동적인 Vercel Preview 도메인은 Google 와일드카드 미지원으로 Supabase OAuth 폴백
    expect(
      shouldUseDirectGoogleOAuth('kids-library-git-dev-hannas-projects-abc123.vercel.app')
    ).toBe(false);
    expect(shouldUseDirectGoogleOAuth('')).toBe(false);
  });

  it('computes lowercase hex SHA-256 hash matching Node crypto (Supabase GoTrue spec)', async () => {
    const rawNonce = 'test-raw-nonce-1234567890';
    const expected = createHash('sha256').update(rawNonce).digest('hex');
    const actual = await sha256Hex(rawNonce);
    expect(actual).toBe(expected);
  });

  it('builds Google OIDC implicit id_token URL with checkjari.com redirect_uri and hashed nonce', async () => {
    const rawNonce = 'raw-nonce-abc';
    const hashedNonce = await sha256Hex(rawNonce);
    const urlStr = buildGoogleIdTokenAuthUrl({
      origin: 'https://checkjari.com',
      hashedNonce,
      state: 'csrf-state-xyz',
    });

    const parsed = new URL(urlStr);
    expect(parsed.origin + parsed.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(parsed.searchParams.get('client_id')).toBe(DEFAULT_GOOGLE_CLIENT_ID);
    expect(parsed.searchParams.get('redirect_uri')).toBe('https://checkjari.com/auth/callback');
    expect(parsed.searchParams.get('response_type')).toBe('id_token');
    expect(parsed.searchParams.get('scope')).toBe('openid email profile');
    expect(parsed.searchParams.get('nonce')).toBe(hashedNonce);
    expect(parsed.searchParams.get('state')).toBe('csrf-state-xyz');
  });

  it('parses valid Google callback fragment and verifies CSRF state', () => {
    const res = parseGoogleOAuthCallback({
      hash: '#id_token=eyJ.mock.token&state=state-123&authuser=0',
      search: '',
      expectedState: 'state-123',
      rawNonce: 'raw-nonce-456',
    });

    expect(res).toEqual({
      kind: 'id_token',
      idToken: 'eyJ.mock.token',
      rawNonce: 'raw-nonce-456',
    });
  });

  it('rejects callback when state or nonce does not match', () => {
    const mismatch = parseGoogleOAuthCallback({
      hash: '#id_token=eyJ.mock.token&state=wrong-state',
      search: '',
      expectedState: 'state-123',
      rawNonce: 'raw-nonce-456',
    });
    expect(mismatch).toEqual({
      kind: 'error',
      reason: 'state_mismatch',
    });

    const missingNonce = parseGoogleOAuthCallback({
      hash: '#id_token=eyJ.mock.token&state=state-123',
      search: '',
      expectedState: 'state-123',
      rawNonce: null,
    });
    expect(missingNonce).toEqual({
      kind: 'error',
      reason: 'missing_nonce',
    });
  });

  it('distinguishes user cancellation (access_denied) from standard Supabase callback', () => {
    const cancelled = parseGoogleOAuthCallback({
      hash: '#error=access_denied&state=state-123',
      search: '',
      expectedState: 'state-123',
      rawNonce: 'raw-nonce-456',
    });
    expect(cancelled).toEqual({ kind: 'cancelled' });

    // 카카오 PKCE/Implicit 콜백은 kind: 'none'으로 통과시켜 기존 Supabase 세션 처리로 위임
    const kakaoCallback = parseGoogleOAuthCallback({
      hash: '#access_token=sb-token&refresh_token=sb-refresh',
      search: '?step=2',
      expectedState: null,
      rawNonce: null,
    });
    expect(kakaoCallback).toEqual({ kind: 'none' });
  });

  it('launches external browser bridge from KakaoTalk (iOS) and Threads (Android) in-app browsers', async () => {
    const navigated = [];
    const session = new Map([
      ['returnUrl', '/collections/curation/caldecott'],
      ['pendingAction', 'open_library_selector'],
    ]);
    const mockSupabase = { auth: {} };

    const kakaoRes = await startGoogleOAuthFlow(mockSupabase, {
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Mobile/15E148 KAKAOTALK 11.0.5',
      hostname: 'checkjari.com',
      origin: 'https://checkjari.com',
      currentPathWithQuery: '/collections/curation/caldecott',
      hasCryptoSubtle: true,
      getSessionItem: (k) => session.get(k) ?? null,
      setSessionItem: (k, v) => session.set(k, v),
      navigate: (url) => navigated.push(url),
    });

    expect(kakaoRes).toEqual({ outcome: 'external_browser_launched' });
    expect(navigated[0]).toContain('kakaotalk://web/openExternal?url=');
    expect(decodeURIComponent(navigated[0])).toContain(
      'https://checkjari.com/auth?provider=google&returnUrl=%2Fcollections%2Fcuration%2Fcaldecott&pendingAction=open_library_selector'
    );

    const threadsAndroidRes = await startGoogleOAuthFlow(mockSupabase, {
      userAgent:
        'Mozilla/5.0 (Linux; Android 14; SM-S918N; wv) Chrome/130.0.0.0 Mobile Safari/537.36 Barcelona 356.0.0.38.95 Android',
      hostname: 'checkjari.com',
      origin: 'https://checkjari.com',
      currentPathWithQuery: '/book/10288',
      hasCryptoSubtle: true,
      getSessionItem: () => null,
      setSessionItem: () => {},
      navigate: (url) => navigated.push(url),
    });

    expect(threadsAndroidRes).toEqual({ outcome: 'external_browser_launched' });
    expect(navigated[1]).toContain('intent://checkjari.com/auth?provider=google&returnUrl=%2Fbook%2F10288#Intent;scheme=https;package=com.android.chrome;');
  });

  it('uses Google One Tap in standard browsers and routes through /auth/callback on credential', async () => {
    const replaced = [];
    const signInCalls = [];
    const mockSupabase = {
      auth: {
        signInWithIdToken: async (payload) => {
          signInCalls.push(payload);
          return { data: { session: { user: { id: 'u1' } } }, error: null };
        },
      },
    };

    const res = await startGoogleOAuthFlow(mockSupabase, {
      userAgent:
        'Mozilla/5.0 (Linux; Android 14; SM-S928N) Chrome/130.0.0.0 Mobile Safari/537.36',
      hostname: 'checkjari.com',
      origin: 'https://checkjari.com',
      hasCryptoSubtle: true,
      navigate: () => {},
      replaceUrl: (url) => replaced.push(url),
      requestOneTap: async () => ({
        status: 'credential',
        idToken: 'eyJ.mock.onetap',
        rawNonce: 'raw-nonce-xyz',
      }),
    });

    expect(res).toEqual({ outcome: 'redirected' });
    expect(signInCalls).toEqual([
      {
        provider: 'google',
        token: 'eyJ.mock.onetap',
        nonce: 'raw-nonce-xyz',
      },
    ]);
    expect(replaced).toEqual(['/auth/callback?step=2']);
  });

  it('falls back to Google OIDC account chooser redirect when One Tap is unavailable or on iOS Threads in-app', async () => {
    const navigated = [];
    const session = new Map();
    const mockSupabase = { auth: {} };

    // 1) Normal browser where One Tap is unavailable (cooldown / not signed in)
    const fallbackRes = await startGoogleOAuthFlow(mockSupabase, {
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Version/18.1 Mobile/15E148 Safari/604.1',
      hostname: 'checkjari.com',
      origin: 'https://checkjari.com',
      hasCryptoSubtle: true,
      getSessionItem: (k) => session.get(k) ?? null,
      setSessionItem: (k, v) => session.set(k, v),
      navigate: (url) => navigated.push(url),
      requestOneTap: async () => ({ status: 'unavailable', reason: 'not_displayed' }),
    });

    expect(fallbackRes).toEqual({ outcome: 'redirected' });
    expect(navigated[0]).toContain('https://accounts.google.com/o/oauth2/v2/auth?');

    // 2) iOS Threads in-app skips One Tap and goes straight to direct OIDC
    let oneTapCalled = false;
    const iosThreadsRes = await startGoogleOAuthFlow(mockSupabase, {
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Mobile/22B83 Barcelona 356.0.0.38.95',
      hostname: 'checkjari.com',
      origin: 'https://checkjari.com',
      hasCryptoSubtle: true,
      getSessionItem: (k) => session.get(k) ?? null,
      setSessionItem: (k, v) => session.set(k, v),
      navigate: (url) => navigated.push(url),
      requestOneTap: async () => {
        oneTapCalled = true;
        return { status: 'unavailable', reason: 'should_not_run' };
      },
    });

    expect(iosThreadsRes).toEqual({ outcome: 'redirected' });
    expect(oneTapCalled).toBe(false);
    expect(navigated[1]).toContain('https://accounts.google.com/o/oauth2/v2/auth?');
  });

  it('returns dismissed when user closes One Tap, and immediately redirects to Account Chooser on next Google click', async () => {
    const navigated = [];
    const session = new Map();
    let oneTapCalls = 0;

    // 1st click: user closes One Tap with X -> stays on modal (no redirect)
    const firstRes = await startGoogleOAuthFlow(
      { auth: {} },
      {
        userAgent:
          'Mozilla/5.0 (Linux; Android 14; SM-S928N) Chrome/130.0.0.0 Mobile Safari/537.36',
        hostname: 'checkjari.com',
        origin: 'https://checkjari.com',
        hasCryptoSubtle: true,
        getSessionItem: (k) => session.get(k) ?? null,
        setSessionItem: (k, v) => session.set(k, v),
        navigate: (url) => navigated.push(url),
        requestOneTap: async () => {
          oneTapCalls += 1;
          return { status: 'dismissed' };
        },
      }
    );

    expect(firstRes).toEqual({ outcome: 'dismissed' });
    expect(navigated).toHaveLength(0);
    expect(oneTapCalls).toBe(1);

    // 2nd click in same session (after Chrome cooldown is active): skips doomed One Tap wait and redirects in 0ms
    const secondRes = await startGoogleOAuthFlow(
      { auth: {} },
      {
        userAgent:
          'Mozilla/5.0 (Linux; Android 14; SM-S928N) Chrome/130.0.0.0 Mobile Safari/537.36',
        hostname: 'checkjari.com',
        origin: 'https://checkjari.com',
        hasCryptoSubtle: true,
        getSessionItem: (k) => session.get(k) ?? null,
        setSessionItem: (k, v) => session.set(k, v),
        navigate: (url) => navigated.push(url),
        requestOneTap: async () => {
          oneTapCalls += 1;
          return { status: 'dismissed' };
        },
      }
    );

    expect(secondRes).toEqual({ outcome: 'redirected' });
    expect(oneTapCalls).toBe(1); // Did not call suppressed One Tap a 2nd time
    expect(navigated[0]).toContain('https://accounts.google.com/o/oauth2/v2/auth?');
  });

  it('forwards returnUrl and pendingAction into Vercel Preview Supabase OAuth redirectTo callback URL', async () => {
    const oauthCalls = [];
    const session = new Map([
      ['returnUrl', '/collections/curation/caldecott'],
      ['pendingAction', 'like_book_10288'],
    ]);
    const mockSupabase = {
      auth: {
        signInWithOAuth: async (payload) => {
          oauthCalls.push(payload);
          return { data: {}, error: null };
        },
      },
    };

    const res = await startGoogleOAuthFlow(mockSupabase, {
      userAgent:
        'Mozilla/5.0 (Linux; Android 14; SM-S928N) Chrome/130.0.0.0 Mobile Safari/537.36',
      hostname: 'kids-library-git-dev-hannas-projects-23405f99.vercel.app',
      origin: 'https://kids-library-git-dev-hannas-projects-23405f99.vercel.app',
      hasCryptoSubtle: true,
      getSessionItem: (k) => session.get(k) ?? null,
      setSessionItem: (k, v) => session.set(k, v),
      navigate: () => {},
    });

    expect(res).toEqual({ outcome: 'redirected' });
    expect(oauthCalls).toHaveLength(1);
    const redirectTo = new URL(oauthCalls[0].options.redirectTo);
    expect(redirectTo.pathname).toBe('/auth/callback');
    expect(redirectTo.searchParams.get('step')).toBe('2');
    expect(redirectTo.searchParams.get('returnUrl')).toBe('/collections/curation/caldecott');
    expect(redirectTo.searchParams.get('pendingAction')).toBe('like_book_10288');
  });
});

import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import {
  DEFAULT_GOOGLE_CLIENT_ID,
  shouldUseDirectGoogleOAuth,
  sha256Hex,
  buildGoogleIdTokenAuthUrl,
  parseGoogleOAuthCallback,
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
});

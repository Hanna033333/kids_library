import type { SupabaseClient } from '@supabase/supabase-js';

export const DEFAULT_GOOGLE_CLIENT_ID =
  '868070836558-9qmh3rqu45hg2a7auvgmc0gr4cfj94o4.apps.googleusercontent.com';

export const GOOGLE_OAUTH_NONCE_KEY = 'google_oauth_nonce';
export const GOOGLE_OAUTH_STATE_KEY = 'google_oauth_state';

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

export async function startGoogleOAuthFlow(supabase: SupabaseClient): Promise<void> {
  const canUseDirect =
    typeof window !== 'undefined' &&
    shouldUseDirectGoogleOAuth(window.location.hostname) &&
    Boolean(globalThis.crypto?.subtle);

  if (canUseDirect) {
    const rawNonce = generateRandomHex(32);
    const state = generateRandomHex(16);
    const hashedNonce = await sha256Hex(rawNonce);

    sessionStorage.setItem(GOOGLE_OAUTH_NONCE_KEY, rawNonce);
    sessionStorage.setItem(GOOGLE_OAUTH_STATE_KEY, state);

    const authUrl = buildGoogleIdTokenAuthUrl({
      origin: window.location.origin,
      hashedNonce,
      state,
    });
    window.location.assign(authUrl);
    return;
  }

  // Vercel Preview(*.vercel.app) 등 와일드카드 도메인은 Supabase OAuth로 안전 폴백
  const { error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: `${window.location.origin}/auth/callback?step=2`,
    },
  });
  if (error) throw error;
}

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

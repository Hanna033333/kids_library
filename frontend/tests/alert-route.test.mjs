import { describe, it, expect, beforeEach, vi } from 'vitest';
import { POST } from '@/app/api/alert/route';
import {
  formatFrontendAlertMessage,
  isAllowedRequestOrigin,
  isBotUserAgent,
  resetAlertCooldownForTest,
  shouldIgnoreClientNetworkAlert,
} from '@/lib/alert-config';
import { searchBooks } from '@/lib/api';

function makeRequest(body, headers = {}) {
  return new Request('https://checkjari.com/api/alert', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

describe('POST /api/alert & api_unreachable false-positive prevention', () => {
  beforeEach(() => {
    resetAlertCooldownForTest();
    process.env.TELEGRAM_BOT_TOKEN = 'test-bot-token';
    process.env.TELEGRAM_CHAT_ID = '999999';
    vi.restoreAllMocks();
  });

  it('rejects requests from non-production origins with 403', async () => {
    const req = makeRequest(
      { code: 'auth_signup_failed', detail: 'kakao' },
      { origin: 'https://evil.example.com' }
    );
    const res = await POST(req);
    expect(res.status).toBe(403);
  });

  it('rejects unknown error codes with 400', async () => {
    const req = makeRequest(
      { code: 'arbitrary_spam', detail: 'hello' },
      { origin: 'https://checkjari.com' }
    );
    const res = await POST(req);
    expect(res.status).toBe(400);
  });

  it('sends telegram alert for valid code and suppresses duplicates within cooldown', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);

    const req1 = makeRequest(
      { code: 'auth_signup_failed', detail: 'kakao:timeout' },
      { origin: 'https://checkjari.com' }
    );
    const res1 = await POST(req1);
    expect(res1.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const sentPayload = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(sentPayload.text).toContain('로그인·회원가입이 막혔어요');
    expect(sentPayload.text).toContain('🛠 auth_signup_failed | kakao:timeout');

    // 두 번째 동일 요청은 5분 쿨다운으로 억제
    const req2 = makeRequest(
      { code: 'auth_signup_failed', detail: 'kakao:timeout' },
      { origin: 'https://www.checkjari.com' }
    );
    const res2 = await POST(req2);
    const json2 = await res2.json();
    expect(res2.status).toBe(200);
    expect(json2.skipped).toBe('cooldown');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('skips api_unreachable alert when user-agent is a crawler/render bot', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);

    const req = makeRequest(
      { code: 'api_unreachable', detail: 'TypeError:/api/books/7628/reviews' },
      {
        origin: 'https://checkjari.com',
        'user-agent': 'Mozilla/5.0 (compatible; Baiduspider-render/2.0; +http://www.baidu.com/search/spider.html)',
      }
    );
    const res = await POST(req);
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.skipped).toBe('bot_ua');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('skips api_unreachable alert when backend /health probe succeeds (client-side transient network drop)', async () => {
    const fetchMock = vi.fn(async (url) => {
      if (String(url).endsWith('/health')) {
        return new Response(JSON.stringify({ status: 'ok' }), {
          status: 200,
          headers: { 'access-control-allow-origin': 'https://checkjari.com' },
        });
      }
      return { ok: true };
    });
    vi.stubGlobal('fetch', fetchMock);

    const req = makeRequest(
      { code: 'api_unreachable', detail: 'TypeError:/api/books/search' },
      {
        origin: 'https://checkjari.com',
        'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
      }
    );
    const res = await POST(req);
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.skipped).toBe('backend_healthy');
    // /health 조회 1회만 호출되고 Telegram sendMessage는 호출되지 않아야 함
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('/health');
  });

  it('sends api_unreachable alert when backend /health probe fails or returns 503', async () => {
    const fetchMock = vi.fn(async (url) => {
      if (String(url).endsWith('/health')) {
        throw new TypeError('fetch failed');
      }
      return { ok: true };
    });
    vi.stubGlobal('fetch', fetchMock);

    const req = makeRequest(
      { code: 'api_unreachable', detail: 'AbortError:/api/books/search' },
      {
        origin: 'https://checkjari.com',
        'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)',
      }
    );
    const res = await POST(req);
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1][0])).toContain('api.telegram.org');
  });

  it('filters client-side false positives (unloading, hidden tab, offline, webdriver/bots) only for api_unreachable', () => {
    expect(isBotUserAgent('Mozilla/5.0 (compatible; ExaUser/1.0; +https://exauser.crawler.exa.ai)')).toBe(true);
    expect(isBotUserAgent('Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/116.0.0.0 Safari/537.36')).toBe(true);
    expect(isBotUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) Barcelona 460.0')).toBe(false);

    expect(
      shouldIgnoreClientNetworkAlert('api_unreachable', {
        isUnloading: true,
        visibilityState: 'visible',
        onLine: true,
        userAgent: 'Mozilla/5.0 (iPhone)',
        webdriver: false,
      })
    ).toBe(true);

    expect(
      shouldIgnoreClientNetworkAlert('api_unreachable', {
        isUnloading: false,
        visibilityState: 'hidden',
        onLine: true,
        userAgent: 'Mozilla/5.0 (iPhone)',
        webdriver: false,
      })
    ).toBe(true);

    expect(
      shouldIgnoreClientNetworkAlert('api_unreachable', {
        isUnloading: false,
        visibilityState: 'visible',
        onLine: false,
        userAgent: 'Mozilla/5.0 (iPhone)',
        webdriver: false,
      })
    ).toBe(true);

    expect(
      shouldIgnoreClientNetworkAlert('api_unreachable', {
        isUnloading: false,
        visibilityState: 'visible',
        onLine: true,
        userAgent: 'Mozilla/5.0 (iPhone)',
        webdriver: true,
      })
    ).toBe(true);

    // 실제 활성 화면의 온라인 일반 유저는 무시하면 안 됨
    expect(
      shouldIgnoreClientNetworkAlert('api_unreachable', {
        isUnloading: false,
        visibilityState: 'visible',
        onLine: true,
        userAgent: 'Mozilla/5.0 (iPhone)',
        webdriver: false,
      })
    ).toBe(false);

    // 로그인·게이트웨이 에러는 리다이렉트 중 visibilityState가 바뀌어도 절대 무시하면 안 됨
    expect(
      shouldIgnoreClientNetworkAlert('auth_callback_failed', {
        isUnloading: true,
        visibilityState: 'hidden',
        onLine: true,
        userAgent: 'Mozilla/5.0 (iPhone)',
        webdriver: false,
      })
    ).toBe(false);
  });

  it('does not report api_unreachable when fetch throws external AbortError before internal timeout', async () => {
    vi.stubGlobal('window', { location: { hostname: 'checkjari.com' } });
    const fetchMock = vi.fn(async (url) => {
      if (String(url).includes('/api/books/search')) {
        const abortErr = new Error('The operation was aborted.');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      return { ok: true };
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(searchBooks('토끼')).rejects.toThrow('The operation was aborted.');
    // 내부 타임아웃이 만료된 것이 아닌 브라우저 네비게이션 취소 AbortError는 /api/alert를 호출하지 않아야 함
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('formats short 4-line planner-friendly message', () => {
    const msg = formatFrontendAlertMessage(
      'api_unreachable',
      '/api/books/search',
      3,
      new Date('2026-12-12T04:05:00Z')
    );
    const lines = msg.split('\n');
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain('(13:05) (+3건 누적)');
    expect(lines[3]).toBe('🛠 api_unreachable | /api/books/search');
    expect(isAllowedRequestOrigin(null, 'https://checkjari.com/auth/callback')).toBe(true);
    expect(isAllowedRequestOrigin(null, 'http://localhost:3000/auth')).toBe(false);
  });
});

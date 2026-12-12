import { describe, it, expect, beforeEach, vi } from 'vitest';
import { POST } from '@/app/api/alert/route';
import {
  formatFrontendAlertMessage,
  isAllowedRequestOrigin,
  resetAlertCooldownForTest,
} from '@/lib/alert-config';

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

describe('POST /api/alert', () => {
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

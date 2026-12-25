import { NextRequest, NextResponse } from 'next/server';
import {
  checkAndReserveCooldown,
  formatFrontendAlertMessage,
  isAllowedRequestOrigin,
  isBotUserAgent,
  isValidAlertCode,
  sanitizeDetail,
} from '@/lib/alert-config';

const HEALTH_PROBE_TIMEOUT_MS = 4000;

function getProductionApiBaseUrl(): string {
  const configured = (process.env.NEXT_PUBLIC_API_URL || '').trim().replace(/\/+$/, '');
  if (!configured || configured.includes('localhost') || configured.includes('127.0.0.1')) {
    return 'https://api.checkjari.com';
  }
  return configured;
}

/**
 * 클라이언트에서 api_unreachable 리포트가 들어왔을 때,
 * Vercel 서버에서 백엔드 /health(CORS 헤더 포함)를 직접 재확인하여
 * 단발성 모바일 통신 끊김이나 브라우저 소켓 취소로 인한 오탐 알림을 차단한다.
 */
async function isBackendReachableAndHealthy(): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HEALTH_PROBE_TIMEOUT_MS);
  try {
    const resp = await fetch(`${getProductionApiBaseUrl()}/health`, {
      method: 'GET',
      headers: { Origin: 'https://checkjari.com' },
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!resp.ok) return false;
    if (typeof resp.headers?.get === 'function') {
      const allowOrigin = resp.headers.get('access-control-allow-origin');
      if (allowOrigin !== 'https://checkjari.com' && allowOrigin !== '*') {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function POST(request: NextRequest) {
  // 1. Origin / Referer 검증 (외부 어뷰징 차단)
  const origin = request.headers.get('origin');
  const referer = request.headers.get('referer');
  if (!isAllowedRequestOrigin(origin, referer)) {
    return NextResponse.json({ ok: false, error: 'forbidden_origin' }, { status: 403 });
  }

  let body: { code?: unknown; detail?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'invalid_json' }, { status: 400 });
  }

  // 2. 허용된 에러코드 화이트리스트 검증
  if (!isValidAlertCode(body.code)) {
    return NextResponse.json({ ok: false, error: 'invalid_code' }, { status: 400 });
  }

  const code = body.code;
  const detail = sanitizeDetail(body.detail);

  // 3. api_unreachable 오탐 방어: 크롤러 봇 UA 제외 및 서버 측 /health 실시간 교차 검증
  if (code === 'api_unreachable') {
    const userAgent = request.headers.get('user-agent');
    if (isBotUserAgent(userAgent)) {
      return NextResponse.json({ ok: true, skipped: 'bot_ua' }, { status: 200 });
    }
    const healthy = await isBackendReachableAndHealthy();
    if (healthy) {
      return NextResponse.json({ ok: true, skipped: 'backend_healthy' }, { status: 200 });
    }
  }

  const alertKey = `${code}:${detail.slice(0, 40)}`;

  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!botToken || !chatId) {
    return NextResponse.json({ ok: false, skipped: 'unconfigured' }, { status: 200 });
  }

  // 4. 인메모리 5분 쿨다운
  const { allowed, suppressed } = checkAndReserveCooldown(alertKey);
  if (!allowed) {
    return NextResponse.json({ ok: true, skipped: 'cooldown' }, { status: 200 });
  }

  const text = formatFrontendAlertMessage(code, detail, suppressed);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const resp = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        disable_web_page_preview: true,
      }),
      signal: controller.signal,
    });
    return NextResponse.json({ ok: resp.ok }, { status: 200 });
  } catch {
    return NextResponse.json({ ok: false, error: 'telegram_unreachable' }, { status: 200 });
  } finally {
    clearTimeout(timer);
  }
}

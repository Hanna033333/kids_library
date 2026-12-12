import { NextRequest, NextResponse } from 'next/server';
import {
  checkAndReserveCooldown,
  formatFrontendAlertMessage,
  isAllowedRequestOrigin,
  isValidAlertCode,
  sanitizeDetail,
} from '@/lib/alert-config';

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
  const alertKey = `${code}:${detail.slice(0, 40)}`;

  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!botToken || !chatId) {
    return NextResponse.json({ ok: false, skipped: 'unconfigured' }, { status: 200 });
  }

  // 3. 인메모리 5분 쿨다운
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

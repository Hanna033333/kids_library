"""
2027 칼데콧 수상작 발표일(2027-01-26) 자동 리마인더 서비스
- 발표 당일 오전 9시(KST)에 텔레그램(및 설정 시 Slack Webhook)으로 1회 알림 발송
- 발표일이 지나거나 발송이 완료되면 백그라운드 태스크가 스스로 종료되어 리소스를 점유하지 않음
"""

import asyncio
import datetime
import html
import os
import tempfile
from typing import Any, Dict, Optional

try:
    import httpx
except ImportError:  # pragma: no cover - 경량 테스트 환경 대응
    httpx = None  # type: ignore

try:
    from services.telegram_notifier import send_telegram_message
except ImportError:  # pragma: no cover - 경량 테스트 환경 대응
    async def send_telegram_message(text: str, button_text: Optional[str] = None, button_url: Optional[str] = None) -> bool:
        return False


KST = datetime.timezone(datetime.timedelta(hours=9))
DEFAULT_CALDECOTT_ANNOUNCEMENT_DATE = datetime.date(2027, 1, 26)
DEFAULT_CALDECOTT_REMINDER_HOUR = 9
ALA_CALDECOTT_URL = "https://www.ala.org/alsc/awardsgrants/bookmedia/caldecott"


def is_caldecott_reminder_enabled() -> bool:
    raw = os.getenv("CALDECOTT_REMINDER_ENABLED", "true").strip().lower()
    return raw not in ("0", "false", "no", "off")


def get_caldecott_reminder_date() -> datetime.date:
    raw = os.getenv("CALDECOTT_REMINDER_DATE", "").strip()
    if raw:
        try:
            return datetime.date.fromisoformat(raw)
        except ValueError:
            pass
    return DEFAULT_CALDECOTT_ANNOUNCEMENT_DATE


def get_caldecott_reminder_hour() -> int:
    raw = os.getenv("CALDECOTT_REMINDER_HOUR", str(DEFAULT_CALDECOTT_REMINDER_HOUR)).strip()
    try:
        hour = int(raw)
        if 0 <= hour <= 23:
            return hour
    except ValueError:
        pass
    return DEFAULT_CALDECOTT_REMINDER_HOUR


def get_caldecott_state_file_path() -> str:
    return (
        os.getenv("CALDECOTT_REMINDER_STATE_FILE")
        or os.path.join(tempfile.gettempdir(), "checkjari_caldecott_reminder_sent.txt")
    )


def get_slack_webhook_url() -> str:
    return (
        os.getenv("SLACK_CALDECOTT_REMINDER_WEBHOOK_URL")
        or os.getenv("SLACK_WEBHOOK_URL")
        or ""
    ).strip()


def load_sent_date(state_file: str) -> Optional[datetime.date]:
    try:
        if os.path.isfile(state_file):
            with open(state_file, "r", encoding="utf-8") as f:
                raw = f.read().strip()
            if raw:
                return datetime.date.fromisoformat(raw)
    except Exception:
        pass
    return None


def save_sent_date(state_file: str, sent_date: datetime.date) -> None:
    try:
        with open(state_file, "w", encoding="utf-8") as f:
            f.write(sent_date.isoformat())
    except Exception as e:
        print(f"⚠️ [Caldecott Reminder] 상태 파일 저장 실패: {e}")


def should_trigger_caldecott_reminder(
    now_kst: datetime.datetime,
    target_date: datetime.date,
    target_hour: int,
    sent_date: Optional[datetime.date],
) -> bool:
    """발표 당일 지정 시각 이후 아직 발송하지 않은 경우 True를 반환합니다."""
    if sent_date == target_date:
        return False
    return now_kst.date() == target_date and now_kst.hour >= target_hour


def is_reminder_expired(
    now_kst: datetime.datetime,
    target_date: datetime.date,
    sent_date: Optional[datetime.date],
) -> bool:
    """이미 해당 발표일 알림을 보냈거나 발표일이 지난 경우 True를 반환합니다."""
    return sent_date == target_date or now_kst.date() > target_date


def format_caldecott_reminder_html(
    target_date: Optional[datetime.date] = None,
) -> str:
    """텔레그램 발송용 HTML 포맷의 칼데콧 발표일 리마인더 메시지를 생성합니다."""
    d = target_date or get_caldecott_reminder_date()
    year = d.year
    prev_year = year - 1
    date_str = d.isoformat()
    return "\n".join(
        [
            f"🏆 <b>[책자리 리마인더] 오늘은 {year} 칼데콧 수상작 발표일!</b> ({html.escape(date_str)})",
            "━━━━━━━━━━━━━━━━━━━",
            f"미국도서관협회(ALA) {year} 칼데콧 메달/아너상 발표를 확인하고 책자리에 새 수상작을 추가해 주세요.",
            "",
            "<b>📋 오늘 할 일 체크리스트</b>",
            f"1. 공식 발표 확인: {html.escape(ALA_CALDECOTT_URL)}",
            "2. 수상작 DB 추가 (미리보기 → 반영):",
            f"   <code>python3 backend/scripts/add_caldecott_winner.py --isbn &lt;ISBN13&gt; --year {year} --dry-run</code>",
            f"3. 프론트 SEO 연도 문구 업데이트 (2000-{prev_year} → 2000-{year}):",
            "   • frontend/app/caldecott/page.tsx",
            "   • frontend/lib/caldecott-api.ts",
            "   • frontend/app/books/page.tsx",
            "   • frontend/app/collections/curation/[tag]/page.tsx",
            "4. 문서 업데이트: <code>docs/caldecott_winners.md</code>",
        ]
    )


def format_caldecott_reminder_slack(
    target_date: Optional[datetime.date] = None,
) -> str:
    """Slack Incoming Webhook 발송용 mrkdwn 포맷 메시지를 생성합니다."""
    d = target_date or get_caldecott_reminder_date()
    year = d.year
    prev_year = year - 1
    date_str = d.isoformat()
    return "\n".join(
        [
            f"🏆 *[책자리 리마인더] 오늘은 {year} 칼데콧 수상작 발표일!* ({date_str})",
            f"• 공식 발표 확인: {ALA_CALDECOTT_URL}",
            f"• DB 추가 명령: `python3 backend/scripts/add_caldecott_winner.py --isbn <ISBN13> --year {year} --dry-run`",
            f"• SEO 연도 수정 (`2000-{prev_year}` → `2000-{year}`): `caldecott/page.tsx`, `caldecott-api.ts`, `books/page.tsx`, `collections/curation/[tag]/page.tsx`",
            "• 문서 반영: `docs/caldecott_winners.md`",
        ]
    )


async def send_slack_webhook_message(
    text: str,
    webhook_url: Optional[str] = None,
) -> bool:
    target_url = (webhook_url if webhook_url is not None else get_slack_webhook_url()).strip()
    if not target_url or httpx is None:
        return False

    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(target_url, json={"text": text})
            if 200 <= resp.status_code < 300:
                return True
            print(f"❌ [Slack] 칼데콧 리마인더 전송 실패: HTTP {resp.status_code}")
            return False
    except Exception as e:
        print(f"❌ [Slack] 칼데콧 리마인더 전송 중 에러: {e}")
        return False


def build_caldecott_reminder_preview(
    target_date: Optional[datetime.date] = None,
) -> Dict[str, Any]:
    d = target_date or get_caldecott_reminder_date()
    return {
        "enabled": is_caldecott_reminder_enabled(),
        "target_date": d.isoformat(),
        "target_hour_kst": get_caldecott_reminder_hour(),
        "ala_url": ALA_CALDECOTT_URL,
        "message_html": format_caldecott_reminder_html(d),
        "message_slack": format_caldecott_reminder_slack(d),
    }


async def send_caldecott_reminder(
    target_date: Optional[datetime.date] = None,
) -> Dict[str, Any]:
    """칼데콧 발표일 리마인더를 텔레그램(및 설정 시 Slack)으로 발송합니다."""
    d = target_date or get_caldecott_reminder_date()
    message_html = format_caldecott_reminder_html(d)
    message_slack = format_caldecott_reminder_slack(d)

    telegram_sent = await send_telegram_message(
        text=message_html,
        button_text="🏆 ALA 칼데콧 공식 페이지 보기",
        button_url=ALA_CALDECOTT_URL,
    )

    slack_url = get_slack_webhook_url()
    slack_configured = bool(slack_url)
    slack_sent = False
    if slack_configured:
        slack_sent = await send_slack_webhook_message(
            text=message_slack,
            webhook_url=slack_url,
        )

    return {
        "ok": telegram_sent or slack_sent,
        "target_date": d.isoformat(),
        "telegram_sent": telegram_sent,
        "slack_configured": slack_configured,
        "slack_sent": slack_sent,
        "message_html": message_html,
    }


async def _send_with_retry(
    target_date: datetime.date,
    max_attempts: int = 3,
    base_delay: float = 5.0,
) -> Dict[str, Any]:
    last_result: Optional[Dict[str, Any]] = None
    for attempt in range(1, max_attempts + 1):
        try:
            res = await send_caldecott_reminder(target_date=target_date)
            last_result = res
            if res.get("ok"):
                return res
            print(
                f"⚠️ [Caldecott Reminder] 발송 미완료 (시도 {attempt}/{max_attempts}): "
                f"telegram={res.get('telegram_sent')}, slack={res.get('slack_sent')}"
            )
        except Exception as e:
            print(f"⚠️ [Caldecott Reminder] 예외 발생 (시도 {attempt}/{max_attempts}): {e}")

        if attempt < max_attempts:
            await asyncio.sleep(base_delay * attempt)

    return last_result or {"ok": False, "target_date": target_date.isoformat()}


async def caldecott_reminder_scheduler():
    """2027-01-26 09:00 KST에 칼데콧 수상작 추가 리마인더를 1회 발송합니다."""
    if not is_caldecott_reminder_enabled():
        print("⏸️ [Caldecott Reminder] CALDECOTT_REMINDER_ENABLED=false 로 비활성화됨")
        return

    target_date = get_caldecott_reminder_date()
    target_hour = get_caldecott_reminder_hour()
    state_file = get_caldecott_state_file_path()
    sent_date = load_sent_date(state_file)

    now_kst = datetime.datetime.now(KST)
    if is_reminder_expired(now_kst, target_date, sent_date):
        print(
            f"✅ [Caldecott Reminder] {target_date.isoformat()} 리마인더 이미 완료 또는 기간 경과 -> 스케줄러 종료"
        )
        return

    print(
        f"⏰ [Caldecott Reminder] {target_date.isoformat()} {target_hour:02d}:00 KST 리마인더 대기 시작..."
    )

    while True:
        try:
            now_kst = datetime.datetime.now(KST)
            if is_reminder_expired(now_kst, target_date, sent_date):
                print(f"✅ [Caldecott Reminder] {target_date.isoformat()} 리마인더 완료/만료 -> 종료")
                break

            if should_trigger_caldecott_reminder(now_kst, target_date, target_hour, sent_date):
                print(f"🏆 [Caldecott Reminder] 발표일 감지 ({target_date.isoformat()}) -> 알림 발송 시작")
                res = await _send_with_retry(target_date=target_date)
                sent_date = target_date
                if res.get("ok"):
                    save_sent_date(state_file, target_date)
                    print(
                        f"✅ [Caldecott Reminder] 발송 완료: "
                        f"telegram={res.get('telegram_sent')}, slack={res.get('slack_sent')}"
                    )
                else:
                    print(f"❌ [Caldecott Reminder] 발송 최종 실패: {res}")
                break
        except asyncio.CancelledError:
            print("🛑 [Caldecott Reminder] 태스크 종료")
            break
        except Exception as e:
            print(f"⚠️ [Caldecott Reminder] 루프 예외: {e}")

        await asyncio.sleep(60)

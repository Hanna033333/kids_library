"""
책자리 매일 아침 회원수 리포트 생성 및 알림 발송 서비스
- Supabase `members` 테이블에서 누적 회원수, 어제/전일/최근 7일/오늘 신규 가입자 및 가입 경로 집계
- 기본 채널: 기존 운영 텔레그램 봇 (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`)
- 선택 채널: Slack Incoming Webhook (`SLACK_MEMBER_REPORT_WEBHOOK_URL` 또는 `SLACK_WEBHOOK_URL` 설정 시 동시 발송)
"""

import os
import asyncio
import datetime
import html
from collections import Counter
from typing import Any, Dict, Optional

import httpx
from supabase import create_client
from services.telegram_notifier import send_telegram_message

KST = datetime.timezone(datetime.timedelta(hours=9))
WEEKDAY_KO = ("월", "화", "수", "목", "금", "토", "일")
PROVIDER_LABELS = {
    "kakao": "카카오",
    "google": "구글",
    "apple": "애플",
    "email": "이메일",
    "unknown": "기타",
}


def _kst_day_start_iso(target_date: datetime.date) -> str:
    """KST 기준 해당 날짜 00:00:00 ISO 문자열을 반환합니다."""
    return f"{target_date.isoformat()}T00:00:00+09:00"


def _format_signed_count(value: int) -> str:
    if value > 0:
        return f"+{value:,}명"
    if value < 0:
        return f"{value:,}명"
    return "0명"


def _format_delta_label(delta: int) -> str:
    if delta > 0:
        return f"전일 대비 +{delta:,}명"
    if delta < 0:
        return f"전일 대비 {delta:,}명"
    return "전일 동일"


def _format_provider_summary(provider_counts: Dict[str, int]) -> str:
    if not provider_counts:
        return ""
    sorted_items = sorted(provider_counts.items(), key=lambda x: (-x[1], x[0]))
    parts = [
        f"{PROVIDER_LABELS.get(provider, provider)} {count:,}"
        for provider, count in sorted_items
    ]
    return " · ".join(parts)


def get_slack_webhook_url() -> str:
    """아침 회원 리포트용 Slack Webhook URL을 반환합니다 (미설정 시 빈 문자열)."""
    return (
        os.getenv("SLACK_MEMBER_REPORT_WEBHOOK_URL")
        or os.getenv("SLACK_WEBHOOK_URL")
        or ""
    ).strip()


def fetch_daily_member_metrics(
    reference_date: Optional[datetime.date] = None,
) -> Dict[str, Any]:
    """Supabase `members` 테이블에서 아침 회원 현황 지표를 조회합니다."""
    today_date = reference_date or datetime.datetime.now(KST).date()
    yesterday = today_date - datetime.timedelta(days=1)
    day_before = today_date - datetime.timedelta(days=2)
    seven_days_ago = today_date - datetime.timedelta(days=7)
    tomorrow = today_date + datetime.timedelta(days=1)

    try:
        url = os.getenv("SUPABASE_URL")
        key = (
            os.getenv("SUPABASE_SERVICE_ROLE_KEY")
            or os.getenv("SUPABASE_SERVICE_KEY")
            or os.getenv("SUPABASE_KEY")
        )
        if not url or not key:
            return {
                "ok": False,
                "date": today_date.isoformat(),
                "weekday": WEEKDAY_KO[today_date.weekday()],
                "error": "Supabase credentials missing",
            }

        sb = create_client(url, key)

        total_res = (
            sb.table("members")
            .select("id", count="exact")
            .limit(1)
            .execute()
        )
        yesterday_res = (
            sb.table("members")
            .select("id,provider", count="exact")
            .gte("created_at", _kst_day_start_iso(yesterday))
            .lt("created_at", _kst_day_start_iso(today_date))
            .execute()
        )
        prev_day_res = (
            sb.table("members")
            .select("id", count="exact")
            .gte("created_at", _kst_day_start_iso(day_before))
            .lt("created_at", _kst_day_start_iso(yesterday))
            .limit(1)
            .execute()
        )
        last_7d_res = (
            sb.table("members")
            .select("id", count="exact")
            .gte("created_at", _kst_day_start_iso(seven_days_ago))
            .lt("created_at", _kst_day_start_iso(today_date))
            .limit(1)
            .execute()
        )
        today_res = (
            sb.table("members")
            .select("id", count="exact")
            .gte("created_at", _kst_day_start_iso(today_date))
            .lt("created_at", _kst_day_start_iso(tomorrow))
            .limit(1)
            .execute()
        )

        yesterday_rows = yesterday_res.data or []
        provider_counter = Counter(
            (row.get("provider") or "unknown").lower() for row in yesterday_rows
        )

        total_members = total_res.count or 0
        yesterday_signups = (
            yesterday_res.count
            if yesterday_res.count is not None
            else len(yesterday_rows)
        )
        prev_day_signups = prev_day_res.count or 0
        last_7d_signups = last_7d_res.count or 0
        today_signups = today_res.count or 0

        return {
            "ok": True,
            "date": today_date.isoformat(),
            "weekday": WEEKDAY_KO[today_date.weekday()],
            "yesterday": yesterday.isoformat(),
            "total_members": total_members,
            "yesterday_signups": yesterday_signups,
            "prev_day_signups": prev_day_signups,
            "delta_vs_prev_day": yesterday_signups - prev_day_signups,
            "last_7d_signups": last_7d_signups,
            "today_signups": today_signups,
            "yesterday_providers": dict(provider_counter),
        }
    except Exception as e:
        print(f"⚠️ [Daily Member Report] Supabase 조회 실패: {e}")
        return {
            "ok": False,
            "date": today_date.isoformat(),
            "weekday": WEEKDAY_KO[today_date.weekday()],
            "error": str(e),
        }


def format_daily_member_report_html(metrics: Dict[str, Any]) -> str:
    """텔레그램 발송용 HTML 포맷의 아침 회원 현황 메시지를 생성합니다."""
    date_label = f"{metrics.get('date', '')} ({metrics.get('weekday', '')})"
    if not metrics.get("ok"):
        err = html.escape(str(metrics.get("error", "알 수 없는 오류")))
        return (
            f"⚠️ <b>[책자리 아침 회원 현황 조회 실패]</b> ({html.escape(date_label)})\n"
            f"• 원인: {err}"
        )

    total = metrics["total_members"]
    yesterday = metrics["yesterday_signups"]
    delta = metrics["delta_vs_prev_day"]
    last_7d = metrics["last_7d_signups"]
    today_cnt = metrics.get("today_signups", 0)
    provider_summary = _format_provider_summary(metrics.get("yesterday_providers") or {})

    lines = [
        f"☀️ <b>[책자리 아침 회원 현황]</b> ({html.escape(date_label)})",
        "━━━━━━━━━━━━━━━━━━━",
        f"👥 <b>누적 회원수</b>: <b>{total:,}명</b>",
        f"🆕 <b>어제 신규 가입</b>: <b>{_format_signed_count(yesterday)}</b> ({_format_delta_label(delta)})",
    ]
    if provider_summary:
        lines.append(f"• 어제 가입 경로: {html.escape(provider_summary)}")
    lines.append(f"📅 <b>최근 7일 신규</b>: <b>{_format_signed_count(last_7d)}</b>")
    if today_cnt > 0:
        lines.append(f"🌅 <b>오늘 신규(0시~현재)</b>: <b>+{today_cnt:,}명</b>")

    return "\n".join(lines)


def format_daily_member_report_slack(metrics: Dict[str, Any]) -> str:
    """Slack Incoming Webhook 발송용 mrkdwn 포맷 메시지를 생성합니다."""
    date_label = f"{metrics.get('date', '')} ({metrics.get('weekday', '')})"
    if not metrics.get("ok"):
        err = str(metrics.get("error", "알 수 없는 오류"))
        return (
            f"⚠️ *[책자리 아침 회원 현황 조회 실패]* ({date_label})\n"
            f"• 원인: {err}"
        )

    total = metrics["total_members"]
    yesterday = metrics["yesterday_signups"]
    delta = metrics["delta_vs_prev_day"]
    last_7d = metrics["last_7d_signups"]
    today_cnt = metrics.get("today_signups", 0)
    provider_summary = _format_provider_summary(metrics.get("yesterday_providers") or {})

    lines = [
        f"☀️ *[책자리 아침 회원 현황]* ({date_label})",
        f"• 누적 회원수: *{total:,}명*",
        f"• 어제 신규 가입: *{_format_signed_count(yesterday)}* ({_format_delta_label(delta)})",
    ]
    if provider_summary:
        lines.append(f"  └ 가입 경로: {provider_summary}")
    lines.append(f"• 최근 7일 신규: *{_format_signed_count(last_7d)}*")
    if today_cnt > 0:
        lines.append(f"• 오늘 신규(0시~현재): *+{today_cnt:,}명*")

    return "\n".join(lines)


async def send_slack_webhook_message(
    text: str,
    webhook_url: Optional[str] = None,
) -> bool:
    """Slack Incoming Webhook으로 텍스트 메시지를 전송합니다."""
    target_url = (webhook_url if webhook_url is not None else get_slack_webhook_url()).strip()
    if not target_url:
        return False

    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(target_url, json={"text": text})
            if 200 <= resp.status_code < 300:
                return True
            print(f"❌ [Slack] 아침 회원 리포트 전송 실패: HTTP {resp.status_code}")
            return False
    except Exception as e:
        print(f"❌ [Slack] 아침 회원 리포트 전송 중 에러: {e}")
        return False


async def generate_daily_member_report(
    reference_date: Optional[datetime.date] = None,
) -> Dict[str, Any]:
    """아침 회원 현황 지표와 채널별 메시지를 생성합니다."""
    metrics = await asyncio.to_thread(fetch_daily_member_metrics, reference_date)
    return {
        "date": metrics.get("date"),
        "metrics": metrics,
        "message_html": format_daily_member_report_html(metrics),
        "message_slack": format_daily_member_report_slack(metrics),
    }


async def send_daily_member_report(
    reference_date: Optional[datetime.date] = None,
    notify_on_error: bool = False,
) -> Dict[str, Any]:
    """아침 회원 현황 리포트를 생성하여 텔레그램(및 설정 시 Slack)으로 발송합니다."""
    report = await generate_daily_member_report(reference_date)
    metrics_ok = bool(report["metrics"].get("ok"))
    slack_url = get_slack_webhook_url()
    slack_configured = bool(slack_url)

    if not metrics_ok and not notify_on_error:
        report["telegram_sent"] = False
        report["slack_configured"] = slack_configured
        report["slack_sent"] = False
        report["ok"] = False
        return report

    telegram_sent = await send_telegram_message(text=report["message_html"])

    slack_sent = False
    if slack_configured:
        slack_sent = await send_slack_webhook_message(
            text=report["message_slack"],
            webhook_url=slack_url,
        )

    report["telegram_sent"] = telegram_sent
    report["slack_configured"] = slack_configured
    report["slack_sent"] = slack_sent
    report["ok"] = metrics_ok and (telegram_sent or slack_sent)
    return report

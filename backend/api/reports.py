"""
성과 리포트 API 및 자동 스케줄러
- 주간 성과 리포트: 매주 월요일 09:00 KST (텔레그램 + Notion)
- 아침 회원수 리포트: 매일 09:00 KST (텔레그램 + 선택적 Slack Webhook)
"""

import os
import hmac
import html
import asyncio
import datetime
import tempfile
from typing import Any, Dict, Optional
from fastapi import APIRouter, HTTPException, Query
from services.weekly_report import (
    generate_weekly_report,
    send_weekly_report_to_telegram,
    KST,
)
from services.daily_member_report import (
    generate_daily_member_report,
    send_daily_member_report,
)
from services.telegram_notifier import send_telegram_message

router = APIRouter(prefix="/api/reports", tags=["reports"])


def _verify_admin_token(token: str):
    expected = os.getenv("THREADS_ADMIN_TOKEN", "")
    if not expected or not hmac.compare_digest(token or "", expected):
        raise HTTPException(status_code=403, detail="Unauthorized admin token")


def _is_daily_member_report_enabled() -> bool:
    raw = os.getenv("DAILY_MEMBER_REPORT_ENABLED", "true").strip().lower()
    return raw not in ("0", "false", "no", "off")


def _get_daily_member_report_hour() -> int:
    raw = os.getenv("DAILY_MEMBER_REPORT_HOUR", "9").strip()
    try:
        hour = int(raw)
        if 0 <= hour <= 23:
            return hour
    except ValueError:
        pass
    return 9


def _get_daily_state_file_path() -> str:
    return (
        os.getenv("DAILY_MEMBER_REPORT_STATE_FILE")
        or os.path.join(tempfile.gettempdir(), "checkjari_daily_member_report_last_sent.txt")
    )


def _load_last_sent_date(state_file: str) -> Optional[datetime.date]:
    try:
        if os.path.isfile(state_file):
            with open(state_file, "r", encoding="utf-8") as f:
                raw = f.read().strip()
            if raw:
                return datetime.date.fromisoformat(raw)
    except Exception:
        pass
    return None


def _save_last_sent_date(state_file: str, sent_date: datetime.date) -> None:
    try:
        with open(state_file, "w", encoding="utf-8") as f:
            f.write(sent_date.isoformat())
    except Exception as e:
        print(f"⚠️ [Daily Member Report Scheduler] 상태 파일 저장 실패: {e}")


def _should_trigger_daily_member_report(
    now_kst: datetime.datetime,
    last_sent_date: Optional[datetime.date],
    target_hour: int,
) -> bool:
    return now_kst.hour == target_hour and last_sent_date != now_kst.date()


@router.get("/weekly/preview")
async def preview_weekly_report(token: str = Query(..., description="관리자 인증 토큰")):
    """텔레그램 발송 없이 주간 성과 리포트 데이터를 미리 확인합니다."""
    _verify_admin_token(token)
    return await generate_weekly_report()


@router.post("/weekly/send")
async def trigger_weekly_report(token: str = Query(..., description="관리자 인증 토큰")):
    """주간 성과 리포트를 즉시 생성하여 텔레그램으로 발송합니다."""
    _verify_admin_token(token)
    result = await send_weekly_report_to_telegram()
    return {
        "ok": result.get("telegram_sent", False),
        "period": result["period"],
        "message_html": result["message_html"],
    }


@router.get("/members/daily/preview")
async def preview_daily_member_report(token: str = Query(..., description="관리자 인증 토큰")):
    """알림 발송 없이 아침 회원수 리포트 데이터를 미리 확인합니다."""
    _verify_admin_token(token)
    return await generate_daily_member_report()


@router.post("/members/daily/send")
async def trigger_daily_member_report(token: str = Query(..., description="관리자 인증 토큰")):
    """아침 회원수 리포트를 즉시 생성하여 텔레그램(및 설정 시 Slack)으로 발송합니다."""
    _verify_admin_token(token)
    result = await send_daily_member_report()
    return {
        "ok": result.get("ok", False),
        "date": result.get("date"),
        "metrics": result.get("metrics"),
        "telegram_sent": result.get("telegram_sent", False),
        "slack_configured": result.get("slack_configured", False),
        "slack_sent": result.get("slack_sent", False),
        "message_html": result.get("message_html"),
    }


async def run_daily_member_report_with_retry(
    today_date: datetime.date,
    max_attempts: int = 3,
    base_delay: float = 5.0,
) -> Dict[str, Any]:
    """일시적 네트워크 오류에 대비해 최대 max_attempts회까지 재시도하며 아침 회원수 리포트를 발송합니다."""
    last_result: Optional[Dict[str, Any]] = None
    last_error: Optional[Exception] = None

    for attempt in range(1, max_attempts + 1):
        try:
            res = await send_daily_member_report(reference_date=today_date)
            last_result = res
            if res.get("ok"):
                return res
            print(
                f"⚠️ [Daily Member Report Scheduler] 발송 미완료 (시도 {attempt}/{max_attempts}): "
                f"metrics_ok={res.get('metrics', {}).get('ok')}, "
                f"telegram_sent={res.get('telegram_sent')}, slack_sent={res.get('slack_sent')}"
            )
        except Exception as e:
            last_error = e
            print(f"⚠️ [Daily Member Report Scheduler] 예외 발생 (시도 {attempt}/{max_attempts}): {e}")

        if attempt < max_attempts:
            await asyncio.sleep(base_delay * attempt)

    if last_error is not None and last_result is None:
        raise last_error
    return last_result or {"ok": False}


async def daily_member_report_scheduler():
    """매일 오전 9시(KST, DAILY_MEMBER_REPORT_HOUR로 변경 가능)에 회원수 현황을 자동 발송합니다."""
    if not _is_daily_member_report_enabled():
        print("⏸️ [Daily Member Report Scheduler] DAILY_MEMBER_REPORT_ENABLED=false 로 비활성화됨")
        return

    target_hour = _get_daily_member_report_hour()
    state_file = _get_daily_state_file_path()
    last_sent_date = _load_last_sent_date(state_file)
    print(
        f"⏰ [Daily Member Report Scheduler] 매일 {target_hour:02d}:00 KST 스케줄러 가동 시작... "
        f"(최근 발송일: {last_sent_date or '없음'})"
    )

    while True:
        try:
            now_kst = datetime.datetime.now(KST)
            today_date = now_kst.date()

            if _should_trigger_daily_member_report(now_kst, last_sent_date, target_hour):
                # 당일 중복/스팸 방지를 위해 시도 시점에 메모리 락 선점
                last_sent_date = today_date
                print(
                    f"☀️ [Daily Member Report Scheduler] {target_hour:02d}:00 감지 ({today_date}) "
                    "-> 아침 회원수 리포트 발송 시작"
                )
                try:
                    res = await run_daily_member_report_with_retry(today_date=today_date)
                    if res.get("ok"):
                        _save_last_sent_date(state_file, today_date)
                        print(
                            f"✅ [Daily Member Report Scheduler] 발송 완료: "
                            f"total={res.get('metrics', {}).get('total_members')}, "
                            f"telegram_sent={res.get('telegram_sent')}, "
                            f"slack_sent={res.get('slack_sent')}"
                        )
                    else:
                        print(f"❌ [Daily Member Report Scheduler] 최종 발송 실패: {res}")
                        err_reason = html.escape(
                            str(res.get("metrics", {}).get("error") or "알림 채널 전송 실패")
                        )
                        await send_telegram_message(
                            f"❌ [아침 회원 리포트 오류] 자동 발송에 실패했습니다: {err_reason}"
                        )
                except Exception as e:
                    print(f"❌ [Daily Member Report Scheduler] 리포트 발송 실패: {e}")
                    await send_telegram_message(
                        f"❌ [아침 회원 리포트 오류] 자동 리포트 생성 실패: {html.escape(str(e))}"
                    )
        except asyncio.CancelledError:
            print("🛑 [Daily Member Report Scheduler] 태스크 종료")
            break
        except Exception as e:
            print(f"⚠️ [Daily Member Report Scheduler] 루프 예외: {e}")

        await asyncio.sleep(60)


async def weekly_report_scheduler():
    """매주 월요일 오전 9시(KST)에 주간 성과 리포트를 텔레그램으로 자동 발송합니다."""
    print("⏰ [Weekly Report Scheduler] 매주 월요일 09:00 KST 스케줄러 가동 시작...")
    last_sent_date = None

    while True:
        try:
            now_kst = datetime.datetime.now(KST)
            today_date = now_kst.date()

            # 월요일(weekday == 0) 오전 9시 (09:00 ~ 09:59) 1일 1회 실행
            if now_kst.weekday() == 0 and now_kst.hour == 9:
                if last_sent_date != today_date:
                    last_sent_date = today_date
                    print(f"📊 [Weekly Report Scheduler] 월요일 09:00 감지 ({today_date}) -> 주간 리포트 발송 시작")
                    try:
                        res = await send_weekly_report_to_telegram(reference_date=today_date)
                        print(f"✅ [Weekly Report Scheduler] 발송 완료: telegram_sent={res.get('telegram_sent')}")
                    except Exception as e:
                        print(f"❌ [Weekly Report Scheduler] 리포트 발송 실패: {e}")
                        await send_telegram_message(f"❌ [주간 리포트 오류] 월요일 자동 리포트 생성 실패: {e}")
        except asyncio.CancelledError:
            print("🛑 [Weekly Report Scheduler] 태스크 종료")
            break
        except Exception as e:
            print(f"⚠️ [Weekly Report Scheduler] 루프 예외: {e}")

        await asyncio.sleep(60)

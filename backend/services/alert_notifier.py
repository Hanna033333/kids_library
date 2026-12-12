"""
책자리 서비스 장애 감지 및 기획자 친화적 텔레그램 알림 모듈.
- 알림 폭탄 방지를 위한 키별 쿨다운(기본 10분) + 억제 건수 누적
- 외부 API(정보나루 등) 슬라이딩 윈도우 연속 실패 감지
- 상용 환경(ALERT_ENABLED=true)에서만 발송, 전송 실패 시 본 요청에 영향 없음
"""
import os
import re
import time
import logging
from collections import deque
from datetime import datetime, timezone, timedelta
from typing import Deque, Dict, Optional, Tuple
import httpx

logger = logging.getLogger(__name__)

KST = timezone(timedelta(hours=9))

# 쿨다운 상태: alert_key -> (last_sent_monotonic, suppressed_count)
_COOLDOWN_STATE: Dict[str, Tuple[float, int]] = {}

# 외부 API 연속 실패 타임스탬프 기록: service_name -> deque[monotonic_ts]
_EXTERNAL_FAILURES: Dict[str, Deque[float]] = {}

# UUID 및 숫자 ID 정규화 패턴 (같은 엔드포인트의 다른 ID를 동일 쿨다운 키로 묶기 위함)
_UUID_RE = re.compile(r"/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?=/|$)")
_INT_ID_RE = re.compile(r"/\d+(?=/|$)")

# API 경로 프리픽스별 기획자용 짧은 한글 설명 (제목, 추정 원인, 조치 안내)
_PATH_DESCRIPTIONS: Tuple[Tuple[str, Tuple[str, str, str]], ...] = (
    ("/api/books/search", (
        "책 검색이 안 되고 있어요",
        "DB 응답 지연 또는 서버 내부 오류",
        "5분 뒤에도 뜨면 점검 요청해 주세요",
    )),
    ("/api/books/{id}/loan", (
        "도서관 대출 여부가 안 나와요",
        "도서관 대출 조회 처리 오류",
        "5분 뒤에도 뜨면 점검 요청해 주세요",
    )),
    ("/api/books", (
        "책 목록·상세가 안 열려요",
        "책 데이터 조회 중 서버 오류",
        "5분 뒤에도 뜨면 점검 요청해 주세요",
    )),
    ("/api/auth", (
        "로그인·회원 처리가 안 돼요",
        "인증 또는 회원 정보 처리 오류",
        "직접 로그인 확인 후 점검 요청해 주세요",
    )),
    ("/api/wishlists", (
        "책 찜하기가 안 돼요",
        "내 서재(찜) 저장/조회 오류",
        "5분 뒤에도 뜨면 점검 요청해 주세요",
    )),
    ("/api/reviews", (
        "도서 리뷰 처리가 안 돼요",
        "리뷰 저장/조회 중 서버 오류",
        "5분 뒤에도 뜨면 점검 요청해 주세요",
    )),
    ("/api/libraries", (
        "도서관 목록 조회가 안 돼요",
        "도서관 검색 API 오류",
        "5분 뒤에도 뜨면 점검 요청해 주세요",
    )),
)

_EXTERNAL_SERVICE_DESCRIPTIONS: Dict[str, Tuple[str, str]] = {
    "data4library": (
        "도서관 대출 여부가 안 나와요",
        "외부(정보나루) 점검일 수 있어 30분 지속 시 점검 필요",
    ),
    "supabase": (
        "책 데이터베이스 연결이 끊겼어요",
        "즉시 사이트 접속 및 Supabase 상태 확인 필요",
    ),
}


def reset_alert_state() -> None:
    """테스트용 상태 초기화"""
    _COOLDOWN_STATE.clear()
    _EXTERNAL_FAILURES.clear()


def is_alert_enabled() -> bool:
    """상용 알림 활성화 여부 (ALERT_ENABLED=true)"""
    return os.getenv("ALERT_ENABLED", "false").strip().lower() == "true"


def normalize_path(path: str) -> str:
    """경로 내 숫자/UUID 파라미터를 {id}로 정규화"""
    normalized = _UUID_RE.sub("/{id}", path)
    normalized = _INT_ID_RE.sub("/{id}", normalized)
    return normalized


def describe_api_path(path: str) -> Tuple[str, str, str]:
    """API 경로를 기획자용 (제목, 원인, 조치) 튜플로 변환"""
    norm = normalize_path(path)
    for prefix, desc in _PATH_DESCRIPTIONS:
        if norm == prefix or norm.startswith(f"{prefix}/"):
            return desc
    return (
        "서비스 API 오류가 발생했어요",
        "백엔드 서버 내부 오류",
        "5분 뒤에도 뜨면 점검 요청해 주세요",
    )


def format_alert_message(
    title: str,
    cause: str,
    action: str,
    tech_detail: str,
    suppressed_count: int = 0,
    now: Optional[datetime] = None,
) -> str:
    """모바일 텔레그램용 4줄 이내 요약 메시지 생성"""
    ts = (now or datetime.now(KST)).strftime("%H:%M")
    suffix = f" (+{suppressed_count}건 누적)" if suppressed_count > 0 else ""
    safe_tech = " ".join(str(tech_detail).split())[:140]
    return (
        f"🚨 [책자리 장애] {title} ({ts}){suffix}\n"
        f"• 원인: {cause}\n"
        f"• 조치: {action}\n"
        f"🛠 {safe_tech}"
    )


async def _post_telegram_text(text: str) -> bool:
    """텔레그램 sendMessage 호출 (비차단, 타임아웃 5초)"""
    bot_token = os.getenv("TELEGRAM_BOT_TOKEN")
    chat_id = os.getenv("TELEGRAM_CHAT_ID")
    if not bot_token or not chat_id:
        logger.warning("Telegram credentials missing; skipping service alert")
        return False

    url = f"https://api.telegram.org/bot{bot_token}/sendMessage"
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            resp = await client.post(
                url,
                json={
                    "chat_id": chat_id,
                    "text": text,
                    "disable_web_page_preview": True,
                },
            )
            if resp.status_code == 200 and resp.json().get("ok"):
                return True
            logger.warning(f"Telegram alert failed: HTTP {resp.status_code}")
            return False
    except Exception as e:
        logger.warning(f"Telegram alert network error: {type(e).__name__}: {e}")
        return False


async def send_service_alert(
    alert_key: str,
    title: str,
    cause: str,
    action: str,
    tech_detail: str,
    cooldown_sec: int = 600,
    now_monotonic: Optional[float] = None,
) -> bool:
    """
    쿨다운을 적용해 서비스 장애 알림을 텔레그램으로 발송.
    발송 성공 시 True, 비활성/쿨다운 억제/전송 실패 시 False 반환.
    """
    if not is_alert_enabled():
        return False

    now_ts = now_monotonic if now_monotonic is not None else time.monotonic()
    prev = _COOLDOWN_STATE.get(alert_key)
    suppressed = 0

    if prev is not None:
        last_sent_ts, prev_suppressed = prev
        if (now_ts - last_sent_ts) < cooldown_sec:
            _COOLDOWN_STATE[alert_key] = (last_sent_ts, prev_suppressed + 1)
            return False
        suppressed = prev_suppressed

    # 전송 시도 전 선점 기록 (동시 요청 시 중복 발송 방지)
    _COOLDOWN_STATE[alert_key] = (now_ts, 0)
    message = format_alert_message(
        title=title,
        cause=cause,
        action=action,
        tech_detail=tech_detail,
        suppressed_count=suppressed,
    )
    return await _post_telegram_text(message)


async def notify_backend_error(
    method: str,
    path: str,
    status_code: int,
    error_summary: str,
    cooldown_sec: int = 600,
) -> bool:
    """FastAPI 5xx 응답 또는 미처리 예외 알림 헬퍼"""
    if status_code < 500:
        return False

    norm_path = normalize_path(path)
    title, cause, action = describe_api_path(norm_path)
    alert_key = f"{status_code}:{method.upper()}:{norm_path}"
    tech_detail = f"{method.upper()} {norm_path} | {status_code} | {error_summary}"
    return await send_service_alert(
        alert_key=alert_key,
        title=title,
        cause=cause,
        action=action,
        tech_detail=tech_detail,
        cooldown_sec=cooldown_sec,
    )


def report_external_api_success(service_name: str) -> None:
    """외부 API 정상 응답 시 연속 실패 카운터 초기화"""
    _EXTERNAL_FAILURES.pop(service_name, None)


async def report_external_api_failure(
    service_name: str,
    reason: str,
    threshold: int = 3,
    window_sec: int = 300,
    cooldown_sec: int = 600,
    now_monotonic: Optional[float] = None,
) -> bool:
    """
    외부 API(예: 정보나루)가 최근 window_sec(5분) 내 threshold(3회) 이상
    연속 실패했을 때만 장애 알림을 발송.
    """
    now_ts = now_monotonic if now_monotonic is not None else time.monotonic()
    bucket = _EXTERNAL_FAILURES.setdefault(service_name, deque())
    bucket.append(now_ts)

    # 윈도우 만료 항목 제거
    cutoff = now_ts - window_sec
    while bucket and bucket[0] < cutoff:
        bucket.popleft()

    if len(bucket) < threshold:
        return False

    title, action = _EXTERNAL_SERVICE_DESCRIPTIONS.get(
        service_name,
        (f"외부 연동({service_name})에 문제가 생겼어요", "지속되면 점검 요청해 주세요"),
    )
    cause = f"외부 API({service_name}) {len(bucket)}회 연속 실패"
    tech_detail = f"{service_name} | {len(bucket)} fails/{window_sec // 60}m | {reason}"
    return await send_service_alert(
        alert_key=f"external:{service_name}",
        title=title,
        cause=cause,
        action=action,
        tech_detail=tech_detail,
        cooldown_sec=cooldown_sec,
        now_monotonic=now_ts,
    )

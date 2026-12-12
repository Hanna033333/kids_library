"""backend/services/alert_notifier.py 단위 테스트"""
import asyncio
import os
import sys
from unittest.mock import AsyncMock, patch
import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from services import alert_notifier


@pytest.fixture(autouse=True)
def _clean_state(monkeypatch):
    alert_notifier.reset_alert_state()
    monkeypatch.setenv("ALERT_ENABLED", "true")
    monkeypatch.setenv("TELEGRAM_BOT_TOKEN", "test-token")
    monkeypatch.setenv("TELEGRAM_CHAT_ID", "12345")
    yield
    alert_notifier.reset_alert_state()


def test_normalize_path_groups_ids():
    assert alert_notifier.normalize_path("/api/books/12345/loan") == "/api/books/{id}/loan"
    assert (
        alert_notifier.normalize_path("/api/books/550e8400-e29b-41d4-a716-446655440000")
        == "/api/books/{id}"
    )
    assert alert_notifier.normalize_path("/api/books/search") == "/api/books/search"


def test_format_alert_message_is_short_and_planner_friendly():
    msg = alert_notifier.format_alert_message(
        title="책 검색이 안 되고 있어요",
        cause="DB 응답 지연 또는 서버 내부 오류",
        action="5분 뒤에도 뜨면 점검 요청해 주세요",
        tech_detail="GET /api/books/search | 500 | ConnectTimeout",
        suppressed_count=4,
    )
    lines = msg.splitlines()
    assert len(lines) == 4
    assert "(+4건 누적)" in lines[0]
    assert "책 검색이 안 되고 있어요" in lines[0]
    assert lines[3].startswith("🛠 ")


def test_alert_disabled_skips_sending(monkeypatch):
    monkeypatch.setenv("ALERT_ENABLED", "false")
    with patch.object(alert_notifier, "_post_telegram_text", new=AsyncMock(return_value=True)) as mock_send:
        sent = asyncio.run(alert_notifier.notify_backend_error("GET", "/api/books/search", 500, "Timeout"))
        assert sent is False
        mock_send.assert_not_called()


def test_4xx_errors_are_ignored():
    with patch.object(alert_notifier, "_post_telegram_text", new=AsyncMock(return_value=True)) as mock_send:
        assert asyncio.run(alert_notifier.notify_backend_error("GET", "/api/books/999", 404, "NotFound")) is False
        assert asyncio.run(alert_notifier.notify_backend_error("POST", "/api/auth/me", 401, "Unauthorized")) is False
        mock_send.assert_not_called()


def test_cooldown_suppresses_duplicates_and_reports_count():
    with patch.object(alert_notifier, "_post_telegram_text", new=AsyncMock(return_value=True)) as mock_send:
        # 1차 발송 (t=100)
        assert asyncio.run(alert_notifier.send_service_alert(
            "500:GET:/api/books/search", "제목", "원인", "조치", "tech", cooldown_sec=600, now_monotonic=100.0
        )) is True
        # 쿨다운 내 2회 억제 (t=200, t=300)
        assert asyncio.run(alert_notifier.send_service_alert(
            "500:GET:/api/books/search", "제목", "원인", "조치", "tech", cooldown_sec=600, now_monotonic=200.0
        )) is False
        assert asyncio.run(alert_notifier.send_service_alert(
            "500:GET:/api/books/search", "제목", "원인", "조치", "tech", cooldown_sec=600, now_monotonic=300.0
        )) is False
        assert mock_send.call_count == 1

        # 쿨다운 종료 후 재발송 (t=701) -> (+2건 누적) 포함
        assert asyncio.run(alert_notifier.send_service_alert(
            "500:GET:/api/books/search", "제목", "원인", "조치", "tech", cooldown_sec=600, now_monotonic=701.0
        )) is True
        assert mock_send.call_count == 2
        sent_text = mock_send.call_args_list[1].args[0]
        assert "(+2건 누적)" in sent_text


def test_external_api_consecutive_failure_threshold_and_reset():
    with patch.object(alert_notifier, "_post_telegram_text", new=AsyncMock(return_value=True)) as mock_send:
        # 1~2회 실패: 미발송
        assert asyncio.run(alert_notifier.report_external_api_failure("data4library", "timeout", now_monotonic=10.0)) is False
        assert asyncio.run(alert_notifier.report_external_api_failure("data4library", "timeout", now_monotonic=20.0)) is False
        assert mock_send.call_count == 0

        # 성공 시 리셋
        alert_notifier.report_external_api_success("data4library")

        # 리셋 후 다시 2회 실패: 미발송
        assert asyncio.run(alert_notifier.report_external_api_failure("data4library", "HTTP 502", now_monotonic=30.0)) is False
        assert asyncio.run(alert_notifier.report_external_api_failure("data4library", "HTTP 502", now_monotonic=40.0)) is False
        assert mock_send.call_count == 0

        # 3회 연속 실패: 발송
        assert asyncio.run(alert_notifier.report_external_api_failure("data4library", "HTTP 502", now_monotonic=50.0)) is True
        assert mock_send.call_count == 1
        assert "도서관 대출 여부가 안 나와요" in mock_send.call_args.args[0]


def test_health_endpoint_ok_and_degraded():
    import main as backend_main
    from unittest.mock import MagicMock

    mock_table = MagicMock()
    mock_table.select.return_value.limit.return_value.execute.return_value = MagicMock(data=[{"id": 1}])

    mock_resp = MagicMock(status_code=200)
    mock_client = AsyncMock()
    mock_client.__aenter__.return_value = mock_client
    mock_client.get.return_value = mock_resp

    with patch.object(backend_main.supabase, "table", return_value=mock_table), \
         patch.object(backend_main, "SUPABASE_URL", "https://example.supabase.co"), \
         patch.object(backend_main, "SUPABASE_KEY", "anon-key"), \
         patch.object(backend_main.httpx, "AsyncClient", return_value=mock_client):
        res = asyncio.run(backend_main.health_check())
        assert res.status_code == 200

    # DB 장애 시 503 반환
    mock_table_fail = MagicMock()
    mock_table_fail.select.return_value.limit.return_value.execute.side_effect = RuntimeError("db down")
    with patch.object(backend_main.supabase, "table", return_value=mock_table_fail), \
         patch.object(backend_main, "SUPABASE_URL", "https://example.supabase.co"), \
         patch.object(backend_main, "SUPABASE_KEY", "anon-key"), \
         patch.object(backend_main.httpx, "AsyncClient", return_value=mock_client):
        res = asyncio.run(backend_main.health_check())
        assert res.status_code == 503


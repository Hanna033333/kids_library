"""
스레드 스케줄러 일시적 네트워크 오류(Errno 54/104 Connection reset by peer 등) 자동 재시도 단위 테스트
"""
import asyncio
import os
import sys
from unittest.mock import AsyncMock, patch

import httpx
import pytest

sys.path.append(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import api.threads as threads_module


def test_is_transient_network_error_detects_errno_54_and_httpx():
    assert threads_module._is_transient_network_error(
        ConnectionResetError(54, "Connection reset by peer")
    )
    assert threads_module._is_transient_network_error(
        httpx.ReadError("[Errno 54] Connection reset by peer")
    )
    assert threads_module._is_transient_network_error(
        RuntimeError("[Errno 104] Connection reset by peer")
    )
    assert not threads_module._is_transient_network_error(
        ValueError("큐레이션 도서가 부족합니다.")
    )


def test_retry_succeeds_after_transient_connection_reset():
    """1차 시도에서 Errno 54 발생 시 재시도하여 2차 시도에서 정상 복구되어야 함"""
    calls = {"count": 0}

    async def flaky_job():
        calls["count"] += 1
        if calls["count"] == 1:
            raise httpx.ReadError("[Errno 54] Connection reset by peer")
        return 999

    sleep_mock = AsyncMock()
    with patch.object(threads_module.asyncio, "sleep", sleep_mock):
        result = asyncio.run(
            threads_module._retry_on_transient_network_error(
                "오후 1시 1단계 시안 생성",
                flaky_job,
                max_attempts=3,
                base_delay=3.0,
            )
        )

    assert result == 999
    assert calls["count"] == 2
    sleep_mock.assert_awaited_once_with(3.0)


def test_retry_stops_immediately_on_non_transient_error():
    """도서 부족 등 비네트워크 오류는 재시도하지 않고 즉시 예외를 전파해야 함"""
    calls = {"count": 0}

    async def logic_error_job():
        calls["count"] += 1
        raise ValueError("7-Book Rule 미달")

    sleep_mock = AsyncMock()
    with patch.object(threads_module.asyncio, "sleep", sleep_mock):
        with pytest.raises(ValueError, match="7-Book Rule 미달"):
            asyncio.run(
                threads_module._retry_on_transient_network_error(
                    "오후 1시 1단계 시안 생성",
                    logic_error_job,
                    max_attempts=3,
                    base_delay=3.0,
                )
            )

    assert calls["count"] == 1
    sleep_mock.assert_not_called()


def test_retry_raises_after_exhausting_max_attempts():
    """최대 시도 횟수를 모두 소진하면 마지막 네트워크 예외를 전파해야 함"""
    calls = {"count": 0}

    async def always_reset_job():
        calls["count"] += 1
        raise ConnectionResetError(54, "Connection reset by peer")

    sleep_mock = AsyncMock()
    with patch.object(threads_module.asyncio, "sleep", sleep_mock):
        with pytest.raises(ConnectionResetError):
            asyncio.run(
                threads_module._retry_on_transient_network_error(
                    "오후 1시 1단계 시안 생성",
                    always_reset_job,
                    max_attempts=3,
                    base_delay=2.0,
                )
            )

    assert calls["count"] == 3
    assert sleep_mock.await_count == 2


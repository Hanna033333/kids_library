"""
스레드 스케줄러 및 Gemini 콘텐츠 생성의 이벤트 루프 비차단(Non-blocking) 및 타임아웃 검증 테스트
"""
import asyncio
import datetime
import os
import sys
import threading
import time
from unittest.mock import AsyncMock, MagicMock, patch

sys.path.append(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import api.threads as threads_module
import services.ai_content as ai_content_module


def _make_supabase_mock(query_results):
    results_iter = iter(query_results)

    def _make_chain():
        chain = MagicMock()
        for method in (
            "select", "eq", "is_", "gte", "order", "limit", "insert", "update",
            "or_", "not_", "neq", "ilike", "in_",
        ):
            getattr(chain, method).return_value = chain

        def _execute():
            res = MagicMock()
            res.data = next(results_iter)
            return res

        chain.execute.side_effect = _execute
        return chain

    sb = MagicMock()
    sb.table.side_effect = lambda _name: _make_chain()
    return sb


async def _measure_max_loop_lag(stop_event: asyncio.Event, interval: float = 0.02) -> float:
    max_lag = 0.0
    loop = asyncio.get_running_loop()
    while not stop_event.is_set():
        t0 = loop.time()
        await asyncio.sleep(interval)
        elapsed = loop.time() - t0
        max_lag = max(max_lag, elapsed - interval)
    return max_lag


def test_execute_maker_story_generation_runs_gemini_off_event_loop():
    """오후 1시 메이커 스토리 생성 중 동기 Gemini 호출이 메인 이벤트 루프를 블로킹하지 않아야 함"""
    main_thread_id = threading.get_ident()
    recorded_threads = []

    def slow_sync_maker_story(*args, **kwargs):
        recorded_threads.append(threading.get_ident())
        time.sleep(0.25)
        return {
            "title": "메이커 스토리 EP.1 - 테스트",
            "caption": "본문\n\n#그림책 #책육아 #사이드프로젝트",
            "episode_id": 1,
            "is_fallback": False,
        }

    sb_mock = _make_supabase_mock([
        [],              # existing_dup
        [],              # final_dup
        [{"id": 301}],   # insert
    ])

    async def runner():
        stop_event = asyncio.Event()
        lag_task = asyncio.create_task(_measure_max_loop_lag(stop_event))
        try:
            feed_id = await threads_module.execute_maker_story_generation(
                target_date=datetime.date(2026, 12, 23)
            )
        finally:
            stop_event.set()
        max_lag = await lag_task
        return feed_id, max_lag

    with patch.object(threads_module, "supabase", sb_mock), \
         patch.object(threads_module, "generate_ai_maker_story", side_effect=slow_sync_maker_story), \
         patch.object(threads_module, "send_maker_story_preview", AsyncMock(return_value=True)), \
         patch.object(threads_module, "THREADS_ADMIN_TOKEN", "test-secret-token"):
        feed_id, max_lag = asyncio.run(runner())

    assert feed_id == 301
    assert recorded_threads and recorded_threads[0] != main_thread_id
    assert max_lag < 0.12, f"Event loop was blocked for {max_lag:.3f}s"


def test_execute_weekly_threads_generation_runs_gemini_off_event_loop():
    """오후 1시 주간 큐레이션 시안 생성 중 동기 Gemini 호출이 메인 이벤트 루프를 블로킹하지 않아야 함"""
    main_thread_id = threading.get_ident()
    recorded_threads = []

    def slow_sync_threads_content(*args, **kwargs):
        recorded_threads.append(threading.get_ident())
        time.sleep(0.25)
        return {
            "caption": "캡션\n\n#그림책 #잠자리 #책육아",
            "card_descriptions": ["설명1", "설명2", "설명3", "설명4", "설명5"],
            "is_fallback": False,
        }

    fake_books = [
        {"id": i, "title": f"책{i}", "publisher": "출판사", "description": "설명"}
        for i in range(1, 6)
    ]
    sb_mock = _make_supabase_mock([
        [],              # existing_dup
        [],              # final_dup
        [{"id": 302}],   # insert
    ])

    async def runner():
        stop_event = asyncio.Event()
        lag_task = asyncio.create_task(_measure_max_loop_lag(stop_event))
        try:
            feed_id = await threads_module.execute_weekly_threads_generation(index=0)
        finally:
            stop_event.set()
        max_lag = await lag_task
        return feed_id, max_lag

    with patch.object(threads_module, "supabase", sb_mock), \
         patch.object(threads_module, "get_weekly_curations", return_value=[{"tag": "잠자리", "title": "꿀잠 그림책"}]), \
         patch("core.taxonomy.check_7_books_exist", return_value=True), \
         patch.object(threads_module, "select_five_books", return_value=fake_books), \
         patch.object(threads_module, "generate_ai_threads_content", side_effect=slow_sync_threads_content), \
         patch.object(threads_module, "send_threads_text_preview", AsyncMock(return_value=True)), \
         patch.object(threads_module, "THREADS_ADMIN_TOKEN", "test-secret-token"):
        feed_id, max_lag = asyncio.run(runner())

    assert feed_id == 302
    assert recorded_threads and recorded_threads[0] != main_thread_id
    assert max_lag < 0.12, f"Event loop was blocked for {max_lag:.3f}s"


def test_ai_content_uses_valid_models_timeout_and_nonblocking_feedback():
    """Gemini 후보 모델에서 미존재 모델(gemini-3.5-flash)을 제외하고 호출 타임아웃 및 비동기 피드백 스레드 분리를 적용해야 함"""
    assert "gemini-3.5-flash" not in ai_content_module.GEMINI_MODEL_CANDIDATES
    assert ai_content_module.GEMINI_MODEL_CANDIDATES[0] == "gemini-2.5-flash"

    main_thread_id = threading.get_ident()
    call_records = []

    class FakeModel:
        def __init__(self, model_name, **kwargs):
            self.model_name = model_name

        def generate_content(self, prompt, **kwargs):
            call_records.append({
                "thread_id": threading.get_ident(),
                "kwargs": kwargs,
            })
            resp = MagicMock()
            resp.text = '{"caption": "수정된 스토리\\n\\n#그림책 #책육아 #사이드프로젝트"}'
            return resp

    with patch.object(ai_content_module, "GEMINI_API_KEY", "fake-key"), \
         patch.object(ai_content_module.genai, "configure"), \
         patch.object(ai_content_module.genai, "GenerativeModel", FakeModel):
        # 1) 동기 생성 함수도 반드시 request_options timeout을 전달해야 함
        story = ai_content_module.generate_ai_maker_story(
            target_date=datetime.date(2026, 12, 23)
        )
        assert story["is_fallback"] is False
        assert "request_options" in call_records[-1]["kwargs"]
        req_opts = call_records[-1]["kwargs"]["request_options"]
        timeout_val = req_opts.get("timeout") if isinstance(req_opts, dict) else getattr(req_opts, "timeout", None)
        assert timeout_val is not None and timeout_val <= 30

        # 2) async 피드백 수정 함수는 이벤트 루프가 아닌 워커 스레드에서 generate_content를 호출해야 함
        updated, err = asyncio.run(
            ai_content_module.apply_maker_story_feedback_with_gemini("더 짧게", "기존 글")
        )
        assert err is None
        assert updated and "수정된 스토리" in updated["caption"]
        assert call_records[-1]["thread_id"] != main_thread_id
        req_opts_fb = call_records[-1]["kwargs"].get("request_options")
        fb_timeout = req_opts_fb.get("timeout") if isinstance(req_opts_fb, dict) else getattr(req_opts_fb, "timeout", None)
        assert fb_timeout is not None and fb_timeout <= 30

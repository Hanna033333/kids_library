"""
주 3회 스레드 발행(월/금 큐레이션 2회 + 수 내 얘기/메이커 스토리 1회) 단위 테스트
"""
import asyncio
import datetime
import os
import sys
from unittest.mock import AsyncMock, MagicMock, patch

sys.path.append(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import api.threads as threads_module
from services.ai_content import (
    MAKER_STORY_EPISODES,
    generate_maker_story_fallback,
    get_weekly_maker_story_episode,
)


def _make_supabase_mock(query_results):
    results_iter = iter(query_results)

    def _make_chain():
        chain = MagicMock()
        for method in ("select", "eq", "is_", "gte", "order", "limit", "insert", "update"):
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


def test_weekly_maker_story_episode_rotates_by_week():
    ep1 = get_weekly_maker_story_episode(target_date=datetime.date(2026, 12, 9))
    ep2 = get_weekly_maker_story_episode(target_date=datetime.date(2026, 12, 16))
    assert ep1["id"] != ep2["id"]
    assert len(MAKER_STORY_EPISODES) >= 10


def test_maker_story_fallback_has_human_story_and_hashtags():
    ep = MAKER_STORY_EPISODES[0]
    res = generate_maker_story_fallback(ep)
    assert res["is_fallback"] is True
    assert "메이커 스토리 EP.1" in res["title"]
    assert "6살" in res["caption"]
    assert "청구기호" in res["caption"]
    assert res["caption"].split("\n\n")[-1].startswith("#그림책")


def test_scheduled_stage1_routes_mon_wed_fri_correctly():
    """월(0)->큐레이션0, 수(2)->메이커 스토리, 금(4)->큐레이션1 로 라우팅되어야 함"""
    curations = [
        {"tag": "잠자리", "title": "꿀잠 그림책"},
        {"tag": "감정조절", "title": "감정 그림책"},
        {"tag": "사회성", "title": "친구 그림책"},
    ]

    # 월요일 (weekday=0) -> curation index=0
    sb_mon = _make_supabase_mock([[]])
    exec_curation = AsyncMock(return_value=101)
    exec_maker = AsyncMock(return_value=202)
    with patch.object(threads_module, "supabase", sb_mon), \
         patch.object(threads_module, "get_weekly_curations", return_value=curations), \
         patch.object(threads_module, "execute_weekly_threads_generation", exec_curation), \
         patch.object(threads_module, "execute_maker_story_generation", exec_maker):
        fid = asyncio.run(threads_module.run_scheduled_stage1_generation(datetime.date(2026, 12, 7), 0))
    assert fid == 101
    exec_curation.assert_awaited_once_with(index=0)
    exec_maker.assert_not_called()

    # 수요일 (weekday=2) -> maker_story
    sb_wed = _make_supabase_mock([[]])
    exec_curation.reset_mock()
    exec_maker.reset_mock()
    with patch.object(threads_module, "supabase", sb_wed), \
         patch.object(threads_module, "get_weekly_curations", return_value=curations), \
         patch.object(threads_module, "execute_weekly_threads_generation", exec_curation), \
         patch.object(threads_module, "execute_maker_story_generation", exec_maker):
        fid = asyncio.run(threads_module.run_scheduled_stage1_generation(datetime.date(2026, 12, 9), 2))
    assert fid == 202
    exec_maker.assert_awaited_once_with(target_date=datetime.date(2026, 12, 9))
    exec_curation.assert_not_called()

    # 금요일 (weekday=4) -> curation index=1
    sb_fri = _make_supabase_mock([[]])
    exec_curation.reset_mock()
    exec_maker.reset_mock()
    with patch.object(threads_module, "supabase", sb_fri), \
         patch.object(threads_module, "get_weekly_curations", return_value=curations), \
         patch.object(threads_module, "execute_weekly_threads_generation", exec_curation), \
         patch.object(threads_module, "execute_maker_story_generation", exec_maker):
        fid = asyncio.run(threads_module.run_scheduled_stage1_generation(datetime.date(2026, 12, 11), 4))
    assert fid == 101
    exec_curation.assert_awaited_once_with(index=1)
    exec_maker.assert_not_called()


def test_reminder_for_maker_story_sends_final_approve_button_without_images():
    """메이커 스토리는 image_urls가 비어 있어도 최종 발행 승인(/api/threads/approve) 버튼을 보내야 함"""
    sb_mock = _make_supabase_mock([
        [],  # approved_today
        [{"id": 505, "title": "메이커 스토리 EP.1 - 청구기호", "curation_tag": "maker_story", "image_urls": []}],
    ])
    send_mock = AsyncMock(return_value=True)

    with patch.object(threads_module, "supabase", sb_mock), \
         patch.object(threads_module, "send_telegram_message", send_mock), \
         patch.object(threads_module, "THREADS_ADMIN_TOKEN", "test-secret-token"):
        sent = asyncio.run(threads_module.send_unapproved_threads_reminder(datetime.date(2026, 12, 9)))

    assert sent is True
    send_mock.assert_awaited_once()
    args, kwargs = send_mock.call_args
    assert "최종 발행 승인" in args[0]
    assert kwargs["button_text"] == "✅ 발행 승인 완료하기"
    assert "/api/threads/approve?" in kwargs["button_url"]
    assert "feed_id=505" in kwargs["button_url"]


def test_publish_approved_feed_uses_text_only_for_maker_story():
    """메이커 스토리 즉시 발행 시 캐러셀이 아닌 텍스트 전용 publish_text_to_threads를 호출해야 함"""
    feed_row = {
        "id": 777,
        "title": "메이커 스토리 EP.1",
        "content": "기획자인데 6살 엄마가 청구기호 찾기 귀찮아서 만들었어.\n\n#그림책 #책육아 #사이드프로젝트",
        "curation_tag": "maker_story",
        "image_urls": [],
    }
    sb_mock = _make_supabase_mock([
        [feed_row],   # select feed
        [{"id": 777}],  # atomic claim
    ])
    pub_text = AsyncMock(return_value="post_text_777")
    pub_carousel = AsyncMock()
    pub_reply = AsyncMock(return_value="reply_777")
    smoke_mock = AsyncMock()
    tg_mock = AsyncMock(return_value=True)

    with patch.object(threads_module, "supabase", sb_mock), \
         patch.object(threads_module, "send_telegram_message", tg_mock), \
         patch("services.threads_publisher.publish_text_to_threads", pub_text), \
         patch("services.threads_publisher.publish_carousel_to_threads", pub_carousel), \
         patch("services.threads_publisher.publish_reply_to_threads", pub_reply), \
         patch("services.threads_publisher.smoke_test_short_url", smoke_mock):
        asyncio.run(threads_module.publish_approved_feed(777))

    pub_text.assert_awaited_once_with(text=feed_row["content"])
    pub_carousel.assert_not_called()
    pub_reply.assert_awaited_once()
    _, reply_kwargs = pub_reply.call_args
    assert "https://checkjari.com" in reply_kwargs["reply_text"]


def test_build_reply_text_for_authority_curation_with_count():
    """권위 리스트(칼데콧 등)는 전체 N권 목록 + 청구기호 문구를 생성해야 함"""
    feed = {
        "title": "칼데콧 수상작 그림책",
        "curation_tag": "caldecott",
        "card_descriptions": ["책 설명 1"],
    }
    with patch.object(threads_module, "_count_curation_books", return_value=42):
        reply_text, share_url = threads_module._build_reply_text_and_share_url(feed)

    assert "방금 본 5권 말고, 칼데콧 수상작 그림책 전체 42권 목록이랑 청구기호" in reply_text
    assert "🔗 https://checkjari.com/c/caldecott" in reply_text
    assert share_url == "https://checkjari.com/collections/curation/caldecott"


def test_build_reply_text_for_general_curation_and_fallback():
    """일반 큐레이션은 총 N권 문구를, 조회 실패(0권) 시 안전한 폴백 문구를 생성해야 함"""
    feed = {
        "title": "스르륵 꿀잠 그림책",
        "curation_tag": "잠자리",
        "card_descriptions": ["책 설명 1"],
    }
    with patch.object(threads_module, "_count_curation_books", return_value=28):
        reply_text, share_url = threads_module._build_reply_text_and_share_url(feed)

    assert "카드 5권 말고도 스르륵 꿀잠 그림책 총 28권 싹 묶어뒀어!" in reply_text
    assert "🔗 https://checkjari.com/c/sleep" in reply_text
    assert share_url == "https://checkjari.com/collections/curation/sleep"

    # DB 조회 실패(0 반환) 폴백 검증
    with patch.object(threads_module, "_count_curation_books", return_value=0):
        fallback_reply, _ = threads_module._build_reply_text_and_share_url(feed)

    assert "카드 5권 말고도 스르륵 꿀잠 그림책 추천 도서 더 묶어뒀어!" in fallback_reply
    assert "🔗 https://checkjari.com/c/sleep" in fallback_reply


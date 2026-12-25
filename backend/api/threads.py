import os
import re
import html
import json
import uuid
import time
import urllib.parse
import datetime
import asyncio
from typing import Optional, List
from fastapi import APIRouter, Query, HTTPException, Request, Header
from fastapi.responses import HTMLResponse
from pydantic import BaseModel
import httpx
from PIL import Image

from core.config import THREADS_ACCESS_TOKEN, THREADS_USER_ID
from core.taxonomy import get_weekly_curations, ALL_TAXONOMY
from core.database import supabase
from services.card_generator import generate_card_news
from services.threads_publisher import (
    upload_image_to_supabase,
    publish_carousel_to_threads,
    publish_text_to_threads,
    publish_reply_to_threads,
)
from services.telegram_notifier import (
    send_threads_preview,
    send_threads_text_preview,
    send_maker_story_preview,
    send_telegram_message,
)
from services.ai_content import (
    generate_ai_threads_content,
    apply_feedback_with_gemini,
    generate_ai_maker_story,
    apply_maker_story_feedback_with_gemini,
    get_weekly_maker_story_episode,
)

MAKER_STORY_TAG = "maker_story"
AUTHORITY_CURATION_TAGS = {
    "caldecott",
    "교과서수록",
    "textbook",
    "어린이도서연구회",
    "research-council",
}
SPECIAL_ILIKE_TAGS = {
    "winter-vacation",
    "summer-vacation",
    "research-council",
    "caldecott",
    "겨울방학2026",
    "여름방학2026",
    "어린이도서연구회",
    "교과서수록",
    "textbook",
}


def is_maker_story_feed(feed: dict) -> bool:
    """해당 피드가 텍스트 전용 메이커 스토리('내 얘기') 피드인지 여부를 반환합니다."""
    return (feed.get("curation_tag") or "").lstrip("#") == MAKER_STORY_TAG


def _count_curation_books(tag: str) -> int:
    """해당 큐레이션 태그의 실제 노출 가능한 도서 총 권수를 조회합니다. 실패 시 0을 반환합니다."""
    tag_clean = (tag or "").lstrip("#").strip()
    if not tag_clean:
        return 0
    try:
        query = supabase.table("childbook_items").select("id", count="exact")
        query = query.or_("is_hidden.is.null,is_hidden.eq.false")
        query = query.not_.is_("image_url", "null").neq("image_url", "")

        if tag_clean in SPECIAL_ILIKE_TAGS:
            query = query.ilike("curation_tag", f"%{tag_clean}%")
        else:
            or_filter = (
                f'curation_tag.eq."{tag_clean}",'
                f'curation_tag.like."{tag_clean},%",'
                f'curation_tag.eq."#{tag_clean}",'
                f'curation_tag.like."#{tag_clean},%"'
            )
            query = query.or_(or_filter)

        res = query.limit(1).execute()
        if isinstance(getattr(res, "count", None), int):
            return res.count
        return len(res.data) if isinstance(res.data, list) else 0
    except Exception as e:
        print(f"⚠️ [첫 댓글] '{tag_clean}' 도서 수 조회 실패 (폴백 문구 사용): {e}")
        return 0


def _resolve_curation_display_title(feed: dict, tag_clean: str) -> str:
    """첫 댓글에 노출할 깔끔한 큐레이션 테마명을 결정합니다."""
    raw_title = (feed.get("title") or "").strip()
    if raw_title:
        return raw_title
    for item in ALL_TAXONOMY:
        if item["tag"] == tag_clean or item["slug"] == tag_clean:
            return item["title"]
    return tag_clean


def _build_reply_text_and_share_url(feed: dict) -> tuple[str, str]:
    """피드 유형(커스텀 댓글 / 메이커 스토리 / 권위·일반 큐레이션)에 맞는 첫 댓글 문구와 공유 URL을 반환합니다."""
    card_descriptions = feed.get("card_descriptions")
    if isinstance(card_descriptions, list):
        for item in card_descriptions:
            parsed = item
            if isinstance(item, str) and item.strip().startswith("{"):
                try:
                    parsed = json.loads(item)
                except Exception:
                    parsed = None
            if isinstance(parsed, dict) and parsed.get("custom_reply_text"):
                custom_reply = str(parsed["custom_reply_text"])
                custom_share = str(parsed.get("custom_share_url") or "https://checkjari.com")
                return custom_reply, custom_share

    if is_maker_story_feed(feed):
        reply_text = (
            "6살 아이 데리고 도서관 갈 때 쓰려고 만든 '책자리'야! 우리 동네 도서관 실시간 대출 여부랑 청구기호 바로 볼 수 있어 👇\n\n"
            "🔗 https://checkjari.com"
        )
        return reply_text, "https://checkjari.com"

    curation_tag = feed.get("curation_tag") or "추천"
    tag_clean = curation_tag.lstrip("#")
    slug = get_slug_by_tag(tag_clean)
    display_title = _resolve_curation_display_title(feed, tag_clean)
    total_count = _count_curation_books(tag_clean)

    if tag_clean in AUTHORITY_CURATION_TAGS or slug in AUTHORITY_CURATION_TAGS:
        count_phrase = f"전체 {total_count}권 목록" if total_count > 5 else "전체 목록"
        reply_text = (
            f"방금 본 5권 말고, {display_title} {count_phrase}이랑 청구기호 싹 정리해 둔 링크야!\n"
            f"자주 가는 도서관 설정해 두면 지금 빌릴 수 있는지도 바로 떠 👇\n\n"
            f"🔗 https://checkjari.com/c/{slug}"
        )
    else:
        count_phrase = f"총 {total_count}권 싹 묶어뒀어!" if total_count > 5 else "추천 도서 더 묶어뒀어!"
        reply_text = (
            f"카드 5권 말고도 {display_title} {count_phrase}\n"
            f"우리 동네 도서관 선택하면 청구기호랑 실시간 대출 가능 여부까지 1초 만에 확인 가능 👇\n\n"
            f"🔗 https://checkjari.com/c/{slug}"
        )
    return reply_text, f"https://checkjari.com/collections/curation/{slug}"

router = APIRouter(prefix="/api/threads", tags=["threads"])

# 관리자 인증 토큰
THREADS_ADMIN_TOKEN = os.getenv("THREADS_ADMIN_TOKEN")

def ensure_threads_admin_token() -> str:
    """운영용 관리자 토큰이 반드시 설정되어 있어야 합니다."""
    if not THREADS_ADMIN_TOKEN:
        raise RuntimeError("THREADS_ADMIN_TOKEN is required for Threads admin routes")
    return THREADS_ADMIN_TOKEN

def sign_action(action: str, feed_id: int) -> str:
    """액션과 feed_id를 결합하여 보안 승인에 사용할 HMAC 서명을 생성합니다."""
    key = ensure_threads_admin_token().encode("utf-8")
    message = f"{action}:{feed_id}".encode("utf-8")
    import hmac
    import hashlib
    return hmac.new(key, message, hashlib.sha256).hexdigest()

def verify_action_signature(action: str, feed_id: int, signature: str) -> bool:
    """전달된 HMAC 서명을 검증합니다. (비교 시 타이밍 공격 방지를 위해 compare_digest 사용)"""
    import hmac
    expected = sign_action(action, feed_id)
    return hmac.compare_digest(expected, signature)

_SIGNATURE_FORMAT_RE = re.compile(r"^[0-9a-f]{64}$")

def _validate_signature_format(signature: str) -> None:
    """signature 쿼리 파라미터가 HMAC-SHA256 hexdigest 형식(64자리 hex)인지 검증합니다.
    이 값은 승인 화면 HTML(<script> 내부)에 그대로 삽입되므로, 실제 서명 검증(compare_digest) 전에
    형식부터 걸러내지 않으면 임의 문자열이 스크립트 컨텍스트에 반사되어 XSS로 이어질 수 있습니다."""
    if not signature or not _SIGNATURE_FORMAT_RE.match(signature):
        raise HTTPException(status_code=400, detail="유효하지 않은 서명 형식입니다.")

def get_backend_url() -> str:
    """안전한 백엔드 URL을 반환합니다. 임시 터널 주소(loca.lt, loca.it 등)는 상용 주소로 자동 교체합니다."""
    url = os.getenv("BACKEND_URL", "https://api.checkjari.com").strip().rstrip("/")
    if not url or "loca.lt" in url or "loca.it" in url or "localtunnel" in url:
        return "https://api.checkjari.com"
    if "localhost" in url or "127.0.0.1" in url:
        return url.replace("localhost", "lvh.me").replace("127.0.0.1", "lvh.me")
    return url

def _build_admin_url(base_url: str, path: str, feed_id: int, signature: str) -> str:
    """텔레그램 버튼에 사용할 관리자 승인 URL을 생성합니다."""
    parsed = urllib.parse.urlsplit(f"{base_url}{path}")
    query = dict(urllib.parse.parse_qsl(parsed.query, keep_blank_values=True))
    query["feed_id"] = str(feed_id)
    query["signature"] = signature
    return urllib.parse.urlunsplit((
        parsed.scheme,
        parsed.netloc,
        parsed.path,
        urllib.parse.urlencode(query),
        parsed.fragment,
    ))

def _require_admin_token(
    header_token: Optional[str] = None,
) -> str:
    """X-Admin-Token 헤더에서 관리자 토큰을 검증합니다."""
    expected = ensure_threads_admin_token()
    if header_token != expected:
        raise HTTPException(status_code=401, detail="Unauthorized: Invalid admin token")
    return expected

def is_scrap_bot(request: Request) -> bool:
    """요청 헤더의 User-Agent를 파악하여 메신저 스크랩/크롤링 봇인지 여부를 반환합니다."""
    ua = request.headers.get("user-agent", "").lower()
    bot_keywords = [
        "facebookexternalhit",  # 메타(스레드/페이스북/인스타)
        "kakaotalk-scrap",      # 카카오톡
        "twitterbot",           # 트위터
        "slackbot",             # 슬랙
        "telegrambot",          # 텔레그램
        "whatsapp",             # 왓츠앱
        "go-http-client"        # 기타 고랭 크롤러 등
    ]
    return any(k in ua for k in bot_keywords)

def get_bot_bypass_html(title: str, status: str) -> str:
    """스크랩 봇에 반환할 무해한 HTML 템플릿입니다. 비즈니스 로직(Side Effect) 없이 화면만 정상 렌더링합니다."""
    return f"""
    <!DOCTYPE html>
    <html>
    <head>
        <meta charset="utf-8">
        <title>책자리 관리자 - {title}</title>
        <style>
            body {{
                font-family: 'SUIT', sans-serif;
                background-color: #F5F5F8;
                display: flex;
                align-items: center;
                justify-content: center;
                height: 100vh;
                margin: 0;
            }}
            .card {{
                background-color: #FFFFFF;
                padding: 40px;
                border-radius: 20px;
                box-shadow: 0 1px 4px rgba(0,0,0,0.06);
                text-align: center;
                max-width: 480px;
                width: 100%;
            }}
            .icon {{
                font-size: 48px;
                margin-bottom: 20px;
            }}
            h1 {{
                color: #111827;
                font-size: 24px;
                margin-bottom: 12px;
                font-weight: 700;
            }}
            p {{
                color: #6B7280;
                font-size: 15px;
                line-height: 1.6;
                margin-bottom: 30px;
            }}
            .status-btn {{
                background-color: #FDE68A;
                color: #F59E0B;
                padding: 14px 24px;
                border-radius: 12px;
                font-weight: 700;
                display: inline-block;
                border: none;
            }}
        </style>
    </head>
    <body>
        <div class="card">
            <div class="icon">🤖</div>
            <h1>{title}</h1>
            <p>봇 요청이 감지되어 화면만 미리 렌더링되었습니다.<br>실제 관리자 화면에서 버튼을 직접 클릭해야 최종 처리가 완료됩니다.</p>
            <div class="status-btn">{status}</div>
        </div>
    </body>
    </html>
    """

def get_slug_by_tag(tag: str) -> str:
    """한글 태그명에 매핑되는 영어 슬러그를 반환합니다. 매핑이 없으면 그대로 반환합니다."""
    for item in ALL_TAXONOMY:
        if item.get("tag") == tag:
            return item.get("slug", tag)
    return tag

class ThreadsTriggerRequest(BaseModel):
    curation_tag: Optional[str] = None
    curation_title: Optional[str] = None
    age_group: Optional[str] = None

class WeeklyTriggerRequest(BaseModel):
    index: Optional[int] = None
    post_type: Optional[str] = None  # "curation" | "maker_story"
    episode_index: Optional[int] = None

def select_five_books(curation_tag: str) -> List[dict]:
    """도서 데이터베이스에서 조건에 맞는 책 5권을 엄선합니다. (confidence_score 내림차순)"""
    query = supabase.table("childbook_items").select("*")
    query = query.or_("is_hidden.is.null,is_hidden.eq.false")
    query = query.not_.is_("image_url", "null")
    query = query.neq("image_url", "")

    SPECIAL_TAGS = ['winter-vacation', 'summer-vacation', 'research-council', 'caldecott', '겨울방학2026', '여름방학2026', '어린이도서연구회']
    if curation_tag in SPECIAL_TAGS:
        query = query.ilike("curation_tag", f"%{curation_tag}%")
    else:
        or_filter = f'curation_tag.eq."{curation_tag}",curation_tag.like."{curation_tag},%",curation_tag.eq."#{curation_tag}",curation_tag.like."#{curation_tag},%"'
        query = query.or_(or_filter)

    # AI 태깅 신뢰도 높은 순으로 정렬 (NULL 후순위)
    query = query.order("confidence_score", desc=True, nullsfirst=False)
    
    result = query.execute()
    books = result.data if result.data else []
    
    # 만약 해당 태그를 가진 도서가 5권보다 부족한 경우, 전체 도서 중에서 보충
    if len(books) < 5:
        needed = 5 - len(books)
        fallback_query = supabase.table("childbook_items").select("*")
        fallback_query = fallback_query.or_("is_hidden.is.null,is_hidden.eq.false")
        fallback_query = fallback_query.not_.is_("image_url", "null")
        fallback_query = fallback_query.neq("image_url", "")
        if books:
            book_ids = [b["id"] for b in books]
            fallback_query = fallback_query.not_.in_("id", book_ids)
        # 전국 대출수(national_loan_count desc) 기준 우수 도서를 엄선하여 폴백 보충
        fallback_query = fallback_query.order("national_loan_count", desc=True, nullsfirst=False).limit(needed)
        fallback_result = fallback_query.execute()
        if fallback_result.data:
            books.extend(fallback_result.data)
            
    return books[:5]

_TRIM_FILLER = " 아이의 호기심과 상상력을 풍부하게 키워주고 부모와 함께 읽으며 따뜻한 감동과 소중한 교훈을 배울 수 있는 그림책입니다."

def trim_text_fallback(text: str) -> str:
    """텍스트를 3줄을 꽉 채우는 60자 ~ 70자 범위의 자연스러운 문장으로 다듬습니다. (문장 완성형 종결 보장)"""
    sentences = text.replace("\r", "").split(".")
    sentences = [s.strip() for s in sentences if s.strip()]

    combined = []
    current_len = 0
    for s in sentences:
        if current_len + len(s) + 1 <= 68:
            combined.append(s + ".")
            current_len += len(s) + 1
        else:
            if not combined:
                combined.append(s[:64] + ".")
            break

    result = " ".join(combined)

    # 분량이 짧을 경우 뒤를 메워 3줄을 꽉 채움 (filler는 어떤 짧은 입력도 75자 이상 보장)
    if len(result) < 75:
        result = result + _TRIM_FILLER
        if len(result) > 85:
            cut = result[:86].rfind(" ")
            result = result[:cut] if cut >= 60 else result[:85]
        if not result.endswith("."):
            result = result.rstrip() + "."

    # 존댓말 종결 보정 — 어절 경계에서 잘라 "이야기입니다." 추가
    if not result.endswith("다."):
        trim_at = min(len(result), 78)
        last_space = result[:trim_at].rfind(" ")
        cut = last_space if last_space >= 40 else trim_at
        result = result[:cut].rstrip() + " 이야기입니다."
    return result

async def process_telegram_feedback(feedback_text: str):
    """사용자가 텔레그램 방에 보낸 피드백 텍스트를 기반으로 오늘자 미승인 피드를 수정하여 재생성합니다."""
    tz_kst = datetime.timezone(datetime.timedelta(hours=9))
    today_str = datetime.datetime.now(tz_kst).strftime("%Y-%m-%d")
    
    db_result = await asyncio.to_thread(
        lambda: supabase.table("threads_feeds")
        .select("*")
        .eq("is_approved", False)
        .gte("created_at", f"{today_str}T00:00:00+09:00")
        .order("id", desc=True)
        .limit(1)
        .execute()
    )
        
    if not db_result.data:
        print("⚠️ 피드백을 반영할 오늘자 미승인 피드 레코드가 존재하지 않습니다.")
        return
        
    feed = db_result.data[0]
    feed_id = feed["id"]
    book_ids = feed.get("book_ids") or []
    old_caption = feed["content"]
    old_descriptions = feed.get("card_descriptions", []) or []

    # 메이커 스토리('내 얘기') 피드 피드백 처리 분기
    if is_maker_story_feed(feed):
        await send_telegram_message("⏳ <b>피드백을 반영하여 내 얘기(메이커 스토리) 시안을 수정하고 있습니다. 잠시만 기다려 주세요...</b>")
        new_story, error_msg = await apply_maker_story_feedback_with_gemini(
            feedback_text=feedback_text,
            old_caption=old_caption,
        )
        if not new_story:
            if error_msg and ("depleted" in error_msg or "429" in error_msg):
                alert_msg = (
                    "❌ <b>[AI 피드백 수정 실패: 크레딧 소진]</b>\n\n"
                    "Google Gemini API의 사전 충전 크레딧(Prepayment credits)이 소진되었습니다 (429 Resource Exhausted).\n"
                    "Google AI Studio(<a href='https://aistudio.google.com/'>aistudio.google.com</a>)에서 크레딧을 충전하시거나, 새 API 키를 발급해 설정해 주세요."
                )
            else:
                err_detail = html.escape(error_msg) if error_msg else "알 수 없는 오류"
                alert_msg = f"❌ AI 수정 중 오류가 발생했습니다: <code>{err_detail}</code>\n다시 시도해 주세요."
            await send_telegram_message(alert_msg)
            return

        await asyncio.to_thread(
            lambda: supabase.table("threads_feeds").update({
                "content": new_story["caption"],
            }).eq("id", feed_id).execute()
        )

        backend_url = get_backend_url()
        confirm_url = _build_admin_url(backend_url, "/api/threads/approve", feed_id, sign_action("approve", feed_id))

        await send_telegram_message("✨ <b>수정이 완료되었습니다. 아래 새로운 시안을 확인해 주세요.</b>")
        await send_maker_story_preview(
            caption=new_story["caption"],
            episode_title=feed.get("title") or "메이커 스토리",
            confirm_url=confirm_url,
        )
        return

    await send_telegram_message("⏳ <b>피드백을 반영하여 카드뉴스 텍스트를 수정하고 있습니다. 잠시만 기다려 주세요...</b>")
    
    books_result = await asyncio.to_thread(
        lambda: supabase.table("childbook_items").select("*").in_("id", book_ids).execute()
    )
    books_data = books_result.data if books_result.data else []
    
    id_map = {b["id"]: b for b in books_data}
    books = [id_map[bid] for bid in book_ids if bid in id_map]
    
    new_content, error_msg = await apply_feedback_with_gemini(
        feedback_text=feedback_text,
        old_caption=old_caption,
        old_descriptions=old_descriptions,
        books=books
    )
    
    if not new_content:
        if error_msg and ("depleted" in error_msg or "429" in error_msg):
            alert_msg = (
                "❌ <b>[AI 피드백 수정 실패: 크레딧 소진]</b>\n\n"
                "Google Gemini API의 사전 충전 크레딧(Prepayment credits)이 소진되었습니다 (429 Resource Exhausted).\n"
                "Google AI Studio(<a href='https://aistudio.google.com/'>aistudio.google.com</a>)에서 크레딧을 충전하시거나, 새 API 키를 발급해 설정해 주세요."
            )
        else:
            err_detail = html.escape(error_msg) if error_msg else "알 수 없는 오류"
            alert_msg = f"❌ AI 수정 중 오류가 발생했습니다: <code>{err_detail}</code>\n다시 시도해 주세요."
        await send_telegram_message(alert_msg)
        return
        
    await asyncio.to_thread(
        lambda: supabase.table("threads_feeds").update({
            "content": new_content["caption"],
            "card_descriptions": new_content["card_descriptions"]
        }).eq("id", feed_id).execute()
    )
    
    backend_url = get_backend_url()
    confirm_url = _build_admin_url(backend_url, "/api/threads/approve-text", feed_id, sign_action("approve-text", feed_id))
    
    books_list = []
    for idx, b in enumerate(books):
        desc = new_content["card_descriptions"][idx] if idx < len(new_content["card_descriptions"]) else ""
        books_list.append({
            "title": b.get("title", "제목"),
            "publisher": b.get("publisher", "출판사"),
            "description": desc
        })
        
    await send_telegram_message("✨ <b>수정이 완료되었습니다. 아래 새로운 시안을 확인해 주세요.</b>")
    await send_threads_text_preview(
        caption=new_content["caption"],
        books=books_list,
        confirm_url=confirm_url
    )

async def check_if_listener_should_run() -> bool:
    """오늘 날짜에 생성된 미승인 피드가 Supabase DB에 존재하는지 확인합니다."""
    try:
        tz_kst = datetime.timezone(datetime.timedelta(hours=9))
        today_str = datetime.datetime.now(tz_kst).strftime("%Y-%m-%d")
        
        db_result = await asyncio.to_thread(
            lambda: supabase.table("threads_feeds")
            .select("id")
            .eq("is_approved", False)
            .gte("created_at", f"{today_str}T00:00:00+09:00")
            .limit(1)
            .execute()
        )
        return bool(db_result.data)
    except Exception as e:
        print(f"❌ 리스너 상태 확인 실패: {e}")
        return False

async def telegram_feedback_listener():
    """텔레그램 getUpdates API를 조건부로 풀링하여 사용자가 보낸 피드백 텍스트를 감지하고 반영합니다.
    월/수/금 시안 전송 직후(오늘의 미승인 피드가 DB에 존재할 때)부터 최종 승인 완료 시까지만 활성화됩니다.
    """
    bot_token = os.getenv("TELEGRAM_BOT_TOKEN")
    chat_id = os.getenv("TELEGRAM_CHAT_ID")
    if not bot_token or not chat_id:
        print("⚠️ TELEGRAM_BOT_TOKEN 또는 TELEGRAM_CHAT_ID가 없어 텔레그램 피드백 리스너를 시작하지 않습니다.")
        return
        
    print("🤖 [Telegram Feedback Listener] 백그라운드 태스크 가동 시작...")
    offset = None
    api_base = f"https://api.telegram.org/bot{bot_token}"
    
    async with httpx.AsyncClient() as client:
        while True:
            # 1. 텔레그램 폴링을 활성화할 타이밍인지 DB 상태 확인
            should_run = await check_if_listener_should_run()
            if not should_run:
                # 비활성 상태일 때는 API 호출을 차단하고 10초 대기
                await asyncio.sleep(10)
                continue
                
            # 2. 활성 상태인 경우 3초 주기로 폴링 수행
            try:
                params = {"timeout": 10}
                if offset is not None:
                    params["offset"] = offset
                    
                response = await client.get(f"{api_base}/getUpdates", params=params, timeout=15.0)
                if response.status_code == 200:
                    res_json = response.json()
                    if res_json.get("ok"):
                        updates = res_json.get("result", [])
                        for update in updates:
                            update_id = update["update_id"]
                            offset = update_id + 1
                            
                            message = update.get("message")
                            if not message:
                                continue
                                
                            text = message.get("text")
                            from_chat_id = str(message.get("chat", {}).get("id"))
                            msg_date = message.get("date") # Unix timestamp
                            
                            # 최근 30분 이내의 메시지만 처리하도록 안전장치 확보
                            current_time = time.time()
                            is_recent = (current_time - msg_date) < 1800 if msg_date else False
                            
                            if text and from_chat_id == chat_id and not text.startswith("/") and is_recent:
                                print(f"💬 [Telegram Feedback] 사용자 피드백 감지: '{text}'")
                                await process_telegram_feedback(text)
            except Exception as e:
                print(f"❌ [Telegram Feedback Listener] 에러 발생: {e}")
                
            await asyncio.sleep(3)

async def execute_weekly_threads_generation(index: int, curation_tag: Optional[str] = None, curation_title: Optional[str] = None):
    """지정된 주간 큐레이션 인덱스를 사용해 도서 선정 ➔ 텍스트 시안 생성 ➔ 텔레그램 전송을 수행합니다."""
    tz_kst = datetime.timezone(datetime.timedelta(hours=9))
    now_date = datetime.datetime.now(tz_kst).date()
    
    curations = get_weekly_curations(now_date)
    if not curations or index >= len(curations):
        raise ValueError(f"해당 인덱스({index})의 주간 큐레이션이 존재하지 않습니다.")
        
    curation = curations[index]
    c_tag = (curation_tag or curation["tag"]).lstrip("#")
    c_title = curation_title or curation["title"]
    
    print(f"📚 [스레드 발행 파이프라인] 테마: '{c_title}' (태그: '{c_tag}') 작업 시작")
    
    # 7-Book Rule 가드레일: 첫 번째 태그 정밀 매칭 기준 7권 이상 확보되지 않은 큐레이션은 스레드 콘텐츠 발행 불가
    from core.taxonomy import check_7_books_exist
    has_seven_books = await asyncio.to_thread(check_7_books_exist, c_tag)
    if not has_seven_books:
        raise ValueError(f"큐레이션 태그 '{c_tag}'는 첫 번째 태그 정밀 매칭 기준 7권 이상 확보되지 않아 스레드 콘텐츠로 발행할 수 없습니다.")
        
    books = await asyncio.to_thread(select_five_books, c_tag)
    if len(books) < 5:
        raise ValueError(f"큐레이션 도서가 부족합니다. 최소 5권의 도서가 필요합니다.")
        
    # 다중 워커 레이스 컨디션 방지: AI 호출 직전 및 직후 중복 생성 재검증
    today_str = now_date.strftime("%Y-%m-%d")
    existing_dup = await asyncio.to_thread(
        lambda: supabase.table("threads_feeds").select("id")
        .eq("curation_tag", c_tag)
        .gte("created_at", f"{today_str}T00:00:00+09:00")
        .limit(1).execute()
    )
    if existing_dup.data:
        print(f"⚠️ [스레드 발행] 이미 오늘 생성된 피드(ID: {existing_dup.data[0]['id']})가 존재하여 중복 생성을 건너뜁니다.")
        return existing_dup.data[0]["id"]

    ai_content = await asyncio.to_thread(generate_ai_threads_content, c_title, c_tag, books)
    if ai_content.get("is_fallback"):
        await send_telegram_message(
            "⚠️ <b>[알림]</b> Gemini API 크레딧 소진 또는 연결 오류로 인해 AI 대신 기본 템플릿 텍스트로 시안이 생성되었습니다.\n"
            "Google AI Studio 크레딧 충전 또는 API 키 갱신이 필요합니다."
        )

    # INSERT 직전 2차 중복 검증
    final_dup = await asyncio.to_thread(
        lambda: supabase.table("threads_feeds").select("id")
        .eq("curation_tag", c_tag)
        .gte("created_at", f"{today_str}T00:00:00+09:00")
        .limit(1).execute()
    )
    if final_dup.data:
        print(f"⚠️ [스레드 발행] 병렬 생성 감지: 이미 생성된 피드(ID: {final_dup.data[0]['id']})를 재사용합니다.")
        return final_dup.data[0]["id"]

    db_result = await asyncio.to_thread(
        lambda: supabase.table("threads_feeds").insert({
            "title": c_title,
            "content": ai_content["caption"],
            "curation_tag": c_tag,
            "book_ids": [b["id"] for b in books],
            "card_descriptions": ai_content["card_descriptions"],
            "is_approved": False
        }).execute()
    )
    
    if not db_result.data:
        raise RuntimeError("Supabase에 피드 데이터를 삽입하는 데 실패했습니다.")
        
    feed_id = db_result.data[0]["id"]
    
    backend_url = get_backend_url()
    confirm_url = _build_admin_url(backend_url, "/api/threads/approve-text", feed_id, sign_action("approve-text", feed_id))
    
    books_list = []
    for idx, b in enumerate(books):
        desc = ai_content["card_descriptions"][idx] if idx < len(ai_content["card_descriptions"]) else ""
        books_list.append({
            "title": b.get("title", "제목"),
            "publisher": b.get("publisher", "출판사"),
            "description": desc
        })
        
    await send_threads_text_preview(
        caption=ai_content["caption"],
        books=books_list,
        confirm_url=confirm_url
    )
    print(f"✅ [스레드 발행 파이프라인] 1단계 텍스트 시안 텔레그램 전송 완료. Feed ID: {feed_id}")
    return feed_id


async def execute_maker_story_generation(
    episode_index: Optional[int] = None,
    target_date: Optional[datetime.date] = None,
) -> int:
    """주 1회(수요일) 내 얘기(메이커 스토리) 텍스트 시안을 생성하고 텔레그램으로 최종 승인 미리보기를 전송합니다."""
    tz_kst = datetime.timezone(datetime.timedelta(hours=9))
    now_date = target_date or datetime.datetime.now(tz_kst).date()
    today_str = now_date.strftime("%Y-%m-%d")

    existing_dup = await asyncio.to_thread(
        lambda: supabase.table("threads_feeds").select("id")
        .eq("curation_tag", MAKER_STORY_TAG)
        .gte("created_at", f"{today_str}T00:00:00+09:00")
        .limit(1).execute()
    )
    if existing_dup.data:
        print(f"⚠️ [메이커 스토리] 이미 오늘 생성된 피드(ID: {existing_dup.data[0]['id']})가 존재하여 중복 생성을 건너뜁니다.")
        return existing_dup.data[0]["id"]

    episode = get_weekly_maker_story_episode(target_date=now_date, episode_index=episode_index)
    print(f"✍️ [스레드 발행 파이프라인] 메이커 스토리 생성 시작: EP.{episode['id']} - {episode['title']}")

    story_content = await asyncio.to_thread(
        generate_ai_maker_story,
        episode=episode,
        target_date=now_date,
    )
    if story_content.get("is_fallback"):
        await send_telegram_message(
            "⚠️ <b>[알림]</b> Gemini API 크레딧 소진 또는 연결 오류로 인해 AI 대신 기본 템플릿으로 메이커 스토리 시안이 생성되었습니다.\n"
            "Google AI Studio 크레딧 충전 또는 API 키 갱신이 필요합니다."
        )

    final_dup = await asyncio.to_thread(
        lambda: supabase.table("threads_feeds").select("id")
        .eq("curation_tag", MAKER_STORY_TAG)
        .gte("created_at", f"{today_str}T00:00:00+09:00")
        .limit(1).execute()
    )
    if final_dup.data:
        print(f"⚠️ [메이커 스토리] 병렬 생성 감지: 이미 생성된 피드(ID: {final_dup.data[0]['id']})를 재사용합니다.")
        return final_dup.data[0]["id"]

    db_result = await asyncio.to_thread(
        lambda: supabase.table("threads_feeds").insert({
            "title": story_content["title"],
            "content": story_content["caption"],
            "curation_tag": MAKER_STORY_TAG,
            "book_ids": [],
            "card_descriptions": [],
            "image_urls": [],
            "is_approved": False,
        }).execute()
    )

    if not db_result.data:
        raise RuntimeError("Supabase에 메이커 스토리 피드 데이터를 삽입하는 데 실패했습니다.")

    feed_id = db_result.data[0]["id"]

    backend_url = get_backend_url()
    confirm_url = _build_admin_url(backend_url, "/api/threads/approve", feed_id, sign_action("approve", feed_id))

    await send_maker_story_preview(
        caption=story_content["caption"],
        episode_title=story_content["title"],
        confirm_url=confirm_url,
    )
    print(f"✅ [스레드 발행 파이프라인] 메이커 스토리 시안 텔레그램 전송 완료. Feed ID: {feed_id}")
    return feed_id


def validate_curation_tag(tag: Optional[str]):
    if not tag:
        return
    SPECIAL_TAGS = ['winter-vacation', 'summer-vacation', 'research-council', 'caldecott', '겨울방학2026', '여름방학2026', '어린이도서연구회', MAKER_STORY_TAG]
    valid_tags = {item["tag"] for item in ALL_TAXONOMY}
    valid_tags.update(SPECIAL_TAGS)
    clean_tag = tag.lstrip("#")
    if clean_tag not in valid_tags and tag not in valid_tags:
        raise HTTPException(status_code=400, detail="유효하지 않은 큐레이션 태그입니다.")

@router.get("/trigger-weekly")
async def trigger_weekly_get(
    request: Request,
    x_admin_token: Optional[str] = Header(None, alias="X-Admin-Token"),
    index: Optional[int] = Query(None, description="주간 큐레이션 인덱스 (0: 월 큐레이션1, 1: 금 큐레이션2)"),
    curation_tag: Optional[str] = Query(None, description="커스텀 큐레이션 태그 (또는 maker_story)"),
    curation_title: Optional[str] = Query(None, description="커스텀 큐레이션 타이틀"),
    post_type: Optional[str] = Query(None, description="포스트 유형 ('curation' | 'maker_story')"),
    episode_index: Optional[int] = Query(None, description="메이커 스토리 에피소드 인덱스 (0부터 시작)"),
):
    """수동으로 1단계 텍스트 시안(큐레이션) 또는 메이커 스토리('내 얘기') 시안을 텔레그램으로 보냅니다."""
    # 1. 외부 스크랩 봇 감지 시 실행 우회 (Side Effect 방지)
    if is_scrap_bot(request):
        print("🤖 [Bot Filter] 스크랩 봇 요청 감지 (/api/threads/trigger-weekly) -> 실행 우회")
        return {"status": "success", "message": "Bot request bypassed", "feed_id": None}

    # 2. 관리자 인증 토큰 검증
    _require_admin_token(x_admin_token)
    validate_curation_tag(curation_tag)
    
    tz_kst = datetime.timezone(datetime.timedelta(hours=9))
    now_kst = datetime.datetime.now(tz_kst)
    weekday = now_kst.weekday()

    is_maker_requested = (
        post_type == MAKER_STORY_TAG
        or (curation_tag and curation_tag.lstrip("#") == MAKER_STORY_TAG)
        or (post_type is None and index is None and curation_tag is None and weekday == 2)
    )

    try:
        if is_maker_requested:
            feed_id = await execute_maker_story_generation(episode_index=episode_index)
            return {"status": "success", "message": "메이커 스토리('내 얘기') 시안 발송 완료", "feed_id": feed_id}

        target_idx = index
        if target_idx is None:
            if weekday == 0:
                target_idx = 0
            elif weekday == 4:
                target_idx = 1
            else:
                target_idx = 0

        feed_id = await execute_weekly_threads_generation(
            index=target_idx,
            curation_tag=curation_tag,
            curation_title=curation_title
        )
        return {"status": "success", "message": "1단계 텍스트 시안 발송 완료", "feed_id": feed_id}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@router.post("/trigger-weekly")
async def trigger_weekly_post(
    req: WeeklyTriggerRequest,
    x_admin_token: Optional[str] = Header(None, alias="X-Admin-Token"),
):
    """수동으로 1단계 텍스트 시안(큐레이션) 또는 메이커 스토리('내 얘기') 시안을 텔레그램으로 보냅니다. (POST 호출 대응)"""
    _require_admin_token(x_admin_token)
    tz_kst = datetime.timezone(datetime.timedelta(hours=9))
    now_kst = datetime.datetime.now(tz_kst)
    weekday = now_kst.weekday()

    is_maker_requested = (
        req.post_type == MAKER_STORY_TAG
        or (req.post_type is None and req.index is None and weekday == 2)
    )

    try:
        if is_maker_requested:
            feed_id = await execute_maker_story_generation(episode_index=req.episode_index)
            return {"status": "success", "message": "메이커 스토리('내 얘기') 시안 발송 완료", "feed_id": feed_id}

        target_idx = req.index
        if target_idx is None:
            if weekday == 0:
                target_idx = 0
            elif weekday == 4:
                target_idx = 1
            else:
                target_idx = 0

        feed_id = await execute_weekly_threads_generation(index=target_idx)
        return {"status": "success", "message": "1단계 텍스트 시안 발송 완료", "feed_id": feed_id}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

class ApproveSubmitRequest(BaseModel):
    feed_id: int
    signature: str

async def publish_approved_feed(feed_id: int):
    """최종 승인된 피드를 즉시 Threads 채널에 발행합니다. (늦은 승인 대응)"""
    tz_kst = datetime.timezone(datetime.timedelta(hours=9))
    from services.threads_publisher import publish_carousel_to_threads, publish_text_to_threads, publish_reply_to_threads
    
    feed_result = await asyncio.to_thread(
        lambda: supabase.table("threads_feeds").select("*").eq("id", feed_id).execute()
    )
    if not feed_result.data:
        print(f"❌ [즉시 배포] 피드 {feed_id}가 존재하지 않습니다.")
        return

    feed = feed_result.data[0]
    caption = feed["content"]
    image_urls = feed.get("image_urls") or []
    is_maker_story = is_maker_story_feed(feed)
    
    if not is_maker_story and not image_urls:
        print(f"❌ [즉시 배포] 피드 {feed_id}에 이미지 URL이 없습니다.")
        return
        
    # 원자적 선점(Atomic Claim)
    now_str = datetime.datetime.now(tz_kst).isoformat()
    claim_result = await asyncio.to_thread(
        lambda: supabase.table("threads_feeds").update({
            "published_at": now_str
        }).eq("id", feed_id).is_("published_at", "null").execute()
    )
    
    if not claim_result.data:
        print(f"⚠️ [즉시 배포] 피드 {feed_id}가 이미 발행 중이거나 선점됨")
        return
        
    # 첫 댓글 책자리 전환 링크 구성 및 스모크 테스트
    reply_text, share_url = await asyncio.to_thread(_build_reply_text_and_share_url, feed)

    print(f"📣 [즉시 배포] 피드 {feed_id} 즉시 발행 개시 (유형: {'메이커 스토리' if is_maker_story else '큐레이션'})")
    await send_telegram_message(f"📢 <b>[즉시 배포]</b> 늦은 승인이 감지되었습니다. 피드 ID: {feed_id}의 Threads 최종 배포를 즉시 시작합니다...")
    
    try:
        from services.threads_publisher import smoke_test_short_url
        await smoke_test_short_url(reply_text)
    except Exception as smoke_err:
        print(f"❌ [즉시 배포] 스모크 테스트 실패: {smoke_err}")
        await send_telegram_message(f"🚨 <b>[발행 차단]</b> 리다이렉트 링크가 404 상태입니다. 배포를 중단했습니다.\n원인: {smoke_err}")
        try:
            supabase.table("threads_feeds").update({
                "published_at": None
            }).eq("id", feed_id).execute()
        except Exception as rollback_err:
            print(f"❌ [즉시 배포] 피드({feed_id}) 선점 롤백 실패: {rollback_err}")
        return

    try:
        if is_maker_story:
            post_id = await publish_text_to_threads(text=caption)
        else:
            post_id = await publish_carousel_to_threads(text=caption, image_urls=image_urls)
    except Exception as publish_err:
        try:
            supabase.table("threads_feeds").update({
                "published_at": None
            }).eq("id", feed_id).execute()
        except Exception as rollback_err:
            print(f"❌ [즉시 배포] 피드({feed_id}) 선점 롤백 실패: {rollback_err}")
        print(f"❌ [즉시 배포] 피드({feed_id}) Threads 발행 실패: {publish_err}")
        await send_telegram_message(f"❌ <b>[즉시 배포 오류]</b> 피드({feed_id}) 발행 실패: {publish_err}")
        return
        
    # 첫 댓글 자동 게시 (책자리 실시간 대출 & 더보기 전환)
    try:
        await publish_reply_to_threads(parent_post_id=post_id, reply_text=reply_text)
    except Exception as reply_err:
        print(f"⚠️ [즉시 배포] 첫 댓글 등록 실패: {reply_err}")
        await send_telegram_message(f"⚠️ [즉시 배포 경고] 피드 발행 성공, 첫 댓글 실패: {reply_err}")
        
    await send_telegram_message(f"🎉 <b>[즉시 배포 완료]</b> Threads에 최종 배포 성공. 포스트 ID: <code>{post_id}</code>")
    await send_telegram_message(
        f"📌 <b>스레드 공유 링크</b>\n\n"
        f"{share_url}"
    )

async def process_card_generation_and_preview(feed_id: int):
    """백그라운드에서 카드뉴스 이미지를 렌더링하고 업로드한 뒤 텔레그램으로 2차 검수 알림을 발송합니다."""
    try:
        feed_result = await asyncio.to_thread(
        lambda: supabase.table("threads_feeds").select("*").eq("id", feed_id).execute()
    )
        if not feed_result.data:
            print(f"❌ [process_card_generation] 피드 ID {feed_id}를 찾을 수 없습니다.")
            await send_telegram_message(f"❌ <b>카드뉴스 생성 실패:</b> 피드 ID {feed_id}를 찾을 수 없습니다.")
            return

        feed = feed_result.data[0]
        book_ids = feed.get("book_ids", []) or []
        curation_title = feed.get("title", "")
        caption = feed.get("content", "")
        card_descriptions = feed.get("card_descriptions", []) or []

        books_result = await asyncio.to_thread(
            lambda: supabase.table("childbook_items").select("*").in_("id", book_ids).execute()
        )
        books_data = books_result.data if books_result.data else []
        id_map = {b["id"]: b for b in books_data}
        books = [id_map[bid] for bid in book_ids if bid in id_map]

        image_urls = []
        await send_telegram_message("🎨 <b>카드뉴스 이미지 생성 및 Supabase Storage 업로드를 시작합니다. (약 10~20초 소요)</b>")

        for idx, b in enumerate(books):
            desc = card_descriptions[idx] if idx < len(card_descriptions) else ""
            card_img = await asyncio.to_thread(
                generate_card_news,
                title=b.get("title", "제목"),
                author="",
                publisher=b.get("publisher", "출판사"),
                cover_url=b.get("image_url", ""),
                description=desc,
                curation_title=curation_title,
                age=b.get("age") or "",
            )

            file_name = f"threads_feeds/{feed_id}/{uuid.uuid4()}.png"
            public_url = await upload_image_to_supabase(card_img, file_name)
            image_urls.append(public_url)

        await asyncio.to_thread(
            lambda: supabase.table("threads_feeds").update({
                "image_urls": image_urls
            }).eq("id", feed_id).execute()
        )

        backend_url = get_backend_url()
        confirm_url = _build_admin_url(backend_url, "/api/threads/approve", feed_id, sign_action("approve", feed_id))

        await send_threads_preview(
            caption=caption,
            image_urls=image_urls,
            confirm_url=confirm_url
        )
        print(f"✅ [process_card_generation] 피드 ID {feed_id} 카드뉴스 생성 및 2차 미리보기 전송 완료")
    except Exception as e:
        print(f"❌ [process_card_generation] 피드 ID {feed_id} 카드뉴스 생성 중 에러 발생: {e}")
        await send_telegram_message(f"❌ <b>카드뉴스 이미지 생성 중 오류가 발생했습니다:</b>\n<code>{html.escape(str(e))}</code>")

@router.get("/approve-text", response_class=HTMLResponse)
async def approve_text_view(request: Request, feed_id: int, signature: str):
    """1단계 승인 확인 화면을 렌더링합니다. (봇 링크 크롤링에 무해함)"""
    _validate_signature_format(signature)
    html_content = f"""
    <!DOCTYPE html>
    <html>
    <head>
        <meta charset="utf-8">
        <title>책자리 관리자 - 1단계 텍스트 승인</title>
        <style>
            body {{
                font-family: 'SUIT', sans-serif;
                background-color: #F5F5F8;
                display: flex;
                align-items: center;
                justify-content: center;
                height: 100vh;
                margin: 0;
            }}
            .card {{
                background-color: #FFFFFF;
                padding: 40px;
                border-radius: 20px;
                box-shadow: 0 1px 4px rgba(0,0,0,0.06);
                text-align: center;
                max-width: 480px;
                width: 100%;
            }}
            .icon {{ font-size: 48px; margin-bottom: 20px; }}
            h1 {{ color: #111827; font-size: 24px; margin-bottom: 12px; font-weight: 700; }}
            p {{ color: #6B7280; font-size: 15px; line-height: 1.6; margin-bottom: 30px; }}
            .btn {{
                background-color: #F59E0B;
                color: #FFFFFF;
                padding: 14px 24px;
                border-radius: 12px;
                font-weight: 700;
                display: inline-block;
                border: none;
                cursor: pointer;
                font-size: 16px;
                width: 100%;
            }}
            .btn:disabled {{ background-color: #E5E7EB; color: #9CA3AF; cursor: not-allowed; }}
        </style>
    </head>
    <body>
        <div class="card">
            <div class="icon">📝</div>
            <h1>1단계 텍스트 승인</h1>
            <p>작성된 큐레이션 카드뉴스 텍스트 시안을 승인하시겠습니까?<br>승인 시 최종 카드뉴스 이미지 5장이 생성되어 2차 검수 알림이 발송됩니다.</p>
            <button id="submit-btn" class="btn" onclick="submitApprove()">승인하고 이미지 생성하기</button>
        </div>
        <script>
            async function submitApprove() {{
                const btn = document.getElementById("submit-btn");
                btn.disabled = true;
                btn.innerText = "요청 처리 중...";
                try {{
                    const res = await fetch("/api/threads/approve-text/submit", {{
                        method: "POST",
                        headers: {{ "Content-Type": "application/json" }},
                        body: JSON.stringify({{ feed_id: {feed_id}, signature: "{signature}" }})
                    }});
                    const data = await res.json();
                    if (res.ok) {{
                        btn.innerText = "생성 진행 중 🎨";
                        alert("1단계 텍스트 승인이 접수되었습니다!\\n\\n카드뉴스 이미지 5장이 생성되는 중이며, 약 10~20초 후 텔레그램으로 2차 시안(이미지 앨범)이 전송됩니다.\\n\\n⚠️ 중요: 텔레그램으로 도착한 2차 시안 아래의 [발행 승인 완료하기] 버튼을 꼭 눌러주셔야 오늘 밤 9시 30분 자동 발행 예약이 최종 확정됩니다!");
                        window.close();
                    }} else {{
                        alert("오류 발생: " + (data.detail || "인증 실패"));
                        btn.disabled = false;
                        btn.innerText = "승인하고 이미지 생성하기";
                    }}
                }} catch (e) {{
                    alert("네트워크 오류 발생: " + (e.message || e));
                    btn.disabled = false;
                    btn.innerText = "승인하고 이미지 생성하기";
                }}
            }}
        </script>
    </body>
    </html>
    """
    return HTMLResponse(content=html_content, status_code=200)

@router.post("/approve-text/submit")
async def approve_text_submit(req: ApproveSubmitRequest):
    """1단계 승인 처리: 실제 카드뉴스 이미지를 백그라운드에서 렌더링/업로드하여 2단계 검수 요청을 텔레그램으로 발송합니다."""
    if not verify_action_signature("approve-text", req.feed_id, req.signature):
        raise HTTPException(status_code=401, detail="유효하지 않은 관리자 서명입니다.")
        
    feed_id = req.feed_id
    feed_result = supabase.table("threads_feeds").select("id").eq("id", feed_id).execute()
    if not feed_result.data:
        raise HTTPException(status_code=404, detail="해당 피드 레코드를 찾을 수 없습니다.")
        
    # 타임아웃 방지를 위해 비동기 백그라운드 작업으로 이미지 렌더링 및 2차 텔레그램 발송 실행
    asyncio.create_task(process_card_generation_and_preview(feed_id))
    return {"status": "success", "message": "카드뉴스 이미지 생성 작업을 시작했습니다. 잠시 후 텔레그램으로 2차 시안이 발송됩니다."}

@router.get("/approve", response_class=HTMLResponse)
async def approve_feed_view(request: Request, feed_id: int, signature: str):
    """2단계 최종 승인 확인 화면을 렌더링합니다."""
    _validate_signature_format(signature)
    html_content = f"""
    <!DOCTYPE html>
    <html>
    <head>
        <meta charset="utf-8">
        <title>책자리 관리자 - 최종 발행 승인</title>
        <style>
            body {{
                font-family: 'SUIT', sans-serif;
                background-color: #F5F5F8;
                display: flex;
                align-items: center;
                justify-content: center;
                height: 100vh;
                margin: 0;
            }}
            .card {{
                background-color: #FFFFFF;
                padding: 40px;
                border-radius: 20px;
                box-shadow: 0 1px 4px rgba(0,0,0,0.06);
                text-align: center;
                max-width: 480px;
                width: 100%;
            }}
            .icon {{ font-size: 48px; margin-bottom: 20px; }}
            h1 {{ color: #111827; font-size: 24px; margin-bottom: 12px; font-weight: 700; }}
            p {{ color: #6B7280; font-size: 15px; line-height: 1.6; margin-bottom: 30px; }}
            .btn {{
                background-color: #F59E0B;
                color: #FFFFFF;
                padding: 14px 24px;
                border-radius: 12px;
                font-weight: 700;
                display: inline-block;
                border: none;
                cursor: pointer;
                font-size: 16px;
                width: 100%;
            }}
            .btn:disabled {{ background-color: #E5E7EB; color: #9CA3AF; cursor: not-allowed; }}
        </style>
    </head>
    <body>
        <div class="card">
            <div class="icon">🚀</div>
            <h1>최종 발행 승인</h1>
            <p>2차 이미지 검수 완료 후 최종 발행 예약을 확정하시겠습니까?<br>승인 시 정규 시각(밤 9시 30분)에 자동 발행되며, 21시 30분을 경과했다면 즉시 발행됩니다.</p>
            <button id="submit-btn" class="btn" onclick="submitApprove()">최종 승인 및 발행 예약</button>
        </div>
        <script>
            async function submitApprove() {{
                const btn = document.getElementById("submit-btn");
                btn.disabled = true;
                btn.innerText = "처리 중...";
                try {{
                    const res = await fetch("/api/threads/approve/submit", {{
                        method: "POST",
                        headers: {{ "Content-Type": "application/json" }},
                        body: JSON.stringify({{ feed_id: {feed_id}, signature: "{signature}" }})
                    }});
                    const data = await res.json();
                    if (res.ok) {{
                        alert("최종 발행 승인이 확정되었습니다.");
                        window.close();
                    }} else {{
                        alert("오류 발생: " + (data.detail || "인증 실패"));
                        btn.disabled = false;
                        btn.innerText = "최종 승인 및 발행 예약";
                    }}
                }} catch (e) {{
                    alert("네트워크 오류 발생: " + (e.message || e));
                    btn.disabled = false;
                    btn.innerText = "최종 승인 및 발행 예약";
                }}
            }}
        </script>
    </body>
    </html>
    """
    return HTMLResponse(content=html_content, status_code=200)

@router.post("/approve/submit")
async def approve_feed_submit(req: ApproveSubmitRequest):
    """2단계 최종 승인 처리: 발행 예약 처리 또는 늦은 승인 시 즉시 발행 트리거"""
    if not verify_action_signature("approve", req.feed_id, req.signature):
        raise HTTPException(status_code=401, detail="유효하지 않은 관리자 서명입니다.")
        
    feed_id = req.feed_id
    db_result = supabase.table("threads_feeds").update({
        "is_approved": True
    }).eq("id", feed_id).execute()
    
    if not db_result.data:
        raise HTTPException(status_code=404, detail="해당 피드 레코드를 찾을 수 없습니다.")
        
    # KST 시간 확인 및 즉시 발행 분기 적용 (밤 9시 30분 기준)
    tz_kst = datetime.timezone(datetime.timedelta(hours=9))
    now_kst = datetime.datetime.now(tz_kst)
    
    if (now_kst.hour > 21) or (now_kst.hour == 21 and now_kst.minute >= 30):
        # 밤 9시 30분 이후 늦은 승인이므로 즉시 발행을 수행 (백그라운드 차단 방지 위해 비동기로 실행 호출)
        asyncio.create_task(publish_approved_feed(feed_id))
        return {"status": "success", "message": "늦은 승인이 감지되어 Threads 채널로 즉시 배포를 시작합니다."}
        
    await send_telegram_message("🚀 <b>주간 큐레이션 발행 승인이 최종 완료되었습니다!</b> 오늘 밤 9시 30분 정규 스케줄(육퇴 골든타임)에 자동으로 Threads로 최종 발행됩니다.")
    return {"status": "success", "message": "발행 예약 확정 완료"}

async def send_unapproved_threads_reminder(today_date: datetime.date) -> bool:
    """오후 6시 기준 오늘자 스레드 승인 내역이 없으면 텔레그램 리마인더를 1회 발송합니다.
    실제로 리마인더를 발송한 경우 True, 이미 승인되어 생략한 경우 False를 반환합니다.
    """
    today_str = today_date.strftime("%Y-%m-%d")
    today_start_iso = f"{today_str}T00:00:00+09:00"

    # 1. 오늘 생성된 피드 중 이미 최종 승인 완료된 건이 있으면 리마인더 불필요
    approved_today = await asyncio.to_thread(
        lambda: supabase.table("threads_feeds").select("id")
        .eq("is_approved", True)
        .gte("created_at", today_start_iso)
        .limit(1).execute()
    )
    if approved_today.data:
        print(f"ℹ️ [스케줄러 18시 리마인더] 오늘자 피드(ID: {approved_today.data[0]['id']})가 이미 승인 완료되어 알림을 생략합니다.")
        return False

    # 2. 오늘 생성된 미승인 피드 확인
    pending_today = await asyncio.to_thread(
        lambda: supabase.table("threads_feeds").select("id, title, curation_tag, image_urls")
        .eq("is_approved", False)
        .is_("published_at", "null")
        .gte("created_at", today_start_iso)
        .order("id", desc=True)
        .limit(1).execute()
    )

    backend_url = get_backend_url()

    if pending_today.data:
        p_feed = pending_today.data[0]
        p_id = p_feed["id"]
        p_title = html.escape(p_feed.get("title") or p_feed.get("curation_tag") or "주간 큐레이션")
        p_imgs = p_feed.get("image_urls") or []

        if is_maker_story_feed(p_feed):
            confirm_url = _build_admin_url(backend_url, "/api/threads/approve", p_id, sign_action("approve", p_id))
            reminder_msg = (
                f"⏰ <b>[스레드 승인 리마인더]</b>\n\n"
                f"오후 6시 기준 오늘 내 얘기(<b>{p_title}</b>, #{p_id})의 <b>최종 발행 승인</b>이 아직 완료되지 않았습니다.\n"
                f"텍스트 전용 스레드이므로 밤 9시 30분 자동 발행을 원하시면 아래 버튼을 눌러 바로 승인해 주세요!"
            )
            await send_telegram_message(
                reminder_msg,
                button_text="✅ 발행 승인 완료하기",
                button_url=confirm_url,
            )
        elif p_imgs:
            confirm_url = _build_admin_url(backend_url, "/api/threads/approve", p_id, sign_action("approve", p_id))
            reminder_msg = (
                f"⏰ <b>[스레드 승인 리마인더]</b>\n\n"
                f"오후 6시 기준 오늘 스레드(<b>{p_title}</b>, #{p_id})의 <b>최종 발행 승인</b>이 아직 완료되지 않았습니다.\n"
                f"카드뉴스 이미지({len(p_imgs)}장)는 준비되어 있으니, 밤 9시 30분 자동 발행을 원하시면 아래 버튼을 눌러 승인해 주세요!"
            )
            await send_telegram_message(
                reminder_msg,
                button_text="✅ 발행 승인 완료하기",
                button_url=confirm_url,
            )
        else:
            confirm_url = _build_admin_url(backend_url, "/api/threads/approve-text", p_id, sign_action("approve-text", p_id))
            reminder_msg = (
                f"⏰ <b>[스레드 승인 리마인더]</b>\n\n"
                f"오후 6시 기준 오늘 스레드(<b>{p_title}</b>, #{p_id})의 <b>1단계 텍스트 승인</b>이 아직 완료되지 않았습니다.\n"
                f"밤 9시 30분 자동 발행을 위해 아래 버튼을 눌러 카드뉴스 이미지를 생성하고 최종 승인까지 진행해 주세요!"
            )
            await send_telegram_message(
                reminder_msg,
                button_text="🎨 카드뉴스 이미지 생성 및 2차 검증하기",
                button_url=confirm_url,
            )
        print(f"📣 [스케줄러 18시 리마인더] 미승인 피드(#{p_id}) 텔레그램 리마인더 발송 완료")
        return True

    # 3. 오늘자 피드 자체가 없는 경우: 최근 7일 내 미발행 승인 예약 건이 있는지 확인 후 없으면 안내 발송
    seven_days_ago = (today_date - datetime.timedelta(days=7)).strftime("%Y-%m-%d")
    approved_recent = await asyncio.to_thread(
        lambda: supabase.table("threads_feeds").select("id")
        .eq("is_approved", True)
        .is_("published_at", "null")
        .gte("created_at", f"{seven_days_ago}T00:00:00+09:00")
        .limit(1).execute()
    )
    if approved_recent.data:
        print(f"ℹ️ [스케줄러 18시 리마인더] 최근 승인된 미발행 피드(ID: {approved_recent.data[0]['id']})가 있어 알림을 생략합니다.")
        return False

    await send_telegram_message(
        "⏰ <b>[스레드 승인 리마인더]</b>\n\n"
        "오후 6시 기준 오늘 생성되거나 승인된 스레드 시안이 없습니다.\n"
        "오늘 밤 9시 30분 발행을 진행하려면 시안 생성 상태를 확인해 주세요."
    )
    print("📣 [스케줄러 18시 리마인더] 오늘자 시안/승인 내역 없음 안내 발송 완료")
    return True


_TRANSIENT_NETWORK_KEYWORDS = (
    "connection reset by peer",
    "errno 54",
    "errno 104",
    "server disconnected",
    "remoteprotocolerror",
    "broken pipe",
    "connection aborted",
)


def _is_transient_network_error(exc: BaseException) -> bool:
    """장시간 유휴 Keep-Alive 소켓 리셋(Errno 54/104) 등 일시적 네트워크 오류 여부를 판별합니다."""
    current: Optional[BaseException] = exc
    visited = set()
    while current is not None and id(current) not in visited:
        visited.add(id(current))
        if isinstance(current, (ConnectionError, TimeoutError, httpx.TransportError)):
            return True
        msg = str(current).lower()
        if any(kw in msg for kw in _TRANSIENT_NETWORK_KEYWORDS):
            return True
        current = current.__cause__ or current.__context__
    return False


async def _retry_on_transient_network_error(
    action_name: str,
    coro_factory,
    max_attempts: int = 3,
    base_delay: float = 3.0,
):
    """일시적 네트워크 끊김 발생 시 지수 백오프로 재시도합니다. 로직/데이터 오류는 즉시 전파합니다."""
    for attempt in range(1, max_attempts + 1):
        try:
            return await coro_factory()
        except Exception as e:
            if not _is_transient_network_error(e) or attempt >= max_attempts:
                raise
            delay = base_delay * attempt
            print(
                f"⚠️ [스케줄러 재시도] {action_name} 일시적 네트워크 오류 "
                f"({attempt}/{max_attempts}): {e} -> {delay:.0f}초 후 재시도"
            )
            await asyncio.sleep(delay)


async def run_scheduled_stage1_generation(today_date: datetime.date, weekday: int):
    """오후 1시 스케줄러의 1단계 시안 생성 로직 (중복 체크 포함).
    주 3회 발행 구성:
      - 월요일(0): 주간 큐레이션 1 (index=0)
      - 수요일(2): 내 얘기 / 메이커 스토리 (텍스트 전용)
      - 금요일(4): 주간 큐레이션 2 (index=1)
    """
    today_str = today_date.strftime("%Y-%m-%d")

    if weekday == 2:
        dup = await asyncio.to_thread(
            lambda: supabase.table("threads_feeds").select("id")
            .eq("curation_tag", MAKER_STORY_TAG)
            .gte("created_at", f"{today_str}T00:00:00+09:00")
            .limit(1).execute()
        )
        if not dup.data:
            return await execute_maker_story_generation(target_date=today_date)
        return dup.data[0]["id"]

    target_idx = 0 if weekday == 0 else 1
    curations = get_weekly_curations(today_date)
    c_tag = curations[target_idx]["tag"].lstrip("#") if target_idx < len(curations) else ""

    dup = await asyncio.to_thread(
        lambda: supabase.table("threads_feeds").select("id")
        .eq("curation_tag", c_tag)
        .gte("created_at", f"{today_str}T00:00:00+09:00")
        .limit(1).execute()
    )
    if not dup.data:
        return await execute_weekly_threads_generation(index=target_idx)
    return dup.data[0]["id"]


async def weekly_threads_scheduler():
    """매분마다 시간을 감지하여 월/수/금 오후 1시(13:00)에는 텍스트 시안을 자동 빌드하고, 오후 6시(18:00)에는 미승인 리마인더를 발송하며, 밤 9시 30분(육퇴 골든타임)에는 최종 승인된 피드를 발행합니다."""
    print("⏰ [Weekly Threads Scheduler] 스케줄러 태스크 가동 시작...")
    
    tz_kst = datetime.timezone(datetime.timedelta(hours=9))
    
    # 중복 실행 방지용 메모리 락 (당일 한 번만 실행)
    last_trigger_date_1pm = None
    last_trigger_date_6pm = None
    last_trigger_date_930pm = None
    
    while True:
        try:
            now_kst = datetime.datetime.now(tz_kst)
            today_date = now_kst.date()
            weekday = now_kst.weekday()  # 0: 월, 2: 수, 4: 금
            
            # 1. 월/수/금요일 오후 1시 (13:00) -> 1단계 텍스트 시안 생성 및 텔레그램 발송
            # minute==0 정확 일치는 루프 드리프트(sleep 60초 + 처리 시간)로 트리거를 통째로 놓칠 수 있어 hour 단위로 판정
            if weekday in (0, 2, 4) and now_kst.hour == 13:
                if last_trigger_date_1pm != today_date:
                    last_trigger_date_1pm = today_date  # 실패 여부와 무관하게 1일 1회만 시도 (매분 재시도 스팸 방지)
                    print(f"📡 [스케줄러] 오후 1시 감지. 요일: {weekday}, 날짜: {today_date} -> 1단계 텍스트 시안 생성 시작")
                    try:
                        await _retry_on_transient_network_error(
                            "오후 1시 1단계 시안 생성",
                            lambda: run_scheduled_stage1_generation(today_date, weekday),
                        )
                    except Exception as e:
                        print(f"❌ [스케줄러] 1시 1단계 생성 중 에러: {e}")
                        await send_telegram_message(f"❌ [스케줄러 경고] 오후 1시 1단계 시안 생성 실패: {e}")

            # 1.5. 월/수/금요일 오후 6시 (18:00) -> 승인 내역 없을 시 텔레그램 리마인더 1회 재발송
            if weekday in (0, 2, 4) and now_kst.hour == 18:
                if last_trigger_date_6pm != today_date:
                    last_trigger_date_6pm = today_date  # 실패 여부와 무관하게 1일 1회만 시도 (매분 재시도 스팸 방지)
                    print(f"📡 [스케줄러] 오후 6시 감지. 요일: {weekday}, 날짜: {today_date} -> 미승인 리마인더 체크")
                    try:
                        await _retry_on_transient_network_error(
                            "오후 6시 승인 리마인더 확인",
                            lambda: send_unapproved_threads_reminder(today_date),
                        )
                    except Exception as e:
                        print(f"❌ [스케줄러] 오후 6시 리마인더 체크 중 에러: {e}")
                        await send_telegram_message(f"❌ [스케줄러 경고] 오후 6시 승인 리마인더 확인 실패: {e}")
                        
            # 2. 월/수/금요일 밤 9시 30분 (21:30~21:59) -> 승인된 카드뉴스 최종 배포 (육퇴 골든타임)
            if weekday in (0, 2, 4) and now_kst.hour == 21 and now_kst.minute >= 30:
                if last_trigger_date_930pm != today_date:
                    last_trigger_date_930pm = today_date  # 실패 여부와 무관하게 1일 1회만 시도 (매분 재시도 스팸 방지)
                    print(f"📡 [스케줄러] 밤 9시 30분 감지. 요일: {weekday}, 날짜: {today_date} -> 최종 배포 스캔")
                    try:
                        # 오늘뿐만 아니라 최근 7일 이내에 최종 승인 완료되었으나 아직 발행되지 않은 최신 피드를 스캔
                        seven_days_ago = (now_kst - datetime.timedelta(days=7)).strftime("%Y-%m-%d")
                        approved_result = await asyncio.to_thread(
                            lambda: supabase.table("threads_feeds").select("*")
                            .eq("is_approved", True)
                            .is_("published_at", "null")
                            .gte("created_at", f"{seven_days_ago}T00:00:00+09:00")
                            .order("id", desc=True)
                            .limit(1).execute()
                        )
                            
                        if approved_result.data:
                            feed = approved_result.data[0]
                            feed_id = feed["id"]
                            caption = feed["content"]
                            image_urls = feed.get("image_urls") or []
                            is_maker_story = is_maker_story_feed(feed)

                            if is_maker_story or image_urls:
                                # 원자적 선점(Atomic Claim): published_at을 먼저 설정하여 다른 프로세스의 중복 발행을 차단
                                # published_at IS NULL인 경우에만 업데이트가 성공하므로, 이미 선점된 경우 data가 비어 반환됨
                                now_str = datetime.datetime.now(tz_kst).isoformat()
                                claim_result = await asyncio.to_thread(
                                    lambda: supabase.table("threads_feeds").update({
                                        "published_at": now_str
                                    }).eq("id", feed_id).is_("published_at", "null").execute()
                                )

                                if not claim_result.data:
                                    print(f"⚠️ [스케줄러] 피드({feed_id})가 이미 다른 프로세스에 의해 선점됨 → 중복 발행 차단")
                                    continue

                                reply_text, share_url = await asyncio.to_thread(_build_reply_text_and_share_url, feed)
                                feed_label = "내 얘기(메이커 스토리)" if is_maker_story else "카드뉴스"

                                print(f"📣 [스케줄러] 최종 승인된 피드({feed_id}, {feed_label}) 배포 진행")
                                await send_telegram_message(f"📢 <b>[스케줄러] 최종 승인된 {feed_label}의 Threads 최종 배포를 진행합니다...</b>")
                                
                                try:
                                    from services.threads_publisher import smoke_test_short_url
                                    await smoke_test_short_url(reply_text)
                                except Exception as smoke_err:
                                    print(f"❌ [스케줄러] 스모크 테스트 실패: {smoke_err}")
                                    await send_telegram_message(f"🚨 <b>[발행 차단]</b> 리다이렉트 링크가 404 상태입니다. 배포를 중단했습니다.\n원인: {smoke_err}")
                                    try:
                                        supabase.table("threads_feeds").update({
                                            "published_at": None
                                        }).eq("id", feed_id).execute()
                                    except Exception as rollback_err:
                                        print(f"❌ [스케줄러] 피드({feed_id}) 선점 롤백 실패: {rollback_err}")
                                    continue

                                try:
                                    if is_maker_story:
                                        post_id = await publish_text_to_threads(text=caption)
                                    else:
                                        post_id = await publish_carousel_to_threads(text=caption, image_urls=image_urls)
                                except Exception as publish_err:
                                    # 발행 실패 시 선점 롤백: published_at을 되돌려 피드 유실을 막고 수동 재발행(/republish)이 가능하도록 복구
                                    try:
                                        supabase.table("threads_feeds").update({
                                            "published_at": None
                                        }).eq("id", feed_id).execute()
                                    except Exception as rollback_err:
                                        print(f"❌ [스케줄러] 피드({feed_id}) 선점 롤백 실패: {rollback_err}")
                                    print(f"❌ [스케줄러] 피드({feed_id}) Threads 발행 실패: {publish_err}")
                                    await send_telegram_message(
                                        f"❌ <b>[스케줄러 오류]</b> 피드({feed_id}) Threads 발행에 실패했습니다: {publish_err}\n\n"
                                        f"선점이 해제되었으므로 <code>POST /api/threads/republish/{feed_id}</code>로 수동 재발행할 수 있습니다."
                                    )
                                    continue

                                # 첫 댓글 자동 등록 (책자리 실시간 대출 & 더보기 전환)
                                try:
                                    await publish_reply_to_threads(parent_post_id=post_id, reply_text=reply_text)
                                    print(f"✅ [스케줄러] 첫 댓글 등록 성공 (피드: {feed_id}, {feed_label})")
                                except Exception as reply_err:
                                    print(f"❌ [스케줄러] 첫 댓글 등록 실패: {reply_err}")
                                    await send_telegram_message(f"⚠️ [스케줄러 경고] 피드({feed_id}) 발행에는 성공했으나, 첫 댓글 등록 중 오류 발생: {reply_err}")

                                await send_telegram_message(f"🎉 <b>[실시간 배포 완료]</b> Threads에 최종 배포되었습니다. 포스트 ID: <code>{post_id}</code>")
                                await send_telegram_message(
                                    f"📌 <b>스레드 공유 링크</b>\n\n"
                                    f"{share_url}"
                                )
                            else:
                                print(f"⚠️ [스케줄러] 피드({feed_id})가 승인되었으나 이미지 URL이 존재하지 않아 배포를 생략합니다.")
                                await send_telegram_message(f"⚠️ [스케줄러 경고] 피드({feed_id})가 승인되었으나 이미지 URL이 없어 배포되지 못했습니다.")
                        else:
                            print("ℹ️ [스케줄러] 승인 완료된 예약 발행용 피드가 발견되지 않았습니다. 발행을 건너뜁니다.")
                            # 혹시 1단계만 진행되고 2단계 최종 승인이 누락되었는지 확인
                            pending_check = await asyncio.to_thread(
                                lambda: supabase.table("threads_feeds").select("id, curation_tag, image_urls")
                                .eq("is_approved", False)
                                .is_("published_at", "null")
                                .gte("created_at", f"{seven_days_ago}T00:00:00+09:00")
                                .order("id", desc=True)
                                .limit(1).execute()
                            )
                            if pending_check.data:
                                p_feed = pending_check.data[0]
                                p_id = p_feed["id"]
                                p_imgs = len(p_feed.get("image_urls") or [])
                                if is_maker_story_feed(p_feed):
                                    guide_msg = (
                                        f"ℹ️ <b>[스케줄러 알림: 최종 승인 누락]</b>\n\n"
                                        f"피드 #{p_id}(내 얘기 / 메이커 스토리)의 <b>[발행 승인 완료하기]</b>가 아직 확정되지 않아 정규 발행이 생략되었습니다.\n\n"
                                        f"지금이라도 텔레그램의 <b>[발행 승인 완료하기]</b> 버튼을 누르시면 즉시 Threads로 발행됩니다."
                                    )
                                elif p_imgs > 0:
                                    guide_msg = (
                                        f"ℹ️ <b>[스케줄러 알림: 최종 승인 누락]</b>\n\n"
                                        f"피드 #{p_id}({p_feed.get('curation_tag')})의 카드뉴스 이미지({p_imgs}장)는 정상 생성되었으나, "
                                        f"<b>2단계 [발행 승인 완료하기]</b>가 아직 확정되지 않아 정규 발행이 생략되었습니다.\n\n"
                                        f"지금이라도 텔레그램의 <b>[발행 승인 완료하기]</b> 버튼을 누르시면 즉시 Threads로 발행됩니다."
                                    )
                                else:
                                    guide_msg = (
                                        f"ℹ️ <b>[스케줄러 알림: 1단계 승인 대기]</b>\n\n"
                                        f"피드 #{p_id}({p_feed.get('curation_tag')})가 1단계 텍스트 시안 상태(이미지 미생성)로 대기 중입니다.\n"
                                        f"텔레그램 시안 메시지 아래의 <b>[카드뉴스 이미지 생성 및 2차 검증하기]</b>를 진행해 주세요."
                                    )
                                await send_telegram_message(guide_msg)
                            else:
                                await send_telegram_message("ℹ️ <b>[스케줄러 알림]</b> 최근 승인 완료된 발행 예약 건이 없어 오늘 밤 정규 발행이 생략되었습니다.")
                    except Exception as e:
                        print(f"❌ [스케줄러] 밤 9시 30분 최종 배포 에러: {e}")
                        await send_telegram_message(f"❌ [스케줄러 오류] 밤 9시 30분 최종 발행 중 에러 발생: {e}")
                        
        except Exception as e:
            print(f"❌ [Weekly Threads Scheduler Loop Error]: {e}")
            
        await asyncio.sleep(60) # 1분 간격 체크


@router.get("/debug-telegram")
async def debug_telegram(
    request: Request,
    x_admin_token: Optional[str] = Header(None, alias="X-Admin-Token"),
):
    import os
    import httpx
    _require_admin_token(x_admin_token)
    bot_token = os.getenv("TELEGRAM_BOT_TOKEN")
    chat_id = os.getenv("TELEGRAM_CHAT_ID")
    backend_url = os.getenv("BACKEND_URL")
    
    status_info = {
        "bot_token_configured": bool(bot_token),
        "bot_token_length": len(bot_token) if bot_token else 0,
        "chat_id_configured": bool(chat_id),
        "chat_id_value": chat_id,
        "backend_url_configured": bool(backend_url),
        "backend_url_value": backend_url,
    }
    
    if not bot_token or not chat_id:
        return {"status": "error", "message": "TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID not configured", "details": status_info}
        
    api_base = f"https://api.telegram.org/bot{bot_token}"
    async with httpx.AsyncClient() as client:
        try:
            # 1. 봇 정보 확인 테스트 (getMe)
            me_res = await client.get(f"{api_base}/getMe", timeout=5.0)
            me_data = me_res.json()
            
            # 2. 테스트 텍스트 메시지 발송 시도
            msg_res = await client.post(
                f"{api_base}/sendMessage",
                json={
                    "chat_id": chat_id,
                    "text": "🛠️ [Render 상용 서버 디버그] 텔레그램 메시지 발송 테스트 성공!"
                },
                timeout=5.0
            )
            msg_data = msg_res.json()
            
            # 3. 인라인 키보드 버튼을 포함한 메시지 발송 테스트 (URL 정책 확인용)
            confirm_url = _build_admin_url(
                get_backend_url(),
                "/api/threads/approve-text",
                0,
                sign_action("approve-text", 0),
            )
            btn_res = await client.post(
                f"{api_base}/sendMessage",
                json={
                    "chat_id": chat_id,
                    "text": f"🛠️ [Render 상용 서버 디버그] 인라인 버튼 전송 테스트\nURL: {confirm_url}",
                    "reply_markup": {
                        "inline_keyboard": [[{"text": "테스트 승인", "url": confirm_url}]]
                    }
                },
                timeout=5.0
            )
            btn_data = btn_res.json()
            
            return {
                "status": "success",
                "details": status_info,
                "getMe": me_data,
                "sendMessage_simple": msg_data,
                "sendMessage_button": btn_data
            }
        except Exception as e:
            return {"status": "error", "message": str(e), "details": status_info}


@router.post("/republish/{feed_id}")
async def republish_feed(
    feed_id: int,
    x_admin_token: Optional[str] = Header(None, alias="X-Admin-Token"),
):
    """
    특정 feed_id의 피드를 수동으로 즉시 재발행합니다.
    스케줄러 오류 등으로 인해 발행되지 못한 피드를 복구할 때 사용합니다.
    """
    _require_admin_token(x_admin_token)
    import datetime
    tz_kst = datetime.timezone(datetime.timedelta(hours=9))

    feed_result = await asyncio.to_thread(
        lambda: supabase.table("threads_feeds").select("*").eq("id", feed_id).execute()
    )
    if not feed_result.data:
        raise HTTPException(status_code=404, detail=f"피드 ID {feed_id}를 찾을 수 없습니다.")

    feed = feed_result.data[0]

    if feed.get("published_at"):
        raise HTTPException(status_code=400, detail=f"피드 ID {feed_id}는 이미 발행된 피드입니다. (published_at: {feed['published_at']})")

    if not feed.get("is_approved"):
        raise HTTPException(status_code=400, detail=f"피드 ID {feed_id}는 아직 승인되지 않은 피드입니다.")

    image_urls = feed.get("image_urls") or []
    is_maker_story = is_maker_story_feed(feed)
    if not is_maker_story and not image_urls:
        raise HTTPException(status_code=400, detail=f"피드 ID {feed_id}에 이미지 URL이 없습니다.")

    caption = feed.get("content", "")
    reply_text, share_url = _build_reply_text_and_share_url(feed)

    try:
        await send_telegram_message(f"🔄 <b>[수동 재발행]</b> 피드 ID {feed_id} 재발행을 시작합니다...")
        
        # [마케팅 전략 변경] 첫 댓글 등록을 하지 않으므로 단축 URL 스모크 테스트 생략
        # from services.threads_publisher import smoke_test_short_url
        # await smoke_test_short_url(reply_text)
    except Exception as smoke_err:
        pass
        print(f"❌ [수동 재발행] 스모크 테스트 실패: {smoke_err}")
        await send_telegram_message(f"🚨 <b>[수동 재발행 차단]</b> 리다이렉트 링크가 404 상태입니다. 배포를 중단했습니다.\n원인: {smoke_err}")
        raise HTTPException(status_code=500, detail=f"스모크 테스트 실패: {smoke_err}")

    try:
        if is_maker_story:
            post_id = await publish_text_to_threads(text=caption)
        else:
            post_id = await publish_carousel_to_threads(text=caption, image_urls=image_urls)
        
        # [마케팅 전략 변경] 첫 댓글 자동 연동 생략 ('스하리' 유도로 전환)
        # try:
        #     await publish_reply_to_threads(parent_post_id=post_id, reply_text=reply_text)
        #     print(f"✅ [수동 재발행] 첫 댓글 등록 성공 (태그: {curation_tag} -> 슬러그: {slug})")
        # except Exception as reply_err:
        #     print(f"❌ [수동 재발행] 첫 댓글 등록 실패: {reply_err}")
        #     await send_telegram_message(f"⚠️ [재발행 경고] 피드({feed_id}) 발행에는 성공했으나, 첫 댓글 등록 중 오류 발생: {reply_err}")

        supabase.table("threads_feeds").update(
            {"published_at": datetime.datetime.now(tz_kst).isoformat()}
        ).eq("id", feed_id).execute()

        await send_telegram_message(f"🎉 <b>[수동 재발행 완료]</b> 피드 ID {feed_id} 발행 성공. 포스트 ID: <code>{post_id}</code>")
        await send_telegram_message(
            f"📌 <b>스레드 공유 시 아래 링크를 사용하세요</b>\n\n"
            f"{share_url}"
        )
        return {"status": "success", "feed_id": feed_id, "post_id": post_id}

    except Exception as e:
        await send_telegram_message(f"❌ <b>[수동 재발행 실패]</b> 피드 ID {feed_id}: {e}")
        raise HTTPException(status_code=500, detail=str(e))

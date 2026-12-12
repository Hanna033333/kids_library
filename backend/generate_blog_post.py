#!/usr/bin/env python
# -*- coding: utf-8 -*-

import os
import sys
import argparse
import urllib.parse
import json
import datetime
from pathlib import Path
from typing import List
from dotenv import load_dotenv

# backend/.env 파일을 명시적으로 로드
load_dotenv(dotenv_path="/Users/1004823/Desktop/kids_library/backend/.env", override=True)

# backend 및 scripts/data 디렉토리를 path에 추가
sys.path.append(str(Path(__file__).parent))
sys.path.append(str(Path(__file__).parent / "scripts" / "data"))

try:
    from supabase_client import supabase
except ImportError as e:
    print(f"❌ supabase_client 임포트 실패: {e}")
    sys.exit(1)

from core.taxonomy import get_weekly_curations, ALL_TAXONOMY
from services.card_generator import generate_card_news, clean_book_title
from services.text_trimmer import trim_text_fallback
import google.generativeai as genai

def get_slug_by_tag(tag: str) -> str:
    for item in ALL_TAXONOMY:
        if item.get("tag") == tag:
            return item.get("slug", tag)
    return tag

def get_title_by_tag(tag: str) -> str:
    for item in ALL_TAXONOMY:
        if item.get("tag") == tag:
            return item.get("title", f"{tag} 그림책 추천")
    return f"{tag} 그림책 추천"

# 1. 큐레이션 도서 조회
def select_curation_books(curation_tag: str, limit: int = 10, allow_fallback: bool = True) -> List[dict]:
    """도서 데이터베이스에서 조건에 맞는 책을 최대 limit권 조회합니다.
    - is_hidden=False, 유효한 이미지(noimg 제외), 첫 번째 태그 정밀 매칭 (Rule 29 준수)
    - 전국 대출 인기순(national_loan_count desc) 우선, 동률 시 제목순 정렬
    """
    query = supabase.table("childbook_items").select("*")
    query = query.or_("is_hidden.is.null,is_hidden.eq.false")
    query = query.not_.is_("image_url", "null")
    query = query.neq("image_url", "")
    query = query.not_.ilike("image_url", "%noimg%")

    # 첫 번째 태그 정밀 매칭 (Rule 29 준수)
    safe_tag = curation_tag.lstrip("#").replace('\\', '\\\\').replace('"', '\\"').replace(',', '\\,')
    or_filter = f'curation_tag.eq."{safe_tag}",curation_tag.like."{safe_tag},%",curation_tag.eq."#{safe_tag}",curation_tag.like."#{safe_tag},%"'
    query = query.or_(or_filter)
    query = query.order("national_loan_count", desc=True, nullsfirst=False).order("title").limit(limit)

    result = query.execute()
    books = result.data if result.data else []

    # 메인 5권 미만일 때만 폴백 보충 (보너스 목록에는 무관한 태그 도서를 섞지 않음)
    if allow_fallback and len(books) < min(5, limit):
        needed = min(5, limit) - len(books)
        fallback_query = supabase.table("childbook_items").select("*")
        fallback_query = fallback_query.or_("is_hidden.is.null,is_hidden.eq.false")
        fallback_query = fallback_query.not_.is_("image_url", "null")
        fallback_query = fallback_query.neq("image_url", "")
        fallback_query = fallback_query.not_.ilike("image_url", "%noimg%")
        if books:
            book_ids = [b["id"] for b in books]
            fallback_query = fallback_query.not_.in_("id", book_ids)
        fallback_query = fallback_query.order("national_loan_count", desc=True, nullsfirst=False).order("title").limit(needed)
        fallback_result = fallback_query.execute()
        if fallback_result.data:
            books.extend(fallback_result.data)

    return books[:limit]


def infer_age_profile(books: List[dict]) -> dict:
    """수록 도서들의 DB age 컬럼 분포를 분석해 네이버 검색에 최적화된 연령 범위와 서브 키워드를 동적으로 도출합니다."""
    counts = {"toddler": 0, "preschool": 0, "elementary": 0}
    for b in books:
        age_val = str(b.get("age") or "").strip()
        if any(k in age_val for k in ("0-3", "0~3", "0-2", "1세", "2세", "3세부터")):
            counts["toddler"] += 1
        elif any(k in age_val for k in ("8-12", "8~12", "8세", "9세", "10세", "13+", "초등")):
            counts["elementary"] += 1
        else:
            counts["preschool"] += 1

    dominant = max(counts, key=counts.get)
    if dominant == "toddler":
        return {
            "age_range": "2~5세",
            "naver_age_keywords": ["영아 그림책 추천", "만2세 그림책", "만3세 그림책", "3~5세 그림책", "유아 그림책 놀이"],
            "tag_age_examples": "만2세그림책 만3세그림책 3세그림책추천 영아그림책",
        }
    if dominant == "elementary":
        return {
            "age_range": "6~9세",
            "naver_age_keywords": ["예비초등 추천도서", "초등저학년 그림책", "초1 그림책 추천", "7세 추천 그림책", "어린이 도서관 책 추천"],
            "tag_age_examples": "7세그림책추천 예비초등추천도서 초등저학년그림책 어린이그림책",
        }
    return {
        "age_range": "4~7세",
        "naver_age_keywords": ["3~6세 그림책 추천", "만3세 그림책", "5세 그림책 추천", "6세 그림책 추천 리스트", "7세 추천 그림책"],
        "tag_age_examples": "5세그림책추천 6세그림책추천리스트 만3세그림책 7세추천그림책",
    }

def get_books_from_latest_threads_feed(curation_tag: str) -> List[dict]:
    """threads_feeds 테이블에서 해당 태그의 가장 최근 피드에 등록된 도서 목록을 순서대로 가져옵니다."""
    try:
        tag_clean = curation_tag.lstrip("#")
        result = supabase.table("threads_feeds").select("book_ids")\
            .or_(f'curation_tag.eq."{tag_clean}",curation_tag.eq."#{tag_clean}"')\
            .order("id", desc=True).limit(1).execute()
        
        if result.data and result.data[0].get("book_ids"):
            book_ids = result.data[0]["book_ids"]
            print(f"💾 [Threads 연동] 최근 스레드 피드에서 도서 ID 목록을 가져왔습니다: {book_ids}")
            
            books_res = supabase.table("childbook_items").select("*").in_("id", book_ids).execute()
            if books_res.data:
                id_map = {b["id"]: b for b in books_res.data}
                books = []
                for bid in book_ids:
                    if bid in id_map:
                        books.append(id_map[bid])
                return books
    except Exception as e:
        print(f"⚠️ threads_feeds 조회 중 오류 발생: {e}")
    return []

# 2. AI 기반 카드뉴스 매력 줄거리 요약 생성
def generate_card_descriptions_ai(tag: str, books: List[dict]) -> List[str]:
    """도서 5권에 대해 서지정보/수상내역 대신 아이와 부모를 사로잡는 매력적인 3줄 핵심 줄거리 요약(각 58~68자)을 AI로 생성합니다."""
    api_key = os.getenv("GEMINI_API_KEY")
    if not api_key:
        return [trim_text_fallback(b.get("description") or b.get("curation_note") or b.get("title")) for b in books]
        
    genai.configure(api_key=api_key, transport="rest")
    candidate_models = ('gemini-3-flash-preview', 'gemini-3.5-flash-lite', 'gemini-flash-latest')
        
    books_summary_info = [
        {
            "index": idx + 1,
            "title": clean_book_title(b.get("title") or ""),
            "raw_description": b.get("description") or b.get("curation_note") or ""
        }
        for idx, b in enumerate(books)
    ]
    
    prompt = f"""
당신은 아동 도서 카드뉴스 전문 에디터입니다.
아래 {len(books)}권의 그림책에 대해, 카드뉴스 이미지(1080x1080) 중앙에 들어갈 **생생하고 매력적인 핵심 줄거리 3줄 요약(공백 포함 정확히 55자~62자)**을 작성해 주세요.

[절대 주의 사항]
1. ❌ 딱딱한 서지정보/수상내역 절대 금지: "OO상 수상작", "OO협회 선정도서", "OO 시리즈" 같은 무미건조한 출판사 홍보 문구는 절대 쓰지 마세요.
2. ⭕ 오직 재미있는 책 줄거리와 흥미 포인트만 작성: 아이가 어떤 모험을 떠나는지, 어떤 재미있는 일이 벌어지는지 생생한 이야기 중심으로 요약하세요.
3. ⭕ 분량 엄수: 각 도서당 공백 포함 정확히 55자~62자 이내로 완결된 1~2개 문장으로 작성하세요.
4. ⭕ 끝마침: 반드시 마침표(.)로 끝나는 완전한 존댓말 문장 ("~ 이야기예요.", "~ 펼쳐집니다.", "~ 전해줍니다.")

[도서 데이터]
{json.dumps(books_summary_info, ensure_ascii=False, indent=2)}

[반환 JSON 포맷]
{{
  "card_descriptions": [
    "1번 책의 생생한 줄거리 요약 (55~62자 완성형 문장)",
    "2번 책의 생생한 줄거리 요약 (55~62자 완성형 문장)",
    "3번 책의 생생한 줄거리 요약 (55~62자 완성형 문장)",
    "4번 책의 생생한 줄거리 요약 (55~62자 완성형 문장)",
    "5번 책의 생생한 줄거리 요약 (55~62자 완성형 문장)"
  ]
}}
"""
    for model_name in candidate_models:
        try:
            model = genai.GenerativeModel(model_name, generation_config={"response_mime_type": "application/json"})
            response = model.generate_content(prompt, request_options={"timeout": 45})
            res_data = json.loads(response.text)
            descs = res_data.get("card_descriptions", [])
            if len(descs) == len(books):
                print(f"✨ [AI 요약] 총 {len(books)}권의 매력적인 3줄 카드뉴스 줄거리 요약 생성을 완료했습니다 ({model_name}).")
                clean_descs = []
                for d in descs:
                    d = d.strip()
                    if not d.endswith(('.', '!', '?')):
                        d += '.'
                    clean_descs.append(d)
                return clean_descs
        except Exception as e:
            print(f"⚠️ AI 카드 요약 생성 실패 ({model_name}: {e}), 다음 모델 시도...")
        
    return [trim_text_fallback(b.get("description") or b.get("curation_note") or b.get("title")) for b in books]

# 3. 카드뉴스 이미지 일괄 생성
def create_card_news_images(tag: str, books: List[dict]) -> List[str]:
    """블로그용 1080x1080 고화질 독창적 카드뉴스 이미지를 생성하고 로컬 파일 경로 목록을 반환합니다."""
    output_img_dir = Path(__file__).parent / "output" / "blog_posts" / "images" / tag
    output_img_dir.mkdir(parents=True, exist_ok=True)
    
    curation_title = get_title_by_tag(tag)
    saved_paths = []
    
    print(f"🎨 [카드뉴스 생성] 총 {len(books)}권에 대한 1080x1080 고화질 카드뉴스 이미지를 렌더링합니다...")
    ai_descriptions = generate_card_descriptions_ai(tag, books)
    
    for idx, b in enumerate(books):
        try:
            title = b.get("title") or "제목 없음"
            author = b.get("author") or ""
            publisher = b.get("publisher") or ""
            age = b.get("age") or ""
            cover_url = b.get("image_url") or ""
            desc_for_card = ai_descriptions[idx] if idx < len(ai_descriptions) else trim_text_fallback(b.get("description") or "")
            
            card_img = generate_card_news(
                title=title,
                author=author,
                publisher=publisher,
                cover_url=cover_url,
                description=desc_for_card,
                curation_title=curation_title,
                age=age,
            )
            
            card_path = output_img_dir / f"card_{idx + 1}.png"
            card_img.save(str(card_path), format="PNG", quality=95)
            saved_paths.append(str(card_path))
            print(f"  ✓ [{idx + 1}/{len(books)}] {title[:15]}... -> {card_path.name}")
        except Exception as e:
            print(f"  ⚠️ 카드뉴스 {idx + 1} 생성 실패 ({e}), 원본 표지로 폴백")
            saved_paths.append(b.get("image_url") or "")
            
    return saved_paths

# 3. 블로그용 원고 생성
def generate_blog_content(tag: str, books: List[dict], card_paths: List[str], bonus_books: List[dict] = None) -> str:
    """Gemini API를 사용하여 네이버 AI 브리핑·C-Rank·DIA+ 상위 노출에 최적화된 체험형 블로그 원고를 생성합니다."""
    api_key = os.getenv("GEMINI_API_KEY")
    if not api_key:
        print("⚠️ GEMINI_API_KEY가 설정되어 있지 않아 글을 생성할 수 없습니다.")
        sys.exit(1)

    genai.configure(api_key=api_key, transport="rest")
    candidate_models = ('gemini-3-flash-preview', 'gemini-3.5-flash-lite', 'gemini-flash-latest')

    bonus_books = bonus_books or []
    age_profile = infer_age_profile(books)
    age_range = age_profile["age_range"]
    naver_age_keywords = ", ".join(age_profile["naver_age_keywords"])
    tag_age_examples = age_profile["tag_age_examples"]

    # 메인 상세 리뷰 도서 리스트 가공 (5권)
    books_info = []
    tag_slug = get_slug_by_tag(tag)
    for idx, b in enumerate(books):
        card_file = card_paths[idx] if idx < len(card_paths) else b.get("image_url") or ""
        books_info.append({
            "index": idx + 1,
            "title": clean_book_title(b.get("title") or ""),
            "author": b.get("author") or "",
            "publisher": b.get("publisher") or "",
            "age": b.get("age") or age_range,
            "card_image_path": card_file,
            "description": b.get("description") or b.get("curation_note") or ""
        })

    # 보너스 추천 리스트 가공 (최대 5권)
    bonus_info = []
    for idx, b in enumerate(bonus_books):
        bonus_info.append({
            "index": len(books_info) + idx + 1,
            "title": clean_book_title(b.get("title") or ""),
            "publisher": b.get("publisher") or "",
            "age": b.get("age") or age_range,
            "description": (b.get("description") or b.get("curation_note") or "")[:120]
        })

    book_count = len(books_info)
    total_count = book_count + len(bonus_info)
    main_curation_url = f"https://checkjari.com/collections/curation/{tag_slug}?utm_source=naver_blog&utm_medium=referral&utm_campaign=weekly_{tag_slug}"

    bonus_section_data = (
        f"\n[보너스 함께 빌리면 좋은 도서 데이터 - {len(bonus_info)}권 (간단 리스트용)]\n"
        f"{json.dumps(bonus_info, ensure_ascii=False, indent=2)}\n"
        if bonus_info else ""
    )

    bonus_section_format = (
        f"""
📚 함께 빌리면 좋은 {tag} 그림책 {len(bonus_info)}권 더보기

(보너스 도서 {len(bonus_info)}권을 '6. 도서명 (출판사) - 한 줄 핵심 포인트' 형식으로 각 1줄씩 간결하게 나열)
(나열 후 자연스럽게 안내: "위 {len(bonus_info)}권의 자세한 줄거리와 우리 동네 도서관 실시간 대출 가능 여부는 아래 책자리 링크에서 바로 확인하실 수 있어요.")
"""
        if bonus_info else ""
    )

    prompt = f"""
당신은 6살 아이 한 명을 직접 키우며 매주 동네 도서관에서 책을 빌려 읽히는 실전 육아맘입니다.
네이버 최신 검색 알고리즘(AI 브리핑, C-Rank, D.I.A.+, 홈피드) 기준 상위 노출과 체류시간·저장률 극대화를 달성할 수 있는 정성스러운 체험형 블로그 원고를 한글로 작성해 주세요.

[메인 상세 리뷰 도서 데이터 - 정확히 {book_count}권]
{json.dumps(books_info, ensure_ascii=False, indent=2)}
{bonus_section_data}
[핵심 키워드 및 링크]
- 주제 태그: '{tag}'
- 메인 검색 키워드: '{tag} 그림책 추천', '{tag} 그림책 큐레이션'
- 동적 연령 키워드: {naver_age_keywords}
- 고가치 롱테일 키워드: '{tag} 그림책 독후활동', '그림책 추천 리스트', '그림책 추천 사이트', '어린이 도서관 책 추천', '도서관 대출'
- 대표 연령 범위: '{age_range}'
- 대표 랜딩 URL: {main_curation_url}

[절대 금지 사항 - 위반 시 즉시 재작성]
1. ❌ 마크다운 문법 일체 사용 금지! (네이버 스마트에디터 ONE은 마크다운을 지원하지 않습니다)
   - `###`, `##`, `**볼드**`, `*기울임*`, `---` 구분선, `[링크](URL)`, `![이미지](URL)` 등의 마크다운 특수기호를 본문에 절대 쓰지 마세요.
   - 강조가 필요할 땐 [소제목], '따옴표', 이모지, 대괄호 등을 활용하세요.
2. ❌ 다자녀(첫째, 둘째, 두 아이 등) 설정 절대 금지! - 저희 집 아이는 **"6살 아이 한 명(외동)"**입니다. "첫째", "둘째" 같은 표현을 절대 쓰지 마세요.
3. ❌ 허위 SNS 계정명 금지 - "@육아맘닉네임" 같은 가공의 계정명/아이디를 절대 만들어내지 마세요.
4. ❌ 과장된 수식어 금지 - "네이버 1위 인플루언서", "10년 차 전문가" 같은 허위 타이틀 금지.
5. ❌ 마케터/AI 홍보 톤 금지 - "책자리 서비스 마케터입니다", "큐레이션 전문 서비스" 같은 상업적 소개 금지.
6. ❌ 강의식/교과서식 체크리스트 말투 금지 - 독후활동도 엄마가 아이와 집에서 실제로 나눈 자연스러운 대화·놀이 경험 톤으로 작성.
7. ❌ 과도한 이모지 남발 금지 - 이모지는 섹션 헤더나 문단당 1개 이하로 절제해서 사용.

[필수 작성 원칙]
1. ⭕ 1인칭 실전 육아맘 체험 톤 - 실제 도서관에서 빌려 읽어주고 아이가 보인 생생한 반응을 구체적으로 묘사.
2. ⭕ 두괄식 AI 브리핑 대응 - 도입부는 3~5줄로 짧게 공감만 열 고, 바로 [오늘의 큐레이션 한눈에 보기] 요약 영역을 배치해 네이버 AI 브리핑과 모바일 독자가 3초 안에 핵심을 파악하도록 구성.
3. ⭕ 모바일 가운데 정렬용 '의미 단위' 줄바꿈 (★최중요★):
   - 한 줄은 반드시 **공백 포함 15~26자 내외**로 짧게 끊어 쓰세요.
   - 단, 단어 중간이나 어색한 곳에서 자르지 말고 **자연스러운 호흡·의미 단위(주어/절/쉼표/연결어미 뒤)**에서만 줄바꿈하세요.
   - 2~4줄마다 빈 줄을 하나 넣어 모바일 화면에서 여백이 시원하게 보이도록 작성하세요.
4. ⭕ 총 글자 수 - 공백 제외 최소 2,200자 이상 (체류시간 2분+ 확보).

---

[반환 출력 포맷 - 아래 3단 구조를 반드시 지킬 것 (마크다운 기호 없이 순수 텍스트로만)]

출력 시작은 반드시 아래 구분선과 제목 섹션 헤더로 시작하세요:

=== 네이버 블로그 제목 (제목 입력창에 복사하세요) ===
(여기에 제목 1줄만 작성. 형식: {tag} 그림책 추천 {age_range} 아이와 읽기 좋은 베스트 {total_count}선 (도서관 대출 리스트)
주의: 특수문자나 이모지를 제목 앞에 넣지 말고, 메인 키워드 '{tag} 그림책 추천'을 맨 앞에 배치해 순수 텍스트 1줄로만 작성)
=====================================================

=== 네이버 블로그 본문 (본문 입력창에 복사하세요) ===

(짧은 도입부: 3~5줄 이내로 계절/일상 육아 고민을 공감 있게 꺼내고, 동네 도서관에서 직접 빌려 읽혀본 {tag} 그림책을 소개하겠다고 바로 연결)

📌 오늘의 {tag} 그림책 큐레이션 한눈에 보기
- 추천 연령: {age_range} (6살 아이 실전 완독 기준)
- 선정 기준: (글밥, 그림 몰입도, 아이 반응 등 1줄 요약)
- 베스트 {book_count}권: (1~{book_count}번 도서명을 쉼표로 한 줄 요약)


(본문: 메인 도서 {book_count}권을 차례대로 아래 포맷으로 상세 소개 - 마크다운 기호 금지)

📖 [순번]. 도서명 - 저자 / 출판사 (추천 연령: DB의 age 참고해 X~X세 표기)

[사진 첨부 (추천): 카드뉴스 [순번]번 - card_image_path]
(발행 팁: 스마트에디터 상단 [도서] 버튼으로 네이버 도서 정보 카드도 함께 넣으면 검색 노출에 유리해요)

[직접 읽어준 줄거리 & 우리 아이 반응]
(줄거리 요약 + 6살 아이의 생생한 말·표정 반응을 합쳐서 3~4문장으로 생동감 있게 묘사)

[이 책이 좋았던 이유]
(정서적 안정, 상상력·발달 이점을 2문장으로 담백하게 설명)

[책 읽고 아이와 나눈 질문 & 3분 독후활동]
(아이에게 건네보기 좋은 열린 질문 1개와 집에서 3분 만에 해볼 수 있는 간단한 놀이·대화 팁을 1인칭 육아맘 말투로 2~3문장 작성)
{bonus_section_format}

📋 주말 도서관 대출 체크리스트 (메모장에 복사해 가세요)
(1번부터 {total_count}번까지 '☐ 도서명 (출판사)' 형식으로 한 줄씩 깔끔하게 정리)


❓ {tag} 그림책 고를 때 자주 묻는 질문

Q. {age_range} 아이 {tag} 그림책은 어떤 기준으로 고르면 좋을까요?
A. (글밥, 그림 전개, 아이 흥미 포인트 등 실용적인 기준을 2~3문장으로 명쾌하게 답변)

Q. 소개된 책이 우리 동네 도서관에 있는지 미리 확인하는 방법이 있나요?
A. (도서관마다 홈페이지에 일일이 검색하기 번거로운 점을 공감하고, "저도 그 불편함 때문에 직접 만든 '책자리(checkjari.com)'에서 가입 없이 3초 만에 전국 공공도서관 실시간 대출 가능 여부와 청구기호를 확인하고 있어요"처럼 창작자 포지셔닝을 일관되게 유지해 안내)


(아웃트로: 책자리 창작자 진정성 포지셔닝 - 아래 취지를 자연스럽게 살릴 것)
사실 저는 아이들 책 찾기가 너무 불편해서 직접 '책자리(checkjari.com)'라는 그림책 추천 사이트를 만들었어요.
우리 동네 도서관에 어떤 책이 있는지, 지금 대출이 가능한지를 한 번에 확인할 수 있는 서비스인데요.
가입 없이 3초 만에 도서관을 설정하면, 오늘 소개한 책의 청구기호와 실시간 대출 가능 여부를 바로 확인할 수 있어요.
주말 도서관 가시기 전에 꼭 한번 확인해 보세요!

👉 우리동네 도서관 실시간 대출 현황 & {tag} 그림책 추천 리스트 전체 보기
{main_curation_url}

(열린 질문형 댓글 유도 마무리: "우리 아이가 가장 좋아했던 {tag} 그림책은 어떤 책인가요? 댓글로 추천해 주시면 저도 이번 주말 도서관에서 꼭 빌려 읽어볼게요!" 형태로 소통을 유도하고, 저장·카카오톡 공유·공감 인사 덧붙이기)

=====================================================

=== 네이버 블로그 태그 (태그 입력창에 복사하세요) ===
(쉼표 없이 공백으로 구분된 14~16개 해시태그. 아래 4계층 피라미드 구성 필수:
 1. 본문에 상세 소개된 {book_count}권 도서의 롱테일 태그 (5개): [도서명]그림책 또는 [도서명]동화 (공백 제거, 예: 눈오는날그림책)
 2. 주제/독후활동 결합 태그 (3개): {tag}그림책추천 {tag}동화책 {tag}그림책독후활동
 3. 동적 연령/대상 결합 태그 (3~4개): {tag_age_examples}
 4. 상위/서비스 직결 카테고리 태그 (4개): 그림책추천사이트 그림책큐레이션 어린이도서관책추천 도서관대출 책육아)
=====================================================
"""

    def clean_for_naver_editor(text: str, tag_name: str, saved_cards: List[str]) -> str:
        """마크다운 문법을 네이버 스마트에디터 ONE에 복사하기 좋은 순수 텍스트로 정제합니다."""
        import re
        # 1. 헤딩 ### 제거
        text = re.sub(r'#+\s*', '', text)
        
        # 2. 사진 첨부 태그를 1~5번 순서대로 정확한 카드뉴스 파일 경로로 치환
        card_counter = 0
        def replace_card_slot(match):
            nonlocal card_counter
            card_counter += 1
            card_num = min(card_counter, 5)
            card_file = f"card_{card_num}.png"
            full_path = f"/Users/1004823/Desktop/kids_library/backend/output/blog_posts/images/{tag_name}/{card_file}"
            return f"\n[사진 첨부 (추천): 카드뉴스 {card_num}번 - {full_path}]\n"
            
        text = re.sub(r'\[사진 첨부.*?\]', replace_card_slot, text)
        
        # 3. *(사진: ...)* 캡션 정리
        text = re.sub(r'\*\((.*?)\)\*', r'(\1)', text)
        
        # 4. 마크다운 링크 문법 변환: [텍스트](url) -> 텍스트\nurl
        text = re.sub(r'\[(.*?)\]\((https?://.*?)\)', r'\1\n\2', text)
        
        # 5. 마크다운 볼드 **텍스트** -> [텍스트]
        text = re.sub(r'\*\*(.*?)\*\*', r'[\1]', text)
        
        # 6. 마크다운 구분선 --- 제거
        text = re.sub(r'\n---\n', r'\n\n', text)
        
        # 7. 기괴한 [[텍스트]] 중복 괄호 정돈
        text = text.replace('[[', '[').replace(']]', ']')
        
        return text.strip()

    last_error = None
    for model_name in candidate_models:
        try:
            model = genai.GenerativeModel(model_name)
            response = model.generate_content(prompt, request_options={"timeout": 60})
            cleaned_text = clean_for_naver_editor(response.text, tag, card_paths)
            return cleaned_text
        except Exception as e:
            print(f"⚠️ 모델 {model_name} 생성 실패 ({e}), 다음 모델로 폴백 시도...")
            last_error = e
            continue

    print(f"❌ Gemini API를 통한 글 생성 중 오류 발생: {last_error}")
    sys.exit(1)

def main():
    parser = argparse.ArgumentParser(description="네이버 블로그용 큐레이션 원고 생성기")
    parser.add_argument("--tag", "-t", required=False, type=str, default=None, help="검색할 큐레이션 태그명 (생략 시 오늘 요일의 주간 큐레이션 자동 선택)")
    args = parser.parse_args()

    tag = args.tag
    if not tag:
        # KST 기준 현재 요일에 매칭되는 주간 큐레이션 인덱스를 자동 계산
        tz_kst = datetime.timezone(datetime.timedelta(hours=9))
        now_kst = datetime.datetime.now(tz_kst)
        today_date = now_kst.date()
        weekday = now_kst.weekday()  # 0: 월, 2: 수, 4: 금
        
        # 월/수/금 인덱스 매핑 (0, 1, 2)
        if weekday == 0:
            target_idx = 0
        elif weekday == 2:
            target_idx = 1
        elif weekday == 4:
            target_idx = 2
        else:
            # 월/수/금 외의 요일에는 기본값으로 월요일 인덱스 적용
            target_idx = 0
            
        curations = get_weekly_curations(today_date)
        if curations and len(curations) > target_idx:
            tag = curations[target_idx]["tag"]
            print(f"📅 [요일 감지] 오늘 요일 인덱스: {weekday} -> 자동 선택된 큐레이션 태그: '{tag}'")
        else:
            print("❌ 오늘 요일에 해당하는 주간 큐레이션 데이터를 로드할 수 없습니다.")
            sys.exit(1)

    print(f"🔍 [네이버 블로그 원고 생성] 큐레이션 태그 '{tag}' 검색 중...")
    
    # 1. 책 데이터 로드 (최신 스레드 피드 연동 시도 후, 동일 태그 DB에서 메인 5권 + 보너스 최대 5권 확보)
    featured_books = get_books_from_latest_threads_feed(tag)
    if not featured_books:
        print(f"ℹ️ 최근 스레드 피드가 없거나 도서 조회가 실패하여 DB 쿼리 폴백을 사용합니다.")
        featured_books = select_curation_books(tag, limit=5, allow_fallback=True)

    if not featured_books:
        print(f"❌ '{tag}' 태그에 해당하는 도서 데이터를 Supabase에서 찾을 수 없습니다.")
        sys.exit(1)

    # 메인 도서가 5권 미만이면 DB에서 보충 (필요 시 폴백 허용)
    if len(featured_books) < 5:
        existing_ids = {b["id"] for b in featured_books}
        extra_books = select_curation_books(tag, limit=10, allow_fallback=True)
        for b in extra_books:
            if b["id"] not in existing_ids:
                featured_books.append(b)
                existing_ids.add(b["id"])
            if len(featured_books) >= 5:
                break
        print(f"📚 [보충 완료] 스레드 도서 부족분을 DB에서 보충하여 메인 {len(featured_books)}권으로 확장했습니다.")

    featured_books = featured_books[:5]

    # 보너스 추천 리스트 (최대 5권, 동일 태그 도서만 엄격 선별 - 무관한 도서 혼입 방지)
    featured_ids = {b["id"] for b in featured_books}
    same_tag_pool = select_curation_books(tag, limit=15, allow_fallback=False)
    bonus_books = [b for b in same_tag_pool if b["id"] not in featured_ids][:5]

    print(f"📚 메인 상세 리뷰 {len(featured_books)}권 + 보너스 추천 {len(bonus_books)}권(총 {len(featured_books) + len(bonus_books)}권)을 매핑했습니다.")

    # 2. 카드뉴스 이미지 일괄 생성 (메인 5권 대상 1080x1080 고화질 독창적 이미지)
    card_paths = create_card_news_images(tag, featured_books)

    # 3. 원고 생성
    blog_content = generate_blog_content(tag, featured_books, card_paths, bonus_books=bonus_books)

    # 4. 출력 디렉토리에 저장 (backend/output/blog_posts/ 에 안전하게 동적 생성)
    output_dir = Path(__file__).parent / "output" / "blog_posts"
    output_dir.mkdir(parents=True, exist_ok=True)
        
    output_file = output_dir / f"naver_blog_post_{tag}.md"
    
    try:
        with open(output_file, "w", encoding="utf-8") as f:
            f.write(blog_content)
        print(f"✅ 원고 생성이 성공적으로 완료되었습니다!")
        print(f"👉 생성된 파일 경로: {output_file.absolute()}")
        print(f"🖼️ 생성된 카드뉴스 폴더: {Path(__file__).parent / 'output' / 'blog_posts' / 'images' / tag}")
    except Exception as e:
        print(f"❌ 결과 파일 쓰기 실패: {e}")
        sys.exit(1)

if __name__ == "__main__":
    main()

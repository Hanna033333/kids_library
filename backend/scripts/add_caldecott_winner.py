#!/usr/bin/env python3
"""
칼데콧 수상작 단건/일괄 Supabase DB 추가 유틸리티 (2027-01-26 발표일 대비)

사용 예시:
  1. ISBN으로 알라딘 조회 후 미리보기 (--dry-run):
     python3 backend/scripts/add_caldecott_winner.py --isbn 978XXXXXXXXXX --year 2027 --dry-run

  2. 제목/저자로 알라딘(국내서 -> 원서 폴백) 조회 후 실제 반영:
     python3 backend/scripts/add_caldecott_winner.py --title "Winning Book" --author "Illustrator" --extra-tags "#가족사랑,#상상력"

  3. 알라딘 미등록 원서를 수동 메타데이터로 추가:
     python3 backend/scripts/add_caldecott_winner.py --title "Winning Book" --author "Author" --publisher "Publisher" --isbn 978XXXXXXXXXX --image-url "https://..." --no-aladin
"""

import argparse
import json
import os
import re
import sys
from typing import Any, Dict, List, Optional, Sequence

import requests

# backend 디렉토리를 sys.path에 추가하여 core.config / core.database 재사용
BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

ALADIN_LOOKUP_URL = "http://www.aladin.co.kr/ttb/api/ItemLookUp.aspx"
ALADIN_SEARCH_URL = "http://www.aladin.co.kr/ttb/api/ItemSearch.aspx"

VALID_AGES = ("유아", "3세부터", "5세부터", "7세부터", "9세부터")

EDITION_MARKER_RE = re.compile(
    r"\s*[\(\[](?:양장|개정판|개정증보판|특별판|리커버|하드커버|보드북|페이퍼백|칼데콧[^\)\]]*)[\)\]]\s*",
    flags=re.IGNORECASE,
)


def sanitize_title(raw_title: str) -> str:
    """부제(' - ', ' : ')와 판형/수상 표기를 제거해 순수 메인 도서명만 반환합니다."""
    if not raw_title:
        return ""
    title = raw_title.strip()
    for sep in (" - ", " : "):
        if sep in title:
            title = title.split(sep, 1)[0].strip()
    title = EDITION_MARKER_RE.sub(" ", title)
    return re.sub(r"\s+", " ", title).strip()


def normalize_isbn(raw_isbn: Optional[str]) -> Optional[str]:
    """하이픈/공백을 제거하고 10자리 또는 13자리 ISBN 문자열을 반환합니다."""
    if not raw_isbn:
        return None
    cleaned = re.sub(r"[^0-9Xx]", "", raw_isbn).upper()
    if len(cleaned) in (10, 13):
        return cleaned
    return None


def upgrade_cover_url(url: Optional[str]) -> Optional[str]:
    """알라딘 썸네일 URL을 cover500 고화질로 승격하고, noimg 플레이스홀더는 제외합니다."""
    if not url:
        return None
    cleaned = url.strip()
    if not cleaned or "noimg" in cleaned.lower():
        return None
    if "image.aladin.co.kr" in cleaned:
        cleaned = re.sub(r"/(coversum|cover200|cover)/", "/cover500/", cleaned)
        if cleaned.startswith("http://"):
            cleaned = "https://" + cleaned[len("http://"):]
    return cleaned


def map_aladin_category(category_name: Optional[str]) -> str:
    """알라딘 카테고리 경로를 책자리 표준 카테고리로 매핑합니다."""
    text = (category_name or "").strip()
    if not text:
        return "그림책"

    mapping_rules = (
        ("과학", "과학"),
        ("자연", "과학"),
        ("우주", "과학"),
        ("역사", "역사"),
        ("한국사", "역사"),
        ("세계사", "역사"),
        ("인물", "인물"),
        ("위인", "인물"),
        ("전통", "전통"),
        ("전래", "전통"),
        ("예술", "예술"),
        ("미술", "예술"),
        ("음악", "예술"),
        ("사회", "사회"),
        ("철학", "사회"),
        ("그림책", "그림책"),
        ("Picture Book", "그림책"),
        ("동화", "동화"),
    )
    lower_text = text.lower()
    for keyword, target in mapping_rules:
        if keyword.lower() in lower_text:
            return target
    return "그림책"


def merge_curation_tags(
    existing_tag: Optional[str],
    extra_tags: Sequence[str] = (),
) -> str:
    """기존 태그를 보존하면서 'caldecott' 및 추가 샵(#) 태그를 중복 없이 병합합니다."""
    tokens: List[str] = []
    seen = set()

    def _add(raw_token: str, force_hash: bool = False) -> None:
        t = raw_token.strip()
        if not t:
            return
        if force_hash:
            t = "#" + t.lstrip("#").strip()
            if t == "#":
                return
        key = t.lower()
        if key not in seen:
            seen.add(key)
            tokens.append(t)

    if existing_tag:
        for part in existing_tag.split(","):
            _add(part, force_hash=False)

    _add("caldecott", force_hash=False)

    for raw in extra_tags:
        for part in raw.split(","):
            cleaned = part.strip()
            if not cleaned:
                continue
            if cleaned.lower() == "caldecott":
                _add("caldecott", force_hash=False)
            else:
                _add(cleaned, force_hash=True)

    return ", ".join(tokens)


def lookup_aladin_book(
    isbn: Optional[str] = None,
    title: Optional[str] = None,
    author: Optional[str] = None,
    ttb_key: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    """알라딘 TTB API로 도서 메타데이터를 조회합니다 (ISBN 우선, 국내서 -> 원서 폴백)."""
    api_key = (ttb_key or os.getenv("ALADIN_TTB_KEY") or "").strip()
    if not api_key:
        return None

    clean_isbn = normalize_isbn(isbn)
    if clean_isbn:
        item_id_type = "ISBN13" if len(clean_isbn) == 13 else "ISBN"
        resp = requests.get(
            ALADIN_LOOKUP_URL,
            params={
                "ttbkey": api_key,
                "itemIdType": item_id_type,
                "ItemId": clean_isbn,
                "output": "js",
                "Version": "20131101",
                "Cover": "Big",
            },
            timeout=10,
        )
        resp.raise_for_status()
        items = resp.json().get("item") or []
        if items:
            return items[0]

    if title:
        search_title = sanitize_title(title)
        for target in ("Book", "Foreign"):
            resp = requests.get(
                ALADIN_SEARCH_URL,
                params={
                    "ttbkey": api_key,
                    "Query": search_title,
                    "QueryType": "Title",
                    "MaxResults": 5,
                    "start": 1,
                    "SearchTarget": target,
                    "output": "js",
                    "Version": "20131101",
                    "Cover": "Big",
                },
                timeout=10,
            )
            resp.raise_for_status()
            items = resp.json().get("item") or []
            if not items:
                continue
            if author:
                author_hint = author.strip().lower().split()[0]
                for candidate in items:
                    if author_hint in (candidate.get("author") or "").lower():
                        return candidate
            return items[0]

    return None


def build_book_payload(
    *,
    title: Optional[str] = None,
    author: Optional[str] = None,
    publisher: Optional[str] = None,
    isbn: Optional[str] = None,
    image_url: Optional[str] = None,
    description: Optional[str] = None,
    category: Optional[str] = None,
    age: str = "5세부터",
    extra_tags: Sequence[str] = (),
    aladin_item: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """수동 인자와 알라딘 응답을 조합해 childbook_items 적재용 레코드를 생성합니다."""
    aladin = aladin_item or {}

    resolved_title = sanitize_title(title or aladin.get("title") or "")
    if not resolved_title:
        raise ValueError("도서 제목을 확인할 수 없습니다 (--title 또는 유효한 --isbn 필요).")

    resolved_author = (author or aladin.get("author") or "").strip() or None
    resolved_publisher = (publisher or aladin.get("publisher") or "").strip() or None
    resolved_isbn = normalize_isbn(isbn or aladin.get("isbn13") or aladin.get("isbn"))
    resolved_image = upgrade_cover_url(image_url or aladin.get("cover"))
    resolved_desc = (description or aladin.get("description") or "").strip() or None
    resolved_category = (category or "").strip() or map_aladin_category(aladin.get("categoryName"))
    resolved_age = age.strip() if age and age.strip() in VALID_AGES else "5세부터"

    return {
        "title": resolved_title,
        "author": resolved_author,
        "publisher": resolved_publisher,
        "isbn": resolved_isbn,
        "image_url": resolved_image,
        "description": resolved_desc,
        "category": resolved_category,
        "age": resolved_age,
        "curation_tag": merge_curation_tags(None, extra_tags=extra_tags),
        "pangyo_callno": None,  # 실소장 확인 전 임의 청구기호 생성 금지
        "is_hidden": False,
    }


def upsert_caldecott_book(
    payload: Dict[str, Any],
    supabase_client: Any = None,
    dry_run: bool = False,
) -> Dict[str, Any]:
    """ISBN 중복을 확인해 기존 도서는 태그를 병합하고, 신규 도서는 삽입합니다."""
    isbn = payload.get("isbn")

    if dry_run:
        return {
            "action": "dry_run",
            "payload": payload,
            "has_cover": bool(payload.get("image_url")),
        }

    if supabase_client is None:
        from core.database import supabase as default_supabase
        supabase_client = default_supabase

    existing_row = None
    if isbn:
        res = (
            supabase_client.table("childbook_items")
            .select("id, title, isbn, curation_tag, image_url, description, category, age")
            .eq("isbn", isbn)
            .limit(1)
            .execute()
        )
        rows = res.data or []
        if rows:
            existing_row = rows[0]

    if existing_row:
        extra = [t.strip() for t in (payload.get("curation_tag") or "").split(",") if t.strip()]
        merged_tag = merge_curation_tags(existing_row.get("curation_tag"), extra_tags=extra)
        update_data: Dict[str, Any] = {
            "curation_tag": merged_tag,
            "is_hidden": False,
        }
        if not existing_row.get("image_url") and payload.get("image_url"):
            update_data["image_url"] = payload["image_url"]
        if not existing_row.get("description") and payload.get("description"):
            update_data["description"] = payload["description"]
        if not existing_row.get("category") and payload.get("category"):
            update_data["category"] = payload["category"]

        updated = (
            supabase_client.table("childbook_items")
            .update(update_data)
            .eq("id", existing_row["id"])
            .execute()
        )
        return {
            "action": "updated",
            "id": existing_row["id"],
            "curation_tag": merged_tag,
            "data": (updated.data or [update_data])[0],
        }

    inserted = supabase_client.table("childbook_items").insert(payload).execute()
    created_row = (inserted.data or [payload])[0]
    return {
        "action": "inserted",
        "id": created_row.get("id"),
        "curation_tag": payload["curation_tag"],
        "data": created_row,
    }


def parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="칼데콧 수상작을 알라딘 API로 조회해 Supabase childbook_items에 추가합니다."
    )
    parser.add_argument("--isbn", help="도서 ISBN13 (또는 ISBN10)")
    parser.add_argument("--title", help="도서 제목 (한국어 번역본 또는 영문 원제)")
    parser.add_argument("--author", help="저자/일러스트레이터명")
    parser.add_argument("--publisher", help="출판사명")
    parser.add_argument("--image-url", help="표지 이미지 URL 수동 지정")
    parser.add_argument("--description", help="도서 줄거리 설명")
    parser.add_argument("--category", help="카테고리 수동 지정 (기본: 알라딘 분류 매핑 또는 그림책)")
    parser.add_argument(
        "--age",
        default="5세부터",
        choices=VALID_AGES,
        help="추천 연령 (기본: 5세부터)",
    )
    parser.add_argument(
        "--extra-tags",
        default="",
        help="추가 샵(#) 테마 태그 (쉼표 구분, 예: '#가족사랑,#상상력')",
    )
    parser.add_argument("--year", type=int, default=2027, help="수상 연도 (로그 표시용, 기본: 2027)")
    parser.add_argument("--no-aladin", action="store_true", help="알라딘 API 조회 생략")
    parser.add_argument("--dry-run", action="store_true", help="DB에 반영하지 않고 적재 예정 JSON만 출력")
    return parser.parse_args(argv)


def main(argv: Optional[Sequence[str]] = None) -> int:
    # backend/.env 로드
    try:
        from core.config import load_env_vars
        load_env_vars()
    except Exception:
        pass

    args = parse_args(argv)
    if not args.isbn and not args.title:
        print("❌ --isbn 또는 --title 중 최소 하나는 입력해야 합니다.", file=sys.stderr)
        return 1

    aladin_item = None
    if not args.no_aladin:
        try:
            aladin_item = lookup_aladin_book(
                isbn=args.isbn,
                title=args.title,
                author=args.author,
            )
            if aladin_item:
                print(f"✅ 알라딘 조회 성공: {aladin_item.get('title')} (ISBN13={aladin_item.get('isbn13')})")
            else:
                print("⚠️ 알라딘 조회 결과가 없어 입력된 인자 기준으로 진행합니다.")
        except Exception as e:
            print(f"⚠️ 알라딘 API 조회 실패 ({e}) -> 입력된 인자 기준으로 진행합니다.")

    extra_tags = [t.strip() for t in args.extra_tags.split(",") if t.strip()]
    payload = build_book_payload(
        title=args.title,
        author=args.author,
        publisher=args.publisher,
        isbn=args.isbn,
        image_url=args.image_url,
        description=args.description,
        category=args.category,
        age=args.age,
        extra_tags=extra_tags,
        aladin_item=aladin_item,
    )

    if not payload.get("image_url"):
        print(
            "⚠️ 주의: 유효한 표지 이미지(image_url)가 없습니다. "
            "홈/칼데콧 페이지 Visual First 정책상 표지가 없으면 노출되지 않으니 --image-url을 확인해 주세요."
        )

    result = upsert_caldecott_book(payload, dry_run=args.dry_run)
    print(f"\n🏆 [{args.year} 칼데콧 수상작 처리 결과] action={result['action']}")
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

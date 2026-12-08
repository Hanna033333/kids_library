#!/usr/bin/env python3
"""
기존 12개 공공도서관의 중복 청구기호(권차 잘림 충돌)에 대해
정보나루 itemSrch API로 vol(권차) 및 copy_code(복본)를 일괄 복구하는 스크립트.

- 멱등성 체크포인트 지원: 실행 시 이전 체크포인트를 자동 로드하여 이어받습니다.
- 로컬 IP(일 500건 제한) 환경에서는 [outOflimit] 감지 시 체크포인트 저장 후 안전 중단됩니다.
- AWS 상용 서버(정보나루 허용 IP 등록)에서는 1회 실행으로 전체 잔여 건을 완료할 수 있습니다.

사용법:
  python3 backend/scripts/data/recover_12libs_vol.py
  python3 backend/scripts/data/recover_12libs_vol.py --limit 450
"""
import argparse
import asyncio
import json
import os
import re
import time
from collections import Counter, defaultdict
from pathlib import Path

import aiohttp
from dotenv import load_dotenv
from supabase import create_client

BACKEND_DIR = Path(__file__).resolve().parents[2]
load_dotenv(BACKEND_DIR / ".env")

SUPABASE_URL = os.environ["SUPABASE_URL"]
SUPABASE_KEY = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
DATA4LIBRARY_KEY = os.environ["DATA4LIBRARY_KEY"]

sb = create_client(SUPABASE_URL, SUPABASE_KEY)

LIBRARY_CODE_MAP = {
    "광주광역시립무등도서관": "124003",
    "부산광역시 강서기적의도서관": "126156",
    "서울특별시교육청서울시립어린이도서관": "111017",
    "손기정 어린이도서관": "111498",
    "송파어린이도서관": "111117",
    "수원시립호매실도서관": "141552",
    "수지도서관": "141079",
    "아이꿈 작은도서관": "726304",
    "울산도서관": "131080",
    "평택시립장당도서관": "141513",
    "하남시 위례도서관": "141636",
    "한밭도서관": "125003",
}

DEFAULT_CHECKPOINT = Path("/tmp/recover_12libs_vol_checkpoint.json")


class QuotaError(Exception):
    pass


async def fetch_vol_and_copy(
    session: aiohttp.ClientSession,
    sem: asyncio.Semaphore,
    lib_code: str,
    isbn: str,
):
    url = "http://data4library.kr/api/itemSrch"
    params = {
        "authKey": DATA4LIBRARY_KEY,
        "libCode": lib_code,
        "type": "ALL",
        "isbn13": isbn,
        "format": "json",
    }
    async with sem:
        try:
            async with session.get(
                url,
                params=params,
                timeout=aiohttp.ClientTimeout(total=10),
                allow_redirects=False,
            ) as resp:
                if resp.status != 200:
                    return None
                data = await resp.json()
                err_code = data.get("response", {}).get("errCode")
                if err_code:
                    raise QuotaError(
                        f"[{err_code}] {data.get('response', {}).get('error', '')}"
                    )
                docs = data.get("response", {}).get("docs", [])
                if not docs:
                    return None
                doc = docs[0].get("doc", {})
                doc_vol = str(doc.get("vol", "") or "").strip().lstrip("-")
                call_numbers = doc.get("callNumbers") or []
                best_vol = doc_vol
                best_copy = ""
                for cn_wrap in call_numbers:
                    cn = (
                        cn_wrap.get("callNumber", cn_wrap)
                        if isinstance(cn_wrap, dict)
                        else {}
                    )
                    if not isinstance(cn, dict):
                        continue
                    v = str(cn.get("vol", "") or "").strip().lstrip("-")
                    c = str(cn.get("copy_code", "") or "").strip().lstrip("=")
                    if v and not best_vol:
                        best_vol = v
                    if c and not best_copy:
                        best_copy = c
                return (best_vol, best_copy)
        except QuotaError:
            raise
        except Exception:
            return None


def safe_update_callno(book_id: int, lib_name: str, new_callno: str) -> bool:
    global sb
    for attempt in range(3):
        try:
            sb.table("book_library_info").update({"callno": new_callno}).eq(
                "book_id", book_id
            ).eq("library_name", lib_name).execute()
            return True
        except Exception as e:
            if attempt == 2:
                print(f"  ⚠️ DB 업데이트 실패 [{lib_name} / {book_id}]: {e}")
                return False
            time.sleep(1.0)
            sb = create_client(SUPABASE_URL, SUPABASE_KEY)
    return False


async def main(limit: int, checkpoint_path: Path):
    # 1. childbook_items ISBN 매핑 로드
    isbn_map = {}
    offset = 0
    while True:
        res = (
            sb.table("childbook_items")
            .select("id, isbn")
            .range(offset, offset + 999)
            .execute()
        )
        if not res.data:
            break
        for r in res.data:
            isbn = re.sub(r"[^0-9]", "", str(r.get("isbn") or ""))
            if len(isbn) == 13:
                isbn_map[r["id"]] = isbn
        if len(res.data) < 1000:
            break
        offset += 1000

    # 2. book_library_info 전체 로드 (판교 제외 12개 도서관)
    all_rows = []
    offset = 0
    while True:
        res = (
            sb.table("book_library_info")
            .select("book_id, library_name, callno")
            .range(offset, offset + 999)
            .execute()
        )
        if not res.data:
            break
        all_rows.extend(res.data)
        if len(res.data) < 1000:
            break
        offset += 1000

    by_lib = defaultdict(list)
    for r in all_rows:
        lname = r.get("library_name")
        c = (r.get("callno") or "").strip()
        if lname in LIBRARY_CODE_MAP and c and c != "없음":
            by_lib[lname].append((r["book_id"], c))

    # 중복 청구기호에 해당하는 레코드 중 권차(- 2개 이상)가 없는 항목 타겟팅
    targets = []
    for lname, items in by_lib.items():
        cnts = Counter(c for _, c in items)
        dup_callnos = {c for c, n in cnts.items() if n >= 2}
        for bid, c in items:
            if c in dup_callnos and c.count("-") < 2 and bid in isbn_map:
                targets.append(
                    {
                        "lib_name": lname,
                        "lib_code": LIBRARY_CODE_MAP[lname],
                        "book_id": bid,
                        "isbn": isbn_map[bid],
                        "old_callno": c,
                    }
                )

    print(f"총 12개 도서관 중복 청구기호 잔여 대상: {len(targets)}건")

    done_map = {}
    if checkpoint_path.exists():
        with open(checkpoint_path, "r", encoding="utf-8") as f:
            done_map = json.load(f)
        print(f"체크포인트 로드: {len(done_map)}건 처리 기록 있음")

    remaining = [
        t for t in targets if f"{t['lib_code']}:{t['book_id']}" not in done_map
    ]
    if limit > 0:
        remaining = remaining[:limit]
    print(f"이번 실행 조회 대상: {len(remaining)}건")

    if not remaining:
        print("✅ 추가 처리할 대상이 없습니다.")
        return

    sem = asyncio.Semaphore(15)
    updated_total = 0
    no_vol_total = 0
    lib_updated = Counter()

    async with aiohttp.ClientSession() as session:
        batch_size = 50
        for i in range(0, len(remaining), batch_size):
            batch = remaining[i : i + batch_size]
            tasks = [
                fetch_vol_and_copy(session, sem, t["lib_code"], t["isbn"])
                for t in batch
            ]
            try:
                results = await asyncio.gather(*tasks)
            except QuotaError as qe:
                print(f"🚨 정보나루 API 한도 초과 감지: {qe}")
                break

            for t, res in zip(batch, results):
                key = f"{t['lib_code']}:{t['book_id']}"
                old_c = t["old_callno"]
                if res:
                    vol_code, copy_code = res
                    new_c = old_c
                    if vol_code and not new_c.endswith(f"-{vol_code}"):
                        new_c = f"{new_c}-{vol_code}"
                    if copy_code and f"={copy_code}" not in new_c:
                        new_c = f"{new_c}={copy_code}"

                    if new_c != old_c:
                        if safe_update_callno(t["book_id"], t["lib_name"], new_c):
                            done_map[key] = {
                                "status": "updated",
                                "old": old_c,
                                "new": new_c,
                            }
                            updated_total += 1
                            lib_updated[t["lib_name"]] += 1
                    else:
                        done_map[key] = {"status": "no_vol"}
                        no_vol_total += 1
                else:
                    done_map[key] = {"status": "not_found"}
                    no_vol_total += 1

            with open(checkpoint_path, "w", encoding="utf-8") as f:
                json.dump(done_map, f, ensure_ascii=False)

            done_cnt = min(i + batch_size, len(remaining))
            if done_cnt % 200 == 0 or done_cnt == len(remaining):
                print(
                    f"진행: {done_cnt}/{len(remaining)} | 권차 복구: {updated_total} | API vol 없음: {no_vol_total}"
                )

    print("\n=== 실행 완료 요약 ===")
    print(f"총 권차/복본 복구: {updated_total}건 / API vol 미제공: {no_vol_total}건")
    for lname, cnt in lib_updated.most_common():
        print(f"  - {lname}: +{cnt}건")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="12개 도서관 청구기호 권차 복구")
    parser.add_argument(
        "--limit",
        type=int,
        default=0,
        help="이번 실행 최대 조회 건수 (0이면 무제한, 로컬은 450 권장)",
    )
    parser.add_argument(
        "--checkpoint",
        type=Path,
        default=DEFAULT_CHECKPOINT,
        help="체크포인트 JSON 경로",
    )
    args = parser.parse_args()
    asyncio.run(main(limit=args.limit, checkpoint_path=args.checkpoint))

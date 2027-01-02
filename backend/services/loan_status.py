"""도서 대출 정보 조회 서비스 (병렬 처리)"""
import asyncio
import re
import aiohttp
from typing import List, Dict, Optional
from datetime import datetime, timedelta
import logging
from core.config import DATA4LIBRARY_KEY
from services.alert_notifier import report_external_api_failure, report_external_api_success

logger = logging.getLogger(__name__)

# 쿨다운 방지를 위한 마지막 경고 전송 시각
LAST_WARNING_SENT_AT: Optional[datetime] = None
WARNING_LOCK: Optional[asyncio.Lock] = None

def get_warning_lock() -> asyncio.Lock:
    global WARNING_LOCK
    if WARNING_LOCK is None:
        WARNING_LOCK = asyncio.Lock()
    return WARNING_LOCK


# 인메모리 캐시 (소장 10분 TTL / 미소장 24시간 TTL — 전국 개방 시 정보나루 API 호출량 절감)
LOAN_CACHE: Dict[str, tuple[Dict, datetime]] = {}
CACHE_TTL = timedelta(minutes=10)
NOT_HELD_CACHE_TTL = timedelta(hours=24)
LAST_GC_RUN_AT: datetime = datetime.now()

# On-Demand 청구기호 메모리 캐시 (성공 시 24시간 TTL / 미제공 시 30분 TTL — 신간·사후 반영 자동 복구)
CALLNO_CACHE: Dict[str, tuple[Optional[str], datetime]] = {}
CALLNO_CACHE_TTL = timedelta(hours=24)
CALLNO_EMPTY_CACHE_TTL = timedelta(minutes=30)

# ISBN-13 검증 정규식 (하이픈/공백 제거 후 숫자 13자리)
_ISBN13_RE = re.compile(r"^\d{13}$")

# 정보나루 입력값 오류 코드 (외부 API 장애가 아니므로 장애 알림 대상에서 제외)
_DATA4LIBRARY_INPUT_ERR_CODES = frozenset({
    "isbnLengthErr",
    "isbnErr",
})


def normalize_isbn13(isbn: Optional[str]) -> Optional[str]:
    """정보나루 API용 ISBN-13 정규화 및 검증 (하이픈/공백 제거 후 숫자 13자리만 허용)."""
    if not isbn:
        return None
    cleaned = re.sub(r"[-\s]", "", str(isbn))
    if _ISBN13_RE.fullmatch(cleaned):
        return cleaned
    return None


# 도서관 코드 매핑 (전국 대표 도서관 - ㄱㄴㄷ 순)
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
    "판교도서관": "141231",
    "평택시립장당도서관": "141513",
    "하남시 위례도서관": "141636",
    "한밭도서관": "125003"
}

# 기본 도서관 코드
PANGYO_LIB_CODE = "141231"

# 전역 세마포어 (Lazy Init)
GLOBAL_SEMAPHORE: Optional[asyncio.Semaphore] = None

def get_semaphore() -> asyncio.Semaphore:
    """전역 세마포어 반환 (없으면 생성)"""
    global GLOBAL_SEMAPHORE
    if GLOBAL_SEMAPHORE is None:
        # 1페이지(24권) 분량을 1라운드에 동시 병렬 처리할 수 있도록 25로 설정
        GLOBAL_SEMAPHORE = asyncio.Semaphore(25)
    return GLOBAL_SEMAPHORE


def _ttl_for_loan(data: Dict) -> timedelta:
    return NOT_HELD_CACHE_TTL if data.get("status") == "미소장" else CACHE_TTL


def _ttl_for_callno(callno: Optional[str]) -> timedelta:
    return CALLNO_CACHE_TTL if callno else CALLNO_EMPTY_CACHE_TTL


def clean_expired_cache():
    """만료된 대출/청구기호 캐시 항목을 메모리에서 제거합니다. (가비지 컬렉션)"""
    global LAST_GC_RUN_AT
    now = datetime.now()
    if now - LAST_GC_RUN_AT < timedelta(minutes=3):
        return

    LAST_GC_RUN_AT = now
    expired_keys = [
        key for key, (data, timestamp) in LOAN_CACHE.items()
        if now - timestamp >= _ttl_for_loan(data)
    ]
    for key in expired_keys:
        LOAN_CACHE.pop(key, None)

    expired_callno = [
        key for key, (val, timestamp) in CALLNO_CACHE.items()
        if now - timestamp >= _ttl_for_callno(val)
    ]
    for key in expired_callno:
        CALLNO_CACHE.pop(key, None)

    if expired_keys or expired_callno:
        logger.info(f"🧹 Cleaned {len(expired_keys)} loan & {len(expired_callno)} callno cache items")


def get_cached_loan(lib_code: str, isbn: str) -> Optional[Dict]:
    """캐시에서 도서관별 대출 정보 조회"""
    cache_key = f"{lib_code}:{isbn}"
    if cache_key in LOAN_CACHE:
        data, timestamp = LOAN_CACHE[cache_key]
        if datetime.now() - timestamp < _ttl_for_loan(data):
            return data
    return None


def set_cached_loan(lib_code: str, isbn: str, data: Dict):
    """캐시에 도서관별 대출 정보 저장"""
    cache_key = f"{lib_code}:{isbn}"
    LOAN_CACHE[cache_key] = (data, datetime.now())


async def fetch_callno_on_demand(
    isbn: str,
    lib_code: str,
    title: Optional[str] = None,
    library_name: Optional[str] = None,
    library_homepage: Optional[str] = None,
) -> Optional[str]:
    """
    정보나루 itemSrch API + 주요 도서관 웹 통합검색 하이브리드 폴백을 통해
    단건 도서의 실물 서가 청구기호를 On-Demand 조회합니다.
    - 성공 시 24시간 메모리 캐싱 (호출부에서 Supabase book_library_info 영구 적재)
    - 정상 조회 후 미제공(None) 시 30분 단기 캐싱
    - 일시적 API 오류/한도초과(errCode) 발생 시에는 None을 캐싱하지 않아 즉시 복구 보장
    """
    clean_isbn = normalize_isbn13(isbn)
    if not clean_isbn or not lib_code:
        return None

    cache_key = f"{lib_code}:{clean_isbn}"
    if cache_key in CALLNO_CACHE:
        cached_val, ts = CALLNO_CACHE[cache_key]
        if datetime.now() - ts < _ttl_for_callno(cached_val):
            return cached_val

    callno_result: Optional[str] = None
    had_api_error = False

    if DATA4LIBRARY_KEY:
        url = "http://data4library.kr/api/itemSrch"
        params = {
            "authKey": DATA4LIBRARY_KEY,
            "libCode": lib_code,
            "type": "ALL",
            "isbn13": clean_isbn,
            "format": "json",
        }
        try:
            timeout = aiohttp.ClientTimeout(total=6)
            async with aiohttp.ClientSession(timeout=timeout) as session:
                async with session.get(url, params=params, allow_redirects=False) as response:
                    if response.status != 200:
                        had_api_error = True
                    else:
                        data = await response.json()
                        response_body = data.get("response", {})
                        if response_body.get("errCode") or response_body.get("error"):
                            logger.warning(
                                f"Data4Library itemSrch error ({lib_code}, {clean_isbn}): {response_body}"
                            )
                            had_api_error = True
                        else:
                            docs = response_body.get("docs", [])
                            if docs:
                                doc = docs[0].get("doc", {})
                                doc_class_no = str(doc.get("class_no", "") or "").strip()
                                doc_vol = str(doc.get("vol", "") or "").strip().lstrip("-")
                                call_numbers = doc.get("callNumbers") or []

                                candidates = []
                                for idx, cn_wrap in enumerate(call_numbers):
                                    cn = cn_wrap.get("callNumber", cn_wrap) if isinstance(cn_wrap, dict) else {}
                                    if not isinstance(cn, dict):
                                        continue
                                    class_no = str(cn.get("class_no", "") or doc_class_no).strip()
                                    book_code = str(cn.get("book_code", "") or "").strip()
                                    direct_callno = str(cn.get("call_no", "") or cn.get("callno", "") or "").strip()
                                    if not class_no and not direct_callno:
                                        continue

                                    shelf_loc = str(cn.get("shelf_loc_name", "") or "").strip()
                                    shelf_name = str(cn.get("separate_shelf_name", "") or "").strip()
                                    shelf_code = str(cn.get("separate_shelf_code", "") or "").strip()
                                    # 별치기호가 짧은 기호(예: '그', '아', '유')면 name 우선, 긴 설명문(예: '엄마와어린이(별치 JM)')이면 code 사용
                                    if shelf_name and len(shelf_name) <= 4:
                                        separate_shelf = shelf_name
                                    else:
                                        separate_shelf = shelf_code or shelf_name
                                    # 내부 영문 접두어(E그, E아, E유 등) 정제
                                    separate_shelf = re.sub(r"^E([가-힣])", r"\1", separate_shelf)

                                    copy_code = str(cn.get("copy_code", "") or "").strip().lstrip("=")
                                    vol_code = str(cn.get("vol", "") or doc_vol).strip().lstrip("-")

                                    if class_no:
                                        base = f"{class_no}-{book_code}" if book_code else class_no
                                        if vol_code and base and not base.endswith(f"-{vol_code}"):
                                            base = f"{base}-{vol_code}"
                                        if copy_code and f"={copy_code}" not in base:
                                            base = f"{base}={copy_code}"
                                        assembled = f"{separate_shelf} {base}".strip() if separate_shelf else base
                                    else:
                                        assembled = direct_callno

                                    # 우선순위 점수: 어린이/유아 열람실 우선, 보존서고/북키트/데스크 후순위, book_code/copy_code 보유 가산
                                    score = 0
                                    if any(k in shelf_loc for k in ("어린이", "유아", "아동", "그림책")):
                                        score += 4
                                    if any(k in shelf_loc for k in ("보존", "북키트", "폐기", "데스크", "상호대차", "이동")):
                                        score -= 3
                                    if book_code:
                                        score += 2
                                    if copy_code:
                                        score += 1
                                    candidates.append((score, -idx, assembled))

                                if candidates:
                                    candidates.sort(reverse=True)
                                    callno_result = candidates[0][2]
        except Exception as e:
            logger.debug(f"On-demand itemSrch failed ({lib_code}, {clean_isbn}): {e}")
            had_api_error = True
    else:
        had_api_error = True

    # 2단계 하이브리드 폴백: 정보나루 itemSrch에서 청구기호가 비어 있거나 API 오류 시 도서관 웹 통합검색 조회
    if not callno_result and library_homepage:
        from services.web_callno_fallback import fetch_callno_from_library_web

        callno_result = await fetch_callno_from_library_web(
            isbn=clean_isbn,
            library_homepage=library_homepage,
            title=title,
            library_name=library_name,
        )

    # 성공 결과는 24시간 캐싱, 정상 응답 후 미제공(None)은 30분 캐싱 (일시 API 에러 시에는 None 캐싱 금지)
    if callno_result is not None or not had_api_error:
        CALLNO_CACHE[cache_key] = (callno_result, datetime.now())

    return callno_result


async def fetch_loan_status_single(
    session: aiohttp.ClientSession, 
    isbn: str,
    lib_code: str = PANGYO_LIB_CODE
) -> Dict:
    """
    단일 책의 특정 도서관 대출 정보 조회 (비동기)
    
    Args:
        session: aiohttp 세션
        isbn: ISBN 번호
        lib_code: 도서관 기관 코드
        
    Returns:
        대출 정보 딕셔너리
    """
    # ISBN-13 형식(숫자 13자리) 사전 검증 — 10자리/세트 코드 등 비정상 ISBN은 API 호출 없이 미소장 처리
    clean_isbn = normalize_isbn13(isbn)
    if not clean_isbn:
        return {
            "available": None,
            "status": "미소장",
            "updated_at": datetime.now().isoformat()
        }

    # 캐시 확인
    cached = get_cached_loan(lib_code, clean_isbn)
    if cached:
        return cached
    
    # bookExist API 호출 (실시간 대출 가능 여부)
    url = "http://data4library.kr/api/bookExist"
    params = {
        "authKey": DATA4LIBRARY_KEY,
        "libCode": lib_code,
        "isbn13": clean_isbn,
        "format": "json"
    }
    
    try:
        async with session.get(url, params=params, timeout=aiohttp.ClientTimeout(total=15), allow_redirects=False) as response:
            # 302 리다이렉트 = 정보나루 API 점검/한도초과 상태
            if response.status in (301, 302, 303, 307, 308):
                asyncio.create_task(report_external_api_failure("data4library", f"HTTP_{response.status}"))
                result = {
                    "available": None,
                    "status": "확인중",
                    "updated_at": datetime.now().isoformat()
                }
                return result
            
            try:
                data = await response.json()
            except Exception:
                # JSON 파싱 실패 (HTML 응답 등)
                asyncio.create_task(report_external_api_failure("data4library", "invalid_json"))
                return {
                    "available": None,
                    "status": "확인중",
                    "updated_at": datetime.now().isoformat()
                }
            
            # 정보나루 에러 응답(outOflimit 등) 감지: 미소장으로 오판/24시간 캐싱하지 않도록 방어
            response_body = data.get("response", {})
            if response_body.get("errCode") or response_body.get("error"):
                err_code = str(response_body.get("errCode") or response_body.get("error") or "api_error").strip()
                if err_code in _DATA4LIBRARY_INPUT_ERR_CODES:
                    # ISBN 형식 오류 등 클라이언트 입력 오류는 외부 API 장애가 아니므로 알림 제외 및 미소장 캐싱
                    logger.warning(f"Data4Library bookExist input error ({lib_code}, {clean_isbn}): {response_body}")
                    result = {
                        "available": None,
                        "status": "미소장",
                        "updated_at": datetime.now().isoformat()
                    }
                    set_cached_loan(lib_code, clean_isbn, result)
                    return result

                logger.warning(f"Data4Library bookExist error ({lib_code}, {clean_isbn}): {response_body}")
                asyncio.create_task(report_external_api_failure("data4library", err_code[:40]))
                return {
                    "available": None,
                    "status": "확인중",
                    "updated_at": datetime.now().isoformat()
                }

            # 정상 응답 시 연속 실패 카운터 초기화
            report_external_api_success("data4library")

            # 응답 파싱
            result_data = response_body.get("result", {})
            has_book = result_data.get("hasBook", "N")
            loan_available = result_data.get("loanAvailable", "N")
            
            if has_book == "Y":
                result = {
                    "available": loan_available == "Y",
                    "status": "대출가능" if loan_available == "Y" else "대출중",
                    "updated_at": datetime.now().isoformat()
                }
            else:
                result = {
                    "available": None,
                    "status": "미소장",
                    "updated_at": datetime.now().isoformat()
                }
            
            # 캐시 저장
            set_cached_loan(lib_code, clean_isbn, result)
            return result
            
    except asyncio.TimeoutError:
        asyncio.create_task(report_external_api_failure("data4library", "timeout"))
        return {
            "available": None,
            "status": "확인중",
            "updated_at": datetime.now().isoformat()
        }
    except Exception as e:
        asyncio.create_task(report_external_api_failure("data4library", type(e).__name__))
        return {
            "available": None,
            "status": "확인중",
            "error": str(e),
            "updated_at": datetime.now().isoformat()
        }


async def fetch_loan_status_batch(
    books: List[Dict],
    library_name: Optional[str] = None,
    lib_code: Optional[str] = None,
) -> Dict[int, Dict]:
    """
    여러 책의 특정 도서관 대출 정보를 병렬로 조회
    
    Args:
        books: 책 리스트 (각 책은 id, isbn 필드 필요)
        library_name: 조회 대상 도서관 명칭 (기본: 판교도서관)
        lib_code: 정보나루 6자리 도서관 코드 (제공 시 최우선 사용)
        
    Returns:
        {book_id: loan_info} 형태의 딕셔너리
    """
    # 주기적인 캐시 GC 실행
    clean_expired_cache()
    
    if not DATA4LIBRARY_KEY:
        # API 키가 없으면 빈 결과 반환
        return {}
    
    # 도서관 코드 확인 (lib_code -> 전국 레지스트리 -> 기존 13개 맵 -> 판교 기본값)
    resolved_code = lib_code
    if not resolved_code and library_name:
        from services.library_registry import find_library
        found = find_library(library_name=library_name)
        if found:
            resolved_code = found.get("code")
        elif library_name in LIBRARY_CODE_MAP:
            resolved_code = LIBRARY_CODE_MAP[library_name]
    lib_code = resolved_code or PANGYO_LIB_CODE
    
    # 유효한 ISBN-13(숫자 13자리)을 가진 책만 필터링 (10자리/세트 코드 등 비정상 ISBN은 API 호출 제외)
    books_with_isbn = []
    for book in books:
        clean_isbn = normalize_isbn13(book.get('isbn'))
        if clean_isbn:
            books_with_isbn.append((book, clean_isbn))
    
    if not books_with_isbn:
        return {
            book['id']: {
                "available": None,
                "status": "미소장",
                "updated_at": datetime.now().isoformat()
            }
            for book in books
        }
    
    # 병렬 조회 (전역 세마포어로 동시 요청 제한)
    semaphore = get_semaphore()

    async def fetch_with_sem(session, isbn):
        async with semaphore:
            return await fetch_loan_status_single(session, isbn, lib_code)

    # 타임아웃 설정을 포함한 세션
    timeout = aiohttp.ClientTimeout(total=20)
    async with aiohttp.ClientSession(timeout=timeout) as session:
        tasks = [
            fetch_with_sem(session, clean_isbn)
            for _book, clean_isbn in books_with_isbn
        ]
        
        # 모든 요청 실행
        results = await asyncio.gather(*tasks, return_exceptions=True)
        
    # 결과 매핑
    loan_info = {}
    
    # 1. 유효한 ISBN-13이 있는 책들의 결과 매핑
    for (book, _clean_isbn), result in zip(books_with_isbn, results):
        if not isinstance(result, Exception):
            loan_info[book['id']] = result
        else:
            loan_info[book['id']] = {
                "available": None,
                "status": "확인중",
                "error": str(result),
                "updated_at": datetime.now().isoformat()
            }
            
    # 2. ISBN이 없거나 비정상 형식(비-ISBN13)인 책 처리
    for book in books:
        if book['id'] not in loan_info:
            loan_info[book['id']] = {
                "available": None,
                "status": "미소장",
                "updated_at": datetime.now().isoformat()
            }
    
    # 3. 전체 도서 '확인중' (API 장애/차단) 감지 및 텔레그램 알림 발송
    if len(books_with_isbn) >= 5:
        all_failed = all(
            loan_info[book['id']].get("status") == "확인중"
            for book, _clean_isbn in books_with_isbn
        )
        if all_failed:
            asyncio.create_task(
                report_external_api_failure(
                    "data4library",
                    f"batch_all_failed({len(books_with_isbn)})",
                    threshold=1,
                )
            )
    
    return loan_info

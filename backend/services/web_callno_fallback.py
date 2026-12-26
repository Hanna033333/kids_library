"""
도서관 웹 통합검색 하이브리드 폴백 (On-Demand 청구기호 보조 수집기)

정보나루 itemSrch API에서 소장 도서의 세부 청구기호(callNumbers)가 누락되거나
일시 장애/한도 초과가 발생했을 때, 주요 공공도서관 표준 웹 통합검색에서
ISBN 13자리 1:1 일치 도서의 실물 청구기호를 추출합니다.

지원 표준 솔루션:
1. WhaleSoft v1 (서울시교육청 산하 23개 도서관 `*.sen.go.kr` 등):
   `/{ctx}/intro/search/index.do?search_type=L_ISBN&search_text={isbn13}`
2. WhaleSoft v2 (대구통합도서관 `library.daegu.go.kr`, 경북/경남/강원/전북교육청 등):
   `/{ctx}/intro/search/index.do?menu_idx={menu_idx}&booktype=BOOKANDNONBOOK&isbn={isbn13}`
3. Ecomedia / K.LAS (`plusSearchResultList.do` 기반 지자체 도서관 — 성남/판교, 용인/수지, 송파, 평택 등):
   도서관 홈페이지 검색 폼 메타데이터 자동 탐색 + 도서 블록 내 ISBN 13자리 1:1 검증 후 청구기호 추출
"""
import html
import logging
import re
from datetime import datetime, timedelta
from typing import Dict, List, Optional, Tuple
from urllib.parse import urljoin, urlparse

import aiohttp

logger = logging.getLogger(__name__)

# 도서관별 웹 검색 엔드포인트 탐색 캐시 (24시간 TTL)
WEB_ENDPOINT_CACHE: Dict[str, Tuple[Optional[Dict], datetime]] = {}
WEB_ENDPOINT_TTL = timedelta(hours=24)

_DEFAULT_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
    ),
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
}

# 유효한 실물 청구기호 판별 정규식:
# 선택적 별치기호(예: '유', '유아', '그', '아동', 'J') + KDC 분류번호(예: '813.8', '808.91') + '-' + 저자/도서기호(자모 ㄱ-ㅎ 포함)
_VALID_CALLNO_RE = re.compile(
    r"^(?:[가-힣ㄱ-ㅎㅏ-ㅣA-Za-z]{1,6}\s*)?\d{1,3}(?:\.\d+)?-[가-힣ㄱ-ㅎㅏ-ㅣA-Za-z0-9.=-]+$"
)

# 텍스트 덩어리 내에서 청구기호 토큰만 발췌하기 위한 정규식
_EXTRACT_CALLNO_TOKEN_RE = re.compile(
    r"((?:[가-힣ㄱ-ㅎㅏ-ㅣA-Za-z]{1,4}\s*)?\d{1,3}(?:\.\d+)?-[가-힣ㄱ-ㅎㅏ-ㅣA-Za-z0-9]+(?:-[0-9A-Za-z가-힣ㄱ-ㅎ]+)?(?:=[0-9A-Za-z]+)?)"
)


def clean_and_validate_callno(raw: str) -> Optional[str]:
    """HTML에서 추출한 원시 청구기호 문자열을 정제하고 유효한 청구기호 형식인지 검증합니다."""
    if not raw:
        return None

    text = html.unescape(raw)
    text = re.sub(r"<[^>]+>", " ", text)
    # 위치출력/인쇄/청구기호출력 등 후행 UI 버튼 텍스트 제거
    text = re.split(
        r"위치출력|청구기호출력|소장위치|서가위치|알림톡|SMS|인쇄|대출가능|대출중|\|",
        text,
    )[0]
    text = re.sub(r"\s+", " ", text).strip().strip(":：/,-")
    if not text or text in ("없음", "미제공"):
        return None

    # 내부 영문 접두어(예: E그 -> 그, E유 -> 유) 정제
    text = re.sub(r"^E([가-힣])", r"\1", text)

    if _VALID_CALLNO_RE.match(text):
        return text

    m = _EXTRACT_CALLNO_TOKEN_RE.search(text)
    if m:
        candidate = re.sub(r"^E([가-힣])", r"\1", m.group(1).strip())
        if _VALID_CALLNO_RE.match(candidate):
            return candidate

    return None


def _score_candidate(callno: str, context_text: str = "") -> int:
    """여러 소장본이 있을 때 어린이/유아 자료실 우선, 보존서고/북키트 후순위로 점수를 부여합니다."""
    score = 0
    if any(k in context_text for k in ("어린이", "유아", "아동", "그림책", "책누리")):
        score += 4
    if any(k in context_text for k in ("보존", "북키트", "폐기", "상호대차", "데스크", "이동")):
        score -= 3
    # 복본기호(=2 등) 없는 기본 청구기호를 미세 우대하되, 복본만 있으면 그대로 허용
    if "=" not in callno:
        score += 1
    return score


def parse_whalesoft_html(page_html: str) -> Optional[str]:
    """WhaleSoft 계열 도서관 검색 결과 HTML에서 최적 청구기호를 추출합니다."""
    if not page_html or "청구기호" not in page_html:
        return None

    candidates: List[Tuple[int, int, str]] = []

    # 1) <dl> 또는 <div class="box"> 단위로 문맥(자료실명 포함)과 함께 추출
    blocks = re.findall(r"<dl[^>]*>.*?</dl>", page_html, re.S | re.I)
    if not blocks:
        blocks = [page_html]

    idx = 0
    for block in blocks:
        if "청구기호" not in block:
            continue
        plain_block = re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", block)))
        for m in re.finditer(
            r"청구기호\s*(?:</[^>]+>\s*)*[:：]\s*([^<\r\n]+)",
            block,
            re.I,
        ):
            cleaned = clean_and_validate_callno(m.group(1))
            if cleaned:
                candidates.append((_score_candidate(cleaned, plain_block), -idx, cleaned))
                idx += 1

    # 2) 태그 분리형(<font>청구기호</font> : 유 808.9-...) 폴백 추출
    if not candidates:
        plain_page = re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " | ", page_html)))
        for m in re.finditer(r"청구기호\s*(?:\|\s*)*[:：]\s*(?:\|\s*)*([^|\r\n]+)", plain_page):
            cleaned = clean_and_validate_callno(m.group(1))
            if cleaned:
                ctx_window = plain_page[max(0, m.start() - 120) : m.end() + 160]
                candidates.append((_score_candidate(cleaned, ctx_window), -idx, cleaned))
                idx += 1

    if not candidates:
        return None

    candidates.sort(reverse=True)
    return candidates[0][2]


def parse_ecomedia_html(
    page_html: str,
    isbn: str,
    library_name: Optional[str] = None,
) -> Optional[str]:
    """
    Ecomedia(plusSearchResultList.do) 검색 결과 HTML에서
    반드시 ISBN 13자리가 일치하는 도서 항목의 청구기호만 추출합니다.
    """
    if not page_html or not isbn or isbn not in page_html:
        return None

    # 각 검색 결과 아이템(<li>...</li>) 분리
    li_blocks = re.findall(r"<li\b[^>]*>.*?</li>", page_html, re.S | re.I)
    target_blocks = [b for b in li_blocks if isbn in b]
    if not target_blocks:
        # <li> 바깥 <div class="bookArea"> 구조 대비
        div_blocks = re.findall(
            r'<div\b[^>]*class="[^"]*bookArea[^"]*"[^>]*>.*?<!--\s*//?소장정보\s*-->',
            page_html,
            re.S | re.I,
        )
        target_blocks = [b for b in div_blocks if isbn in b]

    short_lib = ""
    if library_name:
        # 예: "평택시립장당도서관" -> "장당", "수지도서관" -> "수지"
        short_lib = re.sub(r"^.*?(?:시립|구립|군립|교육청)", "", library_name)
        short_lib = re.sub(r"(?:어린이)?도서관$", "", short_lib).strip()

    candidates: List[Tuple[int, int, str]] = []
    idx = 0

    for block in target_blocks:
        plain = re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", block)))

        # 다른 분관 도서 배제 보정 (해당 분관 키워드가 블록 내에 있으면 가산점)
        branch_bonus = 3 if (short_lib and len(short_lib) >= 2 and short_lib in plain) else 0

        # Layout A: "청구기호 : 그 813.8-ㄱ534가=3" 명시형
        for m in re.finditer(r"청구기호\s*[:：]\s*([^\r\n<|]+)", plain):
            cleaned = clean_and_validate_callno(m.group(1))
            if cleaned:
                score = _score_candidate(cleaned, plain) + branch_bonus
                candidates.append((score, -idx, cleaned))
                idx += 1

        # Layout B: ".info02" 내부 마지막 <p> 또는 <span>에 청구기호만 단독 표기되는 형태 (수지, 송파 등)
        info02_match = re.search(
            r'class="[^"]*info02[^"]*"[^>]*>(.*?)</div>\s*(?:</div>)?\s*<div[^>]*class="[^"]*info03',
            block,
            re.S | re.I,
        )
        if info02_match:
            cells = re.findall(r"<(?:p|span)[^>]*>(.*?)</(?:p|span)>", info02_match.group(1), re.S | re.I)
            for cell in reversed(cells):
                cleaned = clean_and_validate_callno(cell)
                if cleaned:
                    score = _score_candidate(cleaned, plain) + branch_bonus
                    candidates.append((score, -idx, cleaned))
                    idx += 1
                    break

    if not candidates:
        return None

    candidates.sort(reverse=True)
    return candidates[0][2]


def _normalize_homepage(homepage: str) -> Tuple[str, str, str]:
    """homepage URL에서 (base_origin, host, first_context_path)를 추출합니다."""
    raw = homepage.strip()
    if not raw.startswith(("http://", "https://")):
        raw = f"http://{raw}"
    parsed = urlparse(raw)
    host = parsed.netloc.lower()
    scheme = parsed.scheme or "http"
    parts = [
        p
        for p in parsed.path.strip("/").split("/")
        if p and not p.lower().endswith((".do", ".web", ".jsp", ".asp", ".html", ".htm"))
    ]
    ctx = parts[0] if parts else ""
    if not ctx and host.endswith(".sen.go.kr"):
        sub = host.split(".")[0]
        if sub and sub not in ("www", "lib", "e-lib"):
            ctx = sub
    return f"{scheme}://{parsed.netloc}", host, ctx


async def _discover_endpoint(
    session: aiohttp.ClientSession,
    homepage: str,
) -> Optional[Dict]:
    """도서관 홈페이지에서 검색 솔루션 유형과 검색 엔드포인트를 자동 탐색(24시간 캐싱)합니다."""
    now = datetime.now()
    cached = WEB_ENDPOINT_CACHE.get(homepage)
    if cached and (now - cached[1]) < WEB_ENDPOINT_TTL:
        return cached[0]

    base, host, ctx = _normalize_homepage(homepage)

    # Fast-path: 서울시교육청 산하 도서관 (*.sen.go.kr) — 홈페이지 사전 요청 없이 즉시 확정
    if host.endswith(".sen.go.kr") and ctx:
        spec = {
            "kind": "whalesoft_v1",
            "url": f"https://{host}/{ctx}/intro/search/index.do",
        }
        WEB_ENDPOINT_CACHE[homepage] = (spec, now)
        return spec

    spec: Optional[Dict] = None
    try:
        target_home = homepage if homepage.startswith(("http://", "https://")) else f"http://{homepage}"
        async with session.get(target_home, allow_redirects=True) as resp:
            if resp.status != 200:
                WEB_ENDPOINT_CACHE[homepage] = (None, now)
                return None
            final_url = str(resp.url)
            page_html = await resp.text(errors="ignore")

        final_base, _, final_ctx = _normalize_homepage(final_url)
        effective_base = final_base or base
        effective_ctx = final_ctx or ctx

        # 1) WhaleSoft 판별 (`intro/search/index.do`)
        if "intro/search/index.do" in page_html:
            ws_path_match = re.search(
                r'["\'](/[^"\']*?/intro/search/index\.do)(?:\?([^"\'#]*))?["\']',
                page_html,
                re.I,
            )
            ws_path = (
                ws_path_match.group(1)
                if ws_path_match
                else (f"/{effective_ctx}/intro/search/index.do" if effective_ctx else "/intro/search/index.do")
            )
            ws_url = urljoin(effective_base, ws_path)

            # WhaleSoft v2는 booktype / title input을 사용, v1은 search_type=L_ISBN을 사용
            if 'name="booktype"' in page_html or "BOOKANDNONBOOK" in page_html:
                menu_m = re.search(r'name=["\']menu_idx["\'][^>]*value=["\'](\d+)["\']', page_html, re.I)
                if not menu_m and ws_path_match and ws_path_match.group(2):
                    menu_m = re.search(r"menu_idx=(\d+)", ws_path_match.group(2))
                spec = {
                    "kind": "whalesoft_v2",
                    "url": ws_url,
                    "menu_idx": menu_m.group(1) if menu_m else "13",
                }
            else:
                spec = {
                    "kind": "whalesoft_v1",
                    "url": ws_url,
                }

        # 2) Ecomedia 판별 (`plusSearchResultList.do` / `plusSearchSimple.do` / `plusSearchDetail.do`)
        elif "plusSearch" in page_html:
            arr_m = re.search(
                r'name=["\']searchLibraryArr["\'][^>]*value=["\']([A-Za-z0-9_]+)["\']',
                page_html,
                re.I,
            )
            lib_m = re.search(
                r'name=["\']searchLibrary["\'][^>]*value=["\']([A-Za-z0-9_]+)["\']',
                page_html,
                re.I,
            )
            direct_res = re.search(
                r'["\'](/[^"\']*?plusSearchResultList\.do)["\']',
                page_html,
                re.I,
            )
            menu_prog = re.search(
                r'["\'](/[^"\']*?/menu/\d+/program/\d+)/plusSearch(?:Simple|Detail|ResultList)\.do["\']',
                page_html,
                re.I,
            )
            urls: List[str] = []
            if direct_res:
                urls.append(urljoin(effective_base, direct_res.group(1)))
            if menu_prog:
                candidate_u = urljoin(effective_base, f"{menu_prog.group(1)}/plusSearchResultList.do")
                if candidate_u not in urls:
                    urls.append(candidate_u)
            if effective_ctx:
                fallback_u = f"{effective_base}/{effective_ctx}/plusSearchResultList.do"
                if fallback_u not in urls:
                    urls.append(fallback_u)

            if urls:
                spec = {
                    "kind": "ecomedia",
                    "urls": urls[:2],
                    "searchLibraryArr": arr_m.group(1) if arr_m else "",
                    "searchLibrary": lib_m.group(1) if lib_m else "",
                    "ctx": effective_ctx,
                }
    except Exception as e:
        logger.debug(f"Library web endpoint discovery failed ({homepage}): {e}")
        # 일시 네트워크 오류일 때는 장시간 네거티브 캐싱하지 않음
        return None

    WEB_ENDPOINT_CACHE[homepage] = (spec, now)
    return spec


async def fetch_callno_from_library_web(
    isbn: str,
    library_homepage: Optional[str],
    title: Optional[str] = None,
    library_name: Optional[str] = None,
) -> Optional[str]:
    """
    도서관 공식 웹사이트 통합검색에서 ISBN 13자리 일치 도서의 실물 청구기호를 조회합니다.
    실패/미지원 도서관일 경우 예외를 전파하지 않고 즉시 None을 반환합니다.
    """
    clean_isbn = (isbn or "").strip().replace("-", "")
    if len(clean_isbn) != 13 or not library_homepage or not library_homepage.strip():
        return None

    timeout = aiohttp.ClientTimeout(total=4.5, connect=2.0)
    connector = aiohttp.TCPConnector(ssl=False)

    try:
        async with aiohttp.ClientSession(
            timeout=timeout,
            headers=_DEFAULT_HEADERS,
            connector=connector,
        ) as session:
            spec = await _discover_endpoint(session, library_homepage.strip())
            if not spec:
                return None

            kind = spec.get("kind")

            if kind == "whalesoft_v1":
                async with session.get(
                    spec["url"],
                    params={"search_type": "L_ISBN", "search_text": clean_isbn},
                ) as resp:
                    if resp.status == 200:
                        body = await resp.text(errors="ignore")
                        return parse_whalesoft_html(body)

            elif kind == "whalesoft_v2":
                async with session.get(
                    spec["url"],
                    params={
                        "menu_idx": spec.get("menu_idx", "13"),
                        "booktype": "BOOKANDNONBOOK",
                        "isbn": clean_isbn,
                    },
                ) as resp:
                    if resp.status == 200:
                        body = await resp.text(errors="ignore")
                        return parse_whalesoft_html(body)

            elif kind == "ecomedia":
                # Ecomedia는 도서 제목(부제 제거)으로 조회 후 반드시 도서 블록 내 13자리 ISBN 포함 여부를 검증
                raw_title = (title or "").strip()
                clean_title = re.sub(r"\s*[-:(].*$", "", raw_title).strip() or raw_title
                if not clean_title:
                    return None

                params: Dict[str, str] = {
                    "searchType": "SIMPLE",
                    "searchCategory": "BOOK",
                    "searchKey": "ALL",
                    "topSearchType": "BOOK",
                    "searchKeyword": clean_title,
                    "topSearchKeyword": clean_title,
                }
                if spec.get("searchLibraryArr"):
                    params["searchLibraryArr"] = spec["searchLibraryArr"]
                if spec.get("searchLibrary"):
                    params["searchLibrary"] = spec["searchLibrary"]

                for search_url in spec.get("urls", []):
                    try:
                        async with session.get(search_url, params=params) as resp:
                            if resp.status != 200:
                                continue
                            body = await resp.text(errors="ignore")
                            callno = parse_ecomedia_html(body, clean_isbn, library_name=library_name)
                            if callno:
                                return callno
                    except Exception:
                        continue

    except Exception as e:
        logger.debug(f"Web callno fallback failed ({library_name}, {clean_isbn}): {e}")
        return None

    return None

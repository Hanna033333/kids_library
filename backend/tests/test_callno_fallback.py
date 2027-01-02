"""backend/services/loan_status.py 및 web_callno_fallback.py 단위 테스트"""
import asyncio
import os
import sys
from datetime import datetime, timedelta
from unittest.mock import AsyncMock, patch

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from services import loan_status
from services.web_callno_fallback import (
    clean_and_validate_callno,
    parse_ecomedia_html,
    parse_whalesoft_html,
)


@pytest.fixture(autouse=True)
def _clear_caches():
    loan_status.CALLNO_CACHE.clear()
    loan_status.LOAN_CACHE.clear()
    yield
    loan_status.CALLNO_CACHE.clear()
    loan_status.LOAN_CACHE.clear()


def test_clean_and_validate_callno():
    assert clean_and_validate_callno("유813.8-ㅎ531여=2") == "유813.8-ㅎ531여=2"
    assert clean_and_validate_callno("그 813.8-ㄱ534가=3 위치출력") == "그 813.8-ㄱ534가=3"
    assert clean_and_validate_callno("E유 808.9-비295ㅂ-50") == "유 808.9-비295ㅂ-50"
    assert clean_and_validate_callno("인쇄") is None
    assert clean_and_validate_callno("없음") is None
    assert clean_and_validate_callno("2017") is None


def test_parse_whalesoft_v1_and_v2_html():
    # 서울시교육청 어린이도서관 형태 (WhaleSoft v1)
    html_v1 = """
    <dl>
      <dd><span>청구기호: 유813.8-ㅎ531여=2</span></dd>
      <dd class="site"><span>도서관 : 어린이도서관</span><span>자료실 : <em>보존서고</em></span></dd>
    </dl>
    <dl>
      <dd><span>청구기호: 유813.8-ㅎ531여</span></dd>
      <dd class="site"><span>도서관 : 어린이도서관</span><span>자료실 : <em>[어린이]유아책누리(유아관)</em></span></dd>
    </dl>
    """
    assert parse_whalesoft_html(html_v1) == "유813.8-ㅎ531여"

    # 대구통합도서관 형태 (WhaleSoft v2 - 태그 분리형)
    html_v2 = """
    <script>//청구기호 인쇄</script>
    <p><font style="color:#5E5E5E">청구기호</font> : 유 808.9-비295ㅂ-50</p>
    """
    assert parse_whalesoft_html(html_v2) == "유 808.9-비295ㅂ-50"


def test_parse_ecomedia_html_strictly_matches_isbn():
    # Layout A (청구기호: 명시형 - 판교/평택 등)
    html_a = """
    <ul class="resultList">
      <li>
        <dl class="bookDataWrap">
          <dd class="data">
            <span>ISBN: 9788955823981</span>
            <span>청구기호: 그 813.8-ㄱ534가=3 <a href="#btn">위치출력</a></span>
          </dd>
        </dl>
      </li>
    </ul>
    """
    assert parse_ecomedia_html(html_a, "9788955823981", "평택시립장당도서관") == "그 813.8-ㄱ534가=3"
    # 다른 ISBN일 경우 절대 오매칭하지 않음
    assert parse_ecomedia_html(html_a, "9788907916150", "평택시립장당도서관") is None

    # Layout B (.info02 셀 분리형 - 수지/송파 등)
    html_b = """
    <ul class="listWrap">
      <li>
        <div class="bookData">
          <div class="book_info barList info02">
            <div><p>길벗어린이</p><p>2017</p><p>유아 813.8-권74ㄱ</p></div>
          </div>
          <div class="book_info barList info03"><p>수지도서관</p></div>
          <button onclick="fnCollectionBookList(313, '313', 'BO', '9788955823981', 'MB');">확인</button>
        </div>
      </li>
    </ul>
    """
    assert parse_ecomedia_html(html_b, "9788955823981", "수지도서관") == "유아 813.8-권74ㄱ"


class _FakeResp:
    def __init__(self, status: int, payload: dict):
        self.status = status
        self._payload = payload

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    async def json(self):
        return self._payload


class _FakeSession:
    def __init__(self, resp: _FakeResp):
        self._resp = resp

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    def get(self, *args, **kwargs):
        return self._resp


def test_fetch_callno_on_demand_skips_negative_cache_on_api_error_and_uses_web_fallback(monkeypatch):
    monkeypatch.setattr(loan_status, "DATA4LIBRARY_KEY", "dummy-key")
    quota_resp = _FakeResp(200, {"response": {"errCode": "outOflimit", "error": "한도 초과"}})

    # 1) API 한도 초과 + 웹 폴백 미제공 시 None을 캐싱하지 않아야 함
    with patch("aiohttp.ClientSession", return_value=_FakeSession(quota_resp)):
        res = asyncio.run(loan_status.fetch_callno_on_demand("9788907916150", "111017"))
        assert res is None
        assert "111017:9788907916150" not in loan_status.CALLNO_CACHE

    # 2) API 한도 초과 시에도 도서관 홈페이지 웹 폴백이 성공하면 청구기호를 반환하고 캐싱해야 함
    with (
        patch("aiohttp.ClientSession", return_value=_FakeSession(quota_resp)),
        patch(
            "services.web_callno_fallback.fetch_callno_from_library_web",
            new=AsyncMock(return_value="유813.8-ㅎ531여"),
        ),
    ):
        res2 = asyncio.run(
            loan_status.fetch_callno_on_demand(
                "9788907916150",
                "111017",
                title="칙칙폭폭 여기여기 붙어라",
                library_name="서울특별시교육청서울시립어린이도서관",
                library_homepage="http://childlib.sen.go.kr/",
            )
        )
        assert res2 == "유813.8-ㅎ531여"
        assert loan_status.CALLNO_CACHE["111017:9788907916150"][0] == "유813.8-ㅎ531여"


def test_fetch_callno_on_demand_empty_result_uses_short_30m_ttl(monkeypatch):
    monkeypatch.setattr(loan_status, "DATA4LIBRARY_KEY", "dummy-key")
    empty_resp = _FakeResp(200, {"response": {"docs": []}})

    with patch("aiohttp.ClientSession", return_value=_FakeSession(empty_resp)):
        res = asyncio.run(loan_status.fetch_callno_on_demand("9788907916150", "999999"))
        assert res is None
        assert "999999:9788907916150" in loan_status.CALLNO_CACHE

    # 31분 경과 시 만료되어 재조회되어야 함 (기존 24시간 고정 캐싱 해소 검증)
    loan_status.CALLNO_CACHE["999999:9788907916150"] = (
        None,
        datetime.now() - timedelta(minutes=31),
    )
    ok_resp = _FakeResp(
        200,
        {
            "response": {
                "docs": [
                    {
                        "doc": {
                            "class_no": "813.8",
                            "callNumbers": [
                                {
                                    "callNumber": {
                                        "separate_shelf_name": "유",
                                        "book_code": "ㅎ531여",
                                    }
                                }
                            ],
                        }
                    }
                ]
            }
        },
    )
    with patch("aiohttp.ClientSession", return_value=_FakeSession(ok_resp)):
        res_retry = asyncio.run(loan_status.fetch_callno_on_demand("9788907916150", "999999"))
        assert res_retry == "유 813.8-ㅎ531여"


def test_normalize_isbn13_validates_strict_13_digits():
    assert loan_status.normalize_isbn13("9788949110851") == "9788949110851"
    assert loan_status.normalize_isbn13(" 978-89-491-1085-1 ") == "9788949110851"
    # 10자리 구 ISBN / 알라딘 세트 코드(K...) / 빈 값은 None
    assert loan_status.normalize_isbn13("6000350862") is None
    assert loan_status.normalize_isbn13("K962137065") is None
    assert loan_status.normalize_isbn13("") is None
    assert loan_status.normalize_isbn13(None) is None


def test_fetch_loan_status_skips_invalid_isbn_without_api_call_or_alert(monkeypatch):
    monkeypatch.setattr(loan_status, "DATA4LIBRARY_KEY", "dummy-key")
    session = _FakeSession(_FakeResp(200, {}))
    session.get = AsyncMock(side_effect=AssertionError("Invalid ISBN should not call API"))

    with patch.object(loan_status, "report_external_api_failure", new=AsyncMock()) as mock_fail:
        res_10 = asyncio.run(loan_status.fetch_loan_status_single(session, "6000350862", "141231"))
        res_set = asyncio.run(loan_status.fetch_loan_status_single(session, "K962137065", "141231"))
        assert res_10["status"] == "미소장"
        assert res_set["status"] == "미소장"
        mock_fail.assert_not_called()

    # On-demand 청구기호 조회도 비정상 ISBN은 즉시 None 반환
    with patch("aiohttp.ClientSession", side_effect=AssertionError("Invalid ISBN should not call itemSrch")):
        assert asyncio.run(loan_status.fetch_callno_on_demand("K962137065", "141231")) is None


def test_fetch_loan_status_ignores_isbn_length_err_for_outage_alert(monkeypatch):
    monkeypatch.setattr(loan_status, "DATA4LIBRARY_KEY", "dummy-key")
    isbn_err_resp = _FakeResp(
        200,
        {"response": {"errCode": "isbnLengthErr", "error": "ISBN을 확인해 주시기 바랍니다."}},
    )
    quota_err_resp = _FakeResp(
        200,
        {"response": {"errCode": "outOflimit", "error": "한도 초과"}},
    )

    with patch.object(loan_status, "report_external_api_failure", new=AsyncMock()) as mock_fail:
        res = asyncio.run(
            loan_status.fetch_loan_status_single(_FakeSession(isbn_err_resp), "9788949110851", "141231")
        )
        assert res["status"] == "미소장"
        assert "141231:9788949110851" in loan_status.LOAN_CACHE
        mock_fail.assert_not_called()

    # 반면 outOflimit 같은 실제 외부 API 오류는 계속 장애 감지 대상이어야 함
    loan_status.LOAN_CACHE.clear()
    with patch.object(loan_status, "report_external_api_failure", new=AsyncMock()) as mock_fail:
        async def _run():
            res_quota = await loan_status.fetch_loan_status_single(
                _FakeSession(quota_err_resp), "9788949110851", "141231"
            )
            await asyncio.sleep(0)
            return res_quota

        res_quota = asyncio.run(_run())
        assert res_quota["status"] == "확인중"
        assert "141231:9788949110851" not in loan_status.LOAN_CACHE
        mock_fail.assert_called_once_with("data4library", "outOflimit")


def test_fetch_loan_status_batch_filters_non_isbn13_and_queries_valid_only(monkeypatch):
    monkeypatch.setattr(loan_status, "DATA4LIBRARY_KEY", "dummy-key")
    called_isbns = []

    async def _fake_single(session, isbn, lib_code):
        called_isbns.append(isbn)
        return {"available": True, "status": "대출가능", "updated_at": "2027-01-02T00:00:00"}

    books = [
        {"id": 1, "isbn": "978-89-491-1085-1"},
        {"id": 8745, "isbn": "6000350862"},
        {"id": 11598, "isbn": "K962137065"},
        {"id": 2, "isbn": None},
    ]
    with patch.object(loan_status, "fetch_loan_status_single", side_effect=_fake_single):
        res = asyncio.run(loan_status.fetch_loan_status_batch(books, lib_code="141231"))

    assert called_isbns == ["9788949110851"]
    assert res[1]["status"] == "대출가능"
    assert res[8745]["status"] == "미소장"
    assert res[11598]["status"] == "미소장"
    assert res[2]["status"] == "미소장"

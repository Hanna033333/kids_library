"""2027 칼데콧 발표일 리마인더 서비스 및 수상작 추가 CLI 단위 테스트"""
import asyncio
import datetime
import os
import sys
import tempfile
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPTS_DIR = os.path.join(BACKEND_DIR, "scripts")
sys.path.insert(0, BACKEND_DIR)
sys.path.insert(0, SCRIPTS_DIR)

from services import caldecott_reminder as cr
import add_caldecott_winner as acw


class TestCaldecottReminder(unittest.TestCase):
    def test_default_announcement_date_is_2027_01_26(self):
        with patch.dict(os.environ, {"CALDECOTT_REMINDER_DATE": ""}, clear=False):
            self.assertEqual(cr.get_caldecott_reminder_date(), datetime.date(2027, 1, 26))

    def test_should_trigger_only_on_target_date_at_or_after_target_hour(self):
        target = datetime.date(2027, 1, 26)
        kst = cr.KST

        # 전날: 미발송
        self.assertFalse(
            cr.should_trigger_caldecott_reminder(
                datetime.datetime(2027, 1, 25, 23, 59, tzinfo=kst), target, 9, None
            )
        )
        # 당일 08:59: 미발송
        self.assertFalse(
            cr.should_trigger_caldecott_reminder(
                datetime.datetime(2027, 1, 26, 8, 59, tzinfo=kst), target, 9, None
            )
        )
        # 당일 09:00: 발송
        self.assertTrue(
            cr.should_trigger_caldecott_reminder(
                datetime.datetime(2027, 1, 26, 9, 0, tzinfo=kst), target, 9, None
            )
        )
        # 당일 11:30 서버 재기동 후 미발송 상태: 발송
        self.assertTrue(
            cr.should_trigger_caldecott_reminder(
                datetime.datetime(2027, 1, 26, 11, 30, tzinfo=kst), target, 9, None
            )
        )
        # 당일 이미 발송 완료: 중복 미발송
        self.assertFalse(
            cr.should_trigger_caldecott_reminder(
                datetime.datetime(2027, 1, 26, 11, 30, tzinfo=kst), target, 9, target
            )
        )
        # 다음 날: 만료
        self.assertFalse(
            cr.should_trigger_caldecott_reminder(
                datetime.datetime(2027, 1, 27, 9, 0, tzinfo=kst), target, 9, None
            )
        )
        self.assertTrue(
            cr.is_reminder_expired(
                datetime.datetime(2027, 1, 27, 0, 1, tzinfo=kst), target, None
            )
        )

    def test_format_messages_contain_checklist_and_2027_year(self):
        target = datetime.date(2027, 1, 26)
        msg_html = cr.format_caldecott_reminder_html(target)
        msg_slack = cr.format_caldecott_reminder_slack(target)

        self.assertIn("2027-01-26", msg_html)
        self.assertIn("add_caldecott_winner.py", msg_html)
        self.assertIn("2000-2026 → 2000-2027", msg_html)
        self.assertIn(cr.ALA_CALDECOTT_URL, msg_html)

        self.assertIn("2027-01-26", msg_slack)
        self.assertIn("add_caldecott_winner.py", msg_slack)
        self.assertIn("2000-2027", msg_slack)

    def test_state_file_roundtrip(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            path = os.path.join(tmpdir, "caldecott_sent.txt")
            self.assertIsNone(cr.load_sent_date(path))
            cr.save_sent_date(path, datetime.date(2027, 1, 26))
            self.assertEqual(cr.load_sent_date(path), datetime.date(2027, 1, 26))

    def test_send_caldecott_reminder_calls_telegram_and_optional_slack(self):
        with patch.object(cr, "send_telegram_message", new=AsyncMock(return_value=True)) as mock_tg, \
             patch.object(cr, "send_slack_webhook_message", new=AsyncMock(return_value=True)) as mock_slack, \
             patch.dict(os.environ, {"SLACK_WEBHOOK_URL": "https://hooks.slack.com/test"}, clear=False):
            res = asyncio.run(cr.send_caldecott_reminder(datetime.date(2027, 1, 26)))

        self.assertTrue(res["ok"])
        self.assertTrue(res["telegram_sent"])
        self.assertTrue(res["slack_sent"])
        mock_tg.assert_awaited_once()
        mock_slack.assert_awaited_once()

    def test_scheduler_exits_immediately_when_expired(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            state_file = os.path.join(tmpdir, "sent.txt")
            fake_now = datetime.datetime(2027, 1, 27, 9, 0, tzinfo=cr.KST)

            class _FakeDatetime(datetime.datetime):
                @classmethod
                def now(cls, tz=None):
                    return fake_now

            with patch.dict(
                os.environ,
                {
                    "CALDECOTT_REMINDER_ENABLED": "true",
                    "CALDECOTT_REMINDER_DATE": "2027-01-26",
                    "CALDECOTT_REMINDER_STATE_FILE": state_file,
                },
                clear=False,
            ), patch.object(cr.datetime, "datetime", _FakeDatetime), \
               patch.object(cr, "send_caldecott_reminder", new=AsyncMock()) as mock_send:
                asyncio.run(cr.caldecott_reminder_scheduler())

            mock_send.assert_not_awaited()


class _FakeTableQuery:
    def __init__(self, store, mode="select"):
        self._store = store
        self._mode = mode
        self._eq = {}
        self._payload = None

    def select(self, _cols):
        self._mode = "select"
        return self

    def eq(self, col, val):
        self._eq[col] = val
        return self

    def limit(self, _n):
        return self

    def insert(self, payload):
        self._mode = "insert"
        self._payload = dict(payload)
        return self

    def update(self, payload):
        self._mode = "update"
        self._payload = dict(payload)
        return self

    def execute(self):
        if self._mode == "select":
            matches = [
                row for row in self._store
                if all(row.get(k) == v for k, v in self._eq.items())
            ]
            return MagicMock(data=matches)
        if self._mode == "insert":
            new_row = dict(self._payload)
            new_row["id"] = len(self._store) + 100
            self._store.append(new_row)
            return MagicMock(data=[new_row])
        if self._mode == "update":
            updated = []
            for row in self._store:
                if all(row.get(k) == v for k, v in self._eq.items()):
                    row.update(self._payload)
                    updated.append(dict(row))
            return MagicMock(data=updated)
        return MagicMock(data=[])


class _FakeSupabase:
    def __init__(self, initial_rows=None):
        self.rows = list(initial_rows or [])

    def table(self, name):
        assert name == "childbook_items"
        return _FakeTableQuery(self.rows)


class TestAddCaldecottWinnerScript(unittest.TestCase):
    def test_sanitize_title_removes_subtitle_and_edition_markers(self):
        self.assertEqual(
            acw.sanitize_title("나의 특별한 도시락 - 2025 칼데콧 아너상 수상작 (양장)"),
            "나의 특별한 도시락",
        )
        self.assertEqual(
            acw.sanitize_title("Fireworks : A Picture Book [하드커버]"),
            "Fireworks",
        )

    def test_normalize_isbn(self):
        self.assertEqual(acw.normalize_isbn("978-89-491-1376-0"), "9788949113760")
        self.assertEqual(acw.normalize_isbn("012345678x"), "012345678X")
        self.assertIsNone(acw.normalize_isbn("12345"))

    def test_upgrade_cover_url_promotes_to_cover500_and_rejects_noimg(self):
        self.assertEqual(
            acw.upgrade_cover_url("http://image.aladin.co.kr/product/123/cover200/abc.jpg"),
            "https://image.aladin.co.kr/product/123/cover500/abc.jpg",
        )
        self.assertIsNone(
            acw.upgrade_cover_url("https://image.aladin.co.kr/img/noimg_b.gif")
        )

    def test_map_aladin_category(self):
        self.assertEqual(acw.map_aladin_category("국내도서>유아>그림책>외국창작그림책"), "그림책")
        self.assertEqual(acw.map_aladin_category("국내도서>어린이>과학/수학/컴퓨터>자연"), "과학")
        self.assertEqual(acw.map_aladin_category("외국도서>어린이>Picture Books"), "그림책")
        self.assertEqual(acw.map_aladin_category("국내도서>어린이>동화/명작/고전"), "동화")

    def test_merge_curation_tags_preserves_existing_without_duplicates(self):
        merged = acw.merge_curation_tags("#가족사랑, #상상력", extra_tags=["상상력", "#우정"])
        self.assertEqual(merged, "#가족사랑, #상상력, caldecott, #우정")

        already = acw.merge_curation_tags("caldecott, #우정", extra_tags=["caldecott", "##우정"])
        self.assertEqual(already, "caldecott, #우정")

    def test_upsert_dry_run_and_insert_and_merge_update(self):
        payload = acw.build_book_payload(
            title="New 2027 Winner - Official Edition (양장)",
            author="Jane Doe",
            publisher="Sample Press",
            isbn="978-1-23456-789-7",
            image_url="http://image.aladin.co.kr/product/999/coversum/test.jpg",
            extra_tags=["#가족사랑", "상상력"],
        )
        self.assertEqual(payload["title"], "New 2027 Winner")
        self.assertEqual(payload["isbn"], "9781234567897")
        self.assertEqual(payload["image_url"], "https://image.aladin.co.kr/product/999/cover500/test.jpg")
        self.assertEqual(payload["curation_tag"], "caldecott, #가족사랑, #상상력")
        self.assertIsNone(payload["pangyo_callno"])

        # dry-run
        dry = acw.upsert_caldecott_book(payload, dry_run=True)
        self.assertEqual(dry["action"], "dry_run")

        # insert new row
        fake_sb = _FakeSupabase()
        ins = acw.upsert_caldecott_book(payload, supabase_client=fake_sb, dry_run=False)
        self.assertEqual(ins["action"], "inserted")
        self.assertEqual(len(fake_sb.rows), 1)

        # update existing ISBN merges tags cleanly
        payload2 = acw.build_book_payload(
            title="New 2027 Winner",
            isbn="9781234567897",
            extra_tags=["#위로"],
        )
        upd = acw.upsert_caldecott_book(payload2, supabase_client=fake_sb, dry_run=False)
        self.assertEqual(upd["action"], "updated")
        self.assertEqual(upd["curation_tag"], "caldecott, #가족사랑, #상상력, #위로")


if __name__ == "__main__":
    unittest.main()

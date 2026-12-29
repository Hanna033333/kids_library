"""backend/services/daily_member_report.py 및 스케줄러 단위 테스트"""
import asyncio
import datetime
import os
import sys
import tempfile
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from services import daily_member_report as dmr


class _FakeQuery:
    def __init__(self, responses, call_log):
        self._responses = responses
        self._call_log = call_log
        self._params = {}

    def select(self, cols, count=None):
        self._params["select"] = cols
        self._params["count"] = count
        return self

    def gte(self, col, val):
        self._params["gte"] = (col, val)
        return self

    def lt(self, col, val):
        self._params["lt"] = (col, val)
        return self

    def limit(self, n):
        self._params["limit"] = n
        return self

    def execute(self):
        self._call_log.append(dict(self._params))
        return self._responses.pop(0)


class _FakeSupabase:
    def __init__(self, responses):
        self._responses = list(responses)
        self.calls = []

    def table(self, name):
        assert name == "members"
        return _FakeQuery(self._responses, self.calls)


class TestDailyMemberReportService(unittest.TestCase):
    def test_fetch_daily_member_metrics_calculates_kst_boundaries_and_counts(self):
        responses = [
            MagicMock(count=1234, data=[{"id": "1"}]),  # total
            MagicMock(
                count=3,
                data=[
                    {"id": "a", "provider": "kakao"},
                    {"id": "b", "provider": "kakao"},
                    {"id": "c", "provider": "google"},
                ],
            ),  # yesterday
            MagicMock(count=1, data=[{"id": "p"}]),  # day before yesterday
            MagicMock(count=15, data=[{"id": "w"}]),  # last 7 days
            MagicMock(count=2, data=[{"id": "t"}]),  # today so far
        ]
        fake_sb = _FakeSupabase(responses)

        with patch.dict(
            os.environ,
            {
                "SUPABASE_URL": "https://example.supabase.co",
                "SUPABASE_SERVICE_ROLE_KEY": "service-key",
            },
            clear=False,
        ), patch.object(dmr, "create_client", return_value=fake_sb):
            metrics = dmr.fetch_daily_member_metrics(
                reference_date=datetime.date(2026, 12, 30)
            )

        self.assertTrue(metrics["ok"])
        self.assertEqual(metrics["date"], "2026-12-30")
        self.assertEqual(metrics["weekday"], "수")
        self.assertEqual(metrics["yesterday"], "2026-12-29")
        self.assertEqual(metrics["total_members"], 1234)
        self.assertEqual(metrics["yesterday_signups"], 3)
        self.assertEqual(metrics["prev_day_signups"], 1)
        self.assertEqual(metrics["delta_vs_prev_day"], 2)
        self.assertEqual(metrics["last_7d_signups"], 15)
        self.assertEqual(metrics["today_signups"], 2)
        self.assertEqual(metrics["yesterday_providers"], {"kakao": 2, "google": 1})

        # 어제 쿼리 경계값 검증 (KST 00:00 ~ 다음날 00:00)
        self.assertEqual(
            fake_sb.calls[1]["gte"], ("created_at", "2026-12-29T00:00:00+09:00")
        )
        self.assertEqual(
            fake_sb.calls[1]["lt"], ("created_at", "2026-12-30T00:00:00+09:00")
        )
        # 최근 7일 쿼리 경계값 검증
        self.assertEqual(
            fake_sb.calls[3]["gte"], ("created_at", "2026-12-23T00:00:00+09:00")
        )
        self.assertEqual(
            fake_sb.calls[3]["lt"], ("created_at", "2026-12-30T00:00:00+09:00")
        )

    def test_fetch_daily_member_metrics_handles_missing_credentials(self):
        with patch.dict(
            os.environ,
            {
                "SUPABASE_URL": "",
                "SUPABASE_SERVICE_ROLE_KEY": "",
                "SUPABASE_SERVICE_KEY": "",
                "SUPABASE_KEY": "",
            },
            clear=False,
        ):
            metrics = dmr.fetch_daily_member_metrics(
                reference_date=datetime.date(2026, 12, 30)
            )
        self.assertFalse(metrics["ok"])
        self.assertIn("missing", metrics["error"])

    def test_format_html_and_slack_messages(self):
        metrics = {
            "ok": True,
            "date": "2026-12-30",
            "weekday": "수",
            "yesterday": "2026-12-29",
            "total_members": 1234,
            "yesterday_signups": 3,
            "prev_day_signups": 1,
            "delta_vs_prev_day": 2,
            "last_7d_signups": 15,
            "today_signups": 1,
            "yesterday_providers": {"kakao": 2, "google": 1},
        }
        html_msg = dmr.format_daily_member_report_html(metrics)
        self.assertIn("2026-12-30 (수)", html_msg)
        self.assertIn("1,234명", html_msg)
        self.assertIn("+3명", html_msg)
        self.assertIn("전일 대비 +2명", html_msg)
        self.assertIn("카카오 2 · 구글 1", html_msg)
        self.assertIn("+15명", html_msg)
        self.assertIn("오늘 신규(0시~현재)", html_msg)

        slack_msg = dmr.format_daily_member_report_slack(metrics)
        self.assertIn("*1,234명*", slack_msg)
        self.assertIn("전일 대비 +2명", slack_msg)
        self.assertNotIn("<b>", slack_msg)

    def test_format_handles_zero_delta_and_no_today_signups(self):
        metrics = {
            "ok": True,
            "date": "2026-12-30",
            "weekday": "수",
            "yesterday": "2026-12-29",
            "total_members": 50,
            "yesterday_signups": 0,
            "prev_day_signups": 0,
            "delta_vs_prev_day": 0,
            "last_7d_signups": 4,
            "today_signups": 0,
            "yesterday_providers": {},
        }
        html_msg = dmr.format_daily_member_report_html(metrics)
        self.assertIn("0명", html_msg)
        self.assertIn("전일 동일", html_msg)
        self.assertNotIn("가입 경로", html_msg)
        self.assertNotIn("오늘 신규", html_msg)

    def test_format_escapes_html_on_error(self):
        metrics = {
            "ok": False,
            "date": "2026-12-30",
            "weekday": "수",
            "error": "<script>alert(1)</script>",
        }
        html_msg = dmr.format_daily_member_report_html(metrics)
        self.assertIn("&lt;script&gt;", html_msg)
        self.assertNotIn("<script>", html_msg)

    def test_send_daily_member_report_telegram_only_when_slack_unset(self):
        sample_metrics = {
            "ok": True,
            "date": "2026-12-30",
            "weekday": "수",
            "yesterday": "2026-12-29",
            "total_members": 100,
            "yesterday_signups": 2,
            "prev_day_signups": 3,
            "delta_vs_prev_day": -1,
            "last_7d_signups": 10,
            "today_signups": 0,
            "yesterday_providers": {"kakao": 2},
        }
        with patch.dict(
            os.environ,
            {"SLACK_MEMBER_REPORT_WEBHOOK_URL": "", "SLACK_WEBHOOK_URL": ""},
            clear=False,
        ), patch.object(
            dmr, "fetch_daily_member_metrics", return_value=sample_metrics
        ), patch.object(
            dmr, "send_telegram_message", new=AsyncMock(return_value=True)
        ) as mock_tg, patch.object(
            dmr, "send_slack_webhook_message", new=AsyncMock(return_value=True)
        ) as mock_slack:
            res = asyncio.run(
                dmr.send_daily_member_report(
                    reference_date=datetime.date(2026, 12, 30)
                )
            )

        self.assertTrue(res["ok"])
        self.assertTrue(res["telegram_sent"])
        self.assertFalse(res["slack_configured"])
        self.assertFalse(res["slack_sent"])
        mock_tg.assert_awaited_once()
        mock_slack.assert_not_called()

    def test_send_daily_member_report_sends_both_telegram_and_slack_when_configured(self):
        sample_metrics = {
            "ok": True,
            "date": "2026-12-30",
            "weekday": "수",
            "yesterday": "2026-12-29",
            "total_members": 100,
            "yesterday_signups": 2,
            "prev_day_signups": 2,
            "delta_vs_prev_day": 0,
            "last_7d_signups": 10,
            "today_signups": 0,
            "yesterday_providers": {},
        }
        with patch.dict(
            os.environ,
            {"SLACK_WEBHOOK_URL": "https://hooks.slack.com/services/T00/B00/XXX"},
            clear=False,
        ), patch.object(
            dmr, "fetch_daily_member_metrics", return_value=sample_metrics
        ), patch.object(
            dmr, "send_telegram_message", new=AsyncMock(return_value=True)
        ) as mock_tg, patch.object(
            dmr, "send_slack_webhook_message", new=AsyncMock(return_value=True)
        ) as mock_slack:
            res = asyncio.run(
                dmr.send_daily_member_report(
                    reference_date=datetime.date(2026, 12, 30)
                )
            )

        self.assertTrue(res["ok"])
        self.assertTrue(res["telegram_sent"])
        self.assertTrue(res["slack_configured"])
        self.assertTrue(res["slack_sent"])
        mock_tg.assert_awaited_once()
        mock_slack.assert_awaited_once()

    def test_send_daily_member_report_skips_notification_when_metrics_fail(self):
        failed_metrics = {
            "ok": False,
            "date": "2026-12-30",
            "weekday": "수",
            "error": "DB timeout",
        }
        with patch.object(
            dmr, "fetch_daily_member_metrics", return_value=failed_metrics
        ), patch.object(
            dmr, "send_telegram_message", new=AsyncMock(return_value=True)
        ) as mock_tg, patch.object(
            dmr, "send_slack_webhook_message", new=AsyncMock(return_value=True)
        ) as mock_slack:
            res = asyncio.run(
                dmr.send_daily_member_report(
                    reference_date=datetime.date(2026, 12, 30)
                )
            )

        self.assertFalse(res["ok"])
        self.assertFalse(res["telegram_sent"])
        self.assertFalse(res["slack_sent"])
        mock_tg.assert_not_called()
        mock_slack.assert_not_called()


class TestDailyMemberReportScheduler(unittest.TestCase):
    def test_scheduler_trigger_and_state_file_helpers(self):
        import api.reports as reports_module

        now_9am = datetime.datetime(2026, 12, 30, 9, 5, tzinfo=dmr.KST)
        now_8am = datetime.datetime(2026, 12, 30, 8, 59, tzinfo=dmr.KST)
        today = datetime.date(2026, 12, 30)
        yesterday = datetime.date(2026, 12, 29)

        self.assertTrue(
            reports_module._should_trigger_daily_member_report(now_9am, None, 9)
        )
        self.assertTrue(
            reports_module._should_trigger_daily_member_report(now_9am, yesterday, 9)
        )
        self.assertFalse(
            reports_module._should_trigger_daily_member_report(now_9am, today, 9)
        )
        self.assertFalse(
            reports_module._should_trigger_daily_member_report(now_8am, yesterday, 9)
        )

        with tempfile.TemporaryDirectory() as tmpdir:
            state_path = os.path.join(tmpdir, "last_sent.txt")
            self.assertIsNone(reports_module._load_last_sent_date(state_path))
            reports_module._save_last_sent_date(state_path, today)
            self.assertEqual(reports_module._load_last_sent_date(state_path), today)

    def test_hour_and_enabled_env_parsing(self):
        import api.reports as reports_module

        with patch.dict(os.environ, {"DAILY_MEMBER_REPORT_HOUR": "8"}, clear=False):
            self.assertEqual(reports_module._get_daily_member_report_hour(), 8)
        with patch.dict(os.environ, {"DAILY_MEMBER_REPORT_HOUR": "25"}, clear=False):
            self.assertEqual(reports_module._get_daily_member_report_hour(), 9)
        with patch.dict(os.environ, {"DAILY_MEMBER_REPORT_HOUR": "abc"}, clear=False):
            self.assertEqual(reports_module._get_daily_member_report_hour(), 9)
        with patch.dict(
            os.environ, {"DAILY_MEMBER_REPORT_ENABLED": "false"}, clear=False
        ):
            self.assertFalse(reports_module._is_daily_member_report_enabled())
        with patch.dict(
            os.environ, {"DAILY_MEMBER_REPORT_ENABLED": "true"}, clear=False
        ):
            self.assertTrue(reports_module._is_daily_member_report_enabled())

    def test_retry_recovers_after_transient_failure(self):
        import api.reports as reports_module

        attempts = {"n": 0}

        async def flaky_send(reference_date=None):
            attempts["n"] += 1
            if attempts["n"] == 1:
                raise ConnectionResetError("transient reset")
            return {"ok": True, "telegram_sent": True, "metrics": {"ok": True}}

        sleep_mock = AsyncMock()
        with patch.object(
            reports_module, "send_daily_member_report", side_effect=flaky_send
        ), patch.object(reports_module.asyncio, "sleep", sleep_mock):
            res = asyncio.run(
                reports_module.run_daily_member_report_with_retry(
                    today_date=datetime.date(2026, 12, 30),
                    max_attempts=3,
                    base_delay=1.0,
                )
            )

        self.assertTrue(res["ok"])
        self.assertEqual(attempts["n"], 2)
        sleep_mock.assert_awaited_once_with(1.0)


if __name__ == "__main__":
    unittest.main()

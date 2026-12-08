import sys
import unittest
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

sys.path.insert(
    0,
    str(Path(__file__).resolve().parents[1] / "scripts"),
)

# The datetime parser has no Google API dependency. Stub API imports
# so these unit tests can run without installing Google packages.
import types

google = types.ModuleType("google")
google.__path__ = []
oauth2 = types.ModuleType("google.oauth2")
oauth2.__path__ = []
credentials = types.ModuleType("google.oauth2.credentials")
credentials.Credentials = type("Credentials", (), {})
google.oauth2 = oauth2
oauth2.credentials = credentials

googleapiclient = types.ModuleType("googleapiclient")
googleapiclient.__path__ = []
discovery = types.ModuleType("googleapiclient.discovery")
discovery.build = lambda *args, **kwargs: None
errors = types.ModuleType("googleapiclient.errors")
errors.HttpError = type("HttpError", (Exception,), {})
googleapiclient.discovery = discovery
googleapiclient.errors = errors

sys.modules["google"] = google
sys.modules["google.oauth2"] = oauth2
sys.modules["google.oauth2.credentials"] = credentials
sys.modules["googleapiclient"] = googleapiclient
sys.modules["googleapiclient.discovery"] = discovery
sys.modules["googleapiclient.errors"] = errors

from inspect_meet_email import (
    parse_meeting_datetime,
    parse_meeting_datetime_from_title,
)


AMSTERDAM = ZoneInfo("Europe/Amsterdam")


class MastersMeetDatetimeTests(unittest.TestCase):

    def test_numeric_slash_date_with_gmt_offset(self):
        result = parse_meeting_datetime(
            "Professional &amp; Academic Communication Supervision "
            "– 2026/12/06 12:56 GMT+03:00 – Attendance"
        )

        self.assertEqual(
            result,
            datetime(2026, 12, 6, 10, 56, tzinfo=AMSTERDAM),
        )

    def test_spreadsheet_title_with_descriptive_prefix_and_gmt_offset(self):
        result = parse_meeting_datetime_from_title(
            "Professional &amp; Academic Communication Supervision "
            "– 2026/12/06 12:56 GMT+03:00 – Attendance"
        )

        self.assertEqual(
            result,
            datetime(2026, 12, 6, 10, 56, tzinfo=AMSTERDAM),
        )

    def test_legacy_leading_spreadsheet_title_timestamp(self):
        result = parse_meeting_datetime_from_title(
            "2026-12-06 12:56 Attendance"
        )

        self.assertEqual(
            result,
            datetime(2026, 12, 6, 12, 56, tzinfo=AMSTERDAM),
        )

    def test_spreadsheet_title_without_a_valid_timestamp_is_rejected(self):
        self.assertIsNone(
            parse_meeting_datetime_from_title(
                "Professional &amp; Academic Communication Supervision – Attendance"
            )
        )

    def test_numeric_hyphen_date_without_timezone(self):
        result = parse_meeting_datetime(
            "Supervision – 2026-12-06 12:56 – Attendance"
        )

        self.assertEqual(
            result,
            datetime(2026, 12, 6, 12, 56, tzinfo=AMSTERDAM),
        )

    def test_numeric_timestamp_with_negative_offset(self):
        result = parse_meeting_datetime(
            "Meeting – 2026/05/06 13:01 GMT-03:00"
        )

        self.assertEqual(
            result,
            datetime(2026, 5, 6, 18, 1, tzinfo=AMSTERDAM),
        )

    def test_original_meet_subject_format_remains_supported(self):
        result = parse_meeting_datetime(
            "Meeting records: 11 Aug 2026 at 6:58 PM CEST"
        )

        self.assertEqual(
            result,
            datetime(2026, 8, 11, 18, 58, tzinfo=AMSTERDAM),
        )

    def test_original_format_with_gmt_offset(self):
        result = parse_meeting_datetime(
            "Meeting records: 6 May 2026 at 1:01 PM GMT-03:00"
        )

        self.assertEqual(
            result,
            datetime(2026, 5, 6, 18, 1, tzinfo=AMSTERDAM),
        )

    def test_invalid_calendar_date_is_rejected(self):
        self.assertIsNone(
            parse_meeting_datetime(
                "Supervision – 2026/02/30 12:56 GMT+03:00"
            )
        )

    def test_invalid_timezone_offset_is_rejected(self):
        self.assertIsNone(
            parse_meeting_datetime(
                "Supervision – 2026/12/06 12:56 GMT+25:00"
            )
        )

    def test_empty_subject_is_rejected(self):
        self.assertIsNone(parse_meeting_datetime(""))


if __name__ == "__main__":
    unittest.main(verbosity=2)

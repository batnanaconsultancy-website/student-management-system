import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

from data_processor import StudentDataProcessor, parse_qwasar_progress


class FakeUpsert:
    def __init__(self, client, row):
        self.client = client
        self.row = row

    def execute(self):
        if self.row["track_slug"] in self.client.fail_slugs:
            raise RuntimeError("simulated row failure")
        self.client.rows[(self.row["student_id"], self.row["track_slug"])] = self.row
        return SimpleNamespace(data=[self.row])


class FakeTable:
    def __init__(self, client):
        self.client = client

    def upsert(self, row, on_conflict=None):
        assert on_conflict == "student_id,track_slug"
        return FakeUpsert(self.client, row)


class FakeClient:
    def __init__(self):
        self.rows = {}
        self.fail_slugs = set()

    def from_(self, table):
        assert table == "student_extra_track_progress"
        return FakeTable(self)


class TestExtraTrackProgress(unittest.TestCase):
    def test_progress_parser_accepts_both_dict_keys_and_strings(self):
        self.assertEqual(parse_qwasar_progress("75%"), 75.0)
        self.assertEqual(parse_qwasar_progress("42"), 42.0)
        self.assertEqual(parse_qwasar_progress({"completion_percentage": 88}), 88.0)
        self.assertEqual(parse_qwasar_progress({"progress_percentage": "63%"}), 63.0)
        self.assertIsNone(parse_qwasar_progress("Unknown"))
        self.assertIsNone(parse_qwasar_progress("not-a-number"))
        self.assertIsNone(parse_qwasar_progress("101%"))

    def setUp(self):
        self.client = FakeClient()
        self.processor = StudentDataProcessor.__new__(StudentDataProcessor)
        self.processor.supabase = self.client
        self.processor.student_details_map = {
            "student-1": {
                "username": "student-one",
                "email": "student@example.test",
                "first_name": "Student",
                "last_name": "One",
            }
        }

    def test_ai_engineering_is_recorded_only_for_ai_ml_and_se(self):
        student = {
            "name": "student-one",
            "season_progress": {"Season 2 Ai Engineering": {"completion_percentage": 71}},
            "qwasar_project_observations": [{
                "track_slug": "season-02-ai-engineering",
                "project_slug": "ds-quest00-ai-s2",
                "project_name": "Ds Quest00 Ai S2",
                "project_url": "https://qwasar.example/project",
                "completion_status": "COMPLETED",
            }],
        }
        ai_ml_id = "bd715dd5-dc5a-414a-98f9-660274fd60e0"
        ds_id = "c266131f-8e5e-4f39-9711-54523d65ea24"
        self.processor._capture_extra_track_progress(student, "student-1", ai_ml_id, {})
        self.processor._capture_extra_track_progress(student, "student-1", ds_id, {})
        self.assertIn(("student-1", "season-02-ai-engineering"), self.client.rows)
        row = self.client.rows[("student-1", "season-02-ai-engineering")]
        self.assertEqual(row["progress_percentage"], 71.0)
        self.assertEqual(row["observed_projects"][0]["completion_status"], "COMPLETED")
        self.assertEqual(len(self.client.rows), 1)

    def test_arc02_is_extra_only_outside_primary_software_engineering(self):
        student = {
            "name": "student-one",
            "season_progress": {"Season 01 Arc 02": "85%"},
            "qwasar_project_observations": [{
                "track_slug": "season-01-arc-02",
                "project_slug": "my-blockchain",
                "project_name": "My Blockchain",
                "completion_status": "IN_PROGRESS",
            }],
        }
        self.processor._capture_extra_track_progress(
            student, "student-1", "bd715dd5-dc5a-414a-98f9-660274fd60e0", {}
        )
        self.processor._capture_extra_track_progress(
            student, "student-1", "07bc935a-c743-4cab-b10c-a1d231eaf3e2",
            {"Season 01 Arc 02": "season-id"}
        )
        self.assertIn(("student-1", "season-01-arc-02"), self.client.rows)
        self.assertEqual(len(self.client.rows), 1)

    def test_one_failed_track_write_does_not_block_another(self):
        self.client.fail_slugs.add("season-02-ai-engineering")
        student = {
            "name": "student-one",
            "season_progress": {
                "Season 2 Ai Engineering": "50%",
                "Season 01 Arc 02": "60%",
            },
            "qwasar_project_observations": [],
        }
        self.processor._capture_extra_track_progress(
            student, "student-1", "bd715dd5-dc5a-414a-98f9-660274fd60e0", {}
        )
        self.assertIn(("student-1", "season-01-arc-02"), self.client.rows)


if __name__ == "__main__":
    unittest.main()

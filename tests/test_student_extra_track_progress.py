import sys
import unittest
from unittest.mock import patch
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
        key = (self.row["student_id"], self.row["track_slug"])
        existing = self.client.rows.get(key, {})
        saved = {**existing, **self.row}
        saved.setdefault("created_at", "2026-01-01T00:00:00+00:00")
        self.client.rows[key] = saved
        return SimpleNamespace(data=[saved])


class FakeSelect:
    def __init__(self, client):
        self.client = client
        self.student_id = None

    def select(self, columns):
        assert columns == "track_slug,created_at"
        return self

    def eq(self, column, value):
        assert column == "student_id"
        self.student_id = value
        return self

    def execute(self):
        return SimpleNamespace(data=[
            {"track_slug": row["track_slug"], "created_at": row.get("created_at")}
            for (student_id, _), row in self.client.rows.items()
            if student_id == self.student_id
        ])


class FakeTable:
    def __init__(self, client):
        self.client = client

    def select(self, columns):
        return FakeSelect(self.client).select(columns)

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

    def test_fullstack_is_recorded_as_an_se_extra_track(self):
        student = {
            "name": "student-one",
            "season_progress": {"Season 02 Fullstack": "76%"},
            "qwasar_project_observations": [{
                "track_slug": "season-02-fullstack",
                "project_slug": "js-quest01-fs",
                "project_name": "Js Quest01 Fs",
                "completion_status": "IN_PROGRESS",
            }],
        }
        self.processor._capture_extra_track_progress(
            student, "student-1", "07bc935a-c743-4cab-b10c-a1d231eaf3e2", {}
        )
        row = self.client.rows[("student-1", "season-02-fullstack")]
        self.assertEqual(row["progress_percentage"], 76.0)
        self.assertEqual(row["observed_projects"][0]["project_slug"], "js-quest01-fs")

    def test_all_five_season_03_tracks_are_recorded_including_zero_percent(self):
        program_id = "07bc935a-c743-4cab-b10c-a1d231eaf3e2"
        tracks = {
            "Season 03 Software Engineer CPP": ("season-03-software-engineer-cpp", "0%"),
            "Season 03 Software Engineer Golang": ("season-03-software-engineer-golang", "25%"),
            "Season 03 Software Engineer Rust": ("season-03-software-engineer-rust", "40%"),
            "Season 03 Backend": ("season-03-backend", "60%"),
            "Season 03 Fullstack Java": ("season-03-fullstack-java", "80%"),
        }
        student = {
            "name": "student-one",
            "season_progress": {
                label: percentage for label, (_, percentage) in tracks.items()
            },
            "qwasar_project_observations": [],
        }

        saved = self.processor._capture_extra_track_progress(
            student, "student-1", program_id, {"Season 03": "season03-id"}
        )

        self.assertEqual(saved, 5)
        self.assertEqual(len(self.client.rows), 5)
        for label, (slug, _) in tracks.items():
            self.assertIn(("student-1", slug), self.client.rows)
            self.assertEqual(self.client.rows[("student-1", slug)]["raw_track_label"], label)
        self.assertEqual(
            self.client.rows[("student-1", "season-03-software-engineer-cpp")]["progress_percentage"],
            0.0,
        )

    def test_first_seen_timestamp_is_preserved_and_new_tracks_share_scrape_time(self):
        program_id = "07bc935a-c743-4cab-b10c-a1d231eaf3e2"
        student = {
            "name": "student-one",
            "season_progress": {
                "Season 03 Software Engineer CPP": "0%",
                "Season 03 Software Engineer Golang": "0%",
            },
            "qwasar_project_observations": [],
        }

        self.processor._capture_extra_track_progress(
            student, "student-1", program_id, {"Season 03": "season03-id"}
        )
        cpp = self.client.rows[("student-1", "season-03-software-engineer-cpp")]
        golang = self.client.rows[("student-1", "season-03-software-engineer-golang")]
        self.assertEqual(cpp["created_at"], golang["created_at"])

        original_created_at = cpp["created_at"]
        student["season_progress"] = {"Season 03 Software Engineer CPP": "10%"}
        self.processor._capture_extra_track_progress(
            student, "student-1", program_id, {"Season 03": "season03-id"}
        )
        updated_cpp = self.client.rows[("student-1", "season-03-software-engineer-cpp")]
        self.assertEqual(updated_cpp["created_at"], original_created_at)
        self.assertEqual(updated_cpp["progress_percentage"], 10.0)

    def test_software_engineering_language_tracks_are_not_recorded_for_ai_ml(self):
        student = {
            "name": "student-one",
            "season_progress": {
                "Season 03 Software Engineer CPP": "0%",
                "Season 03 Software Engineer Golang": "20%",
                "Season 03 Software Engineer Rust": "30%",
            },
            "qwasar_project_observations": [],
        }

        saved = self.processor._capture_extra_track_progress(
            student, "student-1", "bd715dd5-dc5a-414a-98f9-660274fd60e0", {}
        )

        self.assertEqual(saved, 0)
        self.assertEqual(self.client.rows, {})

    def test_ai_ml_season_03_tracks_are_captured_individually(self):
        track_labels = {
            "Season 03 Data Science": "10%",
            "Season 03 Machine Learning": "20%",
            "Season 03 Agentic AI": "30%",
            "Season 03 AI Application Developer": "40%",
            "Season 03 AI Engineering": "50%",
            "Season 03 Backend": "60%",
            "Season 03 Fullstack Java": "70%",
        }
        observations = [{
            "track_slug": "season-03-machine-learning",
            "project_slug": "visa-for-lisa",
            "project_name": "Visa For Lisa",
            "project_url": "https://qwasar.example/project",
            "completion_status": "COMPLETED",
        }]
        student = {
            "name": "student-one",
            "season_progress": track_labels,
            "qwasar_project_observations": observations,
        }

        saved = self.processor._capture_extra_track_progress(
            student, "student-1", "bd715dd5-dc5a-414a-98f9-660274fd60e0", {}
        )

        expected_slugs = {
            "season-03-data-science",
            "season-03-machine-learning",
            "season-03-agentic-ai",
            "season-03-ai-application-developer",
            "season-03-ai-engineering",
            "season-03-backend",
            "season-03-fullstack-java",
        }
        self.assertEqual(saved, 7)
        self.assertEqual(
            {slug for (_, slug) in self.client.rows},
            expected_slugs,
        )
        ml_row = self.client.rows[("student-1", "season-03-machine-learning")]
        self.assertEqual(ml_row["progress_percentage"], 20.0)
        self.assertEqual(
            ml_row["observed_projects"][0]["project_slug"],
            "visa-for-lisa",
        )
        for slug in expected_slugs - {"season-03-machine-learning"}:
            self.assertEqual(
                self.client.rows[("student-1", slug)]["observed_projects"],
                [],
            )

    def test_season_03_track_cards_never_enter_primary_season_progress(self):
        program_id = "07bc935a-c743-4cab-b10c-a1d231eaf3e2"
        self.processor.student_id_map = {"student-one": "student-1"}
        self.processor.student_program_map = {"student-1": program_id}
        self.processor.seasons_by_program = {
            program_id: {"Season 03": "season03-id"}
        }
        student = {
            "name": "student-one",
            "season_progress": {
                "Season 03 Software Engineer CPP": "0%",
                "Season 03 Software Engineer Golang": "20%",
                "Season 03 Software Engineer Rust": "30%",
                "Season 03 Backend": "40%",
                "Season 03 Fullstack Java": "50%",
            },
            "qwasar_project_observations": [],
        }

        with patch("data_processor.safe_upsert") as mock_upsert:
            self.processor.update_season_progress([student])

        mock_upsert.assert_not_called()
        self.assertEqual(len(self.client.rows), 5)
        self.assertTrue(all(
            key[1].startswith("season-03-") for key in self.client.rows
        ))

    def _infer_season_02_current_season(self, season_02_progress):
        program_id = "07bc935a-c743-4cab-b10c-a1d231eaf3e2"
        seasons = [
            {"id": "preseason-id", "name": "Preseason", "order": 1},
            {"id": "arc01-id", "name": "Season 01 Arc 01", "order": 2},
            {"id": "arc02-id", "name": "Season 01 Arc 02", "order": 3},
            {"id": "season02-id", "name": "Season 02", "order": 4},
            {"id": "season03-id", "name": "Season 03", "order": 5},
        ]
        self.processor.student_id_map = {"student-one": "student-1"}
        self.processor.student_program_map = {"student-1": program_id}
        self.processor.seasons_by_program = {
            program_id: {season["name"]: season["id"] for season in seasons}
        }
        self.processor.ordered_seasons_by_program = {program_id: seasons}
        progress = {
            "Preseason": "100%",
            "Season 01 Arc 01": "100%",
            "Season 01 Arc 02": "100%",
            **season_02_progress,
        }
        updates = []
        with patch(
            "data_processor.safe_update",
            side_effect=lambda client, table, rows: updates.extend(rows),
        ):
            self.processor.update_student_extra_data([{
                "name": "student-one",
                "season_progress": progress,
            }])
        return updates[0]["current_season_id"]

    def test_any_chosen_season_02_track_at_75_percent_advances_to_season_03(self):
        self.assertEqual(self._infer_season_02_current_season({
            "Season 02 Software Engineer": "40%",
            "Season 02 Fullstack": "75%",
        }), "season03-id")

    def test_student_below_75_percent_on_all_chosen_tracks_remains_in_season_02(self):
        self.assertEqual(self._infer_season_02_current_season({
            "Season 02 Software Engineer": "70%",
            "Season 02 Fullstack": "74%",
        }), "season02-id")

    def test_primary_track_at_75_percent_advances_even_if_extra_track_is_incomplete(self):
        self.assertEqual(self._infer_season_02_current_season({
            "Season 02 Software Engineer": "75%",
            "Season 02 Fullstack": "0%",
        }), "season03-id")

    def test_fullstack_alone_can_qualify_for_season_03(self):
        self.assertEqual(
            self._infer_season_02_current_season({"Season 02 Fullstack": "75%"}),
            "season03-id",
        )

    def test_unknown_season_02_label_cannot_qualify_for_season_03(self):
        self.assertEqual(
            self._infer_season_02_current_season({"Season 02 Unrecognized Track": "100%"}),
            "season02-id",
        )

    def test_season_01_arc_02_progress_cannot_qualify_as_season_02(self):
        self.assertEqual(self._infer_season_02_current_season({
            "Season 01 Arc 02": "100%",
            "Season 02 Software Engineer": "40%",
        }), "season02-id")

    def test_ai_engineering_extra_track_can_qualify_se_students(self):
        self.assertEqual(
            self._infer_season_02_current_season({"Season 2 Ai Engineering": "75%"}),
            "season03-id",
        )

    def test_unknown_season_02_label_is_reported_and_excluded_from_primary_progress(self):
        from contextlib import redirect_stdout
        from io import StringIO

        program_id = "07bc935a-c743-4cab-b10c-a1d231eaf3e2"
        self.processor.student_id_map = {"student-one": "student-1"}
        self.processor.student_program_map = {"student-1": program_id}
        self.processor.seasons_by_program = {
            program_id: {"Season 02": "season02-id"}
        }
        self.processor.student_details_map = {"student-1": {
            "username": "student-one",
            "email": "student@example.test",
            "first_name": "Student",
            "last_name": "One",
        }}
        self.processor.EXTRA_TRACKS = StudentDataProcessor.EXTRA_TRACKS

        student = {
            "name": "student-one",
            "season_progress": {
                "Season 02 Backend Engineering": "68%",
            },
            "qwasar_project_observations": [],
        }

        output = StringIO()
        with patch("data_processor.safe_upsert") as mock_upsert, redirect_stdout(output):
            self.processor.update_season_progress([student])

        mock_upsert.assert_not_called()
        self.assertIn("[UNRECOGNIZED QWASAR SEASON]", output.getvalue())
        self.assertIn("Season 02 Backend Engineering", output.getvalue())
        self.assertIn("68%", output.getvalue())
        self.assertNotIn("student_season_progress", output.getvalue())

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

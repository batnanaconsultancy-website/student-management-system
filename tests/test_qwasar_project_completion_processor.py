import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

from data_processor import ProjectCompletionProcessor, QwasarScraper


PROGRAM_ID = "program-1"
STUDENT_ID = "student-1"
PROJECT_ID = "project-1"
SEASON_ID = "season-1"


def approved_mapping():
    return {
        "mapping_id": "program-1|track-a|project-a",
        "program_id": PROGRAM_ID,
        "track_slug": "track-a",
        "season_id": SEASON_ID,
        "project_slug": "project-a",
        "sis_project_id": PROJECT_ID,
        "approval_status": "APPROVED",
        "approval": {
            "approved_by": "curriculum-admin",
            "approved_at": "2026-10-01T00:00:00Z",
        },
    }


class FakeQuery:
    def __init__(self, client, table):
        self.client = client
        self.table = table
        self.filters = []

    def select(self, columns):
        return self

    def in_(self, column, values):
        self.filters.append((column, set(values)))
        return self

    def execute(self):
        rows = list(self.client.tables.get(self.table, []))
        for column, values in self.filters:
            rows = [row for row in rows if row.get(column) in values]
        return SimpleNamespace(data=rows)


class FakeRPC:
    def __init__(self, client, name, params):
        self.client = client
        self.name = name
        self.params = params

    def execute(self):
        self.client.rpc_calls.append({
            "name": self.name,
            "params": self.params,
        })

        if self.client.rpc_error:
            raise self.client.rpc_error

        if self.name != "apply_qwasar_project_completion_batch":
            raise AssertionError(f"Unexpected RPC: {self.name}")

        # Prepare changes separately, simulating one atomic database operation.
        current = [
            dict(row)
            for row in self.client.tables["student_project_completion"]
        ]
        changed = 0

        grouped = {}
        for item in self.params["p_records"]:
            key = (item["student_id"], item["project_id"])
            status = item["status"]
            if status not in ("COMPLETED", "IN_PROGRESS"):
                raise ValueError("Invalid completion status")
            if key not in grouped or status == "COMPLETED":
                grouped[key] = status

        for (student_id, project_id), status in grouped.items():
            existing = next(
                (
                    row for row in current
                    if row["student_id"] == student_id
                    and row["project_id"] == project_id
                ),
                None,
            )

            if existing is None:
                current.append({
                    "student_id": student_id,
                    "project_id": project_id,
                    "is_completed": status == "COMPLETED",
                    "grade": None,
                    "completed_at": None,
                })
                changed += 1
            elif status == "COMPLETED" and existing["is_completed"] is not True:
                # Promote only the boolean. Preserve grade and completed_at.
                existing["is_completed"] = True
                changed += 1
            # IN_PROGRESS never modifies an existing row.

        self.client.tables["student_project_completion"] = current
        return SimpleNamespace(data=changed)


class FakeClient:
    def __init__(self, tables):
        self.tables = tables
        self.rpc_calls = []
        self.rpc_error = None

    def from_(self, table):
        return FakeQuery(self, table)

    def rpc(self, name, params):
        return FakeRPC(self, name, params)


class TestApprovedQwasarProjectCompletionProcessor(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.registry_path = Path(self.temp_dir.name) / "approved.json"
        self.write_registry([approved_mapping()])

        self.client = FakeClient({
            "students": [{
                "id": STUDENT_ID,
                "username": "student-one",
                "program_id": PROGRAM_ID,
            }],
            "projects": [{
                "id": PROJECT_ID,
                "program_id": PROGRAM_ID,
                "season_id": SEASON_ID,
            }],
            "seasons": [{
                "id": SEASON_ID,
                "program_id": PROGRAM_ID,
            }],
            "student_project_completion": [],
        })

        self.processor = ProjectCompletionProcessor(
            self.client,
            registry_path=self.registry_path,
        )

    def tearDown(self):
        self.temp_dir.cleanup()

    def write_registry(self, mappings):
        self.registry_path.write_text(json.dumps({
            "schema_version": 1,
            "mapping_count": len(mappings),
            "mappings": mappings,
        }), encoding="utf-8")

    def scrape(self, observations):
        return [{
            "name": "student-one",
            "qwasar_project_observations": observations,
        }]

    def observation(self, status, **overrides):
        result = {
            "username": "student-one",
            "track_slug": "track-a",
            "project_slug": "project-a",
            "completion_status": status,
            "solution_verification_status": (
                "VERIFIED_APPROVED" if status == "COMPLETED" else "UNVERIFIED"
            ),
        }
        result.update(overrides)
        return result

    def existing_row(self, completed, grade=72, completed_at="2026-07-01T00:00:00Z"):
        return {
            "id": "completion-1",
            "student_id": STUDENT_ID,
            "project_id": PROJECT_ID,
            "is_completed": completed,
            "grade": grade,
            "completed_at": completed_at,
        }

    def test_empty_registry_is_no_op(self):
        self.write_registry([])
        processor = ProjectCompletionProcessor(
            self.client, registry_path=self.registry_path
        )
        self.assertFalse(
            processor.update_project_completion(
                self.scrape([self.observation("COMPLETED")])
            )
        )
        self.assertEqual(self.client.rpc_calls, [])

    def test_rejects_unapproved_mapping(self):
        mapping = approved_mapping()
        mapping["approval_status"] = "PENDING_CURRICULUM_APPROVAL"
        self.write_registry([mapping])
        with self.assertRaisesRegex(ValueError, "not marked APPROVED"):
            ProjectCompletionProcessor(
                self.client, registry_path=self.registry_path
            )

    def test_rejects_duplicate_identity(self):
        mapping = approved_mapping()
        duplicate = dict(mapping, mapping_id="another-id")
        self.write_registry([mapping, duplicate])
        with self.assertRaisesRegex(ValueError, "Duplicate approved Qwasar identity"):
            ProjectCompletionProcessor(
                self.client, registry_path=self.registry_path
            )

    def test_completed_observation_calls_rpc_and_inserts_completed_row(self):
        result = self.processor.update_project_completion(
            self.scrape([self.observation("COMPLETED")])
        )
        self.assertTrue(result)
        self.assertEqual(len(self.client.rpc_calls), 1)
        call = self.client.rpc_calls[0]
        self.assertEqual(call["name"], "apply_qwasar_project_completion_batch")
        self.assertEqual(call["params"]["p_records"], [{
            "student_id": STUDENT_ID,
            "project_id": PROJECT_ID,
            "status": "COMPLETED",
        }])
        row = self.client.tables["student_project_completion"][0]
        self.assertTrue(row["is_completed"])

    def test_in_progress_observation_is_ignored(self):
        self.assertFalse(
            self.processor.update_project_completion(
                self.scrape([self.observation("IN_PROGRESS")])
            )
        )
        self.assertEqual(self.client.rpc_calls, [])
        self.assertEqual(self.client.tables["student_project_completion"], [])

    def test_completed_observation_without_verified_approval_is_ignored(self):
        self.assertFalse(
            self.processor.update_project_completion(
                self.scrape([
                    self.observation(
                        "COMPLETED",
                        solution_verification_status="UNVERIFIED",
                    )
                ])
            )
        )
        self.assertEqual(self.client.rpc_calls, [])
        self.assertEqual(self.client.tables["student_project_completion"], [])

    def test_verified_but_not_approved_solution_is_ignored(self):
        self.assertFalse(
            self.processor.update_project_completion(
                self.scrape([
                    self.observation(
                        "COMPLETED",
                        solution_verification_status="VERIFIED_NOT_APPROVED",
                    )
                ])
            )
        )
        self.assertEqual(self.client.rpc_calls, [])
        self.assertEqual(self.client.tables["student_project_completion"], [])

    def test_completed_wins_when_both_statuses_are_observed(self):
        self.assertTrue(self.processor.update_project_completion(self.scrape([
            self.observation("IN_PROGRESS"),
            self.observation("COMPLETED"),
        ])))
        records = self.client.rpc_calls[0]["params"]["p_records"]
        self.assertEqual(len(records), 1)
        self.assertEqual(records[0]["status"], "COMPLETED")
        self.assertTrue(self.client.tables["student_project_completion"][0]["is_completed"])

    def test_in_progress_never_downgrades_existing_completed_row(self):
        original = self.existing_row(True, 95, "2026-08-01T00:00:00Z")
        self.client.tables["student_project_completion"] = [dict(original)]

        self.assertFalse(
            self.processor.update_project_completion(
                self.scrape([self.observation("IN_PROGRESS")])
            )
        )
        self.assertEqual(self.client.rpc_calls, [])
        self.assertEqual(self.client.tables["student_project_completion"], [original])

    def test_completed_promotes_incomplete_without_overwriting_metadata(self):
        original = self.existing_row(False, 72, "2026-07-01T00:00:00Z")
        self.client.tables["student_project_completion"] = [dict(original)]

        self.assertTrue(
            self.processor.update_project_completion(
                self.scrape([self.observation("COMPLETED")])
            )
        )
        row = self.client.tables["student_project_completion"][0]
        self.assertTrue(row["is_completed"])
        self.assertEqual(row["grade"], 72)
        self.assertEqual(row["completed_at"], "2026-07-01T00:00:00Z")

    def test_rpc_failure_is_reported(self):
        self.client.rpc_error = RuntimeError("simulated RPC failure")
        with self.assertRaisesRegex(RuntimeError, "Atomic Qwasar completion update failed"):
            self.processor.update_project_completion(
                self.scrape([self.observation("COMPLETED")])
            )
        self.assertEqual(self.client.tables["student_project_completion"], [])

    def test_rejects_project_from_another_programme(self):
        self.client.tables["projects"][0]["program_id"] = "other-program"
        self.assertFalse(
            self.processor.update_project_completion(
                self.scrape([self.observation("COMPLETED")])
            )
        )
        self.assertEqual(self.client.rpc_calls, [])

    def test_rejects_season_from_another_programme(self):
        self.client.tables["seasons"][0]["program_id"] = "other-program"
        self.assertFalse(
            self.processor.update_project_completion(
                self.scrape([self.observation("COMPLETED")])
            )
        )
        self.assertEqual(self.client.rpc_calls, [])

    def test_rejects_project_assigned_to_different_season(self):
        self.client.tables["projects"][0]["season_id"] = "other-season"
        self.assertFalse(
            self.processor.update_project_completion(
                self.scrape([self.observation("COMPLETED")])
            )
        )
        self.assertEqual(self.client.rpc_calls, [])

    def test_does_not_use_legacy_display_name_fields(self):
        self.assertFalse(self.processor.update_project_completion([{
            "name": "student-one",
            "completed_projects": ["Project A"],
            "ongoing_projects": [],
        }]))
        self.assertEqual(self.client.rpc_calls, [])

    def test_rejects_observation_username_mismatch(self):
        self.assertFalse(
            self.processor.update_project_completion(
                self.scrape([
                    self.observation("COMPLETED", username="someone-else")
                ])
            )
        )
        self.assertEqual(self.client.rpc_calls, [])


    def test_dry_run_previews_records_without_rpc_or_database_changes(self):
        original = self.existing_row(False, 72, "2026-07-01T00:00:00Z")
        self.client.tables["student_project_completion"] = [dict(original)]

        result = self.processor.update_project_completion(
            self.scrape([self.observation("COMPLETED")]),
            dry_run=True,
        )

        self.assertTrue(result)
        self.assertEqual(self.client.rpc_calls, [])
        self.assertEqual(
            self.client.tables["student_project_completion"],
            [original],
        )


class FakeHTTPResponse:
    def __init__(self, url, html="", status_code=200, headers=None):
        self.url = url
        self.text = html
        self.status_code = status_code
        self.headers = headers or {}

    def raise_for_status(self):
        return None


class TestQwasarSolutionPageVerifier(unittest.TestCase):
    TRACK = "track-a"
    USER_ID = "1380-student-one"
    PROJECT = "project-a"
    PROJECT_PATH = (
        f"/tracks/{TRACK}/track_users/{USER_ID}/projects/{PROJECT}"
    )
    SOLUTION_URL = (
        "https://upskill.us.qwasar.io"
        f"{PROJECT_PATH}/project_solutions"
    )

    def setUp(self):
        env = patch.dict(os.environ, {
            "SCRAPER_USERNAME": "test-user",
            "SCRAPER_PASSWORD": "test-password",
        })
        env.start()
        self.addCleanup(env.stop)

        self.scraper = QwasarScraper(supabase_client=object())
        self.scraper.login = lambda: True
        self.scraper.get_session_cookies = lambda: {"_session_id": "test"}

    def observation(self, **overrides):
        result = {
            "username": "student-one",
            "track_slug": self.TRACK,
            "track_user_id": self.USER_ID,
            "project_slug": self.PROJECT,
            "project_url": self.PROJECT_PATH,
            "completion_status": "COMPLETED",
        }
        result.update(overrides)
        return result

    def student_data(self, observation):
        return [{
            "name": "student-one",
            "qwasar_project_observations": [observation],
        }]

    def html(self, *statuses):
        containers = "".join(
            f'<div class="container mb-8">'
            f'<h2>Solution {index}</h2>'
            f'<h4>Project Status: {status}</h4>'
            f'</div>'
            for index, status in enumerate(statuses)
        )
        return f"<html><body>{containers}</body></html>"

    def verify_with_html(self, html):
        response = FakeHTTPResponse(self.SOLUTION_URL, html)
        with patch("data_processor.requests.get", return_value=response) as get:
            data = self.student_data(self.observation())
            self.scraper.verify_project_solution_observations(
                data,
                {( "program-1", self.TRACK, self.PROJECT )},
                {"student-one": "program-1"},
            )
        return data[0]["qwasar_project_observations"][0], get

    def test_explicit_approved_status_is_verified(self):
        observation, request = self.verify_with_html(self.html("approved"))
        self.assertEqual(
            observation["solution_verification_status"],
            "VERIFIED_APPROVED",
        )
        self.assertEqual(
            observation["solution_verification_evidence"],
            [{"solution_index": 0, "status": "approved"}],
        )
        request.assert_called_once()

    def test_external_redirect_is_rejected_before_external_request(self):
        redirect = FakeHTTPResponse(
            self.SOLUTION_URL,
            status_code=302,
            headers={"Location": "https://example.com/collect"},
        )
        data = self.student_data(self.observation())
        with patch(
            "data_processor.requests.get",
            return_value=redirect,
        ) as get:
            self.scraper.verify_project_solution_observations(
                data,
                {("program-1", self.TRACK, self.PROJECT)},
                {"student-one": "program-1"},
            )

        observation = data[0]["qwasar_project_observations"][0]
        self.assertEqual(
            observation["solution_verification_status"],
            "UNVERIFIED",
        )
        self.assertIn("not trusted", observation["solution_verification_error"])
        get.assert_called_once()
        self.assertEqual(get.call_args.args[0], "https://upskill.us.qwasar.io" + self.PROJECT_PATH)
        self.assertFalse(get.call_args.kwargs["allow_redirects"])

    def test_same_host_redirect_is_followed_and_verified(self):
        canonical_url = self.SOLUTION_URL
        redirect = FakeHTTPResponse(
            self.SOLUTION_URL,
            status_code=302,
            headers={"Location": canonical_url},
        )
        final = FakeHTTPResponse(canonical_url, self.html("approved"))
        data = self.student_data(self.observation())
        with patch(
            "data_processor.requests.get",
            side_effect=[redirect, final],
        ) as get:
            self.scraper.verify_project_solution_observations(
                data,
                {("program-1", self.TRACK, self.PROJECT)},
                {"student-one": "program-1"},
            )

        observation = data[0]["qwasar_project_observations"][0]
        self.assertEqual(
            observation["solution_verification_status"],
            "VERIFIED_APPROVED",
        )
        self.assertEqual(get.call_count, 2)
        self.assertTrue(
            all(call.kwargs["allow_redirects"] is False for call in get.call_args_list)
        )

    def test_started_status_is_verified_not_approved(self):
        observation, _ = self.verify_with_html(self.html("started"))
        self.assertEqual(
            observation["solution_verification_status"],
            "VERIFIED_NOT_APPROVED",
        )

    def test_any_approved_solution_qualifies_when_another_is_started(self):
        observation, _ = self.verify_with_html(
            self.html("started", "approved")
        )
        self.assertEqual(
            observation["solution_verification_status"],
            "VERIFIED_APPROVED",
        )
        self.assertEqual(len(observation["solution_verification_evidence"]), 2)

    def test_missing_status_is_unverified(self):
        observation, _ = self.verify_with_html(
            '<div class="container mb-8"><h2>Solution 0</h2></div>'
        )
        self.assertEqual(
            observation["solution_verification_status"],
            "UNVERIFIED",
        )
        self.assertIn("missing or ambiguous", observation["solution_verification_error"])

    def test_ambiguous_status_is_unverified(self):
        html = (
            '<div class="container mb-8"><h2>Solution 0</h2>'
            '<h4>Project Status: approved</h4>'
            '<h4>Project Status: started</h4></div>'
        )
        observation, _ = self.verify_with_html(html)
        self.assertEqual(
            observation["solution_verification_status"],
            "UNVERIFIED",
        )

    def test_wrong_host_is_rejected_without_request(self):
        observation = self.observation(
            project_url="https://example.com" + self.PROJECT_PATH
        )
        data = self.student_data(observation)
        with patch("data_processor.requests.get") as get:
            self.scraper.verify_project_solution_observations(
                data,
                {("program-1", self.TRACK, self.PROJECT)},
                {"student-one": "program-1"},
            )
        self.assertEqual(
            observation["solution_verification_status"],
            "UNVERIFIED",
        )
        self.assertIn("invalid", observation["solution_verification_error"])
        get.assert_not_called()

    def test_malformed_identity_is_rejected_without_request(self):
        observation = self.observation(track_user_id=["invalid"])
        data = self.student_data(observation)
        with patch("data_processor.requests.get") as get:
            self.scraper.verify_project_solution_observations(
                data,
                {("program-1", self.TRACK, self.PROJECT)},
                {"student-one": "program-1"},
            )
        self.assertEqual(
            observation["solution_verification_status"],
            "UNVERIFIED",
        )
        self.assertIn("invalid project identity", observation["solution_verification_error"])
        get.assert_not_called()

    def test_no_matching_approved_observations_skips_login(self):
        self.scraper.login = lambda: (_ for _ in ()).throw(
            AssertionError("Login must not be attempted")
        )
        data = self.student_data(self.observation())
        result = self.scraper.verify_project_solution_observations(
            data,
            set(),
            {"student-one": "program-1"},
        )
        self.assertIs(result, data)
        self.assertEqual(
            data[0]["qwasar_project_observations"][0]["solution_verification_status"],
            "UNVERIFIED",
        )



if __name__ == "__main__":
    unittest.main()

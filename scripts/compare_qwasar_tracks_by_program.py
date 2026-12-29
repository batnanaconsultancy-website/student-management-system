"""
Read-only comparison of SIS programmes against Qwasar profile tracks.

- Samples two students per SIS programme.
- Reads students from Supabase.
- Fetches Qwasar profile pages only.
- Does not inspect individual project pages.
- Does not write to SIS or Qwasar.
- Saves a separate JSON diagnostic report.
"""

import json
import os
import re
import shlex
import subprocess
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path
from urllib.parse import urlparse

import requests
from bs4 import BeautifulSoup
from dotenv import load_dotenv


ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / "scripts"

sys.path.insert(0, str(SCRIPTS))

load_dotenv(ROOT / ".env")

from data_processor import QwasarScraper


SAMPLE_SIZE_PER_PROGRAMME = 2
REQUEST_TIMEOUT = 30
REQUEST_DELAY_SECONDS = 1

OUTPUT_PATH = ROOT / "qwasar_programme_track_comparison.json"

PROFILE_BASE_URL = "https://upskill.us.qwasar.io/users"


def extract_profile_tracks(html):
    """Extract unique Qwasar track slugs and project counts from a profile."""

    soup = BeautifulSoup(html, "html.parser")

    track_projects = defaultdict(set)

    pattern = re.compile(
        r"/tracks/([^/]+)/track_users/[^/]+/projects/([^/?#]+)"
    )

    for link in soup.find_all("a", href=True):
        match = pattern.search(link["href"])

        if not match:
            continue

        track = match.group(1)
        project_slug = match.group(2)

        track_projects[track].add(project_slug)

    return {
        track: {
            "project_count": len(projects),
            "project_slugs": sorted(projects),
        }
        for track, projects in sorted(track_projects.items())
    }



def fetch_students_read_only():
    """Fetch student identities through a read-only request executed on the VPS."""
    remote_python = r"""
import json
from pathlib import Path
from urllib.parse import urlparse
import requests

values = {}
for line in Path("/opt/supabase/docker/.env").read_text().splitlines():
    line = line.strip()
    if not line or line.startswith("#") or "=" not in line:
        continue
    key, value = line.split("=", 1)
    values[key.strip()] = value.strip().strip('"').strip("'")

parsed = urlparse(values["API_EXTERNAL_URL"].rstrip("/"))
base_url = f"{parsed.scheme}://{parsed.netloc}"
service_key = values["SERVICE_ROLE_KEY"]
import re

page_size = 500

def fetch_all_rows(table, select, order):
    rows = []
    offset = 0
    expected_total = None

    while expected_total is None or offset < expected_total:
        response = requests.get(
            f"{base_url}/rest/v1/{table}",
            headers={
                "apikey": service_key,
                "Authorization": f"Bearer {service_key}",
                "Accept": "application/json",
                "Range-Unit": "items",
                "Range": f"{offset}-{offset + page_size - 1}",
                "Prefer": "count=exact",
            },
            params={"select": select, "order": order},
            timeout=30,
        )
        response.raise_for_status()
        page = response.json()

        if not isinstance(page, list):
            raise RuntimeError(
                f"Supabase returned an unexpected {table} response"
            )

        content_range = response.headers.get("Content-Range", "")
        match = re.fullmatch(r"(\d+)-(\d+)/(\d+|\*)", content_range)
        empty_match = re.fullmatch(r"\*/(\d+)", content_range)

        if match:
            page_start, page_end = int(match.group(1)), int(match.group(2))
            total_text = match.group(3)
            if total_text == "*":
                raise RuntimeError(
                    f"Supabase did not provide an exact row count for {table}"
                )
            total = int(total_text)

            if page_start != offset or page_end - page_start + 1 != len(page):
                raise RuntimeError(
                    f"Supabase returned an inconsistent page range for {table}: "
                    f"{content_range}, received {len(page)} rows"
                )
        elif empty_match and offset == 0 and not page:
            total = int(empty_match.group(1))
            if total != 0:
                raise RuntimeError(
                    f"Supabase returned an empty first page for non-empty {table}"
                )
        else:
            raise RuntimeError(
                f"Supabase returned a missing or invalid Content-Range "
                f"for {table}: {content_range!r}"
            )

        if expected_total is None:
            expected_total = total
        elif total != expected_total:
            raise RuntimeError(
                f"Supabase row count changed while fetching {table}: "
                f"expected {expected_total}, now reports {total}"
            )

        if offset + len(page) > expected_total:
            raise RuntimeError(
                f"Supabase returned more rows than its reported total for {table}"
            )

        rows.extend(page)
        offset += len(page)

        if offset < expected_total and not page:
            raise RuntimeError(
                f"Supabase pagination stopped early for {table}: "
                f"retrieved {offset} of {expected_total} rows"
            )

    if len(rows) != expected_total:
        raise RuntimeError(
            f"Incomplete {table} retrieval: got {len(rows)} "
            f"of {expected_total} rows"
        )

    return rows

records = fetch_all_rows(
    "students",
    "id,username,program_id,cohort_id",
    "username.asc",
)
programmes = fetch_all_rows(
    "programs",
    "id,name",
    "name.asc",
)

print(json.dumps({"students": records, "programmes": programmes}))
"""

    remote_command = "python3 -c " + shlex.quote(remote_python)

    ssh_target = os.getenv("SIS_SSH_TARGET", "root@31.97.34.52").strip()
    if not ssh_target or ssh_target.startswith("-") or any(
        character.isspace() for character in ssh_target
    ):
        raise RuntimeError("SIS_SSH_TARGET must be a valid user@host target.")

    result = subprocess.run(
        ["ssh", ssh_target, remote_command],
        check=False,
        capture_output=True,
        text=True,
        timeout=120,
    )

    if result.returncode != 0:
        raise RuntimeError(
            "Could not retrieve SIS students through SSH. "
            f"SSH exit code: {result.returncode}. "
            f"Error: {result.stderr.strip()[:1000]}"
        )

    try:
        payload = json.loads(result.stdout)
        students = payload["students"]
        programme_names = {
            row["id"]: row["name"]
            for row in payload["programmes"]
            if row.get("id") and row.get("name")
        }
    except json.JSONDecodeError as exc:
        raise RuntimeError(
            "The VPS returned output that was not valid student JSON. "
            f"Output preview: {result.stdout[:500]!r}; "
            f"stderr: {result.stderr[:500]!r}"
        ) from exc

    if not isinstance(students, list):
        raise RuntimeError("The VPS student response was not a JSON list.")

    if not programme_names:
        raise RuntimeError("No SIS programmes were returned.")
    return students, programme_names


def main():
    print("QWASAR TRACK / SIS PROGRAMME COMPARISON")
    print("=" * 65)
    print("Mode: READ ONLY")
    print(f"Sample size per programme: {SAMPLE_SIZE_PER_PROGRAMME}")
    print()

    print("Fetching SIS students and programme names through read-only VPS SSH...")

    students, programme_names = fetch_students_read_only()

    print(f"SIS student records retrieved: {len(students)}")

    # Group students by programme.
    students_by_programme = defaultdict(list)

    for student in students:
        username = (student.get("username") or "").strip()
        program_id = student.get("program_id")

        if not username or not program_id:
            continue

        if program_id not in programme_names:
            continue

        students_by_programme[program_id].append(student)

    # Select a deterministic sample from each programme.
    selected = []

    for program_id, programme_name in sorted(
        programme_names.items(),
        key=lambda item: item[1].casefold(),
    ):
        candidates = students_by_programme.get(program_id, [])

        sample = candidates[:SAMPLE_SIZE_PER_PROGRAMME]

        print(
            f"{programme_name}: "
            f"{len(candidates)} eligible students; "
            f"{len(sample)} selected"
        )

        for student in sample:
            selected.append({
                "student_id": student["id"],
                "username": student["username"],
                "program_id": program_id,
                "program_name": programme_name,
                "cohort_id": student.get("cohort_id"),
            })

    if not selected:
        raise RuntimeError(
            "No students could be selected. Check SIS programme IDs "
            "and student programme assignments."
        )

    # Reuse the existing Qwasar authentication implementation.
    scraper = QwasarScraper.__new__(QwasarScraper)
    scraper.username = os.getenv("SCRAPER_USERNAME")
    scraper.password = os.getenv("SCRAPER_PASSWORD")
    scraper.session = requests.Session()
    scraper.session_cookies = {}

    if not scraper.username or not scraper.password:
        raise RuntimeError(
            "SCRAPER_USERNAME or SCRAPER_PASSWORD is missing."
        )

    print()
    print("Authenticating with Qwasar...")

    cookies = scraper.get_tokens()

    if (
        not cookies
        or not cookies.get("user.id")
        or not cookies.get("_session_id")
    ):
        raise RuntimeError(
            "Qwasar authentication did not return expected session cookies."
        )

    print("Qwasar authentication succeeded.")

    # Fetch profile pages only.
    results = []
    failures = []

    for index, student in enumerate(selected, start=1):
        username = student["username"]
        profile_url = f"{PROFILE_BASE_URL}/{username}"

        print(
            f"\n[{index}/{len(selected)}] "
            f"{student['program_name']} | {username}"
        )

        try:
            profile_response = requests.get(
                profile_url,
                cookies=cookies,
                timeout=REQUEST_TIMEOUT,
                headers={
                    "User-Agent": (
                        "Mozilla/5.0 "
                        "(Windows NT 10.0; Win64; x64) "
                        "AppleWebKit/537.36 "
                        "(KHTML, like Gecko) "
                        "Chrome/120.0 Safari/537.36"
                    )
                },
            )

            profile_response.raise_for_status()

            final_url = urlparse(profile_response.url)
            expected_path = f"/users/{username}".rstrip("/")
            if (
                final_url.scheme != "https"
                or final_url.hostname != "upskill.us.qwasar.io"
                or final_url.path.rstrip("/") != expected_path
            ):
                raise RuntimeError(
                    "Qwasar profile request redirected away from the "
                    "expected student profile."
                )

            profile_soup = BeautifulSoup(
                profile_response.text,
                "html.parser",
            )
            if profile_soup.find("input", {"type": re.compile(
                r"^password$", re.IGNORECASE
            )}) or any(
                re.search(
                    r"login|sign[_-]?in",
                    form.get("action", ""),
                    re.IGNORECASE,
                )
                for form in profile_soup.find_all("form")
            ):
                raise RuntimeError(
                    "Qwasar returned a login page instead of the "
                    "student profile."
                )

            tracks = extract_profile_tracks(profile_response.text)

            result = {
                **student,
                "profile_status": "success",
                "track_count": len(tracks),
                "tracks": tracks,
            }

            results.append(result)

            if tracks:
                for track, details in tracks.items():
                    print(
                        f"  {track}: "
                        f"{details['project_count']} projects"
                    )
            else:
                print("  No track/project links found.")

        except requests.RequestException as exc:
            failure = {
                **student,
                "profile_status": "failed",
                "error": str(exc),
            }

            failures.append(failure)

            print(f"  Profile fetch failed: {type(exc).__name__}")

        except Exception as exc:
            failures.append({
                **student,
                "profile_status": "failed",
                "error": str(exc),
            })

            print(f"  Profile processing failed: {type(exc).__name__}")

        time.sleep(REQUEST_DELAY_SECONDS)

    # Summarise track usage by SIS programme.
    summary = {}

    for program_id, programme_name in programme_names.items():
        programme_results = [
            row for row in results
            if row["program_id"] == program_id
        ]

        track_counts = Counter()

        for row in programme_results:
            for track in row["tracks"]:
                track_counts[track] += 1

        summary[programme_name] = {
            "selected_students": min(
                SAMPLE_SIZE_PER_PROGRAMME,
                len(students_by_programme.get(program_id, [])),
            ),
            "successful_profiles": len(programme_results),
            "failed_profiles": sum(
                1 for row in failures
                if row["program_id"] == program_id
            ),
            "track_student_counts": dict(sorted(track_counts.items())),
        }

    report = {
        "diagnostic": "Qwasar tracks by SIS programme",
        "read_only": True,
        "sample_size_per_programme": SAMPLE_SIZE_PER_PROGRAMME,
        "sis_student_records_retrieved": len(students),
        "selected_students": len(selected),
        "successful_profiles": len(results),
        "failed_profiles": len(failures),
        "programme_summary": summary,
        "student_profiles": results,
        "failures": failures,
    }

    OUTPUT_PATH.write_text(
        json.dumps(report, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )

    print()
    print("=" * 65)
    print("COMPARISON SUMMARY")
    print("=" * 65)

    for programme, details in summary.items():
        print(f"\n{programme}")
        print(
            f"  Successful profiles: "
            f"{details['successful_profiles']}"
        )
        print(
            f"  Failed profiles: "
            f"{details['failed_profiles']}"
        )

        for track, count in details["track_student_counts"].items():
            print(f"  {track}: {count} student(s)")

    print()
    print(f"Successful profiles: {len(results)}")
    print(f"Failed profiles: {len(failures)}")
    print(f"Report saved to: {OUTPUT_PATH}")
    print()
    print("No SIS or Qwasar records were modified.")


if __name__ == "__main__":
    main()

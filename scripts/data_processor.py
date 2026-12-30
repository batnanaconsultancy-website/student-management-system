"""
Consolidated Data Processor
Combines scrapping, student data updates, project completion, and season progress
Run with: python data_processor.py [--scrape] [--students] [--projects] [--progress] [--all]
"""

import argparse
from pathlib import Path
import sys
import os
import json
import requests
import time
import re
from datetime import datetime, timedelta
from bs4 import BeautifulSoup
from urllib.parse import urljoin, urlparse

# Import our utilities
from utils import (
    get_supabase_client, map_season_name_to_db, parse_relative_time_to_timestamp,
    load_scraped_data, get_student_id_map, get_project_id_map, get_season_id_map,
    safe_upsert, safe_update, print_step, safe_print
)

# University policy: a season/program counts as "Completed" (rather than
# "In Progress") once the student reaches this percentage, and the
# student's "current season" advances to the next one at that point too.
# This is the single source of truth for the whole system -- everything
# downstream (roadmap page, admin season progress table, dashboards,
# status calculations) reads the is_completed / current_season_id values
# this script writes to the database.
SEASON_COMPLETION_THRESHOLD_PCT = 75

QWASAR_BASE_URL = "https://upskill.us.qwasar.io"

QWASAR_PROJECT_LINK_PATTERN = re.compile(
    r"/tracks/([^/]+)/track_users/([^/]+)/projects/([^/?#]+)"
)


class QwasarScraper:
    """Handles web scraping from Qwasar platform"""
    
    def __init__(self, supabase_client=None):
        self.username = os.getenv('SCRAPER_USERNAME')
        self.password = os.getenv('SCRAPER_PASSWORD')
        
        if not self.username or not self.password:
            raise ValueError("SCRAPER_USERNAME and SCRAPER_PASSWORD must be set in environment")
        
        self.session = requests.Session()
        self.supabase = supabase_client or get_supabase_client()
    
    def get_auth_token(self):
        """Get authentication token for login"""
        url = "https://casapp.us.qwasar.io/login"
        params = {"service": "https%3A%2F%2Fupskill.us.qwasar.io%2Fusers%2Fservice"}
        headers = {
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.14; rv:109.0) Gecko/20100101 Firefox/110.0",
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
            "Accept-Language": "fr,fr-FR;q=0.8,en-US;q=0.5,en;q=0.3",
            "Accept-Encoding": "gzip, deflate",
            "Dnt": "1",
            "Upgrade-Insecure-Requests": "1",
            "Sec-Fetch-Dest": "document",
            "Sec-Fetch-Mode": "navigate",
            "Sec-Fetch-Site": "none",
            "Sec-Fetch-User": "?1",
            "Te": "trailers"
        }
        
        try:
            response = self.session.get(url, params=params, headers=headers)
            response.raise_for_status()  # Raise an exception for bad status codes
            
            # Extract CSRF token
            auth_token = re.search(r'<meta\s+name="csrf-token"\s+content="([a-zA-Z0-9\/+=]+)"\s*/>', response.text)
            if not auth_token:
                raise Exception("Could not find CSRF token in response")
            
            # Extract LT token
            lt_pattern = r'<input type="hidden" name="lt" id="lt" value="([^"]+)" autocomplete="off" />'
            lt_match = re.search(lt_pattern, response.text)
            if not lt_match:
                raise Exception("Could not find LT token in response")
            
            lt_value = lt_match.group(1)
            appcas_session = response.cookies.get('_appcas_session')
            
            if not appcas_session:
                raise Exception("Could not get session cookie")
            
            safe_print("[OK] Successfully extracted authentication tokens")
            return auth_token.group(1), lt_value, appcas_session
            
        except requests.RequestException as e:
            raise Exception(f"Network error during authentication: {e}")
        except Exception as e:
            print(f"Auth token extraction failed: {e}")
            print(f"Response status: {response.status_code if 'response' in locals() else 'N/A'}")
            raise Exception(f"Could not extract authentication tokens: {e}")
    
    def login(self):
        """Authenticate with Qwasar platform using working method"""
        print_step("AUTHENTICATION", "Logging into Qwasar platform")
        
        try:
            cookies = self.get_tokens()
            if cookies and cookies.get('user.id') and cookies.get('_session_id'):
                safe_print("[OK] Authentication successful")
                self.session_cookies = cookies
                return True
            else:
                raise Exception("Failed to obtain valid session cookies")
                
        except Exception as e:
            safe_print(f"[ERROR] Authentication error: {e}")
            raise Exception(f"Authentication failed: {e}")
    
    def get_tokens(self):
        """Original working token method from scraper.py"""
        url = 'https://upskill.us.qwasar.io/login'
        headers = {
            'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.14; rv:109.0) Gecko/20100101 Firefox/110.0',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
            'Accept-Language': 'fr,fr-FR;q=0.8,en-US;q=0.5,en;q=0.3',
            'Accept-Encoding': 'gzip, deflate',
            'Dnt': '1',
            'Upgrade-Insecure-Requests': '1',
            'Sec-Fetch-Dest': 'document',
            'Sec-Fetch-Mode': 'navigate',
            'Sec-Fetch-Site': 'none',
            'Sec-Fetch-User': '?1',
            'Te': 'trailers'
        }

        response = requests.get(url, headers=headers, allow_redirects=False)
        sessionIdCookies = response.cookies
        
        auth_token, lt_value, appcas_session = self.get_auth_token()
        
        url = 'https://casapp.us.qwasar.io/login'
        cookies = {'_appcas_session': appcas_session}
        headers = {
            'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.14; rv:109.0) Gecko/20100101 Firefox/110.0',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
            'Accept-Language': 'fr,fr-FR;q=0.8,en-US;q=0.5,en;q=0.3',
            'Accept-Encoding': 'gzip, deflate',
            'Referer': 'https://casapp.us.qwasar.io/login?service=https%3A%2F%2Fupskill.us.qwasar.io%2Fusers%2Fservice',
            'Content-Type': 'application/x-www-form-urlencoded',
            'Origin': 'https://casapp.us.qwasar.io',
            'Dnt': '1',
            'Upgrade-Insecure-Requests': '1',
            'Sec-Fetch-Dest': 'document',
            'Sec-Fetch-Mode': 'navigate',
            'Sec-Fetch-Site': 'same-origin',
            'Sec-Fetch-User': '?1',
            'Te': 'trailers'
        }

        data = {
            'authenticity_token': auth_token,
            'lt': lt_value,
            'service': 'https://upskill.us.qwasar.io/users/service',
            'username': self.username,
            'password': self.password,
        }

        res = requests.post(url, cookies=cookies, headers=headers, data=data, allow_redirects=False)
        
        match = re.search(r'<a\s+href="(.*?)">', res.text)
        if not match:
            raise Exception("Could not find redirect URL in login response")

        redirect_url = match.group(1)
        session_cookies = {'_session_id': sessionIdCookies.get('_session_id')}
        res = requests.get(redirect_url, headers=headers, cookies=session_cookies, allow_redirects=False)
        
        user_id = res.cookies.get('user.id')
        session_id = res.cookies.get('_session_id')
        
        return {'user.id': user_id, '_session_id': session_id}
    
    def get_session_cookies(self):
        """Get session cookies"""
        return getattr(self, 'session_cookies', {})
    
    def get_student_usernames(self, limit=None, exclude_inactive=True):
        """Fetch student usernames from Supabase database"""
        try:
            safe_print("[INFO] Fetching student usernames from database...")

            # Build query - get username and account_status
            query = self.supabase.from_('students').select('username, account_status')

            # Optional: Filter out inactive students based on account_status
            if exclude_inactive:
                # Only include students with 'Active' account_status
                query = query.eq('account_status', 'Active')

            # Optional: Limit number of students (useful for testing)
            if limit:
                query = query.limit(limit)

            response = query.execute()

            if response.data:
                usernames = [student['username'] for student in response.data
                           if student.get('username') and student.get('username').strip()]

                # Remove any None or empty usernames
                usernames = [u for u in usernames if u]

                safe_print(f"[OK] Found {len(usernames)} student usernames in database")

                # Log first few usernames for verification
                if usernames:
                    preview = usernames[:5]
                    print(f"  Preview: {', '.join(preview)}{'...' if len(usernames) > 5 else ''}")

                return usernames
            else:
                safe_print("[WARN] No students found in database")
                return []

        except Exception as e:
            safe_print(f"[ERROR] Error fetching student usernames: {e}")
            import traceback
            traceback.print_exc()
            return []
    
    def get_program_student_usernames(self, program_id, expected_count):
        """Fetch and strictly validate active usernames for one programme."""
        response = (
            self.supabase.from_("students")
            .select("id, username")
            .eq("program_id", program_id)
            .eq("account_status", "Active")
            .execute()
        )

        rows = response.data or []
        if len(rows) != expected_count:
            raise RuntimeError(
                f"Expected {expected_count} active programme students; found {len(rows)}."
            )

        missing = [
            row.get("id")
            for row in rows
            if not isinstance(row.get("username"), str)
            or not row["username"].strip()
        ]
        if missing:
            raise RuntimeError(
                f"{len(missing)} active programme student(s) have no Qwasar username: "
                + ", ".join(str(student_id) for student_id in missing)
            )

        usernames = [row["username"].strip() for row in rows]
        normalized = [username.casefold() for username in usernames]
        if len(set(normalized)) != expected_count:
            raise RuntimeError("Duplicate Qwasar usernames found in the programme roster.")

        safe_print(
            f"[OK] Validated {len(usernames)} unique active programme usernames."
        )
        return usernames

    def extract_qwasar_project_observations(self, html_content, username):
        """
        Extract structured project identities from a Qwasar student profile.

        Completion status is determined by the containing profile section.
        Project identity is determined by the project URL, not its display name.
        This method is read-only and does not award SIS project credit.
        """
        soup = BeautifulSoup(html_content, "html.parser")

        sections = []

        for heading in soup.find_all("h2"):
            heading_text = heading.get_text(" ", strip=True).casefold()

            if "projects completed" in heading_text:
                status = "COMPLETED"
            elif "projects in progress" in heading_text:
                status = "IN_PROGRESS"
            else:
                continue

            container = heading.find_parent("div", class_="col-span-full")

            if container:
                sections.append((container, status))

        observations = []
        seen = set()

        for container, status in sections:
            for link in container.find_all("a", href=True):
                href = link.get("href", "").strip()
                match = QWASAR_PROJECT_LINK_PATTERN.search(href)

                if not match:
                    continue

                track_slug, track_user_id, project_slug = match.groups()
                project_name = link.get_text(" ", strip=True)

                if not project_name:
                    continue

                project_url = urljoin(QWASAR_BASE_URL, href)

                identity_key = (
                    track_slug,
                    track_user_id,
                    project_slug,
                    status,
                    project_url,
                )

                if identity_key in seen:
                    continue

                seen.add(identity_key)

                observations.append({
                    "username": username,
                    "track_slug": track_slug,
                    "track_user_id": track_user_id,
                    "project_slug": project_slug,
                    "project_name": project_name,
                    "project_url": project_url,
                    "completion_status": status,
                })

        return observations

    def extract_student_data(self, html_content, student_id):
        """Extract data from a student's profile page using original working logic"""
        soup = BeautifulSoup(html_content, 'html.parser')
        
        # Use the exact working scrape function from original scraper
        data = self.scrape_data_original(html_content, student_id)
        
        return {
            'img_url': data.get('img'),
            'last_login': data.get('last_log_in', 'N/A'),
            'ongoing_projects': data.get('ongoing_projects', []),
            'completed_projects': data.get('completed_projects', []),
            'qwasar_project_observations': self.extract_qwasar_project_observations(
                html_content, student_id
            ),
            'exercises_completed': data.get('exercises_completed'),
            'points': data.get('points'),
            'season_progress': data.get('seasons', {})
        }
    
    def scrape_data_original(self, text, student_id):
        """Original working scrape function from scraper.py"""
        dic = {}
        seasons_data = {}  # Only for seasons
        ongoing_projects = []
        completed_projects = []

        soup = BeautifulSoup(text, 'html.parser')
        # Locate all card elements
        cards = soup.find_all('div', {'class': 'card-with-header'})

        # Extract image
        img_element = soup.find('img', {'height': '256'})
        image = img_element['src'] if img_element else None
        
        # Extract last login
        last_log_ing = soup.find('time', {'data-format': '%B %e, %Y %l:%M%P'})
        if last_log_ing:
            last_log_in = last_log_ing.get_text(strip=True)
        else:
            last_log_in = "N/A"

        # Extract projects
        projects = self.harvest_projects_original(soup)
        projects_completed = self.harvest_projects_completed_original(soup)
        completed_projects.extend(projects_completed)
        ongoing_projects.extend(projects)

        # Process each card to extract season progress
        for card in cards:
            dictmp = self.harvest_block_original(card)
            seasons_data.update(dictmp)

        exercises_completed = self.harvest_exercises_completed_original(soup)
        points = self.harvest_points_original(soup)

        # Add extracted data to the main dictionary
        dic["seasons"] = seasons_data
        dic["img"] = image
        dic["last_log_in"] = last_log_in
        dic["ongoing_projects"] = ongoing_projects
        dic["completed_projects"] = completed_projects
        dic["exercises_completed"] = exercises_completed
        dic["points"] = points

        return dic
    
    def harvest_exercises_completed_original(self, soup):
        """Original working method from scraper.py"""
        try:
            li = soup.find('li', class_='row flex')
            if li and 'Exercises Completed' in li.text:
                spans = li.find_all('span')
                if len(spans) > 1:
                    return spans[1].text.strip()
        except Exception as e:
            print(f"Error extracting exercises completed: {e}")
        return None

    def harvest_points_original(self, soup):
        """Original working method from scraper.py"""
        try:
            # Find the div with the SVG and a number
            for div in soup.find_all('div', class_='flex items-center gap-2'):
                # Check if it contains an SVG and a span with a number
                if div.find('svg') and div.find('span'):
                    spans = div.find_all('span')
                    if spans and spans[-1].text.strip().isdigit():
                        return spans[-1].text.strip()
        except Exception as e:
            print(f"Error extracting points: {e}")
        return None

    def harvest_projects_completed_original(self, soup):
        """Original working method from scraper.py"""
        projects = []
        try:
            # Find the header with the text 'Projects Completed'
            header = soup.find("h2", string=lambda t: t and "Projects Completed" in t)
            
            if header:
                # Locate the outermost container of the section
                section_container = header.find_parent("div", class_="col-span-full")
                
                if section_container:
                    # Find all divs with project items inside the section
                    for project_div in section_container.find_all("div", class_="border-b border-slate-800"):
                        # Extract the <a> link inside each <li>
                        li = project_div.find("li", class_="flex gap-3 px-3 py-2 text-sm")
                        if li:
                            link = li.find("a", href=True)
                            if link:
                                projects.append(link.text.strip())
        except Exception as e:
            print(f"Error extracting completed projects: {e}")
        return projects

    def harvest_projects_original(self, soup):
        """Original working method from scraper.py"""
        projects = []
        try:
            # Find the header with the text 'Projects In Progress'
            header = soup.find("h2", string=lambda t: t and "Projects In Progress" in t)

            if header:
                # Locate the outermost container of the section
                section_container = header.find_parent("div", class_="col-span-full")
                
                if section_container:
                    # Find all divs with project items inside the section
                    for project_div in section_container.find_all("div", class_="border-b border-slate-800"):
                        # Extract the <a> link inside each <li>
                        li = project_div.find("li", class_="flex gap-3 px-3 py-2 text-sm")
                        if li:
                            link = li.find("a", href=True)
                            if link:
                                projects.append(link.text.strip())
        except Exception as e:
            print(f"Error extracting ongoing projects: {e}")
        return projects

    def harvest_block_original(self, card):
        """Original working method from scraper.py"""
        dic = {}
        try:
            # Extract the track name
            track_name = card.find("h2", class_="text-xl").text.strip()
            
            # Extract progress percentage
            progress_bar = card.find('div', class_='bg-yellow-400') or card.find('div', class_='bg-green-500')
            if progress_bar:
                progress_percent = progress_bar['style'].split('width:')[1].strip().replace(';', '')
            else:
                progress_percent = 'Unknown'
            
            dic[track_name] = progress_percent

        except Exception as e:
            print(f"Error processing track: {e}")
        
        return dic
    
    def extract_projects_in_progress(self, soup):
        """Extract ongoing projects"""
        projects = []
        try:
            # Find the header with the text 'Projects In Progress'
            header = soup.find("h2", string=lambda t: t and "Projects In Progress" in t)
            
            if header:
                # Locate the outermost container of the section
                section_container = header.find_parent("div", class_="col-span-full")
                
                if section_container:
                    # Find all divs with project items inside the section
                    for project_div in section_container.find_all("div", class_="border-b border-slate-800"):
                        # Extract the <a> link inside each <li>
                        li = project_div.find("li", class_="flex gap-3 px-3 py-2 text-sm")
                        if li:
                            link = li.find("a", href=True)
                            if link:
                                projects.append(link.text.strip())
        except Exception as e:
            print(f"Error extracting ongoing projects: {e}")
        
        return projects
    
    def extract_completed_projects(self, soup):
        """Extract completed projects"""
        projects = []
        try:
            # Find the header with the text 'Projects Completed'
            header = soup.find("h2", string=lambda t: t and "Projects Completed" in t)
            
            if header:
                # Locate the outermost container of the section
                section_container = header.find_parent("div", class_="col-span-full")
                
                if section_container:
                    # Find all divs with project items inside the section
                    for project_div in section_container.find_all("div", class_="border-b border-slate-800"):
                        # Extract the <a> link inside each <li>
                        li = project_div.find("li", class_="flex gap-3 px-3 py-2 text-sm")
                        if li:
                            link = li.find("a", href=True)
                            if link:
                                projects.append(link.text.strip())
        except Exception as e:
            print(f"Error extracting completed projects: {e}")
        
        return projects
    
    def extract_exercises_completed(self, soup):
        """Extract exercises completed count"""
        try:
            li = soup.find('li', class_='row flex')
            if li and 'Exercises Completed' in li.text:
                spans = li.find_all('span')
                if len(spans) > 1:
                    return spans[1].text.strip()
        except Exception as e:
            print(f"Error extracting exercises completed: {e}")
        return None
    
    def extract_points(self, soup):
        """Extract points"""
        try:
            # Find the div with the SVG and a number
            for div in soup.find_all('div', class_='flex items-center gap-2'):
                # Check if it contains an SVG and a span with a number
                if div.find('svg') and div.find('span'):
                    spans = div.find_all('span')
                    if spans and spans[-1].text.strip().isdigit():
                        return spans[-1].text.strip()
        except Exception as e:
            print(f"Error extracting points: {e}")
        return None
    
    def extract_season_progress(self, soup):
        """Extract season progress data"""
        season_data = {}
        try:
            cards = soup.find_all('div', {'class': 'card-with-header'})
            for card in cards:
                try:
                    # Extract season name
                    track_name_element = card.find("h2", class_="text-xl")
                    if not track_name_element:
                        continue
                        
                    track_name = track_name_element.text.strip()
                    
                    # Extract progress percentage
                    progress_bar = card.find('div', class_='bg-yellow-400') or card.find('div', class_='bg-green-500')
                    if progress_bar:
                        style = progress_bar.get('style', '')
                        if 'width:' in style:
                            # Extract percentage from style attribute
                            progress_percent = style.split('width:')[1].strip().replace(';', '').replace('%', '')
                            try:
                                percentage = float(progress_percent) if progress_percent else 0
                            except ValueError:
                                percentage = 0
                            season_data[track_name] = {
                                'completion_percentage': percentage
                            }
                        else:
                            season_data[track_name] = {'completion_percentage': 0}
                    else:
                        season_data[track_name] = {'completion_percentage': 0}
                        
                except Exception as e:
                    print(f"Error processing season card: {e}")
                    continue
                    
        except Exception as e:
            print(f"Error extracting season progress: {e}")
        
        return season_data
    
    def verify_project_solution_observations(
        self, scraped_data, approved_identities, student_programs
    ):
        """Verify approved project observations against authenticated solution pages."""
        print_step("SOLUTION VERIFICATION", "Checking approved project solution pages")

        if not isinstance(scraped_data, list):
            raise ValueError("Scraped student data must be a list.")
        if not isinstance(student_programs, dict):
            raise ValueError("SIS student programme identities must be a dictionary.")

        approved_identities = set(approved_identities)
        cache = {}
        pending = []

        for student_data in scraped_data:
            if not isinstance(student_data, dict):
                continue

            username = student_data.get("name")
            observations = student_data.get("qwasar_project_observations")
            if not isinstance(username, str) or not isinstance(observations, list):
                continue

            program_id = student_programs.get(username)
            for observation in observations:
                if not isinstance(observation, dict):
                    continue

                observation["solution_verification_status"] = "UNVERIFIED"
                observation["solution_verification_evidence"] = []
                observation.pop("solution_verification_error", None)

                identity = (
                    program_id,
                    observation.get("track_slug"),
                    observation.get("project_slug"),
                )
                if (
                    program_id
                    and identity in approved_identities
                    and observation.get("completion_status") == "COMPLETED"
                ):
                    pending.append((username, observation))

        if not pending:
            safe_print("[INFO] No completed observations matched an approved SIS programme mapping.")
            return scraped_data

        if not self.login():
            raise RuntimeError("Qwasar login failed; solution verification aborted.")

        verified_count = 0
        rejected_count = 0

        for username, observation in pending:
            track_user_id = observation.get("track_user_id")
            project_url = observation.get("project_url")
            track_slug = observation.get("track_slug")
            project_slug = observation.get("project_slug")

            valid_identity = all(
                isinstance(value, str) and value.strip()
                for value in (track_user_id, project_url, track_slug, project_slug)
            )
            if not valid_identity:
                observation["solution_verification_error"] = (
                    "Missing or invalid project identity or URL."
                )
                rejected_count += 1
                continue

            cache_key = (track_user_id, project_url)
            if cache_key not in cache:
                result = {"status": "UNVERIFIED", "evidence": []}
                try:
                    requested = urljoin(QWASAR_BASE_URL + "/", project_url)
                    requested_parts = urlparse(requested)
                    expected_parts = urlparse(QWASAR_BASE_URL)
                    requested_match = QWASAR_PROJECT_LINK_PATTERN.fullmatch(
                        requested_parts.path
                    )

                    if (
                        requested_parts.scheme != "https"
                        or requested_parts.netloc != expected_parts.netloc
                        or requested_parts.username is not None
                        or requested_parts.password is not None
                        or not requested_match
                    ):
                        raise ValueError("Observed project URL is invalid.")

                    requested_track, requested_user, requested_project = requested_match.groups()
                    normalize_slug = lambda value: value.replace("_", "-").casefold()

                    if requested_user != track_user_id:
                        raise ValueError("Observed track-user identity mismatch.")
                    if requested_track != track_slug:
                        raise ValueError("Observed track identity mismatch.")
                    if normalize_slug(requested_project) != normalize_slug(project_slug):
                        raise ValueError("Observed project identity mismatch.")

                    # Follow redirects manually so an external host is never
                    # contacted before its destination has been validated.
                    response_url = requested
                    for redirect_count in range(6):
                        response = requests.get(
                            response_url,
                            cookies=self.get_session_cookies(),
                            timeout=30,
                            allow_redirects=False,
                        )
                        response.raise_for_status()

                        if response.status_code not in (301, 302, 303, 307, 308):
                            break

                        if redirect_count == 5:
                            raise ValueError("Too many solution page redirects.")

                        location = response.headers.get("Location")
                        if not location:
                            raise ValueError("Solution page redirect has no Location.")

                        redirect_url = urljoin(response_url, location)
                        redirect_parts = urlparse(redirect_url)
                        if (
                            redirect_parts.scheme != "https"
                            or redirect_parts.netloc != expected_parts.netloc
                            or redirect_parts.username is not None
                            or redirect_parts.password is not None
                        ):
                            raise ValueError(
                                "Solution page redirect destination is not trusted."
                            )

                        response_url = redirect_url
                    else:
                        raise ValueError("Too many solution page redirects.")

                    final_parts = urlparse(response.url)
                    final_match = re.fullmatch(
                        r"/tracks/([^/]+)/track_users/([^/]+)/projects/([^/]+)/project_solutions/?",
                        final_parts.path,
                    )
                    if (
                        final_parts.scheme != "https"
                        or final_parts.netloc != expected_parts.netloc
                        or not final_match
                    ):
                        raise ValueError("Unexpected project solution redirect.")

                    final_track, final_user, final_project = final_match.groups()
                    if final_user != track_user_id:
                        raise ValueError("Solution page belongs to another track user.")
                    if not (
                        final_track == track_slug
                        or final_track.startswith(track_slug + "-")
                    ):
                        raise ValueError("Canonical solution track does not match observation.")
                    if normalize_slug(final_project) != normalize_slug(project_slug):
                        raise ValueError("Solution page project identity mismatch.")

                    soup = BeautifulSoup(response.text, "html.parser")
                    if soup.find("input", attrs={"type": "password"}) is not None:
                        raise ValueError("Solution page returned a login form.")
                    if any(
                        any(
                            token in (form.get("action") or "").casefold()
                            for token in ("login", "sign_in", "signin")
                        )
                        for form in soup.find_all("form")
                    ):
                        raise ValueError("Solution page returned a login form.")

                    solution_containers = []
                    for container in soup.find_all(
                        "div",
                        class_=lambda classes: (
                            classes and "container" in classes and "mb-8" in classes
                        ),
                    ):
                        heading = container.find(
                            lambda tag: (
                                tag.name in ("h2", "h3", "h4")
                                and "solution" in tag.get_text(" ", strip=True).casefold()
                            )
                        )
                        if heading:
                            solution_containers.append(container)

                    if not solution_containers:
                        raise ValueError("No independently identifiable solutions found.")

                    evidence = []
                    for index, container in enumerate(solution_containers):
                        statuses = []
                        for heading in container.find_all("h4"):
                            match = re.fullmatch(
                                r"Project\s+Status\s*:\s*(approved|started|in progress|rejected)",
                                heading.get_text(" ", strip=True),
                                flags=re.IGNORECASE,
                            )
                            if match:
                                statuses.append(match.group(1).casefold())

                        if len(statuses) != 1:
                            raise ValueError(
                                f"Solution {index} has missing or ambiguous status."
                            )

                        evidence.append({
                            "solution_index": index,
                            "status": statuses[0],
                        })

                    result = {
                        "status": (
                            "VERIFIED_APPROVED"
                            if any(item["status"] == "approved" for item in evidence)
                            else "VERIFIED_NOT_APPROVED"
                        ),
                        "evidence": evidence,
                    }

                except Exception as exc:
                    result["error"] = str(exc)

                cache[cache_key] = result

            result = cache[cache_key]
            observation["solution_verification_status"] = result["status"]
            observation["solution_verification_evidence"] = result["evidence"]
            if result.get("error"):
                observation["solution_verification_error"] = result["error"]

            if result["status"] == "VERIFIED_APPROVED":
                verified_count += 1
            else:
                rejected_count += 1

        safe_print(
            f"[INFO] Solution verification: {verified_count} approved; "
            f"{rejected_count} not verified."
        )
        return scraped_data

    def scrape_student_data(self, limit=None, include_inactive=False):
        """Scrape student data from the platform"""
        print_step("SCRAPING", "Extracting student data from Qwasar platform")
    
        try:
            if not self.login():
                raise Exception("Login failed")
            
            # Get student IDs dynamically from database
            student_ids = self.get_student_usernames(
                limit=limit,
                exclude_inactive=not include_inactive
            )
            
            if not student_ids:
                raise Exception("No student usernames found to scrape")
            
            scraped_data = []
            base_url = "https://upskill.us.qwasar.io/users/"
            
            print(f"Starting to scrape {len(student_ids)} students...")
            
            for i, student_id in enumerate(student_ids, 1):
                try:
                    print(f"\n{'='*60}")
                    print(f"Scraping student {i}/{len(student_ids)}: {student_id}")
                    print(f"{'='*60}")
                    
                    # Get student profile page using cookies directly
                    url = base_url + student_id
                    cookies = self.get_session_cookies()
                    response = requests.get(url, cookies=cookies)
                    response.raise_for_status()
                    
                    # Check if we're actually logged in
                    if 'login' in response.url.lower() or 'sign in' in response.text.lower()[:500]:
                        print(f"WARNING: Appears to be redirected to login page!")
                        print(f"Current URL: {response.url}")
                        print(f"Response length: {len(response.text)} characters")
                        # Try to re-login
                        if self.login():
                            cookies = self.get_session_cookies()
                            response = requests.get(url, cookies=cookies)
                        else:
                            raise Exception("Re-login failed")
                    
                    # Extract data from the page
                    student_data = self.extract_student_data(response.text, student_id)
                    student_data['name'] = student_id
                    
                    scraped_data.append(student_data)
                    
                    # Small delay to be respectful
                    time.sleep(0.5)
                    
                except Exception as e:
                    print(f"Failed to scrape {student_id}: {e}")
                    import traceback
                    traceback.print_exc()
                    continue
            
            # Add metadata
            scraped_data.append({
                "last_modified": datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
                "total_students": len(scraped_data) - 1  # Exclude metadata entry
            })
            
            safe_print(f"\n[OK] Successfully scraped data for {len(scraped_data) - 1} students")
            return scraped_data
                
        except Exception as e:
            safe_print(f"[X] Scraping failed: {e}")
            import traceback
            traceback.print_exc()
            safe_print("[RETRY] Attempting to fall back to existing data...")
            
            # Try to use existing data as fallback
            existing_data = load_scraped_data()
            if existing_data:
                safe_print(f"[OK] Using existing data as fallback ({len(existing_data)} records)")
                return existing_data
            else:
                raise Exception(f"Scraping failed and no existing data available: {e}")


    def scrape_program_student_data(self, program_id, expected_count):
        """Scrape every active student in one programme or fail without partial results."""
        print_step("TARGETED REFRESH", "Refreshing programme-scoped Qwasar profiles")

        if not self.login():
            raise RuntimeError("Qwasar login failed; targeted refresh aborted.")

        usernames = self.get_program_student_usernames(program_id, expected_count)
        scraped_data = []
        base_url = f"{QWASAR_BASE_URL}/users/"

        for index, username in enumerate(usernames, 1):
            safe_print(f"[INFO] Fetching profile {index}/{expected_count}: {username}")
            url = base_url + username
            response = requests.get(
                url,
                cookies=self.get_session_cookies(),
                timeout=30,
            )
            response.raise_for_status()

            expected_url = f"{QWASAR_BASE_URL}/users/{username}"
            actual_url = response.url.split("?", 1)[0].rstrip("/")
            if actual_url != expected_url:
                raise RuntimeError(
                    f"Unexpected profile redirect for {username}: {response.url}"
                )

            profile_soup = BeautifulSoup(response.text, "html.parser")
            has_password_field = profile_soup.find("input", attrs={"type": "password"}) is not None
            has_login_form = any(
                any(token in (form.get("action") or "").casefold()
                    for token in ("login", "sign_in", "signin"))
                for form in profile_soup.find_all("form")
            )
            if "login" in actual_url.casefold() or has_password_field or has_login_form:
                raise RuntimeError(
                    f"Profile {username} returned a login page; refresh aborted."
                )

            student_data = self.extract_student_data(response.text, username)
            if not isinstance(student_data, dict):
                raise RuntimeError(f"Profile extraction returned invalid data for {username}.")

            student_data["name"] = username
            scraped_data.append(student_data)
            time.sleep(0.5)

        returned = [item.get("name") for item in scraped_data]
        if len(scraped_data) != expected_count or set(returned) != set(usernames):
            raise RuntimeError(
                "Targeted refresh did not produce exactly one record per roster username."
            )

        safe_print(
            f"[OK] Successfully refreshed all {len(scraped_data)} programme profiles."
        )
        return scraped_data


    def merge_program_student_data(self, refreshed_data, expected_count, json_path):
        """Atomically replace one programme's records while preserving all others."""
        import tempfile

        target = Path(json_path)
        if not target.is_file():
            raise FileNotFoundError(f"Existing scraped data file not found: {target}")

        if not isinstance(refreshed_data, list) or len(refreshed_data) != expected_count:
            raise RuntimeError(
                f"Expected exactly {expected_count} refreshed records."
            )

        refreshed_names = [row.get("name") for row in refreshed_data]
        if any(not isinstance(name, str) or not name.strip() for name in refreshed_names):
            raise RuntimeError("Refreshed records contain missing or invalid usernames.")

        normalized_names = [name.strip().casefold() for name in refreshed_names]
        if len(set(normalized_names)) != expected_count:
            raise RuntimeError("Refreshed records contain duplicate usernames.")

        with target.open("r", encoding="utf-8") as handle:
            existing_data = json.load(handle)

        if not isinstance(existing_data, list):
            raise RuntimeError("Existing student grades JSON must be a list.")

        metadata = []
        existing_students = []
        for index, row in enumerate(existing_data):
            if not isinstance(row, dict):
                raise RuntimeError(f"Unexpected non-object entry at JSON index {index}.")
            if "name" in row:
                if not isinstance(row["name"], str) or not row["name"].strip():
                    raise RuntimeError(f"Invalid student name at JSON index {index}.")
                existing_students.append(row)
            elif "last_modified" in row:
                metadata.append(row)
            else:
                raise RuntimeError(f"Unrecognised JSON entry at index {index}; refusing merge.")

        if len(metadata) != 1:
            raise RuntimeError(
                f"Expected exactly one metadata record; found {len(metadata)}."
            )

        refreshed_lookup = {
            name.strip().casefold(): row
            for name, row in zip(refreshed_names, refreshed_data)
        }
        existing_names = [
            row["name"].strip().casefold()
            for row in existing_students
            if isinstance(row.get("name"), str)
        ]
        if len(existing_names) != len(existing_students):
            raise RuntimeError("Existing data contains an invalid student name.")
        if len(set(existing_names)) != len(existing_names):
            raise RuntimeError("Existing data contains duplicate student usernames.")

        preserved = [
            row for row in existing_students
            if row["name"].strip().casefold() not in refreshed_lookup
        ]
        merged_students = preserved + refreshed_data
        merged_metadata = dict(metadata[0])
        merged_metadata["last_modified"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        merged_metadata["total_students"] = len(merged_students)
        merged_data = merged_students + [merged_metadata]

        target.parent.mkdir(parents=True, exist_ok=True)
        temp_path = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="w",
                encoding="utf-8",
                dir=target.parent,
                prefix=f".{target.name}.",
                suffix=".tmp",
                delete=False,
            ) as handle:
                temp_path = Path(handle.name)
                json.dump(merged_data, handle, indent=2, ensure_ascii=False)
                handle.write("\n")
                handle.flush()
                os.fsync(handle.fileno())

            os.replace(temp_path, target)
        except Exception:
            if temp_path and temp_path.exists():
                temp_path.unlink()
            raise

        safe_print(
            f"[OK] Merged {expected_count} refreshed programme records; "
            f"preserved {len(preserved)} other student records. "
            f"Total: {len(merged_students)}."
        )
        return merged_data


def parse_qwasar_progress(value):
    """Return a numeric Qwasar percentage, accepting both observed payload shapes."""
    if isinstance(value, dict):
        value = value.get("progress_percentage", value.get("completion_percentage"))
    if isinstance(value, str):
        value = value.strip()
        if value.casefold() == "unknown" or not value:
            return None
        if value.endswith("%"):
            value = value[:-1].strip()
    try:
        result = float(value)
    except (TypeError, ValueError):
        return None
    if not 0 <= result <= 100:
        return None
    return result


class StudentDataProcessor:
    """Handles student data updates including extra data and season progress"""
    
    def __init__(self, supabase_client):
        self.supabase = supabase_client
        self.student_id_map = get_student_id_map(supabase_client)
        self.season_id_map = get_season_id_map(supabase_client)
        
        # Get student program mapping for season filtering
        self.student_program_map = self._get_student_program_map()

        # Get seasons grouped by program for proper filtering
        self.seasons_by_program = self._get_seasons_by_program()

        # Same seasons, but as an ordered list per program (by order_in_program).
        # Needed to correctly infer "current season": it has to consider every
        # season in the student's program, including ones they haven't started
        # yet (no scrape entry at all), not just the ones Qwasar happened to
        # report data for.
        self.ordered_seasons_by_program = self._get_ordered_seasons_by_program()

        # Denormalized student identity info, used to make
        # student_duplicate_project_report rows readable without joins
        self.student_details_map = self._get_student_details_map()
    
    AI_ENGINEERING_PROGRAM_IDS = {
        "bd715dd5-dc5a-414a-98f9-660274fd60e0",  # AI/ML
        "07bc935a-c743-4cab-b10c-a1d231eaf3e2",  # Software Engineering
    }
    SOFTWARE_ENGINEERING_PROGRAM_ID = "07bc935a-c743-4cab-b10c-a1d231eaf3e2"

    EXTRA_TRACKS = {
        "season-02-fullstack": {
            "name": "Season 02 Fullstack",
            "labels": {"season 2 fullstack", "season 02 fullstack"},
            "eligible_programs": {SOFTWARE_ENGINEERING_PROGRAM_ID},
        },
        "season-02-ai-engineering": {
            "name": "Season 2 AI Engineering",
            "labels": {"season 2 ai engineering", "season 02 ai engineering"},
            "eligible_programs": AI_ENGINEERING_PROGRAM_IDS,
        },
        "season-01-arc-02": {
            "name": "Season 01 Arc 02",
            "labels": {"season 01 arc 02", "season 1 arc 2"},
            "eligible_programs": None,  # Extra only when absent from primary programme.
        },
        "season-03-software-engineer-cpp": {
            "name": "Season 03 Software Engineer CPP",
            "labels": {"season 03 software engineer cpp"},
            "eligible_programs": {SOFTWARE_ENGINEERING_PROGRAM_ID},
        },
        "season-03-software-engineer-golang": {
            "name": "Season 03 Software Engineer Golang",
            "labels": {"season 03 software engineer golang"},
            "eligible_programs": {SOFTWARE_ENGINEERING_PROGRAM_ID},
        },
        "season-03-software-engineer-rust": {
            "name": "Season 03 Software Engineer Rust",
            "labels": {"season 03 software engineer rust"},
            "eligible_programs": {SOFTWARE_ENGINEERING_PROGRAM_ID},
        },
        "season-03-backend": {
            "name": "Season 03 Backend",
            "labels": {"season 03 backend"},
            "eligible_programs": AI_ENGINEERING_PROGRAM_IDS,
        },
        "season-03-fullstack-java": {
            "name": "Season 03 Fullstack Java",
            "labels": {"season 03 fullstack java"},
            "eligible_programs": AI_ENGINEERING_PROGRAM_IDS,
        },
        "season-03-data-science": {
            "name": "Season 03 Data Science",
            "labels": {"season 03 data science"},
            "eligible_programs": {"bd715dd5-dc5a-414a-98f9-660274fd60e0"},
        },
        "season-03-machine-learning": {
            "name": "Season 03 Machine Learning",
            "labels": {"season 03 machine learning"},
            "eligible_programs": {"bd715dd5-dc5a-414a-98f9-660274fd60e0"},
        },
        "season-03-agentic-ai": {
            "name": "Season 03 Agentic AI",
            "labels": {"season 03 agentic ai"},
            "eligible_programs": {"bd715dd5-dc5a-414a-98f9-660274fd60e0"},
        },
        "season-03-ai-application-developer": {
            "name": "Season 03 AI Application Developer",
            "labels": {"season 03 ai application developer"},
            "eligible_programs": {"bd715dd5-dc5a-414a-98f9-660274fd60e0"},
        },
        "season-03-ai-engineering": {
            "name": "Season 03 AI Engineering",
            "labels": {"season 03 ai engineering"},
            "eligible_programs": {"bd715dd5-dc5a-414a-98f9-660274fd60e0"},
        },
    }

    def _capture_extra_track_progress(self, student_data, student_id, program_id, program_seasons):
        """Persist approved optional tracks separately from primary season progress."""
        season_progress = student_data.get("season_progress") or {}
        observations = student_data.get("qwasar_project_observations") or []
        details = self.student_details_map.get(student_id, {})
        now = datetime.now().isoformat()
        saved = 0

        try:
            existing_response = (
                self.supabase.from_("student_extra_track_progress")
                .select("track_slug,created_at")
                .eq("student_id", student_id)
                .execute()
            )
            existing_created_at = {
                row["track_slug"]: row.get("created_at")
                for row in (existing_response.data or [])
                if row.get("track_slug")
            }
        except Exception as exc:
            print(
                f"[EXTRA TRACK] Could not read existing first-seen timestamps "
                f"for {student_data.get('name')}; skipping track capture: {exc}"
            )
            return 0

        for raw_label, progress_data in season_progress.items():
            normalized = " ".join(str(raw_label).casefold().split())
            track_slug = next(
                (slug for slug, config in self.EXTRA_TRACKS.items()
                 if normalized in config["labels"]),
                None,
            )
            if not track_slug:
                continue

            config = self.EXTRA_TRACKS[track_slug]
            if config["eligible_programs"] is not None:
                if program_id not in config["eligible_programs"]:
                    print(
                        f"[EXTRA TRACK] Skipping {config['name']} for {student_data.get('name')}: "
                        "programme is not eligible"
                    )
                    continue
            elif config["name"] in program_seasons:
                # Arc 02 is part of the normal Software Engineering pathway.
                continue

            percentage = parse_qwasar_progress(progress_data)
            if percentage is None:
                print(
                    f"[EXTRA TRACK] Recording {config['name']} for "
                    f"{student_data.get('name')} with unknown progress "
                    f"({progress_data!r}); retaining observed projects"
                )

            projects = []
            for observation in observations:
                if not isinstance(observation, dict) or observation.get("track_slug") != track_slug:
                    continue
                status = observation.get("completion_status")
                if status not in ("COMPLETED", "IN_PROGRESS"):
                    continue
                projects.append({
                    "project_slug": observation.get("project_slug"),
                    "project_name": observation.get("project_name"),
                    "project_url": observation.get("project_url"),
                    "completion_status": status,
                })

            row = {
                "student_id": student_id,
                "student_username": details.get("username", student_data.get("name", "")),
                "student_email": details.get("email", ""),
                "student_first_name": details.get("first_name", ""),
                "student_last_name": details.get("last_name", ""),
                "track_slug": track_slug,
                "track_name": config["name"],
                "raw_track_label": str(raw_label),
                "progress_percentage": percentage,
                "observed_projects": projects,
                "created_at": existing_created_at.get(track_slug) or now,
                "scraped_at": now,
                "updated_at": now,
            }
            try:
                self.supabase.from_("student_extra_track_progress").upsert(
                    row, on_conflict="student_id,track_slug"
                ).execute()
                saved += 1
                print(
                    f"[EXTRA TRACK] Recorded {config['name']} for "
                    f"{student_data.get('name')}: {percentage}% "
                    f"({len(projects)} observed projects)"
                )
            except Exception as exc:
                # One broken optional track row must not interrupt this student's
                # remaining tracks or the rest of the scraper run.
                print(
                    f"[EXTRA TRACK] ERROR saving {config['name']} for "
                    f"{student_data.get('name')}; skipping this entry: {exc}"
                )
        return saved

    def _get_student_program_map(self):
        """Get mapping of student_id to program_id"""
        try:
            response = self.supabase.from_('students').select('id, program_id').execute()
            return {row['id']: row['program_id'] for row in response.data}
        except Exception as e:
            print(f"Error fetching student program mapping: {e}")
            return {}

    def _get_student_details_map(self):
        """Get mapping of student_id -> identity fields, for denormalizing
        onto student_duplicate_project_report rows."""
        try:
            response = self.supabase.from_('students').select(
                'id, username, email, first_name, last_name'
            ).execute()
            return {row['id']: row for row in response.data}
        except Exception as e:
            print(f"Error fetching student details map: {e}")
            return {}

    def _get_seasons_by_program(self):
        """Get seasons grouped by program_id"""
        try:
            response = self.supabase.from_('seasons').select('id, name, program_id').execute()
            seasons_by_program = {}
            for row in response.data:
                program_id = row['program_id']
                if program_id not in seasons_by_program:
                    seasons_by_program[program_id] = {}
                seasons_by_program[program_id][row['name']] = row['id']
            return seasons_by_program
        except Exception as e:
            print(f"Error fetching seasons by program: {e}")
            return {}
    
    def _get_ordered_seasons_by_program(self):
        """Get seasons grouped by program_id, sorted by order_in_program.
        Used for current-season inference, which needs the student's full
        program timeline -- including seasons they haven't started yet --
        not just the subset Qwasar happened to report progress for."""
        try:
            response = self.supabase.from_('seasons').select(
                'id, name, program_id, order_in_program'
            ).order('order_in_program').execute()
            ordered = {}
            for row in response.data:
                program_id = row['program_id']
                ordered.setdefault(program_id, []).append(
                    {'id': row['id'], 'name': row['name'], 'order': row['order_in_program']}
                )
            return ordered
        except Exception as e:
            print(f"Error fetching ordered seasons by program: {e}")
            return {}

    def update_student_extra_data(self, scraped_data):
        """Update student extra information (last login, points, etc.)"""
        print_step("STUDENT EXTRA DATA", "Updating student details, points, and login info")
        
        records_to_update = []
        
        for student_data in scraped_data:
            username = student_data.get("name")
            if not username or username not in self.student_id_map:
                continue
            
            student_id = self.student_id_map[username]
            
            # Prepare update record
            update_record = {"id": student_id}
            
            # Handle last login
            if "last_login" in student_data:
                last_login_timestamp = parse_relative_time_to_timestamp(student_data["last_login"])
                if last_login_timestamp:
                    update_record["last_login"] = last_login_timestamp
            
            # Handle current season - infer from season_progress
            season_progress = student_data.get("season_progress", {})
            if season_progress:
                # Get student's program to filter seasons correctly
                student_program_id = self.student_program_map.get(student_id)

                if not student_program_id:
                    print(f"Warning: No program found for student {username}, cannot determine current season")
                elif student_program_id not in self.seasons_by_program:
                    print(f"Warning: No seasons found for program {student_program_id}")
                else:
                    # Get seasons that belong to this student's program
                    program_seasons = self.seasons_by_program[student_program_id]

                    # Filter season_progress to only include seasons from the student's program
                    filtered_season_progress = {}
                    for season_name, progress_str in season_progress.items():
                        mapped_season = map_season_name_to_db(season_name)
                        if mapped_season and mapped_season in program_seasons:
                            filtered_season_progress[season_name] = progress_str

                    if not filtered_season_progress:
                        print(f"Warning: No program-relevant seasons found for {username} in season_progress: {season_progress}")
                    else:
                        def parse_progress(progress_str):
                            parsed = parse_qwasar_progress(progress_str)
                            # Preserve the existing current-season fallback for
                            # Unknown/unparseable primary-season values.
                            return parsed if parsed is not None else 0.0

                        # Progress by DB season name, from whatever Qwasar
                        # reported for this student.
                        progress_by_season_name = {}
                        for raw_name, raw_percentage in filtered_season_progress.items():
                            mapped_name = map_season_name_to_db(raw_name)
                            if not mapped_name:
                                continue
                            parsed_percentage = parse_progress(raw_percentage)
                            progress_by_season_name[mapped_name] = max(
                                progress_by_season_name.get(mapped_name, 0.0),
                                parsed_percentage,
                            )

                        # For Software Engineering, any chosen Season 02 track
                        # reaching 75% qualifies the student to move to Season 03.
                        # Track progress remains separately stored.
                        if student_program_id == self.SOFTWARE_ENGINEERING_PROGRAM_ID:
                            # Only the primary SE track and recognized optional
                            # tracks eligible for SE count toward Season 03.
                            eligible_season_02_labels = {
                                "season 2 software engineer",
                                "season 02 software engineer",
                            }
                            for track_slug, track_config in self.EXTRA_TRACKS.items():
                                if not track_slug.startswith("season-02-"):
                                    continue
                                eligible_programs = track_config.get("eligible_programs")
                                if eligible_programs is not None and student_program_id not in eligible_programs:
                                    continue
                                eligible_season_02_labels.update(track_config["labels"])

                            season_02_track_progress = [
                                parse_progress(raw_percentage)
                                for raw_name, raw_percentage in season_progress.items()
                                if " ".join(str(raw_name).casefold().split())
                                in eligible_season_02_labels
                            ]
                            # Do not let an unrecognized Season 02 label
                            # enter through the generic season-name mapper.
                            progress_by_season_name["Season 02"] = max(
                                season_02_track_progress,
                                default=0.0,
                            )

                        ordered_seasons = self.ordered_seasons_by_program.get(student_program_id, [])

                        current_season_name = None
                        current_season_id = None

                        # Current season = the EARLIEST season (in program
                        # order) still below the completion threshold.
                        # Seasons with no scrape entry at all (not started
                        # yet) count as 0% -- so a student who finished
                        # every season they've touched correctly advances to
                        # the next untouched one, instead of the fallback
                        # incorrectly landing back on the last *completed*
                        # season they have data for.
                        for season in ordered_seasons:
                            progress_value = progress_by_season_name.get(season['name'], 0.0)
                            if progress_value < SEASON_COMPLETION_THRESHOLD_PCT:
                                current_season_name = season['name']
                                current_season_id = season['id']
                                break

                        # Every season in the program (including ones never
                        # started) is >= threshold -- they've finished the
                        # whole program. Use the last season as current.
                        if not current_season_id and ordered_seasons:
                            last_season = ordered_seasons[-1]
                            current_season_name = last_season['name']
                            current_season_id = last_season['id']
                            print(f"All seasons >= {SEASON_COMPLETION_THRESHOLD_PCT}% complete for {username}, using last season: {current_season_name}")

                        if current_season_id:
                            update_record["current_season_id"] = current_season_id
                            shown_progress = filtered_season_progress.get(current_season_name, '0%')
                            print(f"Set current season for {username}: {current_season_name} (progress: {shown_progress})")
                        elif not ordered_seasons:
                            print(f"Warning: No ordered seasons found for program {student_program_id}, cannot determine current season for {username}")
            
            # Handle other fields
            if "img_url" in student_data:
                update_record["profile_image_url"] = student_data["img_url"]
            if "points" in student_data:
                update_record["points"] = student_data["points"]
            if "exercises_completed" in student_data:
                update_record["exercises_completed"] = student_data["exercises_completed"]
            
            if len(update_record) > 1:  # More than just the ID
                records_to_update.append(update_record)

        if records_to_update:
            safe_update(self.supabase, 'students', records_to_update)
        else:
            print("No student records to update")
    
    def update_season_progress(self, scraped_data):
        """Update student season progress"""
        print_step("SEASON PROGRESS", "Updating student progress across seasons")

        # Keyed by (student_id, season_id) rather than a plain list. Multiple
        # raw scraped season names can collapse onto the same season_id for
        # one student -- either a genuine data quirk, or (per university
        # policy) a student deliberately taking an extra track in parallel
        # (e.g. Data Science AND Fullstack/Backend at once, an allowed paid
        # option). Appending each as a separate row previously produced two
        # rows with an identical (student_id, season_id) key in the same
        # upsert batch, which Postgres rejects outright with "ON CONFLICT DO
        # UPDATE command cannot affect row a second time" -- silently
        # failing the ENTIRE batch, not just the colliding student.
        #
        # Fix: keep only the higher-progress entry per (student_id,
        # season_id) for the real student_season_progress table (this is
        # what drives status/progress calculations), and preserve the
        # lower-progress "extra track" entry in student_duplicate_project_report
        # instead of discarding it, so it stays visible for review.
        records_by_key = {}
        raw_label_by_key = {}   # tracks which raw scraped label won, for reporting
        duplicate_reports = {}  # keyed by (student_id, season_id, discarded_label)
        duplicates_resolved = 0

        for student_data in scraped_data:
            username = student_data.get("name")
            if not username or username not in self.student_id_map:
                continue
            
            student_id = self.student_id_map[username]
            
            # Get the student's program to filter seasons correctly
            student_program_id = self.student_program_map.get(student_id)
            if not student_program_id:
                print(f"Warning: No program found for student {username}")
                continue
            
            # Get seasons for this student's specific program
            program_seasons = self.seasons_by_program.get(student_program_id, {})

            # Record supported optional tracks separately, before primary
            # programme filtering. These never enter student_season_progress.
            self._capture_extra_track_progress(
                student_data, student_id, student_program_id, program_seasons
            )
            if not program_seasons:
                print(f"Warning: No seasons found for program {student_program_id}")
                continue

            # Process primary-programme season progress only. Recognized optional
            # tracks are persisted above in student_extra_track_progress and must
            # never compete with or overwrite the student's primary season row.
            season_progress = student_data.get("season_progress", {})
            for season_name, progress_data in season_progress.items():
                normalized_label = " ".join(str(season_name).casefold().split())
                optional_track_slug = next(
                    (slug for slug, config in self.EXTRA_TRACKS.items()
                     if normalized_label in config["labels"]
                     and (config["eligible_programs"] is None
                          or student_program_id in config["eligible_programs"])
                     and not (slug == "season-01-arc-02"
                              and config["name"] in program_seasons)),
                    None,
                )
                if optional_track_slug:
                    continue

                mapped_season_name = map_season_name_to_db(season_name)

                # For SE, only the primary Software Engineer track and
                # explicitly configured Season 02 extra tracks are eligible.
                # Report other Qwasar Season 02 labels for catalogue review,
                # but never let them enter primary progress or progression.
                if (
                    student_program_id == self.SOFTWARE_ENGINEERING_PROGRAM_ID
                    and mapped_season_name == "Season 02"
                ):
                    eligible_season_02_labels = {
                        "season 2 software engineer",
                        "season 02 software engineer",
                    }
                    for track_slug, track_config in self.EXTRA_TRACKS.items():
                        if not track_slug.startswith("season-02-"):
                            continue
                        eligible_programs = track_config.get("eligible_programs")
                        if (
                            eligible_programs is not None
                            and student_program_id not in eligible_programs
                        ):
                            continue
                        eligible_season_02_labels.update(track_config["labels"])

                    if normalized_label not in eligible_season_02_labels:
                        print(
                            f"[UNRECOGNIZED QWASAR SEASON] student={username}; "
                            f"season_label={season_name!r}; "
                            f"reported_progress={progress_data!r}; "
                            "excluded from primary Season 02 progress and "
                            "the Season 03 progression gate. Review the SIS "
                            "catalogue or Extra Tracks configuration."
                        )
                        continue


                if not mapped_season_name:
                    continue
                
                # IMPORTANT: Only match seasons from the student's program
                season_id = program_seasons.get(mapped_season_name)
                if not season_id:
                    # Skip seasons that don't belong to this student's program
                    print(f"Skipping season '{mapped_season_name}' - not found in program {student_program_id} for student {username}")
                    continue
                
                completion_percentage = parse_qwasar_progress(progress_data)
                if completion_percentage is None:
                    print(
                        f"Unreadable primary season progress for {username}: "
                        f"{season_name}={progress_data!r}; retaining the existing 0% fallback"
                    )
                    completion_percentage = 0.0
                
                # Create progress record
                progress_record = {
                    "student_id": student_id,
                    "season_id": season_id,
                    "progress_percentage": completion_percentage,
                    "is_completed": completion_percentage >= SEASON_COMPLETION_THRESHOLD_PCT,
                    # "completion_date": datetime.now().date().isoformat() if completion_percentage >= SEASON_COMPLETION_THRESHOLD_PCT else None,
                    "updated_at": datetime.now().isoformat(),
                }

                key = (student_id, season_id)
                existing = records_by_key.get(key)

                if existing is None:
                    records_by_key[key] = progress_record
                    raw_label_by_key[key] = season_name
                    continue

                duplicates_resolved += 1
                existing_label = raw_label_by_key[key]
                existing_pct = existing["progress_percentage"]

                if completion_percentage > existing_pct:
                    kept_label, kept_pct = season_name, completion_percentage
                    discarded_label, discarded_pct = existing_label, existing_pct
                    records_by_key[key] = progress_record
                    raw_label_by_key[key] = season_name
                else:
                    kept_label, kept_pct = existing_label, existing_pct
                    discarded_label, discarded_pct = season_name, completion_percentage

                print(f"  Duplicate season entry for {username} (season_id={season_id}): "
                      f"keeping '{kept_label}' ({kept_pct}%) over '{discarded_label}' ({discarded_pct}%)")

                details = self.student_details_map.get(student_id, {})
                report_key = (student_id, season_id, discarded_label)
                duplicate_reports[report_key] = {
                    "student_id": student_id,
                    "student_username": details.get("username", username),
                    "student_email": details.get("email", ""),
                    "student_first_name": details.get("first_name", ""),
                    "student_last_name": details.get("last_name", ""),
                    "season_id": season_id,
                    "season_name": mapped_season_name,
                    "kept_raw_label": kept_label,
                    "kept_progress_percentage": kept_pct,
                    "discarded_raw_label": discarded_label,
                    "discarded_progress_percentage": discarded_pct,
                    "scraped_at": datetime.now().isoformat()
                }

        records_to_upsert = list(records_by_key.values())
        reports_to_upsert = list(duplicate_reports.values())

        if duplicates_resolved:
            safe_print(f"[INFO] Resolved {duplicates_resolved} duplicate season-progress entr"
                       f"{'y' if duplicates_resolved == 1 else 'ies'} before upsert")

        if records_to_upsert:
            safe_upsert(self.supabase, 'student_season_progress', records_to_upsert, 
                       on_conflict="student_id, season_id")

        if reports_to_upsert:
            safe_upsert(self.supabase, 'student_duplicate_project_report', reports_to_upsert,
                       on_conflict="student_id, season_id, discarded_raw_label")
            safe_print(f"[OK] Recorded {len(reports_to_upsert)} duplicate-track report "
                       f"{'entry' if len(reports_to_upsert) == 1 else 'entries'}")
            safe_print(f"[OK] Updated {len(records_to_upsert)} season progress records")
        else:
            print("No season progress records to update")
    
    def cleanup_incorrect_season_progress(self):
        """Remove student season progress records where the season doesn't belong to the student's program"""
        print_step("CLEANUP", "Removing incorrect cross-program season progress records")
        
        try:
            # Get all student season progress records with student and season program info
            response = self.supabase.from_('student_season_progress').select(
                '''
                id, 
                student_id,
                season_id,
                students!inner(program_id),
                seasons!inner(program_id)
                '''
            ).execute()
            
            incorrect_records = []
            for record in response.data:
                student_program = record['students']['program_id']
                season_program = record['seasons']['program_id']
                
                # If student's program doesn't match season's program, mark for deletion
                if student_program != season_program:
                    incorrect_records.append(record['id'])
                    print(f"Found incorrect record: student program {student_program} vs season program {season_program}")
            
            if incorrect_records:
                # Delete incorrect records
                for record_id in incorrect_records:
                    self.supabase.from_('student_season_progress').delete().eq('id', record_id).execute()
                
                safe_print(f"[OK] Removed {len(incorrect_records)} incorrect season progress records")
            else:
                safe_print("[OK] No incorrect season progress records found")
                
        except Exception as e:
            print(f"Error during cleanup: {e}")
            import traceback
            traceback.print_exc()

class ProjectCompletionProcessor:
    """
    Applies Qwasar project observations using explicitly approved mappings.

    Candidate mappings and legacy display-name matching are never used to
    award SIS project credit.
    """

    REQUIRED_MAPPING_FIELDS = (
        "mapping_id",
        "program_id",
        "track_slug",
        "season_id",
        "project_slug",
        "sis_project_id",
        "approval_status",
    )

    VALID_STATUSES = {"COMPLETED"}

    def __init__(self, supabase_client, registry_path=None):
        self.supabase = supabase_client

        if registry_path is None:
            registry_path = os.path.join(
                os.path.dirname(os.path.abspath(__file__)),
                "..",
                "config",
                "qwasar_project_mappings.json",
            )

        self.registry_path = os.path.abspath(registry_path)
        self.mappings = self._load_approved_mappings()

    def _load_approved_mappings(self):
        """Load and strictly validate the approved mapping registry."""
        try:
            with open(self.registry_path, "r", encoding="utf-8") as handle:
                registry = json.load(handle)
        except (OSError, json.JSONDecodeError) as exc:
            raise ValueError(
                f"Cannot load approved Qwasar mapping registry: {exc}"
            ) from exc

        if not isinstance(registry, dict):
            raise ValueError("Approved Qwasar registry must be a JSON object.")

        if registry.get("schema_version") != 1:
            raise ValueError("Unsupported approved Qwasar registry schema.")

        mappings = registry.get("mappings")
        if not isinstance(mappings, list):
            raise ValueError("Approved Qwasar registry must contain a mappings list.")

        if registry.get("mapping_count") != len(mappings):
            raise ValueError(
                "Approved Qwasar registry mapping_count does not match mappings."
            )

        validated = {}
        mapping_ids = set()
        target_projects = {}

        for index, mapping in enumerate(mappings, start=1):
            if not isinstance(mapping, dict):
                raise ValueError(f"Approved mapping {index} must be an object.")

            for field in self.REQUIRED_MAPPING_FIELDS:
                value = mapping.get(field)
                if not isinstance(value, str) or not value.strip():
                    raise ValueError(
                        f"Approved mapping {index} has an invalid {field}."
                    )

            if mapping["approval_status"] != "APPROVED":
                raise ValueError(
                    f"Mapping {mapping['mapping_id']} is not marked APPROVED."
                )

            if not isinstance(mapping.get("approval"), dict):
                raise ValueError(
                    f"Mapping {mapping['mapping_id']} has no approval record."
                )

            mapping_id = mapping["mapping_id"]
            if mapping_id in mapping_ids:
                raise ValueError(f"Duplicate approved mapping ID: {mapping_id}")
            mapping_ids.add(mapping_id)

            identity = (
                mapping["program_id"],
                mapping["track_slug"],
                mapping["project_slug"],
            )

            if identity in validated:
                raise ValueError(
                    f"Duplicate approved Qwasar identity: {identity}"
                )

            target = (
                mapping["sis_project_id"],
                mapping["season_id"],
            )
            previous_target = target_projects.get(identity)

            if previous_target is not None and previous_target != target:
                raise ValueError(
                    f"Conflicting approved targets for Qwasar identity: {identity}"
                )

            target_projects[identity] = target
            validated[identity] = mapping

        return validated

    @staticmethod
    def _response_rows(response, description):
        rows = getattr(response, "data", None)
        if not isinstance(rows, list):
            raise RuntimeError(
                f"Database returned invalid data while loading {description}."
            )
        return rows

    def _fetch_rows(self, table, columns):
        response = self.supabase.from_(table).select(columns).execute()
        return self._response_rows(response, table)

    def update_project_completion(self, scraped_data, dry_run=False):
        """Apply approved Qwasar observations without weakening existing credit."""
        print_step(
            "PROJECT COMPLETION",
            "Updating project completion from approved Qwasar mappings",
        )

        if not self.mappings:
            print(
                "No approved Qwasar mappings exist. "
                "No SIS project completion records will be changed."
            )
            return False

        if not isinstance(scraped_data, list):
            raise ValueError("Scraped student data must be a list.")

        student_records = [
            item for item in scraped_data
            if isinstance(item, dict)
            and isinstance(item.get("name"), str)
            and item.get("name").strip()
            and isinstance(item.get("qwasar_project_observations"), list)
        ]

        if not student_records:
            print("No structured Qwasar project observations were found.")
            return False

        students = self._fetch_rows(
            "students",
            "id, username, program_id",
        )

        students_by_username = {}
        for student in students:
            username = student.get("username")
            if username:
                if username in students_by_username:
                    raise RuntimeError(
                        f"Duplicate SIS student username: {username}"
                    )
                students_by_username[username] = student

        relevant_observations = []
        relevant_student_ids = set()
        relevant_project_ids = set()
        relevant_season_ids = set()

        for student_data in student_records:
            username = student_data["name"]
            student = students_by_username.get(username)

            if not student:
                continue

            program_id = student.get("program_id")
            student_id = student.get("id")

            if not program_id or not student_id:
                continue

            for observation in student_data["qwasar_project_observations"]:
                if not isinstance(observation, dict):
                    continue

                if observation.get("username") not in (None, username):
                    continue

                track_slug = observation.get("track_slug")
                project_slug = observation.get("project_slug")
                status = observation.get("completion_status")

                if observation.get("solution_verification_status") != "VERIFIED_APPROVED":
                    continue

                if not all(
                    isinstance(value, str) and value.strip()
                    for value in (track_slug, project_slug, status)
                ):
                    continue

                if status not in self.VALID_STATUSES:
                    continue

                identity = (program_id, track_slug, project_slug)
                mapping = self.mappings.get(identity)

                if not mapping:
                    continue

                relevant_observations.append(
                    (student_id, student, mapping, status)
                )
                relevant_student_ids.add(student_id)
                relevant_project_ids.add(mapping["sis_project_id"])
                relevant_season_ids.add(mapping["season_id"])

        if not relevant_observations:
            print("No observations matched an approved mapping and SIS student.")
            return False

        projects = self._fetch_rows(
            "projects",
            "id, program_id, season_id",
        )
        seasons = self._fetch_rows(
            "seasons",
            "id, program_id",
        )

        projects_by_id = {}
        for project in projects:
            project_id = project.get("id")
            if project_id in relevant_project_ids:
                if project_id in projects_by_id:
                    raise RuntimeError(
                        f"Duplicate SIS project ID: {project_id}"
                    )
                projects_by_id[project_id] = project

        seasons_by_id = {}
        for season in seasons:
            season_id = season.get("id")
            if season_id in relevant_season_ids:
                if season_id in seasons_by_id:
                    raise RuntimeError(
                        f"Duplicate SIS season ID: {season_id}"
                    )
                seasons_by_id[season_id] = season

        # Validate every approved mapping against the live SIS catalogue.
        eligible = {}

        for student_id, student, mapping, status in relevant_observations:
            project_id = mapping["sis_project_id"]
            season_id = mapping["season_id"]
            program_id = mapping["program_id"]

            project = projects_by_id.get(project_id)
            season = seasons_by_id.get(season_id)

            if not project or not season:
                continue

            if student.get("program_id") != program_id:
                continue

            if project.get("program_id") != program_id:
                continue

            if project.get("season_id") != season_id:
                continue

            if season.get("program_id") != program_id:
                continue

            key = (student_id, project_id)

            # COMPLETED always takes precedence within this scrape batch.
            if key not in eligible or status == "COMPLETED":
                eligible[key] = status

        if not eligible:
            print(
                "No observations passed student, project and season "
                "programme validation."
            )
            return False

        records_for_rpc = [
            {
                "student_id": student_id,
                "project_id": project_id,
                "status": status,
            }
            for (student_id, project_id), status in sorted(eligible.items())
        ]

        if dry_run:
            safe_print(f"[DRY RUN] {len(records_for_rpc)} validated records; no database changes made.")
            safe_print(json.dumps(records_for_rpc, indent=2, ensure_ascii=False))
            return True

        try:
            response = self.supabase.rpc(
                "apply_qwasar_project_completion_batch",
                {"p_records": records_for_rpc},
            ).execute()
        except Exception as exc:
            raise RuntimeError(
                f"Atomic Qwasar completion update failed: {exc}"
            ) from exc

        changed_count = getattr(response, "data", None)
        if not isinstance(changed_count, int) or isinstance(changed_count, bool):
            raise RuntimeError(
                "Atomic Qwasar completion RPC returned an invalid result."
            )

        safe_print(
            "[OK] Atomic Qwasar completion batch processed: "
            f"{len(records_for_rpc)} records; {changed_count} rows changed."
        )
        return True


def main():
    """Main function with CLI argument parsing"""
    parser = argparse.ArgumentParser(description='Process student data from Qwasar platform')
    parser.add_argument('--scrape', action='store_true', help='Scrape new data from Qwasar')
    parser.add_argument('--students', action='store_true', help='Update student extra data')
    parser.add_argument('--projects', action='store_true', help='Update project completion data')
    parser.add_argument('--dry-run', action='store_true', help='Preview project completion updates without writing (requires --projects)')
    parser.add_argument('--progress', action='store_true', help='Update season progress data')
    parser.add_argument('--cleanup', action='store_true', help='Clean up incorrect cross-program season progress records')
    parser.add_argument('--all', action='store_true', help='Run all operations')
    parser.add_argument('--limit', type=int, help='Limit number of students to scrape (for testing)')
    parser.add_argument('--include-inactive', action='store_true', help='Include inactive students in scraping')
    parser.add_argument('--refresh-ai-ml', action='store_true', help='Refresh only the 61 active AI/ML profiles and safely merge them into student_grades.json')
    
    args = parser.parse_args()

    if args.refresh_ai_ml and any([
        args.scrape, args.students, args.projects, args.dry_run,
        args.progress, args.cleanup, args.all,
        args.limit is not None, args.include_inactive,
    ]):
        parser.error('--refresh-ai-ml cannot be combined with other processing options')

    if args.dry_run and (
        not args.projects
        or args.all
        or args.scrape
        or args.students
        or args.progress
        or args.cleanup
        or args.limit is not None
        or args.include_inactive
    ):
        parser.error('--dry-run may only be combined with --projects')
    
    # If no specific flags are provided, show help
    if not any([
        args.scrape, args.students, args.projects, args.progress,
        args.cleanup, args.all, args.refresh_ai_ml,
    ]):
        parser.print_help()
        return
    
    try:
        # Get Supabase client (use service role to bypass RLS)
        supabase = get_supabase_client(service_role=True)

        if args.refresh_ai_ml:
            program_id = "bd715dd5-dc5a-414a-98f9-660274fd60e0"
            expected_count = 61
            scraper = QwasarScraper(supabase_client=supabase)
            refreshed_data = scraper.scrape_program_student_data(
                program_id, expected_count
            )
            script_dir = os.path.dirname(os.path.abspath(__file__))
            json_path = os.path.join(script_dir, '..', 'public', 'student_grades.json')
            scraper.merge_program_student_data(
                refreshed_data, expected_count, json_path
            )
            print_step("COMPLETED", "AI/ML targeted refresh completed; SIS completion rows were not changed")
            return
        
        # Load or scrape data
        if args.scrape or args.all:
            scraper = QwasarScraper(supabase_client=supabase)
            scraped_data = scraper.scrape_student_data(
                limit=args.limit if hasattr(args, 'limit') else None,
                include_inactive=args.include_inactive if hasattr(args, 'include_inactive') else False
            )
            # Save scraped data to the correct path
            script_dir = os.path.dirname(os.path.abspath(__file__))
            json_path = os.path.join(script_dir, '..', 'public', 'student_grades.json')
            os.makedirs(os.path.dirname(json_path), exist_ok=True)
            
            with open(json_path, 'w', encoding='utf-8') as f:
                json.dump(scraped_data, f, indent=2, ensure_ascii=False)
            safe_print(f"[OK] Saved scraped data to {json_path}")
        else:
            scraped_data = load_scraped_data()
        
        if not scraped_data:
            print("No data available to process")
            return
        
        # Process student extra data
        if args.students or args.all:
            student_processor = StudentDataProcessor(supabase)
            student_processor.update_student_extra_data(scraped_data)
        
        # Verify solution pages before any project-completion processing.
        if args.projects or args.all:
            project_processor = ProjectCompletionProcessor(supabase)

            sis_students = project_processor._fetch_rows(
                "students",
                "username, program_id",
            )
            student_programs = {}
            for student in sis_students:
                username = student.get("username")
                program_id = student.get("program_id")
                if not username:
                    continue
                if username in student_programs:
                    raise RuntimeError(
                        f"Duplicate SIS student username: {username}"
                    )
                student_programs[username] = program_id

            verifier = QwasarScraper(supabase_client=supabase)
            scraped_data = verifier.verify_project_solution_observations(
                scraped_data,
                set(project_processor.mappings.keys()),
                student_programs,
            )
            project_processor.update_project_completion(
                scraped_data,
                dry_run=args.dry_run,
            )
        
        # Process season progress
        if args.progress or args.all:
            student_processor = StudentDataProcessor(supabase)
            student_processor.update_season_progress(scraped_data)
        
        # Clean up incorrect cross-program records
        if args.cleanup or args.all:
            student_processor = StudentDataProcessor(supabase)
            student_processor.cleanup_incorrect_season_progress()
        
        print_step("COMPLETED", "All selected operations completed successfully")
        
    except Exception as e:
        print(f"Error: {e}")
        sys.exit(1)

if __name__ == "__main__":
    main()
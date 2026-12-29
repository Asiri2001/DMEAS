"""DMEAS incident and alert service."""
import argparse
import csv
import gzip
from functools import lru_cache
import services
import delivery
import push_config
import operations
from contextlib import closing
from getpass import getpass
from http import HTTPStatus
import json
from pathlib import Path
import re
from socketserver import ThreadingMixIn
import sqlite3
from urllib.parse import urlsplit
from wsgiref.simple_server import WSGIServer, make_server

from accounts import (ACCOUNT_SCHEMA, account_credentials, authenticate, create_account, end_session,
                      migrate_accounts, read_session_cookie, session_account, session_cookie, start_session)
from operations import (ADMIN_ACTIONS, CATEGORIES, DISTRICTS, MAX_REPORT_BODY, OPERATION_SCHEMA,
                        admin_action, admin_overview, lookup_choice, now, photos_from, positive_id,
                        record_audit, required, team_catalog)

ROOT = Path(__file__).resolve().parent
SEVERITIES = ("Critical", "High", "Medium", "Low")
NEXT = {
    ("Pending verification", "verify"): "Verified",
    ("Pending verification", "reject"): "Rejected",
    ("Verified", "dispatch"): "Response dispatched",
    ("Response dispatched", "control"): "Under control",
    ("Under control", "close"): "Closed",
}
ACTIONS = {"verify": "safety", "reject": "reason", "dispatch": "team",
           "control": "note", "close": "note"}
FRONTEND = ROOT / "web" / "dist"
ASSET = re.compile(r"/assets/[A-Za-z0-9_-]+\.(js|css|png)")
ASSET_TYPES = {"js": "text/javascript", "css": "text/css", "png": "image/png"}
AUTH_ROUTES = {"/api/register", "/api/login", "/api/logout"}
SCHEMA = """
CREATE TABLE IF NOT EXISTS incidents (
    id INTEGER PRIMARY KEY, title TEXT NOT NULL, category TEXT NOT NULL,
    severity TEXT NOT NULL, location TEXT NOT NULL, description TEXT NOT NULL,
    status TEXT NOT NULL, safety TEXT, team TEXT, created TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS history (
    id INTEGER PRIMARY KEY, incident_id INTEGER NOT NULL REFERENCES incidents(id),
    status TEXT NOT NULL, note TEXT NOT NULL, created TEXT NOT NULL
);
"""


def reference(incident):
    return f"DM-{incident['created'][:4]}-{incident['id']:04d}"


def initialize(db):
    db.executescript(OPERATION_SCHEMA + ACCOUNT_SCHEMA + SCHEMA + services.SCHEMA)
    with db:
        db.execute("BEGIN IMMEDIATE")
        migrate_accounts(db)
        operations.seed_agencies(db)
        columns = {column[1] for column in db.execute("PRAGMA table_info(incidents)")}
        for name, declaration in {
            "owner_id": "INTEGER REFERENCES accounts(id)", "district": "TEXT", "affected_area": "TEXT",
            "public_lat": "REAL", "public_lng": "REAL", "assigned_team_id": "INTEGER REFERENCES teams(id)",
            "dispatch_instructions": "TEXT", "acknowledged_at": "TEXT",
        }.items():
            if name not in columns:
                db.execute(f"ALTER TABLE incidents ADD COLUMN {name} {declaration}")
        services.migrate(db)
        db.execute("""CREATE TABLE IF NOT EXISTS assignments (
            incident_id INTEGER NOT NULL REFERENCES incidents(id),
            team_id INTEGER NOT NULL REFERENCES teams(id),
            name TEXT NOT NULL, instructions TEXT, acknowledged_at TEXT, progress TEXT,
            PRIMARY KEY(incident_id,team_id))""")
        db.execute("CREATE INDEX IF NOT EXISTS assignments_by_team ON assignments(team_id,incident_id)")
        db.execute("""INSERT OR IGNORE INTO assignments(incident_id,team_id,name,instructions,acknowledged_at)
            SELECT id,assigned_team_id,coalesce(team,'Response team'),dispatch_instructions,acknowledged_at
            FROM incidents WHERE assigned_team_id IS NOT NULL""")
        # Keep inactive rows as tombstones when administrators remove a listing.
        for kind, filename in (("Hospital", "hospitals.csv"), ("Shelter", "shelters.csv")):
            with (ROOT / filename).open(encoding="utf-8") as source:
                for row in csv.DictReader(source):
                    db.execute("""INSERT INTO facilities(name,kind,district,lat,lng,source,coordinates_source)
                        SELECT :name,:kind,:district,:lat,:lng,:source,:coordinates_source
                        WHERE NOT EXISTS (SELECT 1 FROM facilities WHERE source=:source
                        OR (kind=:kind AND district=:district AND name=:name))""",
                        dict(row, kind=kind, coordinates_source=row.get("coordinates_source") or None))
        db.execute("CREATE INDEX IF NOT EXISTS incidents_by_owner ON incidents (owner_id)")
        db.execute("CREATE INDEX IF NOT EXISTS incidents_by_team ON incidents (assigned_team_id)")


def public_alerts(db):
    alerts = []
    for row in db.execute(
        "SELECT id, category, severity, status, safety, created, district, published, radius, affected_area, public_lat, public_lng FROM incidents "
        "WHERE simulation=0 AND status IN ('Verified', 'Response dispatched', 'Under control') "
        "AND safety IS NOT NULL ORDER BY id DESC"
    ):
        item = {key: row[key] for key in ("id", "category", "severity", "status", "safety", "affected_area",
                                          "public_lat", "public_lng", "district", "radius", "published")}
        item["reference"] = reference(row)
        item["published"] = item["published"] or row["created"]
        alerts.append(item)
    return alerts


def incident_list(db, account):
    scope, params = services.scope(account)
    items = []
    for row in db.execute(f"SELECT * FROM incidents WHERE {scope} ORDER BY id DESC", params):
        item = dict(row)
        del item["owner_id"]
        assignments = services.rows(db, "SELECT * FROM assignments WHERE incident_id=? ORDER BY team_id", (row["id"],))
        if assignments:
            item["team"] = " · ".join(a["name"] for a in assignments)
        if account["role"] == "responder":
            own = next(a for a in assignments if a["team_id"] == account["team_id"])
            item.update(assigned_team_id=own["team_id"], dispatch_instructions=own["instructions"],
                        acknowledged_at=own["acknowledged_at"], team=own["name"])
        elif account["role"] != "civilian":
            item["assignments"] = assignments
            if account["role"] == "officer":
                item["my_assignment"] = next((a for a in assignments if a["team_id"] == account["team_id"]), None)
            item.pop("dispatch_instructions")
            item["can_coordinate"] = not account.get("team_id") or account["team_id"] in (row["route_team"], row["assigned_team_id"])
        item["reference"] = reference(item)
        history_sql = """SELECT status,note,created,actor_id,
            (SELECT name FROM profiles WHERE account_id=actor_id) AS actor_name
            FROM history WHERE incident_id=?"""
        if account["role"] in ("officer", "responder"):
            item["messages"] = services.rows(db, """SELECT m.id,m.created,m.body,
                coalesce(p.name,a.email) AS sender FROM messages m JOIN accounts a ON a.id=m.sender
                LEFT JOIN profiles p ON p.account_id=m.sender WHERE incident_id=? ORDER BY m.id""", (item["id"],))
        if account["role"] == "civilian":
            item.pop("dispatch_instructions")
            item.pop("assigned_team_id")
            item.pop("acknowledged_at")
            history_sql += " AND status NOT IN ('Assignment acknowledged', 'Progress update')"
        item["history"] = [dict(event) for event in db.execute(history_sql + " ORDER BY id", (item["id"],))]
        for entry in item["history"]:
            actor = entry.pop("actor_id")
            name = entry.pop("actor_name")
            if actor and account['role'] != 'civilian':
                entry['actor'] = f'{name} (#{actor})' if name else f'User #{actor}'
            elif not actor and account['role'] != 'civilian':
                entry['actor'] = 'Legacy record · actor unknown'
        item["evidence"] = [dict(photo) for photo in db.execute(
            "SELECT id, name, mime FROM evidence WHERE incident_id=? ORDER BY id", (item["id"],),
        )]
        items.append(item)
    return items


def record_history(db, incident, status, note, created=None, actor=None):
    db.execute("INSERT INTO history (incident_id,status,note,created,actor_id) VALUES (?,?,?,?,?)",
               (incident, status, note, created or now(), actor))


def position(data):
    lat, lng = data.get("public_lat"), data.get("public_lng")
    if lat in (None, "") and lng in (None, ""):
        return None, None
    try:
        lat, lng = float(lat), float(lng)
    except (TypeError, ValueError, OverflowError):
        raise ValueError("Enter both public map coordinates.") from None
    if not (5 <= lat <= 10 and 79 <= lng <= 83):
        raise ValueError("Place the public map pin in the Sri Lanka region.")
    return round(lat, 5), round(lng, 5)


@lru_cache(maxsize=1)
def place_index():
    with gzip.open(ROOT / "places.json.gz", "rt") as source:
        return json.load(source)


def confirmed_area(data):
    lat, lng = position(data)
    if lat is None or data.get("confirm_area") is not True:
        raise ValueError("Confirm the public pin and affected radius before publishing.")
    try:
        radius = float(data.get("radius"))
    except (TypeError, ValueError, OverflowError):
        raise ValueError("Enter an affected radius in kilometres.") from None
    if isinstance(data["radius"], bool) or not 0.001 <= radius <= 100:
        raise ValueError("Radius must be between 0.001 and 100 km.")
    return lat, lng, radius


class Request:
    def __init__(self, environ, start_response, database, public_origin):
        self.environ = environ
        self.start_response = start_response
        self.database = database
        self.public_origin = public_origin
        self.path = environ["PATH_INFO"]

    def send_data(self, status, data, mime="application/json", cookie=None):
        payload = json.dumps(data).encode() if mime == "application/json" else data
        headers = [
            ("Content-Type", mime if mime.startswith(("image/", "video/")) else f"{mime}; charset=utf-8"),
            ("X-Content-Type-Options", "nosniff"),
            ("Content-Length", str(len(payload))),
            ("Cache-Control", "no-store"),
        ]
        if cookie is not None:
            headers.append(("Set-Cookie", cookie))
        self.start_response(f"{status} {HTTPStatus(status).phrase}", headers)
        self.body = payload

    def handle(self):
        host = self.environ.get("HTTP_HOST", "")
        if self.public_origin:
            allowed_host = host.lower() == urlsplit(self.public_origin).netloc
        else:
            allowed_host = re.fullmatch(r"(?:127\.0\.0\.1|localhost)(?::[0-9]+)?", host)
        method = self.environ["REQUEST_METHOD"]
        if not allowed_host:
            self.send_data(403, {"error": "This host does not serve DMEAS."})
        elif method in {"GET", "HEAD"}:
            self.do_GET()
        elif method == "POST":
            self.do_POST()
        else:
            self.send_data(405, {"error": "Method not allowed."})
        return [] if method == "HEAD" else [self.body]

    def do_GET(self):
        path = self.path
        if path.startswith("/api/places/"):
            district = path.removeprefix("/api/places/").replace("-", " ")
            if district not in DISTRICTS:
                self.send_data(404, {"error": "Unknown district."})
            else:
                self.send_data(200, place_index()[district])
            return
        public_files = {
            "/push.js": "text/javascript",
            "/manifest.webmanifest": "application/manifest+json",
            "/icon-180.png": "image/png", "/icon-192.png": "image/png", "/icon-512.png": "image/png",
        }
        if path in public_files:
            try:
                data = (FRONTEND / path[1:]).read_bytes()
            except FileNotFoundError:
                self.send_data(404, {"error": "Asset not found."})
                return
            self.send_data(200, data, public_files[path])
            return
        if path == "/":
            try:
                page = (FRONTEND / "index.html").read_bytes()
            except FileNotFoundError:
                self.send_data(503, b"Build the DMEAS frontend with npm ci and npm run build.", "text/plain")
                return
            self.send_data(200, page, "text/html")
            return
        asset = ASSET.fullmatch(path)
        if asset:
            try:
                data = (FRONTEND / path.lstrip("/")).read_bytes()
            except FileNotFoundError:
                self.send_data(404, {"error": "Asset not found."})
                return
            self.send_data(200, data, ASSET_TYPES[asset[1]])
            return
        photo = re.fullmatch(r"/api/evidence/([0-9]{1,18})", path)
        if path not in {"/api/incidents", "/api/session", "/api/alerts", "/api/teams", "/api/admin", "/api/options"} and not photo and path not in services.GET:
            self.send_data(404, {"error": "Page not found."})
            return
        with closing(sqlite3.connect(self.database)) as db:
            db.row_factory = sqlite3.Row
            if path == "/api/community":
                self.send_data(200, services.community(db))
                return
            if path == "/api/alerts":
                self.send_data(200, public_alerts(db))
                return
            if path == "/api/options":
                self.send_data(200, {"districts": DISTRICTS})
                return
            account = session_account(db, read_session_cookie(self.environ.get("HTTP_COOKIE")))
            if path == "/api/session":
                self.send_data(200, {"account": account})
            elif account is None:
                self.send_data(401, {"error": "Sign in to view reports."})
            elif path == "/api/me":
                if db.execute("SELECT 1 FROM deliveries WHERE status='Queued' AND ((channel='push' AND ?) OR (channel='mail' AND ?))", (services.configured("push"), services.brevo_ready())).fetchone():
                    delivery.drain(self.database)
                self.send_data(200, services.personal(db,account))
            elif path == "/api/admin":
                if account["role"] == "admin":
                    self.send_data(200, admin_overview(db))
                else:
                    self.send_data(403, {"error": "Administrator access is required."})
            elif path == "/api/teams":
                if account["role"] == "officer":
                    self.send_data(200, team_catalog(db, account["team_id"]))
                else:
                    self.send_data(403, {"error": "Authority officer access is required."})
            elif account["role"] == "admin" and not account["incident_access"]:
                self.send_data(403, {"error": "Incident-view permission is required."})
            elif photo:
                scope, params = services.scope(account)
                row = db.execute(
                    f"SELECT mime, content FROM evidence WHERE id=? AND incident_id IN "
                    f"(SELECT id FROM incidents WHERE {scope})", (int(photo[1]), *params),
                ).fetchone()
                if row is None:
                    self.send_data(404, {"error": "Photo not found."})
                else:
                    self.send_data(200, row["content"], row["mime"])
            else:
                self.send_data(200, incident_list(db, account))

    def do_POST(self):
        path = self.path
        match = re.fullmatch(r"/api/incidents/([0-9]{1,18})/(pin|verify|reject|dispatch|add-team|remove-team|reassign|control|close|acknowledge|progress)", path)
        admin = path.removeprefix("/api/admin/") if path.startswith("/api/admin/") else None
        if path != "/api/incidents" and path not in AUTH_ROUTES and not match and admin not in ADMIN_ACTIONS and path not in services.POST:
            self.send_data(404, {"error": "Action not found."})
            return
        content_type = self.environ.get("CONTENT_TYPE", "").partition(";")[0].strip().lower()
        if content_type != "application/json":
            self.send_data(415, {"error": "Expected JSON."})
            return
        origin = self.environ.get("HTTP_ORIGIN")
        expected_origin = self.public_origin or f"http://{self.environ['HTTP_HOST']}"
        if origin is not None and origin != expected_origin:
            self.send_data(403, {"error": "Requests must come from this DMEAS site."})
            return
        try:
            length = int(self.environ.get("CONTENT_LENGTH") or "0")
            if not 0 < length <= (MAX_REPORT_BODY if path == "/api/incidents" else 8192):
                raise ValueError("Invalid request size.")
            data = json.loads(self.environ["wsgi.input"].read(length))
            if not isinstance(data, dict):
                raise ValueError("Expected a JSON object.")
            with closing(sqlite3.connect(self.database)) as db, db:
                db.execute("PRAGMA foreign_keys=ON")
                db.row_factory = sqlite3.Row
                token = read_session_cookie(self.environ.get("HTTP_COOKIE"))
                if path in AUTH_ROUTES:
                    status, result, cookie = self.account_action(db, path, data, token)
                else:
                    db.execute("BEGIN IMMEDIATE")
                    account = session_account(db, token)
                    if path in services.POST:
                        status, result = services.action(db, path, data, account, expected_origin, position)
                    elif admin is not None:
                        if account and account["role"] == "admin":
                            status, result = admin_action(db, admin, data, account)
                        else:
                            status, result = (403 if account else 401), {"error": "Administrator access is required."}
                    else:
                        status, result = self.incident_action(db, match, data, account)
                    cookie = None
        except (ValueError, UnicodeError) as error:
            self.send_data(400, {"error": str(error)})
            return
        if status < 300 and (services.configured("push") or services.brevo_ready()) and (path not in AUTH_ROUTES or path == "/api/register"):
            delivery.drain(self.database)
        self.send_data(status, result, cookie=cookie)

    def account_action(self, db, path, data, token):
        if path == "/api/logout":
            user = session_account(db, token)
            if user:
                record_audit(db, user, "Signed out", user["role"])
            end_session(db, token)
            return 200, {"account": None}, session_cookie(secure=bool(self.public_origin))
        if path == "/api/register":
            email, password = account_credentials(data)
            account = create_account(db, email, password, "civilian")
            if account is None:
                return 409, {"error": "This email already has an account."}, None
        else:
            account = authenticate(db, data)
            if account is None:
                return 401, {"error": "Email or password is incorrect."}, None
        if path == "/api/register":
            for admin in db.execute("SELECT id FROM accounts WHERE role='admin'"):
                services.notify(db, admin[0], "New civilian account registered.")
        record_audit(db, account, "Registered" if path == "/api/register" else "Signed in", account["role"])
        cookie = start_session(db, account["id"], token, secure=bool(self.public_origin))
        return (201 if path == "/api/register" else 200), {"account": account}, cookie

    def incident_action(self, db, match, data, account):
        if account is None:
            return 401, {"error": "Sign in to update reports."}
        if match is not None:
            action = match[2]
            if action in {"acknowledge", "progress"}:
                return self.responder_action(db, int(match[1]), action, data, account)
            if account["role"] != "officer":
                return 403, {"error": "Only authority officers can take this action."}
            return self.update_incident(db, int(match[1]), action, data, account)
        if account["role"] not in ("civilian", "officer"):
            return 403, {"error": "Use a civilian account to submit a report."}
        return 201, self.create_incident(db, data, account)

    def create_incident(self, db, data, account):
        owner = account["id"]
        title = required(data, "title", 100)
        simulation = data.get("simulation", False)
        if not isinstance(simulation, bool):
            raise ValueError("Invalid simulation flag.")
        if simulation:
            if account["email"] != "civilian@example.test" or account["role"] != "civilian":
                raise ValueError("Use the designated training account.")
            title = "[Simulation] " + title
        category = required(data, "category")
        severity = required(data, "severity")
        location = required(data, "location")
        description = required(data, "description", 1000)
        if category not in CATEGORIES or severity not in SEVERITIES:
            raise ValueError("Choose a valid category and severity.")
        district = lookup_choice(data, "district", DISTRICTS)
        reported = position({"public_lat": data.get("reported_lat"), "public_lng": data.get("reported_lng")})
        photos = photos_from(data)
        status, created = "Pending verification", now()
        incident = db.execute(
            """INSERT INTO incidents (title, category, severity, location, description, status, created, owner_id, district, simulation)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (title, category, severity, location, description, status, created, owner, district, simulation),
        ).lastrowid
        db.executemany("INSERT INTO evidence (incident_id,name,mime,content) VALUES (?,?,?,?)",
                       ((incident, *photo) for photo in photos))
        route = db.execute("SELECT team_id FROM routing_rules WHERE district=? AND category=?", (district,category)).fetchone()
        route_team = route[0] if route else account.get("team_id")
        db.execute("UPDATE incidents SET route_team=?,reported_lat=?,reported_lng=? WHERE id=?", (route_team,*reported,incident))
        record_history(db, incident, status, "Report received.", created, owner)
        record_audit(db, account, "Simulation submitted" if simulation else "Report submitted", str(incident))
        if severity == "Critical":
            for admin in db.execute("SELECT id FROM accounts WHERE role='admin' AND incident_access=1"):
                services.notify(db, admin[0], f"Critical report #{incident} awaiting verification · {district}", incident)
        services.staff(db,incident,owner,f"Report #{incident} awaiting verification · {district or location}")
        return {"id": incident, "reference": reference({"id": incident, "created": created}),
                "forwarded": bool(account.get("team_id") and route_team != account["team_id"])}

    def update_incident(self, db, incident, action, data, account):
        where, args = services.scope(account)
        row = db.execute(f"SELECT * FROM incidents WHERE id=? AND {where}", (incident,*args)).fetchone()
        if row is None:
            return 404, {"error": "Incident not found."}
        status = NEXT.get((row["status"], action))
        if account.get("team_id") and account["team_id"] not in (row["route_team"], row["assigned_team_id"]):
            return 403, {"error": "Only coordinating officers can change the incident."}
        if action in {"reassign", "add-team", "remove-team"} and row["status"] in {"Response dispatched", "Under control"}:
            status = row["status"]
        if row["simulation"] and action == "pin":
            raise ValueError("Simulations cannot publish a map pin.")
        if action == "pin" and row["status"] in ("Verified", "Response dispatched", "Under control"):
            latitude, longitude, radius = confirmed_area(data)
            db.execute("UPDATE incidents SET public_lat=?,public_lng=?,radius=? WHERE id=?",
                       (latitude, longitude, radius, incident))
            record_history(db, incident, "Map updated", "Officer updated the public location.", actor=account["id"])
            record_audit(db, account, "Map updated", reference(row))
            return 200, {"id": incident, "status": row["status"]}
        if status is None:
            return 409, {"error": "This action is unavailable at the current stage."}
        history_status = status
        if action in {"remove-team", "reassign"}:
            previous = (positive_id(data, "team_id") if action == "remove-team" else
                        positive_id(data, "previous_team_id") if "previous_team_id" in data else row["assigned_team_id"])
            if not any(t["id"] == previous for t in team_catalog(db, account["team_id"])["teams"]):
                return 403, {"error": "You cannot change this team's assignment."}
            old = db.execute("SELECT name FROM assignments WHERE incident_id=? AND team_id=?",
                             (incident, previous)).fetchone()
            if not old:
                return 409, {"error": "Assignment changed. Refresh and try again."}
        if action == "remove-team":
            reason = required(data, "reason", 300)
            db.execute("DELETE FROM assignments WHERE incident_id=? AND team_id=?", (incident, previous))
            if previous == row["assigned_team_id"]:
                remaining = db.execute("""SELECT team_id,name,instructions,acknowledged_at FROM assignments
                                          WHERE incident_id=? ORDER BY rowid LIMIT 1""", (incident,)).fetchone()
                primary = tuple(remaining) if remaining else (None, None, None, None)
                db.execute("""UPDATE incidents SET assigned_team_id=?,team=?,dispatch_instructions=?,
                           acknowledged_at=? WHERE id=?""", (*primary, incident))
                if not remaining and status == "Response dispatched":
                    status = "Verified"
            history_status = "Team removed"
            note = f"{old['name']} removed. Incident status · {status}."
            record_audit(db, account, "Assignment removal reason", f"#{incident} · {old['name']} · {reason}")
        elif action == "verify":
            note = required(data, "safety", 1000)
            area = required(data, "affected_area", 200) if "affected_area" in data else row["district"]
            if not row["simulation"]:
                latitude, longitude, radius = confirmed_area(data)
                if not area:
                    raise ValueError("Enter the affected area before publishing.")
            district = lookup_choice(data, 'district', DISTRICTS) if data.get('district') else row['district']
            if row["simulation"]:
                # Record instructions only in private history, never in public alert fields.
                db.execute("UPDATE incidents SET affected_area=?, district=? WHERE id=?",
                           (area, district, incident))
            else:
                db.execute("""UPDATE incidents SET safety=?, affected_area=?, public_lat=?, public_lng=?,
                            published=?, radius=?, district=? WHERE id=?""",
                           (note, area, latitude, longitude, now(), radius, district, incident))
                services.broadcast(db,district,f"{row['severity']} {row['category']} · {area} · {note}",row['owner_id'], latitude, longitude, radius)
                db.execute("INSERT INTO notification_events (incident_id,event,created) VALUES (?,?,?)",
                       (incident, "Published in-app alert", now()))
        elif action in {"dispatch", "reassign", "add-team"}:
            if account["team_id"] and "team_id" not in data:
                return 403, {"error": "Dispatch requires a team in your agency."}
            team_id = positive_id(data, "team_id")
            teams = team_catalog(db, account["team_id"])["teams"]
            team = next((t for t in teams if t["id"] == team_id), None)
            if not team:
                return 403, {"error": "Select an authorised team."}
            if not (team["responders"] or team["officers"]):
                raise ValueError("Choose a team with a responder or agency officer before dispatch.")
            if db.execute("SELECT 1 FROM assignments WHERE incident_id=? AND team_id=?", (incident,team_id)).fetchone():
                raise ValueError("Select a different team. This team is already assigned.")
            team_name = f"{team['agency']} · {team['name']}"
            instructions = required(data, "instructions", 1000)
            primary = row["assigned_team_id"]
            if action == "reassign":
                db.execute("DELETE FROM assignments WHERE incident_id=? AND team_id=?", (incident, previous))
                if previous == primary:
                    primary = team_id
                history_status = "Response reassigned"
            elif action == "add-team":
                history_status = "Additional team dispatched"
            else:
                primary = team_id
            db.execute("INSERT INTO assignments(incident_id,team_id,name,instructions) VALUES(?,?,?,?)",
                       (incident,team_id,team_name,instructions))
            if primary == team_id:
                db.execute("""UPDATE incidents SET team=?, assigned_team_id=?, dispatch_instructions=?,
                           acknowledged_at=NULL WHERE id=?""", (team_name, team_id, instructions, incident))
            note = f"{old['name']} replaced by {team_name}" if action == "reassign" else team_name
        else:
            note = required(data, ACTIONS[action], 1000)
        db.execute("UPDATE incidents SET status=? WHERE id=?", (status, incident))
        record_history(db, incident, history_status, note, actor=account["id"])
        body = f"{reference(row)} · {history_status}"
        if action == 'verify':
            body += f" · {area} · {note}"
        services.notify(db,row['owner_id'],body,incident)
        if action in {"remove-team", "reassign"}:
            for member in db.execute("SELECT id FROM accounts WHERE team_id=? AND role IN ('officer','responder') AND id<>?", (previous,account["id"])):
                services.notify(db, member[0], f"{reference(row)} · Your team's assignment has ended.", incident)
        services.staff(db,incident,account['id'],body)
        if not row['simulation'] and action in ('dispatch','control','close'):
            services.broadcast(db,row['district'],f"{body} · {row['category']} · {row['affected_area']}",
                               row['owner_id'],row['public_lat'],row['public_lng'],row['radius'])
        record_audit(db, account, ("Simulation · " if row["simulation"] else "") + history_status, reference({"id": incident, "created": row["created"]}))
        return 200, {"id": incident, "status": status}

    def responder_action(self, db, incident, action, data, account):
        if account["role"] not in ("responder", "officer") or not account.get("team_id"):
            return 403, {"error": "Only assigned team members can take this action."}
        if "team_id" in data and data["team_id"] != account["team_id"]:
            return 403, {"error": "You can only act for your own team."}
        actor_role = "Agency officer" if account["role"] == "officer" else "Responder"
        row = db.execute("SELECT i.status,a.acknowledged_at,i.created,a.name FROM incidents i JOIN assignments a ON a.incident_id=i.id WHERE i.id=? AND a.team_id=?",
                         (incident, account["team_id"])).fetchone()
        if row is None:
            return 404, {"error": "Assignment not found."}
        if row["status"] not in {"Response dispatched", "Under control"}:
            return 409, {"error": "The assignment is no longer active."}
        if action == "acknowledge":
            if row["acknowledged_at"] is None:
                stamp = now()
                db.execute("UPDATE assignments SET acknowledged_at=? WHERE incident_id=? AND team_id=?",
                           (stamp, incident, account["team_id"]))
                db.execute("UPDATE incidents SET acknowledged_at=? WHERE id=? AND assigned_team_id=?",
                           (stamp, incident, account["team_id"]))
                services.staff(db, incident, account["id"], f"Assignment acknowledged on report #{incident}.")
                record_history(db, incident, "Assignment acknowledged", f"{actor_role} acknowledged for {row['name']}.", actor=account["id"])
                record_audit(db, account, "Assignment acknowledged", reference({"id": incident, "created": row["created"]}))
            return 200, {"message": "Assignment acknowledged."}
        if row["acknowledged_at"] is None:
            return 409, {"error": "Acknowledge the assignment before logging progress."}
        note = required(data, "note", 1000)
        db.execute("UPDATE assignments SET progress=? WHERE incident_id=? AND team_id=?",
                   (note, incident, account["team_id"]))
        record_history(db, incident, "Progress update", f"{actor_role} · {row['name']} · {note}", actor=account["id"])
        services.staff(db, incident, account["id"], f"Progress update on report #{incident}.")
        record_audit(db, account, "Response progress logged", reference({"id": incident, "created": row["created"]}))
        return 200, {"message": "Progress update recorded."}


def create_application(database, public_origin=None):
    import brevo_config
    brevo_config.configure()
    push_config.configure()
    if public_origin and not re.fullmatch(r"https://[a-z0-9][a-z0-9.-]+", public_origin):
        raise ValueError("Use a public HTTPS origin without a path or trailing slash.")
    with closing(sqlite3.connect(database)) as db:
        initialize(db)

    def application(environ, start_response):
        return Request(environ, start_response, database, public_origin).handle()

    return application


class LocalServer(ThreadingMixIn, WSGIServer):
    daemon_threads = True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=3000)
    parser.add_argument("--db", type=Path, default=ROOT / "dmeas.sqlite3")
    roles = parser.add_mutually_exclusive_group()
    roles.add_argument("--create-officer", metavar="EMAIL", help="create an authority officer account and exit")
    roles.add_argument("--create-admin", metavar="EMAIL", help="create an administrator account and exit")
    roles.add_argument("--rotate-password", metavar="EMAIL", help="change a password and revoke existing sessions")
    parser.add_argument("--incident-access", action="store_true", help="allow the new administrator to view incidents")
    args = parser.parse_args()
    if args.incident_access and not args.create_admin:
        parser.error("--incident-access requires --create-admin.")
    application = create_application(args.db)
    with closing(sqlite3.connect(args.db)) as db:
        if args.rotate_password:
            password = getpass("New password: ")
            if password != getpass("Confirm password: "):
                parser.error("Passwords do not match.")
            with db:
                row = db.execute("SELECT id FROM accounts WHERE email=?", (args.rotate_password.strip().lower(),)).fetchone()
                if not row:
                    parser.error("Account not found.")
                try:
                    services.set_password(db, row[0], password, action="Password rotated from local console")
                except ValueError as error:
                    parser.error(str(error))
            print("Password updated. Sessions and recovery links revoked.")
            return
        if args.create_officer or args.create_admin:
            role = "admin" if args.create_admin else "officer"
            label = "Administrator" if args.create_admin else "Authority officer"
            password = getpass(f"{label} password: ")
            if password != getpass("Confirm password: "):
                parser.error("Passwords do not match.")
            try:
                email, password = account_credentials({"email": args.create_admin or args.create_officer, "password": password})
            except (ValueError, UnicodeError) as error:
                parser.error(str(error))
            with db:
                created = create_account(db, email, password, role, args.incident_access)
                if created is None:
                    parser.error("This email already has an account.")
                record_audit(db, created, "CLI account provisioned", role)
            print(f"{label} account created for {email}.")
            return
    with make_server("127.0.0.1", args.port, application, server_class=LocalServer) as server:
        print(f"DMEAS running at http://127.0.0.1:{args.port}", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()

"""DMEAS response teams, administration, and incident evidence."""
from base64 import b64decode
from binascii import Error as Base64Error
from datetime import datetime, timezone
import sqlite3

from accounts import account_credentials, create_account

CATEGORIES = ("Flood", "Landslide", "Fire", "Storm", "Industrial accident", "Road emergency", "Other")
DISTRICTS = (
    "Ampara", "Anuradhapura", "Badulla", "Batticaloa", "Colombo", "Galle", "Gampaha", "Hambantota",
    "Jaffna", "Kalutara", "Kandy", "Kegalle", "Kilinochchi", "Kurunegala", "Mannar", "Matale", "Matara",
    "Monaragala", "Mullaitivu", "Nuwara Eliya", "Polonnaruwa", "Puttalam", "Ratnapura", "Trincomalee", "Vavuniya",
)
MAX_PHOTO_SIZE = 10 * 1024 * 1024
MAX_PHOTOS = 2
MAX_REPORT_BODY = MAX_PHOTOS * (4 * ((MAX_PHOTO_SIZE + 2) // 3)) + 8192
ADMIN_ACTIONS = {"staff", "agencies", "teams", "routing", "accounts"}

OPERATION_SCHEMA = """
CREATE TABLE IF NOT EXISTS agencies (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE
);
CREATE TABLE IF NOT EXISTS teams (
    id INTEGER PRIMARY KEY, agency_id INTEGER NOT NULL REFERENCES agencies(id),
    name TEXT NOT NULL COLLATE NOCASE, UNIQUE(agency_id, name)
);
CREATE TABLE IF NOT EXISTS routing_rules (
    district TEXT NOT NULL, category TEXT NOT NULL, team_id INTEGER NOT NULL REFERENCES teams(id),
    PRIMARY KEY (district, category)
);
CREATE TABLE IF NOT EXISTS audit_events (
    id INTEGER PRIMARY KEY, actor_id INTEGER NOT NULL REFERENCES accounts(id),
    action TEXT NOT NULL, target TEXT NOT NULL, created TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS notification_events (
    id INTEGER PRIMARY KEY, incident_id INTEGER NOT NULL REFERENCES incidents(id),
    event TEXT NOT NULL, created TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS evidence (
    id INTEGER PRIMARY KEY, incident_id INTEGER NOT NULL REFERENCES incidents(id),
    name TEXT NOT NULL, mime TEXT NOT NULL, content BLOB NOT NULL
);
"""


def now():
    return datetime.now(timezone.utc).isoformat()


def required(data, name, limit=160):
    value = data.get(name)
    if not isinstance(value, str) or not 0 < len(value.strip()) <= limit:
        raise ValueError(f"{name.replace('_', ' ').capitalize()} must contain 1–{limit} characters.")
    return value.strip()


def lookup_choice(data, name, choices):
    value = required(data, name)
    if value not in choices:
        raise ValueError(f"Choose a valid {name}.")
    return value


def record_audit(db, actor, action, target):
    db.execute(
        "INSERT INTO audit_events (actor_id, action, target, created) VALUES (?, ?, ?, ?)",
        (actor["id"], action, target, now()),
    )


def team_directory(db):
    return db.execute(
        "SELECT teams.id, teams.name, teams.agency_id, agencies.name AS agency, "
        "(SELECT count(*) FROM accounts WHERE team_id=teams.id AND role='responder') AS responders, "
        "(SELECT count(*) FROM accounts WHERE team_id=teams.id AND role='officer') AS officers "
        "FROM teams JOIN agencies ON agencies.id=teams.agency_id ORDER BY agencies.name, teams.name"
    )


AGENCIES = (
    "Sri Lanka Police", "Municipal Fire & Rescue Services", "1990 Suwa Seriya",
    "Government and District Hospitals", "Disaster Management Centre (DMC)",
    "Sri Lanka Army", "Sri Lanka Navy", "Sri Lanka Air Force",
    "National Building Research Organisation (NBRO)", "Sri Lanka Red Cross Society",
    "Department of Meteorology",
)


# DMEAS defaults for initial review. Dispatch remains a separate officer decision.
REVIEW_AGENCIES = {
    "Flood": "Disaster Management Centre (DMC)",
    "Landslide": "National Building Research Organisation (NBRO)",
    "Fire": "Municipal Fire & Rescue Services",
    "Storm": "Department of Meteorology",
    "Industrial accident": "Municipal Fire & Rescue Services",
    "Road emergency": "Sri Lanka Police",
    "Other": "Disaster Management Centre (DMC)",
}


def activate_routes(db):
    teams = {(row["agency"], row["name"]): row["id"] for row in team_directory(db)}
    if any((agency, "Operations") not in teams for agency in REVIEW_AGENCIES.values()):
        raise ValueError("Restore missing agency Operations teams before activation.")
    replaced = []
    for district, agency, team in (("Kandy", "Agency1", "Team 1"), ("Galle", "Training", "Team B")):
        if db.execute("DELETE FROM routing_rules WHERE district=? AND category='Flood' AND team_id=?",
                      (district, teams.get((agency, team)))).rowcount:
            replaced.append(f"{district} Flood from {agency} / {team}")
    added = db.executemany("INSERT OR IGNORE INTO routing_rules(district,category,team_id) VALUES(?,?,?)",
        ((district, category, teams[agency, "Operations"])
         for district in DISTRICTS for category, agency in REVIEW_AGENCIES.items())).rowcount
    pending = db.execute("""SELECT i.id,i.category,i.district,r.team_id FROM incidents i
        JOIN routing_rules r ON r.district=i.district AND r.category=i.category
        WHERE i.status='Pending verification' AND i.route_team IS NOT r.team_id""").fetchall()
    for incident, category, district, team in pending:
        db.execute("UPDATE incidents SET route_team=? WHERE id=?", (team, incident))
        db.execute("""INSERT INTO notices(recipient,body,incident_id,created)
            SELECT id,?,?,? FROM accounts WHERE role='officer' AND team_id=?""",
            (f"Report #{incident} awaiting verification · {category} · {district}", incident, now(), team))
    message = f"{added} rules activated · {len(pending)} pending reports routed"
    if replaced:
        message += " · Replaced " + ", ".join(replaced)
    return message


def seed_agencies(db):
    for name in AGENCIES:
        added = db.execute("INSERT OR IGNORE INTO agencies(name) VALUES (?)", (name,))
        if added.rowcount:
            db.execute("INSERT INTO teams(agency_id,name) VALUES (?,?)",
                       (added.lastrowid, "Operations"))


def team_catalog(db, team_id=None):
    data = {
        "teams": [dict(row) for row in team_directory(db)],
        "rules": [dict(row) for row in db.execute(
            "SELECT district, category, team_id FROM routing_rules ORDER BY district, category"
        )],
        "districts": DISTRICTS,
    }


    if team_id is not None:
        agency = db.execute("SELECT agency_id FROM teams WHERE id=?", (team_id,)).fetchone()
        data["teams"] = [t for t in data["teams"] if agency and t["agency_id"] == agency[0]]
        allowed = {t["id"] for t in data["teams"]}
        data["rules"] = [r for r in data["rules"] if r["team_id"] in allowed]
    return data


def admin_overview(db):
    data = team_catalog(db)
    data["review_agencies"] = REVIEW_AGENCIES
    data["agencies"] = [dict(row) for row in db.execute("SELECT id, name FROM agencies ORDER BY name")]
    data["accounts"] = [dict(row) for row in db.execute(
        "SELECT id, email, role, team_id, incident_access FROM accounts ORDER BY email"
    )]
    data["audit"] = [dict(row) for row in db.execute(
        "SELECT audit_events.id, accounts.email, action, target, created FROM audit_events "
        "JOIN accounts ON accounts.id=audit_events.actor_id ORDER BY audit_events.id DESC LIMIT 100"
    )]
    data["attempts"] = [dict(row) for row in db.execute("SELECT * FROM attempts ORDER BY id DESC LIMIT 100")]
    data["channels"] = [dict(row) for row in db.execute(
        "SELECT id,channel,status,updated,due FROM deliveries ORDER BY id DESC LIMIT 100")]
    data["delivery"] = [dict(row) for row in db.execute(
        "SELECT notification_events.id, incident_id, incidents.created AS incident_created, "
        "event, notification_events.created FROM notification_events "
        "JOIN incidents ON incidents.id=notification_events.incident_id "
        "ORDER BY notification_events.id DESC LIMIT 100"
    )]
    return data


def positive_id(data, name):
    value = data.get(name)
    if type(value) is not int or not 0 < value <= 9223372036854775807:
        raise ValueError(f"Select a valid {name.replace('_id', '')}.")
    return value


def change_account(db, data, actor):
    account_id = positive_id(data, "account_id")
    target = db.execute("SELECT email, role, team_id FROM accounts WHERE id=?", (account_id,)).fetchone()
    if target is None:
        return 404, {"error": "Account not found."}
    if target["role"] == "admin":
        return 403, {"error": "Administrator accounts are managed from the local terminal."}
    role = lookup_choice(data, "role", ("civilian", "officer", "responder"))
    team = positive_id(data, "team_id") if role == "responder" or (role=="officer" and data.get("team_id")) else None
    if team is not None and db.execute("SELECT 1 FROM teams WHERE id=?", (team,)).fetchone() is None:
        raise ValueError("Select an existing response team.")
    if (role, team) != (target["role"], target["team_id"]):
        if target["team_id"] and target["team_id"] != team and db.execute("""
                SELECT 1 FROM incidents WHERE id IN (SELECT incident_id FROM assignments WHERE team_id=?)
                AND status IN ('Response dispatched','Under control')
                AND NOT EXISTS (SELECT 1 FROM accounts WHERE team_id=? AND role IN ('officer','responder') AND id<>?)
                """, (target["team_id"], target["team_id"], account_id)).fetchone():
            raise ValueError("Reassign open incidents or add another team member before moving the last responder or officer.")
        db.execute("UPDATE accounts SET role=?, team_id=? WHERE id=?", (role, team, account_id))
        db.execute("DELETE FROM sessions WHERE account_id=?", (account_id,))
        record_audit(db, actor, "Account access updated", target["email"])
    return 200, {"message": "Account access saved."}


def admin_action(db, action, data, actor):
    if action == "staff":
        role = lookup_choice(data, "role", ("officer", "responder"))
        name = required(data, "name", 100)
        email, password = account_credentials(data)
        team = positive_id(data, "team_id")
        agency = positive_id(data, "agency_id")
        if not db.execute("SELECT 1 FROM teams WHERE id=? AND agency_id=?", (team, agency)).fetchone():
            raise ValueError("Select a team belonging to this agency.")
        user = create_account(db, email, password, role)
        if not user:
            return 409, {"error": "This email already has an account."}
        db.execute("UPDATE accounts SET team_id=? WHERE id=?", (team, user["id"]))
        db.execute("""INSERT INTO profiles(account_id,name) VALUES (?,?)
                      ON CONFLICT(account_id) DO UPDATE SET name=excluded.name""", (user["id"], name))
        record_audit(db, actor, "Staff account created", f"{email} · {role} · team {team}")
        return 201, {"message": f"Created {role} account for {email}."}
    if action == "accounts":
        return change_account(db, data, actor)
    if action == "routing" and data.get("fill") == "agencies":
        result = activate_routes(db)
        record_audit(db, actor, "Agency routing activated", result)
        return 200, {"message": result}
    if action == "routing" and data.get("fill") == "missing":
        team = positive_id(data, "team_id")
        if not db.execute("SELECT 1 FROM teams WHERE id=?", (team,)).fetchone():
            raise ValueError("Choose a team.")
        count = db.executemany("INSERT OR IGNORE INTO routing_rules VALUES (?,?,?)",
            ((d, c, team) for d in DISTRICTS for c in CATEGORIES)).rowcount
        db.execute("""UPDATE incidents SET route_team=(SELECT team_id FROM routing_rules
            WHERE district=incidents.district AND category=incidents.category)
            WHERE route_team IS NULL AND status='Pending verification'""")
        record_audit(db, actor, "Routing gaps filled", f"{count} rules · team {team}")
        return 200, {"message": f"Added {count} rules. Existing rules preserved."}
    if action == "routing":
        district = lookup_choice(data, "district", DISTRICTS)
        category = lookup_choice(data, "category", CATEGORIES)
        team = positive_id(data, "team_id")
        if db.execute("SELECT 1 FROM teams WHERE id=?", (team,)).fetchone() is None:
            raise ValueError("Select an existing response team.")
        db.execute(
            "INSERT INTO routing_rules (district, category, team_id) VALUES (?,?,?) "
            "ON CONFLICT(district, category) DO UPDATE SET team_id=excluded.team_id",
            (district, category, team),
        )
        db.execute("UPDATE incidents SET route_team=? WHERE district=? AND category=? AND status='Pending verification'",
                   (team,district,category))
        record_audit(db, actor, "Routing rule saved", f"{district} · {category}")
        return 200, {"message": "Routing rule saved."}
    name = required(data, "name", 100)
    try:
        if action == "agencies":
            db.execute("INSERT INTO agencies (name) VALUES (?)", (name,))
            label = "Agency"
        else:
            agency = positive_id(data, "agency_id")
            if db.execute("SELECT 1 FROM agencies WHERE id=?", (agency,)).fetchone() is None:
                raise ValueError("Select an existing agency.")
            db.execute("INSERT INTO teams (name, agency_id) VALUES (?,?)", (name, agency))
            label = "Team"
    except sqlite3.IntegrityError:
        return 409, {"error": "This name is already in use."}
    record_audit(db, actor, f"{label} added", name)
    return 201, {"message": f"{label} added."}


def photos_from(data):
    photos = data.get("photos", [])
    if not isinstance(photos, list) or len(photos) > MAX_PHOTOS:
        raise ValueError("Attach up to two media files.")
    result = []
    for photo in photos:
        if not isinstance(photo, dict):
            raise ValueError("Choose JPEG, PNG, WebP, MP4 or WebM files.")
        name = required(photo, "name", 160)
        encoded = photo.get("content")
        if not isinstance(encoded, str) or len(encoded) > 4 * ((MAX_PHOTO_SIZE + 2) // 3):
            raise ValueError("Each file must be 10 MB or smaller.")
        try:
            content = b64decode(encoded, validate=True)
        except (Base64Error, ValueError):
            raise ValueError("Choose a valid photo file.") from None
        if not 0 < len(content) <= MAX_PHOTO_SIZE:
            raise ValueError("Each file must be 10 MB or smaller.")
        if content[4:8] == b"ftyp" and content[8:12] in (b"isom", b"mp41", b"mp42", b"avc1", b"iso2", b"M4V "):
            mime = "video/mp4"
        elif content.startswith(bytes.fromhex("1a45dfa3")) and b"webm" in content[:128]:
            mime = "video/webm"
        elif content.startswith(b"\xff\xd8\xff"):
            mime = "image/jpeg"
        elif content.startswith(b"\x89PNG\r\n\x1a\n"):
            mime = "image/png"
        elif content.startswith(b"RIFF") and content[8:12] == b"WEBP":
            mime = "image/webp"
        else:
            raise ValueError("Choose JPEG, PNG, WebP, MP4 or WebM files.")
        result.append((name, mime, content))
    return result

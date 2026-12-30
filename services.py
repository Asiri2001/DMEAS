"""Profile, geographic routing, internal communications and notification outbox."""

import json
import math
import os
import re
import secrets
from datetime import datetime, timedelta, timezone
from hashlib import sha256

from accounts import authenticate, email_address, notification_email_eligible, password_hash, validate_password
from operations import (
    DISTRICTS,
    lookup_choice,
    now,
    positive_id,
    record_audit,
    required,
)

SCHEMA = """
CREATE TABLE IF NOT EXISTS profiles(
 account_id INTEGER PRIMARY KEY REFERENCES accounts(id), name TEXT, mobile TEXT, district TEXT,
 mail INTEGER DEFAULT 0, sms INTEGER DEFAULT 0, push INTEGER DEFAULT 0, subscription TEXT);
CREATE TABLE IF NOT EXISTS resets(
 account_id INTEGER PRIMARY KEY REFERENCES accounts(id), digest TEXT UNIQUE, issued TEXT);
CREATE TABLE IF NOT EXISTS messages(
 id INTEGER PRIMARY KEY, incident_id INTEGER REFERENCES incidents(id), sender INTEGER REFERENCES accounts(id),
 body TEXT, created TEXT);
CREATE TABLE IF NOT EXISTS announcements(
 id INTEGER PRIMARY KEY, sender INTEGER REFERENCES accounts(id), district TEXT, body TEXT, created TEXT, withdrawn TEXT);
CREATE TABLE IF NOT EXISTS facilities(
 id INTEGER PRIMARY KEY, name TEXT, kind TEXT, district TEXT, lat REAL, lng REAL, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS notices(
 id INTEGER PRIMARY KEY, recipient INTEGER REFERENCES accounts(id), body TEXT, incident_id INTEGER,
 created TEXT, seen INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS inbox ON notices(recipient,id);
CREATE TABLE IF NOT EXISTS deliveries(
 id INTEGER PRIMARY KEY, notice_id INTEGER REFERENCES notices(id), channel TEXT, status TEXT, updated TEXT,
 UNIQUE(notice_id,channel));
CREATE TABLE IF NOT EXISTS attempts(id INTEGER PRIMARY KEY, delivery INTEGER, channel TEXT, status TEXT, updated TEXT);
CREATE INDEX IF NOT EXISTS delivery_queue ON deliveries(status,id);
"""
POST = {
    "/api/" + name
    for name in (
        "field",
        "profile",
        "push",
        "password",
        "forgot",
        "reset",
        "read",
        "announce",
        "withdraw",
        "facility",
        "remove-facility",
        "availability",
        "message",
        "share",
    )
}
GET = {"/api/field","/api/community", "/api/me"}


def migrate_email_defaults(db):
    # A saved profile required a district. Staff setup, GPS and push could create
    # partial rows without a preference. Preserve every completed profile choice.
    db.execute("CREATE TABLE IF NOT EXISTS notification_migrations (name TEXT PRIMARY KEY)")
    if not db.execute("INSERT OR IGNORE INTO notification_migrations VALUES ('default_mail_v1')").rowcount:
        return
    candidates = db.execute("""SELECT a.id,a.email FROM accounts a
        LEFT JOIN profiles p ON p.account_id=a.id WHERE p.district IS NULL
        AND NOT EXISTS (SELECT 1 FROM audit_events e WHERE e.actor_id=a.id AND e.action='Profile updated')""").fetchall()
    db.executemany("""INSERT INTO profiles(account_id,mail) VALUES (?,1)
        ON CONFLICT(account_id) DO UPDATE SET mail=1""",
        ((uid,) for uid, email in candidates if notification_email_eligible(email)))
    db.execute("""UPDATE profiles SET mail=0 WHERE mail=1 AND account_id IN
        (SELECT id FROM accounts WHERE lower(email) LIKE '%.test')""")


def migrate(db):
    migrate_email_defaults(db)
    for table, fields in {
        "deliveries": {"attempts":"INTEGER DEFAULT 0","due":"INTEGER"},
        "notices": {"warning":"INTEGER"},
        "profiles": {"watch_lat":"REAL", "watch_lng":"REAL"},
        "facilities": {"coordinates_source":"TEXT", "source":"TEXT", "availability":"TEXT", "checked":"TEXT", "expires":"TEXT"},
        "history": {"actor_id": "INTEGER REFERENCES accounts(id)"},
        "incidents": {"reported_lat":"REAL", "reported_lng":"REAL", "simulation": "INTEGER NOT NULL DEFAULT 0", "route_team": "INTEGER REFERENCES teams(id)", "radius": "REAL", "published": "TEXT"},
    }.items():
        columns = {row[1] for row in db.execute(f"PRAGMA table_info({table})")}
        for field, declaration in fields.items():
            if field not in columns:
                db.execute(f"ALTER TABLE {table} ADD COLUMN {field} {declaration}")
    # Restore only an exact, unique audit match. Never infer the officer from a current assignment.
    db.execute("""UPDATE history AS h SET actor_id=(
        SELECT CASE WHEN count(DISTINCT a.actor_id)=1 THEN min(a.actor_id) END
        FROM audit_events a JOIN incidents i ON i.id=h.incident_id
        WHERE a.created=h.created AND (
          (h.status='Pending verification' AND a.action='Report submitted' AND a.target=cast(i.id AS TEXT))
          OR (a.action=h.status AND a.target=printf('DM-%s-%04d',substr(i.created,1,4),i.id))))
        WHERE h.actor_id IS NULL""")
    db.execute("""UPDATE incidents SET published=(SELECT min(created) FROM history
                  WHERE incident_id=incidents.id AND status='Verified')
                  WHERE simulation=0 AND published IS NULL AND safety IS NOT NULL""")
    db.execute("""UPDATE incidents SET route_team=(SELECT team_id FROM routing_rules r
        WHERE r.district=incidents.district AND r.category=incidents.category)
        WHERE status='Pending verification' AND route_team IS NULL""")


def scope(account):
    if account["role"] == "officer":
        if account["team_id"]:
            return "(route_team=? OR id IN (SELECT incident_id FROM assignments WHERE team_id=?))", (account["team_id"], account["team_id"])
        return "1=1", ()
    if account["role"] == "admin" and account["incident_access"]:
        return "1=1", ()
    if account["role"] == "civilian":
        return "owner_id=?", (account["id"],)
    return "id IN (SELECT incident_id FROM assignments WHERE team_id=?)", (account["team_id"] if account["role"] == "responder" else None,)


def rows(db, sql, params=()):
    return [dict(row) for row in db.execute(sql, params)]


def community(db):
    return {
        "facilities": rows(db, """SELECT id,name,kind,district,lat,lng,source,coordinates_source,checked,expires,
            CASE WHEN expires > ? THEN availability ELSE NULL END AS availability
            FROM facilities WHERE active=1 ORDER BY name""", (now(),)),
        "announcements": rows(
            db,
            "SELECT id,district,body,created FROM announcements WHERE withdrawn IS NULL ORDER BY id DESC",
        ),
    }


def personal(db, account):
    uid = account["id"]
    profile = db.execute(
        "SELECT name,mobile,district,mail,sms,push,watch_lat,watch_lng FROM profiles WHERE account_id=?", (uid,)
    ).fetchone()
    return {
        "account_id": uid,
        "unit": next(iter(rows(db, """SELECT a.name AS agency,t.name AS team FROM teams t
            JOIN agencies a ON a.id=t.agency_id WHERE t.id=?""", (account["team_id"],))), None),
        "profile": dict(profile) if profile else {},
        "emailEligible": notification_email_eligible(account["email"]),
        "notices": rows(db, "SELECT * FROM notices WHERE recipient=? ORDER BY id DESC LIMIT 100", (uid,)),
        "mailStatus": next((r[0] for r in db.execute("""SELECT d.status FROM deliveries d
            JOIN notices n ON n.id=d.notice_id WHERE n.recipient=? AND d.channel='mail'
            ORDER BY d.id DESC LIMIT 1""", (uid,))), None),
        "pushStatus": next((r[0] for r in db.execute("""SELECT d.status FROM deliveries d
            JOIN notices n ON n.id=d.notice_id WHERE n.recipient=? AND d.channel='push'
            ORDER BY d.id DESC LIMIT 1""", (uid,))), None),
        "pushKey": os.getenv("DMEAS_VAPID_PUBLIC", ""),
        "channels": {key: configured(key) for key in ("mail", "sms", "push")},
    }


def brevo_ready():
    return bool(os.getenv("DMEAS_BREVO_API_KEY") and os.getenv("DMEAS_BREVO_FROM"))


def configured(channel):
    if channel == "mail" and os.getenv("DMEAS_BREVO_API_KEY"):
        return brevo_ready()
    keys = {
        "mail": ["SMTP_HOST", "SMTP_FROM"],
        "sms": ["TWILIO_SID", "TWILIO_TOKEN", "TWILIO_FROM"],
        "push": ["VAPID_PUBLIC", "VAPID_PRIVATE", "VAPID_SUBJECT" if os.getenv("DMEAS_VAPID_SUBJECT") else "VAPID_EMAIL"],
    }
    return all(os.getenv("DMEAS_" + key) for key in keys[channel])


def notify(db, uid, body, incident=None, warning=None):
    if incident and db.execute("SELECT 1 FROM incidents WHERE id=? AND simulation=1", (incident,)).fetchone():
        return
    if not uid:
        return
    key = db.execute(
        "INSERT INTO notices(recipient,body,incident_id,created,warning) VALUES(?,?,?,?,?)",
        (uid, body, incident, now(), warning),
    ).lastrowid
    profile = db.execute("SELECT * FROM profiles WHERE account_id=?", (uid,)).fetchone()
    if profile:
        for channel in ("mail", "sms", "push"):
            if not profile[channel]:
                db.execute("INSERT INTO attempts(channel,status,updated) VALUES(?,?,?)",
                           (channel,f"Skipped · preference · notice {key}",now()))
            if profile[channel]:
                state = "Queued" if configured(channel) else "Unconfigured"
                db.execute(
                    "INSERT INTO deliveries(notice_id,channel,status,updated) VALUES(?,?,?,?)",
                    (key, channel, state, now()),
                )


def broadcast(db, district, body, exclude=None, lat=None, lng=None, radius=None, warning=None):
    excluded = exclude if isinstance(exclude, set) else {exclude}
    for uid, home, x, y in db.execute(
        """SELECT account_id,district,coalesce(f.lat,watch_lat),coalesce(f.lng,watch_lng)
        FROM profiles JOIN accounts ON accounts.id=account_id LEFT JOIN fixes f ON f.user=account_id
        AND f.incident IS NULL AND f.seen>strftime('%s','now')-90
        WHERE role='civilian' AND (district=? OR watch_lat IS NOT NULL OR f.user IS NOT NULL)""", (district,)
    ):
        if uid in excluded:
            continue
        if x is not None and y is not None and radius and lat is not None and lng is not None:
            a = math.sin(math.radians(x-lat)/2)**2 + math.cos(math.radians(lat))*math.cos(
                math.radians(x))*math.sin(math.radians(y-lng)/2)**2
            if 12742 * math.asin(math.sqrt(min(1, a))) > radius:
                continue
        elif home != district:
            continue
        notify(db, uid, body, warning=warning)


def staff(db, incident, sender, body):
    recipients = db.execute(
        """SELECT a.id FROM accounts a JOIN incidents i ON i.id=?
        WHERE a.id<>? AND ((a.role='officer' AND (a.team_id IS NULL OR a.team_id=i.route_team
        OR a.team_id IN (SELECT team_id FROM assignments WHERE incident_id=i.id))) OR (a.role='responder' AND a.team_id IN (SELECT team_id FROM assignments WHERE incident_id=i.id)))""",
        (incident, sender),
    )
    for row in recipients:
        notify(db, row[0], body, incident)


def set_password(db, uid, password, *, action="Password changed"):
    validate_password(password)
    salt = secrets.token_bytes(16)
    db.execute(
        "UPDATE accounts SET salt=?,password_hash=? WHERE id=?", (salt, password_hash(password, salt), uid)
    )
    db.execute("DELETE FROM sessions WHERE account_id=?", (uid,))
    db.execute("DELETE FROM resets WHERE account_id=?", (uid,))
    record_audit(db, {"id": uid}, action, "Account")


def recovery(db, path, data, origin):
    if path == "/api/forgot":
        if not configured("mail"):
            return 503, {"error": "Email recovery is unavailable. Contact the administrator."}
        email = email_address(data.get("email"))
        row = db.execute("SELECT id FROM accounts WHERE email=?", (email,)).fetchone()
        if row:
            uid = row[0]
            cutoff = (datetime.now(timezone.utc) - timedelta(minutes=2)).isoformat()
            if not db.execute(
                "SELECT 1 FROM resets WHERE account_id=? AND issued>?", (uid, cutoff)
            ).fetchone():
                from delivery import send_mail

                token = secrets.token_urlsafe(32)
                digest = sha256(token.encode()).hexdigest()
                db.execute("INSERT OR REPLACE INTO resets VALUES(?,?,?)", (uid, digest, now()))
                # Release the SQLite writer lock before waiting on SMTP.
                db.commit()
                try:
                    send_mail(
                        email,
                        "Open this single-use link within 20 minutes to reset your DMEAS password:\n\n"
                        f"{origin}/#reset/{token}\n\n"
                        "If you did not request this, ignore this email. Do not share the link.",
                        subject="Reset your DMEAS password",
                    )
                except (OSError, ValueError, KeyError):
                    db.execute("DELETE FROM resets WHERE account_id=? AND digest=?", (uid, digest))
                    record_audit(db, {"id": uid}, "Recovery email failed", "Account")
        return 200, {"message": "If the address is registered, check your email for a reset link."}
    digest = sha256(required(data, "token").encode()).hexdigest()
    cutoff = (datetime.now(timezone.utc) - timedelta(minutes=20)).isoformat()
    row = db.execute(
        "SELECT account_id FROM resets WHERE digest=? AND issued>?", (digest, cutoff)
    ).fetchone()
    if not row:
        raise ValueError("Invalid or expired recovery link.")
    set_password(db, row[0], data.get("password"))
    return 200, {"message": "Password updated. Sign in again."}


def save_profile(db, uid, data, position):
    lat, lng = position(data)
    name = required(data, "name", 100)
    district = lookup_choice(data, "district", DISTRICTS)
    mobile = re.sub(r"[ -]", "", str(data.get("mobile", "")))
    if mobile.startswith("07"):
        mobile = "+94" + mobile[1:]
    if (mobile or data.get("sms")) and not re.fullmatch(r"\+947\d{8}", mobile):
        raise ValueError("Enter a Sri Lankan mobile number.")
    if data.get("mail"):
        email = db.execute("SELECT email FROM accounts WHERE id=?", (uid,)).fetchone()[0]
        if not notification_email_eligible(email):
            raise ValueError("Email notifications require a real account email address.")

    current = db.execute("SELECT push,subscription FROM profiles WHERE account_id=?", (uid,)).fetchone()
    db.execute(
        """INSERT OR REPLACE INTO profiles(account_id,name,mobile,district,mail,sms,push,subscription,watch_lat,watch_lng)
                  VALUES(?,?,?,?,?,?,?,?,?,?)""",
        (
            uid,
            name,
            mobile,
            district,
            bool(data.get("mail")),
            bool(data.get("sms")),
            current[0] if current else 0, current[1] if current else None, lat, lng,
        ),
    )


def push_preferences(db, uid, data):
    if data.get("disable") is True:
        db.execute("UPDATE profiles SET push=0,subscription=NULL WHERE account_id=?", (uid,))
        return 200, {"message": "Push disabled."}
    if not configured("push"):
        raise ValueError("Web Push is unavailable on this server.")
    sub = data.get("subscription")
    if not isinstance(sub, dict) or not re.fullmatch(
        r"https://(?:fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9.-]+\.notify\.windows\.com)/[A-Za-z0-9_.:~/?=&%-]+",
        str(sub.get("endpoint", "")),
    ):
        raise ValueError("Unsupported browser push service.")
    keys = sub.get("keys")
    if not isinstance(keys, dict) or not all(re.fullmatch(r"[A-Za-z0-9_-]{%d}" % size, str(keys.get(k, "")))
                                             for k, size in (("auth",22), ("p256dh",87))):
        raise ValueError("Invalid browser subscription.")
    limit = (datetime.now(timezone.utc) - timedelta(seconds=30)).isoformat()
    if db.execute("SELECT 1 FROM notices WHERE recipient=? AND body=? AND created>?",
                  (uid, "Private push notification check.", limit)).fetchone():
        raise ValueError("Wait 30 seconds before sending another check.")
    db.execute("""UPDATE profiles SET push=0,subscription=NULL WHERE subscription IS NOT NULL
               AND json_extract(subscription,'$.endpoint')=?""", (sub["endpoint"],))
    db.execute("""INSERT INTO profiles(account_id,push,subscription) VALUES(?,1,?)
        ON CONFLICT(account_id) DO UPDATE SET push=1,subscription=excluded.subscription""",
        (uid, json.dumps({"endpoint":sub["endpoint"], "keys":keys})))
    notice = db.execute("INSERT INTO notices(recipient,body,created) VALUES(?,?,?)",
                        (uid,"Private push notification check.",now())).lastrowid
    db.execute("INSERT INTO deliveries(notice_id,channel,status,updated) VALUES(?,'push','Queued',?)",
               (notice,now()))
    return 200, {"message":"Subscription saved. Check the delivery status below."}


def action(db, path, data, account, origin, position):
    if path in ("/api/forgot", "/api/reset"):
        return recovery(db, path, data, origin)
    if not account:
        return 401, {"error": "Sign in first."}
    uid, role = account["id"], account["role"]
    denied = 403, {"error": "You do not have permission for this action."}
    if path == "/api/push":
        return push_preferences(db, uid, data)
    if path == "/api/profile":
        save_profile(db, uid, data, position)
        record_audit(db, account, "Profile updated", "Account")
    elif path == "/api/password":
        if not authenticate(db, {"email": account["email"], "password": data.get("current")}):
            raise ValueError("Current password is incorrect.")
        set_password(db, uid, data.get("password"))
    elif path == "/api/read":
        db.execute("UPDATE notices SET seen=1 WHERE recipient=? AND id<=?", (uid, positive_id(data, "id")))
    elif path in ("/api/announce", "/api/withdraw"):
        if role != "officer" or account["team_id"]:
            return denied
        if path == "/api/withdraw":
            key = positive_id(data, "id")
            db.execute(
                "UPDATE announcements SET withdrawn=? WHERE id=? AND withdrawn IS NULL", (now(), key)
            )
            record_audit(db, account, "Announcement withdrawn", str(key))
        else:
            district = lookup_choice(data, "district", DISTRICTS)
            body = required(data, "body", 1000)
            db.execute(
                "INSERT INTO announcements(sender,district,body,created) VALUES(?,?,?,?)",
                (uid, district, body, now()),
            )
            broadcast(db, district, f"{district} · {body}")
            record_audit(db, account, "Announcement published", district)
    elif path == "/api/availability":
        if role != "admin":
            return denied
        key = positive_id(data, "id")
        state = lookup_choice(data, "availability", ("Accepting evacuees", "Full", "Closed", "Unconfirmed"))
        duration = lookup_choice(data, "hours", ("1", "3", "6", "12", "24"))
        checked = datetime.now(timezone.utc)
        expires = (checked + timedelta(hours=int(duration))).isoformat() if state != "Unconfirmed" else None
        if not db.execute("""UPDATE facilities SET availability=?, checked=?, expires=?
            WHERE id=? AND kind='Shelter' AND active=1""", (state, checked.isoformat(), expires, key)).rowcount:
            raise ValueError("Select an active shelter.")
        record_audit(db, account, "Shelter availability", f"#{key} · {state} · {duration}h")
    elif path in ("/api/facility", "/api/remove-facility"):
        if role != "admin":
            return denied
        if path == "/api/remove-facility":
            key = positive_id(data, "id")
            db.execute("UPDATE facilities SET active=0 WHERE id=?", (key,))
            record_audit(db, account, "Facility removed", str(key))
        else:
            lat, lng = position(data)
            if lat is None:
                raise ValueError("Select the confirmed location.")
            name = required(data, "name")
            kind = lookup_choice(data, "kind", ("Hospital", "Shelter"))
            district = lookup_choice(data, "district", DISTRICTS)
            db.execute(
                "INSERT INTO facilities(name,kind,district,lat,lng) VALUES(?,?,?,?,?)",
                (name, kind, district, lat, lng),
            )
            record_audit(db, account, "Facility added", name)
    elif path in ("/api/message", "/api/share"):
        if role not in ("officer", "responder"):
            return denied
        key = positive_id(data, "id")
        where, args = scope(account)
        incident = db.execute(f"SELECT * FROM incidents WHERE id=? AND {where}", (key, *args)).fetchone()
        if not incident:
            return denied
        if path == "/api/share":
            if not incident["safety"] or incident["status"] == "Closed":
                raise ValueError("There is no active alert to share.")
            body = f"Shared alert · {incident['affected_area']} · {incident['safety']}"
        else:
            body = required(data, "body", 1000)
        db.execute(
            "INSERT INTO messages(incident_id,sender,body,created) VALUES(?,?,?,?)", (key, uid, body, now())
        )
        staff(db, key, uid, f"New coordination message on incident #{key}.")
        record_audit(db, account, "Incident message", str(key))
    return 200, {"message": "Saved."}

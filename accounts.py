"""Accounts and expiring sessions for the local DMEAS prototype."""

from hashlib import pbkdf2_hmac, sha256
from hmac import compare_digest
from http.cookies import CookieError, SimpleCookie
import re
from secrets import token_bytes, token_urlsafe
from time import time

SESSION_COOKIE = "dmeas_session"
SESSION_LIFETIME = 8 * 60 * 60
WORK_FACTOR = 600_000

ACCOUNTS_TABLE = """
CREATE TABLE IF NOT EXISTS accounts (
    id INTEGER PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL CHECK (role IN ('civilian', 'officer', 'responder', 'admin')),
    salt BLOB NOT NULL,
    password_hash BLOB NOT NULL,
    team_id INTEGER REFERENCES teams(id),
    incident_access INTEGER NOT NULL DEFAULT 0 CHECK (incident_access IN (0, 1))
);
"""
ACCOUNT_SCHEMA = ACCOUNTS_TABLE + """
CREATE TABLE IF NOT EXISTS sessions (
    token_hash BLOB PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
);
"""


def migrate_accounts(db):
    columns = {column[1] for column in db.execute("PRAGMA table_info(accounts)")}
    if "incident_access" in columns:
        return
    db.execute(ACCOUNTS_TABLE.replace("IF NOT EXISTS accounts", "accounts_new"))
    db.execute("INSERT INTO accounts_new (id,email,role,salt,password_hash) "
               "SELECT id,email,role,salt,password_hash FROM accounts")
    db.execute("DROP TABLE accounts")
    db.execute("ALTER TABLE accounts_new RENAME TO accounts")


def email_address(value):
    if not isinstance(value, str):
        raise ValueError("Enter a valid email address.")
    email = value.strip().lower()
    if len(email) > 254 or not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
        raise ValueError("Enter a valid email address.")
    return email


def notification_email_eligible(email):
    domain = email.rsplit("@", 1)[-1].lower().rstrip(".")
    return not ("." + domain).endswith((".test", ".invalid", ".localhost", ".example",
                                         ".example.com", ".example.net", ".example.org"))


def password_hash(password, salt):
    return pbkdf2_hmac("sha256", password.encode("utf-8"), salt, WORK_FACTOR)


def account_credentials(data):
    email = email_address(data.get("email"))
    password = data.get("password")
    validate_password(password)
    return email, password


def validate_password(password):
    if not isinstance(password, str) or not 6 <= len(password) <= 128 or password.isspace():
        raise ValueError("Use a password with 6 to 128 characters.")


def create_account(db, email, password, role, incident_access=False):
    salt = token_bytes(16)
    digest = password_hash(password, salt)
    cursor = db.execute(
        "INSERT INTO accounts (email, role, salt, password_hash, incident_access) VALUES (?, ?, ?, ?, ?) "
        "ON CONFLICT(email) DO NOTHING",
        (email, role, salt, digest, incident_access),
    )
    if cursor.rowcount == 0:
        return None
    if notification_email_eligible(email):
        db.execute("INSERT INTO profiles(account_id,mail) VALUES(?,1)", (cursor.lastrowid,))
    return {"id": cursor.lastrowid, "email": email, "role": role, "team_id": None, "incident_access": bool(incident_access)}


def authenticate(db, data):
    email = data.get("email")
    password = data.get("password")
    if not isinstance(email, str) or not isinstance(password, str) or not 1 <= len(password) <= 128:
        return None
    row = db.execute(
        "SELECT id, email, role, salt, password_hash, team_id, incident_access FROM accounts WHERE email=?",
        (email.strip().lower(),),
    ).fetchone()
    digest = password_hash(password, row["salt"] if row else bytes(16))
    if row is None or not compare_digest(digest, row["password_hash"]):
        return None
    return account_profile(row)


def account_profile(row):
    account = {key: row[key] for key in ("id", "email", "role", "team_id")}
    account["incident_access"] = bool(row["incident_access"])
    return account


def read_session_cookie(header):
    cookies = SimpleCookie()
    try:
        cookies.load(header or "")
    except CookieError:
        return None
    cookie = cookies.get(SESSION_COOKIE)
    if cookie and re.fullmatch(r"[A-Za-z0-9_-]{43}", cookie.value):
        return sha256(cookie.value.encode("ascii")).digest()
    return None


def session_account(db, token_hash):
    if token_hash is None:
        return None
    row = db.execute(
        "SELECT accounts.id, accounts.email, accounts.role, accounts.team_id, accounts.incident_access FROM sessions "
        "JOIN accounts ON accounts.id=sessions.account_id "
        "WHERE sessions.token_hash=? AND sessions.expires_at>?",
        (token_hash, int(time())),
    ).fetchone()
    return account_profile(row) if row else None


def end_session(db, token_hash):
    if token_hash is not None:
        db.execute("DELETE FROM sessions WHERE token_hash=?", (token_hash,))


def start_session(db, account_id, previous_token, *, secure=False):
    token = token_urlsafe(32)
    issued = int(time())
    db.execute("DELETE FROM sessions WHERE expires_at<=?", (issued,))
    end_session(db, previous_token)
    db.execute(
        "INSERT INTO sessions (token_hash, account_id, expires_at) VALUES (?, ?, ?)",
        (sha256(token.encode("ascii")).digest(), account_id, issued + SESSION_LIFETIME),
    )
    return session_cookie(token, SESSION_LIFETIME, secure=secure)


def session_cookie(value="", max_age=0, *, secure=False):
    cookie = f"{SESSION_COOKIE}={value}; Path=/; HttpOnly; SameSite=Strict; Max-Age={max_age}"
    return f"{cookie}; Secure" if secure else cookie

"""Process the SQLite notification outbox outside the incident write transaction."""

import argparse
import json
import os
import smtplib
import sqlite3
import ssl
import time
from base64 import b64encode
from contextlib import closing
from email.message import EmailMessage
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from operations import now


def setting(key):
    return os.environ["DMEAS_" + key]


def send_mail(address, body, subject="DMEAS notification"):
    if os.getenv("DMEAS_BREVO_API_KEY"):
        if address.lower().endswith(".test"):
            raise ValueError("A deliverable email address is required.")
        payload = {
            "sender": {"name": "DMEAS", "email": setting("BREVO_FROM")},
            "to": [{"email": address}],
            "subject": subject,
            "textContent": body,
        }
        request = Request("https://api.brevo.com/v3/smtp/email",
                          data=json.dumps(payload).encode(),
                          headers={"api-key": setting("BREVO_API_KEY"), "Content-Type": "application/json"})
        with urlopen(request, timeout=5) as response:
            if not json.load(response).get("messageId"):
                raise ValueError("Brevo did not acknowledge the email.")
        return
    msg = EmailMessage()
    msg["From"] = setting("SMTP_FROM")
    msg["To"] = address
    msg["Subject"] = subject
    msg.set_content(body)
    with smtplib.SMTP(setting("SMTP_HOST"), int(os.getenv("DMEAS_SMTP_PORT", "587")), timeout=10) as client:
        client.starttls(context=ssl.create_default_context())
        if os.getenv("DMEAS_SMTP_USER"):
            client.login(setting("SMTP_USER"), setting("SMTP_PASSWORD"))
        client.send_message(msg)


def deliver(row):
    body = row["body"]
    if row["channel"] == "mail":
        if os.getenv("DMEAS_BREVO_API_KEY"):
            body = "You have a new DMEAS update. Sign in to read it: https://asiiidhana.pythonanywhere.com/#inbox"
        subjects = {
            "officer": "DMEAS | Incident review update",
            "admin": "DMEAS | Administration update",
            "civilian": "DMEAS | Alert or report update",
            "responder": "DMEAS | Assignment update",
        }
        send_mail(row["email"], body, subjects[row["role"]])
    elif row["channel"] == "sms":
        sid = setting("TWILIO_SID")
        auth = b64encode((sid + ":" + setting("TWILIO_TOKEN")).encode()).decode()
        data = urlencode({"From": setting("TWILIO_FROM"), "To": row["mobile"], "Body": body}).encode()
        request = Request(
            f"https://api.twilio.com/2010-04-01/Accounts/{sid}/Messages.json",
            data,
            headers={"Authorization": "Basic " + auth},
        )
        with urlopen(request, timeout=10) as result:
            if not json.load(result).get("sid"):
                raise ValueError("Missing message ID")
    else:
        from pywebpush import webpush

        webpush(
            subscription_info=json.loads(row["subscription"]),
            data="Private notification check." if body == "Private push notification check." else "You have a new update. Open your DMEAS inbox.",
            ttl=300,
            timeout=4,
            vapid_private_key=setting("VAPID_PRIVATE"),
            vapid_claims={"sub": os.getenv("DMEAS_VAPID_SUBJECT") or "mailto:" + setting("VAPID_EMAIL")},
        )


def process(db, push_only=False, automatic=False):
    from services import brevo_ready, configured
    db.row_factory = sqlite3.Row
    with db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("""SELECT d.id,d.channel,n.body,a.email,a.role,p.mobile,p.subscription,p.push,p.mail,p.sms
            FROM deliveries d JOIN notices n ON n.id=d.notice_id JOIN accounts a ON a.id=n.recipient
            JOIN profiles p ON p.account_id=a.id WHERE d.status='Queued'
            AND (?=0 OR d.channel='push')
            AND (?=0 OR (d.channel='push' AND ?=1) OR (d.channel='mail' AND ?=1))
            ORDER BY d.id LIMIT 1""",
            (push_only, automatic, configured("push"), brevo_ready())).fetchone()
        if not row:
            return False
        db.execute("UPDATE deliveries SET status='Sending',updated=? WHERE id=?", (now(), row["id"]))
    state = "Cancelled"
    if row[row["channel"]]:
        try:
            deliver(row)
            state = "Provider accepted"
        except Exception as error:  # noqa: BLE001 - isolate provider failures per delivery
            state = "Failed · " + type(error).__name__
            code = getattr(error, "code", None) or getattr(getattr(error, "response", None), "status_code", None)
            if code:
                state = f"Failed · HTTP {code}"
            if row["channel"] == "push" and code in (404, 410):
                with db:
                    db.execute("UPDATE profiles SET push=0,subscription=NULL WHERE subscription=?", (row["subscription"],))
    with db:
        db.execute("UPDATE deliveries SET status=?,updated=? WHERE id=?", (state, now(), row["id"]))
    return True


def drain(database):
    # Bound work for single-worker hosts. Subsequent profile polls continue the queue.
    deadline = time.monotonic() + 3
    try:
        with closing(sqlite3.connect(database, timeout=1)) as db:
            while time.monotonic() < deadline and process(db, automatic=True):
                pass
    except sqlite3.Error:
        import logging
        logging.exception("Notification outbox unavailable")


if __name__ == "__main__":
    import push_config
    import brevo_config
    brevo_config.configure()
    push_config.configure()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", required=True)
    parser.add_argument("--watch", action="store_true")
    args = parser.parse_args()
    with closing(sqlite3.connect(args.db)) as connection:
        while True:
            if not process(connection):
                if not args.watch:
                    break
                time.sleep(3)

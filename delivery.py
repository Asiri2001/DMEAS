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


def send_mail(address, body):
    msg = EmailMessage()
    msg["From"] = setting("SMTP_FROM")
    msg["To"] = address
    msg["Subject"] = "DMEAS notification"
    msg.set_content(body)
    with smtplib.SMTP(setting("SMTP_HOST"), int(os.getenv("DMEAS_SMTP_PORT", "587")), timeout=10) as client:
        client.starttls(context=ssl.create_default_context())
        if os.getenv("DMEAS_SMTP_USER"):
            client.login(setting("SMTP_USER"), setting("SMTP_PASSWORD"))
        client.send_message(msg)


def deliver(row):
    body = row["body"]
    if row["channel"] == "mail":
        send_mail(row["email"], body)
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
            data=body,
            timeout=10,
            vapid_private_key=setting("VAPID_PRIVATE"),
            vapid_claims={"sub": "mailto:" + setting("VAPID_EMAIL")},
        )


def process(db):
    db.row_factory = sqlite3.Row
    with db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("""SELECT d.id,d.channel,n.body,a.email,p.mobile,p.subscription,p.push,p.mail,p.sms
            FROM deliveries d JOIN notices n ON n.id=d.notice_id JOIN accounts a ON a.id=n.recipient
            JOIN profiles p ON p.account_id=a.id WHERE d.status='Queued' ORDER BY d.id LIMIT 1""").fetchone()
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
    with db:
        db.execute("UPDATE deliveries SET status=?,updated=? WHERE id=?", (state, now(), row["id"]))
    return True


if __name__ == "__main__":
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

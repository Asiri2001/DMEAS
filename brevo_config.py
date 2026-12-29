"""Interactive, per-host DMEAS email setup. Never put API keys in source code."""
import getpass
import json
import os
from pathlib import Path
import sys
import tempfile
from urllib.error import HTTPError

from accounts import email_address

FILE = Path.home() / ".dmeas" / "brevo.json"


def configure():
    if os.getenv("DMEAS_BREVO_API_KEY") or not FILE.exists():
        return
    if FILE.stat().st_mode & 0o077:
        print("Ignoring insecure brevo.json permissions. Use chmod 600.", file=sys.stderr)
        return
    try:
        data = json.loads(FILE.read_text())
        sender = email_address(data["sender"])
        key = data["key"]
        if isinstance(key, str) and key:
            os.environ.update(DMEAS_BREVO_FROM=sender, DMEAS_BREVO_API_KEY=key)
    except (ValueError, TypeError, KeyError, OSError):
        print("Invalid Brevo settings. Run brevo_config.py again.", file=sys.stderr)


def setup():
    if not sys.stdin.isatty():
        raise SystemExit("Run this command in an interactive terminal.")
    import delivery
    print("DMEAS email setup — a private test will go only to your own sender address.")
    sender = email_address(input("Your verified Brevo sender email: "))
    key = getpass.getpass("Brevo API key (hidden): ").strip()
    if not key or not key.isascii() or not key.isprintable():
        raise ValueError("Invalid API key")
    os.environ.update(DMEAS_BREVO_FROM=sender, DMEAS_BREVO_API_KEY=key)
    delivery.send_mail(sender, "Your DMEAS email connection check succeeded. This is a private setup message.")
    FILE.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", dir=FILE.parent, delete=False) as temp:
        json.dump({"sender": sender, "key": key}, temp)
    os.replace(temp.name, FILE)
    print("Brevo accepted the test. Check your inbox and spam folder. Restart DMEAS to activate email.")


if __name__ == "__main__":
    try:
        setup()
    except HTTPError as exc:
        sys.exit(f"Brevo returned HTTP {exc.code}. Check key permissions, sender verification and sending access.")
    except (ValueError, OSError, UnicodeError):
        sys.exit("Setup failed. Check sender, key and network access.")

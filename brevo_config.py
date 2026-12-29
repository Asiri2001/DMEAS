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


def explain_error(exc):
    # Never echo raw provider responses or authorization headers.
    detail = exc.read(8192).decode("utf-8", "replace").lower()
    if exc.code in (401, 403):
        if any(word in detail for word in ("ip address", "ip_address", "unrecognised ip", "unauthorized ip", "unrecognized ip")):
            return "Brevo blocked the network address. Review the security email for this request and verify the IP before approving."
        if "key not found" in detail or "invalid api key" in detail:
            return "Brevo did not recognize the key. Copy the full active API key, including its prefix."
        if exc.code == 401:
            return "Authentication failed. Check the full API key and look for an IP security email from Brevo."
        return "Access denied. Check transactional email permissions and sender approval."
    if exc.code == 429:
        return "Brevo rate limit reached. Try again later."
    return "Check the verified sender and transactional sending access."


def setup():
    if not sys.stdin.isatty():
        raise SystemExit("Run this command in an interactive terminal.")
    import delivery
    print("DMEAS email setup — a private test will go only to your own sender address.")
    sender = email_address(input("Your verified Brevo sender email: "))
    while True:
        key = getpass.getpass("Brevo API key (hidden, Return alone cancels): ").strip()
        if not key:
            raise SystemExit("Cancelled.")
        if (not key.isascii() or not key.isprintable() or " " in key or "*" in key
                or any(c in key for c in ('"', "'", "`")) or "..." in key
                or key.startswith(("xsmtpsib-", "xkeysib-mcp-", "xmcp-"))):
            print("Paste the full unmasked API key without spaces, quotes or labels.")
            continue
        if not key.startswith("xkeysib-"):
            print("Unexpected prefix. Check that you copied the API key, not an email or MCP key.")
            if input("Send this value to Brevo anyway? [y/N] ").strip().lower() != "y":
                continue
        suffix = getpass.getpass("Last 4 visible characters from the active Brevo key row (Return to skip): ").strip()
        if suffix and (len(suffix) != 4 or not key.endswith(suffix)):
            print("The ending does not match. Nothing was sent. Check the selected key and copy the complete value.")
            continue
        os.environ.update(DMEAS_BREVO_FROM=sender, DMEAS_BREVO_API_KEY=key)
        try:
            delivery.send_mail(sender, "Your DMEAS email connection check succeeded. This is a private setup message.")
            break
        except HTTPError as exc:
            print(f"Brevo HTTP {exc.code}. {explain_error(exc)}")
            if exc.code not in (401, 403):
                raise SystemExit(1)
    FILE.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", dir=FILE.parent, delete=False) as temp:
        json.dump({"sender": sender, "key": key}, temp)
    os.replace(temp.name, FILE)
    print("Brevo accepted the test. Check your inbox and spam folder. Restart DMEAS to activate email.")


if __name__ == "__main__":
    try:
        setup()
    except (ValueError, OSError, UnicodeError):
        sys.exit("Setup failed. Check sender, key and network access.")

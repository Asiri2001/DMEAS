"""Run once per host with the same Python environment as the web app."""
import os
from pathlib import Path
from base64 import urlsafe_b64encode

KEY = Path.home() / ".dmeas" / "push.pem"


def configure():
    if os.getenv("DMEAS_VAPID_PRIVATE") or not KEY.exists():
        return
    try:
        from pywebpush import Vapid
        from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
    except ImportError:
        return
    key = Vapid.from_file(str(KEY))
    public = key.public_key.public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
    os.environ.update(DMEAS_VAPID_PUBLIC=urlsafe_b64encode(public).decode().rstrip("="),
                      DMEAS_VAPID_PRIVATE=str(KEY),
                      DMEAS_VAPID_SUBJECT="https://asiiidhana.pythonanywhere.com")


if __name__ == "__main__":
    from pywebpush import Vapid
    KEY.parent.mkdir(mode=0o700, exist_ok=True)
    if not KEY.exists():
        key = Vapid()
        key.generate_keys()
        with os.fdopen(os.open(KEY, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "wb") as f:
            f.write(key.private_pem())
    configure()
    print("Push configured:", bool(os.getenv("DMEAS_VAPID_PUBLIC")))
    import requests
    for host in ("web.push.apple.com", "fcm.googleapis.com", "updates.push.services.mozilla.com", "wns2-sg2p.notify.windows.com"):
        try:
            response = requests.get("https://" + host + "/", timeout=4, allow_redirects=False)
            print(host, response.status_code)
        except requests.RequestException as error:
            print(host, type(error).__name__, "proxy refused" if "403" in str(error) else "")

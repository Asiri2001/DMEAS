import json
import os
import sqlite3
import unittest
from io import BytesIO
from unittest.mock import patch

import app
import delivery
import services


@patch.dict(os.environ, DMEAS_BREVO_API_KEY="mock", DMEAS_BREVO_FROM="sender@example.org")
class BrevoTests(unittest.TestCase):
    @patch("delivery.urlopen")
    def test_all_roles(self, request):
        request.side_effect = lambda *a, **kw: BytesIO(b'{"messageId":"accepted"}')
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.row_factory = sqlite3.Row
        app.initialize(db)
        for role in ("civilian", "officer", "responder", "admin"):
            email = role + "@example.org"
            user = app.create_account(db, email, "dummy-password-only", role)
            db.execute("INSERT INTO profiles(account_id,mail) VALUES(?,1)", (user["id"],))
            services.notify(db, user["id"], "private details")
            db.commit()
            self.assertTrue(delivery.process(db, automatic=True))
            req = request.call_args.args[0]
            self.assertEqual(req.full_url, "https://api.brevo.com/v3/smtp/email")
            data = json.loads(req.data)
            self.assertEqual(data["to"], [{"email": email}])
            self.assertNotIn("private details", data["textContent"])
        self.assertEqual(db.execute("SELECT count(*) FROM deliveries WHERE status='Provider accepted'").fetchone()[0], 4)

    @patch("delivery.urlopen")
    def test_rejections(self, request):
        with self.assertRaises(ValueError):
            delivery.send_mail("dummy@example.test", "ignored")
        request.assert_not_called()
        request.return_value = BytesIO(b'{}')
        with self.assertRaises(ValueError):
            delivery.send_mail("user@example.org", "message")

    @patch("delivery.urlopen")
    def test_opt_out_and_provider_failure(self, request):
        from urllib.error import HTTPError
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.row_factory = sqlite3.Row
        app.initialize(db)
        user = app.create_account(db, "person@example.org", "dummy-password-only", "civilian")
        uid = user["id"]
        db.execute("INSERT INTO profiles(account_id,mail) VALUES(?,0)", (uid,))
        services.notify(db, uid, "inbox only")
        self.assertEqual(db.execute("SELECT count(*) FROM deliveries").fetchone()[0], 0)
        db.execute("UPDATE profiles SET mail=1 WHERE account_id=?", (uid,))
        services.notify(db, uid, "private")
        db.commit()
        request.side_effect = HTTPError("https://api.brevo.com", 429, "Limit", {}, None)
        self.assertTrue(delivery.process(db, automatic=True))
        self.assertEqual(db.execute("SELECT status FROM deliveries").fetchone()[0], "Failed · HTTP 429")
        self.assertEqual(db.execute("SELECT count(*) FROM notices").fetchone()[0], 2)

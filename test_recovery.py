import json
import os
import sqlite3
import unittest
from io import BytesIO
from unittest.mock import patch

import accounts
import app
import services


@patch.dict(os.environ, DMEAS_BREVO_API_KEY="mock", DMEAS_BREVO_FROM="sender@example.org")
class RecoveryTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        app.initialize(self.db)
        self.email = "owner@example.org"
        user = accounts.create_account(self.db, self.email, "old-password", "civilian")
        accounts.start_session(self.db, user["id"], None)
        provider = patch("delivery.urlopen")
        self.request = provider.start()
        self.addCleanup(provider.stop)
        self.request.return_value = BytesIO(b'{"messageId":"accepted"}')

    def forgot(self, email=None):
        return services.recovery(self.db, "/api/forgot", {"email": email or self.email}, "https://example.org")

    def token(self):
        payload = json.loads(self.request.call_args.args[0].data)
        self.assertEqual(payload["to"], [{"email": self.email}])
        return payload["textContent"].split("https://example.org/#reset/")[1].split()[0]

    def reset(self, token):
        return services.recovery(self.db, "/api/reset", {"token": token, "password": "new123"}, "https://example.org")

    def test_reset_once_and_end_sessions(self):
        unknown = self.forgot("other@example.org")
        self.request.assert_not_called()
        self.assertEqual(self.forgot(), unknown)
        self.assertEqual(self.forgot(), unknown)
        self.request.assert_called_once()
        token = self.token()
        self.assertEqual(self.reset(token)[0], 200)
        self.assertIsNone(self.db.execute("SELECT 1 FROM sessions").fetchone())
        self.assertIsNone(accounts.authenticate(self.db, {"email": self.email, "password": "old-password"}))
        self.assertTrue(accounts.authenticate(self.db, {"email": self.email, "password": "new123"}))
        with self.assertRaises(ValueError):
            self.reset(token)

    def test_expired(self):
        self.forgot()
        self.db.execute("UPDATE resets SET issued='2000-01-01'")
        with self.assertRaises(ValueError):
            self.reset(self.token())

    def test_provider_failure(self):
        self.request.side_effect = OSError("offline")
        self.assertEqual(self.forgot(), self.forgot("other@example.org"))
        self.assertIsNone(self.db.execute("SELECT 1 FROM resets").fetchone())

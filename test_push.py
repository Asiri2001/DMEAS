"""Isolated role routing and outbox regression checks."""
import sqlite3
import unittest
from unittest.mock import patch

import accounts
import app
import delivery
import services


class PushTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        app.initialize(self.db)
        self.request = app.Request({"PATH_INFO": "/"}, None, None, None)
        self.users = {}
        for role in ("civilian", "officer", "responder", "admin"):
            user = accounts.create_account(self.db, role+"@example.test", "temporary-test-password", role)
            self.users[role] = user
            self.db.execute("INSERT INTO profiles(account_id,push,subscription) VALUES(?,1,?)",
                            (user["id"], role))
        self.db.execute("UPDATE accounts SET team_id=1 WHERE role='responder'")
        self.db.execute("UPDATE accounts SET incident_access=1 WHERE role='admin'")

    @patch("services.configured", return_value=True)
    def test_routing(self, _):
        report = dict(title="Flood", category="Flood", severity="Critical", district="Galle",
                      location="Checkpoint", description="Water rising")
        create = lambda data: self.request.create_incident(self.db, data, self.users["civilian"])["id"]
        create(dict(report, simulation=True))
        self.assertFalse(self.db.execute("SELECT 1 FROM deliveries").fetchone())
        key = create(report)
        for action, data in [("verify", dict(safety="Review", public_lat=6.04, public_lng=80.21, radius=2, confirm_area=True)), ("dispatch", dict(team_id=1, instructions="Inspect"))]:
            self.request.update_incident(self.db, key, action, data, self.users["officer"])
        self.db.commit()
        with patch("delivery.deliver") as send:
            while delivery.process(self.db, push_only=True):
                pass
            self.assertEqual({c.args[0]["subscription"] for c in send.call_args_list}, set(self.users))

    @patch("services.configured", return_value=True)
    def test_bad_endpoint(self, _):
        with self.assertRaises(ValueError):
            services.push_preferences(self.db, 1, {"subscription":{"endpoint":"https://example.org/test"}})

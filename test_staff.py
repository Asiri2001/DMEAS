"""Agency provisioning checks using an isolated database."""
import sqlite3
import unittest

import accounts
import app
import operations


class StaffTest(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        app.initialize(self.db)
        app.initialize(self.db)
        self.data = dict(email="staff@example.test", name="Example", password="test-only-password",
                         role="officer", agency_id=1, team_id=1)
        self.admin = accounts.create_account(self.db, "admin@example.test", self.data["password"], "admin")

    def test_staff(self):
        self.assertEqual(len(operations.team_catalog(self.db)["teams"]), 11)
        for role in ("officer", "responder"):
            data = dict(self.data, role=role, email=role+"@example.test")
            for status in (201, 409):
                self.assertEqual(operations.admin_action(self.db, "staff", data, self.admin)[0], status)
            user = accounts.authenticate(self.db, data)
            self.assertEqual((user["role"], user["team_id"]), (role, 1))
        self.assertEqual([t["agency_id"] for t in operations.team_catalog(self.db, 1)["teams"]], [1])

    def test_invalid_access(self):
        for change in (dict(role="admin"), dict(team_id=2), dict(team_id=None)):
            with self.assertRaises(ValueError):
                operations.admin_action(self.db, "staff", dict(self.data, **change), self.admin)
        self.assertIsNone(accounts.authenticate(self.db, self.data))

import sqlite3
import unittest

import app


class OfflineReports(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        app.initialize(self.db)
        self.api = app.Request({"PATH_INFO": "/api/incidents"}, None, None, None)
        self.owner = app.create_account(self.db, "owner@example.test", "example-only", "civilian")
        self.other = app.create_account(self.db, "other@example.test", "example-only", "officer")
        self.db.commit()
        self.report = dict(title="Road flooding", category="Flood", severity="High",
                           district="Ratnapura", location="Bridge", description="Water across road",
                           reported_lat=6.68, reported_lng=80.38, request_id="a"*32,
                           saved_at="2026-12-01T12:30:00.000Z", reporter_id=self.owner["id"])

    def submit(self, account, **changes):
        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            return self.api.incident_action(self.db, None, {**self.report, **changes}, account)

    def test_replay_after_restart(self):
        status, result = self.submit(self.owner)
        self.assertEqual(status, 201)
        app.initialize(self.db)
        self.assertEqual(self.submit(self.owner), (200, result))
        self.assertEqual(self.db.execute("SELECT count(*) FROM incidents").fetchone()[0], 1)
        history = self.db.execute("SELECT note FROM history").fetchall()
        self.assertEqual(len(history), 1)
        self.assertIn("2026-12-01 12:30 UTC", history[0][0])
        self.assertEqual(self.submit(self.owner, request_id="b"*32)[0], 201)

    def test_account_switch(self):
        self.assertEqual(self.submit(None)[0], 401)
        self.assertEqual(self.submit(self.other)[0], 409)
        self.assertIsNone(self.db.execute("SELECT id FROM incidents").fetchone())
        self.submit(self.owner)
        self.assertEqual(self.submit(self.other, reporter_id=self.other["id"])[0], 409)
        self.assertEqual(self.submit(self.other, reporter_id=self.other["id"], request_id="c"*32)[0], 201)

    def test_validation_and_rollback(self):
        for change in (dict(request_id="bad"), dict(title=" "), dict(saved_at="invalid")):
            with self.assertRaises(ValueError):
                self.submit(self.owner, **change)
        self.assertIsNone(self.db.execute("SELECT id FROM incidents").fetchone())
        self.assertIsNone(self.db.execute("SELECT * FROM report_receipts").fetchone())
        self.assertEqual(self.submit(self.owner)[0], 201)

import sqlite3
import unittest

import app


class DuplicateTest(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        app.initialize(self.db)
        self.api = app.Request({"PATH_INFO": "/"}, None, None, None)
        self.a, self.b, self.officer = [
            app.create_account(self.db, f"user{i}@example.test", "temporary-test-password", role)
            for i,role in enumerate(("civilian","civilian","officer"))]
        for owner,lat in [(self.a,6.68),(self.b,6.682)]:
            report = dict(title="Water", category="Flood", severity="High", district="Ratnapura",
                          location="Bridge", description="Flooding", reported_lat=lat, reported_lng=80.38)
            self.api.create_incident(self.db,report,owner)
        self.area = dict(public_lat=6.68, public_lng=80.38, radius=2, confirm_area=True, safety="Review")

    def act(self, key, action, **data):
        return self.api.update_incident(self.db,key,action,data,self.officer)[0]

    def test_merge(self):
        self.assertEqual(self.act(2,"verify",**self.area),409)
        with self.assertRaises(ValueError):
            self.act(2,"merge",target_id=1)
        self.assertEqual(self.act(2,"merge",target_id=1,confirm=True),200)
        self.assertEqual(self.act(2,"merge",target_id=1,confirm=True),409)
        self.assertEqual(self.act(2,"verify",**self.area),409)
        self.assertEqual(self.act(1,"verify",**self.area),200)
        app.initialize(self.db)
        self.assertEqual(len(app.public_alerts(self.db)),1)
        staff = app.incident_list(self.db,self.officer)
        self.assertEqual(len(staff),1)
        self.assertEqual(staff[0]["reporter_count"],2)
        self.assertTrue(any(e["status"]=="Report merged" and e["actor"] for e in staff[0]["history"]))
        for key,user in enumerate((self.a,self.b),1):
            items = app.incident_list(self.db,user)
            self.assertEqual([r["id"] for r in items],[key])
            self.assertEqual(items[0]["status"],"Verified")
            self.assertNotIn("linked_reports",items[0])
            self.assertEqual(items[0]["history"][-1]["status"],"Verified")
            self.assertEqual(self.db.execute("SELECT count(*) FROM notices WHERE recipient=? AND incident_id=? AND body LIKE '%Verified%'", (user["id"],key)).fetchone()[0],1)

    def test_boundaries_and_scope(self):
        self.db.execute("UPDATE incidents SET created='2026-01-01T00:00:00+00:00',route_team=1 WHERE id=1")
        self.db.execute("UPDATE incidents SET created='2026-01-01T01:00:00+00:00',route_team=2 WHERE id=2")
        self.assertTrue(app.duplicate_candidates(self.db,self.officer))
        self.assertFalse(app.duplicate_candidates(self.db,dict(self.officer,team_id=2)))
        for change in ("reported_lat=7", "category='Fire'", "simulation=1", "status='Closed'",
                       "created='2026-01-01T01:00:01+00:00'"):
            self.db.execute("SAVEPOINT boundary")
            self.db.execute("UPDATE incidents SET "+change+" WHERE id=2")
            self.assertEqual(self.act(2,"merge",target_id=1,confirm=True),409)
            self.db.execute("ROLLBACK TO boundary")
            self.db.execute("RELEASE boundary")

    def test_merge_into_verified(self):
        self.assertEqual(self.act(1,"verify",**self.area),200)
        self.assertEqual(self.act(2,"merge",target_id=1,confirm=True),200)
        self.assertEqual(app.incident_list(self.db,self.b)[0]["status"],"Verified")
        self.assertEqual(self.db.execute("SELECT count(*) FROM notification_events").fetchone()[0],1)

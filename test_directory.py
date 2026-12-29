import sqlite3
import unittest

import accounts
import app
import operations
import services


class DirectoryTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        app.initialize(self.db)

    def test_district_coverage_and_removal(self):
        items = services.community(self.db)["facilities"]
        for kind in ("Hospital", "Shelter"):
            entries = [r for r in items if r["kind"] == kind]
            self.assertCountEqual([r["district"] for r in entries], operations.DISTRICTS)
            self.assertTrue(all(r["source"] and not r["availability"] for r in entries))
            self.assertTrue(all(5.8 < r["lat"] < 10 and 79 < r["lng"] < 82 for r in entries))
        self.db.execute("UPDATE facilities SET active=0 WHERE district='Galle'")
        app.initialize(self.db)
        remaining = services.community(self.db)["facilities"]
        self.assertEqual(len(remaining), 48)
        self.assertFalse(any(r["district"] == "Galle" for r in remaining))

    def test_saved_point_outside_home_district(self):
        user = accounts.create_account(self.db, "test@example.test", "temporary-test-password", "civilian")
        services.save_profile(self.db, user["id"], dict(name="Test", district="Kandy",
                              public_lat=6.04, public_lng=80.21), app.position)
        services.broadcast(self.db, "Galle", "near", None, 6.041, 80.21, 2)
        services.broadcast(self.db, "Galle", "far", None, 6.2, 80.21, 2)
        services.broadcast(self.db, "Kandy", "outside radius", None, 7.2, 80.6, 2)
        services.broadcast(self.db, "Kandy", "home", None, 6.04, 80.21, 2)
        self.assertEqual([r[0] for r in self.db.execute("SELECT body FROM notices ORDER BY id")],
                         ["near", "home"])

    def test_preserve_routes(self):
        actor = accounts.create_account(self.db, "admin@example.test", "temporary-test-password", "admin")
        self.db.execute("INSERT INTO routing_rules VALUES ('Galle','Flood',1)")
        operations.admin_action(self.db, "routing", dict(fill="missing", team_id=2), actor)
        self.assertEqual(self.db.execute("SELECT count(*) FROM routing_rules").fetchone()[0], 175)
        self.assertEqual(self.db.execute("SELECT team_id FROM routing_rules WHERE district='Galle' "
                                        "AND category='Flood'").fetchone()[0], 1)

    def test_activation_scope_and_repeat(self):
        db = self.db
        db.execute("INSERT INTO agencies(name) VALUES ('Agency1')")
        db.execute("INSERT INTO teams(agency_id,name) VALUES (last_insert_rowid(),'Team 1')")
        db.execute("INSERT INTO routing_rules VALUES ('Kandy','Flood',last_insert_rowid())")
        db.execute("INSERT INTO routing_rules VALUES ('Matara','Other',1)")
        officer = accounts.create_account(db, "review@example.test", "temporary-test-password", "officer")
        db.execute("UPDATE accounts SET team_id=5 WHERE id=?", (officer["id"],))
        db.execute("""INSERT INTO incidents(title,category,severity,location,description,status,created,district)
                      VALUES('A','Flood','High','A','B','Pending verification','2026-01-01','Kandy')""")
        operations.activate_routes(db)
        operations.activate_routes(db)
        routes = {(r["district"],r["category"]): r["team_id"] for r in db.execute("SELECT * FROM routing_rules")}
        self.assertEqual(len(routes), 175)
        for district in operations.DISTRICTS:
            for category, team in zip(operations.CATEGORIES, [5, 9, 2, 11, 2, 1, 5]):
                expected = 1 if (district,category) == ("Matara","Other") else team
                self.assertEqual(routes[district,category], expected)
        self.assertEqual(db.execute("SELECT count(*) FROM notices").fetchone()[0], 1)
        self.assertEqual(len(app.incident_list(db, dict(officer, team_id=5))), 1)
        self.assertFalse(app.incident_list(db, dict(officer, team_id=1)))

    def test_legacy_history_requires_unique_evidence(self):
        db = self.db
        db.execute("""INSERT INTO incidents(title,category,severity,location,description,status,created,district)
                      VALUES('A','Flood','High','A','B','Verified','2026-01-01','Kandy')""")
        for date in ['2026-01-01','2026-01-02','2026-01-03']:
            app.record_history(db, 1, 'Verified', 'B', date)
        db.executemany("INSERT INTO audit_events(actor_id,action,target,created) VALUES (?,'Verified','DM-2026-0001',?)",
                       [(1,'2026-01-01'),(1,'2026-01-02'),(2,'2026-01-02')])
        app.initialize(db)
        self.assertEqual([r[0] for r in db.execute("SELECT actor_id FROM history ORDER BY id")], [1,None,None])

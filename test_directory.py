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
        self.assertCountEqual([r["district"] for r in items], operations.DISTRICTS)
        self.assertTrue(all(r["kind"] == "Hospital" and r["source"] for r in items))
        self.db.execute("UPDATE facilities SET active=0 WHERE district='Galle'")
        app.initialize(self.db)
        self.assertEqual(len(services.community(self.db)["facilities"]), 24)

    def test_saved_point_outside_home_district(self):
        user = accounts.create_account(self.db, "test@example.test", "temporary-test-password", "civilian")
        services.save_profile(self.db, user["id"], dict(name="Test", district="Kandy",
                              public_lat=6.04, public_lng=80.21), app.position)
        services.broadcast(self.db, "Galle", "near", None, 6.041, 80.21, 2)
        services.broadcast(self.db, "Galle", "far", None, 6.2, 80.21, 2)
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

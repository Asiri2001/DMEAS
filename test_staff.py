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


class DispatchSafetyTest(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        app.initialize(self.db)
        self.officer = accounts.create_account(self.db, "officer@example.test", "temporary-test-password", "officer")
        self.admin = accounts.create_account(self.db, "admin@example.test", "temporary-test-password", "admin")
        self.request = app.Request({"PATH_INFO": "/"}, None, None, None)
        self.db.execute("""INSERT INTO incidents(title,category,severity,location,description,status,created,district)
            VALUES('Incident','Road emergency','High','Kandy','Report','Verified','2026-12-01','Kandy')""")

    def test_agency_officer_assignment_scope(self):
        officer = accounts.create_account(self.db, "local@example.test", "temporary-test-password", "officer")
        officer["team_id"] = 2
        self.db.execute("UPDATE accounts SET team_id=2 WHERE id=?", (officer["id"],))
        self.db.execute("INSERT INTO profiles(account_id,name) VALUES(?, 'Local Officer')", (officer["id"],))

        def act(user, action="acknowledge", **data):
            return self.request.responder_action(self.db, 1, action, data, user)[0]

        self.db.execute("UPDATE incidents SET route_team=2")
        self.assertEqual(act(officer), 404)
        self.assertEqual(self.request.update_incident(self.db, 1, "dispatch",
                         dict(team_id=2, instructions="Inspect road"), self.officer)[0], 200)
        self.assertEqual(act(self.officer), 403)
        self.assertEqual(act(self.admin), 403)
        self.assertEqual(act(officer, team_id=1), 403)
        self.assertEqual(act(officer, "progress", note="Early"), 409)
        self.assertEqual(act(officer), 200)
        self.assertEqual(act(officer), 200)
        self.assertEqual(act(officer, "progress", note="Arrived"), 200)
        item = app.incident_list(self.db, officer)[0]
        self.assertEqual(item["my_assignment"]["progress"], "Arrived")
        events = [e for e in item["history"] if e["status"] in ("Assignment acknowledged", "Progress update")]
        self.assertEqual(len(events), 2)
        self.assertTrue(all("Local Officer" in e["actor"] and "Agency officer" in e["note"] for e in events))
        with self.assertRaisesRegex(ValueError, "last responder or officer"):
            operations.change_account(self.db, dict(account_id=officer["id"], role="civilian"), self.admin)
        self.db.execute("UPDATE incidents SET status='Closed'")
        self.assertEqual(act(officer, "progress", note="Late"), 409)

    def test_multi_agency(self):
        def responder(team):
            user = accounts.create_account(self.db, f"r{team}@example.test", "temporary-test-password", "responder")
            self.db.execute("UPDATE accounts SET team_id=? WHERE id=?", (team,user["id"]))
            return dict(user, team_id=team)

        first, second, third = map(responder, (1,2,3))
        def dispatch(action, team, **extra):
            data = dict(team_id=team, instructions=f"Duty {team}", **extra)
            return self.request.update_incident(self.db, 1, action, data, self.officer)[0]

        def respond(user, action, note=""):
            return self.request.responder_action(self.db, 1, action, {"note": note}, user)[0]

        self.assertEqual(dispatch("dispatch", 1), 200)
        self.assertEqual(respond(first, "acknowledge"), 200)
        self.assertEqual(dispatch("add-team", 2), 200)
        with self.assertRaises(ValueError):
            dispatch("add-team", 2)
        self.assertEqual(respond(second, "progress", "early"), 409)
        self.assertEqual(respond(third, "acknowledge"), 404)
        self.assertFalse(app.incident_list(self.db, third))
        self.assertEqual(respond(second, "acknowledge"), 200)
        self.assertEqual(respond(first, "progress", "On site"), 200)
        self.assertEqual(respond(second, "progress", "En route"), 200)
        app.initialize(self.db)
        cards = app.incident_list(self.db, self.officer)[0]["assignments"]
        self.assertEqual([a["progress"] for a in cards], ["On site", "En route"])
        self.assertTrue(all(a["acknowledged_at"] for a in cards))
        self.assertEqual(app.incident_list(self.db, second)[0]["dispatch_instructions"], "Duty 2")
        with self.assertRaisesRegex(ValueError, "last responder"):
            operations.change_account(self.db, dict(account_id=second["id"], role="civilian"), self.admin)
        self.assertEqual(dispatch("reassign", 3, previous_team_id=2), 200)
        self.assertFalse(app.incident_list(self.db, second))
        self.assertEqual(respond(second, "progress", "late"), 404)
        self.assertEqual(respond(third, "progress", "early"), 409)
        self.assertEqual(respond(first, "progress", "Done"), 200)

        def remove(team, actor):
            return self.request.update_incident(self.db, 1, "remove-team",
                dict(team_id=team, reason="Mistaken selection"), actor)[0]

        self.assertEqual(remove(3, dict(self.officer, team_id=1)), 403)
        self.assertEqual(remove(1, self.officer), 200)
        self.assertEqual(remove(1, self.officer), 409)
        self.assertFalse(app.incident_list(self.db, first))
        self.assertEqual(app.incident_list(self.db, third)[0]["dispatch_instructions"], "Duty 3")
        self.assertEqual(remove(3, self.officer), 200)
        app.initialize(self.db)
        incident = app.incident_list(self.db, self.officer)[0]
        self.assertEqual(incident["status"], "Verified")
        self.assertEqual(incident["assignments"], [])
        self.assertIsNone(incident["assigned_team_id"])
        events = incident["history"]
        self.assertEqual(sum(e["status"] == "Team removed" for e in events), 2)
        self.assertTrue(any("replaced by" in e["note"] for e in events))
        self.assertFalse(any("Mistaken selection" in e["note"] for e in events))
        self.assertEqual(dispatch("dispatch", 2), 200)

    def test_existing_dispatch_migrates(self):
        self.db.execute("""UPDATE incidents SET assigned_team_id=1,team='Original',dispatch_instructions='Inspect',
                           acknowledged_at='2026-12-02',status='Response dispatched'""")
        app.initialize(self.db)
        app.initialize(self.db)
        cards = app.incident_list(self.db, self.officer)[0]["assignments"]
        self.assertEqual(len(cards), 1)
        self.assertEqual(cards[0]["acknowledged_at"], "2026-12-02")

    def test_simulation_is_internal(self):
        user = accounts.create_account(self.db, "civilian@example.test", "temporary-test-password", "civilian")
        data = dict(title="Flood", category="Flood", severity="High", district="Galle",
                    location="Checkpoint", description="Water rising", simulation=True)
        with self.assertRaises(ValueError):
            self.request.create_incident(self.db, data, self.officer)
        key = self.request.create_incident(self.db, data, user)["id"]
        def update(action, **fields):
            return self.request.update_incident(self.db, key, action, fields, self.officer)
        update("verify", safety="Internal", public_lat=6.04, public_lng=80.21)
        with self.assertRaises(ValueError):
            update("pin", public_lat=6, public_lng=80)
        app.initialize(self.db)
        self.assertFalse(app.public_alerts(self.db))
        responder = accounts.create_account(self.db, "responder@example.test", "temporary-test-password", "responder")
        self.db.execute("UPDATE accounts SET team_id=1 WHERE id=?", (responder["id"],))
        update("dispatch", team_id=1, instructions="Inspect")
        update("control", note="Controlled")
        update("close", note="Done")
        for table in ("notices", "deliveries", "notification_events"):
            self.assertEqual(self.db.execute(f"SELECT count(*) FROM {table}").fetchone()[0], 0)
        data["simulation"] = False
        key = self.request.create_incident(self.db, data, user)["id"]
        update("verify", safety="Public", public_lat=6.04, public_lng=80.21, radius=2, confirm_area=True)
        self.assertEqual([a["id"] for a in app.public_alerts(self.db)], [key])

    def test_staffing_required_throughout_assignment(self):
        dispatch = dict(team_id=1, instructions="Review report")
        with self.assertRaisesRegex(ValueError, "responder"):
            self.request.update_incident(self.db, 1, "dispatch", dispatch, self.officer)
        user = accounts.create_account(self.db, "team@example.test", "temporary-test-password", "responder")
        self.db.execute("UPDATE accounts SET team_id=1 WHERE id=?", (user["id"],))
        self.assertEqual(self.request.update_incident(self.db, 1, "dispatch", dispatch, self.officer)[0], 200)
        with self.assertRaisesRegex(ValueError, "last responder"):
            operations.change_account(self.db, dict(account_id=user["id"], role="civilian"), self.admin)
        with self.assertRaisesRegex(ValueError, "different team"):
            self.request.update_incident(self.db, 1, "reassign", dispatch, self.officer)
        self.assertEqual(self.db.execute("SELECT assigned_team_id FROM incidents").fetchone()[0], 1)

    def test_shelter_expiry_and_permissions(self):
        import services
        self.db.execute("INSERT INTO facilities(name, kind, district, lat, lng) VALUES('Centre','Shelter','Galle',6,80)")
        key = self.db.execute("SELECT last_insert_rowid()").fetchone()[0]
        data = dict(id=key, availability="Full", hours="1")
        def change(actor):
            return services.action(self.db, "/api/availability", data, actor, None, app.position)[0]
        def availability():
            return next(f["availability"] for f in services.community(self.db)["facilities"] if f["id"] == key)
        self.assertEqual(change(self.officer), 403)
        self.assertEqual(change(self.admin), 200)
        self.assertEqual(availability(), "Full")
        self.db.execute("UPDATE facilities SET expires='2000-01-01' WHERE id=?", (key,))
        self.assertIsNone(availability())

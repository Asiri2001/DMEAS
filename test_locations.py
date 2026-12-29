import sqlite3
import unittest
import app


class LocationTest(unittest.TestCase):
    def test_places(self):
        self.assertEqual(set(app.place_index()), set(app.DISTRICTS))
        self.assertTrue(any(r[0]=='Muwagama' for r in app.place_index()['Ratnapura']))

    def test_confirmation(self):
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.row_factory = sqlite3.Row
        app.initialize(db)
        user, officer = [app.create_account(db, role+"@example.test", "local-example-password", role)
                         for role in ("civilian","officer")]
        request = app.Request({"PATH_INFO":"/"},None,None,None)
        report = dict(title="Flood", category="Flood", severity="High", district="Ratnapura",
                      location="Muwagama junction", description="Water rising")
        manual = request.create_incident(db, report, user)["id"]
        key = request.create_incident(db, dict(report,reported_lat=6.68,reported_lng=80.38),user)["id"]
        self.assertFalse(app.public_alerts(db))
        pending = app.incident_list(db,officer)[0]
        self.assertEqual(pending["reported_lat"],6.68)
        self.assertIsNone(pending["public_lat"])
        self.assertEqual(pending["duplicates"][0]["id"],manual)
        self.assertIsNone(pending["duplicates"][0]["metres"])
        self.assertEqual(request.update_incident(db,key,"separate",dict(target_id=manual),officer)[0],200)
        area = dict(public_lat=6.681,public_lng=80.385,radius=2,confirm_area=True,safety="Review")
        for changes in [dict(public_lat=None,public_lng=None),dict(radius=None),dict(radius=0),
                        dict(radius=101),dict(confirm_area=False),dict(confirm_area="true")]:
            with self.assertRaises(ValueError):
                request.update_incident(db,key,"verify",dict(area,**changes),officer)
        self.assertFalse(app.public_alerts(db))
        for incident in (manual,key):
            request.update_incident(db,incident,"verify",area,officer)
            with self.assertRaises(ValueError):
                request.update_incident(db,incident,"pin",dict(area,radius=0),officer)
        self.assertEqual(len(app.public_alerts(db)),2)
        self.assertNotIn("reported_lat",app.public_alerts(db)[0])
        self.assertEqual(app.public_alerts(db)[0]["public_lat"],6.681)

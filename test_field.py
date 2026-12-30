import sqlite3
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.error import HTTPError
import app
import field
import services
import delivery
import backup


class FieldTests(unittest.TestCase):
    def setUp(self):
        self.db = db = sqlite3.connect(':memory:')
        self.addCleanup(db.close)
        db.row_factory = sqlite3.Row
        app.initialize(db)
        self.officer = app.create_account(db,'officer@example.org','private-example-42','officer')
        self.member = dict(id=32,role='responder',team_id=1)
        db.execute("""INSERT INTO incidents(title,category,severity,location,description,status,created,district,
            safety,public_lat,public_lng,radius,published) VALUES('Road','Road emergency','High','Kandy','Road',
            'Response dispatched','2026-12-01','Kandy','Instructions',7.3,80.6,2,'2026-12-01')""")
        db.execute("INSERT INTO assignments(incident_id,team_id,name) VALUES(1,1,'Unit')")
        self.fix=dict(action='share',id=1,public_lat=7.3,public_lng=80.6,accuracy=12)

    def test_scope(self):
        save=lambda account:field.save(self.db,account,self.fix,app.position)[0]
        self.assertEqual(save(dict(self.member,team_id=2)),403)
        self.assertEqual(save(self.member),200)
        self.assertEqual(field.layers(self.db,self.member)[0],403)
        self.assertEqual(len(field.layers(self.db,self.officer)[1]['units']),1)
        self.assertFalse(field.layers(self.db,dict(self.officer,team_id=2))[1]['units'])
        self.db.execute('UPDATE fixes SET seen=0')
        self.assertFalse(field.layers(self.db,self.officer)[1]['units'])
        save(self.member)
        self.db.execute('DELETE FROM assignments')
        self.assertFalse(self.db.execute('SELECT * FROM fixes').fetchone())
        self.assertTrue(self.db.execute('SELECT ended FROM deployments').fetchone()[0])

    def test_approval(self):
        data=dict(action='publish',points=[[7.3,80.6],[7.31,80.62]],title='Route',source='Authority',id=1)
        save=lambda account:field.save(self.db,account,data,app.position)[0]
        with self.assertRaises(ValueError):
            save(self.officer)
        data['approved']=True
        self.assertEqual(save(self.member),403)
        self.assertEqual(save(self.officer),200)
        route=app.public_alerts(self.db)[0]['route']
        self.assertNotIn('source',route)
        self.assertEqual(data['points'],route['points'])
        self.db.execute('UPDATE paths SET expires=0')
        self.assertIsNone(field.route(self.db,1))
        save(self.officer)
        self.db.execute('UPDATE incidents SET radius=3')
        self.assertIsNone(field.route(self.db,1))

    def test_routing_retries(self):
        user=app.create_account(self.db,'civilian@example.org','private-example-42','civilian')
        self.db.execute("INSERT INTO profiles(account_id,district,mail) VALUES(?,'Colombo',1)",(user['id'],))
        field.save(self.db,user,{k:v for k,v in self.fix.items() if k!='id'},app.position)
        with patch('services.configured',return_value=True), patch('delivery.deliver',side_effect=HTTPError('https://example.org',429,'Limit',{},None)) as send:
            services.broadcast(self.db,'Kandy','Message',None,7.3,80.6,2,warning=1)
            self.db.commit()
            for attempt in range(3):
                self.assertTrue(delivery.process(self.db,automatic=True))
                self.assertFalse(delivery.process(self.db,automatic=True))
                self.db.execute('UPDATE deliveries SET due=0 WHERE due IS NOT NULL')
                self.db.commit()
            self.assertEqual(send.call_count,3)
            self.assertFalse(delivery.process(self.db))
            self.assertEqual(self.db.execute('SELECT count(*) FROM attempts WHERE delivery IS NOT NULL').fetchone()[0],3)
        field.save(self.db,user,dict(action='stop'),app.position)
        services.broadcast(self.db,'Kandy','Another',None,7.3,80.6,2)
        self.assertEqual(self.db.execute('SELECT count(*) FROM notices').fetchone()[0],1)

    def test_recovery(self):
        with TemporaryDirectory() as folder:
            db,key,out,restored=[Path(folder)/name for name in ('db','key','out','restored')]
            field.save(self.db,self.member,self.fix,app.position)
            self.db.commit()
            copy=sqlite3.connect(db)
            self.db.backup(copy)
            copy.close()
            backup.snapshot(db,key,out)
            backup.snapshot(out,key,restored,True)
            self.assertFalse(restored.stat().st_mode & 0o077)
            result=sqlite3.connect(restored)
            self.addCleanup(result.close)
            self.assertFalse(result.execute('SELECT * FROM fixes').fetchone())
            self.assertTrue(result.execute('SELECT * FROM incidents').fetchone())

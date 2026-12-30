import sqlite3
import unittest
from unittest.mock import patch

import app
import operations
import services


@patch('accounts.password_hash', return_value=b'isolated-test')
class EmailDefaults(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(':memory:')
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        app.initialize(self.db)

    def account(self, email, role='civilian'):
        return app.create_account(self.db, email, 'test-password', role)

    def enabled(self, user):
        return bool(services.personal(self.db, user)['profile'].get('mail'))

    def test_roles_and_exclusions(self, _):
        for role in ('civilian', 'admin', 'responder', 'officer'):
            user = self.account(role+'@dmeas.example.edu', role)
            self.assertTrue(self.enabled(user))
            with patch('services.configured', return_value=True):
                services.notify(self.db, user['id'], 'private')
        self.assertEqual(self.db.execute("SELECT count(*) FROM deliveries WHERE channel='mail' AND status='Queued'").fetchone()[0], 4)
        for domain in ('example.test', 'sample.TEST', 'example.com', 'sub.example.net', 'example.org', 'example.invalid'):
            user = self.account('demo@'+domain)
            self.assertFalse(self.enabled(user))
            with self.assertRaises(ValueError):
                services.save_profile(self.db, user['id'], dict(name='Test', district='Galle', mail='yes'), app.position)

    def test_previous_profiles_and_opt_out(self, _):
        missing, partial, saved, active = [self.account(f'user{i}@dmeas.example.edu') for i in range(4)]
        db = self.db
        db.execute('DELETE FROM notification_migrations')
        db.execute('DELETE FROM profiles WHERE account_id=?', (missing['id'],))
        db.execute("UPDATE profiles SET mail=0, name='Staff',push=1 WHERE account_id=?", (partial['id'],))
        db.execute("UPDATE profiles SET mail=0, district='Galle' WHERE account_id=?", (saved['id'],))
        db.execute("UPDATE profiles SET district='Galle' WHERE account_id=?", (active['id'],))
        app.initialize(db)
        self.assertEqual([self.enabled(u) for u in (missing, partial, saved, active)], [True,True,False,True])
        self.assertEqual(tuple(db.execute('SELECT name,push FROM profiles WHERE account_id=?',(partial['id'],)).fetchone()), ('Staff',1))
        services.save_profile(db, missing['id'], dict(name='User', district='Galle'), app.position)
        app.initialize(db)
        self.assertFalse(self.enabled(missing))
        self.assertEqual(db.execute('SELECT count(*) FROM deliveries').fetchone()[0], 0)

    def test_staff_creation(self, _):
        admin = self.account('admin@example.test','admin')
        data = dict(name='Officer', email='staff@dmeas.example.edu', password='test-pass', role='officer', agency_id=1, team_id=1)
        self.assertEqual(operations.admin_action(self.db,'staff',data,admin)[0],201)
        self.assertEqual(tuple(self.db.execute("SELECT name,mail FROM profiles WHERE name='Officer'").fetchone()), ('Officer',1))

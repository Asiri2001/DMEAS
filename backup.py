"""Encrypted, owner-only SQLite snapshots. Restore only to a new path."""
import argparse
from contextlib import closing
import os
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from cryptography.fernet import Fernet


def private_write(path, content):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd,'wb') as stream:
        stream.write(content)


def check(db):
    if db.execute('PRAGMA integrity_check').fetchone()[0] != 'ok':
        raise ValueError('Invalid database')
    db.execute('SELECT id FROM incidents LIMIT 1')


def snapshot(database, key, output, restore=False):
    if not key.exists() and not restore:
        private_write(key,Fernet.generate_key())
    if key.stat().st_mode & 0o077:
        raise ValueError('Key must be owner-only')
    cipher = Fernet(key.read_bytes())
    with TemporaryDirectory() as folder:
        tmp = Path(folder)/'copy.sqlite3'
        if restore:
            private_write(tmp,cipher.decrypt(database.read_bytes()))
        with closing(sqlite3.connect(tmp)) as db:
            if not restore:
                with closing(sqlite3.connect(database.resolve().as_uri()+'?mode=ro', uri=True)) as source:
                    source.backup(db)
                with db:
                    for table in ('sessions','resets','fixes'):
                        if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",(table,)).fetchone():
                            db.execute('DELETE FROM '+table)
                db.execute('VACUUM')
            check(db)
        content=tmp.read_bytes()
        private_write(output,content if restore else cipher.encrypt(content))


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ('database','key','output'):
        parser.add_argument(name,type=Path)
    parser.add_argument('--restore',action='store_true')
    snapshot(**vars(parser.parse_args()))

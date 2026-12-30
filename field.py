"""Temporary location fixes and explicitly approved incident routes."""
import json
import time

import services
from operations import now, positive_id, required, record_audit

SCHEMA = """
CREATE TABLE IF NOT EXISTS fixes(
 user INTEGER PRIMARY KEY, incident INTEGER, team INTEGER, lat REAL, lng REAL, accuracy REAL, seen INTEGER);
CREATE TABLE IF NOT EXISTS paths(
 incident INTEGER PRIMARY KEY, title TEXT, source TEXT, points TEXT, officer INTEGER, expires INTEGER);
CREATE TABLE IF NOT EXISTS deployments(
 id INTEGER PRIMARY KEY, incident INTEGER, team INTEGER, name TEXT, started TEXT, ack TEXT, arrived TEXT, ended TEXT);
CREATE INDEX IF NOT EXISTS deployment_incident ON deployments(incident,team);
CREATE TRIGGER IF NOT EXISTS start_assignment AFTER INSERT ON assignments BEGIN
 INSERT INTO deployments(incident,team,name,started) VALUES(new.incident_id,new.team_id,new.name,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS ack_assignment AFTER UPDATE OF acknowledged_at ON assignments BEGIN
 UPDATE deployments SET ack=new.acknowledged_at WHERE incident=new.incident_id AND team=new.team_id AND ended IS NULL;
END;
CREATE TRIGGER IF NOT EXISTS end_assignment AFTER DELETE ON assignments BEGIN
 DELETE FROM fixes WHERE incident=old.incident_id AND team=old.team_id;
 UPDATE deployments SET ended=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE incident=old.incident_id AND team=old.team_id AND ended IS NULL;
END;
CREATE TRIGGER IF NOT EXISTS clear_fix AFTER UPDATE OF team_id,role ON accounts BEGIN
 DELETE FROM fixes WHERE user=old.id;
END;
CREATE TRIGGER IF NOT EXISTS clear_path AFTER UPDATE OF public_lat,public_lng,radius ON incidents BEGIN
 DELETE FROM paths WHERE incident=new.id;
END;
CREATE TRIGGER IF NOT EXISTS finish_field AFTER UPDATE OF status ON incidents WHEN new.status='Closed' BEGIN
 DELETE FROM paths WHERE incident=new.id;
 DELETE FROM fixes WHERE incident=new.id;
 UPDATE deployments SET ended=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE incident=new.id AND ended IS NULL;
END;
INSERT INTO deployments(incident,team,name,ack)
 SELECT a.incident_id,a.team_id,a.name,a.acknowledged_at FROM assignments a JOIN incidents i ON i.id=a.incident_id
 WHERE i.status IN ('Response dispatched','Under control') AND NOT EXISTS
 (SELECT 1 FROM deployments WHERE incident=a.incident_id AND team=a.team_id AND ended IS NULL);
"""


def route(db, key):
    row = db.execute("SELECT title,points,expires FROM paths WHERE incident=? AND expires>?", (key,time.time())).fetchone()
    if row:
        return dict(row, points=json.loads(row['points']))


def layers(db, user):
    if user['role'] != 'officer':
        return 403, {'error':'Officer access required.'}
    scope, args = services.scope(user)
    visible = f"SELECT id FROM incidents WHERE simulation=0 AND merged_into IS NULL AND ({scope})"
    units = services.rows(db, f"""SELECT incident,lat,lng,accuracy,seen,a.name FROM fixes f
        JOIN assignments a ON a.team_id=f.team AND a.incident_id=f.incident
        WHERE seen>? AND incident IN ({visible})""", (time.time()-90,*args))
    pending = services.rows(db, f"""SELECT id incident,reported_lat lat,reported_lng lng,category name FROM incidents
        WHERE status IN ('Pending verification','Under investigation') AND reported_lat IS NOT NULL
        AND reported_lng IS NOT NULL AND id IN ({visible})""",args)
    return 200, dict(units=units,pending=pending)


def save(db,user,data,position):
    denied = 403, {'error':'This action requires an active assignment or coordinating officer.'}
    if not user:
        return denied
    uid = user['id']
    stamp = int(time.time())
    db.execute("DELETE FROM fixes WHERE seen<=?", (stamp-90,))
    action = data.get('action')
    if action == 'stop':
        db.execute("DELETE FROM fixes WHERE user=?", (uid,))
        return 200, {}
    if user['role']=='civilian' and action=='share' and 'id' not in data:
        db.execute('INSERT OR IGNORE INTO profiles(account_id) VALUES(?)',(uid,))
        key = None
    else:
        key = positive_id(data,'id')
        row = db.execute("""SELECT * FROM incidents WHERE id=? AND simulation=0
            AND status IN ('Verified','Response dispatched','Under control')""",(key,)).fetchone()
        if not row:
            return denied
    if action=='share':
        team = user.get('team_id')
        if key and (user['role'] not in ('officer','responder') or not db.execute(
                'SELECT 1 FROM assignments WHERE incident_id=? AND team_id=?',(key,team)).fetchone()):
            return denied
        lat,lng = position(data)
        accuracy = data.get('accuracy')
        if lat is None or type(accuracy) not in (int,float) or not 0 <= accuracy <= 100000:
            raise ValueError('A valid GPS fix is required.')
        db.execute('INSERT OR REPLACE INTO fixes VALUES(?,?,?,?,?,?,?)',(uid,key,team,lat,lng,accuracy,stamp))
        return 200, {}
    if user['role']!='officer' or (user['team_id'] and user['team_id'] not in (row['route_team'],row['assigned_team_id'])):
        return denied
    if action=='withdraw':
        db.execute('DELETE FROM paths WHERE incident=?',(key,))
        event = 'Route withdrawn'
    elif action=='publish' and data.get('approved') is True and row['public_lat'] is not None:
        points = data.get('points')
        if not isinstance(points,list) or not 2<=len(points)<=60:
            raise ValueError('Select 2–60 waypoints.')
        path = []
        for point in points:
            if not isinstance(point,list) or len(point)!=2 or any(type(x) not in (int,float) for x in point):
                raise ValueError('Invalid waypoint.')
            path.append(position(dict(public_lat=point[0],public_lng=point[1])))
        if len(set(path))<2:
            raise ValueError('Select distinct waypoints.')
        title = required(data,'title')
        source = required(data,'source')
        db.execute('INSERT OR REPLACE INTO paths VALUES(?,?,?,?,?,?)',
                   (key,title,source,json.dumps(path),uid,stamp+21600))
        event = 'Route approved · '+title+' · '+source
    else:
        raise ValueError('Confirm the incident pin and approve the route.')
    record_audit(db,user,event,str(key))
    return 200, {'route':route(db,key)}

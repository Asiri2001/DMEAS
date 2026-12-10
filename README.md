# DMEAS

Local coursework prototype for the Disaster Management and Emergency Alert System.

The frontend uses React and Vite. The Python backend serves the built frontend, handles the incident API, and stores reports and status history in SQLite.

## Run locally

From the project directory, use Python 3.9 or later and Node.js 22.12 or later.

```sh
npm ci
npm run build
python3 app.py
```

Open http://127.0.0.1:3000 in a browser. The app creates `dmeas.sqlite3` beside the source. Use `--port` to select another port or `--db` to select a different SQLite file.

For frontend development, leave `python3 app.py` running on port 3000 and run `npm run dev` in a second terminal. Open http://127.0.0.1:5173 for live React updates. Vite forwards API requests to Python. Run `npm run build` again to update the version served on port 3000.

## PythonAnywhere deployment

Clone this repository into `~/DMEAS` on PythonAnywhere, then run `npm ci` and `npm run build` from that directory with Node.js 22.12 or later. If you build locally, copy the generated `web/dist` directory to the same path on PythonAnywhere instead.

Create a web app using **Manual configuration** and Python 3.9 or later. Turn on **Force HTTPS**, then replace the generated WSGI configuration with the following. Set `origin` to the exact HTTPS address assigned to your app, with no trailing slash.

```python
from pathlib import Path
import sys

project = Path.home() / "DMEAS"
sys.path.insert(0, str(project))

from app import create_application

origin = "https://your-username.pythonanywhere.com"
database = Path.home() / "dmeas-data" / "dmeas.sqlite3"
database.parent.mkdir(mode=0o700, exist_ok=True)
application = create_application(database, public_origin=origin)
```

Reload the web app. The database is created outside the Git checkout. To provision a hosted administrator or officer, use the commands below with `--db "$HOME/dmeas-data/dmeas.sqlite3"` in a PythonAnywhere Bash console. Use separate hosted credentials and fictional incident data for the coursework demo.

## Demonstration

Create an officer and an administrator from the project directory. Choose separate emails and passwords of 12 to 128 characters. The commands prompt for the passwords without displaying them.

```sh
python3 app.py --create-officer officer@example.com
python3 app.py --create-admin admin@example.com
```

Use the same `--db` option when creating accounts if the running server uses a custom database. Add `--incident-access` when creating an administrator who also needs read-only access to the operations overview.

1. Open **Create account** to register a civilian account, then submit a disaster report and save the reference.
2. To demonstrate responder assignments, register a second civilian account, then sign in as administrator. Add an agency and team under **Agencies and teams**, then use **Users and roles** to make the second account a responder and assign it to that team. A routing rule can suggest this team for a district and category.
3. Sign in as officer. Review the evidence, enter the confirmed affected area and public safety instructions, and preview the alert before publishing. You can optionally publish an approved public map pin. The officer can reject the report instead.
4. Dispatch the verified incident to the configured team with instructions. Sign in as its responder to acknowledge the assignment and log progress. Sign in as officer again to mark the incident under control and close it.
5. Sign back in as the reporting civilian and view the timeline under **Track my reports**. Active verified incidents appear under **Public alerts**, which is available without signing in.

The server listens on loopback. Use fictional data. Civilians see their own reports, and responders see the incidents assigned to their team. Officers see all reports, including earlier demo reports without an account owner. Evidence supports two photos per report, up to 2 MB each. Report evidence, original location, and dispatch instructions are private. Only the approved area, safety instructions, and optional public pin are published alongside the public incident reference, category, severity, and status.

The live map uses Leaflet and OpenStreetMap tiles. Use `VITE_MAP_TILE_URL` at build time to select a compatible OpenStreetMap-derived tile endpoint. The incident list remains usable when tiles are unavailable. Notification delivery currently records in-app alert publication. Email, SMS, and browser push are pending.

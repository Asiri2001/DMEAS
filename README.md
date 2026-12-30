# DMEAS

Disaster Management and Emergency Alert System.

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

Create an officer and an administrator from the project directory. Choose separate emails and passwords of 6 to 128 characters. The commands prompt for the passwords without displaying them.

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

The server listens on loopback. Use fictional data. Civilians see their own reports, and responders see the incidents assigned to their team. Officers see all reports, including earlier demo reports without an account owner. Evidence supports up to two JPEG, PNG, WebP, MP4 or WebM files per report, up to 10 MiB each. Report evidence, original location, and dispatch instructions are private. Only the approved area, safety instructions, and optional public pin are published alongside the public incident reference, category, severity, and status.

The live map uses Leaflet and OpenStreetMap tiles. Use `VITE_MAP_TILE_URL` at build time to select a compatible OpenStreetMap-derived tile endpoint. The incident list remains usable when tiles are unavailable. Civilian profiles subscribe to district alerts. Officers with a team see reports routed or assigned to it. Officers without a team have national access and handle unmatched reports. Saving a rule also routes matching pending reports. Admins with incident access and officers can print analytics to PDF or download filtered CSV. Administrators maintain confirmed hospital and shelter locations under Facilities.

## Optional delivery services

The inbox works with SQLite alone. Configure the same environment in the API and delivery worker. Keep provider credentials outside Git. Use a test sender and consenting recipients for exercises.

- Email and password recovery use STARTTLS with `DMEAS_SMTP_HOST`, `DMEAS_SMTP_PORT` (default 587), `DMEAS_SMTP_FROM` and, for authenticated relays, `DMEAS_SMTP_USER` and `DMEAS_SMTP_PASSWORD`.
- SMS uses `DMEAS_TWILIO_SID`, `DMEAS_TWILIO_TOKEN` and `DMEAS_TWILIO_FROM`.
- Browser push requires HTTPS or localhost, browser permission, and `python3 -m pip install pywebpush` in the worker environment. Configure `DMEAS_VAPID_PUBLIC` (URL-safe base64 public key), `DMEAS_VAPID_PRIVATE` (path to the matching private PEM), and `DMEAS_VAPID_EMAIL` (contact address). Saving push preferences associates one browser per account.

For automatic Web Push, run `python3 -m pip install -r requirements.txt` and `python3 push_config.py` once in the server environment, then restart the app using that Python interpreter. The setup creates a host-specific private key under ~/.dmeas and probes provider connectivity. Keep the key private and stable. In My profile choose Enable push notifications and check the test reminder. Push drains after writes and during signed-in profile polls, with a short time budget. A dedicated worker is recommended for large queues. Failed sends remain visible in the inbox delivery status.

Run `python3 delivery.py --db dmeas.sqlite3 --watch` alongside the app for background delivery. Omit `--watch` for a single queue drain. Use the actual database path for that deployment. Confirm outbound network access and worker support before enabling a hosted channel. Recovery emails are sent directly. Other messages enter the queue when an opted-in recipient receives an update. Administration → Notification delivery shows provider acceptance and failures. A provider acceptance is an acknowledgement of submission. Check the provider before resending any interrupted or failed delivery.

### Agency staff

Open Administration → Users and roles → Create staff account. Choose an agency and team, then share the individual sign-in email and initial password privately. Staff can change their password in Profile. The eleven starter directory entries each have an Operations team. They do not connect to actual agencies. Add local teams in Agencies and teams and assign district/category rules under Routing rules.

Agency officers review incidents routed or assigned to their team, publish incident warnings on verification and dispatch within their agency. Responders see their team's assignments and can acknowledge and log progress. National officers (no team) can handle unmatched reports, dispatch across agencies and publish standalone announcements. Changing a user's role or team ends their sessions.

### Map data and routing

The hospital directory in hospitals.csv contains one mapped hospital per district.
© OpenStreetMap contributors, [ODbL 1.0](https://www.openstreetmap.org/copyright),
via the [Geofabrik Sri Lanka extract](https://download.geofabrik.de/asia/sri-lanka.html).
Each row links to its source. Way coordinates approximate the facility footprint.
Listings do not establish emergency capabilities, opening hours or bed availability.
The app imports missing records at startup and respects administrator removals.

The shelter directory in shelters.csv includes one NDRSC safety centre per district.
20 points come from the [renovated centre layer](https://www.arcgis.com/home/item.html?id=a3179c1774bf445fba9d6cd61d9c777b).
For Badulla, Batticaloa, Kandy, Monaragala and Nuwara Eliya, named sites in the
[identified centre table](https://www.arcgis.com/home/item.html?id=af26b68d846544ffa853804a554bfb71)
were matched by name and locality to the [school directory](https://www.arcgis.com/home/item.html?id=2c40919b0c5b41cc9b01e89aecfe4d37).
Both records are linked in those popups. Points were checked against
[geoBoundaries Sri Lanka ADM2](https://www.geoboundaries.org/api/current/gbOpen/LKA/ADM2/).
Coordinates indicate sites, not entrances. Confirm opening and suitability with local
authorities before travel. The directory does not establish current operating status.

Administrators can add confirmed shelter locations
under Facilities and remove stale listings. Check availability separately.

Administration → Routing rules → Fill missing routes applies the selected team
to all uncovered district and category pairs, preserving existing rules.
Choose a team only when authorised to grant its officers that access.

Activate agency routing in Administration → Routing rules. The initial review
team is selected for each uncovered district and hazard pair. DMC receives floods
and other hazards, NBRO landslides, Meteorology storms, Fire & Rescue fires and
industrial accidents, and Police road emergencies. These are configurable app
defaults. The two legacy placeholder flood rules are replaced on activation.
Existing assignments and decisions remain intact.

Under My profile, enable browser notifications separately on each device.
This option checks the inbox while signed in with a tab open. Reminders omit
incident details. Email and SMS require provider configuration and a worker.

### Brevo transactional email

Run `python3 brevo_config.py` in a private terminal on each host. Use your own verified sender address and a Brevo API key with transactional sending access. The helper sends one private check to that address and saves the configuration outside Git in `~/.dmeas/brevo.json` with owner-only permissions after provider acceptance. Alternatively, set DMEAS_BREVO_API_KEY and DMEAS_BREVO_FROM in the server environment. Restart the web app after setup. Keep keys out of source control, chat and logs.

Email notifications default to on for eligible addresses across all roles. The one-time migration preserves completed profiles and enables missing or automatically created preferences. Reserved example domains and .test addresses are excluded. To opt out, open My profile, confirm name and district, clear Email and save preferences. Role and geographic targeting still apply. The profile shows the latest delivery attempt. Placeholder .test accounts cannot receive email. Inbox notifications remain available on delivery failure. Brevo email and Web Push queues are processed after writes and during signed-in profile polls. SMS and traditional SMTP still require the delivery worker. Use an address you control.

### Field operations

- An assigned responder or agency officer can share one GPS fix at a time from the incident. The visible page requests a fix every 15 seconds. Only officers with incident access can see the latest fix. Stop, leaving the page, sign-out, removal or closure ends sharing. In case of disconnect, fixes expire after 90 seconds. The next profile poll or location write purges expired rows. No location history is maintained.
- Civilian nearby checks remain device-only by default. Separate notification sharing takes priority over a saved pin, with district fallback when no coordinates are available. The implemented interpretation of BR-011 uses a confirmed centre and inclusive great-circle radius from 0.001 to 100 km. Confirm this with the project owner because the linked document references the rule without specifying its text.
- Coordinating officers can draw an approved route from a verified incident with a confirmed pin. Check paths and source before approval. The map joins points with straight segments. No automatic routing or road safety check is provided. Routes expire in six hours or on pin changes, withdrawal or closure.
- Investigation is optional before verification. Each team acknowledges, confirms arrival and logs progress independently. Deployment timing starts with newly recorded dispatches. District scores are descriptive and use the selected reporting period.
- Public warnings include the published safety fields. Private push and Brevo updates use inbox reminders. Transient external failures retry after 60 and 300 seconds, up to three attempts, driven by profile polls and writes or the delivery.py --watch worker. Provider acceptance is distinct from a delivery receipt. Unconfigured channels remain disabled.

### Recovery

Use python3 backup.py DB KEY.fernet SNAPSHOT.encrypted with absolute paths outside the repository. Protect the generated owner-only key separately. Restore with python3 backup.py --restore SNAPSHOT.encrypted KEY.fernet NEW.sqlite3 to a fresh file. Check the restored data before switching databases. Snapshots omit sessions, resets and live fixes. The tool holds the snapshot in memory. Protect the active SQLite volume separately. Retain only authorised snapshots and rotate them according to the operator's retention policy.

### Offline incident reporting

Open DMEAS online and sign in as a civilian or officer before losing connectivity. Use HTTPS or localhost and allow browser storage. After the district list and service worker have loaded, the report form can also reopen offline on a reload of that tab. A new offline session cannot authenticate. Use manual locations or available device GPS when maps and place search are unavailable.

Select **Save offline** to queue a completed report. A failed connection during online submission also triggers a local save. Wait for confirmation of local storage before leaving. A pending report has no confirmed server receipt. If storage fails, keep the form open. Unsubmitted drafts are not saved. Use a trusted device because browser IndexedDB holds report text, coordinates and attachments locally without additional application encryption. Signing out retains pending records for the original account. Clearing site data or browser eviction can remove them.

Reconnect with the same account in the same browser and site. DMEAS retries on reconnect, app open, focus and every 30 seconds while running. No delivery is guaranteed while the app is closed or suspended. You can also retry manually or discard a saved copy. Discard cannot recall a submission. A server reference confirms receipt, not verification or dispatch. Correct validation failures before filing a replacement. Each submission has its own request ID. The server records the receipt in the incident transaction so replay after a lost response cannot create a second incident. Status history distinguishes the device save time from server receipt time.

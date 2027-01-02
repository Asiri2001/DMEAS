import { Sharing, RouteEditor, useLayers } from './field.jsx';
import { PlaceSearch, coordinates, locationText } from './location-search.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { actions, activeAlerts, categories, severities, verificationPending } from './incident.js';
import { Coordination } from './tools.jsx';
import { hasPublicPin, IncidentMap, PinPicker } from './incident-map.jsx';

const dateFormatter = new Intl.DateTimeFormat('en-LK', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Colombo',
});

export function Heading({ title, subtitle, children }) {
  return (
    <div className="heading">
      <div><h1>{title}</h1><p className="sub">{subtitle}</p></div>
      {children}
    </div>
  );
}

function Badge({ children, kind }) {
  return <span className={kind ? `badge ${kind}` : 'badge'}>{children}</span>;
}

function SeverityBadge({ severity }) {
  return <Badge kind={severity.toLowerCase()}>{severity}</Badge>;
}

export function IncidentTime({ value }) {
  return <time dateTime={value}>{dateFormatter.format(new Date(value))}</time>;
}

function ReportLink() {
  return <a className="button" href="#report">Report a disaster</a>;
}

function photoData(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve({ name: file.name, content: String(reader.result).split(',')[1] }));
    reader.onerror = reader.onabort = () => reject(reader.error || new Error('Read interrupted'));
    reader.readAsDataURL(file);
  });
}

export function ReportForm({ onReport, districts, canSimulate, offline }) {
  const [pending, setPending] = useState(false);
  const [location, setLocation] = useState('');
  const [pin, setPin] = useState(null);
  const [district,setDistrict] = useState('');
  const gpsRequest = useRef(0);
  function selectLocation(point) {
    gpsRequest.current++;
    const text = point.lat.toFixed(5)+', '+point.lng.toFixed(5);
    if (!coordinates(text)) {
      setGpsStatus('Select a location in Sri Lanka.');
      return;
    }
    setPin(coordinates(text));
    setLocation(locationText(location, point));
    setGpsStatus('Check the pin below. Drag to correct it or clear it for a text-only report.');
  }
  const [gpsStatus, setGpsStatus] = useState('You can enter the location manually.');
  const [photoError, setPhotoError] = useState('');
  const [photos, setPhotos] = useState([]);
  const [reading, setReading] = useState(false);
  const selection = useRef(0);

  function clearFiles() {
    selection.current++;
    setReading(false);
    setPhotos([]);
    setPhotoError('');
  }

  async function prepareFiles(event) {
    const input = event.currentTarget;
    const files = Array.from(input.files);
    if (!files.length) return;
    clearFiles();
    const token = selection.current;
    if (files.length > 2 || files.some(f => f.size > 10 * 1024 * 1024 || !f.size)) {
      input.value = '';
      setPhotoError('Choose one or two non-empty files of up to 10 MB each.');
      return;
    }
    // Mobile file providers can lose access between selection and submission.
    setReading(true);
    const ready = [];
    for (const file of files) {
      for (let attempt = 0; attempt < 3; attempt++) {
        if (token !== selection.current) return;
        try {
          ready.push(await photoData(file));
          break;
        } catch {
          if (token !== selection.current) return;
          if (attempt === 2) {
            input.value = '';
            setReading(false);
            setPhotoError(`Could not read ${file.name}. Your report is still here. Select the files again from device storage or continue without attachments.`);
            return;
          }
          await new Promise(resolve => setTimeout(resolve, 350 * (attempt + 1)));
        }
      }
    }
    if (token !== selection.current) return;
    setPhotos(ready);
    setReading(false);
  }
  const [descriptionLength, setDescriptionLength] = useState(0);

  function locate() {
    if (!navigator.geolocation) {
      setGpsStatus('Location is unavailable. Enter a district and landmark.');
      return;
    }
    setGpsStatus('Finding your location…');
    const current = ++gpsRequest.current;
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      if (current !== gpsRequest.current) return;
      selectLocation({lat:coords.latitude,lng:coords.longitude});
    }, () => {
      if (current !== gpsRequest.current) return;
      setGpsStatus('Location could not be found. Enter a district and landmark.');
    }, { timeout: 8000 });
  }

  async function submit(event) {
    event.preventDefault();
    if (pending || reading || photoError) return;
    const fields = new FormData(event.currentTarget);
    const simulation = fields.has('simulation');
    fields.delete('simulation');
    fields.delete('photos');
    setPending(true);
    try {
      await onReport({ ...Object.fromEntries(fields), reported_lat:pin?.lat, reported_lng:pin?.lng, simulation, photos });
    } catch (error) {
      setPhotoError(error.message);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="report-page">
      <Heading title="Report a disaster" subtitle="Describe the hazard and where it is happening." />
      <form onSubmit={submit}>
        <div className="section-stack">
          <section className="panel">
            <h2>1. What is happening?</h2>
            {canSimulate && <label className="check-row"><input type="checkbox" name="simulation" /> Internal simulation · No public warning or notifications</label>}
            <label>
              Disaster category
              <select name="category" defaultValue="" required>
                <option value="">Select an option</option>
                {categories.map(category => <option key={category}>{category}</option>)}
              </select>
            </label>
            <fieldset className="severity-options">
              <legend>Initial severity</legend>
              <div>{severities.map(severity => (
                <label key={severity}>
                  <input type="radio" name="severity" value={severity} required />
                  <SeverityBadge severity={severity} />
                </label>
              ))}</div>
            </fieldset>
            <label>Headline<input name="title" placeholder="e.g. Flooding on Main Street" maxLength={100} required /></label>
            <label>Description<textarea name="description" maxLength={1000} onChange={event => setDescriptionLength(event.target.value.length)} required /></label>
            <p className="muted">{descriptionLength}/1000 · Include any immediate risks or blocked access.</p>
          </section>
          <section className="panel">
            <h2>2. Where is it?</h2>
            <label>District<select name="district" value={district} required onChange={event => {
              gpsRequest.current++; setDistrict(event.target.value); setPin(null);
              if (coordinates(location)) setLocation('');
              setGpsStatus('You can enter the location manually.');
            }}>
              <option value="">Select a district</option>{districts.map(district => <option key={district}>{district}</option>)}
            </select></label>
            <label>
              Nearest landmark or coordinates
              <input name="location" maxLength={160} placeholder="Example: Ratnapura, Muwagama junction"
                value={location} onChange={event => {
                  gpsRequest.current++; setPin(coordinates(event.target.value)); setLocation(event.target.value);
                  setGpsStatus('GPS is optional. A district and landmark are enough to report.');
                }} required />
            </label>
            {!offline && !pin && <PlaceSearch district={district} query={location} onSelect={selectLocation} />}
            <div className="action-row">
              {pin && <button type="button" className="secondary" onClick={() => {
                gpsRequest.current++; setPin(null); if (coordinates(location)) setLocation('');
                setGpsStatus('Pin cleared. Enter a landmark or select another point.');
              }}>Clear pin</button>}
              <button type="button" className="secondary" onClick={locate}>Use current location</button>
            </div>
            <p className="muted" role="status">{gpsStatus}</p>
            {offline ? <p>Map and place search need a connection. Enter a landmark or use device GPS.</p> :
              <PinPicker value={pin} onChange={selectLocation} />}
          </section>
          <section className="panel">
            <h2>3. Photos or videos</h2>
            <label>Attach photos or videos<input name="photos" type="file" disabled={pending} onChange={prepareFiles} accept="image/jpeg,image/png,image/webp,video/mp4,video/webm" multiple /></label>
            <p className="muted">Optional. Up to two JPEG, PNG, WebP, MP4 or WebM files of 10 MB each.</p>
            {reading && <p role="status">Preparing attachments…</p>}
            {photos.length > 0 && <p role="status" style={{overflowWrap:'anywhere'}}>Ready to send · {photos.map(f => f.name).join(', ')}</p>}
            {photoError && <p className="error-text" role="alert">{photoError}</p>}
            {(photoError || reading || photos.length > 0) && <button type="button" className="secondary" disabled={pending}
              onClick={event => { event.currentTarget.form.elements.photos.value = ''; clearFiles(); }}>
              {photoError ? 'Continue without attachments' : 'Remove attachments'}
            </button>}
          </section>
        </div>
        <p className="muted">{offline ? 'Offline. Authorities will not receive this report until it syncs.' :
          'If delivery fails, DMEAS will try to save this report on this device.'}
          {' '}Saved details, GPS and attachments stay in this browser until sent or discarded. Use a trusted device.</p>
        <div className="form-footer"><button disabled={pending || reading || !!photoError}>
          {pending ? 'Processing…' : offline ? 'Save offline' : 'Submit report'}
        </button></div>
      </form>
    </div>
  );
}

function IncidentMetrics({ incidents, queue = false }) {
  const active = activeAlerts(incidents);
  return (
    <div className="metrics">
      <div className="metric">{queue ? 'Needs verification' : 'Pending verification'}
        <strong>{incidents.filter(verificationPending).length}</strong>
      </div>
      <div className="metric">{queue ? 'Verified and active' : 'Active incidents'}<strong>{active.length}</strong></div>
      {queue
        ? <div className="metric">Awaiting dispatch<strong>{active.filter(item => item.status === 'Verified').length}</strong></div>
        : <div className="metric">Critical incidents<strong>{active.filter(item => item.severity === 'Critical').length}</strong></div>}
    </div>
  );
}

function WaitingTime({ value }) {
  const age = Math.max(0, Math.floor((Date.now() - Date.parse(value)) / 60000));
  if (age < 1) return 'Less than a minute';
  if (age < 60) return `${age} min waiting`;
  if (age < 1440) return `${Math.floor(age / 60)} h waiting`;
  return `${Math.floor(age / 1440)} d waiting`;
}

function QueueRows({ incidents, review = false, empty = 'No reports to show.' }) {
  if (!incidents.length) return <p className="empty-state">{empty}</p>;
  return <div className="queue-list">{incidents.map(incident => (
    <article className={`queue-row${incident.severity === 'Critical' ? ' priority-row' : ''}`} key={incident.id}>
      <div>
        <div className="record-top"><SeverityBadge severity={incident.severity} /><Badge>{incident.status}</Badge><small>{incident.reference}</small></div>
        <h3>{incident.title}</h3>
        {!!(incident.duplicates?.length || incident.review_ids?.length) && <Badge>Possible duplicate</Badge>}
        {!!incident.linked_reports?.length && <Badge>{incident.linked_reports.length + 1} reports</Badge>}
        <p className="muted">{incident.category} · {incident.district || incident.location} · {verificationPending(incident) ? <WaitingTime value={incident.created} /> : <IncidentTime value={incident.created} />}</p>
      </div>
      <a className={`button${review && verificationPending(incident) ? '' : ' secondary'}`} href={`#incident/${incident.id}`}>
        {review && verificationPending(incident) ? 'Review report' : 'View incident'}<span className="sr-only"> {incident.reference}</span>
      </a>
    </article>
  ))}</div>;
}

export function IncidentQueue({ incidents }) {
  const [query, setQuery] = useState('');
  const [severity, setSeverity] = useState('');
  const [status, setStatus] = useState('');
  const sorted = useMemo(() => [...incidents].sort((first, second) =>
    Number(verificationPending(second)) - Number(verificationPending(first)) ||
    severities.indexOf(first.severity) - severities.indexOf(second.severity) ||
    first.created.localeCompare(second.created)), [incidents]);
  const search = query.trim().toLowerCase();
  const matches = sorted.filter(incident => (
    (!severity || incident.severity === severity) &&
    (!status || incident.status === status) &&
    [incident.reference, incident.title, incident.location, incident.district].some(value => value?.toLowerCase().includes(search))
  ));

  return (
    <>
      <Heading title="Incident queue" subtitle="Review incoming reports and monitor active incidents." />
      <IncidentMetrics incidents={incidents} queue />
      <form className="panel filters" role="search" aria-label="Filter incidents" onSubmit={event => event.preventDefault()}>
        <label>Search<input name="query" type="search" placeholder="Reference, title or location"
          value={query} onChange={event => setQuery(event.target.value)} /></label>
        <label>Severity
          <select name="severity" value={severity} onChange={event => setSeverity(event.target.value)}>
            <option value="">All severities</option>
            {severities.map(value => <option key={value}>{value}</option>)}
          </select>
        </label>
        <label>Status
          <select name="status" value={status} onChange={event => setStatus(event.target.value)}>
            <option value="">All statuses</option>
            {[...Object.keys(actions), 'Rejected', 'Closed'].map(value => <option key={value}>{value}</option>)}
          </select>
        </label>
      </form>
      <section className="panel table-panel">
        <h2>Reports in the queue</h2>
        <span className="sr-only" role="status">{matches.length} {matches.length === 1 ? 'report' : 'reports'} found.</span>
        <QueueRows incidents={matches} review empty="No reports match these filters." />
      </section>
    </>
  );
}

function VerificationForm({ incident, pending, submit, districts }) {
  const [pin,setPin] = useState(() => incident.reported_lat != null ?
    {lat:incident.reported_lat,lng:incident.reported_lng} : coordinates(incident.location));
  const [district,setDistrict] = useState(incident.district || '');
  const [query,setQuery] = useState(incident.location);
  const [radius,setRadius] = useState('');
  function choose(point) {
    setPin({lat:+point.lat.toFixed(5),lng:+point.lng.toFixed(5)});
    setQuery(locationText(query, point));
    setPreview(null);
  }
  const [preview, setPreview] = useState(null);
  function prepare(event) {
    event.preventDefault();
    setPreview(Object.fromEntries(new FormData(event.currentTarget)));
  }
  return (
    <div className="verification-form">
      {!!incident.simulation && <p>Internal simulation. No public warning, map pin or notifications.</p>}
      <form onSubmit={prepare} onInput={() => setPreview(null)}>
        <label>District<select name="district" value={district} required onChange={e => {
          setDistrict(e.target.value); setPin(null); setPreview(null);
        }}><option value="">Select district</option>{districts.map(d => <option key={d}>{d}</option>)}</select></label>
        <label>Confirmed affected area<input name="affected_area" defaultValue={incident.district ?? ''} maxLength={200} required /></label>
        <label>{incident.simulation ? "Internal instructions" : "Public safety instructions"}<textarea name="safety" maxLength={1000} required /></label>
        {!incident.simulation && <>
          <label>Find reported place<input value={query} onChange={e => {
            setQuery(e.target.value); setPin(coordinates(e.target.value)); setPreview(null);
          }} /></label>
          {!pin && <PlaceSearch district={district} query={query} onSelect={choose} />}
          <p>Check the proposed location before making it public. Click the map or drag the pin to correct it.</p>
          <label>Affected radius (km)<input name="radius" type="number" min="0.001" max="100" step="any"
            value={radius} required onChange={e => {setRadius(e.target.value);setPreview(null);}} /></label>
          <PinPicker value={pin} radius={Number(radius)} onChange={choose} />
          <input type="hidden" name="public_lat" value={pin?.lat ?? ''} />
          <input type="hidden" name="public_lng" value={pin?.lng ?? ''} />
          {!pin && <p className="muted">Select a pin to preview this alert.</p>}
        </>}
        <button type="submit" className="secondary" disabled={pending || (!incident.simulation && !pin)}>{incident.simulation ? 'Preview simulation' : 'Preview alert'}</button>
      </form>
      {preview && <div className="alert-preview">
        <h3>{incident.simulation ? 'Internal preview' : 'Public alert preview'}</h3>
        <p><SeverityBadge severity={incident.severity} /> <strong>{incident.category} alert</strong></p>
        <p>{preview.district} · {preview.affected_area} {preview.radius && "· "+preview.radius+" km"}</p><p>{preview.safety}</p>
        {(preview.public_lat || preview.public_lng) && <p className="muted">Public map pin · {preview.public_lat}, {preview.public_lng}</p>}
        <form onSubmit={event => {
          event.preventDefault();
          submit('verify', {...preview, confirm_area:event.currentTarget.elements.confirm?.checked === true});
        }}>
          {!incident.simulation && <label className="check-row"><input name="confirm" type="checkbox" required />
            I confirm the public pin and affected radius.</label>}
          <button disabled={pending}>{incident.simulation ? 'Verify internal simulation' : 'Verify and publish alert'}</button>
        </form>
      </div>}
    </div>
  );
}

function DispatchForm({ incident, catalog, pending, reassign, additional, submit }) {
  const { rules } = catalog;
  const assigned = incident.assignments || [];
  const replaceable = assigned.filter(a => catalog.teams.some(t => t.id === a.team_id));
  const teams = catalog.teams.filter(t => (t.responders || t.officers) && !assigned.some(a => a.team_id === t.id));
  const suggested = rules.find(rule => rule.district === incident.district && rule.category === incident.category && teams.some(t => t.id === rule.team_id));
  function dispatch(event) {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    if (data.team_id) data.team_id = Number(data.team_id);
    if (reassign) data.previous_team_id = Number(data.previous_team_id);
    return submit(reassign ? 'reassign' : additional ? 'add-team' : 'dispatch', data);
  }
  if (reassign && (!replaceable.length || !teams.length)) return null;
  if (additional && !teams.length) return <p className="muted">No additional staffed teams available to you. A national officer can coordinate across agencies.</p>;
  if (!teams.length) return reassign ? <p>No other staffed team in this agency.</p> :
    <p role="alert">No staffed team available. Ask an administrator to add a responder or officer, or contact a national officer.</p>;
  return (
    <form onSubmit={dispatch}>
          {reassign && <label>Team to replace<select name="previous_team_id" required defaultValue="">
            <option value="">Select assigned team</option>
            {replaceable.map(a => <option value={a.team_id} key={a.team_id}>{a.name}</option>)}
          </select></label>}
          <label>Response team<select name="team_id" defaultValue={reassign ? '' : suggested?.team_id ?? ''} required>
            <option value="">Select a team</option>
            {teams.map(team => <option key={team.id} value={team.id}>{team.agency} · {team.name} ({team.responders + team.officers} staff)</option>)}
          </select></label>
          {suggested && !reassign && <p className="muted">The routing rule suggests {teams.find(team => team.id === suggested.team_id)?.agency}.</p>}
          <label>Dispatch instructions<textarea name="instructions" maxLength={1000} required /></label>
      <div className="action-row">
        <button type="reset" className="secondary" disabled={pending}>Reset selection</button>
        <button disabled={pending}>{reassign ? 'Reassign team' : additional ? 'Add response team' : 'Dispatch team'}</button>
      </div>
    </form>
  );
}

function RemoveTeam({ incident, team, pending, submit }) {
  const [confirming, setConfirming] = useState(false);
  if (!confirming) return <button type="button" className="secondary" disabled={pending}
    onClick={() => setConfirming(true)}>Remove team</button>;
  return <form onSubmit={event => {
    event.preventDefault();
    const reason = new FormData(event.currentTarget).get('reason');
    submit('remove-team', { team_id: team.team_id, reason });
  }}>
    <p>Remove {team.name} from this incident? Responders will lose access. Previous updates stay in the history.</p>
    {team.acknowledged_at && <strong>This team has already acknowledged the assignment.</strong>}
    {incident.assignments.length === 1 && incident.status === 'Response dispatched' &&
      <p>This is the last team. The incident will return to Verified and await dispatch.</p>}
    <label>Reason for removal (admin audit log)<input name="reason" required maxLength={300} /></label>
    <div className="action-row">
      <button type="button" className="secondary" disabled={pending} onClick={() => setConfirming(false)}>Cancel</button>
      <button disabled={pending}>Confirm removal</button>
    </div>
  </form>;
}

function DecisionForms({ incident, catalog, onAction }) {
  const [pending, setPending] = useState(false);
  const [editRadius,setEditRadius] = useState(incident.radius || '');
  const [point, setPoint] = useState(() => hasPublicPin(incident)
    ? {lat: incident.public_lat, lng: incident.public_lng} : null);
  const controls = actions[incident.status] ?? [];
  if (!controls.length) return null;

  async function submit(action, data) {
    if (pending) return;
    setPending(true);
    try {
      await onAction(incident.id, action, data);
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="panel decision-panel">
      <h2>{verificationPending(incident) ? 'Verification decision' : 'Response update'}</h2>
      {incident.status==='Pending verification' && <button className="secondary" disabled={pending} onClick={()=>submit('investigate',{note:'Officer started reviewing this report.'})}>Start investigation</button>}
      {incident.safety && hasPublicPin(incident) && <RouteEditor incident={incident} />}
      {incident.assigned_team_id && catalog.teams.some(t => t.id === incident.assigned_team_id && !t.responders && !t.officers) &&
        <p role="alert">No responder or officer account is assigned to this team. Reassign the incident to a staffed team.</p>}
      {!incident.simulation && !verificationPending(incident) && !hasPublicPin(incident) && <p>Public location pending. Publish only confirmed coordinates.</p>}
      {!incident.simulation && !verificationPending(incident) && <details>
        <summary>Update public map location</summary>
        <form onSubmit={event => {
          event.preventDefault();
          submit('pin', {public_lat:point.lat, public_lng:point.lng, radius:editRadius, confirm_area:event.currentTarget.elements.confirm.checked});
        }}>
          <PinPicker value={point} radius={Number(editRadius)} onChange={setPoint} />
          <label>Affected radius (km)<input name="pinRadius" type="number" min="0.001" max="100" step="any" required value={editRadius} onChange={e => setEditRadius(e.target.value)} /></label>
          <label className="check-row" key={[point?.lat,point?.lng,editRadius].join(':')}><input name="confirm" type="checkbox" required />I confirm the corrected pin and affected radius.</label>
          <button disabled={pending || !point}>Publish corrected pin</button>
        </form>
      </details>}
      <div className="decision-forms">{controls.map(action => {
        if (action.name === 'verify') return incident.duplicates?.length ? null : <VerificationForm districts={catalog.districts} key={action.name} incident={incident} pending={pending} submit={submit} />;
        if (action.name === 'dispatch') return <DispatchForm key={action.name} incident={incident} catalog={catalog} pending={pending} submit={submit} />;
        return (
          <form key={action.name} onSubmit={event => {
            event.preventDefault();
            submit(action.name, Object.fromEntries(new FormData(event.currentTarget)));
          }}>
            <label>{action.label}<textarea name={action.field} maxLength={1000} required /></label>
            <button className={action.name === 'reject' ? 'secondary' : undefined} disabled={pending}>{action.button}</button>
          </form>
        );
      })}
      {['Response dispatched', 'Under control'].includes(incident.status) &&
        <div className="team-actions" key={incident.assignments?.map(a => a.team_id).join(',')}>
          {incident.assignments?.filter(a => catalog.teams.some(t => t.id === a.team_id)).map(a =>
            <section key={a.team_id} className="panel">
              <h3>{a.name}</h3>
              <RemoveTeam incident={incident} team={a} pending={pending} submit={submit} />
            </section>)}
          <h3>Dispatch another team</h3>
          <DispatchForm incident={incident} catalog={catalog} pending={pending} submit={submit} additional />
          {catalog.teams.some(t => (t.responders || t.officers) && !incident.assignments?.some(a => a.team_id === t.id)) &&
            <details><summary>Replace an assigned team</summary>
              <DispatchForm incident={incident} catalog={catalog} pending={pending} submit={submit} reassign />
            </details>}
        </div>}
      </div>
    </section>
  );
}

const stages = [
  ['Pending verification', 'Reported'], ['Verified', 'Verified'], ['Response dispatched', 'Dispatched'],
  ['Under control', 'Under control'], ['Closed', 'Closed'],
];

function ProgressSteps({ incident }) {
  if (incident.status === 'Rejected') return <p className="panel rejected-status"><Badge kind="critical">Rejected</Badge> The report was rejected during verification.</p>;
  const sequence = incident.history.some(e=>e.status==='Under investigation') ? [stages[0],['Under investigation','Investigating'],...stages.slice(1)] : stages;
  return <ol style={{"--steps":sequence.length}} className="panel progress-steps" aria-label="Report progress">{sequence.map(([status, label], index) => {
    const entry = index <= sequence.findIndex(([value]) => value === incident.status) &&
      incident.history.slice().reverse().find(event => event.status === status);
    const current = incident.status === status;
    return <li key={status} className={entry ? 'reached' : undefined} aria-current={current ? 'step' : undefined}>
      <span className="step-marker" aria-hidden="true">{entry && !current ? '✓' : index + 1}</span><strong>{label}</strong>
      <small>{entry ? <IncidentTime value={entry.created} /> : 'Pending'}</small>
    </li>;
  })}</ol>;
}

function IncidentTimeline({ history }) {
  return <ol className="timeline">{history.map((event, index) => (
    <li key={index}><strong>{event.status}</strong><small> · <IncidentTime value={event.created} /></small>{event.actor && <small> · {event.actor}</small>}<p>{event.note}</p></li>
  ))}</ol>;
}

function isActiveAssignment(incident) {
  return ['Response dispatched', 'Under control'].includes(incident.status);
}

function AssignmentActions({ incident, onAction }) {
  const [pending, setPending] = useState(false);
  if (!isActiveAssignment(incident)) return null;
  async function submit(action, data) {
    if (pending) return false;
    setPending(true);
    try {
      return await onAction(incident.id, action, data);
    } finally {
      setPending(false);
    }
  }
  return (
    <section className="panel">
      <h2>Assignment actions</h2>
      {!incident.simulation && <Sharing id={incident.id} />}
      {incident.acknowledged_at && !incident.history.some(e=>e.status==='On scene' && e.note.endsWith(' · '+(incident.my_assignment?.name || incident.team)) && e.created>=incident.acknowledged_at) &&
        <button disabled={pending} onClick={()=>submit('arrive',{})}>Confirm arrival on scene</button>}
      {incident.my_assignment && <><strong>{incident.my_assignment.name}</strong><p>{incident.my_assignment.instructions}</p></>}
      {incident.acknowledged_at ? <>
        <p className="muted">Acknowledged · <IncidentTime value={incident.acknowledged_at} /></p>
        <form onSubmit={async event => {
          event.preventDefault();
          const form = event.currentTarget;
          const note = new FormData(form).get('note');
          if (await submit('progress', { note })) form.reset();
        }}>
          <label>Progress update<textarea name="note" maxLength={1000} required /></label>
          <button disabled={pending}>Log progress</button>
        </form>
      </> : <button disabled={pending} onClick={() => submit('acknowledge', {})}>Acknowledge assignment</button>}
    </section>
  );
}

function teamView(incident) {
  const own = incident.my_assignment;
  return own ? {...incident, acknowledged_at: own.acknowledged_at, dispatch_instructions: own.instructions} : incident;
}

export function Assignments({ incidents }) {
  const active = incidents.filter(isActiveAssignment).map(teamView);
  const finished = incidents.filter(incident => !isActiveAssignment(incident));
  return (
    <>
      <Heading title="My team’s assignments" subtitle={"Acknowledge dispatches and log progress for your team."} />
      <div className="section-stack">
        <section className="panel table-panel"><h2>Active assignments</h2>
          {active.length ? <div className="queue-list">{active.map(incident => (
            <article className="queue-row" key={incident.id}>
              <div>
                <div className="record-top"><SeverityBadge severity={incident.severity} />
                  <Badge>{incident.acknowledged_at ? 'Acknowledged' : 'Acknowledgement needed'}</Badge></div>
                <h3>{incident.title}</h3><p className="muted">{incident.location}</p>
                {incident.dispatch_instructions && <p>{incident.dispatch_instructions}</p>}
              </div>
              <a className="button" href={`#incident/${incident.id}`}>Open assignment<span className="sr-only"> {incident.reference}</span></a>
            </article>
          ))}</div> : <p className="empty-state">Your team has no active assignments.</p>}
        </section>
        {finished.length > 0 && <section className="panel table-panel"><h2>Past assignments</h2><QueueRows incidents={finished} /></section>}
      </div>
    </>
  );
}

function DuplicateReview({ incident, onAction }) {
  const [confirm, setConfirm] = useState(null);
  const [busy, setBusy] = useState(false);
  async function decide(action, target) {
    if (busy) return;
    setBusy(true);
    try {
      await onAction(incident.id, action, { target_id: target.id, confirm: confirm === target.id });
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }
  return <section className="panel">
    <h2>Possible duplicate</h2>
    <p>Compare the reports before verification. Choose separate if these are different emergencies.</p>
    {incident.duplicates.map(match => <article className="panel" key={match.id}>
      <div className="record-top"><SeverityBadge severity={match.severity} /><Badge>{match.status}</Badge>
        <a href={'#incident/' + match.id}>View {match.reference} →</a></div>
      <h3>{match.title}</h3>
      <p>{match.location} · {match.metres == null ? 'Same district and landmark' : match.metres + ' m apart'} · {match.minutes} min apart</p>
      <p>{match.description}</p>
      {confirm === match.id ? <>
        <p>Merge {incident.reference} into {match.reference}? Both reports and attachments will be kept. The main report keeps its severity. Only {match.reference} will be used for verification and dispatch.</p>
        <div className="record-top">
          <button disabled={busy} onClick={() => decide('merge', match)}>Confirm merge</button>
          <button className="secondary" disabled={busy} onClick={() => setConfirm(null)}>Cancel</button>
        </div>
      </> : <div className="record-top">
        <button disabled={busy} onClick={() => setConfirm(match.id)}>Merge reports</button>
        <button className="secondary" disabled={busy} onClick={() => decide('separate', match)}>Keep separate</button>
      </div>}
    </article>)}
  </section>;
}

export function IncidentDetail({ incident, role, catalog, onAction, refresh }) {
  if (!incident) return <Heading title="Incident unavailable" subtitle="Return to the incident list and try again." />;
  const reviewing = role === 'officer' && verificationPending(incident);
  const [backRoute, backLabel] = {
    civilian: ['reports', 'Track my reports'], officer: ['queue', 'Incident queue'],
    responder: ['home', 'My team’s assignments'], admin: ['operations', 'Operations overview'],
  }[role];
  return (
    <>
      <a className="back-link" href={`#${backRoute}`}>{backLabel}</a>
      <Heading title={reviewing ? `Review incident ${incident.reference}` : incident.title}
        subtitle={`${reviewing ? incident.title : incident.reference} · ${incident.location}`} />
      <ProgressSteps incident={incident} />
      {incident.tracking_reference && <p className="panel">Your report is linked to {incident.tracking_reference}. Updates below follow the shared response.</p>}
      {!!incident.duplicates?.length && <DuplicateReview incident={incident} onAction={onAction} />}
      {!!incident.review_ids?.length && <section className="panel"><h2>Possible duplicate reports</h2>
        {incident.review_ids.map(id => <p key={id}><a href={'#incident/'+id}>Review matching report #{id} →</a></p>)}
      </section>}
      <div className="columns">
        <section className="panel">
          <h2>Incident report</h2>
          <div className="record-top"><SeverityBadge severity={incident.severity} /><Badge>{incident.status}</Badge></div>
          <p className="muted">{incident.category} · <IncidentTime value={incident.created} /></p>
          <p>{incident.description}</p>
          {!!incident.linked_reports?.length && <>
            <h3>{incident.linked_reports.length + 1} reports for this incident</h3>
            <p>{incident.reporter_count} distinct reporting {incident.reporter_count === 1 ? 'account' : 'accounts'}</p>
            {incident.linked_reports.map(child => <article className="panel" key={child.id}>
              <SeverityBadge severity={child.severity} /> {child.reference} · <IncidentTime value={child.created} />
              <h3>{child.title}</h3><p>{child.location}</p><p>{child.description}</p>
            </article>)}
          </>}
          {incident.affected_area && <p><strong>Confirmed affected area</strong> · {incident.affected_area}</p>}
          {incident.safety && <><h3>Safety instructions</h3><p>{incident.safety}</p></>}
          {incident.assignments?.length > 0 && <>
            <h3>Assigned teams ({incident.assignments.length})</h3>
            {incident.assignments.map(a => <article className="panel" key={a.team_id}>
              <strong>{a.name}</strong>
              <p>{a.instructions}</p>
              <Badge>{a.acknowledged_at ? 'Acknowledged' : 'Awaiting acknowledgement'}</Badge>
              {a.acknowledged_at && <IncidentTime value={a.acknowledged_at} />}
              {a.progress && <p><strong>Latest progress</strong> · {a.progress}</p>}
            </article>)}
          </>}
          {!incident.assignments?.length && incident.team && <p><strong>Response team</strong> · {incident.team}</p>}
          {incident.dispatch_instructions && <p><strong>Dispatch instructions</strong> · {incident.dispatch_instructions}</p>}
          {incident.evidence?.length > 0 && <div className="evidence-grid">
            {incident.evidence.map(photo => photo.mime.startsWith('video/') ?
              <video key={photo.id} controls preload="metadata" src={`/api/evidence/${photo.id}`} aria-label={photo.name} /> : <a key={photo.id} href={`/api/evidence/${photo.id}`} target="_blank" rel="noreferrer">
              <img src={`/api/evidence/${photo.id}`} alt={photo.name} loading="lazy" />
            </a>)}
          </div>}
        </section>
        <section className="panel">
          <h2>Status history</h2>
          <IncidentTimeline history={incident.history} />
        </section>
      </div>
      {(role === 'responder' || incident.my_assignment) &&
        <AssignmentActions key={incident.id} incident={teamView(incident)} onAction={onAction} />}
      {role === 'officer' && incident.can_coordinate !== false && <DecisionForms key={`${incident.id}:${incident.status}`} incident={incident} catalog={catalog} onAction={onAction} />}
      {incident.messages && <Coordination incident={incident} refresh={refresh} />}
    </>
  );
}

function AlertCards({ items }) {
  if (!items.length) return <p className="panel empty-state">No active verified alerts.</p>;
  return items.map(item => (
    <article key={item.id} className={item.severity === 'Critical' ? 'record alert-record urgent' : 'record alert-record'}>
      <div>
        <SeverityBadge severity={item.severity} />
        <h3>{item.category} alert</h3><IncidentTime value={item.published} /><p className="muted">{item.affected_area || item.reference}</p><p>{item.safety}</p>
      </div>
      <a className="button secondary" href={`#alert/${item.id}`}>
        View status updates<span className="sr-only"> {item.reference}</span>
      </a>
    </article>
  ));
}

export function Alerts({ alerts, local, area, children }) {
  const [all, setAll] = useState(false);
  if (local) return <section className="public-alerts">
    <Heading title="Public alerts" subtitle={all ? 'All districts in Sri Lanka' : area}>
      <button className="secondary" onClick={() => setAll(!all)}>{all ? 'Show my area' : 'Show all districts'}</button>
    </Heading>
    {all && children}
    {all || local.length ? <AlertCards items={all ? alerts : local} /> :
      <p className="panel empty-state">No matching alerts to show. District announcements are available under Show all districts.</p>}
  </section>;
  return <section className="public-alerts">
    <Heading title="Public alerts" subtitle="Safety instructions from verified incidents." />
    <AlertCards items={alerts} />
  </section>;
}

export function AlertDetail({ alert }) {
  if (!alert) return <Heading title="Alert unavailable" subtitle="This alert may no longer be active." />;
  return (
    <>
      <a className="back-link" href="#alerts">Public alerts</a>
      <Heading title={`${alert.category} alert`} subtitle={alert.reference} />
      <section className="panel">
        <h2>Safety instructions</h2>
        <div className="record-top"><SeverityBadge severity={alert.severity} /><Badge>{alert.status}</Badge></div>
        {alert.affected_area && <p><strong>Affected area</strong> · {alert.affected_area}</p>}
        <IncidentTime value={alert.published} /><p>{alert.safety}</p>
      </section>
    </>
  );
}

export function Reports({ incidents, officer = false }) {
  const [selected, setSelected] = useState(null);
  const incident = incidents.find(item => item.id === selected) ?? incidents[0];
  return (
    <>
      <Heading title={officer ? 'Incident tracking' : 'Track my reports'} subtitle="Follow each incident from report to closure.">
        {!officer && <ReportLink />}
      </Heading>
      {!incident ? <p className="panel empty-state">No reports to show.</p> : <div className="tracking-grid">
        <div className="tracking-list" aria-label="Reports">
          {incidents.map(item => <button type="button" className="secondary tracking-choice" key={item.id}
            aria-pressed={incident.id === item.id} onClick={() => setSelected(item.id)}>
            <span className="record-top"><small>{item.reference}</small><SeverityBadge severity={item.severity} /></span>
            <strong>{item.title}</strong><Badge>{item.status}</Badge>
          </button>)}
        </div>
        <div className="section-stack">
          <section className="panel">
            <h2>{incident.title}</h2><p className="muted">{incident.location}</p>
            <a href={`#incident/${incident.id}`}>Full details →</a>
          </section>
          <ProgressSteps incident={incident} />
          <section className="panel"><h2>Timeline of updates</h2><IncidentTimeline history={incident.history} /></section>
        </div>
      </div>}
    </>
  );
}

const provinces = {
  Central: ['Kandy', 'Matale', 'Nuwara Eliya'],
  Eastern: ['Ampara', 'Batticaloa', 'Trincomalee'],
  Northern: ['Jaffna', 'Kilinochchi', 'Mannar', 'Mullaitivu', 'Vavuniya'],
  'North Central': ['Anuradhapura', 'Polonnaruwa'],
  'North Western': ['Kurunegala', 'Puttalam'],
  Sabaragamuwa: ['Kegalle', 'Ratnapura'],
  Southern: ['Galle', 'Hambantota', 'Matara'],
  Uva: ['Badulla', 'Monaragala'],
  Western: ['Colombo', 'Gampaha', 'Kalutara'],
};

export function LiveMap({ officer, alerts, facilities, districts }) {
  const layers = useLayers(officer);
  const [clock,tick] = useState(Date.now);
  useEffect(()=>{
    const timer=setInterval(()=>tick(Date.now()),5000);
    return ()=>clearInterval(timer);
  },[]);
  const expired=alerts.filter(a=>a.route && a.route.expires*1000<=clock).map(a=>a.id).join(',');
  alerts=useMemo(()=>expired ? alerts.map(a=>a.route && a.route.expires*1000<=Date.now()?{...a,route:null}:a) : alerts,[alerts,expired]);
  const [province, setProvince] = useState('');
  const region = provinces[province];
  const [district,setDistrict] = useState('');
  const [kind,setKind] = useState('');
  const visible = useMemo(() => facilities.filter(item => (!region || region.includes(item.district)) && (!district || district === item.district) &&
    (!kind || kind === item.kind)),[facilities,district,kind,region]);
  const [filter, setFilter] = useState('');
  const [category, setCategory] = useState('');
  const [selectedId, setSelectedId] = useState(null);
  const matching = useMemo(() => alerts.filter(alert => (!region || region.includes(alert.district)) && (!filter || alert.severity === filter) &&
    (!category || alert.category === category) && (!district || district === alert.district)), [alerts, filter, category, district, region]);
  return (
    <>
      <Heading title="Live map" subtitle="Active alerts with locations approved by an authority officer." />
      <div className="map-layout">
        <div className="map-sidebar">
        {officer && <section className="panel"><h2>Operations · private</h2>
          {!layers ? 'Awaiting location updates…' : <>
          <strong>{layers.units.length} unit locations · {layers.pending.length} unverified pins</strong>
          {[...layers.units,...layers.pending].map((p,i)=><p key={i}><button className="secondary" onClick={()=>setSelectedId({point:p})}>{p.name} · {p.seen ? '±'+Math.round(p.accuracy)+' m · '+new Date(p.seen*1000).toLocaleTimeString() : 'Unverified'}</button> <a href={'#incident/'+p.incident}>#{p.incident}</a></p>)}
          </>}
        </section>}
        {matching.filter(a=>a.route).map(a=><section className="panel" key={a.id}><h2>Evacuation route</h2><button onClick={()=>setSelectedId({path:a.route.points})}>{a.route.title}</button><p>Approved until {new Date(a.route.expires*1000).toLocaleString()} · <a href={'#alert/'+a.id}>Alert details</a></p></section>)}
        <section className="panel"><h2>Map filters</h2>
          <label className="map-filter">Severity<select value={filter} onChange={event => { setFilter(event.target.value); setSelectedId(null); }}>
            <option value="">All severities</option>{severities.map(value => <option key={value}>{value}</option>)}
          </select></label>
          <label className="map-filter">Category<select value={category} onChange={event => { setCategory(event.target.value); setSelectedId(null); }}>
            <option value="">All categories</option>{categories.map(value => <option key={value}>{value}</option>)}
          </select></label>
          <label className="map-filter">Province<select value={province} onChange={e => {
            setProvince(e.target.value);
            setDistrict('');
            setSelectedId(null);
          }}>
            <option value="">All provinces</option>{Object.keys(provinces).map(name => <option key={name}>{name}</option>)}
          </select></label>
          <label className="map-filter">District<select value={district} onChange={e => {setDistrict(e.target.value);setSelectedId(null);}}>
            <option value="">All districts</option>{(region || districts).map(d => <option key={d}>{d}</option>)}
          </select></label>
          <label className="map-filter">Facilities<select value={kind} onChange={e => setKind(e.target.value)}>
            <option value="">All facilities</option><option>Hospital</option><option>Shelter</option><option value="off">Hide facilities</option>
          </select></label>
          {kind !== 'off' && <>
            <p className="muted">{visible.length} facilities · H Hospital · S Shelter</p>
            {kind !== 'Hospital' && !visible.some(f => f.kind === 'Shelter') &&
              <p>No shelter locations confirmed for this area.</p>}
            <small>Connector lines indicate the exact facility location. Check availability before travelling.</small>
            {!!visible.length && <details><summary>Find a facility</summary>
              {visible.map(f => <p key={f.id}><button className="secondary" onClick={() => setSelectedId({id:'facility-'+f.id})}>{f.name} · {f.district}{f.kind === 'Shelter' && ' · ' + (f.availability || 'Unconfirmed')}</button></p>)}
            </details>}
          </>}
        </section><section className="panel"><h2>Verified incidents <span className="map-count">{matching.length}</span></h2>
          {matching.length ? <ul className="clean-list">{matching.map(alert => (
            <li className="map-result" key={alert.id}>
              <SeverityBadge severity={alert.severity} /><a href={`#alert/${alert.id}`}>{alert.category} alert</a>
              <p>{alert.affected_area || alert.reference}</p>
              {hasPublicPin(alert) ? <button className="secondary" type="button"
                onClick={() => setSelectedId({ id: alert.id })}>Show on map</button> : <small>Awaiting confirmed coordinates</small>}
            </li>
          ))}</ul> : <p className="muted">{alerts.length ? "No active alerts match these filters." : "There are no active public alerts."}</p>}
        </section></div>
        <IncidentMap layers={layers} facilities={visible} alerts={matching} selectedId={selectedId} />
      </div>
    </>
  );
}

export function Dashboard({ incidents, alerts, role, area }) {
  if (role === 'officer' || role === 'admin') {
    const pending = incidents.filter(verificationPending).sort((first, second) =>
      severities.indexOf(first.severity) - severities.indexOf(second.severity) || first.created.localeCompare(second.created));
    if (role === 'officer') return (
      <>
        <Heading title="Needs verification" subtitle="Review evidence, confirm the affected area, and preview the public warning.">
          <a className="button secondary" href="#queue">Open incident queue</a>
        </Heading>
        <section className="panel table-panel"><h2>Pending reports <small>{pending.length}</small></h2><QueueRows incidents={pending} review empty="There are no reports awaiting verification." /></section>
      </>
    );
    return (
      <>
        <Heading title="Operations overview" subtitle="View the verification backlog and active incidents." />
        <IncidentMetrics incidents={incidents} />
        <section className="panel table-panel"><h2>Needs verification</h2><QueueRows incidents={pending} /></section>
      </>
    );
  }
  const ranked = [...alerts].sort((first, second) => severities.indexOf(first.severity) - severities.indexOf(second.severity));
  const warning = ranked[0];
  return (
    <>
      <Heading title="Civilian dashboard" subtitle={area} />
      <div className="section-stack">
        {warning ? <section className={`home-warning${warning.severity === 'Critical' ? ' home-warning-critical' : ''}`} aria-label="Active warning">
          <div><span>{warning.severity} warning{warning.affected_area ? ` · ${warning.affected_area}` : ''}</span>
            <h2>{warning.category} alert</h2><p>{warning.safety}</p></div>
          <a className="button secondary" href={`#alert/${warning.id}`}>Safety instructions →</a>
        </section> : <section className="panel warning-empty"><h2>Area warnings</h2><p>No matching alerts to show.</p><a href="#alerts">Browse public alerts</a></section>}
        <section className="home-report"><div><h2>Report a disaster</h2><p>Describe what happened and where.</p></div><ReportLink /></section>
        <div className="home-columns">
          <section className="panel table-panel"><header className="home-panel-header">
            <div><h2>Verified incidents in your area</h2><p>Published incident locations</p></div>
            <a href="#map">Open live map →</a>
          </header>
          <IncidentMap alerts={ranked} />
          {(ranked).slice(0, 3).map(item => <div className="dashboard-alert-row" key={item.id}>
            <SeverityBadge severity={item.severity} /><a href={`#alert/${item.id}`}>{item.category} alert</a><small>{item.affected_area || item.reference}</small>
          </div>)}
          </section>
          <section className="panel table-panel"><header className="home-panel-header"><div><h2>My reports</h2><p>{incidents.length} submitted</p></div><a href="#reports">Track all →</a></header>
            <QueueRows incidents={incidents.slice(0, 3)} empty="You haven’t submitted any reports yet." />
          </section>
        </div>
      </div>
    </>
  );
}

import { registerWorker } from './install.jsx';
import { PasswordField } from './password.jsx';
import { BrowserNotices } from './browser-notices.jsx';
import { useState } from 'react';
import { post, categories, severities } from './incident.js';
import { Heading, IncidentTime } from './incident-views.jsx';
import { PinPicker } from './incident-map.jsx';

export function Submit({ path, children, label, after, extra = {}, clear = false }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState('');
  async function submit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    if (busy) return;
    setBusy(true);
    setResult('');
    try {
      const fields = Object.fromEntries(new FormData(form));
      if (path === 'reset') {
        if (fields.password !== fields.confirmation) {
          setResult('Passwords do not match. Enter the same password twice.');
          return;
        }
        delete fields.confirmation;
      }
      const response = await post('/api/' + path, {...fields, ...extra});
      if (clear) form.reset();
      setResult(response.message);
      await after?.();
    } catch (error) {
      setResult(error.message);
    } finally {
      setBusy(false);
    }
  }
  return <form onSubmit={submit}>{children}<button disabled={busy}>{busy ? 'Saving…' : label}</button>
    {result && <p role="status">{result}</p>}</form>;
}

export function District({ districts, value }) {
  return <label>District<select name="district" defaultValue={value || ''} required>
    <option value="">Select district</option>{districts.map(d => <option key={d}>{d}</option>)}
  </select></label>;
}

export function Recovery({ token }) {
  return <section className="panel account-panel">
    <h1>{token ? 'Reset password' : 'Forgot password?'}</h1>
    {token ? <>
      <p>Choose a new password with at least 6 characters.</p>
      <Submit path="reset" label="Reset password" extra={{token}} after={() => location.replace('/?reset#sign-in')}>
        <PasswordField label="New password" creating />
        <PasswordField name="confirmation" label="Confirm password" creating />
      </Submit>
      <a href="#forgot">Request a new link</a>
    </> : <>
      <p>Enter your account email. The link works once and expires in 20 minutes.</p>
      <Submit path="forgot" label="Send reset link">
        <label>Email<input name="email" type="email" autoComplete="email" required /></label>
      </Submit>
      <p className="muted">Check your spam folder. Wait two minutes before requesting another link.</p>
    </>}
    <p><a href="#sign-in">Back to sign in</a></p>
  </section>;
}

function PushSettings({me, refresh}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const supported = 'Notification' in window && 'PushManager' in window && 'serviceWorker' in navigator;
  const active = !!me.profile.push;
  async function change(disable) {
    setBusy(true);
    setMessage('');
    try {
      let subscription;
      if (!disable) {
        if (await Notification.requestPermission() !== 'granted')
          throw new Error('Allow notifications in your device or site settings and try again.');
        await registerWorker();
        const registration = await navigator.serviceWorker.ready;
        const key = Uint8Array.from(atob(me.pushKey.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
        subscription = await registration.pushManager.getSubscription();
        if (subscription && String(new Uint8Array(subscription.options.applicationServerKey)) !== String(key)) {
          await subscription.unsubscribe();
          subscription = null;
        }
        subscription ||= await registration.pushManager.subscribe({userVisibleOnly:true, applicationServerKey:key});
      }
      const result = await post('/api/push', {disable, subscription});
      setMessage(result.message);
      await refresh();
    } catch (error) {
      setMessage(error.message || 'Unable to connect to the push service.');
    } finally {
      setBusy(false);
    }
  }
  return <section>
    <h3>Push notifications</h3>
    <p>Receive inbox reminders even when DMEAS is closed. Enabling replaces the previous device for this account and links this browser to this account only.</p>
    <div className="action-row">
      {!me.channels.push ? <p>Push is unavailable on this server.</p> : !supported ?
        <p>On iPhone, add DMEAS to your Home Screen in Safari and open it from there.</p> :
        <button type="button" disabled={busy} onClick={() => change(false)}>
          {busy ? 'Please wait…' : active ? 'Enable here and send a test' : 'Enable push notifications'}</button>}
      {active && <button type="button" className="secondary" disabled={busy} onClick={() => change(true)}>Disable push</button>}
    </div>
    <p role="status">{message}</p>
    {me.pushStatus && <p>Last push attempt · {me.pushStatus}</p>}
    {me.pushStatus?.startsWith('Failed') && <p>Delivery failed. Use your inbox or enable browser alerts while DMEAS is open.</p>}
  </section>;
}

export function Profile({ me, districts, refresh, account }) {
  const {profile, channels} = me;
  const [watch, setWatch] = useState(() => profile.watch_lat == null ? null :
    {lat:profile.watch_lat,lng:profile.watch_lng});
  return <><Heading title="My profile" subtitle={account.email} />
    <div className="columns"><section className="panel"><h2>Contact and alerts</h2>
      <Submit path="profile" label="Save preferences" after={refresh}>
        <label>Full name<input name="name" required maxLength={100} defaultValue={profile.name} /></label>
        <label>Mobile number<input type="tel" name="mobile" placeholder="077 123 4567" defaultValue={profile.mobile} /></label>
        <District districts={districts} value={profile.district} />
        {account.role === 'civilian' && <details>
          <summary>Saved alert location {watch && '· selected'}</summary>
          <p>A saved point replaces district matching for incident notifications. District announcements still follow your district. The point is stored with your profile.</p>
          <PinPicker value={watch} onChange={setWatch} />
          {watch && <button type="button" className="secondary" onClick={() => setWatch(null)}>Clear point</button>}
          <input type="hidden" name="public_lat" value={watch?.lat ?? ''} />
          <input type="hidden" name="public_lng" value={watch?.lng ?? ''} />
        </details>}
        <p className="muted">Email is on by default for real addresses. Clear Email and save your preferences to opt out.
          {account.role === 'civilian' && ' Area alerts use a shared location, saved point or district.'}</p>
        {Object.entries({mail:'Email',sms:'SMS'}).map(([key,title]) => {
          const placeholder = key === 'mail' && !me.emailEligible;
          const available = key === 'mail' ? !placeholder : channels[key];
          return <label className="check-row" key={key}><input name={key} type="checkbox" value="yes"
            defaultChecked={!!profile[key]} disabled={!available} />{title}{placeholder ? ' · requires a real account email' : !channels[key] && ' · delivery unavailable'}</label>;
        })}
      </Submit>
      {me.mailStatus && <p className="muted">Last email attempt · {me.mailStatus}</p>}
      <PushSettings me={me} refresh={refresh} />
      <BrowserNotices accountId={account.id} /></section>
      <section className="panel"><h2>Change password</h2>
        <Submit path="password" label="Change password and sign out" after={() => location.replace('/?updated#sign-in')}>
          <PasswordField label="Current password" name="current" />
          <PasswordField label="New password" creating />
        </Submit></section></div></>;
}

export function Inbox({ me, refresh }) {
  return <><Heading title="Notifications" subtitle="District alerts and updates on your reports and assignments.">
    {me.notices.some(n => !n.seen) && <Submit path="read" extra={{id:me.notices[0].id}} label="Mark all as read" after={refresh} />}
  </Heading>
  {!me.notices.length && <p className="panel">No notifications yet.</p>}
  {me.notices.map(n => <article key={n.id} className="record">
    <div>{!n.seen && <span className="badge">Unread</span>} <IncidentTime value={n.created} /><p>{n.body}</p></div>
    <a href={n.incident_id ? '#incident/'+n.incident_id : '#alerts'}>View details →</a></article>)}</>;
}

export function Coordination({ incident, refresh }) {
  return <section className="panel"><h2>Team discussion</h2>
    <ul className="clean-list">{incident.messages.map(m => <li key={m.id}><strong>{m.sender}</strong> · <IncidentTime value={m.created} /><p>{m.body}</p></li>)}</ul>
    <Submit path="message" extra={{id:incident.id}} label="Send message" after={refresh} clear>
      <label>Message to officers and assigned team<textarea name="body" required maxLength={1000} /></label>
    </Submit>
    {!incident.simulation && incident.safety && incident.status !== 'Closed' && <Submit path="share" extra={{id:incident.id}} label="Share alert with team" after={refresh} />}
  </section>;
}

export function Community({ facilities, data, districts, refresh, officer }) {
  const [pin,setPin] = useState(null);
  const items = facilities ? data.facilities : data.announcements;
  return <section className="panel"><h2>{facilities ? 'Facility directory' : 'Emergency announcements'}</h2>
    {(facilities || officer) && <Submit path={facilities ? 'facility' : 'announce'} label={facilities ? 'Add confirmed location' : 'Publish announcement'}
      extra={facilities && pin ? {public_lat:pin.lat,public_lng:pin.lng} : {}} after={() => {setPin(null);return refresh();}} clear>
      <District districts={districts} />
      {facilities ? <>
        <label>Facility name<input name="name" required /></label>
        <label>Type<select name="kind"><option>Hospital</option><option>Shelter</option></select></label>
        <PinPicker value={pin} onChange={setPin} />
      </> : <label>Public message<textarea name="body" maxLength={1000} required /></label>}
    </Submit>}
    <ul className="clean-list">{items.map(item => <li key={item.id}>
      <strong>{item.district}</strong> · {facilities ? item.kind : <IncidentTime value={item.created} />}
      <p>{item.name || item.body}</p>
      {facilities && item.kind === 'Shelter' && <details>
        <summary>Availability · {item.availability || 'Unconfirmed'}</summary>
        {item.availability && <p>Expires <IncidentTime value={item.expires} /></p>}
        <Submit path="availability" extra={{id:item.id}} label="Update availability" after={refresh} clear>
          <p>Confirm with the shelter before publishing. Status returns to unconfirmed after the chosen duration.</p>
          <label>Current status<select name="availability" required defaultValue="">
            <option value="">Select status</option><option>Accepting evacuees</option>
            <option>Full</option><option>Closed</option><option>Unconfirmed</option>
          </select></label>
          <label>Valid for<select name="hours">{[1,3,6,12,24].map(h =>
            <option key={h} value={h}>{h} {h === 1 ? 'hour' : 'hours'}</option>)}</select></label>
        </Submit>
      </details>}
      {(facilities || officer) && <Submit path={facilities ? 'remove-facility' : 'withdraw'} extra={{id:item.id}}
        label={facilities ? 'Remove from map' : 'Withdraw announcement'} after={refresh} />}
    </li>)}</ul>
    {!items.length && <p className="muted">No active entries.</p>}
  </section>;
}

const localDate = value => new Intl.DateTimeFormat('sv-SE', {timeZone:'Asia/Colombo'}).format(new Date(value));

function Chart({ title, rows, group }) {
  const counts = new Map();
  for (const row of rows) {
    const key = group(row) || 'Unspecified';
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return <section className="panel"><h2>{title}</h2>
    {[...counts].sort(([a],[b]) => a.localeCompare(b)).map(([name,count]) =>
      <div className="chart-bar" key={name}><span>{name}</span><meter min="0" max={rows.length} value={count} /><strong>{count}</strong></div>)}
  </section>;
}

function minutes(row, status) {
  const entry = row.history.find(e => e.status === status);
  return entry ? (Date.parse(entry.created) - Date.parse(row.created)) / 60000 : null;
}

function exportRecords(rows) {
  const fields = ['reference','created','category','district','severity','status','team'];
  const values = rows.map(row => [...fields.map(key => row[key]),minutes(row,'Verified'),minutes(row,'Response dispatched')]);
  const quote = value => {
    let text = String(value ?? '');
    if (/^\s*[=+@-]/.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"','""') + '"';
  };
  const csv = [[...fields,'verification_minutes','dispatch_minutes'],...values].map(row => row.map(quote).join(',')).join('\r\n');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
  link.download = 'DMEAS-incidents.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href),1000);
}

function ResponseMetrics({rows}) {
  const teams=new Map(), districts=new Map();
  for (const row of rows) {
    for(const unit of row.deployments || []) {
      if(!teams.has(unit.name)) teams.set(unit.name,[]);
      teams.get(unit.name).push(unit);
    }
    if(!row.district || ['Rejected','Merged','Under investigation','Pending verification'].includes(row.status)) continue;
    const area=districts.get(row.district) || {count:0,critical:0,score:0};
    area.count++;
    if(row.severity==='Critical') area.critical++;
    area.score+=({Critical:4,High:3,Medium:2,Low:1})[row.severity] || 0;
    districts.set(row.district,area);
  }
  function duration(units,key) {
    const times=units.filter(u=>u.started && u[key]).map(u=>Date.parse(u[key])-Date.parse(u.started)).filter(t=>t>=0);
    return times.length ? (times.reduce((a,b)=>a+b,0)/60000/times.length).toFixed(1)+' min ('+times.length+')' : '—';
  }
  return <div className="columns"><section className="panel"><h2>Team response times</h2>
    <p>Mean from dispatch, with measured counts. Older assignments without timestamps are excluded from averages.</p>
    {[...teams].map(([name,list])=><p key={name}><strong>{name}</strong> · {list.length} deployments · {list.filter(u=>!u.ended).length} active<br/>
      Acknowledgement {duration(list,'ack')} · Arrival {duration(list,'arrived')} · Completed duration {duration(list,'ended')}</p>)}
  </section><section className="panel"><h2>District risk indicators</h2>
    <p>Verified incidents in the selected period. Critical counts 4, high 3, medium 2 and low 1. Historical comparison only.</p>
    {[...districts].sort((a,b)=>b[1].score-a[1].score).map(([name,d])=><p key={name}><strong>{name}</strong> · {d.score} points · {d.count} incidents · {d.critical} critical · {d.count-1} repeats</p>)}
  </section></div>;
}

export function Analytics({ incidents, districts }) {
  const [filters,setFilters] = useState({});
  const rows = incidents.filter(row => {
    if (row.simulation) return false;
    const day = localDate(row.created);
    return (!filters.from || day >= filters.from) && (!filters.to || day <= filters.to) &&
      ['district','category','severity','status'].every(key => !filters[key] || row[key] === filters[key]);
  });
  const average = status => {
    const values = rows.map(row => minutes(row,status)).filter(Number.isFinite);
    return values.length ? (values.reduce((a,b) => a+b,0)/values.length).toFixed(1)+' min' : '—';
  };
  const choices = {district:districts, category:categories, severity:severities, status:[...new Set(incidents.map(row => row.status))]};
  return <div className="analytics">
    <Heading title="Incident analytics" subtitle="Times run from submission to the first recorded action. Dates use Colombo time.">
      <div className="record-top"><button onClick={() => exportRecords(rows)}>Export CSV</button>
        <button className="secondary" onClick={() => window.print()}>Print / PDF</button></div>
    </Heading>
    <form className="panel filters" onChange={e => setFilters(Object.fromEntries(new FormData(e.currentTarget)))} onSubmit={e => e.preventDefault()}>
      <label>From<input type="date" name="from" /></label><label>To<input type="date" name="to" /></label>
      {Object.entries(choices).map(([key,options]) => <label key={key}>{key[0].toUpperCase()+key.slice(1)}
        <select name={key}><option value="">All</option>{options.map(value => <option key={value}>{value}</option>)}</select></label>)}
      <button type="reset" className="secondary" onClick={() => setFilters({})}>Clear filters</button>
    </form>
    <div className="metrics">{[['Reports',rows.length],['Average verification',average('Verified')],['Average dispatch',average('Response dispatched')]].map(([title,value]) =>
      <div key={title} className="metric">{title}<strong>{value}</strong></div>)}</div>
    <ResponseMetrics rows={rows}/>
    {!!rows.length && <div className="columns">
      <Chart title="Disaster categories" rows={rows} group={r => r.category} />
      <Chart title="Districts" rows={rows} group={r => r.district} />
      <Chart title="Monthly trend" rows={rows} group={r => localDate(r.created).slice(0,7)} />
      <Chart title="Current status" rows={rows} group={r => r.status} />
      <Chart title="Latest assignments by team" rows={rows.flatMap(r=>r.assignments?.length?r.assignments:[{}])} group={r => r.name || 'Unassigned'} />
      <Chart title="Closed cases by team" rows={rows.filter(r => r.status === 'Closed').flatMap(r=>r.assignments||[])} group={r => r.name} />
    </div>}
    <section className="panel"><h2>Incident records</h2>
      {!rows.length && <p>No matching reports.</p>}
      {rows.map(row => <p key={row.id}><a href={'#incident/'+row.id}>{row.reference}</a> · {localDate(row.created)} · {row.district} · {row.category} · {row.status}</p>)}
    </section></div>;
}

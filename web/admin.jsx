import { useRef, useState } from 'react';
import { Heading, IncidentTime } from './incident-views.jsx';
import { categories, saveAdministration } from './incident.js';

export const roleLabels = {
  civilian: 'Civilian', officer: 'Authority officer', responder: 'Emergency responder', admin: 'Administrator',
};

const sections = {
  users: ['Users and roles', 'Manage civilian, officer, and responder access.'],
  teams: ['Agencies and teams', 'Maintain the directory used for dispatch.'],
  routing: ['Routing rules', 'Route reports to officers by district and hazard category.'],
  delivery: ['Notification delivery', 'Review publication of in-app alerts.'],
  audit: ['Audit history', 'Review account, routing, and incident changes.'],
};

function TeamOptions({ teams }) {
  return teams.map(team => <option key={team.id} value={team.id}>{team.agency} · {team.name}</option>);
}

function AdminForm({ action, onSave, button, children, reset = true }) {
  const [pending, setPending] = useState(false);
  const running = useRef(false);

  async function submit(event) {
    event.preventDefault();
    if (running.current) return;
    const form = event.currentTarget;
    const data = Object.fromEntries(new FormData(form));
    ['account_id', 'agency_id', 'team_id'].forEach(field => {
      if (data[field]) data[field] = Number(data[field]);
    });
    running.current = true;
    setPending(true);
    try {
      if (await onSave(action, data) && reset) form.reset();
    } finally {
      running.current = false;
      setPending(false);
    }
  }

  return <form className="admin-form" onSubmit={submit}>{children}<button disabled={pending}>{button}</button></form>;
}

function StaffForm({ data, onSave }) {
  const [agency, setAgency] = useState('');
  const teams = data.teams.filter(team => String(team.agency_id) === agency);
  async function create(action, payload) {
    const saved = await onSave(action, payload);
    if (saved) setAgency('');
    return saved;
  }
  return <section className="panel">
    <h2>Create staff account</h2>
    <p className="muted">Officers review reports routed or assigned to their team and dispatch within their agency. Responders acknowledge assignments and report progress.</p>
    <AdminForm action="staff" onSave={create} button="Create staff account">
      <div className="admin-grid">
        <label>Full name<input name="name" required maxLength={100} /></label>
        <label>Sign-in email<input name="email" type="email" autoComplete="off" required /></label>
        <label>Staff role<select name="role" required>
          <option value="officer">Authority officer</option><option value="responder">Emergency responder</option>
        </select></label>
        <label>Initial password<input name="password" type="password" autoComplete="new-password" required minLength={12} maxLength={128} placeholder="At least 12 characters" /></label>
        <label>Agency<select name="agency_id" required value={agency} onChange={e => setAgency(e.target.value)}>
          <option value="">Select an agency</option>
          {data.agencies.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select></label>
        <label>Staff team<select key={agency} name="team_id" required defaultValue="">
          <option value="">Select a team</option>
          {teams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select></label>
      </div>
      {agency && !teams.length && <p><a href="#admin/teams">Add a team for this agency</a></p>}
    </AdminForm>
  </section>;
}

function AccountRow({ user, teams, onSave }) {
  const [role, setRole] = useState(user.role);
  return (
    <article className="record account-row">
      <div><h3>{user.email}</h3><p className="muted">{roleLabels[user.role]}</p></div>
      {user.role === 'admin' ? <span className="badge">{user.incident_access ? 'Can view incidents' : 'Administration only'}</span> :
        <AdminForm action="accounts" onSave={onSave} button="Save access" reset={false}>
          <input type="hidden" name="account_id" value={user.id} />
          <label>Role<select name="role" value={role} onChange={event => setRole(event.target.value)}>
            {['civilian', 'officer', 'responder'].map(value => <option key={value} value={value}>{roleLabels[value]}</option>)}
          </select></label>
          {(role === 'responder' || role === 'officer') && (
            <label>Response team<select name="team_id" defaultValue={user.team_id ?? ''} required={role === 'responder'}>
              <option value="">{role === 'officer' ? 'All districts and teams' : 'Select a response team'}</option><TeamOptions teams={teams} />
            </select></label>
          )}
        </AdminForm>}
    </article>
  );
}

function Teams({ data, onSave }) {
  return (
    <div className="columns">
      <section className="panel">
        <h2>Agencies</h2>
        {data.agencies.length ? <ul className="clean-list">{data.agencies.map(agency => <li key={agency.id}>{agency.name}</li>)}</ul> :
          <p className="muted">No agencies have been added.</p>}
        <AdminForm action="agencies" onSave={onSave} button="Add agency">
          <label>Agency name<input name="name" maxLength={100} required /></label>
        </AdminForm>
      </section>
      <section className="panel">
        <h2>Response teams</h2>
        {data.teams.length ? <ul className="clean-list">{data.teams.map(team => <li key={team.id}>{team.name} · {team.agency}
          <p>{team.officers} officers · {team.responders} responders{!team.responders && !team.officers && ' · Dispatch unavailable'}</p></li>)}</ul> :
          <p className="muted">No response teams have been added.</p>}
        {data.agencies.length ? <AdminForm action="teams" onSave={onSave} button="Add team">
          <label>Agency<select name="agency_id" defaultValue="" required>
            <option value="">Select an agency</option>
            {data.agencies.map(agency => <option key={agency.id} value={agency.id}>{agency.name}</option>)}
          </select></label>
          <label>Team name<input name="name" maxLength={100} required /></label>
        </AdminForm> : <p className="muted">Add an agency to create a team.</p>}
      </section>
    </div>
  );
}

function Routing({ data, onSave }) {
  const teams = new Map(data.teams.map(team => [team.id, team.agency + " · " + team.name]));
  return (
    <div className="columns">
      <section className="panel">
        <h2>Automatic routing</h2>
        {data.rules.length ? <ul className="clean-list route-list">{data.rules.map(rule => (
          <li key={`${rule.district}:${rule.category}`}><strong>{rule.district} · {rule.category}</strong><p>{teams.get(rule.team_id)}</p></li>
        ))}</ul> : <p className="muted">No routing rules have been added.</p>}
      </section>
      <section className="panel">
        <h2>District coverage</h2>
        <p>{data.rules.length} of {data.districts.length * categories.length} routes configured</p>
        {data.rules.length < data.districts.length * categories.length &&
          <AdminForm action="routing" onSave={onSave} button="Fill missing routes">
            <input type="hidden" name="fill" value="missing" />
            <label>Team for all uncovered districts and hazards
              <select name="team_id" required defaultValue=""><option value="">Choose team</option><TeamOptions teams={data.teams} /></select>
            </label>
            <p>Officers on this team will see pending reports for these routes. Existing rules stay in place.</p>
          </AdminForm>}
        <h2>Agency routing</h2>
        <p>Initial review by category across all districts. Dispatch still requires an officer.</p>
        <ul className="clean-list">{Object.entries(data.review_agencies || {}).map(([category,agency]) =>
          <li key={category}><strong>{category}</strong><p>{agency}</p></li>)}</ul>
        <AdminForm action="routing" onSave={onSave} button="Activate agency routing">
          <input type="hidden" name="fill" value="agencies" />
          <p>Fill gaps and route pending reports. Replace legacy Kandy Flood (Agency1) and Galle Flood (Training) rules if present. Preserve other overrides.</p>
        </AdminForm>
        <h2>Set a routing rule</h2>
        {data.teams.length ? <AdminForm action="routing" onSave={onSave} button="Save rule">
          <label>District<select name="district" defaultValue="" required>
            <option value="">Select a district</option>{data.districts.map(value => <option key={value}>{value}</option>)}
          </select></label>
          <label>Disaster category<select name="category" defaultValue="" required>
            <option value="">Select a category</option>{categories.map(value => <option key={value}>{value}</option>)}
          </select></label>
          <label>Response team<select name="team_id" defaultValue="" required>
            <option value="">Select a response team</option><TeamOptions teams={data.teams} />
          </select></label>
        </AdminForm> : <p className="muted">Add a team under <a href="#admin/teams">Agencies and teams</a> to create a rule.</p>}
      </section>
    </div>
  );
}

function EventList({ events, delivery }) {
  return (
    <section className="panel">
      <h2>{delivery ? 'In-app alert publication' : 'Recent audit events'}</h2>
      {!events.length && <p className="muted">{delivery ? 'No alerts have been published yet.' : 'No events have been recorded yet.'}</p>}
      <ul className="clean-list">{events.map(event => (
        <li key={event.id}>
          <strong>{delivery ? event.event : event.action}</strong>
          <p>{delivery ? `DM-${event.incident_created.slice(0, 4)}-${String(event.incident_id).padStart(4, '0')}` : `${event.email} · ${event.target}`}</p>
          <small><IncidentTime value={event.created} /></small>
        </li>
      ))}</ul>
    </section>
  );
}

export function Administration({ section, data, account, onRefresh, onFeedback }) {
  async function save(action, payload) {
    onFeedback('');
    try {
      const result = await saveAdministration(action, payload);
      onFeedback(result.message);
      await onRefresh();
      return true;
    } catch (error) {
      if (error.status === 401) await onRefresh();
      onFeedback(error.message);
      return false;
    }
  }

  const detail = Object.hasOwn(sections, section) ? sections[section] : null;
  if (!detail) {
    return (
      <>
        <Heading title="Administration" subtitle="Manage access, response routing, and notification delivery." />
        <div className="admin-grid">
          {Object.entries(sections).map(([key, [title, text]]) => (
            <a className="record settings-link" key={key} href={`#admin/${key}`}><strong>{title}</strong><span>{text}</span></a>
          ))}
          {account.incident_access && <a className="record settings-link" href="#operations">
            <strong>Operations overview</strong><span>View incidents, verification backlog, and response activity.</span>
          </a>}
        </div>
      </>
    );
  }

  return (
    <>
      <a className="back-link" href="#home">← Administration</a>
      <Heading title={detail[0]} subtitle={detail[1]} />
      {section === 'users' && <><StaffForm data={data} onSave={save} /><h2>Existing accounts</h2></>}
      {section === 'users' && data.accounts.map(user => (
        <AccountRow key={`${user.id}:${user.role}:${user.team_id}`} user={user} teams={data.teams} onSave={save} />
      ))}
      {section === 'teams' && <Teams data={data} onSave={save} />}
      {section === 'routing' && <Routing data={data} onSave={save} />}
      {section === 'delivery' && <EventList events={data.delivery} delivery />}
      {section === 'delivery' && <section className="panel"><h2>External delivery</h2>
        {!data.channels.length && <p>No external deliveries requested.</p>}
        {data.channels.map(row => <p key={row.id}>#{row.id} · {row.channel} · {row.status} · <IncidentTime value={row.updated} />{row.due && ' · Retry after '+new Date(row.due*1000).toLocaleString()}</p>)}
        <h2>Recent attempts and skips</h2>
        {data.attempts.map(a=><p key={a.id}>{a.delivery && '#'+a.delivery+' · '}{a.channel} · {a.status} · <IncidentTime value={a.updated}/></p>)}
      </section>}
      {section === 'audit' && <EventList events={data.audit} />}
    </>
  );
}

import { PasswordField } from './password.jsx';
import { ReportQueue, submitOrSave, useOnline } from './offline.jsx';
import { Nearby, inside } from './nearby.jsx';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import {
  applyIncidentAction, fetchAdministration, fetchAlerts, fetchIncidents, fetchOptions, fetchSession,
  fetchTeams, register, signIn, signOut,
} from './incident.js';
import { AlertDetail, Alerts, Assignments, Dashboard, Heading, IncidentDetail, IncidentQueue, LiveMap, ReportForm, Reports } from './incident-views.jsx';
import { Administration, roleLabels } from './admin.jsx';
import { request as requestApi } from './incident.js';
import { Analytics, Community, Inbox, Profile, Recovery } from './tools.jsx';
import { useBrowserNotices } from './browser-notices.jsx';
import './styles.css';
import { InstallApp } from './install.jsx';

const links = {
  guest: [['alerts', 'Public alerts'], ['map', 'Live map'], ['sign-in', 'Sign in'], ['register', 'Create account']],
  civilian: [['home', 'Dashboard'], ['report', 'Report a disaster'], ['map', 'Live map'], ['alerts', 'Public alerts'], ['reports', 'Track my reports']],
  officer: [['home', 'Needs verification'], ['report','Report a disaster'], ['queue', 'Incident queue'], ['map', 'Live map'], ['alerts', 'Public alerts'], ['reports', 'Incident tracking']],
  responder: [['home', 'My team’s assignments'], ['map', 'Live map'], ['alerts', 'Public alerts']],
  admin: [['home', 'Administration'], ['map', 'Live map'], ['alerts', 'Public alerts']],
};

const iconPaths = {
  home: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  map: 'm2 5 7-3 6 3 7-3v17l-7 3-6-3-7 3z M9 2v17 M15 5v17',
  alerts: 'M5 17h14l-2-4V9a5 5 0 0 0-10 0v4z M10 20a2 2 0 0 0 4 0',
  report: 'M12 3a9 9 0 1 0 .01 0z M8 12h8 M12 8v8',
  queue: 'M8 5H4v16h16V5h-4 M8 3h8v4H8z M8 12h8 M8 16h6',
  reports: 'M3 18h5l4-12h9 M3 12h4 M17 12h4',
  'sign-in': 'M14 3h6v18h-6 M3 12h12 M10 7l5 5-5 5',
  register: 'M9 3a4 4 0 1 0 .01 0z M2 21v-2a7 7 0 0 1 13-3 M19 12v8 M15 16h8',
  signal: 'M12 10a2 2 0 1 0 .01 0z M12 14v7 M7 7a7 7 0 0 0 0 10 M17 7a7 7 0 0 1 0 10 M4 4a11 11 0 0 0 0 16 M20 4a11 11 0 0 1 0 16',
};

function NavIcon({ name }) {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={iconPaths[name] || iconPaths.queue} /></svg>;
}

function getRoute() {
  return window.location.hash.slice(1) || 'home';
}

function watchRoute(callback) {
  window.addEventListener('hashchange', callback);
  return () => window.removeEventListener('hashchange', callback);
}

function AccountForm({ registering, onSubmit }) {
  const [pending, setPending] = useState(false);
  const heading = registering ? 'Create a civilian account' : 'Sign in to DMEAS';
  const action = registering ? 'Create account' : 'Sign in';

  async function submit(event) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    setPending(true);
    try {
      await onSubmit(fields, registering);
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="panel account-panel">
      <h1>{heading}</h1>
      {!registering && location.search === '?reset' &&
        <p role="status">Password updated. Sign in with your new password.</p>}
      <p className="sub">{registering ? 'Submit and track disaster reports. Email notifications are on by default for real addresses. Change this in My profile.' : 'Open your DMEAS workspace.'}</p>
      <form onSubmit={submit}>
        <label>Email<input name="email" type="email" autoComplete="username" maxLength={254} required /></label>
        <PasswordField creating={registering} />
        <button disabled={pending}>{action}</button>
      </form>
      {!registering && <a href="#forgot">Forgot password?</a>}
      <p>{registering ? <a href="#sign-in">Sign in to an existing account</a> : <a href="#register">Create a civilian account</a>}</p>
    </section>
  );
}

function App() {
  const route = useSyncExternalStore(watchRoute, getRoute);
  const [account, setAccount] = useState(undefined);
  const [feedback, setFeedback] = useState('');
  const online = useOnline();
  const [formKey, setFormKey] = useState(0);
  const [receipts, setReceipts] = useState([]);
  const received = useCallback(result => {
    setReceipts(previous => [...previous, result.reference]);
    setLoadError('');
  }, []);
  const [sessionError, setSessionError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [incidents, setIncidents] = useState(null);
  const [alerts, setAlerts] = useState(null);
  const [districts, setDistricts] = useState(null);
  const [catalog, setCatalog] = useState(null);
  const [administration, setAdministration] = useState(null);
  const [me, setMe] = useState(null);
  useBrowserNotices(account?.offline ? undefined : account?.id, me);
  const [community, setCommunity] = useState({announcements:[],facilities:[]});
  const [signingOut, setSigningOut] = useState(false);
  const activeRequest = useRef(null);
  const currentAccount = useRef(undefined);
  const role = account?.role ?? 'guest';
  const [geo, setGeo] = useState(null);
  const gps = role === 'civilian' && geo?.accountId === account.id && geo.enabled;
  const profile = me?.profile;
  const point = gps ? geo.point : profile?.watch_lat != null ?
    {latitude: profile.watch_lat, longitude: profile.watch_lng} : null;
  const area = gps ? (point ? 'Current location' : geo.problem || 'Finding your location…') :
    point ? 'Saved alert location' : profile?.district || 'Enable location or choose a district in My profile.';
  const localAlerts = role !== 'civilian' ? alerts : (alerts || []).filter(a =>
    point ? inside(point, a) : !gps && profile?.district && profile.district === a.district);
  const officer = role === 'officer';
  const reporting = route === 'report' && (officer || role === 'civilian');
  const viewingIncident = route.startsWith('incident/');
  const viewingAlert = route.startsWith('alert/');
  const publicPage = route === 'alerts' || route === 'map' || viewingAlert || (route === 'home' && role === 'guest');
  const accountPage = route === 'sign-in' || route === 'register' || (!account && route !== 'home' && !publicPage);
  const adminPage = role === 'admin' && (route === 'home' || route.startsWith('admin/'));
  const needsIncidentAccess = role === 'admin' && !adminPage && !publicPage && !accountPage && !account.incident_access;
  const canReadIncidents = account && !publicPage && !accountPage && !reporting && !adminPage && !needsIncidentAccess;
  const currentPage = viewingIncident ? ({ officer: 'queue', civilian: 'reports', responder: 'home', admin: 'operations' }[role])
    : adminPage ? 'home' : publicPage && route !== 'map' ? 'alerts' : route;
  const baseLinks = role === 'admin' && account.incident_access ? [...links.admin, ['operations', 'Operations overview']] : links[role];

  const analytics = officer || (role === 'admin' && account.incident_access);
  const navigation = [...baseLinks];
  if (officer && account.team_id) navigation.splice(1, 0, ['assignments', 'My team’s assignments']);
  if (analytics) navigation.push(['analytics','Analytics']);
  if (role === 'admin') navigation.push(['facilities','Facilities']);
  if (account) {
    const unread = me?.notices.filter(n => !n.seen).length;
    navigation.push(['inbox',unread ? 'Notifications ('+unread+')' : 'Notifications'], ['profile','My profile']);
  }

  const changeAccount = useCallback(next => {
    activeRequest.current?.abort();
    currentAccount.current = next;
    setReceipts([]);
    if (!next) {
      try { sessionStorage.removeItem('dmeas-report'); } catch {}
    }
    setMe(null);
    setGeo(null);
    setIncidents(null);
    setCatalog(null);
    setAdministration(null);
    setLoadError('');
    setAccount(next);
  }, []);

  const loadSession = useCallback(async signal => {
    try {
      const result = await fetchSession(signal);
      if (!signal?.aborted) {
        setSessionError('');
        changeAccount(result.account);
      }
    } catch (error) {
      if (signal?.aborted) return;
      // This hint only opens an empty report form. It never grants access to server data.
      if (!error.status && !currentAccount.current) {
        try {
          const hint = JSON.parse(sessionStorage.getItem('dmeas-report'));
          if (hint?.id && hint.districts?.length) {
            setDistricts(hint.districts);
            changeAccount({id:hint.id, role:hint.role, email:'', offline:true, training:hint.training});
            window.location.hash = 'report';
            return;
          }
        } catch {}
      }
      if (!currentAccount.current) setSessionError(error.message);
    }
  }, [changeAccount]);

  useEffect(() => {
    const request = new AbortController();
    loadSession(request.signal);
    return () => request.abort();
  }, [loadSession]);

  useEffect(() => {
    if (!account?.offline && !sessionError) return;
    const controller = new AbortController();
    const retry = () => loadSession(controller.signal);
    if (online) retry();
    const timer = setInterval(() => { if (navigator.onLine) retry(); }, 30000);
    return () => { clearInterval(timer); controller.abort(); };
  }, [account?.offline, sessionError, online, loadSession]);

  useEffect(() => {
    if (!account || account.offline) return;
    try {
      if (['civilian','officer'].includes(role) && districts) {
        sessionStorage.setItem('dmeas-report', JSON.stringify({
          id:account.id, role, districts, training:account.email === 'civilian@example.test' && role === 'civilian'
        }));
      } else sessionStorage.removeItem('dmeas-report');
    } catch {}
  }, [account, role, districts]);

  const refresh = useCallback(async () => {
    if (account?.offline || !online) return;
    activeRequest.current?.abort();
    const request = new AbortController();
    activeRequest.current = request;
    setLoadError('');
    try {
      const [reports, publicAlerts, options, teams, admin, personal, directory] = await Promise.all([
        canReadIncidents ? fetchIncidents(request.signal) : null,
        publicPage || (role === 'civilian' && route === 'home') ? fetchAlerts(request.signal) : null,
        fetchOptions(request.signal),
        officer && viewingIncident ? fetchTeams(request.signal) : null,
        adminPage ? fetchAdministration(request.signal) : null,
        account ? requestApi('/api/me',{signal:request.signal}) : null,
        requestApi('/api/community',{signal:request.signal}),
      ]);
      if (request.signal.aborted) return;
      if (personal) setMe(personal);
      setCommunity(previous => JSON.stringify(previous) === JSON.stringify(directory) ? previous : directory);
      if (reports) setIncidents(reports);
      if (publicAlerts) setAlerts(previous => JSON.stringify(previous) === JSON.stringify(publicAlerts) ? previous : publicAlerts);
      if (options) setDistricts(options.districts);
      if (teams) setCatalog(teams);
      if (admin) setAdministration(admin);
    } catch (error) {
      if (request.signal.aborted) return;
      if (error.status === 401) {
        changeAccount(null);
        setFeedback('Your session ended. Sign in again.');
      } else {
        setLoadError(error.message);
      }
    } finally {
      if (activeRequest.current === request) activeRequest.current=null;
    }
  }, [account, online, adminPage, canReadIncidents, changeAccount, officer, publicPage, reporting, role, route, viewingIncident]);

  useEffect(() => {
    if (account !== undefined && !accountPage) refresh();
    return () => activeRequest.current?.abort();
  }, [account, accountPage, refresh, reporting]);

  useEffect(() => {
    if (account === undefined || accountPage || reporting) return undefined;
    const timer = window.setInterval(() => {
      if (!document.hidden && !activeRequest.current) refresh();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [account, accountPage, reporting, refresh]);

  async function enterAccount(data, registering) {
    setFeedback('');
    try {
      const result = await (registering ? register(data) : signIn(data));
      changeAccount(result.account);
      if (location.search === '?reset') history.replaceState(null, '', location.pathname + location.hash);
      window.location.hash = 'home';
    } catch (error) {
      setFeedback(error.message);
    }
  }

  async function leaveAccount() {
    setFeedback('');
    setSigningOut(true);
    try {
      await signOut();
      changeAccount(null);
      window.location.hash = 'alerts';
    } catch (error) {
      setFeedback(error.message);
    } finally {
      setSigningOut(false);
    }
  }

  async function report(data) {
    setFeedback('');
    const stillReporting = () => getRoute() === 'report' && currentAccount.current === account;
    try {
      const result = await submitOrSave(account.id, data, !account.offline);
      if (!result) {
        if (stillReporting()) {
          setFormKey(n => n+1);
          window.scrollTo(0, 0);
        }
        return;
      }
      if (stillReporting()) {
        setIncidents(null);
        setFeedback(`Report ${result.reference} received. Awaiting verification.`);
        window.location.hash = result.forwarded ? 'queue' : `incident/${result.id}`;
      }
    } catch (error) {
      if (stillReporting()) {
        setFeedback(error.message);
        window.scrollTo(0, 0);
      }
    }
  }

  async function updateIncident(id, action, data) {
    setFeedback('');
    const stillReviewing = () => getRoute() === `incident/${id}` && currentAccount.current === account;
    try {
      const result = await applyIncidentAction(id, action, data);
      if (stillReviewing()) {
        if (action === 'merge') window.location.hash = 'incident/' + result.id;
        setFeedback(result.message || `Incident updated. ${result.status}.`);
        await refresh();
      }
      return true;
    } catch (error) {
      if (stillReviewing()) {
        if (error.status === 401) changeAccount(null);
        setFeedback(error.message);
      }
      return false;
    }
  }

  function content() {
    if (sessionError) return (
      <div className="panel load-error">
        <p role="alert">Could not check your session. {sessionError}</p>
        <button className="secondary" onClick={() => loadSession()}>Try again</button>
      </div>
    );
    if (account === undefined) return <p role="status">Loading DMEAS…</p>;
    if (reporting || account?.offline) return districts ?
      <ReportForm key={account.id + '-' + formKey} offline={!online || account.offline}
        canSimulate={account.training || (account.email === 'civilian@example.test' && role === 'civilian')}
        onReport={report} districts={districts} /> : loading('report options');
    if (route === 'forgot' || route.startsWith('reset/')) return <Recovery key={route} token={route.split('/')[1]} />;
    if (accountPage) {
      if (account) return <p>You’re signed in. <a href="#home">Go to your dashboard</a></p>;
      return <AccountForm key={route} registering={route === 'register'} onSubmit={enterAccount} />;
    }
    if (route === 'profile') return me && districts ? <Profile account={account} me={me} districts={districts} refresh={refresh} /> : loading('profile');
    if (route === 'inbox') return me ? <Inbox me={me} refresh={refresh} /> : loading('inbox');
    if (route === 'facilities' && role === 'admin' && districts) return <Community facilities data={community} districts={districts} refresh={refresh} />;

    if (publicPage) {
      if (!alerts) return loading('alerts');
      if (viewingAlert) return <AlertDetail alert={alerts.find(item => String(item.id) === route.split('/')[1])} />;
      if (route === 'map') return <LiveMap officer={officer} alerts={alerts} facilities={community.facilities} districts={districts || []} />;
      if (role === 'civilian') return <Alerts key={account.id} alerts={alerts} local={localAlerts} area={area}>
        <Community data={community} districts={districts || []} />
      </Alerts>;
      return <><Community data={community} officer={officer && !account.team_id} refresh={refresh} districts={districts || []} /><Alerts alerts={alerts} /></>;
    }
    if (adminPage) return administration ? <Administration section={route.split('/')[1]} data={administration}
      account={account} onRefresh={refresh} onFeedback={setFeedback} /> : loading('administration');
    if (needsIncidentAccess) return <Heading title="Incident access required" subtitle="This administrator account does not have permission to view incident reports." />;
    if (!incidents || (role === 'civilian' && route === 'home' && !alerts)) {
      return loading('incidents');
    }
    if (route === 'analytics' && analytics) return <Analytics incidents={incidents} districts={districts || []} />;
    if (viewingIncident) {
      const id = route.split('/')[1];
      if (officer && !catalog) return loading('response teams');
      return <IncidentDetail key={id} refresh={refresh} incident={incidents.find(item => String(item.id) === id)} role={role} catalog={catalog} onAction={updateIncident} />;
    }
    if (route === 'assignments' && officer && account.team_id) {
      return <Assignments incidents={incidents.filter(i => i.my_assignment)} />;
    }
    if (route === 'queue' && officer) return <IncidentQueue incidents={incidents} />;
    if (route === 'reports' && (role === 'civilian' || officer)) return <Reports incidents={incidents} officer={officer} />;
    if (officer || role === 'responder') return <>
      <p className="unit-label">{me?.profile.name || account.email} · {roleLabels[role]}<br />
        {me?.unit ? me.unit.agency + ' / ' + me.unit.team : !account.team_id && officer ? 'National operations' : ''}
      </p>
      {officer ? <Dashboard incidents={incidents} role={role} /> : <Assignments incidents={incidents} />}
    </>;
    return <Dashboard incidents={incidents} alerts={localAlerts ?? []} area={area} role={role} />;
  }

  function loading(name) { return loadError ? null : <p role="status">Loading {name}…</p>; }

  function clearLinkFeedback(event) {
    if (event.target.closest('a[href^="#"]')) setFeedback('');
  }

  return (
    <>
      <aside onClick={clearLinkFeedback}>
        <a className="brand" href="#home">
          <span aria-hidden="true"><NavIcon name="signal" /></span><strong>DMEAS<small>Sri Lanka Emergency Alerts</small></strong>
        </a>
        <nav aria-label="Main navigation">
          {(account?.offline ? [['report', 'Report a disaster']] : navigation).map(([key, label]) => (
            <a key={key} href={`#${key}`} aria-current={key === currentPage ? 'page' : undefined}><NavIcon name={key} />{label}</a>
          ))}
        </nav>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <span className="workspace-title">Disaster Management &amp; Emergency Alerts</span>
          {account && !account.offline && <div className="account-controls">
            <span className="account-avatar" aria-hidden="true">{account.email.slice(0, 2).toUpperCase()}</span>
            <span title={account.email}>{roleLabels[role]}</span>
            <button className="secondary" onClick={leaveAccount} disabled={signingOut}>Sign out</button>
          </div>}
        </header>
        <InstallApp />
        {role === "civilian" && !account.offline && <Nearby key={account.id} accountId={account.id} onLocation={setGeo} />}
        <div id="feedback" role="status" aria-live="polite">{feedback}</div>
        <main id="view" onClick={clearLinkFeedback}>
          {account?.offline && <p role="status">Offline form only. Reconnect to verify your session.</p>}
          {(officer || role === 'civilian') && <ReportQueue key={account.id} owner={account.id}
            verified={!account.offline} onReceipt={received} />}
          {receipts.length > 0 && <div className="panel" role="status">
            Reports received: {receipts.join(', ')}. Awaiting verification. <a href="#reports">Track reports</a>
            <button className="secondary" onClick={() => setReceipts([])}>Dismiss</button>
          </div>}
          {online && !reporting && !accountPage && loadError && (
            <div className="panel load-error">
              <p role="alert">Could not load this workspace. {loadError}</p>
              <button className="secondary" onClick={refresh}>Try again</button>
            </div>
          )}
          {content()}
        </main>
      </div>
    </>
  );
}

createRoot(document.getElementById('root')).render(<App />);

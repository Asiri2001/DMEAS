import { Sharing } from "./field.jsx";
import { useEffect, useState } from 'react';
import { fetchAlerts, severities } from './incident.js';
import './nearby.css';

export function inside(point, alert) {
  const { public_lat: lat, public_lng: lng, radius } = alert;
  if (![lat, lng, radius].every(Number.isFinite) || radius <= 0) return false;
  const rad = Math.PI / 180;
  const a = Math.sin((lat - point.latitude) * rad / 2) ** 2 +
    Math.cos(lat * rad) * Math.cos(point.latitude * rad) *
    Math.sin((lng - point.longitude) * rad / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(Math.min(1, a))) <= radius;
}

export function Nearby({ accountId, onLocation }) {
  const key = 'dmeas.nearby.' + accountId;
  function preference() {
    try {
      const value = localStorage.getItem(key);
      if (value === 'on' || value === 'off') return value;
    } catch { /* Private browsing may disable storage. */ }
    return 'ask';
  }
  const [mode, setMode] = useState(preference);
  function choose(value) {
    try { localStorage.setItem(key, value); } catch { /* Keep this session usable. */ }
    setMode(value);
  }
  useEffect(() => {
    const sync = event => {
      if (!event.key || event.key === key) setMode(preference());
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [key]);
  const [point, setPoint] = useState(null);
  const [alerts, setAlerts] = useState(null);
  const [problem, setProblem] = useState('');
  const enabled = mode === 'on' && !!navigator.geolocation;
  useEffect(() => {
    onLocation({ accountId, enabled, point: enabled ? point : null, problem });
  }, [accountId, enabled, point, problem, onLocation]);

  useEffect(() => {
    if (!enabled) return;
    let stop;
    function start() {
      stop?.();
      if (document.hidden) return;
      let active = true, timer, expiry, request;
      const locate = () => navigator.geolocation.watchPosition(({coords, timestamp}) => {
        if (!active) return;
        clearTimeout(expiry);
        const remaining = 120000 - (Date.now() - timestamp);
        if (remaining <= 0) {
          setPoint(null);
          setProblem('Waiting for a fresh location.');
          return;
        }
        setPoint({ latitude:coords.latitude, longitude:coords.longitude });
        setProblem('');
        expiry = setTimeout(() => {
          setPoint(null);
          setProblem('Waiting for a fresh location.');
        }, remaining);
      }, error => {
        if (!active) return;
        setPoint(null);
        if (error.code === 1) choose('denied');
        else setProblem('Location unavailable. Check your device location settings.');
      }, { enableHighAccuracy:true, maximumAge:15000, timeout:30000 });

      // A stationary device may stop emitting position changes.
      let watch = locate();
      const renew = setInterval(() => {
        navigator.geolocation.clearWatch(watch);
        watch = locate();
      }, 90000);

      async function poll() {
        if (!active) return;
        request?.abort();
        const current = request = new AbortController();
        try {
          const items = await fetchAlerts(current.signal);
          if (active && !current.signal.aborted) setAlerts(items);
        } catch {
          if (active && !current.signal.aborted) setAlerts(false);
        }
      }
      poll();
      timer = setInterval(poll, 15000);
      stop = () => {
        active = false;
        navigator.geolocation.clearWatch(watch);
        clearTimeout(expiry);
        clearInterval(timer);
        clearInterval(renew);
        request?.abort();
        setPoint(null);
        setAlerts(null);
        setProblem('');
      };
    }
    const pause = () => stop?.();
    start();
    document.addEventListener('visibilitychange', start);
    window.addEventListener('pagehide', pause);
    window.addEventListener('pageshow', start);
    return () => {
      pause();
      document.removeEventListener('visibilitychange', start);
      window.removeEventListener('pagehide', pause);
      window.removeEventListener('pageshow', start);
    };
  }, [enabled]);

  const hits = enabled && point && alerts ? alerts.filter(a => inside(point,a))
    .sort((a,b) => severities.indexOf(a.severity) - severities.indexOf(b.severity)) : [];
  const status = alerts === false ? 'Unable to check alerts. Retrying…' :
    problem || (!point ? 'Finding your location…' : !alerts ? 'Checking alerts…' : 'Location checks on · While DMEAS is visible');
  return <section className="nearby" aria-label="Nearby alerts">
    {enabled && point && <Sharing />}
    <div className="nearby-controls">
      <div><strong>Nearby alerts</strong>
        {!navigator.geolocation ? <p>Location is unavailable in this browser.</p> :
          enabled ? <p role="status">{status}</p> :
          mode === 'denied' ? <p>Location access blocked. Allow location in site settings, then try again.</p> :
          mode === 'ask' ? <p>Use your location to see warnings inside published alert areas while DMEAS is visible. This browser remembers your choice across tabs. GPS stays on this device unless you separately enable sharing.</p> :
          <span> · Off</span>}
      </div>
      {navigator.geolocation && <div className="nearby-actions">
        {mode === 'ask' && <button className="secondary" onClick={() => choose('off')}>Maybe later</button>}
        <button className={enabled || mode === 'off' ? 'secondary' : ''} onClick={() => choose(enabled ? 'off' : 'on')}>
          {enabled ? 'Turn off location' : 'Enable location'}
        </button>
      </div>}
    </div>
    <div aria-live="assertive">{hits.map(a => <article key={a.id}>
      <strong>{a.severity} · {a.category} near you</strong> · {a.affected_area || a.district}
      <p>{a.safety}</p><a href={'#alert/' + a.id}>View alert</a>
    </article>)}</div>
  </section>;
}

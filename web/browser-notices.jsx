import { registerWorker } from './install.jsx';
import { useEffect, useState } from 'react';
import { request } from './incident.js';

function key(id) {
  return 'dmeas.notices.' + id;
}

function enabled(id) {
  try {
    return Notification.permission === 'granted' && localStorage.getItem(key(id)) !== null;
  } catch {
    return false;
  }
}

export function BrowserNotices({ accountId }) {
  const [active, setActive] = useState(() => enabled(accountId));
  const [error, setError] = useState('');
  if (!('Notification' in window && 'serviceWorker' in navigator)) return null;

  async function toggle() {
    setError('');
    try {
      if (active) {
        localStorage.removeItem(key(accountId));
        setActive(false);
        return;
      }
      if (await Notification.requestPermission() !== 'granted') {
        setError('Allow notifications in your browser settings to enable alerts.');
        return;
      }
      await registerWorker();
      await navigator.serviceWorker.ready;
      const me = await request('/api/me');
      if (me.account_id !== accountId) return;
      localStorage.setItem(key(accountId), String(me.notices[0]?.id || 0));
      setActive(true);
    } catch {
      setError('Could not change notifications. Check browser permissions and site storage.');
    }
  }

  return <section>
    <h3>Browser notifications</h3>
    <p>Receive a private reminder when your inbox changes while DMEAS is open. Background tabs may update more slowly.</p>
    <button type="button" className="secondary" onClick={toggle}>
      {active ? 'Disable browser notifications' : 'Enable browser notifications'}
    </button>
    {error && <p role="alert">{error}</p>}
  </section>;
}

export function useBrowserNotices(id, me) {
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    async function show(data) {
      if (data?.account_id !== id || !enabled(id) || (data.profile?.push && !data.pushStatus?.startsWith('Failed'))) return;
      const latest = data.notices[0];
      if (!latest || latest.id <= Number(localStorage.getItem(key(id)))) return;
      const registration = await navigator.serviceWorker.ready;
      if (controller.signal.aborted || !enabled(id) || latest.id <= Number(localStorage.getItem(key(id)))) return;
      if (!latest.seen) {
        await registration.showNotification('DMEAS', {
          body: 'New update available. Open your inbox for details.', tag: 'dmeas-inbox',
        });
      }
      if (enabled(id)) localStorage.setItem(key(id), String(latest.id));
    }
    // Normal refresh handles visible pages. Also cover hidden tabs and long report forms.
    show(me).catch(() => {});
    const timer = window.setInterval(async () => {
      if (!enabled(id)) return;
      try {
        await show(await request('/api/me', {signal: controller.signal}));
      } catch {
        // Keep the inbox usable if browser delivery or the network is unavailable.
      }
    }, 30000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [id, me]);
}

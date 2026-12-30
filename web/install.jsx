import { useEffect, useRef, useState } from 'react';

const standalone = matchMedia('(display-mode: standalone)');
const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const android = /Android/.test(navigator.userAgent);
const laterKey = 'dmeas.installLater';
let promptEvent = null;

window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  promptEvent = event;
  window.dispatchEvent(new Event('dmeas-install-ready'));
});

export function registerWorker() {
  const version = encodeURIComponent(new URL(import.meta.url).pathname);
  return navigator.serviceWorker.register('/push.js?v=' + version);
}

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  registerWorker().catch(() => {
    console.warn('DMEAS offline fallback unavailable.');
  });
}

export function InstallApp() {
  const dialog = useRef(null);
  const [available, setAvailable] = useState(!!promptEvent);
  const [installed, setInstalled] = useState(standalone.matches || !!navigator.standalone);
  const [offline, setOffline] = useState(!navigator.onLine);
  const [later, setLater] = useState(() => {
    try { return Number(localStorage.getItem(laterKey)) > Date.now(); }
    catch { return false; }
  });

  useEffect(() => {
    const ready = () => setAvailable(true);
    const done = () => { promptEvent = null; setInstalled(true); };
    const mode = () => { if (standalone.matches) done(); };
    const network = () => setOffline(!navigator.onLine);
    window.addEventListener('dmeas-install-ready', ready);
    window.addEventListener('appinstalled', done);
    standalone.addEventListener('change', mode);
    window.addEventListener('online', network);
    window.addEventListener('offline', network);
    setAvailable(!!promptEvent);
    return () => {
      window.removeEventListener('dmeas-install-ready', ready);
      window.removeEventListener('appinstalled', done);
      standalone.removeEventListener('change', mode);
      window.removeEventListener('online', network);
      window.removeEventListener('offline', network);
    };
  }, []);

  function dismiss() {
    setLater(true);
    try { localStorage.setItem(laterKey, String(Date.now() + 7 * 86400000)); }
    catch { /* Private browsing may block storage. */ }
  }

  async function install() {
    if (!promptEvent) return dialog.current.showModal();
    const event = promptEvent;
    promptEvent = null;
    setAvailable(false);
    try {
      await event.prompt();
      if ((await event.userChoice).outcome === 'accepted') setInstalled(true);
      else dismiss();
    } catch { dialog.current?.showModal(); }
  }

  if (offline) return <div className="offline-warning" role="alert">Offline · Live information may be outdated. Saved reports have no delivery confirmation.</div>;
  if (installed || !(ios || android || available) || !window.isSecureContext) return null;
  return <section className={'install-app' + (later ? ' compact' : '')} aria-label="Install DMEAS">
    {!later && <>
      <img src="/icon-192.png" width="44" height="44" alt="" />
      <div><strong>Install DMEAS</strong><small>Open alerts and reports from your {ios || android ? 'home screen' : 'desktop'}.</small></div>
    </>}
    <div className="install-actions">
      <button onClick={install}>{later ? 'Install DMEAS' : 'Install app'}</button>
      {!later && <button className="secondary" onClick={dismiss}>Maybe later</button>}
    </div>
    <dialog ref={dialog} aria-labelledby="install-title">
      <img src="/icon-192.png" width="56" height="56" alt="" />
      <h2 id="install-title">Install DMEAS</h2>
      {ios ? <ol>
        <li>Open this page in <strong>Safari</strong>.</li>
        <li>Tap <strong>Share</strong> (the square with an up arrow). Look under <strong>More</strong> if needed.</li>
        <li>Choose <strong>Add to Home Screen</strong>. If missing, check <strong>Edit Actions</strong>.</li>
        <li>Turn on <strong>Open as Web App</strong> if shown, then tap <strong>Add</strong>.</li>
      </ol> : <ol>
        <li>Open the browser menu.</li>
        <li>Choose <strong>Install app</strong> or <strong>Add to Home screen</strong> if available, then confirm.</li>
      </ol>}
      <p className="muted">Live alerts and reporting require internet access.</p>
      <button onClick={() => dialog.current.close()}>Got it</button>
    </dialog>
  </section>;
}

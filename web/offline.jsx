import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { submitIncident } from './incident.js';

function subscribe(listener) {
  window.addEventListener('online', listener);
  window.addEventListener('offline', listener);
  return () => {
    window.removeEventListener('online', listener);
    window.removeEventListener('offline', listener);
  };
}
export const useOnline = () => useSyncExternalStore(subscribe, () => navigator.onLine);

// Only expose metadata in the queue. Read one attachment payload at a time.
async function store(operation, write = false) {
  const db = await new Promise((resolve, reject) => {
    const open = indexedDB.open('dmeas-reports', 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore('queue', {keyPath: 'id'}).createIndex('owner', 'owner');
      open.result.createObjectStore('reports');
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => resolve(open.result);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(['queue', 'reports'], write ? 'readwrite' : 'readonly');
      tx.onabort = () => reject(tx.error);
      const result = operation(tx.objectStore('queue'), tx.objectStore('reports'));
      tx.oncomplete = () => resolve(result.result);
    });
  } finally {
    db.close();
  }
}

function remove(id) {
  return store((queue, reports) => {
    reports.delete(id);
    return queue.delete(id);
  }, true);
}

async function send(data) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  try {
    const receipt = await submitIncident(data, controller.signal);
    if (!receipt?.id || !receipt.reference) throw Error('No confirmation');
    return receipt;
  } finally {
    clearTimeout(timer);
  }
}

export async function submitOrSave(owner, fields, verified) {
  if (![fields.title, fields.location, fields.description].every(value => value?.trim())) {
    throw Error('Enter a headline, location and description before saving.');
  }
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2,'0')).join('');
  const data = {...fields, reporter_id: owner, request_id: id};
  if (verified && navigator.onLine) {
    try {
      return await send(data);
    } catch (error) {
      if (error.status >= 400 && error.status < 500 && ![401,408,429].includes(error.status)) throw error;
    }
  }
  try {
    const saved = Date.now();
    await store((queue, reports) => {
      reports.add({...data, saved_at: new Date(saved).toISOString()}, id);
      return queue.add({id, owner, saved, files: fields.photos.length});
    }, true);
  } catch {
    throw Error('Could not save on this device. Delivery is unconfirmed. Keep this form open and retry when connected.');
  }
  window.dispatchEvent(new Event('dmeas-queued'));
  return null;
}

export function ReportQueue({owner, verified, onReceipt}) {
  const online = useOnline();
  const [items, setItems] = useState([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [attempt, setAttempt] = useState(0);
  const refresh = useCallback(async () => {
    const rows = await store(queue => queue.index('owner').getAll(owner));
    setItems(rows.sort((a,b) => a.saved - b.saved));
  }, [owner]);
  useEffect(() => {
    let active = true;
    let running = false;
    const failed = () => setProblem('Offline storage unavailable. Keep the form open until delivery is confirmed.');
    async function sync() {
      if (!active || running) return;
      running = true;
      try {
        const rows = await store(queue => queue.index('owner').getAll(owner));
        rows.sort((a,b) => a.saved - b.saved);
        setItems(rows);
        if (!online || !verified || !rows.length) return;
        setBusy(true);
        setProblem('');
        for (const row of rows) {
          if (!active || !navigator.onLine) break;
          if (row.error) continue;
          const data = await store((_, reports) => reports.get(row.id));
          if (!active || !data || data.reporter_id !== owner) continue;
          let result;
          try {
            result = await send(data);
          } catch (error) {
            if ([401,409].includes(error.status)) {
              setProblem('Sign in again with the original reporting account to send saved reports.');
              break;
            }
            if (error.status >= 400 && error.status < 500 && ![408,429].includes(error.status)) {
              await store(queue => queue.put({...row, error: error.message}), true);
              continue;
            }
            setProblem('No confirmation yet. Retrying automatically while this app is open.');
            break;
          }
          await remove(row.id);
          if (active) onReceipt(result);
        }
        if (active) await refresh();
      } catch { failed(); }
      finally { running = false; if (active) setBusy(false); }
    }
    const added = () => refresh().catch(failed);
    const run = () => navigator.locks
      ? navigator.locks.request('dmeas-sync-' + owner, sync).catch(failed) : sync();
    run();
    const timer = setInterval(run, 30000);
    window.addEventListener('dmeas-queued', added);
    window.addEventListener('focus', run);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener('dmeas-queued', added);
      window.removeEventListener('focus', run);
    };
  }, [owner, verified, online, refresh, attempt, onReceipt]);

  async function discard(id) {
    if (!confirm('Delete this saved report and its attachments from this device? This cannot cancel a report already received.')) return;
    try { await remove(id); await refresh(); }
    catch { setProblem('Could not remove the saved report.'); }
  }
  if (!items.length && !problem) return null;
  return <section className="panel report-queue" aria-label="Saved reports">
    <strong>{busy ? 'Sending' : 'Pending'} · {items.length} saved on this device</strong>
    <p role="alert">Authorities have not confirmed receipt. Do not rely on a pending report for emergency help.</p>
    <p>Keep DMEAS open or reopen it online with the same account. Clearing site data deletes unsent reports.</p>
    {problem && <p role="status">{problem}</p>}
    {items.map(row => <div key={row.id}>
      <span>{new Date(row.saved).toLocaleString()} · {row.files} attachments
        {row.error && <strong> · Cannot send: {row.error} Submit a corrected report.</strong>}</span>
      {verified && <button className="secondary" disabled={busy} onClick={() => discard(row.id)}>Discard</button>}
    </div>)}
    {verified && online && items.some(row => !row.error) &&
      <button disabled={busy} onClick={() => setAttempt(n => n+1)}>Retry now</button>}
  </section>;
}

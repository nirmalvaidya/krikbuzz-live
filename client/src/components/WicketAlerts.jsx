// Bonus: wicket push notifications. Uses real Web Push (works with the tab closed) when the
// server has VAPID keys; otherwise nothing is shown.
import { useEffect, useState } from 'react';
import { api } from '../api.js';

const b64ToBytes = (b64) => {
  const s = atob((b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};

export default function WicketAlerts({ matchId }) {
  const [key, setKey] = useState(null);
  const [state, setState] = useState('idle'); // idle | on | denied | error

  useEffect(() => {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
    api('/api/status').then((s) => setKey(s.push)).catch(() => {});
    navigator.serviceWorker.ready.then((reg) => reg.pushManager.getSubscription()).then((sub) => { if (sub) setState('on'); }).catch(() => {});
  }, []);

  if (!key || !matchId) return null;

  const enable = async () => {
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') { setState('denied'); return; }
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
      await api(`/api/matches/${matchId}/push`, { method: 'POST', body: { subscription: sub.toJSON() } });
      setState('on');
    } catch { setState('error'); }
  };
  const disable = async () => {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) { await api(`/api/matches/${matchId}/push`, { method: 'DELETE', body: { endpoint: sub.endpoint } }).catch(() => {}); await sub.unsubscribe(); }
    setState('idle');
  };

  return (
    <div className="alerts">
      {state === 'on'
        ? <button className="btn ghost sm" onClick={disable} aria-pressed="true">🔔 Wicket alerts on</button>
        : <button className="btn ghost sm" onClick={enable} aria-pressed="false">Notify me of wickets</button>}
      {state === 'denied' && <span className="small muted"> Notifications are blocked in your browser settings.</span>}
      {state === 'error' && <span className="small error"> Couldn't enable alerts.</span>}
    </div>
  );
}

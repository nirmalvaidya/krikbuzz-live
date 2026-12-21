import { useState } from 'react';
import { api } from '../api.js';

export default function AdminPanel({ matchId }) {
  const [msg, setMsg] = useState(null);
  const run = async (body) => {
    setMsg(null);
    try {
      const d = await api(`/api/matches/${matchId}/simulate`, { method: 'POST', body });
      setMsg({ ok: true, text: d.ball ? `Bowled ball #${d.ball.seq}` : `${d.action}: ok` });
    } catch (e) { setMsg({ ok: false, text: e.message }); }
  };
  return (
    <details className="card admin">
      <summary>Admin: simulator controls</summary>
      <div className="admin-row">
        <button className="btn sm" onClick={() => run({ action: 'step' })}>Bowl one ball</button>
        <button className="btn sm ghost" onClick={() => run({ action: 'new-game' })}>Start new game</button>
        <label className="small">Speed
          <select onChange={(e) => run({ action: 'start', intervalMs: Number(e.target.value) })} defaultValue="">
            <option value="" disabled>choose</option>
            <option value="1000">1 ball / 1 s</option>
            <option value="2500">1 ball / 2.5 s</option>
            <option value="3000">1 ball / 3 s</option>
          </select>
        </label>
        {matchId !== 'demo' && <button className="btn sm ghost" onClick={() => run({ action: 'stop' })}>Stop</button>}
      </div>
      {msg && <p className={msg.ok ? 'ok small' : 'error small'} role="status">{msg.text}</p>}
    </details>
  );
}

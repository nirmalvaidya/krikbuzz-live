import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { Link, useAuth } from '../App.jsx';

const BUCKETS = [
  { id: '0-5', label: '0–5', hint: 'Tight over' },
  { id: '6-10', label: '6–10', hint: 'Par' },
  { id: '11+', label: '11+', hint: 'Big over' },
];

export default function Predict({ matchId, state }) {
  const { user } = useAuth();
  const open = state.predictionOpen;
  const [mine, setMine] = useState({ status: 'loading', list: [] });
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!user) return;
    try {
      const d = await api(`/api/matches/${matchId}/predictions/me`);
      setMine({ status: 'ok', list: d.predictions });
    } catch (e) { setMine({ status: 'error', list: [], error: e.message }); }
  }, [matchId, user]);

  useEffect(() => { load(); }, [load, state.lastOverScored]);

  if (!user) {
    return (
      <div className="state empty">
        <p>Predict how many runs the next over will go for. 10 points for the right bucket, 3 for the one next to it.</p>
        <Link to={`/login?next=/match/${matchId}%23predict`} className="btn">Log in to predict</Link>
      </div>
    );
  }

  const already = open && mine.list.find((p) => p.game === open.game && p.innings === open.innings && p.over === open.over);

  const place = async (bucket) => {
    setBusy(true);
    setMsg(null);
    try {
      await api(`/api/matches/${matchId}/predictions`, { method: 'POST', body: { innings: open.innings, over: open.over, bucket } });
      setMsg({ kind: 'ok', text: `Locked in ${bucket} for over ${open.over}. Good luck!` });
      load();
    } catch (e) {
      setMsg({ kind: 'error', text: e.code === 'PREDICTION_LOCKED' ? 'Too late: that over has started. Try the next one.' : e.message });
      load();
    } finally { setBusy(false); }
  };

  return (
    <div className="predict">
      {open ? (
        <section className="card" aria-labelledby="pred-title">
          <h2 id="pred-title" className="sec-title">Next over: innings {open.innings}, over {open.over}</h2>
          <p className="muted small">How many runs will it go for? Locks when the first ball of the over is bowled.</p>
          <div className="buckets" role="group" aria-label="Runs bucket">
            {BUCKETS.map((b) => (
              <button key={b.id} className={`bucket ${already?.bucket === b.id ? 'chosen' : ''}`} disabled={busy || Boolean(already)}
                aria-pressed={already?.bucket === b.id} onClick={() => place(b.id)}>
                <span className="b-label">{b.label}</span><span className="b-hint">{b.hint}</span>
              </button>
            ))}
          </div>
          {already && <p className="ok small">You picked {already.bucket}. Wait for the over to finish.</p>}
          {msg && <p className={msg.kind === 'ok' ? 'ok' : 'error'} role={msg.kind === 'ok' ? 'status' : 'alert'}>{msg.text}</p>}
        </section>
      ) : <div className="state empty"><p>Predictions open again with the next innings.</p></div>}

      {state.lastOverScored && (
        <p className="small muted" role="status">Over {state.lastOverScored.over} went for {state.lastOverScored.runs} ({state.lastOverScored.bucket}).</p>
      )}

      <section aria-labelledby="mine-title">
        <h2 id="mine-title" className="sec-title">Your predictions</h2>
        {mine.status === 'loading' && <div className="skeleton" aria-busy="true" />}
        {mine.status === 'error' && <p className="error" role="alert">{mine.error}</p>}
        {mine.status === 'ok' && mine.list.length === 0 && <p className="muted">No predictions yet. Pick a bucket above.</p>}
        <ul className="pred-list">
          {mine.list.map((p) => (
            <li key={p.id}>
              <span>Innings {p.innings}, over {p.over}{p.game !== state.game ? ' (previous match)' : ''}</span>
              <span className="pick">{p.bucket}</span>
              <span className={`pts ${p.status}`}>
                {p.status === 'open' ? 'pending' : p.status === 'void' ? 'void' : `${p.points} pts (${p.actualRuns} runs)`}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

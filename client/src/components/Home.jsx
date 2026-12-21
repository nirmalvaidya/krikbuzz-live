import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Link } from '../App.jsx';

export default function Home() {
  const [data, setData] = useState({ status: 'loading', matches: [], error: null });

  useEffect(() => {
    let alive = true;
    const load = () => api('/api/matches')
      .then((d) => alive && setData({ status: 'ok', matches: d.matches, error: null }))
      .catch((e) => alive && setData((s) => ({ ...s, status: s.matches.length ? 'ok' : 'error', error: e.message })));
    load();
    const t = setInterval(load, 5000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  return (
    <section aria-labelledby="matches-title">
      <h1 id="matches-title" className="page-title">Live matches</h1>
      {data.status === 'loading' && <div className="skeleton-list" aria-busy="true" aria-label="Loading matches"><div className="skeleton tall" /><div className="skeleton tall" /></div>}
      {data.status === 'error' && (
        <div className="state error" role="alert">
          <p>Couldn't load matches. {data.error}</p>
          <button className="btn" onClick={() => location.reload()}>Try again</button>
        </div>
      )}
      {data.status === 'ok' && data.matches.length === 0 && <div className="state empty"><p>No matches right now. Check back soon.</p></div>}
      <ul className="match-list">
        {data.matches.map((m) => (
          <li key={m.id}>
            <Link to={`/match/${m.id}`} className="match-card">
              <div className="match-card-head">
                {m.live && <span className="live-dot" aria-label="Live">LIVE</span>}
                <span className="muted small">Game {m.game ?? '–'}</span>
              </div>
              <div className="match-card-title">{m.teamA} <span className="vs">vs</span> {m.teamB}</div>
              {m.score ? (
                <div className="match-card-score">
                  <strong>{m.score.battingTeam}</strong> {m.score.runs}/{m.score.wickets} <span className="muted">({m.score.overs} ov)</span>
                  {m.score.result && <div className="result">{m.score.result}</div>}
                </div>
              ) : <div className="muted">Starting soon</div>}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

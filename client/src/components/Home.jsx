import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Link } from '../App.jsx';
import { TeamBadge } from '../teams.jsx';

function statusOf(m) {
  const s = m.score;
  if (!s) return { text: 'Starting soon', cls: 'calm' };
  if (s.result) return { text: s.result, cls: 'won' };
  if (s.runsNeeded !== null && s.runsNeeded !== undefined) {
    const balls = Math.max(0, (m.oversPerInnings ?? 10) * 6 - s.legalBalls);
    return { text: `${s.battingTeam} need ${s.runsNeeded} runs in ${balls} balls`, cls: '' };
  }
  return { text: `${s.battingTeam} are batting first`, cls: 'calm' };
}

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
      <h1 id="matches-title" className="page-title">Live cricket scores</h1>
      {data.status === 'loading' && <div aria-busy="true" aria-label="Loading matches"><div className="skeleton tall" /></div>}
      {data.status === 'error' && (
        <div className="state error" role="alert">
          <p>Couldn't load matches. {data.error}</p>
          <button className="btn" onClick={() => location.reload()}>Try again</button>
        </div>
      )}
      {data.status === 'ok' && data.matches.length === 0 && <div className="state empty"><p>No matches right now. Check back soon.</p></div>}
      <ul className="match-list">
        {data.matches.map((m) => {
          const st = statusOf(m);
          const teams = [...new Set([...(m.innings || []).map((i) => i.team), m.teamA, m.teamB])];
          return (
            <li key={m.id}>
              <Link to={`/match/${m.id}`} className="match-card">
                <div className="mc-head">
                  {m.live && <span className="live-dot">Live</span>}
                  <span className="mc-format">{m.oversPerInnings ?? 10}-over match</span>
                </div>
                <ul className="mc-teams">
                  {teams.map((team) => {
                    const inn = (m.innings || []).find((i) => i.team === team);
                    const batting = m.score && !m.score.result && m.score.battingTeam === team;
                    return (
                      <li key={team} className={batting ? 'batting' : ''}>
                        <TeamBadge team={team} size={26} />
                        <span className="mc-team">{team}</span>
                        <span className="mc-score">{inn ? <>{inn.runs}/{inn.wickets} <small>({inn.overs})</small></> : <span className="yet">Yet to bat</span>}</span>
                      </li>
                    );
                  })}
                </ul>
                <p className={`mc-status ${st.cls}`}>{st.text}</p>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

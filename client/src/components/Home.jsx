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

// What fans can do in the match centre; each tile opens that tab directly.
const FEATURES = [
  { tab: 'predict', title: 'Predict the next over', text: 'Pick how many runs the next over will go for. 10 points for the right range, 3 for the one next to it.' },
  { tab: 'board', title: 'Climb the leaderboard', text: 'Points add up over every over you predict. See where you rank against other fans.' },
  { tab: 'ask', title: 'Ask the match', text: 'Ask who is top scorer or what the required rate is. Answers come only from this match\u2019s data.' },
];

function MatchCard({ m, featured }) {
  const st = statusOf(m);
  const teams = [...new Set([...(m.innings || []).map((i) => i.team), m.teamA, m.teamB])];
  const p = m.players;
  return (
    <Link to={`/match/${m.id}`} className={`match-card ${featured ? 'featured' : ''}`}>
      <div className="mc-head">
        {m.live && <span className="live-dot">Live</span>}
        <span className="mc-format">{m.teamA} vs {m.teamB}, {m.oversPerInnings ?? 10}‑over match</span>
      </div>
      <ul className="mc-teams">
        {teams.map((team) => {
          const inn = (m.innings || []).find((i) => i.team === team);
          const batting = m.score && !m.score.result && m.score.battingTeam === team;
          return (
            <li key={team} className={batting ? 'batting' : ''}>
              <TeamBadge team={team} size={featured ? 40 : 26} />
              <span className="mc-team">{team}</span>
              <span className="mc-score">{inn ? <>{inn.runs}/{inn.wickets} <small>({inn.overs})</small></> : <span className="yet">Yet to bat</span>}</span>
            </li>
          );
        })}
      </ul>
      <p className={`mc-status ${st.cls}`}>{st.text}</p>
      {featured && p && (
        <div className="mc-players">
          <p>{p.batters.map((b) => <span key={b.name}>{b.name} <strong>{b.runs}</strong> ({b.balls})</span>)}</p>
          {p.bowler && <p className="mc-bowler"><span>{p.bowler.name} <strong>{p.bowler.wickets}-{p.bowler.runs}</strong> ({p.bowler.overs})</span></p>}
        </div>
      )}
      {featured && <span className="btn mc-cta">Open match centre</span>}
    </Link>
  );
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

  const [first, ...rest] = data.matches;
  return (
    <div className="home">
      <section aria-labelledby="matches-title">
        <h1 id="matches-title" className="page-title">Live cricket scores</h1>
        {data.status === 'loading' && <div aria-busy="true" aria-label="Loading matches"><div className="skeleton featured-skel" /></div>}
        {data.status === 'error' && (
          <div className="state error" role="alert">
            <p>Couldn't load matches. {data.error}</p>
            <button className="btn" onClick={() => location.reload()}>Try again</button>
          </div>
        )}
        {data.status === 'ok' && !first && <div className="state empty"><p>No matches right now. Check back soon.</p></div>}
        {first && <MatchCard m={first} featured />}
        {rest.length > 0 && (
          <ul className="match-list">{rest.map((m) => <li key={m.id}><MatchCard m={m} /></li>)}</ul>
        )}
      </section>

      {first && (
        <section aria-labelledby="features-title" className="features">
          <h2 id="features-title" className="sec-title">In the match centre</h2>
          <ul>
            {FEATURES.map((f) => (
              <li key={f.tab}>
                <Link to={`/match/${first.id}#${f.tab}`} className="feature">
                  <h3>{f.title}</h3>
                  <p>{f.text}</p>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

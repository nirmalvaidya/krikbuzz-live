// Match header in the style of a sports app: both teams with scores, a status line,
// the batters at the crease and the current bowler, and the most recent balls.
import { useEffect, useState } from 'react';
import WicketAlerts from './WicketAlerts.jsx';
import { TeamBadge } from '../teams.jsx';

export { shortName } from '../teams.jsx';

const STATUS = {
  connecting: { label: 'Connecting', cls: 'warn' },
  live: { label: 'Live', cls: 'live' },
  reconnecting: { label: 'Reconnecting', cls: 'warn' },
  offline: { label: 'Offline', cls: 'bad' },
  error: { label: 'Connection problem', cls: 'bad' },
};

/** Big moments get a short on-screen call. Replayed balls don't. */
function useEventFlash(event) {
  const [flash, setFlash] = useState(null);
  useEffect(() => {
    if (!event || event.replay) return undefined;
    const kind = event.isWicket ? 'wicket' : event.runsBat === 6 ? 'six' : event.runsBat === 4 ? 'four' : null;
    if (!kind) return undefined;
    setFlash({ kind, seq: event.seq, text: { wicket: 'Wicket!', six: 'Six!', four: 'Four!' }[kind] });
    const t = setTimeout(() => setFlash(null), 1800);
    return () => clearTimeout(t);
  }, [event]);
  return flash;
}

export default function Scoreboard({ state }) {
  const { score, match, feed, status, stale, scorecard } = state;
  const st = STATUS[status] || STATUS.connecting;
  const flash = useEventFlash(state.lastEvent);
  const innings = scorecard?.innings || [];
  const overs = scorecard?.oversPerInnings ?? 10;
  const ballsLeft = Math.max(0, overs * 6 - (score?.legalBalls ?? 0));

  // One row per team, in batting order; the live innings uses the live score (freshest).
  const order = innings.length ? innings.map((i) => i.battingTeam) : [score?.battingTeam].filter(Boolean);
  const teams = [...new Set([...order, match?.teamA, match?.teamB].filter(Boolean))];
  const rowFor = (team) => {
    if (score && score.battingTeam === team && !score.result) {
      return { text: `${score.runs}/${score.wickets}`, overs: `(${score.overs})`, batting: true };
    }
    const inn = innings.find((i) => i.battingTeam === team);
    if (!inn) return { text: 'Yet to bat', yet: true };
    return { text: `${inn.runs}/${inn.wickets}`, overs: `(${inn.overs})` };
  };

  // Batters at the crease and the current bowler, from the full scorecard.
  const cur = innings[innings.length - 1];
  const sameInnings = cur && score && cur.innings === score.innings && !score.result;
  const batters = sameInnings ? cur.atCrease.map((n) => cur.batting.find((b) => b.name === n)).filter(Boolean) : [];
  const bowler = sameInnings && cur.currentBowler ? cur.bowling.find((b) => b.name === cur.currentBowler) : null;

  // Recent balls of this innings, oldest first, with a divider between overs.
  const latest = feed[0];
  const recent = latest ? feed.filter((b) => b.game === latest.game && b.innings === latest.innings).slice(0, 12).reverse() : [];

  let statusLine = null;
  if (score?.result) statusLine = <p className="mh-status won">{score.result}</p>;
  else if (score?.runsNeeded !== null && score?.runsNeeded !== undefined) {
    statusLine = <p className="mh-status">{score.battingTeam} need {score.runsNeeded} {score.runsNeeded === 1 ? 'run' : 'runs'} in {ballsLeft} balls</p>;
  } else if (score) statusLine = <p className="mh-status calm">{score.battingTeam} are batting first</p>;

  return (
    <section className={`match-header ${flash ? `flash-${flash.kind}` : ''}`} aria-labelledby="score-title">
      <div className="mh-top">
        <h1 id="score-title" className="mh-title">{match?.teamA} vs {match?.teamB}<span className="mh-format">{overs}‑over match</span></h1>
        <span className={`conn ${st.cls}`} role="status">{st.cls === 'live' && <span className="pulse" aria-hidden="true" />}{st.label}</span>
      </div>


      <ul className="mh-teams" aria-label="Scores">
        {teams.map((team) => {
          const r = rowFor(team);
          return (
            <li key={team} className={r.batting ? 'batting' : ''}>
              <TeamBadge team={team} />
              <span className="mh-team">{team}</span>
              {/* Keys include the team and a prefix so they never collide (see the score-bug fix). */}
              <span className={`mh-score ${r.yet ? 'yet' : ''}`}>
                <span key={`s-${team}-${r.text}`} className={r.batting ? 'bump' : ''}>{r.text}</span>
                {r.overs && <small> {r.overs}</small>}
              </span>
            </li>
          );
        })}
      </ul>

      <div className="mh-statusrow">
        {statusLine}
        {flash && <span key={flash.seq} className={`mh-flash ${flash.kind}`} aria-hidden="true">{flash.text}</span>}
      </div>

      {score && !score.result && (
        <dl className="mh-rates">
          <div><dt>CRR</dt><dd>{score.runRate.toFixed(2)}</dd></div>
          {score.target && <div><dt>Target</dt><dd>{score.target}</dd></div>}
          {score.requiredRunRate !== null && <div><dt>REQ</dt><dd>{score.requiredRunRate.toFixed(2)}</dd></div>}
        </dl>
      )}

      {(batters.length > 0 || bowler) && (
        <div className="mh-tables">
          <table>
            <caption className="sr-only">Batters at the crease</caption>
            <thead><tr><th scope="col">Batter</th><th scope="col">R</th><th scope="col">B</th><th scope="col">4s</th><th scope="col">6s</th><th scope="col">SR</th></tr></thead>
            <tbody>
              {batters.map((b) => (
                <tr key={b.name}><th scope="row">{b.name}</th><td><strong>{b.runs}</strong></td><td>{b.balls}</td><td>{b.fours}</td><td>{b.sixes}</td><td>{b.strikeRate.toFixed(1)}</td></tr>
              ))}
            </tbody>
          </table>
          {bowler && (
            <table>
              <caption className="sr-only">Current bowler</caption>
              <thead><tr><th scope="col">Bowler</th><th scope="col">O</th><th scope="col">R</th><th scope="col">W</th><th scope="col">Econ</th></tr></thead>
              <tbody><tr><th scope="row">{bowler.name}</th><td>{bowler.overs}</td><td>{bowler.runs}</td><td><strong>{bowler.wickets}</strong></td><td>{bowler.economy.toFixed(2)}</td></tr></tbody>
            </table>
          )}
        </div>
      )}

      {recent.length > 0 && (
        <div className="mh-recent">
          <span className="mh-recent-label">Recent</span>
          <ol aria-label="Recent balls, oldest first">
            {recent.map((b, i) => (
              <li key={b.seq} className={i > 0 && recent[i - 1].over !== b.over ? 'new-over' : ''}>
                <span className={chipClass(b)}>{chip(b)}</span>
              </li>
            ))}
          </ol>
        </div>
      )}

      {stale && <p className="mh-stale">You're offline. This is the last score we received.</p>}
      <WicketAlerts matchId={match?.id} />
    </section>
  );
}

export function chip(b) {
  if (b.isWicket) return 'W';
  if (b.extraType === 'wd') return 'wd';
  if (b.extraType === 'nb') return `nb${b.runsBat ? '+' + b.runsBat : ''}`;
  if (b.extraType === 'lb' || b.extraType === 'b') return `${b.extras}${b.extraType}`;
  return String(b.runsBat);
}
export function chipClass(b) {
  if (b.isWicket) return 'chip w';
  if (b.runsBat === 6) return 'chip six';
  if (b.runsBat === 4) return 'chip four';
  if (b.extraType) return 'chip x';
  return b.runsBat === 0 ? 'chip dot' : 'chip';
}

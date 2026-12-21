import WicketAlerts from './WicketAlerts.jsx';

const STATUS = {
  connecting: { label: 'Connecting…', cls: 'warn' },
  live: { label: 'Live', cls: 'live' },
  reconnecting: { label: 'Reconnecting… you won\u2019t miss a ball', cls: 'warn' },
  offline: { label: 'Offline: showing last known score', cls: 'bad' },
  error: { label: 'Connection problem', cls: 'bad' },
};

export default function Scoreboard({ state }) {
  const { score, match, feed, status, stale } = state;
  const st = STATUS[status] || STATUS.connecting;
  // The over of the latest delivery (stays visible after the 6th ball until the next over starts).
  const latest = feed[0];
  const thisOver = latest ? feed.filter((b) => b.game === latest.game && b.innings === latest.innings && b.over === latest.over).reverse() : [];

  return (
    <section className="scoreboard" aria-labelledby="score-title">
      <div className="sb-top">
        <h1 id="score-title" className="sb-title">{match?.teamA} <span className="vs">vs</span> {match?.teamB}</h1>
        <span className={`conn ${st.cls}`} role="status">{st.cls === 'live' && <span className="pulse" aria-hidden="true" />}{st.label}</span>
      </div>
      {score ? (
        <>
          <div className="sb-main">
            <div className="sb-team">{score.battingTeam}</div>
            <div className="sb-score" aria-label={`${score.runs} runs for ${score.wickets} wickets in ${score.overs} overs`}>
              <span className="runs">{score.runs}</span><span className="slash">/</span><span className="wkts">{score.wickets}</span>
              <span className="overs">({score.overs})</span>
            </div>
          </div>
          <dl className="sb-stats">
            <div><dt>Run rate</dt><dd>{score.runRate.toFixed(2)}</dd></div>
            {score.target && !score.result && <div><dt>Target</dt><dd>{score.target}</dd></div>}
            {score.requiredRunRate !== null && !score.result && <div><dt>Req. rate</dt><dd>{score.requiredRunRate.toFixed(2)}</dd></div>}
            <div><dt>Innings</dt><dd>{score.innings} · game {state.game}</dd></div>
          </dl>
          {score.result ? <p className="sb-need result">{score.result}</p>
            : score.runsNeeded !== null ? <p className="sb-need">Need <strong>{score.runsNeeded}</strong> from {Math.max(0, (state.scorecard?.oversPerInnings ?? 0) * 6 - score.legalBalls)} balls</p> : null}
          {thisOver.length > 0 && (
            <div className="this-over" aria-label="This over">
              <span className="muted small">This over</span>
              <ol>{thisOver.map((b) => <li key={b.seq} className={chipClass(b)}>{chip(b)}</li>)}</ol>
            </div>
          )}
        </>
      ) : <p className="muted">Waiting for the first ball…</p>}
      {stale && <p className="small muted">You're offline. This is the last scorecard we saw.</p>}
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

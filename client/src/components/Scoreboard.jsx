import { useEffect, useRef, useState } from 'react';
import WicketAlerts from './WicketAlerts.jsx';

/** Big moments get a short on-screen call, like a broadcast graphic. Replayed balls don't. */
function useEventFlash(event) {
  const [flash, setFlash] = useState(null);
  useEffect(() => {
    if (!event || event.replay) return undefined;
    const kind = event.isWicket ? 'wicket' : event.runsBat === 6 ? 'six' : event.runsBat === 4 ? 'four' : null;
    if (!kind) return undefined;
    setFlash({ kind, seq: event.seq, text: { wicket: 'Wicket', six: 'Six', four: 'Four' }[kind] });
    const t = setTimeout(() => setFlash(null), 1800);
    return () => clearTimeout(t);
  }, [event]);
  return flash;
}

const STATUS = {
  connecting: { label: 'Connecting', cls: 'warn' },
  live: { label: 'Live', cls: 'live' },
  reconnecting: { label: 'Reconnecting, you won\u2019t miss a ball', cls: 'warn' },
  offline: { label: 'Offline', cls: 'bad' },
  error: { label: 'Connection problem', cls: 'bad' },
};

/** "Mumbai Monsoons" -> "MUM" */
export const shortName = (team = '') => team.slice(0, 3).toUpperCase();

export default function Scoreboard({ state }) {
  const { score, match, feed, status, stale, scorecard } = state;
  const st = STATUS[status] || STATUS.connecting;
  // The over of the latest delivery (stays visible after the 6th ball until the next over starts).
  const latest = feed[0];
  const thisOver = latest ? feed.filter((b) => b.game === latest.game && b.innings === latest.innings && b.over === latest.over).reverse() : [];

  // Batters at the crease and the current bowler come from the full scorecard.
  const inn = scorecard?.innings?.[scorecard.innings.length - 1];
  const sameInnings = inn && score && inn.innings === score.innings;
  const batters = sameInnings ? inn.atCrease.map((n) => inn.batting.find((b) => b.name === n)).filter(Boolean) : [];
  const bowler = sameInnings && inn.currentBowler ? inn.bowling.find((b) => b.name === inn.currentBowler) : null;
  const ballsLeft = Math.max(0, (scorecard?.oversPerInnings ?? 0) * 6 - (score?.legalBalls ?? 0));
  const flash = useEventFlash(state.lastEvent);
  // Re-key the numbers when they change so the "bump" animation replays on every run / wicket.
  const prev = useRef(null);
  const runsKey = score ? `${score.innings}-${score.runs}` : 'none';
  const wktsKey = score ? `${score.innings}-${score.wickets}` : 'none';
  const first = prev.current === null;
  useEffect(() => { prev.current = runsKey; }, [runsKey]);

  return (
    <section className={`scorebug ${flash ? `flash-${flash.kind}` : ''}`} aria-labelledby="score-title">
      {flash && <div key={flash.seq} className={`sb-flash ${flash.kind}`} aria-hidden="true">{flash.text}</div>}
      <div className="sb-head">
        <h1 id="score-title" className="sb-fixture">{match?.teamA} <span>v</span> {match?.teamB}</h1>
        <span className={`conn ${st.cls}`} role="status">
          {st.cls === 'live' && <span className="pulse" aria-hidden="true" />}{st.label}
        </span>
      </div>

      {score ? (
        <>
          <div className="sb-main">
            <div className="sb-side">
              <span className="sb-abbr" aria-hidden="true">{shortName(score.battingTeam)}</span>
              <span className="sb-team">{score.battingTeam}</span>
            </div>
            <p className="sb-score" aria-label={`${score.runs} runs for ${score.wickets} wickets in ${score.overs} overs`}>
              <span key={runsKey} className={`runs ${first ? '' : 'bump'}`}>{score.runs}</span><span className="sep">/</span><span key={wktsKey} className={`wkts ${first ? '' : 'bump'}`}>{score.wickets}</span>
              <span className="ov">{score.overs} ov</span>
            </p>
          </div>

          <p className="sb-situation">
            {score.result ? score.result
              : score.runsNeeded !== null ? <>Need <strong>{score.runsNeeded}</strong> from <strong>{ballsLeft}</strong> balls</>
                : <>Innings {score.innings} of game {state.game}</>}
          </p>

          <dl className="sb-rates">
            <div><dt>Run rate</dt><dd>{score.runRate.toFixed(2)}</dd></div>
            {score.target && !score.result && <div><dt>Target</dt><dd>{score.target}</dd></div>}
            {score.requiredRunRate !== null && !score.result && <div><dt>Required</dt><dd>{score.requiredRunRate.toFixed(2)}</dd></div>}
          </dl>

          {(batters.length > 0 || bowler) && !score.result && (
            <div className="sb-players">
              <ul aria-label="At the crease">
                {batters.map((b) => (
                  <li key={b.name}><span className="p-name">{b.name}</span><span className="p-fig">{b.runs} <small>({b.balls})</small></span></li>
                ))}
              </ul>
              {bowler && (
                <p className="sb-bowler" aria-label="Bowling">
                  <span className="p-name">{bowler.name}</span>
                  <span className="p-fig">{bowler.wickets}-{bowler.runs} <small>({bowler.overs})</small></span>
                </p>
              )}
            </div>
          )}

          {thisOver.length > 0 && (
            <div className="this-over">
              <span className="to-label">Over {latest.over}</span>
              <ol aria-label={`Over ${latest.over} so far`}>{thisOver.map((b) => <li key={b.seq} className={chipClass(b)}>{chip(b)}</li>)}</ol>
            </div>
          )}
        </>
      ) : <p className="sb-situation">Waiting for the first ball</p>}
      {stale && <p className="sb-stale">You're offline. This is the last score we received.</p>}
      <WicketAlerts matchId={match?.id} />
    </section>
  );
}

export function chip(b) {
  if (b.isWicket) return 'W';
  if (b.extraType === 'wd') return 'wd';
  if (b.extraType === 'nb') return `nb${b.runsBat ? '+' + b.runsBat : ''}`;
  if (b.extraType === 'lb' || b.extraType === 'b') return `${b.extras}${b.extraType}`;
  return b.runsBat === 0 ? '•' : String(b.runsBat);
}
export function chipClass(b) {
  if (b.isWicket) return 'chip w';
  if (b.runsBat === 6) return 'chip six';
  if (b.runsBat === 4) return 'chip four';
  if (b.extraType) return 'chip x';
  return b.runsBat === 0 ? 'chip dot' : 'chip';
}

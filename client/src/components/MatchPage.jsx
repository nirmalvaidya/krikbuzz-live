import { useEffect, useRef, useState } from 'react';
import { useMatch } from '../useMatch.js';
import { useAuth } from '../App.jsx';
import Scoreboard from './Scoreboard.jsx';
import Feed from './Feed.jsx';
import Scorecard from './Scorecard.jsx';
import Predict from './Predict.jsx';
import Chat from './Chat.jsx';
import Ask from './Ask.jsx';
import Leaderboard from './Leaderboard.jsx';
import AdminPanel from './AdminPanel.jsx';

/** True on wide screens, where chat gets its own column instead of a tab. */
function useWide(query = '(min-width: 1024px)') {
  const [wide, setWide] = useState(() => window.matchMedia?.(query).matches ?? false);
  useEffect(() => {
    const mq = window.matchMedia?.(query);
    if (!mq) return undefined;
    const on = (e) => setWide(e.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return wide;
}

const ALL_TABS = [
  { id: 'live', label: 'Commentary' },
  { id: 'card', label: 'Scorecard' },
  { id: 'predict', label: 'Predict' },
  { id: 'chat', label: 'Chat' },
  { id: 'ask', label: 'Ask' },
  { id: 'board', label: 'Leaders' },
];

export default function MatchPage({ matchId }) {
  const { state, refreshScorecard, refreshLeaderboard } = useMatch(matchId);
  const { user } = useAuth();
  const wide = useWide();
  const TABS = wide ? ALL_TABS.filter((t) => t.id !== 'chat') : ALL_TABS;
  const [tab, setTab] = useState(() => (location.hash.slice(1) && ALL_TABS.some((t) => t.id === location.hash.slice(1)) ? location.hash.slice(1) : 'live'));
  // Chat tab disappears on wide screens (it's in the side column): fall back to Live.
  useEffect(() => { if (wide && tab === 'chat') setTab('live'); }, [wide, tab]);
  const tabRefs = useRef({});

  useEffect(() => { history.replaceState(null, '', `#${tab}`); }, [tab]);

  // Keep the full scorecard fresh while it's on screen (balls carry only the compact score).
  useEffect(() => {
    if (tab !== 'card' && tab !== 'live') return;
    refreshScorecard();
  }, [tab, state.lastSeq, refreshScorecard]);
  useEffect(() => { if (tab === 'board') refreshLeaderboard(); }, [tab, refreshLeaderboard, user]);

  if (state.status === 'loading') return <LoadingMatch />;
  if (state.status === 'error' && !state.match) {
    return <div className="state error" role="alert"><p>{state.error}</p><button className="btn" onClick={() => location.reload()}>Try again</button></div>;
  }

  // Roving tabindex + arrow keys (WAI-ARIA tabs pattern).
  const onKey = (e) => {
    const i = TABS.findIndex((t) => t.id === tab);
    let j = null;
    if (e.key === 'ArrowRight') j = (i + 1) % TABS.length;
    if (e.key === 'ArrowLeft') j = (i - 1 + TABS.length) % TABS.length;
    if (e.key === 'Home') j = 0;
    if (e.key === 'End') j = TABS.length - 1;
    if (j !== null) { e.preventDefault(); setTab(TABS[j].id); tabRefs.current[TABS[j].id]?.focus(); }
  };

  return (
    <div className="match">
      <div className="match-main">
      <Scoreboard state={state} />
      <Announcer event={state.lastEvent} score={state.score} />
      <div role="tablist" aria-label="Match sections" className="tabs" onKeyDown={onKey}>
        {TABS.map((t) => (
          <button key={t.id} role="tab" id={`tab-${t.id}`} aria-controls={`panel-${t.id}`} aria-selected={tab === t.id}
            tabIndex={tab === t.id ? 0 : -1} ref={(el) => { tabRefs.current[t.id] = el; }} onClick={() => setTab(t.id)}>
            {t.label}
            {t.id === 'chat' && state.chat.length > 0 && tab !== 'chat' && <span className="dot" aria-hidden="true" />}
          </button>
        ))}
      </div>
      <section role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="panel" tabIndex={0}>
        {tab === 'live' && (
          <>
            {user?.role === 'admin' && <AdminPanel matchId={matchId} />}
            <Summaries summaries={state.summaries} game={state.game} />
            <Feed state={state} />
          </>
        )}
        {tab === 'card' && <Scorecard card={state.scorecard} />}
        {tab === 'predict' && <Predict matchId={matchId} state={state} />}
        {tab === 'chat' && <Chat matchId={matchId} messages={state.chat} />}
        {tab === 'ask' && <Ask matchId={matchId} />}
        {tab === 'board' && <Leaderboard data={state.leaderboard} />}
      </section>
      </div>
      {wide && (
        <aside className="match-side" aria-labelledby="side-chat-title">
          <h2 id="side-chat-title" className="side-title">Fan chat</h2>
          <Chat matchId={matchId} messages={state.chat} />
        </aside>
      )}
    </div>
  );
}

/** Scoreboard-shaped placeholder. After a few seconds, explain the wait (free hosting wakes up slowly). */
function LoadingMatch() {
  const [slow, setSlow] = useState(false);
  useEffect(() => { const t = setTimeout(() => setSlow(true), 2500); return () => clearTimeout(t); }, []);
  return (
    <div className="loading-match" aria-busy="true">
      <div className="scorebug sb-loading">
        <div className="sb-head"><span className="bar w40" /><span className="bar w12" /></div>
        <div className="sb-main"><span className="bar w20 tall" /><span className="loading-ball" aria-hidden="true" /></div>
        <span className="bar w30" />
      </div>
      <p className="loading-note" role="status">{slow ? 'Waking up the match server. This can take a few seconds after a quiet spell.' : 'Loading the match'}</p>
      <div className="skeleton tall" /><div className="skeleton tall" />
    </div>
  );
}

/** Announces only notable moments to screen readers (every ball every 2.5 s would be noise). */
function Announcer({ event, score }) {
  const [msg, setMsg] = useState('');
  useEffect(() => {
    if (!event) return;
    const s = score ? `${score.battingTeam} ${score.runs} for ${score.wickets}, ${score.overs} overs.` : '';
    if (event.isWicket) setMsg(`Wicket! ${event.dismissed} out, ${event.wicketKind}. ${s}`);
    else if (event.runsBat === 6) setMsg(`Six by ${event.batter}. ${s}`);
    else if (event.runsBat === 4) setMsg(`Four by ${event.batter}. ${s}`);
  }, [event, score]);
  return <div className="sr-only" aria-live="polite" aria-atomic="true">{msg}</div>;
}

function Summaries({ summaries, game }) {
  if (!summaries?.length) return null;
  const s = summaries[0];
  return (
    <article className="card summary" aria-labelledby="sum-title">
      <h2 id="sum-title">{s.innings === 1 ? 'First' : 'Second'} innings summary{s.game !== game ? ' (previous match)' : ''}
        <span className={`src ${s.source}`}>{s.source === 'ai' ? 'AI, fact-checked' : 'From the scorecard'}</span></h2>
      <p>{s.summary}</p>
      <ol className="highlights">{(s.highlights || []).map((h, i) => <li key={i}>{h}</li>)}</ol>
    </article>
  );
}

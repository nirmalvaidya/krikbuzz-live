// All live state for one match: initial REST load, WebSocket stream, reconnect + catch-up.
//
// Reconnect protocol (client side):
//   - We remember lastSeq (the highest ball seq applied), also in localStorage.
//   - On reconnect we open /ws?matchId=..&since=lastSeq; the server replays every missed
//     ball in order before live ones.
//   - Every ball is applied only if seq === lastSeq + 1. A duplicate (seq <= lastSeq) is
//     ignored; a gap (seq > lastSeq + 1, should never happen) triggers a REST catch-up.
import { useCallback, useEffect, useReducer, useRef } from 'react';
import { api, wsUrl } from './api.js';

const FEED_LIMIT = 150;
const lsKey = (id) => `kb.card.${id}`;

const initial = {
  status: 'loading', // loading | live | reconnecting | offline | error
  error: null,
  match: null,
  game: null,
  score: null,
  scorecard: null,
  predictionOpen: null,
  feed: [], // newest first
  commentary: {}, // seq -> { text, source }
  chat: [],
  leaderboard: { leaderboard: [], players: 0, me: null },
  summaries: [],
  lastSeq: 0,
  lastEvent: null, // for screen-reader announcements
  lastOverScored: null,
  stale: false,
};

function applyBall(state, b) {
  if (b.seq <= state.lastSeq) return state; // duplicate (replay overlap): ignore
  const feed = [b, ...state.feed].slice(0, FEED_LIMIT);
  const commentary = b.commentary ? { ...state.commentary, [b.seq]: { text: b.commentary, source: b.commentarySource } } : state.commentary;
  const newGame = state.game !== null && b.game !== state.game;
  return {
    ...state,
    feed,
    commentary,
    lastSeq: b.seq,
    game: b.game,
    score: b.score ?? state.score,
    predictionOpen: b.predictionOpen !== undefined ? b.predictionOpen : state.predictionOpen,
    lastEvent: !b.replay && (b.isWicket || b.runsBat >= 4 || newGame) ? b : state.lastEvent,
  };
}

function reducer(state, a) {
  switch (a.type) {
    case 'loaded': return { ...state, ...a.payload, status: state.status === 'loading' ? 'connecting' : state.status, error: null };
    case 'status': return { ...state, status: a.status };
    case 'error': return { ...state, status: 'error', error: a.error };
    case 'balls': return a.balls.reduce(applyBall, state);
    case 'ball': return applyBall(state, a.ball);
    case 'commentary': return { ...state, commentary: { ...state.commentary, [a.seq]: { text: a.text, source: a.source } } };
    case 'chat':
      if (state.chat.some((m) => m.id === a.message.id)) return state;
      return { ...state, chat: [...state.chat, a.message].slice(-200) };
    case 'leaderboard': return { ...state, leaderboard: { ...state.leaderboard, ...a.data } };
    case 'summary': return { ...state, summaries: [a.summary, ...state.summaries.filter((s) => !(s.game === a.summary.game && s.innings === a.summary.innings))].slice(0, 4) };
    case 'chatList': return { ...state, chat: a.messages };
    case 'summaries': return { ...state, summaries: a.summaries };
    case 'scorecard': return { ...state, scorecard: a.scorecard, game: a.game ?? state.game };
    case 'overScored': return { ...state, lastOverScored: a.data };
    default: return state;
  }
}

export function useMatch(matchId) {
  const [state, dispatch] = useReducer(reducer, initial);
  const lastSeqRef = useRef(0);
  const wsRef = useRef(null);
  const retryRef = useRef(0);
  const timerRef = useRef(null);
  const aliveRef = useRef(true);
  lastSeqRef.current = state.lastSeq;

  const refreshScorecard = useCallback(async () => {
    try {
      const d = await api(`/api/matches/${matchId}`);
      dispatch({ type: 'scorecard', scorecard: d.scorecard, game: d.game });
      try { localStorage.setItem(lsKey(matchId), JSON.stringify(d)); } catch { /* ignore */ }
    } catch { /* keep the last one */ }
  }, [matchId]);

  const refreshLeaderboard = useCallback(async () => {
    try { dispatch({ type: 'leaderboard', data: await api(`/api/matches/${matchId}/leaderboard`) }); } catch { /* ignore */ }
  }, [matchId]);

  // Catch up over REST (used on a detected gap).
  const catchUp = useCallback(async () => {
    const d = await api(`/api/matches/${matchId}/balls?since=${lastSeqRef.current}`);
    dispatch({ type: 'balls', balls: d.balls });
  }, [matchId]);

  const connect = useCallback(() => {
    if (!aliveRef.current) return;
    const ws = new WebSocket(wsUrl(matchId, lastSeqRef.current));
    wsRef.current = ws;
    ws.onmessage = (ev) => {
      let m;
      try { m = JSON.parse(ev.data); } catch { return; }
      switch (m.type) {
        case 'ball':
          if (m.seq > lastSeqRef.current + 1) {
            // Gap: don't apply out of order; fetch everything missing (incl. this ball) over REST.
            catchUp().catch(() => {});
            break;
          }
          dispatch({ type: 'ball', ball: m });
          lastSeqRef.current = Math.max(lastSeqRef.current, m.seq);
          break;
        case 'replay_done': retryRef.current = 0; dispatch({ type: 'status', status: 'live' }); break;
        case 'commentary': dispatch({ type: 'commentary', seq: m.seq, text: m.text, source: m.source }); break;
        case 'chat': dispatch({ type: 'chat', message: m }); break;
        case 'leaderboard': dispatch({ type: 'leaderboard', data: { leaderboard: m.leaderboard, players: m.players } }); refreshLeaderboard(); break;
        case 'summary': dispatch({ type: 'summary', summary: m }); break;
        case 'over_scored': dispatch({ type: 'overScored', data: m }); break;
        case 'error': dispatch({ type: 'error', error: m.message }); break;
        default: break;
      }
    };
    ws.onclose = () => {
      if (!aliveRef.current) return;
      dispatch({ type: 'status', status: navigator.onLine === false ? 'offline' : 'reconnecting' });
      // Exponential backoff with jitter: 0.5s, 1s, 2s, 4s, max 8s.
      const delay = Math.min(8000, 500 * 2 ** retryRef.current) * (0.75 + Math.random() * 0.5);
      retryRef.current += 1;
      clearTimeout(timerRef.current);
      timerRef.current = setTimeout(connect, delay);
    };
    ws.onerror = () => ws.close();
  }, [matchId, catchUp, refreshLeaderboard]);

  useEffect(() => {
    aliveRef.current = true;
    let cancelled = false;
    (async () => {
      try {
        // ONE request paints the first screen: score, scorecard and the latest balls.
        const d = await api(`/api/matches/${matchId}`);
        if (cancelled) return;
        const balls = d.recentBalls || [];
        const from = balls.length ? balls[0].seq - 1 : d.match.lastSeq;
        try { localStorage.setItem(lsKey(matchId), JSON.stringify(d)); } catch { /* ignore */ }
        dispatch({ type: 'loaded', payload: {
          match: d.match, game: d.game, score: d.score, scorecard: d.scorecard, predictionOpen: d.predictionOpen, lastSeq: from,
        } });
        dispatch({ type: 'balls', balls });
        lastSeqRef.current = balls.length ? balls[balls.length - 1].seq : from;
        dispatch({ type: 'status', status: 'connecting' });
        connect(); // the socket replays anything newer than lastSeq

        // Everything else loads in the background; the match is already on screen.
        api(`/api/matches/${matchId}/chat`).then((c) => !cancelled && dispatch({ type: 'chatList', messages: c.messages })).catch(() => {});
        api(`/api/matches/${matchId}/leaderboard`).then((lb) => !cancelled && dispatch({ type: 'leaderboard', data: lb })).catch(() => {});
        api(`/api/matches/${matchId}/summaries`).then((s) => !cancelled && dispatch({ type: 'summaries', summaries: s.summaries })).catch(() => {});
      } catch (err) {
        if (cancelled) return;
        // Offline: show the last scorecard we saw (PWA bonus).
        const cached = (() => { try { return JSON.parse(localStorage.getItem(lsKey(matchId)) || 'null'); } catch { return null; } })();
        if (cached) {
          dispatch({ type: 'loaded', payload: { match: cached.match, game: cached.game, score: cached.score, scorecard: cached.scorecard, stale: true } });
          dispatch({ type: 'status', status: 'offline' });
          const retry = () => { window.removeEventListener('online', retry); location.reload(); };
          window.addEventListener('online', retry);
        } else {
          dispatch({ type: 'error', error: err.status === 404 ? 'This match does not exist.' : err.message });
        }
      }
    })();

    // Going offline: drop the socket (it may linger half-open). Back online: reconnect at once
    // with ?since=lastSeq and the server replays everything missed.
    const onOnline = () => {
      if (wsRef.current?.readyState === WebSocket.OPEN) { dispatch({ type: 'status', status: 'live' }); return; }
      clearTimeout(timerRef.current); retryRef.current = 0; connect();
    };
    const onOffline = () => { dispatch({ type: 'status', status: 'offline' }); wsRef.current?.close(); };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      cancelled = true;
      aliveRef.current = false;
      clearTimeout(timerRef.current);
      wsRef.current?.close();
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [matchId, connect]);

  return { state, refreshScorecard, refreshLeaderboard, dispatch };
}

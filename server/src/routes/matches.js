import { Router } from 'express';
import { ah, HttpError } from '../http.js';
import { optionalAuth, requireAuth, requireRole } from '../auth.js';
import { query } from '../db.js';
import { DEMO_MATCH } from '../cricket/teams.js';
import { liveScore } from '../cricket/engine.js';
import { ballsSince, getMatch, listMatches, scorecard, inningsSummaries } from '../services/matches.js';
import { placePrediction, leaderboard, myPredictions, predictionWindow } from '../services/predictions.js';
import { postMessage, recentMessages } from '../services/chat.js';
import { askMatch } from '../ai/ask.js';
import { createLimiter } from '../services/rateLimit.js';
import { subscribe, unsubscribe, pushEnabled } from '../services/push.js';
import { config } from '../config.js';

const askLimiter = createLimiter({ limit: 10, windowMs: 60_000, prefix: 'ask' });

export function matchesRouter({ bus, sim }) {
  const r = Router();

  // Every /:id route needs an existing match.
  r.param('id', (req, _res, next, id) => {
    getMatch(id).then((m) => {
      if (!m) return next(new HttpError(404, 'MATCH_NOT_FOUND', `No match with id ${id}`));
      req.match = m;
      next();
    }, next);
  });

  r.get('/', ah(async (_req, res) => res.json({ matches: await listMatches() })));

  r.get('/:id', ah(async (req, res) => {
    const m = req.match;
    const [{ game, card, balls }, predictionOpen] = await Promise.all([scorecard(m.id), predictionWindow(m.id)]);
    res.json({
      match: { id: m.id, title: m.title, teamA: m.team_a, teamB: m.team_b, lastSeq: m.last_seq, live: m.sim_running },
      game, score: liveScore(card), scorecard: card, predictionOpen,
      // The latest balls, so the first screen needs a single request.
      recentBalls: (balls || []).slice(-40),
    });
  }));

  r.get('/:id/balls', ah(async (req, res) => {
    const since = Math.max(0, Number.parseInt(req.query.since ?? '0', 10) || 0);
    const limit = Math.min(10_000, Math.max(1, Number.parseInt(req.query.limit ?? '10000', 10) || 10_000));
    const balls = await ballsSince(req.params.id, since, limit);
    res.json({ balls, hasMore: balls.length === limit });
  }));

  r.get('/:id/summaries', ah(async (req, res) => res.json({ summaries: await inningsSummaries(req.params.id) })));

  // ---- predictions ----
  r.post('/:id/predictions', requireAuth, ah(async (req, res) => {
    const { innings, over, bucket } = req.body || {};
    const prediction = await placePrediction({ matchId: req.params.id, userId: req.user.id, innings, over, bucket });
    res.status(201).json({ prediction });
  }));
  r.get('/:id/predictions/me', requireAuth, ah(async (req, res) => {
    res.json({ predictions: await myPredictions(req.params.id, req.user.id), open: await predictionWindow(req.params.id) });
  }));
  r.get('/:id/leaderboard', optionalAuth, ah(async (req, res) => {
    res.json(await leaderboard(req.params.id, req.user?.id ?? null));
  }));

  // ---- chat ----
  r.get('/:id/chat', ah(async (req, res) => res.json({ messages: await recentMessages(req.params.id) })));
  r.post('/:id/chat', requireAuth, ah(async (req, res) => {
    const message = await postMessage({ matchId: req.params.id, user: req.user, text: req.body?.text, bus });
    res.status(201).json({ message });
  }));

  // ---- ask ----
  r.post('/:id/ask', optionalAuth, ah(async (req, res) => {
    const question = req.body?.question;
    if (typeof question !== 'string' || !question.trim()) throw new HttpError(400, 'EMPTY_QUESTION', 'question is required');
    if (question.length > 300) throw new HttpError(400, 'QUESTION_TOO_LONG', 'Max 300 characters');
    const rl = await askLimiter.hit(req.user ? `u${req.user.id}` : `ip${req.ip}`);
    if (!rl.ok) throw new HttpError(429, 'RATE_LIMITED', 'Too many questions, try again in a minute', { retryAfterMs: rl.retryAfterMs });
    res.json(await askMatch(req.params.id, question));
  }));

  // ---- push (bonus) ----
  r.post('/:id/push', optionalAuth, ah(async (req, res) => {
    if (!pushEnabled()) throw new HttpError(503, 'PUSH_DISABLED', 'Push notifications are not configured');
    const ok = await subscribe({ matchId: req.params.id, subscription: req.body?.subscription, userId: req.user?.id });
    if (!ok) throw new HttpError(400, 'INVALID_SUBSCRIPTION', 'Invalid push subscription');
    res.status(201).json({ ok: true });
  }));
  r.delete('/:id/push', ah(async (req, res) => {
    if (req.body?.endpoint) await unsubscribe(req.body.endpoint);
    res.json({ ok: true });
  }));

  return r;
}

/** POST /api/matches/:id/simulate — admin only. Unknown ids create a new simulated match. */
export function simulateRouter({ sim }) {
  const r = Router();
  r.post('/:id/simulate', requireAuth, requireRole('admin'), ah(async (req, res) => {
    const id = req.params.id;
    if (!/^[a-z0-9-]{1,40}$/.test(id)) throw new HttpError(400, 'INVALID_ID', 'Match id must be lowercase letters, digits, dashes');
    const action = req.body?.action || 'start';
    const intervalMs = req.body?.intervalMs === undefined ? undefined : Number(req.body.intervalMs);
    if (intervalMs !== undefined && !(intervalMs >= 300 && intervalMs <= 3000)) {
      throw new HttpError(400, 'INVALID_INTERVAL', 'intervalMs must be 300-3000 (at least one ball every 3 seconds)');
    }

    let match = await getMatch(id);
    if (!match) {
      await query('INSERT INTO matches (id, title, team_a, team_b) VALUES ($1, $2, $3, $4)',
        [id, `${DEMO_MATCH.teamA} vs ${DEMO_MATCH.teamB} (${id})`, DEMO_MATCH.teamA, DEMO_MATCH.teamB]);
      match = await getMatch(id);
    }

    switch (action) {
      case 'start': await sim.start(id, intervalMs); break;
      case 'stop':
        if (id === 'demo') throw new HttpError(409, 'DEMO_ALWAYS_LIVE', 'The demo match cannot be stopped');
        await sim.stop(id); break;
      case 'step': {
        const ball = await sim.step(id);
        return res.json({ ok: true, action, ball });
      }
      case 'new-game': await sim.resetGame(id); break;
      default: throw new HttpError(400, 'INVALID_ACTION', 'action must be start, stop, step or new-game');
    }
    res.json({ ok: true, action, matchId: id, running: action !== 'stop', intervalMs: intervalMs ?? config.simulator.intervalMs, leader: sim.active });
  }));
  return r;
}

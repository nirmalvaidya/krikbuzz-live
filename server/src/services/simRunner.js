import { tx, query } from '../db.js';
import { config } from '../config.js';
import { bowl, initialState } from '../cricket/simulator.js';
import { rowToBall, buildScorecard, liveScore } from '../cricket/engine.js';
import { gameBalls } from './matches.js';
import { isIdle } from '../realtime/activity.js';
import { setLive, clearLive } from './liveCache.js';

/** Advisory-lock key shared by "insert a ball" and "place a prediction" for one match. */
export const matchLockSql = "SELECT pg_advisory_xact_lock(hashtext('match:' || $1))";

/**
 * Next over fans can predict, given the simulator state AFTER the last ball.
 * `startedOver` is true when a delivery of state.overNo has already been bowled.
 */
export function openOverFor(state, startedOver, oversPerInnings) {
  if (!state) return null;
  let innings = state.innings;
  let over = state.overNo + (startedOver ? 1 : 0);
  if (over > oversPerInnings) {
    if (innings === 2) return null;
    innings = 2;
    over = 1;
  }
  return { game: state.game, innings, over };
}

/** Wait until the next tick: the interval minus however long this tick took (never negative). */
export const nextDelay = (intervalMs, elapsedMs) => Math.max(0, intervalMs - elapsedMs);

export class SimRunner {
  /**
   * hooks: onBall(ball, score), onOverComplete(evt), onInningsComplete(evt)
   * All hooks are fire-and-forget: nothing they do can delay the next ball.
   */
  constructor({ bus, hooks = {}, rng = Math.random, connections = () => 0 }) {
    this.connections = connections;
    this.paused = false;
    this.bus = bus;
    this.hooks = hooks;
    this.rng = rng;
    this.timers = new Map(); // matchId -> timeout
    this.intervals = new Map(); // matchId -> ms
    this.cache = new Map(); // matchId -> { game, balls[] } for fast scoreboards
    this.active = false;
  }

  isRunning(matchId) { return this.timers.has(matchId); }

  async start(matchId, intervalMs) {
    if (intervalMs) this.intervals.set(matchId, intervalMs);
    await query('UPDATE matches SET sim_running = true WHERE id = $1', [matchId]);
    if (!this.active || this.timers.has(matchId)) return;
    this.schedule(matchId);
  }

  async stop(matchId) {
    clearTimeout(this.timers.get(matchId));
    this.timers.delete(matchId);
    await query('UPDATE matches SET sim_running = false WHERE id = $1', [matchId]);
  }

  /** Called when this instance becomes leader. */
  async activate() {
    this.active = true;
    const { rows } = await query('SELECT id FROM matches WHERE sim_running = true OR id = $1', ['demo']);
    for (const r of rows) await this.start(r.id);
  }

  /** Called when this instance loses leadership (another instance now bowls). */
  deactivate() {
    this.active = false;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }

  // The interval is measured from the START of each tick, so time spent saving a ball
  // (DB round trips) doesn't push every following ball later.
  schedule(matchId, delay = null) {
    const ms = this.intervals.get(matchId) || config.simulator.intervalMs;
    const t = setTimeout(async () => {
      if (!this.active) return;
      const started = Date.now();
      try {
        const idle = await isIdle(this.connections());
        if (idle !== this.paused) console.log(`[sim] ${idle ? 'idle: pausing' : 'activity: resuming'} ${matchId}`);
        this.paused = idle;
        if (!idle) await this.step(matchId);
      } catch (err) {
        console.error(`[sim] ${matchId} step failed:`, err.message);
      }
      if (this.timers.has(matchId)) this.schedule(matchId, nextDelay(ms, Date.now() - started));
    }, delay ?? ms);
    this.timers.set(matchId, t);
  }

  async resetGame(matchId) {
    await tx(async (c) => {
      await c.query(matchLockSql, [matchId]);
      const { rows } = await c.query('SELECT * FROM matches WHERE id = $1 FOR UPDATE', [matchId]);
      const m = rows[0];
      const g = (m.sim_state?.game ?? 0) + 1;
      await c.query('UPDATE matches SET sim_state = $2 WHERE id = $1', [
        matchId, initialState(m.team_a, m.team_b, config.simulator.oversPerInnings, g),
      ]);
    });
    this.cache.delete(matchId);
    clearLive(matchId);
  }

  /** Bowl exactly one ball: persist it with the next simulator state, then publish. */
  async step(matchId) {
    const overs = config.simulator.oversPerInnings;
    const { ball, events, nextState } = await tx(async (c) => {
      await c.query(matchLockSql, [matchId]);
      const { rows } = await c.query('SELECT * FROM matches WHERE id = $1 FOR UPDATE', [matchId]);
      const m = rows[0];
      if (!m) throw new Error(`match ${matchId} not found`);
      const state = m.sim_state || initialState(m.team_a, m.team_b, overs, 1);
      const { delivery: d, nextState: ns, events: ev } = bowl(state, this.rng, overs);
      const seq = m.last_seq + 1;
      const ins = await c.query(
        `INSERT INTO balls (match_id, seq, game, innings, over_no, ball_in_over, legal, batting_team, bowling_team,
           batter, non_striker, bowler, runs_bat, extras, extra_type, is_wicket, wicket_kind, dismissed, fielder)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) RETURNING *`,
        [matchId, seq, d.game, d.innings, d.over, d.ballInOver, d.legal, d.battingTeam, d.bowlingTeam,
          d.batter, d.nonStriker, d.bowler, d.runsBat, d.extras, d.extraType, d.isWicket, d.wicketKind,
          d.dismissed, d.fielder],
      );
      await c.query('UPDATE matches SET last_seq = $2, sim_state = $3 WHERE id = $1', [matchId, seq, ns]);
      return { ball: rowToBall(ins.rows[0]), events: ev, nextState: ns };
    });

    // Scoreboard from an in-memory copy of this game's balls (reloaded if out of sync).
    let cache = this.cache.get(matchId);
    if (!cache || cache.game !== ball.game || cache.lastSeq !== ball.seq - 1) {
      cache = { game: ball.game, balls: await gameBalls(matchId, ball.game) };
    } else {
      cache.balls.push(ball);
    }
    cache.lastSeq = ball.seq;
    this.cache.set(matchId, cache);
    const card = buildScorecard(cache.balls, { oversPerInnings: overs });
    const score = liveScore(card);
    const startedOver = nextState.game === ball.game && nextState.innings === ball.innings && nextState.overNo === ball.over;
    const predictionOpen = openOverFor(nextState, startedOver, overs);
    setLive(matchId, { game: ball.game, balls: cache.balls, card, predictionOpen, lastSeq: ball.seq });

    // Publish first. Everything else (commentary, scoring, push) happens after and never blocks.
    await this.bus.publish(matchId, { type: 'ball', ...ball, score, predictionOpen, serverTs: Date.now() });

    const safe = (fn, ...a) => Promise.resolve().then(() => fn?.(...a)).catch((e) => console.error('[sim hook]', e.message));
    safe(this.hooks.onBall, matchId, ball, card);
    if (events.overComplete) safe(this.hooks.onOverComplete, matchId, events.overComplete);
    if (events.inningsComplete) safe(this.hooks.onInningsComplete, matchId, events.inningsComplete, card);
    return ball;
  }

  shutdown() { this.deactivate(); }
}

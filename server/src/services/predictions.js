import { tx, query } from '../db.js';
import { config } from '../config.js';
import { BUCKETS, bucketFor as bucketOf, pointsFor } from '../cricket/engine.js';
import { matchLockSql, openOverFor } from './simRunner.js';
import { HttpError } from '../http.js';
import { getLive } from './liveCache.js';

/**
 * Place a prediction. Runs under the same per-match advisory lock as ball inserts, so
 * "has this over started?" and "insert the prediction" happen atomically with respect to
 * the simulator: once the first ball of an over is committed, nobody can predict it.
 */
export async function placePrediction({ matchId, userId, innings, over, bucket }) {
  if (!BUCKETS.includes(bucket)) throw new HttpError(400, 'INVALID_BUCKET', `bucket must be one of ${BUCKETS.join(', ')}`);
  const i = Number(innings);
  const o = Number(over);
  const maxOvers = config.simulator.oversPerInnings;
  if (!Number.isInteger(i) || i < 1 || i > 2) throw new HttpError(400, 'INVALID_INNINGS', 'innings must be 1 or 2');
  if (!Number.isInteger(o) || o < 1 || o > maxOvers) throw new HttpError(400, 'INVALID_OVER', `over must be 1-${maxOvers}`);

  return tx(async (c) => {
    await c.query(matchLockSql, [matchId]);
    const { rows: mrows } = await c.query('SELECT sim_state FROM matches WHERE id = $1', [matchId]);
    if (!mrows[0]) throw new HttpError(404, 'MATCH_NOT_FOUND', 'Match not found');
    const state = mrows[0].sim_state;
    if (!state) throw new HttpError(409, 'MATCH_NOT_STARTED', 'Match has not started');
    const game = state.game;

    // Locked if the innings is already behind us, or any ball of this over (or later) exists.
    if (i < state.innings) throw new HttpError(409, 'PREDICTION_LOCKED', 'That over has already started');
    const { rows: started } = await c.query(
      `SELECT 1 FROM balls WHERE match_id = $1 AND game = $2
         AND (innings > $3 OR (innings = $3 AND over_no >= $4)) LIMIT 1`,
      [matchId, game, i, o],
    );
    if (started.length) throw new HttpError(409, 'PREDICTION_LOCKED', 'That over has already started');

    const ins = await c.query(
      `INSERT INTO predictions (match_id, user_id, game, innings, over_no, bucket)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (match_id, game, innings, over_no, user_id) DO NOTHING
       RETURNING id, game, innings, over_no, bucket, status, points, created_at`,
      [matchId, userId, game, i, o, bucket],
    );
    if (!ins.rows[0]) throw new HttpError(409, 'ALREADY_PREDICTED', 'You already predicted this over');
    return toApi(ins.rows[0]);
  });
}

const toApi = (r) => ({
  id: r.id, game: r.game, innings: r.innings, over: r.over_no, bucket: r.bucket,
  status: r.status, actualRuns: r.actual_runs ?? null, points: r.points, createdAt: r.created_at,
});

/** Score every open prediction for a finished over: 10 right bucket, 3 adjacent, else 0. */
export async function scoreOver(matchId, { game, innings, over }) {
  const { rows } = await query(
    'SELECT COALESCE(SUM(runs_bat + extras), 0)::int AS runs FROM balls WHERE match_id = $1 AND game = $2 AND innings = $3 AND over_no = $4',
    [matchId, game, innings, over],
  );
  const runs = rows[0].runs;
  const { rows: preds } = await query(
    "SELECT id, bucket FROM predictions WHERE match_id = $1 AND game = $2 AND innings = $3 AND over_no = $4 AND status = 'open'",
    [matchId, game, innings, over],
  );
  if (preds.length) {
    // Points come from the single rule in engine.pointsFor(); one UPDATE for all rows.
    const ids = preds.map((p) => p.id);
    const points = preds.map((p) => pointsFor(p.bucket, runs));
    await query(
      `UPDATE predictions p SET status = 'scored', actual_runs = $2, points = v.points
       FROM unnest($1::bigint[], $3::int[]) AS v(id, points)
       WHERE p.id = v.id AND p.status = 'open'`,
      [ids, runs, points],
    );
  }
  return { runs, bucket: bucketOf(runs), scored: preds.length };
}

/** Overs that will never be bowled (innings ended early): void their predictions. */
export async function voidUnbowled(matchId, { game, innings }) {
  await query(
    `UPDATE predictions p SET status = 'void', points = 0
     WHERE p.match_id = $1 AND p.game = $2 AND p.innings = $3 AND p.status = 'open'
       AND NOT EXISTS (SELECT 1 FROM balls b WHERE b.match_id = p.match_id AND b.game = p.game
                       AND b.innings = p.innings AND b.over_no = p.over_no)`,
    [matchId, game, innings],
  );
}

export async function leaderboard(matchId, userId = null, limit = 20) {
  const { rows } = await query(
    `SELECT u.id AS user_id, u.name, SUM(p.points)::int AS points, COUNT(*)::int AS predictions,
            COUNT(*) FILTER (WHERE p.points = 10)::int AS correct,
            RANK() OVER (ORDER BY SUM(p.points) DESC, COUNT(*) FILTER (WHERE p.points = 10) DESC) AS rank
     FROM predictions p JOIN users u ON u.id = p.user_id
     WHERE p.match_id = $1 AND p.status = 'scored'
     GROUP BY u.id, u.name
     ORDER BY rank ASC, u.name ASC`,
    [matchId],
  );
  const map = (r) => ({ rank: Number(r.rank), userId: r.user_id, name: r.name, points: r.points, predictions: r.predictions, correct: r.correct });
  const top = rows.slice(0, limit).map(map);
  const meRow = userId ? rows.find((r) => r.user_id === userId) : null;
  return { leaderboard: top, me: meRow ? map(meRow) : null, players: rows.length };
}

export async function myPredictions(matchId, userId, limit = 20) {
  const { rows } = await query(
    `SELECT id, game, innings, over_no, bucket, status, actual_runs, points, created_at FROM predictions
     WHERE match_id = $1 AND user_id = $2 ORDER BY id DESC LIMIT $3`,
    [matchId, userId, limit],
  );
  return rows.map(toApi);
}

export async function predictionWindow(matchId) {
  const hit = getLive(matchId);
  if (hit) return hit.predictionOpen;
  const { rows } = await query('SELECT sim_state FROM matches WHERE id = $1', [matchId]);
  const state = rows[0]?.sim_state;
  if (!state) return null;
  const { rows: b } = await query(
    'SELECT 1 FROM balls WHERE match_id = $1 AND game = $2 AND innings = $3 AND over_no = $4 LIMIT 1',
    [matchId, state.game, state.innings, state.overNo],
  );
  return openOverFor(state, b.length > 0, config.simulator.oversPerInnings);
}

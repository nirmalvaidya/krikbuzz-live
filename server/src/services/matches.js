import { query } from '../db.js';
import { rowToBall, buildScorecard, liveScore } from '../cricket/engine.js';
import { config } from '../config.js';
import { DEMO_MATCH } from '../cricket/teams.js';
import { getLive } from './liveCache.js';

export async function ensureDemoMatch() {
  await query(
    `INSERT INTO matches (id, title, team_a, team_b) VALUES ($1, $2, $3, $4)
     ON CONFLICT (id) DO NOTHING`,
    [DEMO_MATCH.id, DEMO_MATCH.title, DEMO_MATCH.teamA, DEMO_MATCH.teamB],
  );
}

export async function getMatch(id) {
  const { rows } = await query('SELECT * FROM matches WHERE id = $1', [id]);
  return rows[0] || null;
}

export async function lastSeq(matchId) {
  const { rows } = await query('SELECT last_seq FROM matches WHERE id = $1', [matchId]);
  return rows[0]?.last_seq ?? 0;
}

export async function ballsSince(matchId, since, limit = 10_000) {
  const { rows } = await query(
    'SELECT * FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC LIMIT $3',
    [matchId, since, limit],
  );
  return rows.map(rowToBall);
}

export async function currentGame(matchId) {
  const { rows } = await query('SELECT max(game) AS g FROM balls WHERE match_id = $1', [matchId]);
  return rows[0]?.g ?? null;
}

export async function gameBalls(matchId, game) {
  const { rows } = await query(
    'SELECT * FROM balls WHERE match_id = $1 AND game = $2 ORDER BY seq ASC',
    [matchId, game],
  );
  return rows.map(rowToBall);
}

// Cache keyed by (match, game, last_seq): many fans hitting GET /matches/:id share one
// rebuild, and a new ball changes last_seq, so a cached scorecard is never behind by a ball.
const cardCache = new Map(); // `${matchId}:${game}` -> { seq, value }

export async function scorecard(matchId, game = null) {
  // Fast path: the simulator's in-memory copy (updated on every ball, so never stale).
  const mem = getLive(matchId);
  if (mem && (game === null || game === mem.game)) return { game: mem.game, card: mem.card, balls: mem.balls };
  const seq = await lastSeq(matchId);
  const g = game ?? (await currentGame(matchId));
  if (g === null) return { game: null, card: buildScorecard([], { oversPerInnings: config.simulator.oversPerInnings }), balls: [] };
  const key = `${matchId}:${g}`;
  const hit = cardCache.get(key);
  if (hit && hit.seq === seq) return hit.value;
  const balls = await gameBalls(matchId, g);
  const value = { game: g, card: buildScorecard(balls, { oversPerInnings: config.simulator.oversPerInnings }), balls };
  cardCache.set(key, { seq, value });
  if (cardCache.size > 50) cardCache.delete(cardCache.keys().next().value);
  return value;
}

/** Batters at the crease and the current bowler, for the home page's featured card. */
function playersNow(card) {
  const inn = card.innings[card.innings.length - 1];
  if (!inn || card.result) return null;
  const batters = inn.atCrease.map((n) => inn.batting.find((b) => b.name === n)).filter(Boolean)
    .map(({ name, runs, balls }) => ({ name, runs, balls }));
  const bw = inn.currentBowler ? inn.bowling.find((b) => b.name === inn.currentBowler) : null;
  return { batters, bowler: bw ? { name: bw.name, wickets: bw.wickets, runs: bw.runs, overs: bw.overs } : null };
}

export async function listMatches() {
  const { rows } = await query('SELECT id, title, team_a, team_b, last_seq, sim_running FROM matches ORDER BY created_at ASC');
  const out = [];
  for (const m of rows) {
    const { game, card } = await scorecard(m.id);
    out.push({
      id: m.id, title: m.title, teamA: m.team_a, teamB: m.team_b,
      lastSeq: m.last_seq, live: m.sim_running, game, score: liveScore(card),
      innings: card.innings.map((i) => ({ team: i.battingTeam, runs: i.runs, wickets: i.wickets, overs: i.overs })),
      oversPerInnings: card.oversPerInnings,
      players: playersNow(card),
    });
  }
  return out;
}

export async function inningsSummaries(matchId, limit = 4) {
  const { rows } = await query(
    `SELECT game, innings, summary, highlights, source, created_at FROM innings_summaries
     WHERE match_id = $1 ORDER BY game DESC, innings DESC LIMIT $2`,
    [matchId, limit],
  );
  return rows;
}

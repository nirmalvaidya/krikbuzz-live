// In-memory copy of each running match's current game, kept up to date by the simulator
// on every ball. Reads (scoreboard, prediction window) are served from here with no database
// round trip. Only the simulator's instance has entries; other instances fall back to Postgres.
const live = new Map(); // matchId -> { game, balls, card, predictionOpen, lastSeq }

export const setLive = (matchId, entry) => live.set(matchId, entry);
export const getLive = (matchId) => live.get(matchId) || null;
export const clearLive = (matchId) => live.delete(matchId);

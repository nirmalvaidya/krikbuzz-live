// Optional idle pause (IDLE_PAUSE_MS > 0): when nobody has used the app for that long and no
// fan is connected, the simulator stops bowling so a free-tier database can scale to zero.
// The first real request or WebSocket connection wakes it, and balls resume within one tick.
// /api/health is NOT activity, so an uptime pinger keeps the server warm without keeping the
// match (and the database) busy. With Redis, activity is shared across instances.
import { redis } from './bus.js';
import { config } from '../config.js';

let last = Date.now();
let lastShared = 0;

export function touch() {
  last = Date.now();
  const r = redis();
  if (r && last - lastShared > 5000) {
    lastShared = last;
    r.set('kb:activity', String(last), 'EX', 86_400).catch(() => {});
  }
}

export async function isIdle(localConnections) {
  if (!config.idlePauseMs) return false;
  if (localConnections > 0) { touch(); return false; }
  let latest = last;
  const r = redis();
  if (r) {
    const v = Number(await r.get('kb:activity').catch(() => 0)) || 0;
    latest = Math.max(latest, v);
  }
  return Date.now() - latest > config.idlePauseMs;
}

/** Express middleware: any API call except health/status counts as activity. */
export function activityMiddleware(req, _res, next) {
  if (req.path !== '/api/health' && req.path !== '/api/status') touch();
  next();
}

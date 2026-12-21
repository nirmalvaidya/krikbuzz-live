// Sliding-window rate limiter: "at most `limit` events in any `windowMs` window".
// In-memory for one instance; a Redis sorted set when REDIS_URL is set, so the limit
// holds across instances (a fan can't double their allowance by hitting two servers).
import { redis } from '../realtime/bus.js';

const SLIDING_WINDOW_LUA = `
local k = KEYS[1]
local now, win, lim = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3])
redis.call('ZREMRANGEBYSCORE', k, 0, now - win)
if redis.call('ZCARD', k) >= lim then
  local o = redis.call('ZRANGE', k, 0, 0, 'WITHSCORES')
  return {0, tonumber(o[2])}
end
redis.call('ZADD', k, now, ARGV[4])
redis.call('PEXPIRE', k, win)
return {1, 0}`;

export function createLimiter({ limit, windowMs, prefix }) {
  const mem = new Map(); // key -> number[] timestamps
  let sweeps = 0;

  async function hitMemory(key, now) {
    const arr = (mem.get(key) || []).filter((t) => t > now - windowMs);
    if (arr.length >= limit) {
      mem.set(key, arr);
      return { ok: false, retryAfterMs: arr[0] + windowMs - now };
    }
    arr.push(now);
    mem.set(key, arr);
    if (++sweeps % 1000 === 0) {
      for (const [k, v] of mem) if (!v.length || v[v.length - 1] <= now - windowMs) mem.delete(k);
    }
    return { ok: true };
  }

  async function hitRedis(r, key, now) {
    // One Lua script = atomic check-and-add, so two instances can't both let the 6th message through.
    const [ok, oldest] = await r.eval(SLIDING_WINDOW_LUA, 1, `kb:rl:${prefix}:${key}`,
      now, windowMs, limit, `${now}-${Math.random()}`);
    return ok === 1 ? { ok: true } : { ok: false, retryAfterMs: Math.max(0, Number(oldest) + windowMs - now) };
  }

  return {
    async hit(key, now = Date.now()) {
      const r = redis();
      if (r) {
        try { return await hitRedis(r, key, now); } catch { /* fall back to memory */ }
      }
      return hitMemory(key, now);
    },
    reset() { mem.clear(); },
  };
}

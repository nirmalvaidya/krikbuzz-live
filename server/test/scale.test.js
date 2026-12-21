// G1: two instances behind Redis pub/sub. Skipped unless REDIS_URL_TEST (or a local Redis) is reachable.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import WebSocket from 'ws';
import Redis from 'ioredis';
import { TEST_DB, resetDb, waitFor, sleep, api } from './helpers.js';

const REDIS = process.env.REDIS_URL_TEST || 'redis://localhost:6379/15';
const ENTRY = join(dirname(fileURLToPath(import.meta.url)), '../src/index.js');

async function redisUp() {
  const r = new Redis(REDIS, { lazyConnect: true, maxRetriesPerRequest: 0, retryStrategy: () => null });
  try { await r.connect(); await r.flushdb(); return true; } catch { return false; } finally { r.disconnect(); }
}

function startInstance(port, name) {
  const p = spawn(process.execPath, [ENTRY], {
    env: { ...process.env, DATABASE_URL: TEST_DB, REDIS_URL: REDIS, PORT: String(port), INSTANCE_ID: name,
      SIMULATOR_ENABLED: 'true', SIM_INTERVAL_MS: '400', LLM_PROVIDER: 'none', NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  p.log = '';
  p.stdout.on('data', (d) => { p.log += d; });
  p.stderr.on('data', (d) => { p.log += d; });
  return p;
}

function listen(port) {
  const ws = new WebSocket(`ws://localhost:${port}/ws?matchId=demo`);
  const out = { ws, balls: [], chats: [] };
  ws.on('message', (d) => {
    const m = JSON.parse(d);
    if (m.type === 'ball') out.balls.push(m.seq);
    if (m.type === 'chat') out.chats.push(m.text);
  });
  return out;
}

test('two instances: every fan on either instance gets every ball once; leader failover', { timeout: 60_000 }, async (t) => {
  if (!(await redisUp())) return t.skip('no Redis available');
  await resetDb();
  const a = startInstance(8101, 'A');
  await waitFor(() => /listening/.test(a.log), { timeout: 15_000 });
  const b = startInstance(8102, 'B');
  await waitFor(() => /listening/.test(b.log), { timeout: 15_000 });
  try {
    const ca = listen(8101);
    const cb = listen(8102);
    await sleep(4000);
    assert.ok(ca.balls.length >= 5, `A got ${ca.balls.length}`);
    // Same stream on both instances, no duplicates (only ONE simulator is bowling).
    const common = cb.balls.filter((s) => ca.balls.includes(s));
    assert.ok(common.length >= 5);
    for (const list of [ca.balls, cb.balls]) {
      assert.equal(new Set(list).size, list.length, 'no duplicate seqs');
      assert.ok(list.every((s, i) => i === 0 || s === list[i - 1] + 1), 'consecutive');
    }
    // A chat posted through B reaches a fan on A.
    const su = await api('http://localhost:8102', 'POST', '/api/auth/signup', { body: { email: 'x@scale.dev', password: 'password123', name: 'Scale' } });
    await api('http://localhost:8102', 'POST', '/api/matches/demo/chat', { body: { text: 'cross-instance hello' }, token: su.body.token });
    await waitFor(() => ca.chats.includes('cross-instance hello'));

    // Kill the leader; the other instance must take over and keep bowling from the same seq.
    const leader = /A is simulator leader/.test(a.log) ? a : b;
    const survivorClient = leader === a ? cb : ca;
    leader.kill('SIGKILL');
    const before = survivorClient.balls.at(-1);
    await waitFor(() => survivorClient.balls.at(-1) >= before + 3, { timeout: 25_000 });
    const list = survivorClient.balls;
    assert.equal(new Set(list).size, list.length, 'no duplicates across failover');
    assert.ok(list.every((s, i) => i === 0 || s === list[i - 1] + 1), 'no gap across failover');
    ca.ws.close(); cb.ws.close();
  } finally {
    a.kill('SIGKILL'); b.kill('SIGKILL');
  }
});

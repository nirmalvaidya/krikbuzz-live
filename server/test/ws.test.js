// Realtime: fan-out to many clients, and reconnect replay with no gaps or duplicates.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { boot, waitFor } from './helpers.js';

let ctx;
before(async () => { ctx = await boot(); });
after(async () => { await ctx.shutdown(); });

function client(url) {
  const ws = new WebSocket(url);
  const balls = [];
  const msgs = [];
  ws.on('message', (d) => {
    const m = JSON.parse(d);
    msgs.push(m);
    if (m.type === 'ball') balls.push(m);
  });
  const open = new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  const ready = waitFor(() => msgs.some((m) => m.type === 'replay_done'), { timeout: 10_000 });
  return { ws, balls, msgs, open, ready };
}

const seqs = (c) => c.balls.map((b) => b.seq);
const isConsecutive = (arr, from) => arr.every((s, i) => s === from + i);

test('50 clients all receive every ball, in order, within 1 s', async () => {
  for (let i = 0; i < 5; i++) await ctx.sim.step('demo');
  const clients = Array.from({ length: 50 }, () => client(`${ctx.wsBase}/ws?matchId=demo&since=5`));
  await Promise.all(clients.map((c) => c.ready));
  const sentAt = new Map();
  for (let i = 0; i < 10; i++) {
    const b = await ctx.sim.step('demo');
    sentAt.set(b.seq, Date.now());
  }
  await waitFor(() => clients.every((c) => c.balls.length === 10), { timeout: 5000 });
  let worst = 0;
  for (const c of clients) {
    assert.ok(isConsecutive(seqs(c), 6), `got ${seqs(c)}`);
    for (const b of c.balls) worst = Math.max(worst, b.serverTs ? Date.now() - b.serverTs : 0);
    assert.ok(c.balls.every((b) => b.score && typeof b.score.runs === 'number'));
  }
  assert.ok(worst < 1000, `worst latency ${worst}ms`);
  clients.forEach((c) => c.ws.close());
});

test('reconnect with ?since replays every missed ball, in order, before live ones', async () => {
  const c1 = client(`${ctx.wsBase}/ws?matchId=demo`); // live only
  await c1.ready;
  await ctx.sim.step('demo');
  await waitFor(() => c1.balls.length === 1);
  const lastSeen = c1.balls[0].seq;
  c1.ws.close();

  // Fan is offline for 7 balls.
  for (let i = 0; i < 7; i++) await ctx.sim.step('demo');

  const c2 = client(`${ctx.wsBase}/ws?matchId=demo&since=${lastSeen}`);
  await c2.ready;
  assert.equal(c2.balls.length, 7);
  assert.ok(c2.balls.every((b) => b.replay === true));
  for (let i = 0; i < 3; i++) await ctx.sim.step('demo');
  await waitFor(() => c2.balls.length === 10);
  assert.ok(isConsecutive(seqs(c2), lastSeen + 1), `seqs ${seqs(c2)}`);
  assert.ok(c2.balls.slice(7).every((b) => !b.replay), 'live balls after replay');
  c2.ws.close();
});

test('balls bowled DURING a replay are neither lost nor duplicated', async () => {
  for (let i = 0; i < 300; i++) await ctx.sim.step('demo'); // a big backlog to replay
  const before = (await ctx.sim.step('demo')).seq;
  const c = client(`${ctx.wsBase}/ws?matchId=demo&since=0`);
  await c.open;
  // Bowl while the server is still paging the backlog out.
  const live = [];
  for (let i = 0; i < 20; i++) live.push((await ctx.sim.step('demo')).seq);
  await c.ready;
  await waitFor(() => c.balls.length === before + 20, { timeout: 10_000 });
  const s = seqs(c);
  assert.equal(new Set(s).size, s.length, 'no duplicates');
  assert.ok(isConsecutive(s, 1), 'no gaps, in order');
  c.ws.close();
});

test('commentary arrives separately and never blocks the ball', async () => {
  const c = client(`${ctx.wsBase}/ws?matchId=demo`);
  await c.ready;
  const b = await ctx.sim.step('demo');
  await waitFor(() => c.balls.some((x) => x.seq === b.seq));
  await waitFor(() => c.msgs.some((m) => m.type === 'commentary' && m.seq === b.seq), { timeout: 3000 });
  const iBall = c.msgs.findIndex((m) => m.type === 'ball' && m.seq === b.seq);
  const iComm = c.msgs.findIndex((m) => m.type === 'commentary' && m.seq === b.seq);
  assert.ok(iBall < iComm);
  c.ws.close();
});

test('unknown match closes with an error', async () => {
  const ws = new WebSocket(`${ctx.wsBase}/ws?matchId=nope`);
  const code = await new Promise((res) => ws.on('close', (c) => res(c)));
  assert.equal(code, 4404);
});

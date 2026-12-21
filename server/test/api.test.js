// Contract tests: the exact endpoints and shapes from the problem statement.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, api, signup, waitFor } from './helpers.js';
import { setMockLLM } from '../src/ai/llm.js';

let ctx;
let fan;
let admin;

before(async () => {
  ctx = await boot();
  fan = await signup(ctx.base, 'Fan One');
  admin = (await api(ctx.base, 'POST', '/api/auth/login', { body: { email: 'admin@test.dev', password: 'admin-pass-123' } })).body;
});
after(async () => { await ctx.shutdown(); });

const step = (n = 1) => (async () => { let b; for (let i = 0; i < n; i++) b = await ctx.sim.step('demo'); return b; })();

test('GET /api/health is exactly {status:"ok"}', async () => {
  const r = await api(ctx.base, 'GET', '/api/health');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { status: 'ok' });
});

test('signup + login return {token, user}; bad input and duplicates rejected', async () => {
  assert.ok(fan.token);
  assert.equal(fan.user.role, 'fan');
  assert.equal(fan.user.password_hash, undefined);
  const login = await api(ctx.base, 'POST', '/api/auth/login', { body: { email: fan.email, password: 'password123' } });
  assert.equal(login.status, 200);
  assert.ok(login.body.token);
  assert.equal(login.body.user.email, fan.email);
  assert.equal((await api(ctx.base, 'POST', '/api/auth/login', { body: { email: fan.email, password: 'nope-nope' } })).status, 401);
  assert.equal((await api(ctx.base, 'POST', '/api/auth/signup', { body: { email: fan.email, password: 'password123', name: 'X' } })).status, 409);
  assert.equal((await api(ctx.base, 'POST', '/api/auth/signup', { body: { email: 'bad', password: 'password123', name: 'X' } })).status, 400);
  assert.equal((await api(ctx.base, 'POST', '/api/auth/signup', { body: { email: 'x@y.dev', password: 'short', name: 'X' } })).status, 400);
});

test('signup cannot self-assign admin', async () => {
  const r = await api(ctx.base, 'POST', '/api/auth/signup', { body: { email: 'sneaky@test.dev', password: 'password123', name: 'S', role: 'admin' } });
  assert.equal(r.status, 201);
  assert.equal(r.body.user.role, 'fan');
});

test('roles enforced on the server: simulate is admin only', async () => {
  assert.equal((await api(ctx.base, 'POST', '/api/matches/demo/simulate', { body: {} })).status, 401);
  assert.equal((await api(ctx.base, 'POST', '/api/matches/demo/simulate', { body: {}, token: fan.token })).status, 403);
  assert.equal((await api(ctx.base, 'POST', '/api/matches/demo/simulate', { body: {}, token: 'garbage' })).status, 401);
  const ok = await api(ctx.base, 'POST', '/api/matches/demo/simulate', { body: { action: 'step' }, token: admin.token });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.ball.seq, 1);
  assert.equal((await api(ctx.base, 'POST', '/api/matches/demo/simulate', { body: { action: 'stop' }, token: admin.token })).status, 409);
});

test('GET /api/matches and balls?since return every ball after seq, in order', async () => {
  await step(9); // total 10
  const list = await api(ctx.base, 'GET', '/api/matches');
  assert.equal(list.status, 200);
  assert.ok(list.body.matches.some((m) => m.id === 'demo'));
  const all = await api(ctx.base, 'GET', '/api/matches/demo/balls?since=0');
  assert.equal(all.body.balls.length, 10);
  const since = await api(ctx.base, 'GET', '/api/matches/demo/balls?since=4');
  assert.deepEqual(since.body.balls.map((b) => b.seq), [5, 6, 7, 8, 9, 10]);
  assert.equal((await api(ctx.base, 'GET', '/api/matches/nope/balls?since=0')).status, 404);
});

test('scoreboard is derived from balls and correct to the ball', async () => {
  const { body } = await api(ctx.base, 'GET', '/api/matches/demo');
  const { body: { balls } } = await api(ctx.base, 'GET', `/api/matches/demo/balls?since=0`);
  const inGame = balls.filter((b) => b.game === body.game && b.innings === body.score.innings);
  assert.equal(body.score.runs, inGame.reduce((s, b) => s + b.runsBat + b.extras, 0));
  assert.equal(body.score.wickets, inGame.filter((b) => b.isWicket).length);
  assert.equal(body.score.legalBalls, inGame.filter((b) => b.legal).length);
});

test('predictions: open over accepted once, locked when the over starts, scored after it', async () => {
  // Move to a clean over boundary first.
  let open;
  for (;;) {
    open = (await api(ctx.base, 'GET', '/api/matches/demo')).body.predictionOpen;
    const st = (await api(ctx.base, 'GET', '/api/matches/demo')).body;
    const cur = st.score;
    if (open && cur && cur.legalBalls % 6 === 0 && open.innings === cur.innings && open.over === cur.legalBalls / 6 + 1) break;
    await step();
  }
  const fan2 = await signup(ctx.base, 'Fan Two');
  const p = await api(ctx.base, 'POST', '/api/matches/demo/predictions', { body: { innings: open.innings, over: open.over, bucket: '0-5' }, token: fan.token });
  assert.equal(p.status, 201, JSON.stringify(p.body));
  assert.equal(p.body.prediction.bucket, '0-5');
  const p2 = await api(ctx.base, 'POST', '/api/matches/demo/predictions', { body: { innings: open.innings, over: open.over, bucket: '11+' }, token: fan2.token });
  assert.equal(p2.status, 201);
  // Double prediction rejected.
  const dup = await api(ctx.base, 'POST', '/api/matches/demo/predictions', { body: { innings: open.innings, over: open.over, bucket: '6-10' }, token: fan.token });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.error.code, 'ALREADY_PREDICTED');
  // Bad input.
  assert.equal((await api(ctx.base, 'POST', '/api/matches/demo/predictions', { body: { innings: open.innings, over: open.over, bucket: '7' }, token: fan.token })).status, 400);
  assert.equal((await api(ctx.base, 'POST', '/api/matches/demo/predictions', { body: { innings: 1, over: 1, bucket: '0-5' } })).status, 401);

  // First ball of the over -> locked for everyone else.
  await step();
  const fan3 = await signup(ctx.base, 'Late Fan');
  const late = await api(ctx.base, 'POST', '/api/matches/demo/predictions', { body: { innings: open.innings, over: open.over, bucket: '0-5' }, token: fan3.token });
  assert.equal(late.status, 409);
  assert.equal(late.body.error.code, 'PREDICTION_LOCKED');

  // Finish the over; the hook scores it.
  for (;;) {
    const b = await step();
    if (b.innings !== open.innings || b.over !== open.over || b.ballInOver === 6) break;
  }
  const runs = (await api(ctx.base, 'GET', '/api/matches/demo/balls?since=0')).body.balls
    .filter((b) => b.game === open.game && b.innings === open.innings && b.over === open.over)
    .reduce((s, b) => s + b.runsBat + b.extras, 0);
  const expected = (bucket) => {
    const idx = (r) => (r <= 5 ? 0 : r <= 10 ? 1 : 2);
    const d = Math.abs(['0-5', '6-10', '11+'].indexOf(bucket) - idx(runs));
    return d === 0 ? 10 : d === 1 ? 3 : 0;
  };
  const lb = await waitFor(async () => {
    const r = await api(ctx.base, 'GET', '/api/matches/demo/leaderboard', { token: fan.token });
    return r.body.players >= 2 ? r.body : null;
  });
  const mine = lb.leaderboard.find((e) => e.userId === fan.user.id);
  const theirs = lb.leaderboard.find((e) => e.userId === fan2.user.id);
  assert.equal(mine.points, expected('0-5'), `over had ${runs} runs`);
  assert.equal(theirs.points, expected('11+'));
  assert.equal(lb.me.userId, fan.user.id);
  assert.ok(lb.leaderboard[0].points >= lb.leaderboard[lb.leaderboard.length - 1].points, 'sorted');
});

test('concurrent duplicate predictions: exactly one wins', async () => {
  const open = (await api(ctx.base, 'GET', '/api/matches/demo')).body.predictionOpen;
  const u = await signup(ctx.base, 'Racer');
  const results = await Promise.all(Array.from({ length: 10 }, () =>
    api(ctx.base, 'POST', '/api/matches/demo/predictions', { body: { innings: open.innings, over: open.over, bucket: '6-10' }, token: u.token })));
  assert.equal(results.filter((r) => r.status === 201).length, 1);
  assert.equal(results.filter((r) => r.status === 409).length, 9);
});

test('chat: posts, rate limit 5/10s (429), AI moderation blocks abuse (422)', async () => {
  const u = await signup(ctx.base, 'Chatty');
  const ok = await api(ctx.base, 'POST', '/api/matches/demo/chat', { body: { text: 'What a match!' }, token: u.token });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.message.text, 'What a match!');
  assert.equal((await api(ctx.base, 'POST', '/api/matches/demo/chat', { body: { text: 'hi' } })).status, 401);

  // Layer 1 (local list).
  const bad = await api(ctx.base, 'POST', '/api/matches/demo/chat', { body: { text: 'you are a b1tch' }, token: u.token });
  assert.equal(bad.status, 422);
  // Layer 2 (LLM) catches what the word list can't.
  setMockLLM((kind, { user }) => kind === 'moderation'
    ? JSON.stringify({ block: /go back to your country/i.test(user), reason: 'hate' }) : '{}');
  const subtle = await api(ctx.base, 'POST', '/api/matches/demo/chat', { body: { text: 'people like you should go back to your country' }, token: u.token });
  assert.equal(subtle.status, 422);
  assert.equal(subtle.body.error.reason, 'hate');
  setMockLLM(null);

  const u2 = await signup(ctx.base, 'Spammer');
  const codes = [];
  for (let i = 0; i < 7; i++) codes.push((await api(ctx.base, 'POST', '/api/matches/demo/chat', { body: { text: `msg ${i}` }, token: u2.token })).status);
  assert.deepEqual(codes, [201, 201, 201, 201, 201, 429, 429]);

  const hist = await api(ctx.base, 'GET', '/api/matches/demo/chat');
  assert.ok(hist.body.messages.some((m) => m.text === 'What a match!'));
  assert.ok(!hist.body.messages.some((m) => /b1tch|country/.test(m.text)), 'blocked messages never shown');
});

test('ask: grounded rule answers, refusals, LLM numbers checked', async () => {
  const top = await api(ctx.base, 'POST', '/api/matches/demo/ask', { body: { question: 'who is the top scorer?' } });
  assert.equal(top.status, 200);
  assert.equal(typeof top.body.answer, 'string');
  const { body: { scorecard } } = await api(ctx.base, 'GET', '/api/matches/demo');
  const best = Math.max(...scorecard.innings.flatMap((i) => i.batting.map((b) => b.runs)));
  assert.match(top.body.answer, new RegExp(`with ${best} off`));

  const career = await api(ctx.base, 'POST', '/api/matches/demo/ask', { body: { question: "What is Arjun Rao's career average?" } });
  assert.equal(career.body.source, 'refusal');
  const fake = await api(ctx.base, 'POST', '/api/matches/demo/ask', { body: { question: 'How many runs did Virat Kohli score?' } });
  assert.equal(fake.body.source, 'refusal');

  // LLM path: an invented number is rejected, a grounded one is accepted.
  setMockLLM((kind) => kind === 'ask' ? JSON.stringify({ answerable: true, answer: 'The partnership is worth 987654 runs.' }) : '{}');
  const invented = await api(ctx.base, 'POST', '/api/matches/demo/ask', { body: { question: 'how good is the partnership?' } });
  assert.equal(invented.body.source, 'refusal');
  assert.doesNotMatch(invented.body.answer, /987654/);
  const total = scorecard.innings[0].runs;
  setMockLLM((kind) => kind === 'ask' ? JSON.stringify({ answerable: true, answer: `They batted with intent, reaching ${total}.` }) : '{}');
  const grounded = await api(ctx.base, 'POST', '/api/matches/demo/ask', { body: { question: 'describe the batting' } });
  assert.equal(grounded.body.source, 'ai');
  setMockLLM((kind) => kind === 'ask' ? JSON.stringify({ answerable: false, answer: '' }) : '{}');
  const unanswerable = await api(ctx.base, 'POST', '/api/matches/demo/ask', { body: { question: 'what shoes is the keeper wearing' } });
  assert.equal(unanswerable.body.source, 'refusal');
  setMockLLM(null);
  assert.equal((await api(ctx.base, 'POST', '/api/matches/demo/ask', { body: {} })).status, 400);
});

test('commentary: every ball gets a line, LLM lines with invented numbers are replaced', async () => {
  ctx.hub.viewers = () => 1; // pretend someone is watching so the LLM path runs
  setMockLLM((kind, { user }) => {
    if (kind !== 'commentary') return '{}';
    const balls = JSON.parse(user);
    return JSON.stringify({ lines: balls.map((b, k) => ({ seq: b.seq, text: k === 0 ? `${b.batter} smashes it 150 metres!` : `${b.bowler} to ${b.batter}, lovely stuff.` })) });
  });
  const first = await step();
  await step(3);
  const last = first.seq + 3;
  const balls = await waitFor(async () => {
    const r = await api(ctx.base, 'GET', `/api/matches/demo/balls?since=${first.seq - 1}`);
    const bs = r.body.balls.filter((b) => b.seq <= last);
    return bs.length === 4 && bs.every((b) => b.commentary) ? bs : null;
  });
  setMockLLM(null);
  assert.ok(balls.every((b) => !/150/.test(b.commentary)), 'invented "150 metres" never stored');
  assert.ok(balls.some((b) => b.commentarySource === 'ai'));
});

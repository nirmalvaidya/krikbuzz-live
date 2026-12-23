import { test } from 'node:test';
import assert from 'node:assert/strict';
import { numbersIn, numbersInData, onlyGroundedNumbers } from '../src/ai/llm.js';
import { localCheck } from '../src/ai/moderation.js';
import { templateLine, ballFacts } from '../src/ai/commentary.js';
import { ruleAnswer } from '../src/ai/ask.js';
import { createLimiter } from '../src/services/rateLimit.js';

test('number guardrail accepts grounded numbers and rejects invented ones', () => {
  const facts = { score: '47/2', overs: '6.3', runRate: 7.23, batting: [{ name: 'A', runs: 31 }] };
  const allowed = numbersInData(facts);
  assert.deepEqual(numbersIn('47/2 after 6.3, RR 7.23'), [47, 2, 6.3, 7.23]);
  assert.ok(onlyGroundedNumbers('A has 31 runs; team 47/2 in 6.3 overs', allowed));
  assert.ok(!onlyGroundedNumbers('A has 32 runs', allowed));
  assert.ok(!onlyGroundedNumbers('A averages 45.5 in his career', allowed));
  assert.ok(onlyGroundedNumbers('No numbers here', allowed));
});

test('local moderation: blocks abuse and obfuscations, allows banter and cricket names', () => {
  for (const bad of ['you are a chutiya', 'f.u.c.k you', 'FUUUUCK', 'b1tch', 'i will kill you', 'what a kutta']) {
    assert.equal(localCheck(bad).allowed, false, bad);
  }
  for (const ok of ['what a shot!', 'Dickwella would have hit that for six', 'terrible over from Pawar', 'bc he played well']) {
    assert.equal(localCheck(ok).allowed, true, ok);
  }
  // Known limitation of substring matching (the "Scunthorpe problem"), documented in ARCHITECTURE.md.
  assert.equal(localCheck('Scunthorpe fan here').allowed, false);
});

test('template commentary only uses the ball\'s own facts', () => {
  const b = { seq: 9, over: 2, ballInOver: 3, bowler: 'Bowl', batter: 'Bat', runsBat: 6, extras: 0, extraType: null, isWicket: false };
  const f = ballFacts(b, { runs: 20, wickets: 1 });
  const line = templateLine(f);
  assert.match(line, /Bat/);
  assert.ok(onlyGroundedNumbers(line, numbersInData(f)));
});

test('ask rules: unknown players are refused, never guessed', () => {
  const facts = {
    game: 1, result: null, target: null, runsNeeded: null, ballsLeft: null, requiredRunRate: null, currentBowler: 'Z',
    innings: [{ innings: 1, battingTeam: 'Mumbai Monsoons', bowlingTeam: 'Chennai Cyclones', score: '10/1', runs: 10, wickets: 1, overs: '1.2', runRate: 7.5,
      extras: 0, fours: 1, sixes: 0, fallOfWickets: [], atCrease: ['Arjun Rao', 'Rohan Desai'],
      batting: [{ name: 'Arjun Rao', runs: 8, balls: 5, fours: 1, sixes: 0, strikeRate: 160, howOut: 'not out' }],
      bowling: [{ name: 'Lokesh Natarajan', overs: '1.2', runs: 10, wickets: 1, economy: 7.5 }] }],
  };
  assert.match(ruleAnswer('How many runs did Virat Kohli score?', facts).answer, /no player called "Virat Kohli"/);
  assert.match(ruleAnswer('how many runs did dhoni score', facts).answer, /no player called "dhoni"/);
  assert.match(ruleAnswer('Who is the top scorer?', facts).answer, /Arjun Rao .* 8 off 5/);
  assert.match(ruleAnswer('How is Rao doing?', facts).answer, /Arjun Rao in this match: 8 off 5/);
  assert.match(ruleAnswer('what is the required run rate', facts).answer, /no target yet/);
});

test('rate limiter: 5 per 10 seconds, sliding', async () => {
  const rl = createLimiter({ limit: 5, windowMs: 10_000, prefix: 't' });
  const t0 = 1_000_000;
  for (let i = 0; i < 5; i++) assert.ok((await rl.hit('u', t0 + i)).ok);
  const blocked = await rl.hit('u', t0 + 5);
  assert.equal(blocked.ok, false);
  assert.ok(blocked.retryAfterMs > 9000);
  assert.ok((await rl.hit('other', t0 + 5)).ok, 'per-user');
  assert.ok((await rl.hit('u', t0 + 10_001)).ok, 'window slides');
});

test('number words are checked too: "third over" is rejected unless 3 is in the facts', () => {
  const facts = numbersInData({ over: '2.4', runsOffBat: 6, score: '34/1' });
  assert.ok(!onlyGroundedNumbers('Massive six, in the third over!', facts), '"third" = 3 is not in the facts');
  assert.ok(onlyGroundedNumbers('SIX! Into the stands, 34/1 now.', facts), '"six" = 6 is grounded');
  assert.ok(onlyGroundedNumbers('One of the shots of the day.', facts), '"one" is ignored on purpose');
  assert.ok(!onlyGroundedNumbers('His fifth six of the night', facts), '"fifth" = 5 not in facts');
});

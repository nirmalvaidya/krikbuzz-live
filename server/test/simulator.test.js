import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bowl, initialState, mulberry32 } from '../src/cricket/simulator.js';
import { buildScorecard } from '../src/cricket/engine.js';
import { nextDelay } from '../src/services/simRunner.js';

test('simulator invariants over 5000 deliveries', () => {
  const overs = 5;
  const rng = mulberry32(42);
  let state = initialState('Mumbai Monsoons', 'Chennai Cyclones', overs, 1);
  const balls = [];
  let seq = 0;
  let games = 0;
  let lastOverBowler = {};
  for (let k = 0; k < 5000; k++) {
    const { delivery, nextState, events } = bowl(state, rng, overs);
    balls.push({ ...delivery, seq: ++seq });
    assert.ok(delivery.ballInOver >= 0 && delivery.ballInOver <= 6, 'max 6 legal balls an over');
    assert.ok(delivery.over >= 1 && delivery.over <= overs);
    if (events.overComplete) {
      const key = `${delivery.game}-${delivery.innings}`;
      const prev = lastOverBowler[key];
      if (prev && prev.over === delivery.over - 1) assert.notEqual(prev.bowler, delivery.bowler, 'no bowler bowls consecutive overs');
      lastOverBowler[key] = { bowler: delivery.bowler, over: delivery.over };
    }
    if (events.inningsComplete) {
      // Engine-derived totals must agree with the simulator's own tally.
      const card = buildScorecard(balls.filter((b) => b.game === delivery.game), { oversPerInnings: overs });
      const inn = card.innings[delivery.innings - 1];
      assert.equal(inn.runs, state.runs + delivery.runsBat + delivery.extras);
      assert.ok(inn.wickets <= 10);
      assert.ok(inn.legalBalls <= overs * 6);
      assert.ok(inn.wickets === 10 || inn.legalBalls === overs * 6 || (delivery.innings === 2 && card.result), 'innings ends only for a reason');
    }
    if (events.gameComplete) {
      games += 1;
      const card = buildScorecard(balls.filter((b) => b.game === delivery.game), { oversPerInnings: overs });
      assert.ok(card.result, 'completed game has a result');
      assert.equal(nextState.game, delivery.game + 1, 'loops into the next game');
    }
    state = nextState;
  }
  assert.ok(games > 10, `played ${games} games`);
});

test('the same seed produces the same match', () => {
  const run = () => {
    const rng = mulberry32(7);
    let s = initialState('Mumbai Monsoons', 'Chennai Cyclones', 2, 1);
    const out = [];
    for (let k = 0; k < 50; k++) { const r = bowl(s, rng, 2); out.push(r.delivery); s = r.nextState; }
    return out;
  };
  assert.deepEqual(run(), run());
});

test('cadence: slow DB writes do not stretch the gap between balls', () => {
  assert.equal(nextDelay(2500, 100), 2400);   // fast tick: wait the rest of the interval
  assert.equal(nextDelay(2500, 1300), 1200);  // slow DB (far region): still one ball per 2.5 s
  assert.equal(nextDelay(2500, 4000), 0);     // tick overran: bowl the next ball immediately
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildScorecard, bucketFor, pointsFor, oversText, runRate, liveScore } from '../src/cricket/engine.js';

let seq = 0;
const ball = (o) => ({
  seq: ++seq, game: 1, innings: 1, over: 1, ballInOver: 1, legal: true,
  battingTeam: 'A', bowlingTeam: 'B', batter: 'Bat1', nonStriker: 'Bat2', bowler: 'Bowl1',
  runsBat: 0, extras: 0, extraType: null, isWicket: false, wicketKind: null, dismissed: null, fielder: null, ...o,
});

test('buckets and points: 10 for exact, 3 for adjacent, 0 otherwise', () => {
  assert.equal(bucketFor(0), '0-5');
  assert.equal(bucketFor(5), '0-5');
  assert.equal(bucketFor(6), '6-10');
  assert.equal(bucketFor(10), '6-10');
  assert.equal(bucketFor(11), '11+');
  assert.equal(pointsFor('6-10', 8), 10);
  assert.equal(pointsFor('0-5', 8), 3);
  assert.equal(pointsFor('11+', 8), 3);
  assert.equal(pointsFor('0-5', 14), 0);
  assert.equal(pointsFor('11+', 2), 0);
});

test('overs count legal balls only; wides and no-balls add runs but not balls', () => {
  seq = 0;
  const balls = [
    ball({ runsBat: 4, ballInOver: 1 }),
    ball({ legal: false, extraType: 'wd', extras: 1, ballInOver: 1 }),
    ball({ legal: false, extraType: 'nb', extras: 1, runsBat: 6, ballInOver: 1 }),
    ball({ extraType: 'lb', extras: 1, ballInOver: 2 }),
    ball({ isWicket: true, wicketKind: 'bowled', dismissed: 'Bat1', ballInOver: 3 }),
  ];
  const card = buildScorecard(balls, { oversPerInnings: 20 });
  const i = card.innings[0];
  assert.equal(i.runs, 4 + 1 + 7 + 1);
  assert.equal(i.wickets, 1);
  assert.equal(i.legalBalls, 3);
  assert.equal(i.overs, '0.3');
  assert.equal(i.runRate, runRate(13, 3));
  assert.deepEqual(i.extras, { wd: 1, nb: 1, b: 0, lb: 1, total: 3 });
  const bat1 = i.batting.find((b) => b.name === 'Bat1');
  assert.equal(bat1.runs, 10); // 4 + 6 off the no-ball
  assert.equal(bat1.balls, 4); // wide not faced; no-ball faced
  assert.equal(bat1.out, true);
  assert.equal(bat1.howOut, 'b Bowl1');
  const bowl = i.bowling[0];
  assert.equal(bowl.runs, 4 + 1 + 7); // leg-bye not charged to bowler
  assert.equal(bowl.wickets, 1);
  assert.equal(bowl.legalBalls, 3);
});

test('run outs are not credited to the bowler', () => {
  seq = 0;
  const card = buildScorecard([ball({ isWicket: true, wicketKind: 'run out', dismissed: 'Bat1', fielder: 'F' })]);
  assert.equal(card.innings[0].wickets, 1);
  assert.equal(card.innings[0].bowling[0].wickets, 0);
});

test('chase: target, runs needed, required rate, result', () => {
  seq = 0;
  const first = Array.from({ length: 6 }, (_, k) => ball({ runsBat: 2, ballInOver: k + 1 })); // 12 in 1 over
  const second = [
    ball({ innings: 2, battingTeam: 'B', bowlingTeam: 'A', batter: 'X', nonStriker: 'Y', bowler: 'Z', runsBat: 6 }),
  ];
  let card = buildScorecard([...first, ...second], { oversPerInnings: 1 });
  assert.equal(card.target, 13);
  assert.equal(card.runsNeeded, 7);
  assert.equal(card.ballsLeft, 5);
  assert.equal(card.requiredRunRate, 8.4);
  assert.equal(card.result, null);
  const win = ball({ innings: 2, battingTeam: 'B', bowlingTeam: 'A', batter: 'X', nonStriker: 'Y', bowler: 'Z', runsBat: 6, ballInOver: 2 });
  const win2 = { ...win, seq: ++seq, runsBat: 1, ballInOver: 3 };
  card = buildScorecard([...first, ...second, win, win2], { oversPerInnings: 1 });
  assert.equal(card.result, 'B won by 10 wickets');
  assert.equal(liveScore(card).runs, 13);
});

test('oversText', () => {
  assert.equal(oversText(0), '0.0');
  assert.equal(oversText(13), '2.1');
  assert.equal(oversText(60), '10.0');
});

test('no-ball hit for four: 5 to the total, 4 + 1 ball to the batter, 5 to the bowler, not a legal ball', () => {
  seq = 0;
  const card = buildScorecard([
    ball({ runsBat: 1, ballInOver: 1 }),
    ball({ legal: false, extraType: 'nb', extras: 1, runsBat: 4, ballInOver: 1 }),
  ]);
  const i = card.innings[0];
  assert.equal(i.runs, 6);
  assert.equal(i.legalBalls, 1);
  assert.equal(i.overs, '0.1');
  assert.equal(i.fours, 1);
  assert.equal(i.extras.nb, 1);
  const bat = i.batting.find((b) => b.name === 'Bat1');
  assert.equal(bat.runs, 5);
  assert.equal(bat.balls, 2);
  assert.equal(bat.fours, 1);
  assert.equal(i.bowling[0].runs, 6);
  assert.equal(i.bowling[0].noBalls, 1);
});

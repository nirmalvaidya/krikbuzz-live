// Pure ball generator: (state, rng) -> { delivery, nextState, events }.
// The runner (services/simRunner.js) persists the delivery and nextState in one transaction,
// so a restart resumes exactly where it stopped.
import { TEAMS } from './teams.js';

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];

/** Weighted choice: [[value, weight], ...] */
function weighted(rng, table) {
  const total = table.reduce((s, [, w]) => s + w, 0);
  let r = rng() * total;
  for (const [v, w] of table) {
    r -= w;
    if (r <= 0) return v;
  }
  return table[table.length - 1][0];
}

const LEGAL_OUTCOMES = [
  ['0', 33], ['1', 32], ['2', 9], ['3', 1], ['4', 11], ['6', 4.5], ['W', 4.5], ['lb', 1.5], ['b', 0.5],
];
const WICKET_KINDS = [['caught', 55], ['bowled', 20], ['lbw', 14], ['run out', 7], ['stumped', 4]];

function startInnings(state, inningsNo, battingTeam, bowlingTeam, oversPerInnings) {
  const bat = TEAMS[battingTeam].batting;
  return {
    ...state,
    innings: inningsNo,
    battingTeam,
    bowlingTeam,
    striker: bat[0],
    nonStriker: bat[1],
    nextBatterIdx: 2,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    overNo: 1,
    legalInOver: 0,
    bowlerOvers: {},
    lastOverBowler: null,
    bowler: chooseBowler(TEAMS[bowlingTeam].bowlers, {}, null, oversPerInnings),
  };
}

export function initialState(teamA, teamB, oversPerInnings, game = 1) {
  const [first, second] = game % 2 === 1 ? [teamA, teamB] : [teamB, teamA];
  return startInnings({ game, teamA, teamB, firstInningsRuns: null }, 1, first, second, oversPerInnings);
}

// Least-used bowler who did not bowl the previous over and is under the per-bowler cap.
function chooseBowler(bowlers, used, last, oversPerInnings) {
  const cap = Math.ceil(oversPerInnings / 5);
  const eligible = bowlers.filter((b) => b !== last && (used[b] || 0) < cap);
  const pool = eligible.length ? eligible : bowlers.filter((b) => b !== last);
  const min = Math.min(...pool.map((b) => used[b] || 0));
  return pool.find((b) => (used[b] || 0) === min);
}

/**
 * Bowl one delivery.
 * events: { overComplete?: {game, innings, over}, inningsComplete?: {game, innings}, gameComplete?: {game} }
 */
export function bowl(state, rng, oversPerInnings) {
  const s = { ...state, bowlerOvers: { ...state.bowlerOvers } };
  const fielders = TEAMS[s.bowlingTeam].batting;
  const d = {
    game: s.game, innings: s.innings, over: s.overNo,
    battingTeam: s.battingTeam, bowlingTeam: s.bowlingTeam,
    batter: s.striker, nonStriker: s.nonStriker, bowler: s.bowler,
    runsBat: 0, extras: 0, extraType: null, legal: true,
    isWicket: false, wicketKind: null, dismissed: null, fielder: null,
  };

  const r = rng();
  let ran = 0; // runs physically run (decides strike rotation)
  if (r < 0.03) {
    d.legal = false; d.extraType = 'wd'; d.extras = 1;
  } else if (r < 0.04) {
    d.legal = false; d.extraType = 'nb'; d.extras = 1;
    d.runsBat = Number(weighted(rng, [['0', 50], ['1', 30], ['4', 15], ['6', 5]]));
    ran = d.runsBat % 2 ? 1 : 0;
  } else {
    const o = weighted(rng, LEGAL_OUTCOMES);
    if (o === 'W') {
      d.isWicket = true;
      d.wicketKind = weighted(rng, WICKET_KINDS);
      d.dismissed = s.striker;
      if (['caught', 'run out'].includes(d.wicketKind)) d.fielder = pick(rng, fielders.filter((f) => f !== s.bowler));
      if (d.wicketKind === 'stumped') d.fielder = fielders[6]; // keeper bats at 7 in our sheets
    } else if (o === 'lb' || o === 'b') {
      d.extraType = o; d.extras = 1; ran = 1;
    } else {
      d.runsBat = Number(o); ran = d.runsBat === 4 || d.runsBat === 6 ? 0 : d.runsBat;
    }
  }

  const total = d.runsBat + d.extras;
  s.runs += total;
  if (d.legal) { s.legalBalls += 1; s.legalInOver += 1; }
  d.ballInOver = s.legalInOver;

  const events = {};
  if (ran % 2 === 1) [s.striker, s.nonStriker] = [s.nonStriker, s.striker];
  if (d.isWicket) {
    s.wickets += 1;
    const bat = TEAMS[s.battingTeam].batting;
    if (s.wickets < 10) {
      s.striker = bat[s.nextBatterIdx];
      s.nextBatterIdx += 1;
    }
  }

  const maxBalls = oversPerInnings * 6;
  const chased = s.innings === 2 && s.runs > s.firstInningsRuns;
  const inningsOver = s.wickets >= 10 || s.legalBalls >= maxBalls || chased;
  const overOver = s.legalInOver === 6;

  if (overOver || inningsOver) events.overComplete = { game: s.game, innings: s.innings, over: s.overNo };

  if (inningsOver) {
    events.inningsComplete = { game: s.game, innings: s.innings };
    if (s.innings === 1) {
      const next = startInnings({ ...s, firstInningsRuns: s.runs }, 2, s.bowlingTeam, s.battingTeam, oversPerInnings);
      return { delivery: d, nextState: next, events };
    }
    events.gameComplete = { game: s.game };
    return { delivery: d, nextState: initialState(s.teamA, s.teamB, oversPerInnings, s.game + 1), events };
  }

  if (overOver) {
    s.bowlerOvers[s.bowler] = (s.bowlerOvers[s.bowler] || 0) + 1;
    s.lastOverBowler = s.bowler;
    s.bowler = chooseBowler(TEAMS[s.bowlingTeam].bowlers, s.bowlerOvers, s.lastOverBowler, oversPerInnings);
    [s.striker, s.nonStriker] = [s.nonStriker, s.striker];
    s.overNo += 1;
    s.legalInOver = 0;
  }
  return { delivery: d, nextState: s, events };
}

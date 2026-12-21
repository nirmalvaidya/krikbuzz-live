// Pure functions: no DB, no I/O. The scoreboard is always DERIVED from stored balls,
// so the balls table is the single source of truth and the scoreboard can never drift.

export const BUCKETS = ['0-5', '6-10', '11+'];

export function bucketFor(runs) {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

// 10 for the right bucket, 3 for the neighbouring one, 0 otherwise.
export function pointsFor(predicted, actualRuns) {
  const diff = Math.abs(BUCKETS.indexOf(predicted) - BUCKETS.indexOf(bucketFor(actualRuns)));
  if (diff === 0) return 10;
  if (diff === 1) return 3;
  return 0;
}

export const oversText = (legalBalls) => `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
export const round2 = (n) => Math.round(n * 100) / 100;
export const runRate = (runs, legalBalls) => (legalBalls === 0 ? 0 : round2((runs * 6) / legalBalls));

/** Runs a delivery adds to the team total. */
export const ballTotal = (b) => b.runsBat + b.extras;

/** Runs charged to the bowler: bat runs + wides + no-balls (not byes / leg-byes). */
export const bowlerRuns = (b) => b.runsBat + (b.extraType === 'wd' || b.extraType === 'nb' ? b.extras : 0);

/** A batter faces every delivery except a wide. */
export const facedByBatter = (b) => b.extraType !== 'wd';

/** Map a DB row (snake_case) to the API ball shape (camelCase). */
export function rowToBall(r) {
  return {
    seq: r.seq,
    matchId: r.match_id,
    game: r.game,
    innings: r.innings,
    over: r.over_no,
    ballInOver: r.ball_in_over,
    legal: r.legal,
    battingTeam: r.batting_team,
    bowlingTeam: r.bowling_team,
    batter: r.batter,
    nonStriker: r.non_striker,
    bowler: r.bowler,
    runsBat: r.runs_bat,
    extras: r.extras,
    extraType: r.extra_type,
    isWicket: r.is_wicket,
    wicketKind: r.wicket_kind,
    dismissed: r.dismissed,
    fielder: r.fielder,
    commentary: r.commentary,
    commentarySource: r.commentary_source,
    ts: r.created_at instanceof Date ? r.created_at.getTime() : r.created_at,
  };
}

/** Cricket notation, e.g. "3.4" (over 4, 4th legal ball). An extra is labelled with the ball it precedes. */
export const ballLabel = (b) => `${b.over - 1}.${b.legal ? b.ballInOver : Math.min(6, b.ballInOver + 1)}`;

/** Short outcome label for the feed: "W", "4", "1wd", "2nb", "1lb", "0" */
export function outcomeLabel(b) {
  if (b.isWicket) return 'W';
  if (b.extraType === 'wd') return `${b.extras}wd`;
  if (b.extraType === 'nb') return `${b.runsBat ? b.runsBat + '+' : ''}nb`;
  if (b.extraType === 'b' || b.extraType === 'lb') return `${b.extras}${b.extraType}`;
  return String(b.runsBat);
}

function newInnings(n, battingTeam, bowlingTeam) {
  return {
    innings: n, battingTeam, bowlingTeam,
    runs: 0, wickets: 0, legalBalls: 0, extras: { wd: 0, nb: 0, b: 0, lb: 0, total: 0 },
    batting: new Map(), bowling: new Map(), fallOfWickets: [], overs: new Map(),
    fours: 0, sixes: 0, lastBall: null,
  };
}

function batterEntry(inn, name, order) {
  if (!inn.batting.has(name)) {
    inn.batting.set(name, { name, runs: 0, balls: 0, fours: 0, sixes: 0, out: false, howOut: null, order });
  }
  return inn.batting.get(name);
}

function bowlerEntry(inn, name) {
  if (!inn.bowling.has(name)) {
    inn.bowling.set(name, { name, legalBalls: 0, runs: 0, wickets: 0, wides: 0, noBalls: 0, dots: 0 });
  }
  return inn.bowling.get(name);
}

/**
 * Build a full scorecard for ONE game from its balls (any order; sorted by seq here).
 * Returns plain JSON — this object is also what "Ask the match" is grounded on.
 */
export function buildScorecard(balls, { oversPerInnings = 10 } = {}) {
  const sorted = [...balls].sort((a, b) => a.seq - b.seq);
  const innings = [];
  let order = 0;
  for (const b of sorted) {
    let inn = innings[b.innings - 1];
    if (!inn) {
      inn = newInnings(b.innings, b.battingTeam, b.bowlingTeam);
      innings[b.innings - 1] = inn;
      order = 0;
    }
    const total = ballTotal(b);
    inn.runs += total;
    if (b.legal) inn.legalBalls += 1;
    if (b.extraType) {
      inn.extras[b.extraType] += b.extras;
      inn.extras.total += b.extras;
    }
    // Ensure both batters at the crease appear in the card (in batting order).
    if (!inn.batting.has(b.batter)) batterEntry(inn, b.batter, ++order);
    if (!inn.batting.has(b.nonStriker)) batterEntry(inn, b.nonStriker, ++order);
    const bat = inn.batting.get(b.batter);
    if (facedByBatter(b)) bat.balls += 1;
    bat.runs += b.runsBat;
    if (b.runsBat === 4) { bat.fours += 1; inn.fours += 1; }
    if (b.runsBat === 6) { bat.sixes += 1; inn.sixes += 1; }

    const bowl = bowlerEntry(inn, b.bowler);
    if (b.legal) bowl.legalBalls += 1;
    bowl.runs += bowlerRuns(b);
    if (b.extraType === 'wd') bowl.wides += b.extras;
    if (b.extraType === 'nb') bowl.noBalls += 1;
    if (b.legal && total === 0) bowl.dots += 1;

    const ov = inn.overs.get(b.over) || { over: b.over, bowler: b.bowler, runs: 0, wickets: 0, balls: [] };
    ov.runs += total;
    ov.balls.push(outcomeLabel(b));

    if (b.isWicket) {
      inn.wickets += 1;
      ov.wickets += 1;
      const out = inn.batting.get(b.dismissed) || batterEntry(inn, b.dismissed, ++order);
      out.out = true;
      out.howOut = describeDismissal(b);
      if (b.wicketKind !== 'run out') bowl.wickets += 1;
      inn.fallOfWickets.push({ wicket: inn.wickets, runs: inn.runs, batter: b.dismissed, over: oversText(inn.legalBalls) });
    }
    inn.overs.set(b.over, ov);
    inn.lastBall = b;
  }

  const out = innings.filter(Boolean).map((inn) => {
    const batting = [...inn.batting.values()].sort((a, b) => a.order - b.order).map((p) => ({
      name: p.name, runs: p.runs, balls: p.balls, fours: p.fours, sixes: p.sixes,
      strikeRate: p.balls ? round2((p.runs * 100) / p.balls) : 0,
      out: p.out, howOut: p.howOut ?? 'not out',
    }));
    const bowling = [...inn.bowling.values()].map((p) => ({
      name: p.name, overs: oversText(p.legalBalls), legalBalls: p.legalBalls, runs: p.runs, wickets: p.wickets,
      economy: runRate(p.runs, p.legalBalls), wides: p.wides, noBalls: p.noBalls, dots: p.dots,
    }));
    const lb = inn.lastBall;
    const atCrease = lb && !isInningsOver(inn, oversPerInnings)
      ? [lb.batter, lb.nonStriker].filter((n) => !inn.batting.get(n)?.out)
      : [];
    return {
      innings: inn.innings,
      battingTeam: inn.battingTeam,
      bowlingTeam: inn.bowlingTeam,
      runs: inn.runs,
      wickets: inn.wickets,
      legalBalls: inn.legalBalls,
      overs: oversText(inn.legalBalls),
      runRate: runRate(inn.runs, inn.legalBalls),
      extras: inn.extras,
      fours: inn.fours,
      sixes: inn.sixes,
      batting,
      bowling,
      fallOfWickets: inn.fallOfWickets,
      overSummaries: [...inn.overs.values()].sort((a, b) => a.over - b.over),
      atCrease,
      currentBowler: lb?.bowler ?? null,
    };
  });

  const card = { innings: out, oversPerInnings, target: null, requiredRunRate: null, runsNeeded: null, ballsLeft: null, result: null };
  if (out[0] && out[1]) {
    const target = out[0].runs + 1;
    card.target = target;
    const ballsLeft = oversPerInnings * 6 - out[1].legalBalls;
    card.runsNeeded = Math.max(0, target - out[1].runs);
    card.ballsLeft = ballsLeft;
    card.requiredRunRate = ballsLeft > 0 ? round2((card.runsNeeded * 6) / ballsLeft) : null;
  }
  card.result = resultOf(card);
  return card;
}

function isInningsOver(inn, oversPerInnings) {
  return inn.wickets >= 10 || inn.legalBalls >= oversPerInnings * 6;
}

export function resultOf(card) {
  const [i1, i2] = card.innings;
  if (!i1 || !i2) return null;
  const maxBalls = card.oversPerInnings * 6;
  if (i2.runs >= i1.runs + 1) return `${i2.battingTeam} won by ${10 - i2.wickets} wickets`;
  if (i2.wickets >= 10 || i2.legalBalls >= maxBalls) {
    if (i2.runs === i1.runs) return 'Match tied';
    return `${i1.battingTeam} won by ${i1.runs - i2.runs} runs`;
  }
  return null;
}

export function describeDismissal(b) {
  switch (b.wicketKind) {
    case 'bowled': return `b ${b.bowler}`;
    case 'lbw': return `lbw b ${b.bowler}`;
    case 'caught': return `c ${b.fielder} b ${b.bowler}`;
    case 'stumped': return `st ${b.fielder} b ${b.bowler}`;
    case 'run out': return `run out (${b.fielder})`;
    default: return b.wicketKind || 'out';
  }
}

/** Compact live score for headers and WS messages. */
export function liveScore(card) {
  const cur = card.innings[card.innings.length - 1];
  if (!cur) return null;
  return {
    innings: cur.innings,
    battingTeam: cur.battingTeam,
    runs: cur.runs,
    wickets: cur.wickets,
    overs: cur.overs,
    legalBalls: cur.legalBalls,
    runRate: cur.runRate,
    target: card.target,
    runsNeeded: card.runsNeeded,
    requiredRunRate: card.requiredRunRate,
    result: card.result,
  };
}

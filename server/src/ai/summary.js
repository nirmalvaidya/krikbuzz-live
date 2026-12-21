// G2: when an innings ends, an AI summary with exactly 3 highlights.
// Same guardrail as everywhere: facts in, numbers checked, rule-based fallback.
import { query } from '../db.js';
import { generateJSON, llmAvailable, numbersInData, onlyGroundedNumbers } from './llm.js';

export function inningsFacts(card, inningsNo) {
  const i = card.innings[inningsNo - 1];
  const topBat = [...i.batting].sort((a, b) => b.runs - a.runs).slice(0, 3)
    .map(({ name, runs, balls, fours, sixes }) => ({ name, runs, balls, fours, sixes }));
  const topBowl = [...i.bowling].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs).slice(0, 3)
    .map(({ name, overs, runs, wickets }) => ({ name, overs, runs, wickets }));
  const bestOver = [...i.overSummaries].sort((a, b) => b.runs - a.runs)[0];
  return {
    innings: inningsNo,
    battingTeam: i.battingTeam,
    bowlingTeam: i.bowlingTeam,
    total: `${i.runs}/${i.wickets}`,
    overs: i.overs,
    runRate: i.runRate,
    fours: i.fours,
    sixes: i.sixes,
    extras: i.extras.total,
    topBatters: topBat,
    topBowlers: topBowl,
    mostExpensiveOver: bestOver ? { over: bestOver.over, bowler: bestOver.bowler, runs: bestOver.runs } : null,
    target: inningsNo === 1 ? i.runs + 1 : null,
    result: inningsNo === 2 ? card.result : null,
  };
}

export function ruleSummary(f) {
  const b = f.topBatters[0];
  const w = f.topBowlers[0];
  const highlights = [
    b ? `${b.name} top-scored with ${b.runs} off ${b.balls} balls.` : `${f.battingTeam} batted through.`,
    w ? `${w.name} led the attack with ${w.wickets}/${w.runs} in ${w.overs} overs.` : `${f.bowlingTeam} bowled their overs.`,
    f.mostExpensiveOver ? `Biggest over: over ${f.mostExpensiveOver.over} from ${f.mostExpensiveOver.bowler} went for ${f.mostExpensiveOver.runs}.` : `${f.fours} fours and ${f.sixes} sixes in the innings.`,
  ];
  const summary = f.result
    ? `${f.battingTeam} finished on ${f.total} in ${f.overs} overs. ${f.result}.`
    : `${f.battingTeam} posted ${f.total} in ${f.overs} overs (run rate ${f.runRate}). ${f.bowlingTeam} need ${f.target} to win.`;
  return { summary, highlights };
}

const SYSTEM = `Write a short innings summary for cricket fans from the JSON facts only.
Rules: use only facts given; every number must appear in the facts; no outside knowledge; no emojis.
Reply JSON: {"summary": "<2 sentences>", "highlights": ["<1 sentence>", "<1 sentence>", "<1 sentence>"]}`;

export async function generateInningsSummary(card, inningsNo) {
  const f = inningsFacts(card, inningsNo);
  if (llmAvailable()) {
    try {
      const out = await generateJSON({ kind: 'summary', system: SYSTEM, user: JSON.stringify(f), temperature: 0.5, maxTokens: 400 });
      const allowed = numbersInData(f);
      const ok = typeof out?.summary === 'string' && Array.isArray(out.highlights) && out.highlights.length === 3
        && [out.summary, ...out.highlights].every((t) => typeof t === 'string' && t.length < 300 && onlyGroundedNumbers(t, allowed));
      if (ok) return { summary: out.summary, highlights: out.highlights, source: 'ai' };
    } catch (err) {
      if (!/unavailable/.test(err.message)) console.warn('[summary] LLM failed:', err.message);
    }
  }
  return { ...ruleSummary(f), source: 'rules' };
}

export async function saveSummary(matchId, game, innings, s) {
  await query(
    `INSERT INTO innings_summaries (match_id, game, innings, summary, highlights, source) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (match_id, game, innings) DO NOTHING`,
    [matchId, game, innings, s.summary, JSON.stringify(s.highlights), s.source],
  );
}

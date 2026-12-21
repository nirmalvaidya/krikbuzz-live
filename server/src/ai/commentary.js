// One line of commentary per ball, generated from that ball's data only.
//
// Never blocks the live feed: the ball is already published before it is queued here.
// Balls are batched (one LLM call per COMMENTARY_FLUSH_MS, up to 8 balls) to stay well
// inside free-tier rate limits. Any ball the LLM can't cover gets a template line, so
// every ball still gets commentary. Lines with numbers not in the ball data are rejected.
import { query } from '../db.js';
import { config } from '../config.js';
import { generateJSON, llmAvailable, numbersInData, onlyGroundedNumbers } from './llm.js';
import { ballLabel } from '../cricket/engine.js';

const MAX_BATCH = 8;
const MAX_LEN = 140;

/** The only facts the commentator sees for one ball. */
export function ballFacts(ball, score) {
  return {
    seq: ball.seq,
    over: ballLabel(ball),
    bowler: ball.bowler,
    batter: ball.batter,
    runsOffBat: ball.runsBat,
    extras: ball.extras,
    extraType: { wd: 'wide', nb: 'no-ball', b: 'bye', lb: 'leg-bye' }[ball.extraType] ?? null,
    wicket: ball.isWicket ? { kind: ball.wicketKind, out: ball.dismissed, fielder: ball.fielder } : null,
    score: score ? `${score.runs}/${score.wickets}` : null,
  };
}

const pickBy = (seq, arr) => arr[seq % arr.length];

/** Deterministic fallback commentary: uses only the ball's own fields. */
export function templateLine(f) {
  const { bowler: bw, batter: bt } = f;
  if (f.wicket) {
    const w = f.wicket;
    const how = {
      caught: `${bt} holes out, caught by ${w.fielder}!`,
      bowled: `Bowled him! ${bw} knocks back the stumps of ${bt}.`,
      lbw: `Plumb in front! ${bt} is given out lbw to ${bw}.`,
      'run out': `Mix-up and ${bt} is run out by ${w.fielder}!`,
      stumped: `Beaten in the flight, ${bt} is stumped by ${w.fielder}.`,
    }[w.kind];
    return how || `${bt} is out!`;
  }
  if (f.extraType === 'wide') return pickBy(f.seq, [`${bw} strays down leg, wide called.`, `Too wide from ${bw}, the umpire stretches his arms.`]);
  if (f.extraType === 'no-ball') return `No-ball from ${bw}${f.runsOffBat ? `, and ${bt} cashes in` : ''}.`;
  if (f.extraType === 'bye' || f.extraType === 'leg-bye') return `${bt} misses, they scamper through for a ${f.extraType}.`;
  switch (f.runsOffBat) {
    case 6: return pickBy(f.seq, [`SIX! ${bt} launches ${bw} into the stands!`, `Massive! ${bt} clears the rope off ${bw}.`]);
    case 4: return pickBy(f.seq, [`FOUR! ${bt} finds the gap and it races away.`, `Cracking shot from ${bt}, four more.`]);
    case 0: return pickBy(f.seq, [`Dot ball. ${bw} keeps ${bt} quiet.`, `Good length from ${bw}, ${bt} defends.`, `${bt} can't get it away.`]);
    case 1: return pickBy(f.seq, [`${bt} nudges it for a single.`, `Worked into the gap, one run.`]);
    case 2: return `${bt} pushes it into the deep and comes back for two.`;
    case 3: return `Good running! ${bt} takes three.`;
    default: return `${bt} takes ${f.runsOffBat}.`;
  }
}

const SYSTEM = `You are a lively but factual T20 cricket commentator.
You receive a JSON array of deliveries. For EACH delivery write ONE short line (max 120 characters).
Rules:
- Use ONLY the facts in that delivery's JSON. Do not mention any number that is not in that delivery's JSON.
- Do not invent fielding positions, shot names, speeds, records, milestones or history.
- No emojis. No hashtags.
Reply as JSON: {"lines":[{"seq":<seq>,"text":"..."}]} with one entry per input seq.`;

export class CommentaryService {
  constructor({ bus, viewers }) {
    this.bus = bus;
    this.viewers = viewers; // (matchId) => number of connected fans on this instance
    this.pending = new Map(); // matchId -> facts[]
    this.timer = setInterval(() => this.flushAll().catch((e) => console.error('[commentary]', e.message)), config.llm.commentaryFlushMs);
    this.timer.unref?.();
  }

  enqueue(matchId, ball, score) {
    if (!this.pending.has(matchId)) this.pending.set(matchId, []);
    this.pending.get(matchId).push(ballFacts(ball, score));
  }

  async flushAll() {
    for (const matchId of [...this.pending.keys()]) await this.flush(matchId);
  }

  async flush(matchId) {
    const facts = this.pending.get(matchId) || [];
    this.pending.set(matchId, []);
    if (!facts.length) return;

    // Only the newest MAX_BATCH go to the LLM; older ones (backlog) get templates immediately.
    const forLLM = facts.slice(-MAX_BATCH);
    const results = new Map(facts.map((f) => [f.seq, { text: templateLine(f), source: 'template' }]));

    // Skip the LLM when nobody is watching (saves free-tier quota on an always-on demo).
    const watched = this.viewers(matchId) > 0;
    if (watched && llmAvailable()) {
      try {
        const out = await generateJSON({ kind: 'commentary', system: SYSTEM, user: JSON.stringify(forLLM), temperature: 0.8, maxTokens: 600 });
        for (const line of out?.lines || []) {
          const f = forLLM.find((x) => x.seq === line.seq);
          if (!f || typeof line.text !== 'string') continue;
          const text = line.text.trim().replace(/\s+/g, ' ');
          if (!text || text.length > MAX_LEN) continue;
          if (!onlyGroundedNumbers(text, numbersInData(f))) continue; // invented a number -> keep template
          results.set(f.seq, { text, source: 'ai' });
        }
      } catch (err) {
        // Fallback already in `results`.
        if (!/unavailable/.test(err.message)) console.warn('[commentary] LLM failed, using templates:', err.message);
      }
    }

    const seqs = [...results.keys()];
    await query(
      `UPDATE balls b SET commentary = v.text, commentary_source = v.source
       FROM unnest($2::bigint[], $3::text[], $4::text[]) AS v(seq, text, source)
       WHERE b.match_id = $1 AND b.seq = v.seq`,
      [matchId, seqs, seqs.map((s) => results.get(s).text), seqs.map((s) => results.get(s).source)],
    );
    for (const seq of seqs) {
      const r = results.get(seq);
      await this.bus.publish(matchId, { type: 'commentary', seq, text: r.text, source: r.source });
    }
  }

  close() { clearInterval(this.timer); }
}

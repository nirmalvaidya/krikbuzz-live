#!/usr/bin/env node
// Smoke-test the real LLM with your key before deploying:
//   GEMINI_API_KEY=... node scripts/check-llm.mjs
// Calls each AI feature once and shows whether the AI path or the fallback answered.
// Uses whichever provider your env selects (GROQ_API_KEY -> groq, GEMINI_API_KEY -> gemini).
const { generateJSON, llmStats } = await import('../server/src/ai/llm.js');
const { moderate } = await import('../server/src/ai/moderation.js');
const { config } = await import('../server/src/config.js');

const model = { groq: config.llm.groqModel, gemini: config.llm.geminiModel, openai: config.llm.openaiModel }[config.llm.provider];
console.log(`provider=${config.llm.provider} model=${model}`);
const t0 = Date.now();
try {
  const out = await generateJSON({
    kind: 'commentary',
    system: 'Write one short cricket commentary line per delivery using only the given facts. Reply JSON {"lines":[{"seq":n,"text":"..."}]}',
    user: JSON.stringify([{ seq: 1, over: '3.2', bowler: 'Lokesh Natarajan', batter: 'Arjun Rao', runsOffBat: 6, extras: 0, wicket: null, score: '34/1' }]),
  });
  console.log(`commentary OK in ${Date.now() - t0} ms:`, JSON.stringify(out));
} catch (e) { console.log('commentary FAILED:', e.message, e.status ?? ''); }
console.log('moderation (banter):', await moderate('what a shot, absolute beauty!'));
console.log('moderation (subtle abuse):', await moderate('people like you should go back to your country'));
console.log('stats:', llmStats);

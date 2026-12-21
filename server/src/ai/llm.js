// Thin LLM client. Providers: "groq" and "openai" (any OpenAI-compatible API, e.g. OpenRouter),
// "gemini" (REST, no SDK), "mock" (deterministic, for tests), "none" (every AI feature falls
// back to its rule-based path).
//
// A circuit breaker protects the live feed: after a 429/5xx the provider is skipped for a
// cool-down, and callers use their fallbacks instead of queueing up behind a failing API.
import { config } from '../config.js';

let mockImpl = null;
/** Tests inject a function (kind, prompt) => string. */
export function setMockLLM(fn) { mockImpl = fn; }

const breaker = { openUntil: 0, failures: 0 };
export const llmStats = { calls: 0, failures: 0, skipped: 0 };

export function llmAvailable() {
  if (config.llm.provider === 'mock') return true;
  const p = config.llm.provider;
  const hasKey = (p === 'gemini' && config.llm.geminiKey) || (p === 'groq' && config.llm.groqKey)
    || (p === 'openai' && config.llm.openaiKey && config.llm.openaiModel);
  if (!hasKey) return false;
  return Date.now() >= breaker.openUntil;
}

export class LLMBlockedError extends Error {
  constructor(reason) { super(`blocked by provider safety filter: ${reason}`); this.blocked = true; }
}

/**
 * Generate JSON. `system` = instructions, `user` = data. Returns the parsed object.
 * Throws on network error, timeout, bad JSON, or provider safety block (LLMBlockedError).
 */
export async function generateJSON({ kind, system, user, temperature = 0.4, maxTokens = 400 }) {
  if (!llmAvailable()) { llmStats.skipped += 1; throw new Error('LLM unavailable'); }
  llmStats.calls += 1;
  try {
    const args = { system, user, temperature, maxTokens };
    const p = config.llm.provider;
    const text = p === 'mock' ? await mockImpl?.(kind, { system, user })
      : p === 'groq' ? await openaiCompatible({ ...args, baseUrl: 'https://api.groq.com/openai/v1', key: config.llm.groqKey, model: config.llm.groqModel })
        : p === 'openai' ? await openaiCompatible({ ...args, baseUrl: config.llm.openaiBaseUrl, key: config.llm.openaiKey, model: config.llm.openaiModel })
          : await gemini(args);
    const out = parseJSONLoose(text);
    breaker.failures = 0;
    return out;
  } catch (err) {
    if (!err.blocked) {
      llmStats.failures += 1;
      breaker.failures += 1;
      if (err.status === 429 || err.status >= 500 || breaker.failures >= 3) {
        // Back off: 30 s, then 60 s, ... capped at 5 min.
        breaker.openUntil = Date.now() + Math.min(300_000, 30_000 * breaker.failures);
      }
    }
    throw err;
  }
}

export const isReasoningModel = (model) => /gpt-oss|qwen3|deepseek-r1|\bo[134]\b/i.test(model || '');

/** OpenAI-style /chat/completions (Groq, OpenRouter, ...), JSON mode. */
async function openaiCompatible({ system, user, temperature, maxTokens, baseUrl, key, model }) {
  const res = await fetch(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(config.llm.timeoutMs),
    body: JSON.stringify({
      model,
      temperature,
      // Reasoning models (e.g. openai/gpt-oss-*) spend tokens "thinking" before answering; those
      // tokens count against the limit, so give them room and keep the thinking short.
      max_tokens: isReasoningModel(model) ? Math.max(maxTokens, 1024) : maxTokens,
      ...(isReasoningModel(model) ? { reasoning_effort: 'low' } : {}),
      response_format: { type: 'json_object' },
      messages: [
        // JSON mode requires the word "JSON" in the prompt; our system prompts already ask for JSON.
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
    }),
  });
  if (!res.ok) {
    const err = new Error(`${config.llm.provider} HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  const choice = data.choices?.[0];
  if (choice?.finish_reason === 'content_filter') throw new LLMBlockedError('content_filter');
  const text = choice?.message?.content || '';
  if (!text) throw new Error(`${config.llm.provider} returned no text`);
  return text;
}

async function gemini({ system, user, temperature, maxTokens }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.llm.geminiModel)}:generateContent`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': config.llm.geminiKey },
    signal: AbortSignal.timeout(config.llm.timeoutMs),
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: user }] }],
      generationConfig: {
        temperature,
        maxOutputTokens: maxTokens,
        responseMimeType: 'application/json',
        // Newer "thinking" models spend output tokens on reasoning; GEMINI_THINKING_BUDGET=0 turns it off.
        ...(process.env.GEMINI_THINKING_BUDGET !== undefined && process.env.GEMINI_THINKING_BUDGET !== ''
          ? { thinkingConfig: { thinkingBudget: Number(process.env.GEMINI_THINKING_BUDGET) } } : {}),
      },
    }),
  });
  if (!res.ok) {
    const err = new Error(`gemini HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  if (data.promptFeedback?.blockReason) throw new LLMBlockedError(data.promptFeedback.blockReason);
  const cand = data.candidates?.[0];
  if (cand?.finishReason === 'SAFETY' || cand?.finishReason === 'PROHIBITED_CONTENT') throw new LLMBlockedError(cand.finishReason);
  const text = cand?.content?.parts?.map((p) => p.text || '').join('') || '';
  if (!text) throw new Error('gemini returned no text');
  return text;
}

export function parseJSONLoose(text) {
  if (typeof text !== 'string') return text;
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '').trim();
  return JSON.parse(cleaned);
}

// ---------- Number guardrail, shared by commentary, Ask and summaries ----------

// Number words count as numbers too, so "in the third over" can't sneak past a digits-only check.
// "one"/"first" are left out: they're everyday English ("one of the best", "first ball") and would
// cause false refusals; "four"/"six" are kept and are allowed whenever the facts contain 4 / 6.
const NUMBER_WORDS = {
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  twenty: 20, thirty: 30, forty: 40, fifty: 50, hundred: 100, century: 100,
  second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
};
const WORD_RE = new RegExp(`\\b(${Object.keys(NUMBER_WORDS).join('|')})\\b`, 'gi');

/** Every number in a piece of text, digits and number words: "47/2, third over" -> [47, 2, 3] */
export function numbersIn(text) {
  const str = String(text);
  const digits = (str.match(/\d+(?:\.\d+)?/g) || []).map(Number);
  const words = (str.match(WORD_RE) || []).map((w) => NUMBER_WORDS[w.toLowerCase()]);
  return [...digits, ...words];
}

/** Only digits; used to collect the numbers present in the facts. */
function digitsIn(text) {
  return (String(text).match(/\d+(?:\.\d+)?/g) || []).map(Number);
}

/** Collect every number present anywhere in a JSON value (keys ignored; numeric strings split). */
export function numbersInData(value, out = new Set()) {
  if (value === null || value === undefined) return out;
  if (typeof value === 'number') { out.add(value); return out; }
  if (typeof value === 'string') { for (const n of digitsIn(value)) out.add(n); return out; }
  if (Array.isArray(value)) { for (const v of value) numbersInData(v, out); return out; }
  if (typeof value === 'object') { for (const v of Object.values(value)) numbersInData(v, out); }
  return out;
}

/**
 * True if every number in `text` is present in `allowed`. Small ordinals 1-11 (e.g. "1st",
 * "No. 3 batter") are NOT whitelisted — we prefer a false refusal to an invented stat.
 */
export function onlyGroundedNumbers(text, allowed) {
  return numbersIn(text).every((n) => allowed.has(n));
}

import { query } from '../db.js';
import { config } from '../config.js';
import { HttpError } from '../http.js';
import { createLimiter } from './rateLimit.js';
import { moderate } from '../ai/moderation.js';

export const chatLimiter = createLimiter({ limit: config.chat.limit, windowMs: config.chat.windowMs, prefix: 'chat' });

/**
 * Order matters: validate -> rate limit -> moderate -> store -> publish.
 * Rate limiting BEFORE moderation means a spammer can't burn our LLM quota.
 */
export async function postMessage({ matchId, user, text, bus }) {
  const clean = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
  if (!clean) throw new HttpError(400, 'EMPTY_MESSAGE', 'Message text is required');
  if (clean.length > config.chat.maxLen) throw new HttpError(400, 'MESSAGE_TOO_LONG', `Max ${config.chat.maxLen} characters`);

  const rl = await chatLimiter.hit(String(user.id));
  if (!rl.ok) {
    throw new HttpError(429, 'RATE_LIMITED', `Slow down: max ${config.chat.limit} messages per ${config.chat.windowMs / 1000} seconds`, {
      retryAfterMs: rl.retryAfterMs,
    });
  }

  const verdict = await moderate(clean);
  if (!verdict.allowed) {
    // Kept for audit, never shown to other fans.
    await query("INSERT INTO chat_messages (match_id, user_id, text, status, reason) VALUES ($1, $2, $3, 'blocked', $4)",
      [matchId, user.id, clean, verdict.reason]);
    throw new HttpError(422, 'MESSAGE_BLOCKED', 'Message blocked by moderation', { reason: verdict.reason });
  }

  const { rows } = await query(
    'INSERT INTO chat_messages (match_id, user_id, text) VALUES ($1, $2, $3) RETURNING id, created_at',
    [matchId, user.id, clean],
  );
  const message = { id: rows[0].id, matchId, userId: user.id, name: user.name, text: clean, ts: rows[0].created_at.getTime() };
  await bus.publish(matchId, { type: 'chat', ...message });
  return message;
}

export async function recentMessages(matchId, limit = 50) {
  const { rows } = await query(
    `SELECT c.id, c.user_id, u.name, c.text, c.created_at FROM chat_messages c JOIN users u ON u.id = c.user_id
     WHERE c.match_id = $1 AND c.status = 'visible' ORDER BY c.id DESC LIMIT $2`,
    [matchId, limit],
  );
  return rows.reverse().map((r) => ({ id: r.id, matchId, userId: r.user_id, name: r.name, text: r.text, ts: r.created_at.getTime() }));
}

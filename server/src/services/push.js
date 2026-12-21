// Bonus: Web Push notifications for wickets (works with the tab closed, via the service worker).
// Enabled only when VAPID keys are configured. Sending is fire-and-forget from the simulator hook.
import * as webpush from 'web-push';
import { query } from '../db.js';
import { config } from '../config.js';

export const pushEnabled = () => Boolean(config.push.publicKey && config.push.privateKey);

if (pushEnabled()) webpush.setVapidDetails(config.push.subject, config.push.publicKey, config.push.privateKey);

export async function subscribe({ matchId, subscription, userId }) {
  if (!subscription?.endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth) return false;
  if (!/^https:\/\//.test(subscription.endpoint)) return false;
  await query(
    `INSERT INTO push_subscriptions (endpoint, match_id, keys, user_id) VALUES ($1, $2, $3, $4)
     ON CONFLICT (endpoint) DO UPDATE SET match_id = EXCLUDED.match_id, keys = EXCLUDED.keys`,
    [subscription.endpoint, matchId, subscription.keys, userId ?? null],
  );
  return true;
}

export async function unsubscribe(endpoint) {
  await query('DELETE FROM push_subscriptions WHERE endpoint = $1', [endpoint]);
}

export async function notifyWicket(matchId, ball, score) {
  if (!pushEnabled()) return;
  const { rows } = await query('SELECT endpoint, keys FROM push_subscriptions WHERE match_id = $1 LIMIT 5000', [matchId]);
  const payload = JSON.stringify({
    title: `WICKET! ${ball.dismissed} is out`,
    body: `${ball.wicketKind} · ${ball.battingTeam} ${score?.runs}/${score?.wickets} (${score?.overs} ov)`,
    url: `/match/${matchId}`,
    tag: `wicket-${matchId}`,
  });
  await Promise.allSettled(rows.map(async (r) => {
    try {
      await webpush.sendNotification({ endpoint: r.endpoint, keys: r.keys }, payload, { TTL: 60 });
    } catch (err) {
      if (err.statusCode === 404 || err.statusCode === 410) await unsubscribe(r.endpoint); // expired subscription
    }
  }));
}

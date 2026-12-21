// Exactly one instance may run the ball simulator, otherwise two instances would bowl
// the same seq. Single instance: always leader. With Redis: a lease (SET NX PX) that the
// leader renews every 3 s; if it dies, another instance takes over within ~10 s and resumes
// from matches.sim_state in Postgres.
import { redis } from './bus.js';
import { config } from '../config.js';

const KEY = 'kb:sim:leader';
const LEASE_MS = 10_000;

export function startLeaderElection({ onElected, onDemoted }) {
  const r = redis();
  if (!r) {
    onElected();
    return () => {};
  }
  let leader = false;
  const tick = async () => {
    try {
      const me = config.instanceId;
      const got = await r.set(KEY, me, 'PX', LEASE_MS, 'NX');
      let isLeader = got === 'OK';
      if (!isLeader) {
        // Renew only if the lease is still ours (atomic compare-and-extend).
        const renewed = await r.eval(
          "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end",
          1, KEY, me, LEASE_MS,
        );
        isLeader = renewed === 1;
      }
      if (isLeader && !leader) { leader = true; console.log(`[leader] ${me} is simulator leader`); onElected(); }
      if (!isLeader && leader) { leader = false; console.log(`[leader] ${me} lost leadership`); onDemoted(); }
    } catch (err) {
      console.error('[leader] tick failed', err.message);
    }
  };
  tick();
  const t = setInterval(tick, 3000);
  return () => clearInterval(t);
}

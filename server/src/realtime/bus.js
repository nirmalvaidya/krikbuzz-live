// The bus carries every match event (ball, commentary, chat, leaderboard...) to every
// server instance. One instance: an in-process EventEmitter. Two or more instances:
// Redis pub/sub, so a ball produced on instance A reaches fans connected to instance B.
import { EventEmitter } from 'node:events';
import Redis from 'ioredis';
import { config } from '../config.js';

const CHANNEL_PREFIX = 'kb:match:';

class LocalBus {
  constructor() {
    this.ee = new EventEmitter();
    this.ee.setMaxListeners(0);
    this.kind = 'local';
  }
  async publish(matchId, message) {
    const str = JSON.stringify(message);
    // Deliver asynchronously, like Redis would, so callers never depend on sync delivery.
    queueMicrotask(() => this.ee.emit('message', matchId, str, message));
  }
  subscribe(handler) { this.ee.on('message', handler); }
  async close() {}
}

class RedisBus {
  constructor(url) {
    this.kind = 'redis';
    this.pub = new Redis(url, { maxRetriesPerRequest: 3 });
    this.sub = new Redis(url, { maxRetriesPerRequest: null });
    this.handlers = [];
    this.sub.psubscribe(`${CHANNEL_PREFIX}*`);
    this.sub.on('pmessage', (_pattern, channel, str) => {
      const matchId = channel.slice(CHANNEL_PREFIX.length);
      let msg;
      try { msg = JSON.parse(str); } catch { return; }
      for (const h of this.handlers) h(matchId, str, msg);
    });
    for (const c of [this.pub, this.sub]) c.on('error', (e) => console.error('[redis]', e.message));
  }
  async publish(matchId, message) {
    await this.pub.publish(CHANNEL_PREFIX + matchId, JSON.stringify(message));
  }
  subscribe(handler) { this.handlers.push(handler); }
  async close() { await Promise.allSettled([this.pub.quit(), this.sub.quit()]); }
}

export function createBus() {
  return config.redisUrl ? new RedisBus(config.redisUrl) : new LocalBus();
}

/** Shared Redis client for rate limits / leader election, or null when running single-instance. */
let shared = null;
export function redis() {
  if (!config.redisUrl) return null;
  if (!shared) {
    shared = new Redis(config.redisUrl, { maxRetriesPerRequest: 3 });
    shared.on('error', (e) => console.error('[redis]', e.message));
  }
  return shared;
}

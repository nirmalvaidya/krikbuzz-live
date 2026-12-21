#!/usr/bin/env node
// Realtime load test, modelled on the evaluators' check:
// N clients on one match; every ball must reach every client, in order, within 1 s.
//
//   node scripts/loadtest.mjs https://your-app.onrender.com 50 30
//                              ^base URL                    ^clients ^seconds
//
// Latency per ball = time the client received it - server's serverTs, corrected by a clock
// offset measured per client from the server's "hello" message. Also reports fan-out spread
// (first client vs last client, same local clock, no skew involved), gaps and duplicates,
// and finally runs a reconnect check (disconnect, wait, reconnect with ?since).
import WebSocket from '../server/node_modules/ws/wrapper.mjs';

const base = (process.argv[2] || 'http://localhost:8080').replace(/\/$/, '');
const N = Number(process.argv[3] || 50);
const SECONDS = Number(process.argv[4] || 30);
const wsBase = base.replace(/^http/, 'ws');
const matchId = process.env.MATCH_ID || 'demo';

const pct = (arr, p) => { if (!arr.length) return 0; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };

function connect(since) {
  return new Promise((resolve, reject) => {
    const q = since === undefined ? '' : `&since=${since}`;
    const ws = new WebSocket(`${wsBase}/ws?matchId=${matchId}${q}`);
    const c = { ws, seqs: [], lat: [], recvAt: new Map(), offset: 0, ready: false };
    ws.on('message', (d) => {
      const now = Date.now();
      const m = JSON.parse(d);
      if (m.type === 'hello') c.offset = m.serverTime - now;
      if (m.type === 'replay_done') { c.ready = true; resolve(c); }
      if (m.type === 'ball') {
        c.seqs.push(m.seq);
        if (!m.replay && m.serverTs) { c.lat.push(now + c.offset - m.serverTs); c.recvAt.set(m.seq, now); }
      }
    });
    ws.on('error', reject);
    setTimeout(() => reject(new Error('connect timeout')), 15_000);
  });
}

const health = await fetch(`${base}/api/health`).then((r) => r.json()).catch((e) => ({ error: e.message }));
console.log('health:', JSON.stringify(health));

console.log(`connecting ${N} clients to ${wsBase}/ws?matchId=${matchId} ...`);
const clients = await Promise.all(Array.from({ length: N }, () => connect()));
console.log(`all connected; listening for ${SECONDS}s`);
await new Promise((r) => setTimeout(r, SECONDS * 1000));

const all = clients.flatMap((c) => c.lat);
let gaps = 0; let dups = 0; let disorder = 0;
for (const c of clients) {
  const s = c.seqs;
  dups += s.length - new Set(s).size;
  for (let i = 1; i < s.length; i++) { if (s[i] < s[i - 1]) disorder++; if (s[i] > s[i - 1] + 1) gaps++; }
}
const seqSets = clients.map((c) => new Set(c.recvAt.keys()));
const common = [...seqSets[0]].filter((s) => seqSets.every((x) => x.has(s)));
const spreads = common.map((s) => { const t = clients.map((c) => c.recvAt.get(s)); return Math.max(...t) - Math.min(...t); });
const counts = clients.map((c) => c.recvAt.size);

console.log('\n=== fan-out ===');
console.log(`balls per client: min ${Math.min(...counts)} max ${Math.max(...counts)} (all clients got ${common.length} identical balls)`);
console.log(`gaps ${gaps}, duplicates ${dups}, out-of-order ${disorder}`);
console.log(`latency ms (server -> client, clock-corrected): p50 ${pct(all, 50)}  p95 ${pct(all, 95)}  p99 ${pct(all, 99)}  max ${Math.max(...all)}`);
console.log(`spread ms (first vs last client, same clock): p50 ${pct(spreads, 50)}  max ${Math.max(0, ...spreads)}`);
console.log(`balls over 1000 ms: ${all.filter((x) => x > 1000).length} of ${all.length}`);

// Reconnect check: one client drops, misses balls, reconnects with ?since.
const probe = clients[0];
const lastSeen = probe.seqs.at(-1);
clients.forEach((c) => c.ws.close());
console.log(`\n=== reconnect === dropped at seq ${lastSeen}, offline 8s ...`);
await new Promise((r) => setTimeout(r, 8000));
const back = await connect(lastSeen);
const replayed = back.seqs;
const ok = replayed.length > 0 && replayed.every((s, i) => s === lastSeen + 1 + i);
console.log(`replayed ${replayed.length} missed balls (${replayed[0]}..${replayed.at(-1)}) — ${ok ? 'in order, no gaps ✔' : 'PROBLEM ✘'}`);
back.ws.close();
process.exit(ok && gaps === 0 && dups === 0 && disorder === 0 ? 0 : 1);

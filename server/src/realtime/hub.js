// WebSocket hub: /ws?matchId=<id>&since=<seq>
//
// Reconnect replay without gaps or duplicates:
//   1. Join the room FIRST, in "replaying" mode: live messages are buffered, not sent.
//   2. Read every ball with seq > since from Postgres and send them in seq order.
//   3. Flush the buffer, skipping any ball whose seq was already sent in step 2.
//   4. Switch to live mode.
// Because we join before reading, a ball inserted during the replay is either in the DB
// read or in the buffer (or both — then de-duplicated by seq). Nothing can fall in between.
import { WebSocketServer } from 'ws';
import { ballsSince, getMatch, lastSeq } from '../services/matches.js';
import { touch } from './activity.js';

const MAX_BUFFERED_BYTES = 1_000_000; // a client this far behind is dropped; it will reconnect + replay
const REPLAY_PAGE = 500;

export class Hub {
  constructor(bus) {
    this.rooms = new Map(); // matchId -> Set<conn>
    this.bus = bus;
    bus.subscribe((matchId, str, msg) => this.deliver(matchId, str, msg));
  }

  viewers(matchId) {
    return this.rooms.get(matchId)?.size ?? 0;
  }

  totalConnections() {
    let n = 0;
    for (const r of this.rooms.values()) n += r.size;
    return n;
  }

  join(matchId, conn) {
    if (!this.rooms.has(matchId)) this.rooms.set(matchId, new Set());
    this.rooms.get(matchId).add(conn);
  }

  leave(matchId, conn) {
    const room = this.rooms.get(matchId);
    if (!room) return;
    room.delete(conn);
    if (room.size === 0) this.rooms.delete(matchId);
  }

  // Called once per message per instance; the string is serialised once and reused for every fan.
  deliver(matchId, str, msg) {
    const room = this.rooms.get(matchId);
    if (!room) return;
    for (const conn of room) {
      if (conn.replaying) conn.buffer.push({ str, msg });
      else conn.send(str);
    }
  }

  attach(server) {
    const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 4096 });
    server.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url, 'http://x');
      if (url.pathname !== '/ws') { socket.destroy(); return; }
      wss.handleUpgrade(req, socket, head, (ws) => this.onConnection(ws, url).catch((err) => {
        console.error('[ws] connection error', err.message);
        try { ws.close(1011, 'server error'); } catch { /* ignore */ }
      }));
    });

    // Heartbeat: drop connections that stopped answering pings (dead mobile networks).
    this.heartbeat = setInterval(() => {
      if (wss.clients.size > 0) touch(); // fans connected here = activity (seen by the leader via Redis)
      for (const ws of wss.clients) {
        if (ws.isAlive === false) { ws.terminate(); continue; }
        ws.isAlive = false;
        ws.ping();
      }
    }, 30_000);
    this.wss = wss;
    return wss;
  }

  async onConnection(ws, url) {
    touch();
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });

    const matchId = url.searchParams.get('matchId') || 'demo';
    const sinceRaw = url.searchParams.get('since');
    const match = await getMatch(matchId);
    if (!match) {
      ws.send(JSON.stringify({ type: 'error', code: 'MATCH_NOT_FOUND', message: `No match ${matchId}` }));
      ws.close(4404, 'match not found');
      return;
    }

    const conn = {
      replaying: true,
      buffer: [],
      send: (str) => {
        if (ws.readyState !== ws.OPEN) return;
        if (ws.bufferedAmount > MAX_BUFFERED_BYTES) { ws.terminate(); return; }
        ws.send(str);
      },
    };
    this.join(matchId, conn); // step 1: join before reading
    ws.on('close', () => this.leave(matchId, conn));
    ws.on('error', () => this.leave(matchId, conn));
    // Clients don't need to send anything; answer app-level pings for clients that want RTT.
    ws.on('message', (data) => {
      if (String(data) === 'ping') conn.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
    });

    // No `since` = "live only": start from the current head.
    let cursor = sinceRaw === null || sinceRaw === '' ? await lastSeq(matchId) : Math.max(0, Number.parseInt(sinceRaw, 10) || 0);
    conn.send(JSON.stringify({ type: 'hello', matchId, since: cursor, serverTime: Date.now() }));

    // Step 2: replay from Postgres, page by page, in seq order.
    let replayed = 0;
    for (;;) {
      const page = await ballsSince(matchId, cursor, REPLAY_PAGE);
      for (const ball of page) {
        conn.send(JSON.stringify({ type: 'ball', replay: true, ...ball }));
        cursor = ball.seq;
      }
      replayed += page.length;
      if (page.length < REPLAY_PAGE) break;
    }

    // Step 3: flush buffered live messages, skipping balls already replayed.
    for (const { str, msg } of conn.buffer) {
      if (msg.type === 'ball' && msg.seq <= cursor) continue;
      if (msg.type === 'ball') cursor = msg.seq;
      conn.send(str);
    }
    conn.buffer = [];
    conn.replaying = false; // step 4: live
    conn.send(JSON.stringify({ type: 'replay_done', replayed, lastSeq: cursor }));
  }

  close() {
    clearInterval(this.heartbeat);
    this.wss?.close();
  }
}

import http from 'node:http';
import { config, assertConfig } from './config.js';
import { migrate, pool } from './db.js';
import { seedUsers } from './auth.js';
import { createApp } from './app.js';
import { createBus } from './realtime/bus.js';
import { Hub } from './realtime/hub.js';
import { startLeaderElection } from './realtime/leader.js';
import { SimRunner } from './services/simRunner.js';
import { ensureDemoMatch } from './services/matches.js';
import { scoreOver, voidUnbowled, leaderboard } from './services/predictions.js';
import { CommentaryService } from './ai/commentary.js';
import { generateInningsSummary, saveSummary } from './ai/summary.js';
import { liveScore } from './cricket/engine.js';
import { notifyWicket } from './services/push.js';

export async function start() {
  assertConfig();
  await migrate();
  await ensureDemoMatch();
  await seedUsers();

  const bus = createBus();
  const hub = new Hub(bus);
  // With several instances the leader can't see other instances' sockets; assume someone is watching.
  const viewers = bus.kind === 'redis' ? () => 1 : (id) => hub.viewers(id);
  const commentary = new CommentaryService({ bus, viewers });

  const sim = new SimRunner({
    bus,
    connections: () => hub.totalConnections(),
    hooks: {
      onBall: async (matchId, ball, card) => {
        const score = liveScore(card);
        commentary.enqueue(matchId, ball, score);
        if (ball.isWicket) await notifyWicket(matchId, ball, score);
      },
      onOverComplete: async (matchId, evt) => {
        const result = await scoreOver(matchId, evt);
        const lb = await leaderboard(matchId);
        await bus.publish(matchId, { type: 'over_scored', ...evt, runs: result.runs, bucket: result.bucket });
        await bus.publish(matchId, { type: 'leaderboard', leaderboard: lb.leaderboard, players: lb.players });
      },
      onInningsComplete: async (matchId, evt, card) => {
        await voidUnbowled(matchId, evt);
        const s = await generateInningsSummary(card, evt.innings);
        await saveSummary(matchId, evt.game, evt.innings, s);
        await bus.publish(matchId, { type: 'summary', game: evt.game, innings: evt.innings, ...s });
      },
    },
  });

  const app = createApp({ bus, hub, sim });
  const server = http.createServer(app);
  hub.attach(server);

  const stopElection = config.simulator.enabled
    ? startLeaderElection({ onElected: () => sim.activate().catch((e) => console.error('[sim] activate', e)), onDemoted: () => sim.deactivate() })
    : () => {};

  await new Promise((resolve) => server.listen(config.port, resolve));
  console.log(`[krikbuzz] listening on :${config.port} (bus=${bus.kind}, llm=${config.llm.provider}, instance=${config.instanceId})`);

  const shutdown = async () => {
    stopElection();
    sim.shutdown();
    commentary.close();
    hub.close();
    server.close();
    await bus.close();
    await pool.end().catch(() => {});
  };
  return { server, app, bus, hub, sim, commentary, shutdown };
}

// Run directly (not when imported by tests).
if (import.meta.url === `file://${process.argv[1]}`) {
  start().then(({ shutdown }) => {
    for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => shutdown().finally(() => process.exit(0)));
  }).catch((err) => {
    console.error('[krikbuzz] failed to start', err);
    process.exit(1);
  });
}

# Architecture

## Overview

```mermaid
flowchart LR
  subgraph Client["Web client (React, mobile-first PWA)"]
    UI["Scoreboard · Feed · Predict · Chat · Ask · Leaders"]
    SW["Service worker<br/>offline scorecard, push"]
  end

  subgraph Server["Node instance (Express + ws)"]
    API["REST API<br/>auth, matches, predictions, chat, ask"]
    HUB["WebSocket hub<br/>/ws?matchId&since"]
    SIM["Ball simulator<br/>(leader only)"]
    AI["AI layer<br/>commentary · ask · moderation · summary"]
  end

  PG[("Postgres<br/>users, balls, predictions,<br/>chat, summaries")]
  BUS{{"Bus<br/>in-process or Redis pub/sub"}}
  LLM["Gemini"]

  UI -- HTTPS --> API
  UI <-- WebSocket --> HUB
  SIM -- "1 txn: insert ball + sim_state" --> PG
  SIM -- publish ball --> BUS
  BUS --> HUB
  HUB -- "replay seq > since" --> PG
  API --> PG
  API -- publish chat --> BUS
  AI --> LLM
  SIM -. "after publish (async)" .-> AI
  AI -- publish commentary / summary --> BUS
```

**One deployable.** Express serves the built React app, the REST API and the WebSocket on a single origin, so there's no CORS and no second service to keep alive. The same code runs as N instances when `REDIS_URL` is set (G1).

### Life of a ball

1. The simulator tick (every `SIM_INTERVAL_MS`, default 2.5 s) opens a transaction and takes the per-match advisory lock. It reads `matches.sim_state`, generates the delivery with the pure `bowl()` function, inserts the row with `seq = last_seq + 1`, and updates `last_seq` and `sim_state`. Then it commits.
2. It rebuilds the compact score from an in-memory copy of the current game's balls and **publishes** `{type:"ball", seq, ..., score, predictionOpen, serverTs}`.
3. Each instance's hub serialises the message once and writes the same string to every socket in that match's room.
4. Only after publishing does it fire the hooks: queue commentary, score a finished over, summarise a finished innings, send wicket pushes. All are fire-and-forget, so a slow LLM can never delay a ball.

## Data model

| Table | Key | Purpose |
|-------|-----|---------|
| `users` | `id`, unique `email` | bcrypt hash, `role` ∈ {fan, admin} (CHECK constraint) |
| `matches` | `id` (e.g. `demo`) | `last_seq` (feed head), `sim_state` JSONB (striker, bowler, over, game…), `sim_running` |
| `balls` | **PK (`match_id`, `seq`)** | one row per delivery, legal or not: `game`, `innings`, `over_no`, `ball_in_over`, `legal`, `runs_bat`, `extras`, `extra_type` (wd/nb/b/lb), wicket fields, `commentary`, `commentary_source` |
| `predictions` | **UNIQUE (`match_id`, `game`, `innings`, `over_no`, `user_id`)** | `bucket` (CHECK), `status` open/scored/void, `points`, `actual_runs` |
| `chat_messages` | `id` | `status` visible/blocked (blocked kept for audit, never shown) |
| `innings_summaries` | PK (`match_id`, `game`, `innings`) | summary + 3 highlights + source (ai/rules) |
| `push_subscriptions` | `endpoint` | Web Push subscriptions per match |

**The balls table is the single source of truth.** The scoreboard is never stored. `buildScorecard()` (pure, unit-tested) derives runs, wickets, legal-ball overs, run rate, batting and bowling cards, target and required rate from the rows, so it can't drift from the feed. The REST scorecard cache is keyed by `last_seq`, so it's never behind by a ball.

**Why `game`?** The demo match loops forever. Each loop is a new `game`, and `innings` stays 1 or 2 inside it. `seq` keeps increasing across games, so `since` replay works across loop boundaries.

**Extras:** `legal=false` for wides and no-balls, so they add runs but not balls. Wides aren't faced by the batter. Byes and leg-byes are legal but not charged to the bowler. Run outs aren't credited to the bowler.

## How a reconnecting fan gets missed balls (M3)

Client:
- The client tracks `lastSeq`, the highest ball applied.
- On reconnect (exponential backoff with jitter, or straight away on the browser `online` event) it opens `/ws?matchId=demo&since=<lastSeq>`.
- It applies a ball only if `seq === lastSeq + 1`. A duplicate (`seq <= lastSeq`) is dropped. A gap shouldn't happen, but if it does the client fetches `GET /balls?since=lastSeq` and applies those balls in order.

Server (`hub.js`), in this order:
1. **Join the room first**, in *replaying* mode: live messages for this socket are buffered, not sent.
2. Page through `SELECT … WHERE seq > since ORDER BY seq` (500 rows per page) and send each ball with `replay: true`.
3. Flush the buffer, **skipping balls whose seq was already replayed**.
4. Switch to live, and send `replay_done`.

Because the socket joins the room *before* reading the database, any ball committed during the replay is either in the read, in the buffer, or both (then de-duplicated by `seq`). It can't fall between the two. `ws.test.js` proves this by bowling 20 balls while a 300-ball replay is running.

Slow consumers: if a socket's `bufferedAmount` passes 1 MB it's terminated. The client reconnects and replays, which is cheaper than holding memory for a dead phone. A ping every 30 s drops half-open mobile connections.

## How we stop the AI from inventing stats (M6)

1. **Facts in, nothing else.** Every prompt gets a JSON object built from the `balls` table: one ball's facts for commentary, the derived scorecard for Ask. Players are fictional, so the model has no real-world record to "remember".
2. **Rules before the LLM.** Common questions (top scorer, best bowler, score, required rate, a named player, last wicket, who's batting/bowling, sixes/fours, extras, result) are answered by code straight from the scorecard. That's exact, instant, and works with no LLM.
3. **Refuse early.** Out-of-scope patterns (career, records, other tournaments, predictions about the future, weather/venue) are refused before any lookup. A name that isn't in the match data ("Virat Kohli", "how many did dhoni score") gets "there is no player called … in this match's data", not a guess.
4. **Validate the output.** For anything the LLM answers, every number in its text must appear in the facts (`onlyGroundedNumbers`). Otherwise we return the refusal, not the answer. The same check applies to each commentary line (against that one ball's facts) and to innings summaries. The model is also told to answer `{"answerable": false}` when the facts are insufficient.
5. **Prompt injection.** The user's question and chat messages are passed as JSON *data* fields, and the system prompt says to ignore instructions inside them. The output is constrained to JSON and length-limited.
6. **Degrade, don't fail.** A circuit breaker (backoff 30 s → 5 min after 429/5xx) means rate limits fall back to templates and rules instead of queueing.

Each answer carries `source` (`rules` / `ai` / `refusal`) and `basis` ("Game 12, data up to ball #4301"), shown in the UI so fans can see where an answer came from.

## Predictions: locking without races (M4)

- The over that's open is the next over not yet started, derived from `sim_state` plus "has any ball of the current over been stored?".
- `placePrediction` and the simulator's ball insert both take `pg_advisory_xact_lock(hashtext('match:'||id))`. So "has this over started?" and "insert the prediction" are atomic with respect to the first ball of the over: once that ball commits, the over is locked (409 `PREDICTION_LOCKED`).
- "One per fan per over" is a **database UNIQUE constraint** with `ON CONFLICT DO NOTHING` (409 `ALREADY_PREDICTED`). Ten concurrent identical requests produce exactly one 201 (tested).
- When the over completes (6th legal ball, or the innings ends mid-over), all open predictions are scored in one `UPDATE … FROM unnest()`. Points come from the single `pointsFor()` rule: **10 for the right bucket, 3 for the adjacent bucket, 0 otherwise**. Then a `leaderboard` message is published. Overs that are never bowled (innings ended early) are marked `void`.

## Chat (M5)

Order: validate → **rate limit** → moderate → store → publish. Rate limiting comes before moderation so a spammer can't burn LLM quota.
- **Rate limit:** a sliding window of 5 messages per 10 s per user. It's in memory for one instance, and an atomic Redis Lua script when scaled out (two instances can't both let the 6th message through). Returns 429 with `retryAfterMs`.
- **Moderation, layer 1:** a local word list that handles leetspeak, separators and repeated letters ("f.u.c.k", "b1tch", "fuuuck"), including common Hindi/Hinglish abuse. Short ambiguous words match whole words only, so "Dickwella" and "bc he played well" pass.
- **Moderation, layer 2:** an LLM classifier for threats, harassment, hate and doxxing that a word list can't see. The provider's own safety block counts as abusive.
- **Trade-off:** if the LLM is down, layer 2 *fails open* (layer 1 still applies) so chat stays usable. Blocked messages are stored with `status='blocked'` for audit and never broadcast.

## Scaling (G1) and what breaks first at 100,000 fans

**Today:** with `REDIS_URL` set, every instance subscribes to `kb:match:*`. A ball published by the simulator leader reaches every instance, and each fans it out to its own sockets. One instance holds a Redis lease (`SET NX PX`, renewed every 3 s) and runs the simulator. If it dies, another takes over within about 10 s and resumes from `sim_state`, without gaps or duplicate seqs (`scale.test.js` kills the leader to prove it).

**At 100k fans, in the order things break:**
1. **Reconnect storms hit Postgres first.** After a network blip, thousands of clients reconnect at once and each runs a `seq > since` query. The fix is an in-memory (or Redis) ring buffer of the last ~500 balls per match, so almost all replays never touch the database. Postgres is only needed for long gaps. Add a read replica for those.
2. **Per-instance socket and CPU limits.** One Node process handles roughly 10–20k idle sockets. At 1 ball every 2.5 s plus chat, fan-out is about 40k writes/s per 100k fans, so we'd run 6–10 instances behind a load balancer. Messages are serialised once per instance, not once per socket, which already helps.
3. **Chat volume.** 100k fans can't all read one firehose. We'd sample or shard chat rooms (e.g. 1,000 fans per room), batch chat broadcasts every 250 ms, and moderate asynchronously with a fast classifier.
4. **LLM cost and rate limits.** Commentary is already per-ball, not per-fan, and cached in `balls.commentary`. Ask answers would get a per-match cache keyed by (normalised question, last_seq), and the rule path already handles the common questions for free.
5. **Leaderboard.** `GROUP BY` over predictions per over becomes heavy. We'd move to a Redis sorted set (`ZINCRBY` when an over is scored, `ZREVRANGE` to read).
6. **The single simulator** is fine because it writes one row per 2.5 s. Real matches would replace it with an ingest service, and the same `seq` contract still holds.

## Trade-offs and decisions

| Decision | Why | Cost |
|----------|-----|------|
| Scoreboard derived from balls, not stored | can never disagree with the feed; easy to test | rebuilds a ~130-row game on each new seq (cached by `last_seq`) |
| Native `ws` instead of Socket.IO | the contract is plain WebSocket JSON; less magic to explain | we wrote heartbeat, backoff and replay ourselves |
| Simulator state in Postgres (`sim_state`) in the same txn as the ball | restart and failover resume exactly; no double-bowling | one extra UPDATE per ball |
| Advisory lock shared by ball insert and prediction | airtight "locked when the over starts" | brief serialisation per match (microseconds) |
| Rules first, LLM second for Ask | exact numbers, zero latency, works without quota | rules must be maintained for new intents |
| Commentary batched every 6 s | stays inside the Gemini free-tier RPM | AI lines arrive a few seconds after the ball (the ball itself is instant) |
| AI only while someone is watching (single instance) | saves quota on an always-on demo | unwatched balls get template lines |
| Moderation fails open on LLM outage | chat availability | subtle abuse could slip through during an outage (word list still applies) |
| Idle pause (`IDLE_PAUSE_MS`) | free DB tiers bill compute hours; a 24/7 writer would exceed them | the demo is paused when nobody's around; it resumes on the first request |
| Fictional players | the model can't leak real-world stats | less "real" feel |
| Substring blocklist | catches obfuscations | Scunthorpe-style false positives (documented in tests) |

## Security notes

- bcrypt (cost 10), HS256 JWT (7 days). The role is re-read from the database on every request, so a demotion takes effect immediately. Signup ignores any `role` field.
- The server refuses to boot in production without a 32+ character `JWT_SECRET`.
- Login is rate limited (20/min/IP), Ask is rate limited (10/min/user or IP), and the JSON body limit is 16 KB.
- All SQL is parameterised. CHECK constraints guard enums. Errors never leak stack traces.
- No secrets in the repo: `.env*` is git-ignored, and `.env.example` holds placeholders only.

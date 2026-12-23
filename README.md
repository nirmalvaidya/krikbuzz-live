# Krikbuzz Live

A real-time cricket match centre: live scoreboard, ball-by-ball feed with AI commentary, over-by-over predictions with a live leaderboard, moderated fan chat, and "Ask the match" answers grounded only in stored data.

- **Live link:** https://krikbuzz-live-uslb.onrender.com (always-live demo match: [/match/demo](https://krikbuzz-live-uslb.onrender.com/match/demo))
- **Architecture, data model, trade-offs:** [ARCHITECTURE.md](ARCHITECTURE.md)

## Test logins

| admin | `admin@krikbuzz.dev` | `your-real-admin-password` |
| fan   | `fan@krikbuzz.dev`   | `your-real-fan-password`   |

Anyone can also sign up as a fan. Admin accounts can only be created via env vars; `POST /api/auth/signup` always creates a `fan`, even if the body says `"role": "admin"`.

## Feature status

| ID | Requirement | Status | Where |
|----|-------------|--------|-------|
| M1 | Auth + roles (fan/admin) enforced on server | ✅ | `server/src/auth.js` |
| M2 | Every delivery stored with `seq`; scoreboard (runs, wkts, legal-ball overs, RR) correct to the ball | ✅ | `server/src/cricket/engine.js` |
| M3 | WS fan-out < 1 s; reconnect with `since` replays missed balls in order before live | ✅ | `server/src/realtime/hub.js` |
| M4 | Predictions: lock at over start, one per fan per over, 10/3/0 scoring, live leaderboard | ✅ | `server/src/services/predictions.js` |
| M5 | Realtime chat, 5 msgs / 10 s rate limit (429), AI moderation (422) | ✅ | `server/src/services/chat.js`, `server/src/ai/moderation.js` |
| M6a | One AI commentary line per ball, from ball data only, never blocks the feed | ✅ | `server/src/ai/commentary.js` |
| M6b | Ask the match: grounded answers, no invented numbers, refuses the unanswerable | ✅ | `server/src/ai/ask.js` |
| M7 | Responsive mobile UI, loading/empty/error states, keyboard + screen reader basics | ✅ | `client/src` |
| G1 | WS hub across 2 instances with Redis pub/sub (+ simulator leader election) | ✅ tested locally (`test/scale.test.js`); live deployment is single-instance | `server/src/realtime/bus.js`, `leader.js` |
| G2 | AI innings summary with 3 highlights | ✅ | `server/src/ai/summary.js` |
| Bonus | Push notifications for wickets (Web Push) | ✅ when VAPID keys are set | `server/src/services/push.js`, `client/public/sw.js` |
| Bonus | PWA, offline scorecard | ✅ | `client/public/sw.js`, `client/src/useMatch.js` |
| Bonus | Voice "Ask the match" | ✅ Chrome/Edge/Safari (Web Speech API) | `client/src/components/Ask.jsx` |

## API contract

| Method | Path | Auth | Notes |
|--------|------|------|-------|
| GET | `/api/health` | – | `{ "status": "ok" }` exactly |
| POST | `/api/auth/signup` | – | `{email,password,name}` → `201 { token, user }` |
| POST | `/api/auth/login` | – | `{email,password}` → `200 { token, user }` |
| GET | `/api/auth/me` | Bearer | current user |
| GET | `/api/matches` | – | list with live score |
| GET | `/api/matches/:id` | – | scorecard, compact score, `predictionOpen` |
| GET | `/api/matches/:id/balls?since=<seq>` | – | `{ balls: [...] }` every ball with `seq > since`, ascending |
| WS | `/ws?matchId=<id>&since=<seq>` | – | `{"type":"ball","seq":n,...}`; replay first, then live |
| POST | `/api/matches/:id/predictions` | fan | `{innings, over, bucket}`, bucket `0-5` \| `6-10` \| `11+` |
| GET | `/api/matches/:id/predictions/me` | fan | my picks + open over |
| GET | `/api/matches/:id/leaderboard` | optional | `{ leaderboard, me, players }` |
| GET / POST | `/api/matches/:id/chat` | POST: fan | `{text}` → 201; 429 rate limited; 422 blocked |
| POST | `/api/matches/:id/ask` | optional | `{question}` → `{ answer, source, basis }` |
| POST | `/api/matches/:id/simulate` | **admin** | `{action: start\|stop\|step\|new-game, intervalMs?}` |

WebSocket message types: `hello`, `ball` (has `seq`, `score`, `predictionOpen`, `serverTs`; replayed balls have `replay: true`), `replay_done`, `commentary`, `chat`, `over_scored`, `leaderboard`, `summary`.

Errors are always `{ "error": { "code", "message" } }`. Status codes: 400 validation, 401 no/invalid token, 403 wrong role, 404 unknown match, 409 duplicate/locked prediction, 422 moderated, 429 rate limited.

## Run locally

Needs Node 20+ and Postgres (Redis optional).

```bash
cp .env.example server/.env          # then edit DATABASE_URL, JWT_SECRET, ADMIN_*
npm ci --prefix server && npm ci --prefix client
npm run dev:server                   # API + WS + simulator on :8080 (reads server/.env via your shell/env)
npm run dev:client                   # Vite on :5173, proxies /api and /ws to :8080
```

The server reads plain environment variables. Load `server/.env` with `node --env-file=.env src/index.js` (Node 20.6+), or export the variables in your shell.

Production-style: `npm run build && npm start`. Express serves the built client, so it's one origin for the UI, the API and the WebSocket.

## Tests

```bash
createdb krikbuzz_test                       # or set TEST_DATABASE_URL
npm test                                     # 32 tests: unit, contract, WebSocket, 2-instance Redis
node scripts/loadtest.mjs https://<your-app> 50 30   # 50 live WS clients for 30 s + reconnect check
```

| Suite | What it proves |
|-------|----------------|
| `engine.test.js` | legal-ball overs, extras, bowler/batter attribution, run outs, chase maths, 10/3/0 scoring |
| `simulator.test.js` | 5,000 deliveries: ≤6 legal balls/over, no consecutive overs by a bowler, innings end rules, engine totals == simulator totals, determinism |
| `guardrails.test.js` | number grounding check, moderation (incl. obfuscation, false-positive cases), template commentary, unknown-player refusal, sliding-window limiter |
| `api.test.js` | every contract endpoint, role enforcement, prediction lock + scoring + concurrent duplicates, chat 201/422/429, ask refusals, LLM invented-number rejection |
| `ws.test.js` | 50 clients < 1 s, reconnect replay in order, no loss/dup for balls bowled *during* a replay |
| `scale.test.js` | 2 server processes + Redis: one simulator, same stream on both, chat crosses instances, leader failover without gaps |

## Deploy (Render + Neon, free tier)

1. **Database:** create a free Postgres project on [Neon](https://neon.com) and copy the connection string (`...?sslmode=require`). Don't use Render's free Postgres: it expires after 30 days.
2. **Groq key:** create one at https://console.groq.com/keys, then check it works: `GROQ_API_KEY=... npm run check:llm`. Set `GROQ_MODEL` to a model your key lists (we use `openai/gpt-oss-20b`).
3. **Render:** New → Blueprint → pick this repo (uses `render.yaml`), or New → Web Service with build `npm run build`, start `npm start`, health check `/api/health`.
4. Set env vars: `DATABASE_URL`, `GROQ_API_KEY` (or `GEMINI_API_KEY`), `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `DEMO_FAN_EMAIL`, `DEMO_FAN_PASSWORD` (`JWT_SECRET` is auto-generated by the blueprint).
5. **Keep it awake:** Render's free web services sleep after 15 minutes with no traffic and take about a minute to wake. Either use the Starter plan, or point an uptime monitor at `/api/health` every 5 minutes. With `IDLE_PAUSE_MS=600000` the simulator pauses when nobody is using the app, so the free database can scale to zero. The first real visitor resumes it within one ball.
6. Optional: `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` (`npx web-push generate-vapid-keys`) to enable wicket push notifications.

## AI usage log

> Fill this in honestly. The walkthrough will test that you understand every line.

| Date | Tool | What I used it for | What I changed / verified myself |
|------|------|--------------------|----------------------------------|
| 21 Dec | Claude | Initial implementation of server, client, tests, and docs from the problem statement | … |
| | | | |
| 22–23 Dec | Claude | UI redesign (sports-app layout, team badges, batter/bowler tables, commentary calls), faster first load, animations, featured home page | Found and fixed the score display bug (duplicate React keys); measured 1.2–1.7 s loads and moved the database to Neon Singapore next to Render; restored Render auto-deploy after an accidental rollback; switched the LLM from Gemini (blocked on my account) to Groq |

**AI inside the product.** The provider is selected by env: `GROQ_API_KEY` → Groq (default model `llama-3.1-8b-instant`), `GEMINI_API_KEY` → Gemini, or any OpenAI-compatible API via `OPENAI_COMPAT_*`. All providers share the same JSON-mode prompts and guardrails:
- **Commentary:** batched (one call per ~6 s, up to 8 balls), JSON output, every number validated against that ball's data, template fallback.
- **Ask the match:** rule-based answers for common intents; LLM only for the rest, with the scorecard as its only context, and output numbers validated.
- **Moderation:** local word list first, then LLM classification. A provider safety block counts as "abusive".
- **Innings summary:** facts in, numbers validated, rule-based fallback.
- With no key (or when rate limited), every feature degrades to its rule-based path, and the app keeps working.

-- Krikbuzz Live schema. Idempotent: run at every boot.

CREATE TABLE IF NOT EXISTS users (
  id            BIGSERIAL PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name          TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One row per match. sim_state holds the simulator's resumable state
-- (striker, bowler, game number...) and is written in the same transaction as each ball.
CREATE TABLE IF NOT EXISTS matches (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  team_a      TEXT NOT NULL,
  team_b      TEXT NOT NULL,
  last_seq    BIGINT NOT NULL DEFAULT 0,
  sim_state   JSONB,
  sim_running BOOLEAN NOT NULL DEFAULT false,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Every delivery, legal or not. (match_id, seq) is the global order of the feed.
-- game = which loop of the demo match; innings = 1 or 2 inside that game; over_no is 1-based.
CREATE TABLE IF NOT EXISTS balls (
  match_id      TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  seq           BIGINT NOT NULL,
  game          INT NOT NULL,
  innings       INT NOT NULL CHECK (innings IN (1, 2)),
  over_no       INT NOT NULL,
  ball_in_over  INT NOT NULL,          -- legal balls bowled in this over after this delivery (0-6)
  legal         BOOLEAN NOT NULL,
  batting_team  TEXT NOT NULL,
  bowling_team  TEXT NOT NULL,
  batter        TEXT NOT NULL,
  non_striker   TEXT NOT NULL,
  bowler        TEXT NOT NULL,
  runs_bat      INT NOT NULL DEFAULT 0,
  extras        INT NOT NULL DEFAULT 0,
  extra_type    TEXT CHECK (extra_type IN ('wd', 'nb', 'b', 'lb')),
  is_wicket     BOOLEAN NOT NULL DEFAULT false,
  wicket_kind   TEXT,
  dismissed     TEXT,
  fielder       TEXT,
  commentary    TEXT,
  commentary_source TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, seq)
);
CREATE INDEX IF NOT EXISTS balls_game_idx ON balls (match_id, game, innings, over_no);

CREATE TABLE IF NOT EXISTS predictions (
  id         BIGSERIAL PRIMARY KEY,
  match_id   TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game       INT NOT NULL,
  innings    INT NOT NULL,
  over_no    INT NOT NULL,
  bucket     TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  status     TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'scored', 'void')),
  actual_runs INT,
  points     INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- The database itself enforces "one prediction per fan per over".
  UNIQUE (match_id, game, innings, over_no, user_id)
);
CREATE INDEX IF NOT EXISTS predictions_lb_idx ON predictions (match_id, user_id);

CREATE TABLE IF NOT EXISTS chat_messages (
  id         BIGSERIAL PRIMARY KEY,
  match_id   TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text       TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'visible' CHECK (status IN ('visible', 'blocked')),
  reason     TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_match_idx ON chat_messages (match_id, id DESC);

CREATE TABLE IF NOT EXISTS innings_summaries (
  match_id   TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  game       INT NOT NULL,
  innings    INT NOT NULL,
  summary    TEXT NOT NULL,
  highlights JSONB NOT NULL,
  source     TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, game, innings)
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint   TEXT PRIMARY KEY,
  match_id   TEXT NOT NULL,
  keys       JSONB NOT NULL,
  user_id    BIGINT REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

// Boots the real server (real Postgres, simulator stepped manually) on a random port.
import pg from 'pg';

export const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://postgres@localhost:5432/krikbuzz_test';

// Set at module load: test files import this helper FIRST, so src/config.js sees these values.
export const TEST_ENV = {
  NODE_ENV: 'test',
  DATABASE_URL: TEST_DB,
  PORT: '0',
  SIMULATOR_ENABLED: 'false', // tests bowl balls explicitly with sim.step()
  OVERS_PER_INNINGS: '2',
  LLM_PROVIDER: 'mock',
  COMMENTARY_FLUSH_MS: '200',
  ADMIN_EMAIL: 'admin@test.dev',
  ADMIN_PASSWORD: 'admin-pass-123',
  REDIS_URL: '',
};
Object.assign(process.env, TEST_ENV);

export async function resetDb() {
  const c = new pg.Client({ connectionString: TEST_DB });
  await c.connect();
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await c.end();
}

export async function boot() {
  await resetDb();
  const { start } = await import('../src/index.js');
  const app = await start();
  const port = app.server.address().port;
  return { ...app, base: `http://localhost:${port}`, wsBase: `ws://localhost:${port}` };
}

export async function api(base, method, path, { body, token } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, body: json };
}

export async function signup(base, name = 'Fan') {
  const email = `${name.toLowerCase().replace(/\W/g, '')}-${Math.random().toString(36).slice(2, 8)}@test.dev`;
  const r = await api(base, 'POST', '/api/auth/signup', { body: { email, password: 'password123', name } });
  return { ...r.body, email };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function waitFor(fn, { timeout = 5000, every = 50 } = {}) {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('waitFor timed out');
    await sleep(every);
  }
}

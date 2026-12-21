// Small fetch wrapper: JSON in/out, bearer token, typed errors.
const TOKEN_KEY = 'kb.token';
const USER_KEY = 'kb.user';

export const session = {
  get token() { try { return localStorage.getItem(TOKEN_KEY); } catch { return null; } },
  get user() { try { return JSON.parse(localStorage.getItem(USER_KEY) || 'null'); } catch { return null; } },
  save(token, user) { try { localStorage.setItem(TOKEN_KEY, token); localStorage.setItem(USER_KEY, JSON.stringify(user)); } catch { /* private mode */ } },
  clear() { try { localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(USER_KEY); } catch { /* ignore */ } },
};

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error?.message || `Request failed (${status})`);
    this.status = status;
    this.code = body?.error?.code;
    this.body = body;
  }
}

export async function api(path, { method = 'GET', body, signal } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (session.token) headers.authorization = `Bearer ${session.token}`;
  let res;
  try {
    res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new ApiError(0, { error: { code: 'NETWORK', message: "You're offline or the server can't be reached." } });
  }
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && session.token && json?.error?.code === 'INVALID_TOKEN') session.clear();
    throw new ApiError(res.status, json);
  }
  return json;
}

export function wsUrl(matchId, since) {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const q = new URLSearchParams({ matchId });
  if (since !== null && since !== undefined) q.set('since', String(since));
  return `${proto}://${location.host}/ws?${q}`;
}

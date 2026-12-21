import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { Router } from 'express';
import { query } from './db.js';
import { config } from './config.js';
import { HttpError, ah } from './http.js';
import { createLimiter } from './services/rateLimit.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role });

export function signToken(user) {
  // The role is in the token, but the server re-reads the user from the DB on every request,
  // so demoting an admin takes effect immediately.
  return jwt.sign({ sub: String(user.id), role: user.role }, config.jwtSecret, { expiresIn: config.jwtTtl, algorithm: 'HS256' });
}

async function loadUserFromToken(header) {
  if (!header?.startsWith('Bearer ')) return null;
  let payload;
  try {
    payload = jwt.verify(header.slice(7), config.jwtSecret, { algorithms: ['HS256'] });
  } catch {
    throw new HttpError(401, 'INVALID_TOKEN', 'Token is invalid or expired');
  }
  const { rows } = await query('SELECT id, email, name, role FROM users WHERE id = $1', [Number(payload.sub)]);
  if (!rows[0]) throw new HttpError(401, 'INVALID_TOKEN', 'User no longer exists');
  return rows[0];
}

/** Attaches req.user when a valid token is present; anonymous otherwise. */
export const optionalAuth = ah(async (req, _res, next) => {
  req.user = await loadUserFromToken(req.headers.authorization);
  next();
});

export const requireAuth = ah(async (req, _res, next) => {
  req.user = await loadUserFromToken(req.headers.authorization);
  if (!req.user) throw new HttpError(401, 'AUTH_REQUIRED', 'Log in to do this');
  next();
});

export const requireRole = (role) => (req, _res, next) => {
  if (!req.user) return next(new HttpError(401, 'AUTH_REQUIRED', 'Log in to do this'));
  if (req.user.role !== role) return next(new HttpError(403, 'FORBIDDEN', `Requires role ${role}`));
  next();
};

export async function createUser({ email, password, name, role = 'fan' }) {
  const hash = await bcrypt.hash(password, 10);
  const { rows } = await query(
    `INSERT INTO users (email, password_hash, name, role) VALUES ($1, $2, $3, $4)
     ON CONFLICT (email) DO NOTHING RETURNING id, email, name, role`,
    [email.toLowerCase(), hash, name, role],
  );
  return rows[0] || null;
}

/** Seed admin / demo fan from env vars (never from code). Re-running keeps them in sync. */
export async function seedUsers() {
  const { adminEmail, adminPassword, fanEmail, fanPassword } = config.seed;
  const upsert = async (email, password, name, role) => {
    if (!email || !password) return;
    const hash = await bcrypt.hash(password, 10);
    await query(
      `INSERT INTO users (email, password_hash, name, role) VALUES ($1, $2, $3, $4)
       ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = EXCLUDED.role`,
      [email.toLowerCase(), hash, name, role],
    );
  };
  await upsert(adminEmail, adminPassword, 'Match Admin', 'admin');
  await upsert(fanEmail, fanPassword, 'Demo Fan', 'fan');
}

const loginLimiter = createLimiter({ limit: 20, windowMs: 60_000, prefix: 'login' });

export function authRouter() {
  const r = Router();

  r.post('/signup', ah(async (req, res) => {
    const { email, password, name } = req.body || {};
    if (typeof email !== 'string' || !EMAIL_RE.test(email)) throw new HttpError(400, 'INVALID_EMAIL', 'A valid email is required');
    if (typeof password !== 'string' || password.length < 8 || password.length > 128) throw new HttpError(400, 'WEAK_PASSWORD', 'Password must be 8-128 characters');
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 60) throw new HttpError(400, 'INVALID_NAME', 'Name is required (max 60 characters)');
    // Role is never taken from the request: every signup is a fan.
    const user = await createUser({ email: email.trim(), password, name: name.trim(), role: 'fan' });
    if (!user) throw new HttpError(409, 'EMAIL_TAKEN', 'An account with this email already exists');
    res.status(201).json({ token: signToken(user), user: publicUser(user) });
  }));

  r.post('/login', ah(async (req, res) => {
    const rl = await loginLimiter.hit(req.ip);
    if (!rl.ok) throw new HttpError(429, 'RATE_LIMITED', 'Too many login attempts, try again shortly');
    const { email, password } = req.body || {};
    if (typeof email !== 'string' || typeof password !== 'string') throw new HttpError(400, 'INVALID_INPUT', 'email and password are required');
    const { rows } = await query('SELECT * FROM users WHERE email = $1', [email.trim().toLowerCase()]);
    const user = rows[0];
    // Same error for unknown email and wrong password: don't reveal which accounts exist.
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
    }
    res.json({ token: signToken(user), user: publicUser(user) });
  }));

  r.get('/me', requireAuth, (req, res) => res.json({ user: publicUser(req.user) }));
  return r;
}

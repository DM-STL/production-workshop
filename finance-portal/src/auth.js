import crypto from 'node:crypto';
import { ROLES, KEY_ROLES } from './rbac.js';

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };
export const SESSION_COOKIE = 'fp_session';
export const SESSION_IDLE_MS = 30 * 60 * 1000; // sign out after 30 min of inactivity
export const SESSION_MAX_MS = 8 * 60 * 60 * 1000; // hard limit 8 hours

export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

// ---------- Passwords ----------
export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, SCRYPT.keylen, SCRYPT);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export function verifyPassword(password, stored) {
  const [alg, saltHex, hashHex] = String(stored).split('$');
  if (alg !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length, SCRYPT);
  return crypto.timingSafeEqual(expected, actual);
}

// Burn the same CPU when the account doesn't exist, so timing doesn't reveal valid emails.
const DUMMY_HASH = hashPassword(randomToken());

export function passwordProblem(pw) {
  if (typeof pw !== 'string' || pw.length < 12) return 'Password must be at least 12 characters.';
  if (pw.length > 200) return 'Password is too long.';
  return null;
}

// ---------- Access keys ----------
export function generateAccessKey() {
  const raw = `fpk_${randomToken(24)}`;
  return { raw, hash: sha256(raw), prefix: raw.slice(0, 10) };
}

// ---------- Rate limiting for sign-in ----------
export function createLoginLimiter({ max = 8, windowMs = 15 * 60 * 1000 } = {}) {
  const hits = new Map();
  const prune = (now) => {
    for (const [k, v] of hits) if (now - v.start > windowMs) hits.delete(k);
  };
  return {
    blocked(key) {
      const now = Date.now();
      prune(now);
      const h = hits.get(key);
      return !!h && h.count >= max;
    },
    fail(key) {
      const now = Date.now();
      const h = hits.get(key);
      if (!h || now - h.start > windowMs) hits.set(key, { start: now, count: 1 });
      else h.count++;
    },
    reset(key) {
      hits.delete(key);
    },
  };
}

// ---------- Sessions ----------
export function createSession(db, { userId = null, keyId = null, ip = null }) {
  const token = randomToken();
  const csrf = randomToken();
  const now = Date.now();
  db.prepare(
    'INSERT INTO sessions (token_hash, user_id, key_id, csrf, created_at, last_seen, ip) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(sha256(token), userId, keyId, csrf, now, now, ip);
  return { token, csrf };
}

export function destroySession(db, token) {
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
}

export function cookieOptions(config) {
  return {
    httpOnly: true,
    sameSite: 'strict',
    secure: config.secureCookies,
    path: '/',
    maxAge: SESSION_MAX_MS,
  };
}

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/**
 * Resolve the request's session into a "principal": who is acting, with which role,
 * restricted to which team and (for keys) which projects.
 */
export function loadPrincipal(db, req) {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (!token) return null;
  const s = db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(sha256(token));
  if (!s) return null;
  const now = Date.now();
  if (now - s.last_seen > SESSION_IDLE_MS || now - s.created_at > SESSION_MAX_MS) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(s.token_hash);
    return null;
  }

  let principal = null;
  if (s.user_id) {
    const u = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(s.user_id);
    if (u && ROLES.includes(u.role)) {
      principal = {
        kind: 'user',
        id: u.id,
        name: u.name,
        email: u.email,
        role: u.role,
        teamId: u.team_id ?? null,
        projectScope: null,
      };
    }
  } else if (s.key_id) {
    const k = db.prepare('SELECT * FROM access_keys WHERE id = ? AND revoked = 0').get(s.key_id);
    if (k && KEY_ROLES.includes(k.role) && new Date(k.expires_at).getTime() > now) {
      principal = {
        kind: 'key',
        id: k.id,
        name: k.label,
        email: null,
        role: k.role,
        teamId: k.team_id ?? null,
        projectScope: k.project_ids ? JSON.parse(k.project_ids) : null,
        expiresAt: k.expires_at,
      };
    }
  }
  if (!principal) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(s.token_hash);
    return null;
  }
  db.prepare('UPDATE sessions SET last_seen = ? WHERE token_hash = ?').run(now, s.token_hash);
  principal.csrf = s.csrf;
  principal.sessionToken = token;
  return principal;
}

export function csrfOk(principal, req) {
  const sent = req.get('x-csrf-token') || '';
  const a = Buffer.from(sent);
  const b = Buffer.from(principal.csrf);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export { DUMMY_HASH };

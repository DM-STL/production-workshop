import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';
import { createApi } from './api.js';
import { hashPassword, passwordProblem } from './auth.js';
import { seedDemo } from './seed.js';

const here = path.dirname(fileURLToPath(import.meta.url));

export function loadConfig(env = process.env) {
  const production = env.NODE_ENV === 'production';
  return {
    port: Number(env.PORT) || 3000,
    dbFile: env.DB_FILE || path.join(here, '..', 'data', 'portal.db'),
    production,
    secureCookies: env.COOKIE_SECURE ? env.COOKIE_SECURE === '1' : production,
    trustProxy: env.TRUST_PROXY || false,
    seedDemo: env.SEED_DEMO === '1',
  };
}

export function createApp(db, config) {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', config.trustProxy);

  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy':
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; " +
        "font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Resource-Policy': 'same-origin',
    });
    if (config.production) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  });

  app.use('/api', express.json({ limit: '100kb' }), createApi(db, config));
  app.use(express.static(path.join(here, '..', 'public'), { index: 'index.html', maxAge: config.production ? '1h' : 0 }));
  app.get('*', (req, res) => res.sendFile(path.join(here, '..', 'public', 'index.html')));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    let status = err.status || err.statusCode || 500;
    if (err.type === 'entity.parse.failed') status = 400;
    if (status >= 500) console.error(err);
    const message = status >= 500 ? 'Something went wrong on our side.' : err.type === 'entity.parse.failed' ? 'Malformed request.' : err.message;
    res.status(status).json({ error: message });
  });
  return app;
}

/** Create the first admin from ADMIN_EMAIL / ADMIN_PASSWORD when the database has no users. */
function bootstrapAdmin(db, env) {
  const count = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  if (count > 0 || !env.ADMIN_EMAIL) return;
  const problem = passwordProblem(env.ADMIN_PASSWORD);
  if (problem) throw new Error(`ADMIN_PASSWORD: ${problem}`);
  db.prepare("INSERT INTO users (email, name, role, password_hash) VALUES (?, ?, 'admin', ?)").run(
    env.ADMIN_EMAIL.toLowerCase(),
    env.ADMIN_NAME || 'Administrator',
    hashPassword(env.ADMIN_PASSWORD),
  );
  console.log(`Created admin account ${env.ADMIN_EMAIL}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const config = loadConfig();
  const db = openDb(config.dbFile);
  bootstrapAdmin(db, process.env);
  if (config.seedDemo) seedDemo(db, { log: true });
  if (db.prepare('SELECT COUNT(*) AS n FROM users').get().n === 0)
    console.warn('No users yet. Set ADMIN_EMAIL and ADMIN_PASSWORD, run `npm run create-admin`, or start with SEED_DEMO=1.');
  setInterval(() => db.prepare('DELETE FROM sessions WHERE last_seen < ?').run(Date.now() - 8 * 3600e3), 15 * 60e3).unref();
  createApp(db, config).listen(config.port, () => console.log(`Portal running at http://localhost:${config.port}`));
}

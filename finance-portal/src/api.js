import express from 'express';
import { audit, getSettings, tx } from './db.js';
import {
  SESSION_COOKIE,
  DUMMY_HASH,
  cookieOptions,
  createSession,
  csrfOk,
  destroySession,
  generateAccessKey,
  hashPassword,
  loadPrincipal,
  passwordProblem,
  sha256,
  verifyPassword,
  createLoginLimiter,
} from './auth.js';
import { ROLES, KEY_ROLES, ROLE_LABELS, can, canSeeProject, canSeeRequest, permissionsFor, visibleProjectIds, viewLevel } from './rbac.js';
import { projectView } from './finance.js';
import { HttpError, bad, forbidden, notFound, str, num, oneOf, id, date, period, color } from './validate.js';

const HEALTH = ['on_track', 'at_risk', 'off_track', 'complete'];
const MILESTONE_STATUS = ['pending', 'in_progress', 'done', 'late'];
const REQUEST_TYPES = ['question', 'info_request', 'data_input'];
const REQUEST_STATUS = ['open', 'answered', 'closed', 'pending_approval', 'approved', 'rejected'];

export function createApi(db, config) {
  const r = express.Router();
  const limiter = createLoginLimiter();
  const actorOf = (p) => (p.kind === 'user' ? `user:${p.email}` : `key:${p.name} (#${p.id})`);
  const log = (req, action, target, detail) =>
    audit(db, { actor: req.principal ? actorOf(req.principal) : 'anonymous', action, target, detail, ip: req.ip });

  // --- Session + CSRF middleware ---
  r.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    req.principal = loadPrincipal(db, req);
    next();
  });
  const requireAuth = (req, res, next) => {
    if (!req.principal) return next(new HttpError(401, 'Please sign in.'));
    if (!['GET', 'HEAD'].includes(req.method) && !csrfOk(req.principal, req))
      return next(new HttpError(403, 'Security token missing or invalid. Reload the page and try again.'));
    next();
  };
  const requirePerm = (perm) => (req, res, next) => (can(req.principal, perm) ? next() : next(forbidden()));

  // --- Public ---
  r.get('/branding', (req, res) => {
    const s = getSettings(db);
    res.json({ orgName: s.org_name, productName: s.product_name, accentColor: s.accent_color });
  });

  const startSession = (req, res, { userId, keyId }) => {
    const { token } = createSession(db, { userId, keyId, ip: req.ip });
    res.cookie(SESSION_COOKIE, token, cookieOptions(config));
  };

  r.post('/auth/login', (req, res) => {
    const email = str(req.body?.email, 'Email', { max: 254 }).toLowerCase();
    const password = str(req.body?.password, 'Password', { max: 200 });
    const key = `pw:${req.ip}:${email}`;
    if (limiter.blocked(key) || limiter.blocked(`ip:${req.ip}`))
      throw new HttpError(429, 'Too many attempts. Wait 15 minutes and try again.');
    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    const ok = verifyPassword(password, user ? user.password_hash : DUMMY_HASH) && user && user.active;
    if (!ok) {
      limiter.fail(key);
      limiter.fail(`ip:${req.ip}`);
      audit(db, { actor: `anonymous`, action: 'auth.login_failed', target: email, ip: req.ip });
      throw new HttpError(401, 'Email or password is incorrect.');
    }
    limiter.reset(key);
    startSession(req, res, { userId: user.id });
    audit(db, { actor: `user:${user.email}`, action: 'auth.login', ip: req.ip });
    res.json({ ok: true });
  });

  r.post('/auth/key', (req, res) => {
    const raw = str(req.body?.key, 'Access key', { max: 100 });
    const ipKey = `key:${req.ip}`;
    if (limiter.blocked(ipKey)) throw new HttpError(429, 'Too many attempts. Wait 15 minutes and try again.');
    const k = db.prepare('SELECT * FROM access_keys WHERE key_hash = ?').get(sha256(raw));
    if (!k || k.revoked || new Date(k.expires_at).getTime() <= Date.now() || !KEY_ROLES.includes(k.role)) {
      limiter.fail(ipKey);
      audit(db, { actor: 'anonymous', action: 'auth.key_failed', target: raw.slice(0, 10), ip: req.ip });
      throw new HttpError(401, 'That access key is invalid, expired, or revoked.');
    }
    db.prepare("UPDATE access_keys SET last_used_at = datetime('now') WHERE id = ?").run(k.id);
    startSession(req, res, { keyId: k.id });
    audit(db, { actor: `key:${k.label} (#${k.id})`, action: 'auth.key_login', ip: req.ip });
    res.json({ ok: true });
  });

  r.post('/auth/logout', (req, res) => {
    if (req.principal) {
      log(req, 'auth.logout');
      destroySession(db, req.principal.sessionToken);
    }
    res.clearCookie(SESSION_COOKIE, { ...cookieOptions(config), maxAge: undefined });
    res.json({ ok: true });
  });

  // --- Everything below requires a session ---
  r.use(requireAuth);

  r.get('/me', (req, res) => {
    const p = req.principal;
    const team = p.teamId ? db.prepare('SELECT name FROM teams WHERE id = ?').get(p.teamId) : null;
    const s = getSettings(db);
    res.json({
      kind: p.kind,
      name: p.name,
      email: p.email,
      role: p.role,
      roleLabel: ROLE_LABELS[p.role],
      team: team?.name ?? null,
      teamId: p.teamId,
      view: viewLevel(p),
      expiresAt: p.expiresAt ?? null,
      permissions: permissionsFor(p),
      csrf: p.csrf,
      settings: {
        orgName: s.org_name,
        productName: s.product_name,
        accentColor: s.accent_color,
        investorDisclaimer: s.investor_disclaimer,
      },
    });
  });

  r.get('/teams', (req, res) => {
    res.json(db.prepare('SELECT id, name FROM teams ORDER BY name').all());
  });

  // ---------- Projects ----------
  r.get('/projects', (req, res) => {
    const ids = visibleProjectIds(db, req.principal);
    const list = ids.map((pid) => projectView(db, req.principal, pid, { detail: false })).filter(Boolean);
    list.sort((a, b) => a.code.localeCompare(b.code));
    res.json(list);
  });

  r.get('/projects/:id', (req, res) => {
    const pid = id(req.params.id);
    // 404 rather than 403 so people can't probe for projects they aren't cleared for.
    if (!canSeeProject(db, req.principal, pid)) throw notFound();
    res.json(projectView(db, req.principal, pid));
  });

  const projectFields = (b, partial) => {
    const f = {};
    const has = (k) => !partial || k in b;
    if (has('code')) f.code = str(b.code, 'Code', { max: 20 });
    if (has('name')) f.name = str(b.name, 'Name', { max: 120 });
    if (has('sponsor')) f.sponsor = str(b.sponsor, 'Sponsor', { max: 120, required: false });
    if (has('phase')) f.phase = str(b.phase, 'Phase', { max: 60, required: false });
    if (has('health')) f.health = oneOf(b.health ?? 'on_track', 'Health', HEALTH);
    if (has('startDate')) f.start_date = date(b.startDate, 'Start date');
    if (has('endDate')) f.end_date = date(b.endDate, 'End date');
    if (has('approvedBudget')) f.budget = num(b.approvedBudget ?? 0, 'Approved budget', { min: 0 });
    if (has('expectedNpv')) f.expected_npv = num(b.expectedNpv, 'Expected NPV', { required: false });
    if (has('irr')) f.irr = num(b.irr, 'IRR', { required: false, min: -100, max: 1000 });
    if (has('summary')) f.summary = str(b.summary, 'Summary', { max: 2000, required: false });
    if (has('internalNotes')) f.internal_notes = str(b.internalNotes, 'Internal notes', { max: 4000, required: false });
    if (has('investorVisible')) f.investor_visible = b.investorVisible ? 1 : 0;
    return f;
  };

  r.post('/projects', requirePerm('projects.edit'), (req, res) => {
    const f = projectFields(req.body || {}, false);
    if (db.prepare('SELECT 1 FROM projects WHERE code = ?').get(f.code)) throw bad('A project with that code already exists.');
    const cols = Object.keys(f);
    const info = db
      .prepare(`INSERT INTO projects (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
      .run(...cols.map((c) => f[c]));
    log(req, 'project.create', `project:${info.lastInsertRowid}`, { code: f.code });
    res.status(201).json({ id: Number(info.lastInsertRowid) });
  });

  r.patch('/projects/:id', requirePerm('projects.edit'), (req, res) => {
    const pid = id(req.params.id);
    if (!canSeeProject(db, req.principal, pid)) throw notFound();
    const f = projectFields(req.body || {}, true);
    const cols = Object.keys(f);
    if (!cols.length) throw bad('Nothing to update.');
    if (f.code && db.prepare('SELECT 1 FROM projects WHERE code = ? AND id <> ?').get(f.code, pid))
      throw bad('A project with that code already exists.');
    db.prepare(`UPDATE projects SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`).run(
      ...cols.map((c) => f[c]),
      pid,
    );
    log(req, 'project.update', `project:${pid}`, f);
    res.json({ ok: true });
  });

  r.put('/projects/:id/teams', requirePerm('projects.edit'), (req, res) => {
    const pid = id(req.params.id);
    if (!canSeeProject(db, req.principal, pid)) throw notFound();
    const teamIds = Array.isArray(req.body?.teamIds) ? req.body.teamIds.map((t) => id(t, 'team')) : null;
    if (!teamIds) throw bad('teamIds must be a list.');
    tx(db, () => {
      db.prepare('DELETE FROM project_teams WHERE project_id = ?').run(pid);
      const ins = db.prepare('INSERT INTO project_teams (project_id, team_id) SELECT ?, id FROM teams WHERE id = ?');
      for (const t of new Set(teamIds)) ins.run(pid, t);
    });
    log(req, 'project.teams', `project:${pid}`, { teamIds });
    res.json({ ok: true });
  });

  r.post('/projects/:id/lines', requirePerm('projects.edit'), (req, res) => {
    const pid = id(req.params.id);
    if (!canSeeProject(db, req.principal, pid)) throw notFound();
    const category = str(req.body?.category, 'Category', { max: 80 });
    const budget = num(req.body?.budget, 'Budget', { min: 0 });
    const teamId = req.body?.teamId ? id(req.body.teamId, 'team') : null;
    if (teamId && !db.prepare('SELECT 1 FROM teams WHERE id = ?').get(teamId)) throw bad('Unknown team.');
    const info = db.prepare('INSERT INTO budget_lines (project_id, team_id, category, budget) VALUES (?, ?, ?, ?)').run(pid, teamId, category, budget);
    log(req, 'line.create', `project:${pid}`, { category, budget, teamId });
    res.status(201).json({ id: Number(info.lastInsertRowid) });
  });

  r.put('/lines/:id/periods/:period', requirePerm('projects.edit'), (req, res) => {
    const lid = id(req.params.id);
    const per = period(req.params.period);
    const line = db.prepare('SELECT * FROM budget_lines WHERE id = ?').get(lid);
    if (!line || !canSeeProject(db, req.principal, line.project_id)) throw notFound();
    const actual = num(req.body?.actual, 'Actual', { required: false, min: 0 });
    const forecast = num(req.body?.forecast, 'Forecast', { required: false, min: 0 });
    upsertPeriod(lid, per, actual, forecast);
    log(req, 'line.period', `line:${lid}`, { period: per, actual, forecast });
    res.json({ ok: true });
  });

  function upsertPeriod(lineId, per, actual, forecast) {
    db.prepare(
      `INSERT INTO line_periods (line_id, period, actual, forecast) VALUES (?, ?, ?, ?)
       ON CONFLICT(line_id, period) DO UPDATE SET
         actual = excluded.actual,
         forecast = COALESCE(excluded.forecast, line_periods.forecast)`,
    ).run(lineId, per, actual, forecast);
    const line = db.prepare('SELECT project_id FROM budget_lines WHERE id = ?').get(lineId);
    db.prepare("UPDATE projects SET updated_at = datetime('now') WHERE id = ?").run(line.project_id);
  }

  r.post('/projects/:id/milestones', requirePerm('projects.edit'), (req, res) => {
    const pid = id(req.params.id);
    if (!canSeeProject(db, req.principal, pid)) throw notFound();
    const name = str(req.body?.name, 'Milestone', { max: 120 });
    const due = date(req.body?.dueDate, 'Due date');
    const status = oneOf(req.body?.status ?? 'pending', 'Status', MILESTONE_STATUS);
    const teamId = req.body?.teamId ? id(req.body.teamId, 'team') : null;
    const info = db.prepare('INSERT INTO milestones (project_id, team_id, name, due_date, status) VALUES (?, ?, ?, ?, ?)').run(pid, teamId, name, due, status);
    log(req, 'milestone.create', `project:${pid}`, { name });
    res.status(201).json({ id: Number(info.lastInsertRowid) });
  });

  r.patch('/milestones/:id', requirePerm('projects.edit'), (req, res) => {
    const mid = id(req.params.id);
    const m = db.prepare('SELECT * FROM milestones WHERE id = ?').get(mid);
    if (!m || !canSeeProject(db, req.principal, m.project_id)) throw notFound();
    const status = oneOf(req.body?.status, 'Status', MILESTONE_STATUS);
    db.prepare('UPDATE milestones SET status = ? WHERE id = ?').run(status, mid);
    log(req, 'milestone.update', `milestone:${mid}`, { status });
    res.json({ ok: true });
  });

  // ---------- Requests: questions, info requests, data inputs ----------
  const requestRow = (row, p) => ({
    id: row.id,
    projectId: row.project_id,
    projectCode: row.project_code ?? null,
    projectName: row.project_name ?? null,
    type: row.type,
    subject: row.subject,
    body: row.body,
    payload: row.payload ? JSON.parse(row.payload) : null,
    status: row.status,
    author: row.author_label,
    authorRole: row.author_role,
    team: row.team_name ?? null,
    mine: row.author_kind === p.kind && row.author_id === p.id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
  const REQ_SELECT = `SELECT rq.*, pr.code AS project_code, pr.name AS project_name, t.name AS team_name
    FROM requests rq LEFT JOIN projects pr ON pr.id = rq.project_id LEFT JOIN teams t ON t.id = rq.team_id`;

  r.get('/requests', (req, res) => {
    const p = req.principal;
    let rows = db.prepare(`${REQ_SELECT} ORDER BY rq.updated_at DESC, rq.id DESC`).all();
    rows = rows.filter((row) => canSeeRequest(db, p, row));
    if (req.query.status) rows = rows.filter((row) => row.status === req.query.status);
    if (req.query.project) rows = rows.filter((row) => String(row.project_id) === String(req.query.project));
    res.json(rows.map((row) => requestRow(row, p)));
  });

  r.post('/requests', requirePerm('requests.submit'), (req, res) => {
    const p = req.principal;
    const b = req.body || {};
    const type = oneOf(b.type, 'Type', REQUEST_TYPES);
    const projectId = b.projectId ? id(b.projectId, 'project') : null;
    if (projectId && !canSeeProject(db, p, projectId)) throw notFound();
    const subject = str(b.subject, 'Subject', { max: 160 });
    const body = str(b.body, 'Details', { max: 5000 });
    let payload = null;
    let status = 'open';
    if (type === 'data_input') {
      if (!can(p, 'inputs.submit')) throw forbidden();
      if (!projectId) throw bad('Choose the project this input is for.');
      const lineId = id(b.payload?.lineId, 'budget line');
      const line = db.prepare('SELECT * FROM budget_lines WHERE id = ?').get(lineId);
      // Teams may only submit figures for lines their own team owns.
      if (!line || line.project_id !== projectId || line.team_id !== p.teamId) throw bad('You can only submit figures for your own team’s budget lines.');
      const actual = num(b.payload?.actual, 'Actual', { required: false, min: 0 });
      const forecast = num(b.payload?.forecast, 'Forecast', { required: false, min: 0 });
      if (actual == null && forecast == null) throw bad('Enter an actual, a forecast, or both.');
      payload = { lineId, category: line.category, period: period(b.payload?.period), actual, forecast };
      status = 'pending_approval';
    }
    const info = db
      .prepare(
        `INSERT INTO requests (project_id, type, subject, body, payload, status, author_kind, author_id, author_label, author_role, team_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(projectId, type, subject, body, payload ? JSON.stringify(payload) : null, status, p.kind, p.id, p.name, p.role, p.teamId);
    log(req, `request.create.${type}`, `request:${info.lastInsertRowid}`, { projectId, subject });
    res.status(201).json({ id: Number(info.lastInsertRowid) });
  });

  const loadRequest = (req) => {
    const rid = id(req.params.id);
    const row = db.prepare(`${REQ_SELECT} WHERE rq.id = ?`).get(rid);
    if (!row || !canSeeRequest(db, req.principal, row)) throw notFound();
    return row;
  };

  r.get('/requests/:id', (req, res) => {
    const row = loadRequest(req);
    const triage = can(req.principal, 'requests.triage');
    const replies = db
      .prepare(`SELECT * FROM request_replies WHERE request_id = ? ${triage ? '' : 'AND internal = 0'} ORDER BY id`)
      .all(row.id)
      .map((x) => ({ id: x.id, author: x.author_label, authorRole: x.author_role, body: x.body, internal: !!x.internal, createdAt: x.created_at }));
    res.json({ ...requestRow(row, req.principal), replies });
  });

  r.post('/requests/:id/replies', (req, res) => {
    const row = loadRequest(req);
    const p = req.principal;
    const triage = can(p, 'requests.triage');
    if (!triage && !can(p, 'requests.submit')) throw forbidden();
    const body = str(req.body?.body, 'Reply', { max: 5000 });
    const internal = triage && !!req.body?.internal ? 1 : 0;
    db.prepare('INSERT INTO request_replies (request_id, author_label, author_role, body, internal) VALUES (?, ?, ?, ?, ?)').run(row.id, p.name, p.role, body, internal);
    let status = row.status;
    if (triage && !internal && row.status === 'open') status = 'answered';
    if (!triage && row.status === 'answered') status = 'open'; // follow-up reopens
    db.prepare("UPDATE requests SET status = ?, updated_at = datetime('now') WHERE id = ?").run(status, row.id);
    log(req, 'request.reply', `request:${row.id}`, { internal: !!internal });
    res.status(201).json({ ok: true, status });
  });

  r.post('/requests/:id/status', requirePerm('requests.triage'), (req, res) => {
    const row = loadRequest(req);
    const status = oneOf(req.body?.status, 'Status', ['open', 'answered', 'closed']);
    if (row.type === 'data_input') throw bad('Use approve or reject for data inputs.');
    db.prepare("UPDATE requests SET status = ?, updated_at = datetime('now') WHERE id = ?").run(status, row.id);
    log(req, 'request.status', `request:${row.id}`, { status });
    res.json({ ok: true });
  });

  r.post('/requests/:id/decision', requirePerm('inputs.approve'), (req, res) => {
    const row = loadRequest(req);
    if (row.type !== 'data_input' || row.status !== 'pending_approval') throw bad('Only pending data inputs can be approved or rejected.');
    const decision = oneOf(req.body?.decision, 'Decision', ['approve', 'reject']);
    const note = str(req.body?.note, 'Note', { max: 2000, required: decision === 'reject' });
    const p = req.principal;
    tx(db, () => {
      if (decision === 'approve') {
        const pl = JSON.parse(row.payload);
        const existing = db.prepare('SELECT * FROM line_periods WHERE line_id = ? AND period = ?').get(pl.lineId, pl.period);
        upsertPeriod(pl.lineId, pl.period, pl.actual ?? existing?.actual ?? null, pl.forecast ?? existing?.forecast ?? null);
      }
      db.prepare("UPDATE requests SET status = ?, updated_at = datetime('now') WHERE id = ?").run(decision === 'approve' ? 'approved' : 'rejected', row.id);
      const msg = decision === 'approve' ? `Approved and posted to the ledger.${note ? ` ${note}` : ''}` : `Rejected: ${note}`;
      db.prepare('INSERT INTO request_replies (request_id, author_label, author_role, body) VALUES (?, ?, ?, ?)').run(row.id, p.name, p.role, msg);
    });
    log(req, `input.${decision}`, `request:${row.id}`, row.payload);
    res.json({ ok: true });
  });

  // ---------- Access keys ----------
  r.get('/keys', requirePerm('keys.manage'), (req, res) => {
    const rows = db
      .prepare(
        `SELECT k.id, k.label, k.prefix, k.role, k.team_id, t.name AS team, k.project_ids, k.expires_at, k.revoked, k.created_at, k.last_used_at, u.email AS created_by
         FROM access_keys k LEFT JOIN teams t ON t.id = k.team_id LEFT JOIN users u ON u.id = k.created_by ORDER BY k.id DESC`,
      )
      .all();
    res.json(rows.map((k) => ({ ...k, project_ids: k.project_ids ? JSON.parse(k.project_ids) : null, revoked: !!k.revoked })));
  });

  r.post('/keys', requirePerm('keys.manage'), (req, res) => {
    const b = req.body || {};
    const label = str(b.label, 'Label', { max: 80 });
    const role = oneOf(b.role, 'Role', KEY_ROLES);
    const teamId = role === 'team' ? id(b.teamId, 'team') : null;
    if (teamId && !db.prepare('SELECT 1 FROM teams WHERE id = ?').get(teamId)) throw bad('Unknown team.');
    const days = num(b.days ?? 30, 'Days valid', { min: 1, max: 365 });
    let projectIds = null;
    if (Array.isArray(b.projectIds) && b.projectIds.length) {
      projectIds = [...new Set(b.projectIds.map((x) => id(x, 'project')))];
      for (const pid of projectIds) if (!canSeeProject(db, req.principal, pid)) throw bad('Unknown project.');
    }
    const { raw, hash, prefix } = generateAccessKey();
    const expires = new Date(Date.now() + days * 86400000).toISOString();
    const info = db
      .prepare('INSERT INTO access_keys (label, key_hash, prefix, role, team_id, project_ids, expires_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(label, hash, prefix, role, teamId, projectIds ? JSON.stringify(projectIds) : null, expires, req.principal.kind === 'user' ? req.principal.id : null);
    log(req, 'key.create', `key:${info.lastInsertRowid}`, { label, role, teamId, projectIds, expires });
    // The raw key is shown exactly once; only its hash is stored.
    res.status(201).json({ id: Number(info.lastInsertRowid), key: raw, expiresAt: expires });
  });

  r.post('/keys/:id/revoke', requirePerm('keys.manage'), (req, res) => {
    const kid = id(req.params.id);
    const info = db.prepare('UPDATE access_keys SET revoked = 1 WHERE id = ?').run(kid);
    if (!info.changes) throw notFound();
    db.prepare('DELETE FROM sessions WHERE key_id = ?').run(kid);
    log(req, 'key.revoke', `key:${kid}`);
    res.json({ ok: true });
  });

  // ---------- Users ----------
  r.get('/users', requirePerm('users.manage'), (req, res) => {
    res.json(
      db
        .prepare('SELECT u.id, u.email, u.name, u.role, u.team_id, t.name AS team, u.active, u.created_at FROM users u LEFT JOIN teams t ON t.id = u.team_id ORDER BY u.name')
        .all()
        .map((u) => ({ ...u, active: !!u.active })),
    );
  });

  r.post('/users', requirePerm('users.manage'), (req, res) => {
    const b = req.body || {};
    const email = str(b.email, 'Email', { max: 254 }).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad('Enter a valid email.');
    const name = str(b.name, 'Name', { max: 120 });
    const role = oneOf(b.role, 'Role', ROLES);
    const teamId = role === 'team' ? id(b.teamId, 'team') : null;
    const pwErr = passwordProblem(b.password);
    if (pwErr) throw bad(pwErr);
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) throw bad('A user with that email already exists.');
    const info = db.prepare('INSERT INTO users (email, name, role, team_id, password_hash) VALUES (?, ?, ?, ?, ?)').run(email, name, role, teamId, hashPassword(b.password));
    log(req, 'user.create', `user:${email}`, { role, teamId });
    res.status(201).json({ id: Number(info.lastInsertRowid) });
  });

  r.patch('/users/:id', requirePerm('users.manage'), (req, res) => {
    const uid = id(req.params.id);
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(uid);
    if (!u) throw notFound();
    const b = req.body || {};
    const role = 'role' in b ? oneOf(b.role, 'Role', ROLES) : u.role;
    const teamId = role === 'team' ? id('teamId' in b ? b.teamId : u.team_id, 'team') : null;
    const active = 'active' in b ? (b.active ? 1 : 0) : u.active;
    if (uid === req.principal.id && (role !== 'admin' || !active)) throw bad('You cannot remove your own admin access.');
    let hash = u.password_hash;
    if (b.password) {
      const pwErr = passwordProblem(b.password);
      if (pwErr) throw bad(pwErr);
      hash = hashPassword(b.password);
    }
    db.prepare('UPDATE users SET role = ?, team_id = ?, active = ?, password_hash = ? WHERE id = ?').run(role, teamId, active, hash, uid);
    // Any change to access ends existing sessions so it takes effect immediately.
    if (role !== u.role || teamId !== u.team_id || active !== u.active || b.password)
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(uid);
    log(req, 'user.update', `user:${u.email}`, { role, teamId, active: !!active, passwordReset: !!b.password });
    res.json({ ok: true });
  });

  r.post('/teams', requirePerm('users.manage'), (req, res) => {
    const name = str(req.body?.name, 'Team name', { max: 80 });
    if (db.prepare('SELECT 1 FROM teams WHERE name = ?').get(name)) throw bad('That team already exists.');
    const info = db.prepare('INSERT INTO teams (name) VALUES (?)').run(name);
    log(req, 'team.create', `team:${name}`);
    res.status(201).json({ id: Number(info.lastInsertRowid) });
  });

  // ---------- Settings & audit ----------
  r.put('/settings', requirePerm('settings.manage'), (req, res) => {
    const b = req.body || {};
    const updates = {
      org_name: str(b.orgName, 'Organization name', { max: 80 }),
      product_name: str(b.productName, 'Portal name', { max: 80 }),
      accent_color: color(b.accentColor),
      investor_disclaimer: str(b.investorDisclaimer, 'Investor disclaimer', { max: 1000 }),
    };
    const up = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    tx(db, () => {
      for (const [k, v] of Object.entries(updates)) up.run(k, v);
    });
    log(req, 'settings.update', null, updates);
    res.json({ ok: true });
  });

  r.get('/audit', requirePerm('audit.view'), (req, res) => {
    const limit = Math.min(Number(req.query.limit) || 200, 1000);
    res.json(db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?').all(limit));
  });

  r.use((req, res, next) => next(notFound()));
  return r;
}

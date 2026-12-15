import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/server.js';
import { seedDemo, DEMO_PASSWORD } from '../src/seed.js';

let server, base, demoKey;

before(async () => {
  const db = openDb(':memory:');
  ({ demoKey } = seedDemo(db));
  const app = createApp(db, { secureCookies: false, production: false });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

/** A tiny client that keeps the session cookie and CSRF token. */
function client() {
  let cookie = '';
  let csrf = '';
  const call = async (method, path, body, { noCsrf = false } = {}) => {
    const headers = { 'content-type': 'application/json' };
    if (cookie) headers.cookie = cookie;
    if (csrf && !noCsrf) headers['x-csrf-token'] = csrf;
    const res = await fetch(base + '/api' + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    let data = null;
    try { data = await res.json(); } catch { /* none */ }
    return { status: res.status, data, headers: res.headers };
  };
  return {
    call,
    async login(email) {
      const r = await call('POST', '/auth/login', { email, password: DEMO_PASSWORD });
      assert.equal(r.status, 200, `login ${email}`);
      csrf = (await call('GET', '/me')).data.csrf;
      return this;
    },
    async loginKey(key) {
      const r = await call('POST', '/auth/key', { key });
      if (r.status === 200) csrf = (await call('GET', '/me')).data.csrf;
      return r;
    },
  };
}

test('unauthenticated requests are rejected', async () => {
  const r = await client().call('GET', '/projects');
  assert.equal(r.status, 401);
});

test('wrong password is rejected with a generic message', async () => {
  const r = await client().call('POST', '/auth/login', { email: 'analyst@example.com', password: 'nope-nope-nope' });
  assert.equal(r.status, 401);
  assert.match(r.data.error, /incorrect/);
});

test('session cookie is HttpOnly and SameSite=Strict; security headers are set', async () => {
  const res = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'cfo@example.com', password: DEMO_PASSWORD }) });
  const set = res.headers.get('set-cookie');
  assert.match(set, /HttpOnly/i);
  assert.match(set, /SameSite=Strict/i);
  assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

test('analyst sees every project in full detail', async () => {
  const c = await client().login('analyst@example.com');
  const list = (await c.call('GET', '/projects')).data;
  assert.equal(list.length, 4);
  const p = (await c.call('GET', '/projects/3')).data;
  assert.equal(p.view, 'full');
  assert.ok(p.internalNotes);
  assert.ok(p.lines.length > 0);
  assert.ok('expectedNpv' in p);
});

test('executive sees full detail including internal notes', async () => {
  const c = await client().login('cfo@example.com');
  const p = (await c.call('GET', '/projects/2')).data;
  assert.equal(p.view, 'full');
  assert.ok(p.internalNotes);
});

test('investor sees only investor-visible projects, rounded, without line items or notes', async () => {
  const c = await client().login('investor@example.com');
  const list = (await c.call('GET', '/projects')).data;
  assert.deepEqual(list.map((p) => p.code).sort(), ['PRJ-101', 'PRJ-102']);
  const p = (await c.call('GET', '/projects/1')).data;
  assert.equal(p.view, 'investor');
  for (const hidden of ['lines', 'internalNotes', 'expectedNpv', 'sponsor', 'teams', 'investorVisible']) assert.ok(!(hidden in p), `${hidden} must be hidden`);
  assert.equal(p.budget % 10000, 0);
  assert.ok(p.series.every((s) => /Q\d$/.test(s.period)));
  // Confidential project is indistinguishable from a missing one.
  assert.equal((await c.call('GET', '/projects/3')).status, 404);
  assert.equal((await c.call('GET', '/projects/999')).status, 404);
});

test('team member sees only their team’s projects and budget lines', async () => {
  const c = await client().login('mkt.lead@example.com');
  const list = (await c.call('GET', '/projects')).data;
  assert.deepEqual(list.map((p) => p.code).sort(), ['PRJ-102', 'PRJ-104']);
  const p = (await c.call('GET', '/projects/2')).data;
  assert.equal(p.view, 'team');
  assert.ok(p.lines.length > 0);
  assert.ok(p.lines.every((l) => l.team === 'Marketing'));
  assert.ok(!('internalNotes' in p) && !('expectedNpv' in p) && !('irr' in p));
  assert.equal((await c.call('GET', '/projects/1')).status, 404);
});

test('roles cannot reach endpoints above their permission', async () => {
  const inv = await client().login('investor@example.com');
  assert.equal((await inv.call('PATCH', '/projects/1', { name: 'Hacked' })).status, 403);
  assert.equal((await inv.call('GET', '/users')).status, 403);
  assert.equal((await inv.call('GET', '/audit')).status, 403);
  assert.equal((await inv.call('POST', '/keys', { label: 'x', role: 'investor' })).status, 403);
  const exec = await client().login('cfo@example.com');
  assert.equal((await exec.call('PUT', '/lines/1/periods/2026-01', { actual: 1 })).status, 403);
  const analyst = await client().login('analyst@example.com');
  assert.equal((await analyst.call('GET', '/users')).status, 403);
  assert.equal((await analyst.call('PUT', '/settings', {})).status, 403);
});

test('state-changing requests require the CSRF token', async () => {
  const c = await client().login('analyst@example.com');
  const r = await c.call('PATCH', '/projects/1', { phase: 'X' }, { noCsrf: true });
  assert.equal(r.status, 403);
  assert.match(r.data.error, /Security token/);
});

test('team data input flows through analyst approval into the ledger', async () => {
  const team = await client().login('eng.lead@example.com');
  const proj = (await team.call('GET', '/projects/1')).data;
  const line = proj.lines[0];
  const before = proj.eac;

  // Cannot submit for another team's line.
  const ana = await client().login('analyst@example.com');
  const full = (await ana.call('GET', '/projects/1')).data;
  const opsLine = full.lines.find((l) => l.team === 'Operations');
  const bad = await team.call('POST', '/requests', { type: 'data_input', projectId: 1, subject: 's', body: 'b', payload: { lineId: opsLine.id, period: '2030-01', forecast: 5 } });
  assert.equal(bad.status, 400);

  const futurePeriod = line.periods[line.periods.length - 1].period;
  const created = await team.call('POST', '/requests', { type: 'data_input', projectId: 1, subject: 'Forecast bump', body: 'More scope', payload: { lineId: line.id, period: futurePeriod, forecast: line.periods.at(-1).forecast + 50000 } });
  assert.equal(created.status, 201);
  // Not applied until approved.
  assert.equal((await team.call('GET', '/projects/1')).data.eac, before);
  // Team can't approve its own input.
  assert.equal((await team.call('POST', `/requests/${created.data.id}/decision`, { decision: 'approve' })).status, 403);

  const ok = await ana.call('POST', `/requests/${created.data.id}/decision`, { decision: 'approve' });
  assert.equal(ok.status, 200);
  assert.equal((await team.call('GET', '/projects/1')).data.eac, before + 50000);
  const req = (await team.call('GET', `/requests/${created.data.id}`)).data;
  assert.equal(req.status, 'approved');
});

test('requests are private to their author; internal notes stay with finance', async () => {
  const inv = await client().login('investor@example.com');
  const r = await inv.call('POST', '/requests', { type: 'question', projectId: 1, subject: 'Timing?', body: 'When is full rate?' });
  assert.equal(r.status, 201);
  // Investors cannot ask about projects they can't see.
  assert.equal((await inv.call('POST', '/requests', { type: 'question', projectId: 3, subject: 'x', body: 'y' })).status, 404);
  // Investors cannot submit data inputs.
  assert.equal((await inv.call('POST', '/requests', { type: 'data_input', projectId: 1, subject: 'x', body: 'y', payload: {} })).status, 403);

  const ana = await client().login('analyst@example.com');
  await ana.call('POST', `/requests/${r.data.id}/replies`, { body: 'internal: check with ops', internal: true });
  await ana.call('POST', `/requests/${r.data.id}/replies`, { body: 'Planned for next quarter.' });

  const thread = (await inv.call('GET', `/requests/${r.data.id}`)).data;
  assert.equal(thread.replies.length, 1);
  assert.equal(thread.status, 'answered');

  const team = await client().login('eng.lead@example.com');
  assert.equal((await team.call('GET', `/requests/${r.data.id}`)).status, 404);
  const exec = await client().login('cfo@example.com');
  assert.equal((await exec.call('GET', `/requests/${r.data.id}`)).status, 404);
});

test('access keys: scoped, revocable, never above investor/executive/team', async () => {
  const k = client();
  assert.equal((await k.loginKey(demoKey)).status, 200);
  const me = (await k.call('GET', '/me')).data;
  assert.equal(me.role, 'investor');
  const list = (await k.call('GET', '/projects')).data;
  assert.deepEqual(list.map((p) => p.code), ['PRJ-101']); // scoped to one project
  assert.equal((await k.call('GET', '/projects/2')).status, 404);

  const ana = await client().login('analyst@example.com');
  assert.equal((await ana.call('POST', '/keys', { label: 'x', role: 'analyst' })).status, 400);
  const keys = (await ana.call('GET', '/keys')).data;
  assert.ok(keys.every((x) => !('key_hash' in x)));
  const created = await ana.call('POST', '/keys', { label: 'Ops temp', role: 'team', teamId: 2, days: 1 });
  assert.equal(created.status, 201);
  const t = client();
  assert.equal((await t.loginKey(created.data.key)).status, 200);
  assert.equal((await t.call('GET', '/projects')).status, 200);
  await ana.call('POST', `/keys/${created.data.id}/revoke`);
  assert.equal((await t.call('GET', '/projects')).status, 401);
  assert.equal((await client().loginKey(created.data.key)).status, 401);
});

test('disabling a user ends their session immediately', async () => {
  const admin = await client().login('admin@example.com');
  const users = (await admin.call('GET', '/users')).data;
  const ops = users.find((u) => u.email === 'ops.lead@example.com');
  const c = await client().login('ops.lead@example.com');
  assert.equal((await c.call('GET', '/projects')).status, 200);
  assert.equal((await admin.call('PATCH', `/users/${ops.id}`, { active: false })).status, 200);
  assert.equal((await c.call('GET', '/projects')).status, 401);
  assert.equal((await client().call('POST', '/auth/login', { email: 'ops.lead@example.com', password: DEMO_PASSWORD })).status, 401);
});

test('admin can white-label the portal', async () => {
  const admin = await client().login('admin@example.com');
  const r = await admin.call('PUT', '/settings', { orgName: 'Acme Test Co', productName: 'Acme Finance Hub', accentColor: '#0a7d5a', investorDisclaimer: 'Unaudited.' });
  assert.equal(r.status, 200);
  const b = (await client().call('GET', '/branding')).data;
  assert.equal(b.orgName, 'Acme Test Co');
  assert.equal((await admin.call('PUT', '/settings', { orgName: 'a', productName: 'b', accentColor: 'red;}', investorDisclaimer: 'c' })).status, 400);
});

test('login is rate limited', async () => {
  const c = client();
  let last;
  for (let i = 0; i < 10; i++) last = await c.call('POST', '/auth/login', { email: 'nobody@example.com', password: 'wrong-password-x' });
  assert.equal(last.status, 429);
});

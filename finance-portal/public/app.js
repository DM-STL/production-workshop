/* Project Finance Portal — browser client.
 * Everything shown here comes from the server already filtered for the signed-in role.
 * All text is inserted with textContent (never innerHTML) to prevent script injection. */
'use strict';

const SVGNS = 'http://www.w3.org/2000/svg';
const state = { me: null, teams: [], route: '' };

// ---------------- DOM helper ----------------
function h(tag, attrs, ...kids) {
  const svg = tag.startsWith('svg:');
  const el = svg ? document.createElementNS(SVGNS, tag.slice(4)) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'value' && !svg) el.value = v;
    else if (k === 'checked') el.checked = !!v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
/** Replace an element's children, skipping null/false placeholders. */
function fill(el, ...kids) {
  el.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false));
  return el;
}
const $app = () => document.getElementById('app');
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 2600);
}

// ---------------- API ----------------
async function api(method, url, body) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (state.me && method !== 'GET') headers['X-CSRF-Token'] = state.me.csrf;
  const res = await fetch(`/api${url}`, { method, headers, credentials: 'same-origin', body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  if (res.status === 401 && !url.startsWith('/auth/')) {
    const hadSession = !!state.me;
    state.me = null;
    renderLogin(hadSession ? 'Your session ended. Please sign in again.' : '');
    throw new Error('Signed out');
  }
  if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
  return data;
}
const can = (perm) => !!state.me && state.me.permissions.includes(perm);

// ---------------- Formatting ----------------
const usd0 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
function money(n) { return n == null ? '—' : usd0.format(n); }
function compact(n) {
  if (n == null) return '—';
  const a = Math.abs(n);
  const sign = n < 0 ? '−' : '';
  if (a >= 1e9) return `${sign}$${(a / 1e9).toFixed(1)}B`;
  if (a >= 1e6) return `${sign}$${(a / 1e6).toFixed(a >= 1e7 ? 1 : 2)}M`;
  if (a >= 1e3) return `${sign}$${Math.round(a / 1e3)}K`;
  return `${sign}$${Math.round(a)}`;
}
const pct = (n, d = 1) => (n == null ? '—' : `${n.toFixed(d)}%`);
const monthLabel = (p) => {
  if (/Q\d$/.test(p)) return p.replace('-', ' ');
  const [y, m] = p.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' });
};
const dateLabel = (d) => (d ? new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '—');
const when = (ts) => (ts ? new Date(ts.replace(' ', 'T') + (ts.endsWith('Z') ? '' : 'Z')).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : '');

const HEALTH = {
  on_track: ['good', '●', 'On track'],
  at_risk: ['warn', '▲', 'At risk'],
  off_track: ['crit', '■', 'Off track'],
  complete: ['info', '✓', 'Complete'],
};
const healthBadge = (hv) => {
  const [cls, icon, label] = HEALTH[hv] || ['', '', hv];
  return h('span', { class: `badge ${cls}` }, h('span', { 'aria-hidden': 'true' }, icon), label);
};
const MS = { done: ['good', 'Done'], in_progress: ['info', 'In progress'], pending: ['', 'Pending'], late: ['crit', 'Late'] };
const msBadge = (s) => h('span', { class: `badge ${(MS[s] || [''])[0]}` }, (MS[s] || [, s])[1]);
const REQ_TYPE = { question: 'Question', info_request: 'Information request', data_input: 'Data input' };
const REQ_STATUS = {
  open: ['warn', 'Open'], answered: ['info', 'Answered'], closed: ['', 'Closed'],
  pending_approval: ['warn', 'Pending approval'], approved: ['good', 'Approved'], rejected: ['crit', 'Rejected'],
};
const reqBadge = (s) => h('span', { class: `badge ${(REQ_STATUS[s] || [''])[0]}` }, (REQ_STATUS[s] || [, s])[1]);
const varianceCell = (v, cls = 'num') => h('td', { class: `${cls} ${v >= 0 ? 'pos' : 'neg'}` }, v >= 0 ? `${compact(v)} under` : `${compact(-v)} over`);

// ---------------- Login ----------------
async function renderLogin(message) {
  let brand = { orgName: '', productName: 'Project Finance Portal', accentColor: null };
  try { brand = await api('GET', '/branding'); } catch { /* use defaults */ }
  applyBrand(brand);
  let mode = 'password';
  const err = h('p', { class: 'form-error', role: 'alert' }, message || '');
  const body = h('div');
  const tabBtn = (id, label) =>
    h('button', { type: 'button', role: 'tab', 'aria-selected': String(mode === id), onclick: () => { mode = id; err.textContent = ''; draw(); } }, label);
  const tabs = h('div', { class: 'tabs', role: 'tablist' });

  function draw() {
    fill(tabs, tabBtn('password', 'Sign in'), tabBtn('key', 'Use an access key'));
    if (mode === 'password') {
      fill(body, 
        h('form', { onsubmit: submit, autocomplete: 'on' },
          h('div', { class: 'field' }, h('label', { for: 'email' }, 'Work email'), h('input', { id: 'email', name: 'email', type: 'email', autocomplete: 'username', required: true })),
          h('div', { class: 'field' }, h('label', { for: 'password' }, 'Password'), h('input', { id: 'password', name: 'password', type: 'password', autocomplete: 'current-password', required: true })),
          err,
          h('button', { class: 'primary', type: 'submit' }, 'Sign in')));
    } else {
      fill(body, 
        h('form', { onsubmit: submit, autocomplete: 'off' },
          h('p', { class: 'muted small' }, 'Paste the access key your finance team shared with you. Keys expire and can be revoked at any time.'),
          h('div', { class: 'field' }, h('label', { for: 'key' }, 'Access key'), h('input', { id: 'key', name: 'key', type: 'password', autocomplete: 'off', spellcheck: 'false', required: true, placeholder: 'fpk_…' })),
          err,
          h('button', { class: 'primary', type: 'submit' }, 'Continue')));
    }
    body.querySelector('input').focus();
  }
  async function submit(e) {
    e.preventDefault();
    const f = new FormData(e.target);
    const btn = e.target.querySelector('button[type=submit]');
    btn.disabled = true;
    err.textContent = '';
    try {
      if (mode === 'password') await api('POST', '/auth/login', { email: f.get('email'), password: f.get('password') });
      else await api('POST', '/auth/key', { key: f.get('key') });
      await boot();
    } catch (ex) {
      err.textContent = ex.message;
      btn.disabled = false;
    }
  }
  fill($app(), 
    h('div', { class: 'login-wrap' },
      h('main', { class: 'login-card' },
        h('div', { class: 'brand' }, h('h1', null, brand.productName), h('div', { class: 'org' }, brand.orgName)),
        tabs, body,
        h('p', { class: 'login-foot' }, 'Access is logged. What you see depends on the role you’ve been granted.'))));
  document.title = brand.productName;
  draw();
}

function applyBrand(s) {
  if (s && /^#[0-9a-f]{6}$/i.test(s.accentColor || '')) document.documentElement.style.setProperty('--accent', s.accentColor);
}

// ---------------- Shell & routing ----------------
async function boot() {
  try {
    state.me = await api('GET', '/me');
  } catch (e) {
    if (e.message !== 'Signed out') renderLogin('Could not reach the server. Try again shortly.');
    return;
  }
  applyBrand(state.me.settings);
  document.title = state.me.settings.productName;
  state.teams = await api('GET', '/teams');
  if (!location.hash) location.hash = '#/';
  route();
}

window.addEventListener('hashchange', () => state.me && route());

async function route() {
  const hash = location.hash.slice(1) || '/';
  state.route = hash;
  const parts = hash.split('/').filter(Boolean);
  const main = h('main', { class: 'main', id: 'main', tabindex: '-1' });
  fill($app(), h('div', { class: 'shell' }, await nav(), main));
  try {
    if (parts.length === 0) await viewPortfolio(main);
    else if (parts[0] === 'project' && parts[1]) await viewProject(main, parts[1]);
    else if (parts[0] === 'requests' && parts[1]) await viewRequest(main, parts[1]);
    else if (parts[0] === 'requests') await viewRequests(main);
    else if (parts[0] === 'admin' && parts[1] === 'users' && can('users.manage')) await viewUsers(main);
    else if (parts[0] === 'admin' && parts[1] === 'keys' && can('keys.manage')) await viewKeys(main);
    else if (parts[0] === 'admin' && parts[1] === 'audit' && can('audit.view')) await viewAudit(main);
    else if (parts[0] === 'admin' && parts[1] === 'settings' && can('settings.manage')) await viewSettings(main);
    else fill(main, h('h1', null, 'Page not found'), h('p', null, h('a', { href: '#/' }, 'Back to portfolio')));
  } catch (e) {
    if (e.message !== 'Signed out') fill(main, h('h1', null, 'Not available'), h('p', { class: 'muted' }, e.message), h('p', null, h('a', { href: '#/' }, 'Back to portfolio')));
  }
  main.focus({ preventScroll: true });
}

async function nav() {
  const me = state.me;
  let openCount = 0;
  try {
    const reqs = await api('GET', '/requests');
    openCount = reqs.filter((r) => (can('requests.triage') ? ['open', 'pending_approval'].includes(r.status) : r.status === 'answered' && r.mine)).length;
  } catch { /* ignore */ }
  const link = (href, label, extra) => {
    const current = href === '#/' ? state.route === '/' || state.route.startsWith('/project') : `#${state.route}`.startsWith(href);
    return h('a', { href, 'aria-current': current ? 'page' : null }, h('span', null, label), extra || null);
  };
  const portfolioLabel = { full: 'Portfolio', investor: 'Investor summary', team: 'My team’s projects' }[me.view] || 'Projects';
  const admin = [
    can('users.manage') && link('#/admin/users', 'Users & teams'),
    can('keys.manage') && link('#/admin/keys', 'Access keys'),
    can('audit.view') && link('#/admin/audit', 'Audit log'),
    can('settings.manage') && link('#/admin/settings', 'Branding & settings'),
  ].filter(Boolean);
  return h('nav', { class: 'nav', 'aria-label': 'Main' },
    h('div', { class: 'brand' }, me.settings.productName),
    h('div', { class: 'org' }, me.settings.orgName),
    link('#/', portfolioLabel),
    link('#/requests', can('requests.triage') ? 'Request inbox' : 'My requests', openCount ? h('span', { class: 'count', 'aria-label': `${openCount} need attention` }, openCount) : null),
    admin.length ? h('div', { class: 'section' }, 'Administration') : null,
    admin,
    h('div', { class: 'who' },
      h('div', { class: 'name' }, me.name),
      h('div', { class: 'muted small' }, me.roleLabel + (me.team ? ` · ${me.team}` : '') + (me.kind === 'key' ? ' · access key' : '')),
      h('button', { type: 'button', onclick: logout }, 'Sign out')));
}

async function logout() {
  try { await api('POST', '/auth/logout'); } catch { /* ignore */ }
  state.me = null;
  history.replaceState(null, '', '/');
  renderLogin();
}

function lensBanner() {
  const me = state.me;
  const text = {
    full: ['Full view', 'You can see every project, line item, valuation and internal note.'],
    investor: ['Investor view', 'Curated headline figures for projects shared with investors, rounded to the nearest $10K and reported quarterly.'],
    team: ['Team view', `You see the budget lines owned by ${me.team || 'your team'}, plus project schedules. Submit actuals and forecasts for review by finance.`],
  }[me.view];
  if (!text) return null;
  const exp = me.expiresAt ? ` Your access key expires ${new Date(me.expiresAt).toLocaleDateString()}.` : '';
  return h('div', { class: 'lens' }, h('strong', null, text[0]), h('span', null, text[1] + exp));
}

// ---------------- Charts ----------------
function tooltipFor(wrap) {
  const tip = h('div', { class: 'tooltip', role: 'presentation' });
  wrap.append(tip);
  return {
    show(x, y, title, rows) {
      fill(tip, h('div', { class: 't' }, title), ...rows.map(([k, v]) => h('div', { class: 'r' }, h('span', null, k), h('span', null, v))));
      tip.style.display = 'block';
      const w = wrap.clientWidth;
      const left = Math.min(Math.max(x + 12, 0), w - tip.offsetWidth - 4);
      tip.style.left = `${left}px`;
      tip.style.top = `${Math.max(y - tip.offsetHeight - 10, 0)}px`;
    },
    hide() { tip.style.display = 'none'; },
  };
}

/** Cumulative spend vs budget, with forecast continuing from the last actual. */
function spendChart(series, budget) {
  const wrap = h('div', { class: 'chart' });
  if (!series || !series.length) return h('p', { class: 'empty' }, 'No spend recorded yet.');
  const W = 720, H = 260, m = { t: 16, r: 92, b: 28, l: 56 };
  const iw = W - m.l - m.r, ih = H - m.t - m.b;
  let cumA = 0, cumF = 0, lastActual = -1;
  const pts = series.map((s, i) => {
    if (s.actual != null) { cumA += s.actual; lastActual = i; cumF = cumA; } else cumF += s.forecast;
    return { period: s.period, actual: s.actual != null ? cumA : null, forecast: cumF, monthActual: s.actual, monthForecast: s.forecast };
  });
  const maxY = Math.max(budget || 0, ...pts.map((p) => p.forecast)) * 1.08 || 1;
  const x = (i) => m.l + (pts.length === 1 ? iw / 2 : (i / (pts.length - 1)) * iw);
  const y = (v) => m.t + ih - (v / maxY) * ih;
  const svg = h('svg:svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Cumulative spend against budget of ${compact(budget)}` });
  const ticks = 4;
  for (let i = 0; i <= ticks; i++) {
    const v = (maxY / ticks) * i;
    svg.append(h('svg:line', { class: 'gridline', x1: m.l, x2: m.l + iw, y1: y(v), y2: y(v) }), h('svg:text', { x: m.l - 8, y: y(v) + 4, 'text-anchor': 'end' }, compact(v)));
  }
  const step = Math.ceil(pts.length / 8);
  pts.forEach((p, i) => { if (i % step === 0 || i === pts.length - 1) svg.append(h('svg:text', { x: x(i), y: H - 8, 'text-anchor': 'middle' }, monthLabel(p.period))); });
  if (budget) {
    svg.append(h('svg:line', { x1: m.l, x2: m.l + iw, y1: y(budget), y2: y(budget), stroke: 'var(--ref)', 'stroke-width': 1.5, 'stroke-dasharray': '6 4' }),
      h('svg:text', { x: m.l + iw + 6, y: y(budget) + 4, class: 'lbl-strong' }, 'Budget'));
  }
  const path = (arr) => arr.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('');
  if (lastActual < pts.length - 1) {
    const from = Math.max(lastActual, 0);
    const fpts = pts.slice(from).map((p, j) => [x(from + j), y(lastActual >= 0 && j === 0 ? p.actual : p.forecast)]);
    svg.append(h('svg:path', { d: path(fpts), fill: 'none', stroke: 'var(--series-1)', 'stroke-width': 2, 'stroke-dasharray': '5 4', 'stroke-linecap': 'round' }));
    const end = pts[pts.length - 1];
    svg.append(h('svg:text', { x: m.l + iw + 6, y: y(end.forecast) + 4 + (budget && Math.abs(y(end.forecast) - y(budget)) < 14 ? 14 : 0), class: 'lbl-strong' }, 'Forecast'));
  }
  if (lastActual >= 0) {
    const apts = pts.slice(0, lastActual + 1).map((p, i) => [x(i), y(p.actual)]);
    svg.append(h('svg:path', { d: path(apts), fill: 'none', stroke: 'var(--series-1)', 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    const last = apts[apts.length - 1];
    svg.append(h('svg:circle', { cx: last[0], cy: last[1], r: 4, fill: 'var(--series-1)', stroke: 'var(--surface)', 'stroke-width': 2 }));
    if (lastActual === pts.length - 1) svg.append(h('svg:text', { x: m.l + iw + 6, y: last[1] + 4, class: 'lbl-strong' }, 'Actual'));
  }
  // Hover layer: crosshair + tooltip per period.
  const cross = h('svg:line', { class: 'crosshair', y1: m.t, y2: m.t + ih, visibility: 'hidden' });
  svg.append(cross);
  const tip = tooltipFor(wrap);
  pts.forEach((p, i) => {
    const half = pts.length > 1 ? iw / (pts.length - 1) / 2 : iw / 2;
    const rect = h('svg:rect', { class: 'hit', x: x(i) - half, y: m.t, width: half * 2, height: ih });
    const show = () => {
      cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i)); cross.setAttribute('visibility', 'visible');
      const scale = wrap.clientWidth / W;
      const rows = p.actual != null
        ? [['Spent this period', compact(p.monthActual)], ['Cumulative actual', compact(p.actual)]]
        : [['Forecast this period', compact(p.monthForecast)], ['Cumulative forecast', compact(p.forecast)]];
      if (budget) rows.push(['Budget', compact(budget)]);
      tip.show(x(i) * scale, y(p.actual ?? p.forecast) * scale, monthLabel(p.period), rows);
    };
    rect.addEventListener('mousemove', show);
    rect.addEventListener('mouseleave', () => { cross.setAttribute('visibility', 'hidden'); tip.hide(); });
    svg.append(rect);
  });
  wrap.prepend(svg);
  return h('div', null,
    h('div', { class: 'legend' },
      h('span', null, h('span', { class: 'sw s1' }), 'Actual (cumulative)'),
      lastActual < pts.length - 1 ? h('span', null, h('span', { class: 'sw s1 dash' }), 'Forecast') : null,
      budget ? h('span', null, h('span', { class: 'sw ref dash' }), 'Budget') : null),
    wrap);
}

/** Budget vs forecast-at-completion per project (grouped horizontal bars). */
function portfolioChart(projects) {
  if (!projects.length) return h('p', { class: 'empty' }, 'No projects.');
  const wrap = h('div', { class: 'chart' });
  const rowH = 44, W = 720, m = { t: 6, r: 70, b: 8, l: 190 };
  const H = m.t + m.b + rowH * projects.length;
  const iw = W - m.l - m.r;
  const max = Math.max(...projects.flatMap((p) => [p.budget, p.eac])) || 1;
  const svg = h('svg:svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Budget versus forecast at completion by project' });
  const tip = tooltipFor(wrap);
  const barH = 13;
  projects.forEach((p, i) => {
    const y0 = m.t + i * rowH + 6;
    svg.append(h('svg:text', { x: m.l - 10, y: y0 + barH + 3, 'text-anchor': 'end', class: 'lbl-strong' }, p.name.length > 26 ? `${p.name.slice(0, 25)}…` : p.name));
    const bar = (val, yy, color) => {
      const w = Math.max((val / max) * iw, 2);
      return h('svg:path', { d: `M${m.l},${yy} h${w - 4} a4,4 0 0 1 4,4 v${barH - 8} a4,4 0 0 1 -4,4 h${-(w - 4)} z`, fill: color });
    };
    svg.append(bar(p.budget, y0, 'var(--series-1)'), bar(p.eac, y0 + barH + 2, 'var(--series-2)'));
    svg.append(h('svg:text', { x: m.l + (Math.max(p.budget, p.eac) / max) * iw + 6, y: y0 + barH + 3 }, compact(p.eac)));
    const hit = h('svg:rect', { class: 'hit', x: 0, y: m.t + i * rowH, width: W, height: rowH });
    hit.addEventListener('mousemove', (e) => {
      const r = wrap.getBoundingClientRect();
      tip.show(e.clientX - r.left, e.clientY - r.top, `${p.code} · ${p.name}`, [['Budget', compact(p.budget)], ['Forecast at completion', compact(p.eac)], ['Variance', `${pct(p.variancePct)} ${p.variance >= 0 ? 'under' : 'over'}`]]);
    });
    hit.addEventListener('mouseleave', () => tip.hide());
    hit.addEventListener('click', () => { location.hash = `#/project/${p.id}`; });
    svg.append(hit);
  });
  wrap.append(svg);
  return h('div', null,
    h('div', { class: 'legend' }, h('span', null, h('span', { class: 'sw box s1' }), 'Budget'), h('span', null, h('span', { class: 'sw box s2' }), 'Forecast at completion')),
    wrap);
}

function tiles(d, scopeLabel) {
  const v = d.variance;
  return h('div', { class: 'tiles' },
    h('div', { class: 'tile' }, h('div', { class: 'label' }, scopeLabel || 'Budget'), h('div', { class: 'value' }, compact(d.budget))),
    h('div', { class: 'tile' }, h('div', { class: 'label' }, 'Spent to date'), h('div', { class: 'value' }, compact(d.actualToDate)),
      h('div', { class: 'hint' }, `${pct(d.pctSpent, 0)} of budget`), h('div', { class: 'meter' }, meterFill(d.pctSpent))),
    h('div', { class: 'tile' }, h('div', { class: 'label' }, 'Forecast at completion'), h('div', { class: 'value' }, compact(d.eac))),
    h('div', { class: 'tile' }, h('div', { class: 'label' }, 'Variance to budget'),
      h('div', { class: `value ${v >= 0 ? 'pos' : 'neg'}` }, `${v >= 0 ? '' : '−'}${compact(Math.abs(v))}`),
      h('div', { class: 'hint' }, `${pct(Math.abs(d.variancePct))} ${v >= 0 ? 'under budget' : 'over budget'}`)));
}
function meterFill(p) {
  const s = h('span');
  s.style.width = `${Math.min(Math.max(p || 0, 0), 100)}%`;
  return s;
}

// ---------------- Portfolio ----------------
async function viewPortfolio(main) {
  const me = state.me;
  const projects = await api('GET', '/projects');
  const totals = projects.reduce((a, p) => ({ budget: a.budget + p.budget, actualToDate: a.actualToDate + p.actualToDate, eac: a.eac + p.eac }), { budget: 0, actualToDate: 0, eac: 0 });
  totals.variance = totals.budget - totals.eac;
  totals.variancePct = totals.budget ? (totals.variance / totals.budget) * 100 : 0;
  totals.pctSpent = totals.budget ? (totals.actualToDate / totals.budget) * 100 : 0;
  const title = { full: 'Portfolio overview', investor: 'Investor summary', team: `${me.team || 'Team'} projects` }[me.view];
  const full = me.view === 'full';

  const table = h('table', null,
    h('thead', null, h('tr', null,
      h('th', null, 'Project'), h('th', null, 'Health'), h('th', null, 'Phase'),
      h('th', { class: 'num' }, me.view === 'team' ? 'Team budget' : 'Budget'), h('th', { class: 'num' }, 'Spent'),
      h('th', { class: 'num' }, 'Forecast'), h('th', { class: 'num' }, 'Variance'),
      full ? h('th', null, 'Shared with investors') : null)),
    h('tbody', null, projects.map((p) => {
      const go = () => { location.hash = `#/project/${p.id}`; };
      return h('tr', { class: 'clickable', tabindex: '0', onclick: go, onkeydown: (e) => e.key === 'Enter' && go() },
        h('td', null, h('div', { class: 'title' }, p.name), h('div', { class: 'sub' }, p.code + (p.sponsor ? ` · ${p.sponsor}` : ''))),
        h('td', null, healthBadge(p.health)), h('td', null, p.phase || '—'),
        h('td', { class: 'num' }, compact(p.budget)), h('td', { class: 'num' }, pct(p.pctSpent, 0)),
        h('td', { class: 'num' }, compact(p.eac)), varianceCell(p.variance),
        full ? h('td', null, p.investorVisible ? h('span', { class: 'badge info' }, 'Shared') : h('span', { class: 'badge' }, 'Internal')) : null);
    })));

  fill(main, 
    h('div', { class: 'page-head' },
      h('div', null, h('h1', null, title), h('div', { class: 'sub' }, `${projects.length} project${projects.length === 1 ? '' : 's'} · ${me.settings.orgName}`)),
      h('div', { class: 'spacer' }),
      can('requests.submit') ? h('button', { type: 'button', onclick: () => requestDialog({}) }, 'Ask finance a question') : null,
      can('projects.edit') ? h('button', { class: 'primary', type: 'button', onclick: () => projectDialog() }, '+ New project') : null,
      h('button', { type: 'button', onclick: () => window.print() }, 'Print / PDF')),
    lensBanner(),
    projects.length ? tiles(totals, me.view === 'team' ? 'Your team’s budget' : 'Total budget') : null,
    h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'Budget vs. forecast')), portfolioChart(projects)),
    h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'Projects')),
      projects.length ? h('div', { class: 'table-wrap' }, table) : h('p', { class: 'empty' }, 'No projects have been shared with you yet.')),
    me.view === 'investor' ? h('p', { class: 'disclaimer' }, me.settings.investorDisclaimer) : null);
}

// ---------------- Project detail ----------------
async function viewProject(main, pid) {
  const me = state.me;
  const p = await api('GET', `/projects/${encodeURIComponent(pid)}`);
  const requests = await api('GET', `/requests?project=${p.id}`);
  const full = p.view === 'full';
  const editable = can('projects.edit');

  const head = h('div', { class: 'page-head' },
    h('div', null,
      h('div', { class: 'crumbs' }, h('a', { href: '#/' }, '← All projects')),
      h('div', { class: 'row' }, h('h1', null, p.name), healthBadge(p.health)),
      h('div', { class: 'sub' }, [p.code, p.phase, `${dateLabel(p.startDate)} – ${dateLabel(p.endDate)}`, p.sponsor && `Sponsor: ${p.sponsor}`].filter(Boolean).join(' · '))),
    h('div', { class: 'spacer' }),
    can('requests.submit') ? h('button', { type: 'button', onclick: () => requestDialog({ project: p }) }, 'Ask a question') : null,
    can('inputs.submit') && p.lines?.length ? h('button', { class: 'primary', type: 'button', onclick: () => requestDialog({ project: p, type: 'data_input' }) }, 'Submit actuals / forecast') : null,
    editable ? h('button', { type: 'button', onclick: () => projectDialog(p) }, 'Edit project') : null);

  // Lines table
  let linesCard = null;
  if (p.lines) {
    const tbody = h('tbody');
    for (const l of p.lines) {
      const row = h('tr', null,
        h('td', null, h('div', { class: 'title' }, l.category), h('div', { class: 'sub' }, l.team || 'Unassigned')),
        h('td', { class: 'num' }, money(l.budget)), h('td', { class: 'num' }, money(l.actualToDate)),
        h('td', { class: 'num' }, money(l.eac)), varianceCell(l.variance),
        h('td', { class: 'num' },
          editable ? h('button', { type: 'button', class: 'link', 'aria-expanded': 'false', onclick: (e) => togglePeriods(e.currentTarget, row, l) }, 'Edit periods') : null,
          can('inputs.submit') ? h('button', { type: 'button', class: 'link', onclick: () => requestDialog({ project: p, type: 'data_input', lineId: l.id }) }, 'Submit update') : null));
      tbody.append(row);
    }
    linesCard = h('div', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', null, p.view === 'team' ? `Budget lines — ${p.teamScope || me.team}` : 'Budget lines'),
        h('div', { class: 'spacer' }), editable ? h('button', { type: 'button', onclick: () => lineDialog(p) }, '+ Add line') : null),
      p.lines.length
        ? h('div', { class: 'table-wrap' }, h('table', null,
          h('thead', null, h('tr', null, h('th', null, 'Line'), h('th', { class: 'num' }, 'Budget'), h('th', { class: 'num' }, 'Actual to date'), h('th', { class: 'num' }, 'Forecast at completion'), h('th', { class: 'num' }, 'Variance'), h('th', null, h('span', { class: 'sr-only' }, 'Actions')))),
          tbody,
          h('tfoot', null, h('tr', null, h('td', null, 'Total'), h('td', { class: 'num' }, money(p.budget)), h('td', { class: 'num' }, money(p.actualToDate)), h('td', { class: 'num' }, money(p.eac)), varianceCell(p.variance), h('td')))))
        : h('p', { class: 'empty' }, p.view === 'team' ? 'Your team has no budget lines on this project.' : 'No budget lines yet.'));
  }

  function togglePeriods(btn, row, line) {
    const next = row.nextElementSibling;
    if (next && next.classList.contains('period-row')) { next.remove(); btn.setAttribute('aria-expanded', 'false'); return; }
    btn.setAttribute('aria-expanded', 'true');
    const grid = h('div', { class: 'period-grid' }, line.periods.map((per) => {
      const a = h('input', { type: 'number', min: '0', step: '1', value: per.actual ?? '', 'aria-label': `Actual ${monthLabel(per.period)}` });
      const f = h('input', { type: 'number', min: '0', step: '1', value: per.forecast ?? '', 'aria-label': `Forecast ${monthLabel(per.period)}` });
      const save = async () => {
        try {
          await api('PUT', `/lines/${line.id}/periods/${per.period}`, { actual: a.value === '' ? null : Number(a.value), forecast: f.value === '' ? null : Number(f.value) });
          toast(`Saved ${line.category}, ${monthLabel(per.period)}`);
        } catch (e) { toast(e.message); }
      };
      a.addEventListener('change', save); f.addEventListener('change', save);
      return h('div', { class: 'cell' }, h('div', { class: 'p' }, monthLabel(per.period)), h('div', { class: 'lbl' }, 'Actual'), a, h('div', { class: 'lbl' }, 'Forecast'), f);
    }));
    row.after(h('tr', { class: 'period-row' }, h('td', { colspan: '6' }, grid, h('div', { class: 'row small muted' }, 'Changes save automatically and are recorded in the audit log. ', h('button', { type: 'button', class: 'link', onclick: () => route() }, 'Refresh totals')))));
  }

  // Milestones
  const msCard = p.milestones ? h('div', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', null, 'Milestones'), h('div', { class: 'spacer' }), editable ? h('button', { type: 'button', onclick: () => milestoneDialog(p) }, '+ Add') : null),
    p.milestones.length ? h('table', null, h('tbody', null, p.milestones.map((m) => h('tr', null,
      h('td', null, h('div', { class: 'title' }, m.name), m.team ? h('div', { class: 'sub' }, m.team) : null),
      h('td', { class: 'num' }, dateLabel(m.dueDate)),
      h('td', { class: 'num' }, editable
        ? h('select', { 'aria-label': `Status of ${m.name}`, onchange: async (e) => { try { await api('PATCH', `/milestones/${m.id}`, { status: e.target.value }); toast('Milestone updated'); } catch (ex) { toast(ex.message); } } },
          Object.entries(MS).map(([k, [, label]]) => h('option', { value: k, selected: k === m.status ? 'selected' : null }, label)))
        : msBadge(m.status)))))) : h('p', { class: 'empty' }, 'No milestones.')) : null;

  // Side panel (full view)
  const side = h('div', { class: 'stack' },
    full ? h('div', { class: 'card' },
      h('h2', null, 'Investment case'),
      h('dl', { class: 'kv', style: null },
        h('dt', null, 'Approved budget'), h('dd', null, money(p.approvedBudget)),
        h('dt', null, 'Expected NPV'), h('dd', null, money(p.expectedNpv)),
        h('dt', null, 'IRR'), h('dd', null, p.irr == null ? '—' : pct(p.irr)),
        h('dt', null, 'Teams'), h('dd', null, p.teams.map((t) => t.name).join(', ') || '—'),
        h('dt', null, 'Investors'), h('dd', null, p.investorVisible ? 'Shared in investor view' : 'Not shared'))) : null,
    p.view === 'investor' && p.irr != null ? h('div', { class: 'card' }, h('h2', null, 'Return'), h('dl', { class: 'kv' }, h('dt', null, 'Projected IRR'), h('dd', null, pct(p.irr)))) : null,
    full && p.internalNotes ? h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'Internal notes'), h('span', { class: 'badge warn' }, 'Not shared')), h('p', { class: 'msg body' }, p.internalNotes)) : null,
    msCard);

  const reqCard = h('div', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', null, 'Questions & requests'), h('div', { class: 'spacer' }),
      can('requests.submit') ? h('button', { type: 'button', onclick: () => requestDialog({ project: p }) }, 'New') : null),
    requestTable(requests, false));

  fill(main, head, lensBanner(),
    p.summary ? h('p', { class: 'muted' }, p.summary) : null,
    tiles(p, p.view === 'team' ? 'Your team’s budget' : 'Budget'),
    h('div', { class: 'grid-2' },
      h('div', { class: 'stack' },
        h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, p.view === 'investor' ? 'Cumulative spend (quarterly)' : 'Cumulative spend')), spendChart(p.series, p.budget)),
        linesCard, reqCard),
      side),
    p.view === 'investor' ? h('p', { class: 'disclaimer' }, me.settings.investorDisclaimer) : null);
}

// ---------------- Dialogs ----------------
function dialog(title, fields, onSubmit, submitLabel = 'Save') {
  const err = h('p', { class: 'form-error', role: 'alert' });
  const form = h('form', { method: 'dialog' }, h('h2', null, title), fields, err,
    h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => dlg.close() }, 'Cancel'), h('button', { class: 'primary', type: 'submit' }, submitLabel)));
  const dlg = h('dialog', null, form);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    err.textContent = '';
    try {
      const keep = await onSubmit(new FormData(form), dlg);
      if (keep !== 'keep') { dlg.close(); }
    } catch (ex) { err.textContent = ex.message; }
    btn.disabled = false;
  });
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}
const field = (label, input, hint) => h('div', { class: 'field' }, h('label', { for: input.id }, label), input, hint ? h('div', { class: 'muted small' }, hint) : null);
let uid = 0;
const inp = (name, attrs = {}) => h(attrs.tag || 'input', { id: `f-${name}-${++uid}`, name, ...attrs, tag: null });
function teamSelect(name, selected, allowNone = true) {
  const s = inp(name, { tag: 'select' });
  if (allowNone) s.append(h('option', { value: '' }, '— None —'));
  for (const t of state.teams) s.append(h('option', { value: t.id, selected: t.id === selected ? 'selected' : null }, t.name));
  return s;
}

async function requestDialog({ project = null, type = 'question', lineId = null }) {
  const projects = project ? [project] : await api('GET', '/projects');
  const types = [['question', 'Question'], ['info_request', 'Request information be included']];
  if (can('inputs.submit')) types.push(['data_input', 'Submit actuals / forecast']);
  const typeSel = inp('type', { tag: 'select' });
  types.forEach(([v, l]) => typeSel.append(h('option', { value: v, selected: v === type ? 'selected' : null }, l)));
  const projSel = inp('projectId', { tag: 'select' });
  if (!project) projSel.append(h('option', { value: '' }, 'General (not project-specific)'));
  projects.forEach((p) => projSel.append(h('option', { value: p.id }, `${p.code} · ${p.name}`)));
  const dataBox = h('div');

  async function drawData() {
    fill(dataBox);
    if (typeSel.value !== 'data_input') return;
    if (!projSel.value) { dataBox.append(h('p', { class: 'notice' }, 'Choose a project to submit figures for.')); return; }
    const detail = project && project.lines ? project : await api('GET', `/projects/${projSel.value}`);
    const lines = (detail.lines || []);
    if (!lines.length) { dataBox.append(h('p', { class: 'notice' }, 'Your team has no budget lines on this project.')); return; }
    const lineSel = inp('lineId', { tag: 'select', required: true });
    lines.forEach((l) => lineSel.append(h('option', { value: l.id, selected: l.id === lineId ? 'selected' : null }, l.category)));
    const now = new Date();
    const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    dataBox.append(
      h('p', { class: 'muted small' }, 'Figures go to the finance team for approval before they appear in reports.'),
      h('div', { class: 'form-grid' },
        field('Budget line', lineSel),
        field('Period', inp('period', { type: 'month', required: true, value: thisMonth, placeholder: 'YYYY-MM', pattern: '\\d{4}-\\d{2}' })),
        field('Actual spend (USD)', inp('actual', { type: 'number', min: '0', step: '1' })),
        field('Forecast (USD)', inp('forecast', { type: 'number', min: '0', step: '1' }))));
  }
  typeSel.addEventListener('change', drawData);
  projSel.addEventListener('change', drawData);

  dialog(project ? `Contact finance — ${project.code}` : 'Contact finance', [
    field('What do you need?', typeSel),
    field('Project', projSel),
    field('Subject', inp('subject', { required: true, maxlength: '160' })),
    field('Details', inp('body', { tag: 'textarea', required: true, maxlength: '5000' })),
    dataBox,
  ], async (f) => {
    const payload = f.get('type') === 'data_input' ? {
      lineId: Number(f.get('lineId')), period: f.get('period'),
      actual: f.get('actual') === '' ? null : Number(f.get('actual')),
      forecast: f.get('forecast') === '' ? null : Number(f.get('forecast')),
    } : null;
    const res = await api('POST', '/requests', { type: f.get('type'), projectId: f.get('projectId') ? Number(f.get('projectId')) : null, subject: f.get('subject'), body: f.get('body'), payload });
    toast('Sent to the finance team');
    location.hash = `#/requests/${res.id}`;
  }, 'Send');
  drawData();
}

function projectDialog(p = null) {
  const v = p || {};
  const health = inp('health', { tag: 'select' });
  Object.entries(HEALTH).forEach(([k, [, , l]]) => health.append(h('option', { value: k, selected: k === (v.health || 'on_track') ? 'selected' : null }, l)));
  const teamBoxes = h('div', { class: 'row' }, state.teams.map((t) => h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'teams', value: t.id, checked: v.teams ? v.teams.some((x) => x.id === t.id) : false }), t.name)));
  dialog(p ? `Edit ${p.code}` : 'New project', [
    h('div', { class: 'form-grid' },
      field('Code', inp('code', { required: true, value: v.code || '', maxlength: '20', placeholder: 'PRJ-105' })),
      field('Name', inp('name', { required: true, value: v.name || '', maxlength: '120' })),
      field('Sponsor', inp('sponsor', { value: v.sponsor || '' })),
      field('Phase', inp('phase', { value: v.phase || '', placeholder: 'Planning, Build, Execution…' })),
      field('Health', health),
      field('Approved budget (USD)', inp('approvedBudget', { type: 'number', min: '0', value: v.approvedBudget ?? '' })),
      field('Start date', inp('startDate', { type: 'date', value: v.startDate || '' })),
      field('End date', inp('endDate', { type: 'date', value: v.endDate || '' })),
      field('Expected NPV (USD)', inp('expectedNpv', { type: 'number', value: v.expectedNpv ?? '' })),
      field('IRR (%)', inp('irr', { type: 'number', step: '0.1', value: v.irr ?? '' }))),
    field('Summary (visible to all roles that can see this project)', inp('summary', { tag: 'textarea', value: v.summary || '' })),
    field('Internal notes (finance & executives only)', inp('internalNotes', { tag: 'textarea', value: v.internalNotes || '' })),
    h('div', { class: 'field' }, h('label', null, 'Teams with access'), teamBoxes),
    h('div', { class: 'field' }, h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'investorVisible', checked: !!v.investorVisible }), 'Share headline figures in the investor view')),
  ], async (f) => {
    const nOrNull = (k) => (f.get(k) === '' ? null : Number(f.get(k)));
    const body = {
      code: f.get('code'), name: f.get('name'), sponsor: f.get('sponsor'), phase: f.get('phase'), health: f.get('health'),
      approvedBudget: nOrNull('approvedBudget') ?? 0, startDate: f.get('startDate'), endDate: f.get('endDate'),
      expectedNpv: nOrNull('expectedNpv'), irr: nOrNull('irr'), summary: f.get('summary'), internalNotes: f.get('internalNotes'),
      investorVisible: f.get('investorVisible') !== null,
    };
    let id = p && p.id;
    if (p) await api('PATCH', `/projects/${id}`, body);
    else id = (await api('POST', '/projects', body)).id;
    await api('PUT', `/projects/${id}/teams`, { teamIds: f.getAll('teams').map(Number) });
    toast(p ? 'Project updated' : 'Project created');
    if (location.hash === `#/project/${id}`) route(); else location.hash = `#/project/${id}`;
  });
}

function lineDialog(p) {
  dialog(`Add budget line — ${p.code}`, [
    field('Category', inp('category', { required: true, maxlength: '80' })),
    field('Owning team', teamSelect('teamId', null), 'Only this team (plus finance and executives) will see the line.'),
    field('Budget (USD)', inp('budget', { type: 'number', min: '0', required: true })),
  ], async (f) => {
    await api('POST', `/projects/${p.id}/lines`, { category: f.get('category'), teamId: f.get('teamId') ? Number(f.get('teamId')) : null, budget: Number(f.get('budget')) });
    toast('Line added');
    route();
  });
}

function milestoneDialog(p) {
  dialog(`Add milestone — ${p.code}`, [
    field('Milestone', inp('name', { required: true, maxlength: '120' })),
    h('div', { class: 'form-grid' }, field('Due date', inp('dueDate', { type: 'date' })), field('Team', teamSelect('teamId', null))),
  ], async (f) => {
    await api('POST', `/projects/${p.id}/milestones`, { name: f.get('name'), dueDate: f.get('dueDate'), teamId: f.get('teamId') ? Number(f.get('teamId')) : null });
    toast('Milestone added');
    route();
  });
}

// ---------------- Requests ----------------
function requestTable(rows, showProject = true) {
  if (!rows.length) return h('p', { class: 'empty' }, 'Nothing here yet.');
  return h('div', { class: 'table-wrap' }, h('table', null,
    h('thead', null, h('tr', null, h('th', null, 'Subject'), showProject ? h('th', null, 'Project') : null, h('th', null, 'Type'), h('th', null, 'From'), h('th', null, 'Status'), h('th', null, 'Updated'))),
    h('tbody', null, rows.map((r) => {
      const go = () => { location.hash = `#/requests/${r.id}`; };
      return h('tr', { class: 'clickable', tabindex: '0', onclick: go, onkeydown: (e) => e.key === 'Enter' && go() },
        h('td', null, h('div', { class: 'title' }, r.subject)),
        showProject ? h('td', null, r.projectCode || 'General') : null,
        h('td', null, REQ_TYPE[r.type]),
        h('td', null, h('div', null, r.mine ? 'You' : r.author), h('div', { class: 'sub' }, r.team || r.authorRole)),
        h('td', null, reqBadge(r.status)),
        h('td', { class: 'small muted' }, when(r.updatedAt)));
    }))));
}

async function viewRequests(main) {
  const all = await api('GET', '/requests');
  const triage = can('requests.triage');
  const filters = triage
    ? [['needs', 'Needs action', (r) => ['open', 'pending_approval'].includes(r.status)], ['data_input', 'Data inputs', (r) => r.type === 'data_input'], ['answered', 'Answered', (r) => r.status === 'answered'], ['closed', 'Closed', (r) => ['closed', 'approved', 'rejected'].includes(r.status)], ['all', 'All', () => true]]
    : [['all', 'All', () => true], ['open', 'Waiting on finance', (r) => ['open', 'pending_approval'].includes(r.status)], ['answered', 'Answered', (r) => ['answered', 'approved', 'rejected', 'closed'].includes(r.status)]];
  let current = filters[0][0];
  const list = h('div');
  const bar = h('div', { class: 'filters', role: 'group', 'aria-label': 'Filter requests' });
  const draw = () => {
    fill(bar, ...filters.map(([k, l, fn]) => h('button', { type: 'button', 'aria-pressed': String(k === current), onclick: () => { current = k; draw(); } }, `${l} (${all.filter(fn).length})`)));
    fill(list, requestTable(all.filter(filters.find((f) => f[0] === current)[2])));
  };
  draw();
  fill(main, 
    h('div', { class: 'page-head' },
      h('div', null, h('h1', null, triage ? 'Request inbox' : 'My requests'),
        h('div', { class: 'sub' }, triage ? 'Questions, information requests and data inputs from downstream teams, executives and investors.' : 'Questions and submissions you’ve sent to the finance team.')),
      h('div', { class: 'spacer' }),
      can('requests.submit') ? h('button', { class: 'primary', type: 'button', onclick: () => requestDialog({}) }, 'New request') : null),
    h('div', { class: 'card' }, bar, list));
}

async function viewRequest(main, rid) {
  const r = await api('GET', `/requests/${encodeURIComponent(rid)}`);
  const triage = can('requests.triage');
  const pl = r.payload;
  const actions = [];
  if (triage && r.type === 'data_input' && r.status === 'pending_approval' && can('inputs.approve')) {
    actions.push(
      h('button', { class: 'primary', type: 'button', onclick: () => decide('approve') }, 'Approve & post'),
      h('button', { class: 'danger', type: 'button', onclick: () => decide('reject') }, 'Reject'));
  }
  if (triage && r.type !== 'data_input') {
    if (r.status !== 'closed') actions.push(h('button', { type: 'button', onclick: () => setStatus('closed') }, 'Close'));
    else actions.push(h('button', { type: 'button', onclick: () => setStatus('open') }, 'Reopen'));
  }
  async function setStatus(s) { try { await api('POST', `/requests/${r.id}/status`, { status: s }); toast('Updated'); route(); } catch (e) { toast(e.message); } }
  function decide(decision) {
    dialog(decision === 'approve' ? 'Approve and post to ledger' : 'Reject submission', [
      decision === 'approve' ? h('p', { class: 'muted' }, `This will set ${pl.category}, ${monthLabel(pl.period)} to ${pl.actual != null ? `actual ${money(pl.actual)}` : ''}${pl.actual != null && pl.forecast != null ? ' and ' : ''}${pl.forecast != null ? `forecast ${money(pl.forecast)}` : ''}.`) : null,
      field(decision === 'approve' ? 'Note to submitter (optional)' : 'Reason (shared with submitter)', inp('note', { tag: 'textarea', required: decision === 'reject' })),
    ], async (f) => {
      await api('POST', `/requests/${r.id}/decision`, { decision, note: f.get('note') });
      toast(decision === 'approve' ? 'Approved and posted' : 'Rejected');
      route();
    }, decision === 'approve' ? 'Approve' : 'Reject');
  }

  const replyBox = inp('body', { tag: 'textarea', required: true, maxlength: '5000', placeholder: triage ? 'Write a response…' : 'Add a follow-up…' });
  const internal = h('input', { type: 'checkbox', name: 'internal' });
  const replyForm = h('form', { onsubmit: async (e) => {
    e.preventDefault();
    try {
      await api('POST', `/requests/${r.id}/replies`, { body: replyBox.value, internal: internal.checked });
      toast('Reply posted');
      route();
    } catch (ex) { toast(ex.message); }
  } },
  field(triage ? 'Respond' : 'Follow up', replyBox),
  h('div', { class: 'row' }, triage ? h('label', { class: 'check' }, internal, 'Internal note (finance only)') : null, h('div', { class: 'spacer' }), h('button', { class: 'primary', type: 'submit' }, 'Post')));

  fill(main, 
    h('div', { class: 'crumbs' }, h('a', { href: '#/requests' }, '← Requests')),
    h('div', { class: 'page-head' },
      h('div', null, h('div', { class: 'row' }, h('h1', null, r.subject), reqBadge(r.status)),
        h('div', { class: 'sub' }, [REQ_TYPE[r.type], r.projectCode ? `${r.projectCode} · ${r.projectName}` : 'General', `from ${r.mine ? 'you' : r.author}${r.team ? ` (${r.team})` : ` (${r.authorRole})`}`, when(r.createdAt)].join(' · '))),
      h('div', { class: 'spacer' }), h('div', { class: 'row' }, actions)),
    h('div', { class: 'card' },
      h('div', { class: 'msg body' }, r.body),
      pl ? h('div', { class: 'payload' }, h('h3', null, 'Submitted figures'),
        h('dl', { class: 'kv' },
          h('dt', null, 'Budget line'), h('dd', null, pl.category),
          h('dt', null, 'Period'), h('dd', null, monthLabel(pl.period)),
          h('dt', null, 'Actual'), h('dd', null, money(pl.actual)),
          h('dt', null, 'Forecast'), h('dd', null, money(pl.forecast)))) : null,
      r.projectId ? h('p', { class: 'small' }, h('a', { href: `#/project/${r.projectId}` }, 'Open project →')) : null),
    h('h2', null, 'Conversation'),
    h('div', { class: 'thread' }, r.replies.length ? r.replies.map((x) => h('div', { class: `msg${x.internal ? ' internal' : ''}` },
      h('div', { class: 'meta' }, h('strong', null, x.author), h('span', null, x.authorRole), h('span', null, when(x.createdAt)), x.internal ? h('span', { class: 'badge warn' }, 'Internal') : null),
      h('div', { class: 'body' }, x.body))) : h('p', { class: 'muted' }, 'No replies yet.')),
    ['closed', 'approved', 'rejected'].includes(r.status) && !triage ? null : h('div', { class: 'card' }, replyForm));
}

// ---------------- Admin ----------------
const ROLE_OPTS = [['admin', 'Administrator'], ['analyst', 'Finance analyst'], ['executive', 'Executive'], ['investor', 'Investor'], ['team', 'Team member']];

async function viewUsers(main) {
  const users = await api('GET', '/users');
  const roleSel = (name, selected, opts = ROLE_OPTS) => {
    const s = inp(name, { tag: 'select' });
    opts.forEach(([v, l]) => s.append(h('option', { value: v, selected: v === selected ? 'selected' : null }, l)));
    return s;
  };
  const addUser = () => dialog('Invite user', [
    h('div', { class: 'form-grid' },
      field('Full name', inp('name', { required: true })),
      field('Work email', inp('email', { type: 'email', required: true })),
      field('Role', roleSel('role', 'team')),
      field('Team (team members only)', teamSelect('teamId', null))),
    field('Temporary password', inp('password', { type: 'password', required: true, minlength: '12', autocomplete: 'new-password' }), 'At least 12 characters. Share it securely and ask them to change it.'),
  ], async (f) => {
    await api('POST', '/users', { name: f.get('name'), email: f.get('email'), role: f.get('role'), teamId: f.get('teamId') ? Number(f.get('teamId')) : null, password: f.get('password') });
    toast('User created'); route();
  });
  const editUser = (u) => dialog(`Edit ${u.name}`, [
    h('div', { class: 'form-grid' }, field('Role', roleSel('role', u.role)), field('Team', teamSelect('teamId', u.team_id))),
    field('Reset password (optional)', inp('password', { type: 'password', minlength: '12', autocomplete: 'new-password' })),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'active', checked: u.active }), 'Account active'),
    h('p', { class: 'muted small' }, 'Changing role, team or status signs the user out everywhere.'),
  ], async (f) => {
    const body = { role: f.get('role'), teamId: f.get('teamId') ? Number(f.get('teamId')) : null, active: f.get('active') !== null };
    if (f.get('password')) body.password = f.get('password');
    await api('PATCH', `/users/${u.id}`, body);
    toast('User updated'); route();
  });
  const addTeam = () => dialog('New team', [field('Team name', inp('name', { required: true }))], async (f) => {
    await api('POST', '/teams', { name: f.get('name') });
    state.teams = await api('GET', '/teams');
    toast('Team created'); route();
  });

  fill(main, 
    h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Users & teams'), h('div', { class: 'sub' }, 'Each person’s role decides which view of the data they get.')),
      h('div', { class: 'spacer' }), h('button', { type: 'button', onclick: addTeam }, '+ Team'), h('button', { class: 'primary', type: 'button', onclick: addUser }, '+ Invite user')),
    h('div', { class: 'card' }, h('div', { class: 'table-wrap' }, h('table', null,
      h('thead', null, h('tr', null, h('th', null, 'Name'), h('th', null, 'Role'), h('th', null, 'Team'), h('th', null, 'Status'), h('th'))),
      h('tbody', null, users.map((u) => h('tr', null,
        h('td', null, h('div', { class: 'title' }, u.name), h('div', { class: 'sub' }, u.email)),
        h('td', null, (ROLE_OPTS.find((r) => r[0] === u.role) || [, u.role])[1]),
        h('td', null, u.team || '—'),
        h('td', null, u.active ? h('span', { class: 'badge good' }, 'Active') : h('span', { class: 'badge' }, 'Disabled')),
        h('td', { class: 'num' }, h('button', { type: 'button', class: 'link', onclick: () => editUser(u) }, 'Edit')))))))),
    h('div', { class: 'card' }, h('h2', null, 'What each role sees'),
      h('table', null, h('tbody', null,
        [['Administrator', 'Everything, plus users, branding and settings.'],
          ['Finance analyst', 'Everything. Edits projects and figures, answers requests, approves data inputs, issues access keys.'],
          ['Executive', 'Full detail on every project including valuation and internal notes. Read-only; can ask questions.'],
          ['Investor', 'Only projects marked “shared with investors”: rounded headline figures, quarterly trend, milestones. No line items or notes.'],
          ['Team member', 'Only projects their team works on, and only their team’s budget lines. Can submit actuals/forecasts for approval.']]
          .map(([r, d]) => h('tr', null, h('td', null, h('strong', null, r)), h('td', null, d)))))));
}

async function viewKeys(main) {
  const [keys, projects] = await Promise.all([api('GET', '/keys'), api('GET', '/projects')]);
  const create = () => {
    const role = inp('role', { tag: 'select' });
    [['investor', 'Investor view'], ['executive', 'Executive view'], ['team', 'Team view']].forEach(([v, l]) => role.append(h('option', { value: v }, l)));
    dialog('Create access key', [
      h('p', { class: 'muted small' }, 'A key lets someone sign in without an account. Limit it to specific projects and a short lifetime.'),
      field('Label (who is this for?)', inp('label', { required: true, placeholder: 'e.g. Series B lead — diligence' })),
      h('div', { class: 'form-grid' }, field('View', role), field('Team (team view only)', teamSelect('teamId', null)), field('Valid for (days)', inp('days', { type: 'number', min: '1', max: '365', value: '30', required: true }))),
      h('div', { class: 'field' }, h('label', null, 'Restrict to projects (leave all unchecked for every project the view allows)'),
        h('div', { class: 'stack' }, projects.map((p) => h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'projects', value: p.id }), `${p.code} · ${p.name}${p.investorVisible ? '' : ' (internal — hidden from investor keys)'}`)))),
    ], async (f, dlg) => {
      const res = await api('POST', '/keys', { label: f.get('label'), role: f.get('role'), teamId: f.get('teamId') ? Number(f.get('teamId')) : null, days: Number(f.get('days')), projectIds: f.getAll('projects').map(Number) });
      const copyBtn = h('button', { type: 'button', onclick: async () => { try { await navigator.clipboard.writeText(res.key); toast('Copied'); } catch { toast('Select the key and copy it manually'); } } }, 'Copy key');
      fill(dlg.querySelector('form'), 
        h('h2', null, 'Key created'),
        h('p', { class: 'notice' }, 'Copy this key now. For security it is stored only as a hash and cannot be shown again.'),
        h('div', { class: 'secret' }, res.key),
        h('p', { class: 'muted small' }, `Expires ${new Date(res.expiresAt).toLocaleString()}. Send it through a secure channel.`),
        h('div', { class: 'actions' }, copyBtn, h('button', { class: 'primary', type: 'button', onclick: () => { dlg.close(); route(); } }, 'Done')));
      return 'keep';
    }, 'Create key');
  };
  const revoke = async (k) => {
    if (!confirm(`Revoke “${k.label}”? Anyone using it is signed out immediately.`)) return;
    try { await api('POST', `/keys/${k.id}/revoke`); toast('Key revoked'); route(); } catch (e) { toast(e.message); }
  };
  const projName = (id) => (projects.find((p) => p.id === id) || { code: `#${id}` }).code;
  fill(main, 
    h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Access keys'), h('div', { class: 'sub' }, 'Shareable, expiring sign-in keys for investors, executives or teams without an account.')),
      h('div', { class: 'spacer' }), h('button', { class: 'primary', type: 'button', onclick: create }, '+ Create key')),
    h('div', { class: 'card' }, keys.length ? h('div', { class: 'table-wrap' }, h('table', null,
      h('thead', null, h('tr', null, h('th', null, 'Label'), h('th', null, 'View'), h('th', null, 'Scope'), h('th', null, 'Expires'), h('th', null, 'Last used'), h('th', null, 'Status'), h('th'))),
      h('tbody', null, keys.map((k) => {
        const expired = new Date(k.expires_at) < new Date();
        return h('tr', null,
          h('td', null, h('div', { class: 'title' }, k.label), h('div', { class: 'sub' }, `${k.prefix}… · by ${k.created_by || 'system'}`)),
          h('td', null, k.role + (k.team ? ` · ${k.team}` : '')),
          h('td', null, k.project_ids ? k.project_ids.map(projName).join(', ') : 'All allowed'),
          h('td', { class: 'small' }, new Date(k.expires_at).toLocaleDateString()),
          h('td', { class: 'small muted' }, k.last_used_at ? when(k.last_used_at) : 'Never'),
          h('td', null, k.revoked ? h('span', { class: 'badge crit' }, 'Revoked') : expired ? h('span', { class: 'badge' }, 'Expired') : h('span', { class: 'badge good' }, 'Active')),
          h('td', { class: 'num' }, !k.revoked && !expired ? h('button', { type: 'button', class: 'link', onclick: () => revoke(k) }, 'Revoke') : null));
      })))) : h('p', { class: 'empty' }, 'No keys yet.')));
}

async function viewAudit(main) {
  const rows = await api('GET', '/audit?limit=300');
  fill(main, 
    h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Audit log'), h('div', { class: 'sub' }, 'Every sign-in, change, approval and key event, newest first.'))),
    h('div', { class: 'card' }, h('div', { class: 'table-wrap' }, h('table', null,
      h('thead', null, h('tr', null, h('th', null, 'When'), h('th', null, 'Who'), h('th', null, 'Action'), h('th', null, 'Target'), h('th', null, 'Detail'), h('th', null, 'IP'))),
      h('tbody', null, rows.map((a) => h('tr', null,
        h('td', { class: 'small' }, when(a.ts)), h('td', { class: 'small' }, a.actor), h('td', null, h('code', null, a.action)),
        h('td', { class: 'small' }, a.target || ''), h('td', { class: 'small muted' }, (a.detail || '').slice(0, 140)), h('td', { class: 'small muted' }, a.ip || ''))))))));
}

async function viewSettings(main) {
  const s = state.me.settings;
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    try {
      await api('PUT', '/settings', { orgName: f.get('orgName'), productName: f.get('productName'), accentColor: f.get('accentColor'), investorDisclaimer: f.get('investorDisclaimer') });
      toast('Settings saved');
      await boot();
    } catch (ex) { toast(ex.message); }
  } },
  h('div', { class: 'form-grid' },
    field('Organization name', inp('orgName', { required: true, value: s.orgName })),
    field('Portal name', inp('productName', { required: true, value: s.productName })),
    field('Accent color', inp('accentColor', { type: 'color', value: s.accentColor }))),
  field('Investor disclaimer', inp('investorDisclaimer', { tag: 'textarea', required: true, value: s.investorDisclaimer })),
  h('button', { class: 'primary', type: 'submit' }, 'Save'));
  fill(main, 
    h('div', { class: 'page-head' }, h('div', null, h('h1', null, 'Branding & settings'), h('div', { class: 'sub' }, 'White-label the portal for your organization.'))),
    h('div', { class: 'card' }, form));
}

boot();

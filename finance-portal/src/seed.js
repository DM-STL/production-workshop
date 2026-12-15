/**
 * Demo data so the portal can be explored and demonstrated. All names are fictional.
 * Only runs when the database is empty and SEED_DEMO=1.
 */
import { hashPassword, generateAccessKey } from './auth.js';
import { tx } from './db.js';

export const DEMO_PASSWORD = 'demo-password-123';

export const DEMO_USERS = [
  { email: 'admin@example.com', name: 'Morgan Admin', role: 'admin' },
  { email: 'analyst@example.com', name: 'Avery Analyst', role: 'analyst' },
  { email: 'cfo@example.com', name: 'Casey Chief Financial Officer', role: 'executive' },
  { email: 'investor@example.com', name: 'Jordan Investor', role: 'investor' },
  { email: 'eng.lead@example.com', name: 'Riley Engineering Lead', role: 'team', team: 'Engineering' },
  { email: 'ops.lead@example.com', name: 'Sam Operations Lead', role: 'team', team: 'Operations' },
  { email: 'mkt.lead@example.com', name: 'Taylor Marketing Lead', role: 'team', team: 'Marketing' },
];

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function months(count, offsetFromNow) {
  const now = new Date();
  const out = [];
  for (let i = 0; i < count; i++) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offsetFromNow + i, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return out;
}

export function seedDemo(db, { log = false } = {}) {
  if (db.prepare('SELECT COUNT(*) AS n FROM users').get().n > 0) return null;
  const rand = rng(42);
  const periods = months(12, -9); // 9 months of history, current month, 2 ahead
  const current = months(1, 0)[0];
  const start = `${periods[0]}-01`;
  const end = `${periods[periods.length - 1]}-28`;
  let demoKey = null;

  tx(db, () => {
    db.prepare("UPDATE settings SET value = 'Demo Holdings' WHERE key = 'org_name'").run();
    const teamIds = {};
    for (const t of ['Engineering', 'Operations', 'Marketing'])
      teamIds[t] = Number(db.prepare('INSERT INTO teams (name) VALUES (?)').run(t).lastInsertRowid);

    const hash = hashPassword(DEMO_PASSWORD);
    for (const u of DEMO_USERS)
      db.prepare('INSERT INTO users (email, name, role, team_id, password_hash) VALUES (?, ?, ?, ?, ?)').run(u.email, u.name, u.role, u.team ? teamIds[u.team] : null, hash);

    const projects = [
      {
        code: 'PRJ-101', name: 'Plant Automation Upgrade', sponsor: 'COO Office', phase: 'Execution', health: 'on_track',
        npv: 6.8e6, irr: 21.5, investor: 1, bias: 0.97,
        summary: 'Robotic cells and line controls across two plants to lift throughput 18% and cut scrap.',
        notes: 'Vendor B rebate of $120k expected Q1; not yet in forecast.',
        lines: [['Engineering', 'Controls engineering', 1.1e6], ['Engineering', 'Software & integration', 0.7e6], ['Operations', 'Equipment install', 1.9e6], ['Operations', 'Training & ramp-up', 0.5e6]],
        milestones: [['Design freeze', -7, 'done', 'Engineering'], ['Plant A cells live', -2, 'done', 'Operations'], ['Plant B cells live', 1, 'in_progress', 'Operations'], ['Full-rate production', 3, 'pending', null]],
      },
      {
        code: 'PRJ-102', name: 'Customer Portal Relaunch', sponsor: 'Chief Digital Officer', phase: 'Build', health: 'at_risk',
        npv: 2.4e6, irr: 34.0, investor: 1, bias: 1.12,
        summary: 'New self-service portal with billing, order tracking and support chat.',
        notes: 'Overrun driven by payments-provider change; exec decision needed on scope cut vs. top-up.',
        lines: [['Engineering', 'Product engineering', 0.9e6], ['Engineering', 'Cloud infrastructure', 0.25e6], ['Marketing', 'Launch campaign', 0.3e6], ['Marketing', 'UX research', 0.15e6]],
        milestones: [['Beta release', -1, 'late', 'Engineering'], ['Payments integration', 1, 'in_progress', 'Engineering'], ['Public launch', 2, 'pending', 'Marketing']],
      },
      {
        code: 'PRJ-103', name: 'Distribution Center Expansion', sponsor: 'COO Office', phase: 'Execution', health: 'off_track',
        npv: 9.1e6, irr: 14.2, investor: 0, bias: 1.18,
        summary: 'Add 120k sq ft and automated sortation at the central distribution center.',
        notes: 'Confidential: site lease renegotiation in progress. Do not disclose to investors until signed.',
        lines: [['Operations', 'Construction', 5.2e6], ['Operations', 'Sortation system', 1.8e6], ['Engineering', 'WMS integration', 0.5e6]],
        milestones: [['Permits approved', -6, 'done', 'Operations'], ['Steel erected', -1, 'late', 'Operations'], ['Sortation commissioning', 2, 'pending', 'Engineering']],
      },
      {
        code: 'PRJ-104', name: 'Brand Refresh', sponsor: 'CMO', phase: 'Closing', health: 'on_track',
        npv: null, irr: null, investor: 0, bias: 0.93,
        summary: 'Updated identity, website templates and packaging.',
        notes: 'Agency fees under budget; release contingency at close.',
        lines: [['Marketing', 'Agency & design', 0.38e6], ['Marketing', 'Packaging rollout', 0.22e6]],
        milestones: [['Identity approved', -5, 'done', 'Marketing'], ['Packaging in stores', -1, 'done', 'Marketing'], ['Close-out', 1, 'in_progress', 'Marketing']],
      },
    ];

    for (const p of projects) {
      const budget = p.lines.reduce((a, l) => a + l[2], 0);
      const pid = Number(
        db.prepare(
          `INSERT INTO projects (code, name, sponsor, phase, health, start_date, end_date, budget, expected_npv, irr, summary, internal_notes, investor_visible)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(p.code, p.name, p.sponsor, p.phase, p.health, start, end, budget, p.npv, p.irr, p.summary, p.notes, p.investor).lastInsertRowid,
      );
      const teamsUsed = new Set(p.lines.map((l) => l[0]));
      for (const t of teamsUsed) db.prepare('INSERT INTO project_teams (project_id, team_id) VALUES (?, ?)').run(pid, teamIds[t]);
      for (const [team, category, lineBudget] of p.lines) {
        const lid = Number(db.prepare('INSERT INTO budget_lines (project_id, team_id, category, budget) VALUES (?, ?, ?, ?)').run(pid, teamIds[team], category, lineBudget).lastInsertRowid);
        // Bell-ish spend curve over the 12 periods.
        const weights = periods.map((_, i) => 0.6 + Math.sin(((i + 0.5) / periods.length) * Math.PI));
        const wsum = weights.reduce((a, b) => a + b, 0);
        periods.forEach((per, i) => {
          const plan = (lineBudget * weights[i]) / wsum;
          const forecast = Math.round(plan * p.bias);
          const actual = per < current ? Math.round(plan * p.bias * (0.9 + rand() * 0.2)) : null;
          db.prepare('INSERT INTO line_periods (line_id, period, actual, forecast) VALUES (?, ?, ?, ?)').run(lid, per, actual, forecast);
        });
      }
      for (const [name, offset, status, team] of p.milestones) {
        const due = `${months(1, offset)[0]}-15`;
        db.prepare('INSERT INTO milestones (project_id, team_id, name, due_date, status) VALUES (?, ?, ?, ?, ?)').run(pid, team ? teamIds[team] : null, name, due, status);
      }
    }

    const user = (email) => db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    const investor = user('investor@example.com');
    const eng = user('eng.lead@example.com');
    const cfo = user('cfo@example.com');
    const ins = db.prepare(
      `INSERT INTO requests (project_id, type, subject, body, payload, status, author_kind, author_id, author_label, author_role, team_id)
       VALUES (?, ?, ?, ?, ?, ?, 'user', ?, ?, ?, ?)`,
    );
    ins.run(2, 'question', 'What is driving the portal overrun?', 'The forecast moved by over 10% this quarter. Can you break down the drivers and the plan to recover?', null, 'open', investor.id, investor.name, 'investor', null);
    ins.run(1, 'info_request', 'Add downtime savings to the monthly pack', 'Please include realised downtime savings per plant alongside spend from next month.', null, 'answered', cfo.id, cfo.name, 'executive', null);
    db.prepare('INSERT INTO request_replies (request_id, author_label, author_role, body) VALUES (2, ?, ?, ?)').run('Avery Analyst', 'analyst', 'Agreed — we will add a savings tracker section starting with next month’s close.');
    const engLine = db.prepare("SELECT id FROM budget_lines WHERE project_id = 2 AND category = 'Product engineering'").get();
    ins.run(2, 'data_input', 'Revised forecast for payments work', 'Payments provider change adds two sprints. Updating next month’s forecast.', JSON.stringify({ lineId: engLine.id, category: 'Product engineering', period: months(1, 1)[0], actual: null, forecast: 145000 }), 'pending_approval', eng.id, eng.name, 'team', eng.team_id);

    const k = generateAccessKey();
    db.prepare(
      "INSERT INTO access_keys (label, key_hash, prefix, role, project_ids, expires_at, created_by) VALUES ('Board observer (demo)', ?, ?, 'investor', ?, ?, 1)",
    ).run(k.hash, k.prefix, JSON.stringify([1]), new Date(Date.now() + 30 * 86400000).toISOString());
    demoKey = k.raw;
  });

  if (log) {
    console.log('\nDemo data loaded. Sign in with any of these (password: %s):', DEMO_PASSWORD);
    for (const u of DEMO_USERS) console.log(`  ${u.role.padEnd(10)} ${u.email}`);
    console.log(`  Investor access key (PRJ-101 only): ${demoKey}\n`);
  }
  return { demoKey };
}

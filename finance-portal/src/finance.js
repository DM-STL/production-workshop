/**
 * Financial roll-ups and role-specific projections of a project.
 *
 * - full     (analyst, admin, executive): every line, period, valuation and internal note.
 * - team     (downstream teams): only the budget lines their team owns, plus schedule.
 * - investor (investors): curated headline figures, rounded; no line items, no notes.
 */
import { viewLevel } from './rbac.js';

const sum = (arr) => arr.reduce((a, b) => a + (b || 0), 0);
const round = (n, step) => Math.round(n / step) * step;

function lineStats(line, periods) {
  const actualToDate = sum(periods.map((p) => p.actual));
  const remaining = sum(periods.filter((p) => p.actual == null).map((p) => p.forecast));
  const eac = actualToDate + remaining;
  return {
    id: line.id,
    category: line.category,
    teamId: line.team_id,
    team: line.team_name ?? null,
    budget: line.budget,
    actualToDate,
    eac,
    variance: line.budget - eac,
    periods: periods.map((p) => ({ period: p.period, actual: p.actual, forecast: p.forecast })),
  };
}

function rollup(lines) {
  const budget = sum(lines.map((l) => l.budget));
  const actualToDate = sum(lines.map((l) => l.actualToDate));
  const eac = sum(lines.map((l) => l.eac));
  const byPeriod = new Map();
  for (const l of lines)
    for (const p of l.periods) {
      const cur = byPeriod.get(p.period) || { period: p.period, actual: null, forecast: 0 };
      if (p.actual != null) cur.actual = (cur.actual || 0) + p.actual;
      cur.forecast += p.forecast || 0;
      byPeriod.set(p.period, cur);
    }
  const series = [...byPeriod.values()].sort((a, b) => a.period.localeCompare(b.period));
  return {
    budget,
    actualToDate,
    eac,
    variance: budget - eac,
    variancePct: budget ? ((budget - eac) / budget) * 100 : 0,
    pctSpent: budget ? (actualToDate / budget) * 100 : 0,
    series,
  };
}

function loadProject(db, id) {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(id);
  if (!project) return null;
  const lines = db
    .prepare(
      `SELECT bl.*, t.name AS team_name FROM budget_lines bl
       LEFT JOIN teams t ON t.id = bl.team_id WHERE bl.project_id = ? ORDER BY bl.id`,
    )
    .all(id);
  const periodsStmt = db.prepare('SELECT * FROM line_periods WHERE line_id = ? ORDER BY period');
  const lineData = lines.map((l) => lineStats(l, periodsStmt.all(l.id)));
  const milestones = db
    .prepare(
      `SELECT m.*, t.name AS team_name FROM milestones m LEFT JOIN teams t ON t.id = m.team_id
       WHERE m.project_id = ? ORDER BY m.due_date`,
    )
    .all(id);
  const teams = db
    .prepare(
      `SELECT t.id, t.name FROM project_teams pt JOIN teams t ON t.id = pt.team_id
       WHERE pt.project_id = ? ORDER BY t.name`,
    )
    .all(id);
  return { project, lines: lineData, milestones, teams };
}

const milestoneView = (m) => ({ id: m.id, name: m.name, dueDate: m.due_date, status: m.status, team: m.team_name ?? null, teamId: m.team_id });

/**
 * Return the project as the given principal is allowed to see it, or null.
 * Callers must already have checked canSeeProject(); this decides *how much*.
 */
export function projectView(db, principal, id, { detail = true } = {}) {
  const data = loadProject(db, id);
  if (!data) return null;
  const { project: p, lines, milestones, teams } = data;
  const level = viewLevel(principal);
  const base = {
    id: p.id,
    code: p.code,
    name: p.name,
    phase: p.phase,
    health: p.health,
    startDate: p.start_date,
    endDate: p.end_date,
    summary: p.summary,
    view: level,
  };

  if (level === 'full') {
    const r = rollup(lines);
    return {
      ...base,
      sponsor: p.sponsor,
      investorVisible: !!p.investor_visible,
      teams,
      expectedNpv: p.expected_npv,
      irr: p.irr,
      internalNotes: p.internal_notes,
      approvedBudget: p.budget,
      ...r,
      series: detail ? r.series : undefined,
      lines: detail ? lines : undefined,
      milestones: detail ? milestones.map(milestoneView) : undefined,
      updatedAt: p.updated_at,
    };
  }

  if (level === 'team') {
    const mine = lines.filter((l) => l.teamId === principal.teamId);
    const r = rollup(mine);
    return {
      ...base,
      sponsor: p.sponsor,
      teamScope: teams.find((t) => t.id === principal.teamId)?.name ?? null,
      ...r,
      series: detail ? r.series : undefined,
      lines: detail ? mine : undefined,
      milestones: detail ? milestones.map(milestoneView) : undefined,
    };
  }

  if (level === 'investor') {
    const r = rollup(lines);
    // Quarterly, cumulative, rounded — enough to show trajectory, not ledger detail.
    const quarters = new Map();
    for (const s of r.series) {
      const [y, m] = s.period.split('-').map(Number);
      const q = `${y}-Q${Math.ceil(m / 3)}`;
      const cur = quarters.get(q) || { period: q, actual: null, forecast: 0 };
      if (s.actual != null) cur.actual = (cur.actual || 0) + s.actual;
      cur.forecast += s.forecast;
      quarters.set(q, cur);
    }
    const series = [...quarters.values()].map((q) => ({
      period: q.period,
      actual: q.actual == null ? null : round(q.actual, 10000),
      forecast: round(q.forecast, 10000),
    }));
    return {
      ...base,
      budget: round(r.budget, 10000),
      actualToDate: round(r.actualToDate, 10000),
      eac: round(r.eac, 10000),
      variance: round(r.variance, 10000),
      variancePct: Math.round(r.variancePct * 10) / 10,
      pctSpent: Math.round(r.pctSpent),
      irr: p.irr,
      series: detail ? series : undefined,
      milestones: detail ? milestones.map((m) => ({ id: m.id, name: m.name, dueDate: m.due_date, status: m.status })) : undefined,
    };
  }
  return null;
}

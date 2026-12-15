/**
 * Role-based access control. Every rule about "who sees what" lives here and is
 * enforced on the server: the browser only ever receives the projection that the
 * caller's role allows, so hidden data never leaves the server.
 */

export const ROLES = ['admin', 'analyst', 'executive', 'investor', 'team'];
/** Roles that can be granted through a shareable access key (never admin/analyst). */
export const KEY_ROLES = ['executive', 'investor', 'team'];

export const ROLE_LABELS = {
  admin: 'Administrator',
  analyst: 'Finance analyst',
  executive: 'Executive',
  investor: 'Investor',
  team: 'Team member',
};

const PERMISSIONS = {
  admin: ['users.manage', 'keys.manage', 'settings.manage', 'audit.view', 'projects.edit', 'view.full', 'requests.triage', 'inputs.approve'],
  analyst: ['keys.manage', 'audit.view', 'projects.edit', 'view.full', 'requests.triage', 'inputs.approve'],
  executive: ['view.full', 'requests.submit'],
  investor: ['view.investor', 'requests.submit'],
  team: ['view.team', 'requests.submit', 'inputs.submit'],
};

export const can = (p, perm) => !!p && (PERMISSIONS[p.role] || []).includes(perm);
export const permissionsFor = (p) => [...(PERMISSIONS[p.role] || [])];

export function viewLevel(p) {
  if (can(p, 'view.full')) return 'full';
  if (can(p, 'view.investor')) return 'investor';
  if (can(p, 'view.team')) return 'team';
  return 'none';
}

/** IDs of projects this principal may see at all. */
export function visibleProjectIds(db, p) {
  const level = viewLevel(p);
  let ids;
  if (level === 'full') ids = db.prepare('SELECT id FROM projects').all().map((r) => r.id);
  else if (level === 'investor')
    ids = db.prepare('SELECT id FROM projects WHERE investor_visible = 1').all().map((r) => r.id);
  else if (level === 'team' && p.teamId)
    ids = db.prepare('SELECT project_id AS id FROM project_teams WHERE team_id = ?').all(p.teamId).map((r) => r.id);
  else ids = [];
  if (Array.isArray(p.projectScope)) {
    const scope = new Set(p.projectScope);
    ids = ids.filter((id) => scope.has(id));
  }
  return ids;
}

export const canSeeProject = (db, p, projectId) => visibleProjectIds(db, p).includes(Number(projectId));

/** Can this principal read a given request thread? */
export function canSeeRequest(db, p, r) {
  if (can(p, 'requests.triage')) return true;
  if (r.project_id != null && !canSeeProject(db, p, r.project_id)) return false;
  if (r.author_kind === p.kind && r.author_id === p.id) return true;
  // Team members collaborate on their team's requests.
  if (p.role === 'team' && p.teamId && r.team_id === p.teamId && r.author_role === 'team') return true;
  return false;
}

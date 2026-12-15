# Project Finance Portal

A secure, self-hosted, white-label portal where finance teams share project financials and tracking with the right people at the right level of detail:

| Role | What they see | What they can do |
|---|---|---|
| **Administrator** | Everything | Manage users & teams, branding, settings, plus everything an analyst can do |
| **Finance analyst** | Every project in full detail | Create and edit projects, budget lines, monthly actuals and forecasts, and milestones. Answer requests, approve or reject data inputs, issue access keys, view the audit log |
| **Executive / C-suite** | Every project in full detail, including valuation (NPV/IRR) and internal notes | Read-only. Ask questions and request information |
| **Investor** | Only projects marked *shared with investors*: rounded headline figures, a quarterly trend and milestones. No line items, vendors, sponsors or internal notes | Ask questions and request information |
| **Team member** (downstream team) | Only projects their team is on, and only **their team's** budget lines, plus schedules | Ask questions, request information, **submit actuals and forecasts** that go to finance for approval before they reach the ledger |

People sign in with **email and password**, or with an **access key**: an expiring, revocable key scoped to a role, a team and specific projects. Keys suit investors, board observers or contractors who shouldn't need a full account.

## Quick start (demo)

Requires Node.js 22.13 or later. Nothing else: the database is SQLite and is built into Node.

```bash
cd finance-portal
npm install
npm run dev          # seeds demo data, http://localhost:3000
```

Demo accounts all use the password `demo-password-123`:

| Email | Role |
|---|---|
| admin@example.com | Administrator |
| analyst@example.com | Finance analyst |
| cfo@example.com | Executive |
| investor@example.com | Investor |
| eng.lead@example.com / ops.lead@example.com / mkt.lead@example.com | Team members |

The server log also prints a demo investor **access key** that is limited to one project.

Run the tests (security and role rules) with `npm test`.

## Production deployment

```bash
npm ci --omit=dev
NODE_ENV=production \
PORT=3000 \
DB_FILE=/var/lib/finance-portal/portal.db \
TRUST_PROXY=1 \
ADMIN_EMAIL=you@yourco.com ADMIN_PASSWORD='a-long-unique-password' \
npm start
```

* Put it behind HTTPS (a reverse proxy such as nginx, Caddy, or a cloud load balancer). With `NODE_ENV=production`, cookies are marked `Secure` and HSTS is sent. Set `TRUST_PROXY=1` when behind one proxy so client IPs are logged correctly.
* `ADMIN_EMAIL` and `ADMIN_PASSWORD` create the first admin only when the database is empty. Alternatively, run `npm run create-admin -- you@yourco.com "Your Name"`.
* **Never set `SEED_DEMO=1` in production.**
* Back up the single `DB_FILE`. SQLite in WAL mode is fine for hundreds of users. For more, swap `src/db.js` for Postgres.

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | 3000 | HTTP port |
| `DB_FILE` | `./data/portal.db` | SQLite database path |
| `NODE_ENV` | — | `production` enables Secure cookies and HSTS |
| `COOKIE_SECURE` | follows `NODE_ENV` | Force `1` or `0` |
| `TRUST_PROXY` | off | Express `trust proxy` setting |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` | — | Bootstrap the first admin |
| `SEED_DEMO` | off | `1` loads demo data into an empty database |

## How the security works

* **Server-side authorization.** The browser only ever receives the projection of the data that the caller's role allows (`src/finance.js`, `src/rbac.js`). Hidden fields are never sent and then hidden in the page; they never leave the server. A project you aren't cleared for returns `404`, so its existence isn't revealed.
* **Passwords** are hashed with scrypt and a per-user salt. Login takes the same time whether or not the account exists, and is rate-limited per IP and email.
* **Sessions** use random 256-bit tokens, stored only as SHA-256 hashes. Cookies are `HttpOnly` and `SameSite=Strict`. Sessions end after 30 minutes idle or 8 hours total. Disabling a user, changing their role or team, or revoking a key ends their sessions immediately.
* **CSRF protection.** Every state-changing request must carry a per-session token in a header.
* **Access keys** are shown once at creation and stored only as hashes. They can't grant admin or analyst rights, they always expire (at most 365 days), and they can be limited to specific projects.
* **Data inputs from teams** never change figures directly. They queue for analyst approval, and teams can only submit against budget lines their own team owns.
* **Audit log** of every sign-in, failed sign-in, change, approval and key event, with IP.
* **Browser hardening.** A strict Content-Security-Policy (no inline scripts or styles, no framing), `nosniff`, `no-referrer`, and all user text rendered as text, never as HTML.

Before putting real financial data in, also consider: SSO (SAML or OIDC through your identity provider), MFA, encrypted disk or database at rest, a penetration test, and your company's data-classification and retention policies.

## White-labeling

Admins can change the organization name, portal name, accent color and investor disclaimer under **Branding & settings**. Nothing in the code is tied to a specific company, so each customer gets their own branded deployment and their own database.

## Project layout

```
src/server.js    HTTP server, security headers, config
src/api.js       REST API routes
src/rbac.js      Roles, permissions, who-can-see-what
src/finance.js   Roll-ups and per-role projections
src/auth.js      Passwords, sessions, access keys, CSRF, rate limiting
src/db.js        SQLite schema
src/seed.js      Demo data (fictional)
public/          Single-page client (vanilla JS, no build step)
test/            Role and security tests (node:test)
```

## Roadmap ideas

SSO and MFA · Excel/CSV import of actuals · scheduled email digests per role · document attachments on requests · multi-currency · Postgres and multi-tenant hosting · per-project custom fields.

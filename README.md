# OneNest

A multi-tenant SaaS for small merchants: store catalogue, orders, a credits ledger, an inbox for channel messages, a content calendar, ad templates and an owner console. Built as a local build — every outside integration (AI providers, Meta/WhatsApp/Instagram, Telegram, Shopify, payments) is mock or an offline rehearsal, and nothing here is deployed.

The Arabic UI is the product's primary language; the code, docs and this README are in English.

## Stack

- Node.js `^22.12.0 || ^24.0.0 || >=26.0.0`, npm workspaces.
- `packages/core` — TypeScript domain logic: roles and sections, credits ledger, pricing, sales flow, comment rules. No HTTP, no SQL.
- `apps/api` — plain Node ES modules: `src/server.mjs` (HTTP, security headers, rate limits), `src/repo.mjs` (all SQL and transactions), `src/db.mjs` (boot, roles, migrations), `migrations/` (175 numbered `.sql` files).
- `apps/web/public` — static pages (`index.html`, `landing.html`, `demo.html`) with plain JS and CSS. No framework, no CDN.
- `apps/mobile` — Capacitor wrapper shell.
- PostgreSQL (embedded locally, `DATABASE_URL` in production). Dependencies: `pg`, `sharp`.

## Run locally

```bash
npm ci
npm run start --workspace @wakeel/api     # http://localhost:8787
```

The first run boots an embedded PostgreSQL for development and prepares the database on its own. `PORT=8790 npm run start --workspace @wakeel/api` changes the port. On Windows, `start-OneNest.bat` (or `node start-app.js` anywhere) installs dependencies once and opens the browser.

Configuration: copy `.env.example` to `.env`. Nothing is required for local development; the values it lists are required in production.

## Architecture

- **Three database roles.** `wakeel_app` (unprivileged, normal traffic), `wakeel_auth` (login and session functions), `wakeel_platform` (owner actions). Passwords come from environment values, never from source.
- **Tenant isolation in two layers.** The API checks membership before any access and answers 404 to non-members; PostgreSQL row-level security is enabled and forced with tenant policies, and normal traffic runs under the unprivileged role so the policies apply.
- **Migrations** run once per file in name order, each in its own transaction, under a Postgres advisory lock, recorded in `_migrations`.
- **Sessions and tenant context** store SHA-256 hashes of bearer tokens; the raw token is never stored.
- **Credits ledger** (`packages/core/src/ledger.ts`): FIFO batches with expiry, atomic deduction with a required idempotency key, refunds as compensating batches, and a database-side version of the same rules.
- **Rate limits** per `ip|path` sliding window (10 attempts / 5 minutes on auth routes), with `x-forwarded-for` untrusted unless `TRUST_PROXY=1`.
- **Keyset pagination** with HMAC-signed cursors for orders and top-ups.

## What is implemented

- Signup, login, sessions with expiry and revocation, password change, account erase, MFA for operators.
- Tenants, memberships, ten sections with per-section permissions enforced on the routes.
- Catalogue with CSV import, product comments, manual content entry.
- Orders: server-side pricing, COD flow, explicit confirmation with stock reservation, cancel and transitions matrix, order details and title history.
- Inbox for simulated channel events (consent-fenced, no outbound send path), reply suggestions from a tagged mock provider.
- Content calendar: 7-day plan from real catalogue items, per-item approval bound to the exact text, local scheduling.
- Ads templates and budget rules, automation rules.
- Credits: platform-review top-ups, usage periods, plan and top-up history.
- Owner console (`/admin.html`) with its own visual identity, operator provisioning only through `scripts/grant-operator.mjs`.
- Service booking design and shipping rules (provisional data, clearly labelled).

## Tests

```bash
npm run test --workspace @wakeel/core        # 19 domain tests (vitest)
cd apps/api && node --test test/*.test.mjs   # API suite: 370 files, ~967 test cases
```

The API suite boots its own embedded PostgreSQL. Some tests drive the UI through `puppeteer-core` and expect a Chrome binary, and they write screenshots to `/tmp/qa` (create it first).

Three upgrade proofs (`apps/api/test/*.history.mjs`) replay code from historical commits with `git archive`; they are kept out of the default run because they need the original repository history. Run them with `node --test test/*.history.mjs` from a clone that has it.

## Docs

- `ARCHITECTURE.md` — why plain Node and PostgreSQL, and how layers stay apart.
- `docs/SYSTEM-DESIGN.md` — the built system, file by file.
- `docs/stack-and-editing.md` — stack decisions and how to edit safely.
- `docs/` — feature contracts: channel adapter, connector auth, consent fence, outbound ledger, receipt reconciliation, order details, booking design, deployment operator pack.

## Status and limits

- Local build. No live AI provider, no Meta/WhatsApp/Instagram/Telegram/Shopify connection, no payments. Provider adapters are mock or offline rehearsals and are labelled as such in the UI.
- Not deployed. No production acceptance, no load test, no paid security review.
- Rate-limit and cursor-secret state is per process, so more than one API instance would not share it.
- `repo.mjs` and `app.js` are large files and real maintenance debt; new logic belongs in small modules with their own tests.
- Reconciliation of stuck operations is a manual operator action; there is no scheduler or alerting for it yet.
- Demo data uses the `@onenest.local` email domain. Production refuses to start on a database that still contains demo accounts or their tenants.

## Repo notes

- Keep the repository private if it is pushed anywhere; it is a working build, not a release.
- `.gitignore` blocks `.env`, databases (`*.db`), `.pgdata/`, `data/`, `uploads/`, `node_modules/`, logs, signing material and auth state.
- Secrets belong in `.env` (copy `.env.example`). The API refuses to start in production while a required secret is missing or still a demo value.

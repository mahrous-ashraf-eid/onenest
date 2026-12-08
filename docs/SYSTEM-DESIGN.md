# OneNest system design

Every claim below was checked against the code in this folder (file names given). Local only, test values only.

## 1. Shape of the system
Three layers, kept apart on purpose (ARCHITECTURE.md):
- `packages/core` (TypeScript): pure domain logic with no HTTP or SQL. Files: `roles.ts`, `ledger.ts`, `pricing.ts`, `salesFlow.ts`, `commentRules.ts`, each with tests.
- `apps/api` (plain Node, ES modules): `src/server.mjs` is the thin HTTP layer (routing, security headers, rate limits). `src/repo.mjs` is the repository layer (all SQL, rules, transactions). `src/db.mjs` boots PostgreSQL and applies migrations. `migrations/` holds 175 numbered .sql files.
- `apps/web/public`: static pages (`index.html`, `landing.html`, `demo.html`) with `app.js`, `styles.css`, `hd-tokens.css`, `onenest-brand.css`. No framework, no CDN. `apps/mobile` is a Capacitor wrapper shell.

## 2. Runtime environment
- Node 22 or newer (root package.json `engines`). Dependencies in the API: `pg` and `sharp`. Dev: `embedded-postgres` and `puppeteer-core`.
- Database: PostgreSQL. Locally an embedded instance (`db.mjs`); in production `DATABASE_URL` points at a managed one. Three roles are used: `wakeel_app` (unprivileged, normal traffic), `wakeel_auth` (login and session functions) and `wakeel_platform` (owner/platform actions). Their passwords are set after migration by `provisionAppRole`.
- Background work lives in `src/workers/` (`local-dispatch.mjs`, `local-publish.mjs`). Outside integrations (WhatsApp, Messenger, Instagram, Telegram, Shopify, AI) sit in `src/providers/` and are offline or mock in this build; no live keys exist here.

## 3. Data model and isolation
- One tenant per brand. Users join a tenant through memberships with a role (`owner` or `member`) and a list of allowed sections (ten: inbox, comments, orders, products, ads, calendar, assistant, automation, billing, settings). `canAccess` in `roles.ts`: owners pass everything, members only their sections.
- Isolation has two levels. The API checks membership before any access and answers 404 to non-members. PostgreSQL row-level security (enabled and forced) with tenant policies is the second wall, and traffic uses the unprivileged role so the policies really apply.
- Migrations: applied once per file in name order, each file in its own transaction, under a Postgres advisory lock (id 727272) so two boots cannot race. A `_migrations` table records what ran.
- Tokens: sessions and tenant context use SHA-256 hashes of the bearer token (`hashToken` in `repo.mjs`); the raw token is not stored. Old scrypt password hashes are upgraded through a wrapped path.

## 4. Algorithms and data structures
- Rate limits for login and signup: per `ip|path` sliding window, a Map of timestamp arrays, pruned periodically (`server.mjs`, `rateLimited`). Store ordering has its own window map with a size cap and pruning. The limit is 10 attempts per 5 minutes per IP and path, and failed logins also count per account in `server.mjs` (red-team probe: 10 failures, then 429). Other sensitive routes (MFA, account erase, export) have their own small windows.
- Pagination: keyset (cursor) pagination for orders and top-ups. The cursor is signed with HMAC-SHA256 using a per-process random secret and the session hash, carries tenant, snapshot time and the last (time, id), is limited to 2048 characters, and is rejected when it does not verify (`repo.mjs`).
- Credits ledger (`ledger.ts`): batches with an expiry; a deduction takes from the batches that expire first (sorted by expiry), refuses if the total is short, and an idempotency key makes a repeated deduction a no-op. The database version enforces the same rules with a required idempotency key (max 512 characters, no NUL, `sys:` prefix reserved) in `repo.deduct`.
- Sales flow (`salesFlow.ts`): an order draft is checked for missing fields, total is price times quantity plus shipping, and a draft confirms only after the customer approves.
- Comment rules (`commentRules.ts`): first matching rule wins, with template rendering.
- Owner overview (browser, `app.js`): period filters, a 14-day sales bar chart, and the "quick order insights" card (average order, canceled share, last-7-day sales, status mix, top five products). All are computed in the browser from the orders already loaded, drawn as inline SVG with `textContent` only.

## 5. How components connect
Browser (`app.js`) calls `/api/...` with a bearer token; `server.mjs` applies rate limits and security headers, resolves the session, then calls `repo.mjs`, which runs SQL under the right database role and tenant context. Static pages are served by the same server with `content-security-policy` that allows only same-origin script and style (no inline style, so the UI sets styles through scripts or classes). Themes: `light`, `dark` and `classic` set `data-theme` on the root element; choice is kept in `localStorage` (`hd-theme`).

## 6. Known limits
- Rate-limit and cursor-secret state is per process, so more than one API instance would not share it.
- Integrations are offline rehearsals; real providers need keys and approval from the owner.

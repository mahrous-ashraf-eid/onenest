# OneNest: store operations suite

One web app that runs a small merchant's store: a catalogue, an order book with cash-on-delivery confirmation, a points ledger, an inbox for customer messages, comment replies, a content calendar, ad drafts, and an owner console. Arabic-first and right-to-left throughout, with one language switch and one dashboard that every section lives in.

The demo store in every screenshot is متجر تجريبي, a made-up tenant that ships with the build.

It is built for the person actually running a small shop: the owner who takes the orders, answers the messages, sets the prices and the stock, and wants one screen instead of five tabs.

> **This is a demo build.** Every order, name, price and message in it is generated demo data. No outside integration is live: the AI provider, Meta, WhatsApp, Instagram, Telegram, Shopify and payments are mocks or offline rehearsals. It runs on localhost over plain HTTP and has no production hardening. See [Before a real store uses this](#before-a-real-store-uses-this).

## The sections

| Section | What it does | Who signs in |
|---|---|---|
| Overview (الرئيسية) | Sales, orders and points balance for the period, with cards that open the section behind each number. | Owner |
| Orders (الأوردرات) | The order book in eight columns: customer, phone, address, created, product, total, status, action. Server-side pricing, cash-on-delivery confirmation with stock reservation, cancel, and a details panel. | Owner, orders permission |
| Inbox (المحادثة) | Customer conversations from simulated channels, marked new, with Nabih's draft reply beside the one you open. There is no outbound send path. | Owner, inbox permission |
| Comments (التعليقات) | People's comments on posts and the reply rules behind them, with a sample comment box that runs the saved rules and shows the draft it produces. | Owner, comments permission |
| Products (المنتجات) | The catalogue: name, price, stock, an alert threshold per product, and CSV import and export at the top of the page. | Owner, products permission |
| Customers (العملاء) | Customers collected from the orders by phone number, with order count, total and last order, and a link to the full details. | Owner, orders permission |
| Ads (الإعلانات) | Campaign and ad drafts with budget rules. Nothing is published and no money moves. | Owner, ads permission |
| Settings (الإعدادات) | Team members with eleven per-section permissions, the transfer details shown to customers, the accepted payment methods, and the automatic confirmation policy. | Owner only |
| Account (الحساب) | The account email, logout, password change, and the store's points balance with top-up requests. | Owner |

Eleven sections carry a permission of their own (`SECTIONS` in `apps/api/src/config.mjs`), and the side rail draws one item per section the signed-in member can open.

## Requirements and how to run it

- Node.js 22.12 or newer. 24 and 26 work too.
- No database server to install: the API boots an embedded PostgreSQL on port 5433 for development. Point `DATABASE_URL` at an external Postgres to skip it.
- Ports 8787 (app) and 5433 (database) free on the machine.

```bash
npm ci
npm run start --workspace @wakeel/api
```

Open http://localhost:8787/index.html and create a store from the signup form; the dashboard opens on the new tenant. The database files land in `apps/api/.pgdata`, which is git-ignored.

Two more entry points in the repo root: `start-OneNest.bat` on Windows (or `node start-app.js` anywhere) checks the Node version, installs the packages on the first run and opens the browser.

Other commands that exist in `package.json`:

| Command | What it does |
|---|---|
| `npm run start --workspace @wakeel/api` | Starts the API and the web app on one port |
| `PORT=8790 npm run start --workspace @wakeel/api` | Same, on another port |
| `npm run test` | Runs the test suites of every workspace |
| `npm run test --workspace @wakeel/core` | Domain logic tests (vitest) |
| `cd apps/api && node --test test/*.test.mjs` | The API suite, 370 files |
| `npm run typecheck` | TypeScript check for the domain package |
| `npm run owner:demo` | Creates a demo owner account |
| `node apps/api/scripts/grant-operator.mjs` | Provisions an owner-console operator, the only way in |
| `npm run backup --workspace @wakeel/api` | Writes a backup of the database |
| `npm run test:release --workspace @wakeel/api` | Release regression run |

The API suite boots its own embedded PostgreSQL. Some of its files drive the real UI through `puppeteer-core` and write screenshots to `/tmp/qa`, so create that folder first and have Chrome installed at `/usr/bin/google-chrome`.

## Repository layout

```
onenest/
├── package.json              npm workspaces, Node engine range
├── start-app.js              one-click launcher used by start-OneNest.bat
├── ARCHITECTURE.md           why plain Node and PostgreSQL, and how the layers stay apart
├── packages/
│   └── core/                 TypeScript domain logic: roles, ledger, pricing, sales flow, comment rules
├── apps/
│   ├── api/
│   │   ├── src/              server.mjs (HTTP), repo.mjs (SQL), db.mjs (boot, roles), config.mjs (prices)
│   │   ├── migrations/       175 numbered SQL migrations
│   │   ├── scripts/          migrate, grant-operator, backups, help media
│   │   └── test/             370 test files, plus 3 history replay files
│   ├── web/public/           plain HTML, JS and CSS: index.html, store.html, landing.html, admin.html, legal.html
│   └── mobile/               Capacitor shell
├── deploy/                   nginx example, systemd units, backup timer
├── docs/                     32 documents: feature contracts and decisions
├── security/                 production guard
└── screenshots/              the images used in this README
```

## Stack

| Layer | What it is |
|---|---|
| Dashboard UI | Plain HTML, JavaScript and CSS, no framework and no build step |
| Server | Node.js ES modules, no HTTP framework |
| Data | PostgreSQL, embedded through `embedded-postgres` in development, `DATABASE_URL` in production |
| Runtime dependencies | `pg` and `sharp`, nothing else |
| Domain logic | TypeScript in `packages/core`, tested with vitest |
| API tests | `node:test`, 370 files, some of them driving Chrome through `puppeteer-core` |
| Mobile | Capacitor shell |
| Fonts | Cairo for Arabic, Georgia for English headings, both served from the repo |

## Architecture

```
  browser
     |
     v
  api :8787 ................. static pages + JSON API
     |                          bearer session, SHA-256 hash stored, raw token never stored
     |
     +--> wakeel_auth .......... login, signup, session functions
     +--> wakeel_app ........... normal traffic, unprivileged, row-level security forced
     +--> wakeel_platform ...... owner console actions
     |
     v
  PostgreSQL (embedded on :5433 in development, DATABASE_URL in production)
```

Every request carries a tenant, and the API answers 404 to a member who is not in it. Behind that, PostgreSQL row-level security is enabled and forced with tenant policies, and normal traffic runs as the unprivileged role, so the policies apply even if a route forgets its check.

## How the shared parts work

**Tenant isolation in two layers.** The API checks membership before any read or write and answers 404 rather than 403 to a non-member, so the existence of a tenant is not something a stranger can probe. Underneath, `wakeel_app` has no `BYPASSRLS`, the tables carry tenant policies, and the connection for normal traffic is set to the tenant of the session. A route that forgets its membership check still cannot read another store's rows.

**Three database roles, no passwords in the source.** `wakeel_app` for normal traffic, `wakeel_auth` for the login and session functions, `wakeel_platform` for owner actions. Each password comes from an environment value, and production refuses to start while one is missing or still a demo value.

**Migrations run once, in order, under a lock.** `apps/api/src/db.mjs` applies each file in `migrations/` once, in name order, each inside its own transaction, under a PostgreSQL advisory lock, and records it in `_migrations`. A failed migration rolls back alone and the next boot retries it.

**Sessions are hashes on the server.** A bearer token is issued once and only its SHA-256 hash is stored. Changing a password ends every earlier session and keeps only the new one. Rate limits sit on the auth routes (10 attempts per 5 minutes per `ip|path`), and `x-forwarded-for` is not trusted unless `TRUST_PROXY=1`.

**The points ledger.** `packages/core/src/ledger.ts` keeps FIFO batches with an expiry, deducts atomically with a required idempotency key, refunds as compensating batches, and has a database-side twin of the same rules so a direct SQL path cannot drift from the code.

**Prices live in one file, marked by source.** `apps/api/src/config.mjs` holds the price table, the shipping table by governorate, the top-up packs and the trial grant. Every value carries `verified` or `provisional`, and a provisional value is never presented to the merchant as final. Shipping is always computed on the server and never accepted from the client.

**One language switch.** The dashboard reads `hd-lang` and sets `lang` on the document. Arabic is the product's primary language; English is a full second pass, not a machine translation layer, and the tests cover both.

**Reads are keyset paginated.** Orders and top-ups page with HMAC-signed cursors, so a cursor cannot be edited to walk another tenant's rows.

## The design system

The dashboard is themed from two files: `apps/web/public/styles.css` for the shell and `apps/web/public/onenest-brand.css` for the brand layer.

- **Two colours carry the identity:** deep green `#24483D` and ivory `#F5F1E8`, with one pastel set for the three action buttons in a row (confirm, cancel, details) so the destructive one is never the loudest thing on the screen.
- **Cairo for Arabic, Georgia for English headings**, both from the repo, no CDN and no web font request.
- **A 188px side rail.** Every nav label fits on one line inside it; the longest one needs 160px of the 160px available.
- **A fixed eight-column order table** measured at 1366×768: `85 / 85 / 110 / 78 / 85 / 62 / 100 / 168` pixels, with the header centres sitting on the cell centres.
- **One help line per section**, at the top of the screen, in Egyptian Arabic, explaining what the section is for before you use it.
- **Honest labels.** A screen that does not publish, send or charge says so on itself: «تجريبي», «محاكاة محلية», «معاينة هيكلية».

## Screenshots

Every screenshot below comes from a fresh build: `npm ci`, the API started on a clean database, then a seeded demo tenant. The names, orders, prices and messages in them are generated by the QA seed script. Nothing here is a real customer, a real order or a real message.

| Screenshot | Section | What it shows |
|---|---|
| ![01 overview](screenshots/01-overview.png) | Overview | The overview: the period summary of sales, orders and points balance, and the cards that open each section. |
| ![02 orders](screenshots/02-orders.png) | Orders | The order book in its eight columns, one row per order with the customer, the phone, the address, the created date, the product, the total, the status pill and the three actions. |
| ![03 inbox](screenshots/03-inbox.png) | Inbox | The inbox: four conversations, the new badge on the ones not read, the channel under each customer name, the search box and the four filter tabs, with Nabih's workshop panel beside them. |
| ![04 comments](screenshots/04-comments.png) | Comments | The comments section: the sample comment box with the reply Nabih drafted under it, and the reply rules underneath that. |
| ![05 products](screenshots/05-products.png) | Products | The products page from the top: the CSV import card with its download and export buttons, and the catalogue below it with price, stock and the alert threshold per product. |
| ![06 customers](screenshots/06-customers.png) | Customers | Customers collected from the orders: one card per phone number with the order count, the total and the last order date. |
| ![07 ads](screenshots/07-ads.png) | Ads | The ads section: campaign and ad drafts with their budget rules, and the note that nothing is published. |
| ![08 settings](screenshots/08-settings.png) | Settings | Settings: the team card with the email field and the eleven permission pills, above the transfer details the customer sees. |
| ![09 account](screenshots/09-account.png) | Account | The account screen: the account email and logout, the password change card, and the store's points balance with the top-up request below. |

## Before a real store uses this

This repository is a demo build, and the gap between it and a store running its day on it is real:

- **No integration is live.** There is no AI provider, no Meta, WhatsApp, Instagram or Telegram connection, no Shopify, and no payment gateway. Every one of those paths is a mock or an offline rehearsal, and the UI labels it as one.
- **Nothing is received from a real channel.** Orders and conversations come from a simulation endpoint or from manual entry. No real message comes in and none goes out.
- **It runs on HTTP on localhost.** There is no TLS, no reverse proxy, no domain and no hosted deployment. It needs HTTPS, a real host and a proxy in front before anyone types a real password into it.
- **No production review.** There has been no penetration test, no load test, and no restore drill. `pg_dump` has to match the server version before the backup scripts work, and the scripts are the only backup path today.
- **Single process state.** Rate limits and the cursor secret live in memory, so two API instances would not share them.
- **No scheduler.** Reconciling a stuck operation is a manual owner action, with no alert when one gets stuck.
- **The money numbers are provisional.** Shipping by governorate, the top-up packs and the trial grant are marked `provisional` in `config.mjs`. Review them before a real merchant sees a price.
- **The demo data has to go.** The seed uses the `@onenest.local` domain, and production refuses to start on a database that still holds demo accounts or their tenants.
- **The legal pages are drafts.** `legal.html` has not been through a lawyer, and a real store means real customer phone numbers, addresses and payments.
- **`repo.mjs` and `app.js` are large files.** That is maintenance debt: new logic belongs in a small module with its own test.

## Status and what's next

Working today:

- Signup, login, sessions with expiry and revocation, password change, account erase, and MFA for owner-console operators.
- Tenants, memberships and eleven sections with per-section permissions enforced on the routes.
- Catalogue with CSV import and export, an alert threshold per product, and server-side pricing.
- Orders with cash-on-delivery confirmation and stock reservation, cancel, the transitions matrix, and order details.
- Inbox for simulated channel events with a consent fence and draft replies; no outbound send path.
- Comment rules with a sample comment that runs them, and a local post-to-product mapping.
- Content plan, calendar and local scheduling with per-item approval bound to the exact text.
- Points ledger with platform-reviewed top-ups, and an owner console with its own identity.
- Both languages, Arabic and English, across the dashboard.

Still in progress:

- Real channel connections. The adapter contract and the consent fence are written (`docs/channel-adapter-contract.md`, `docs/conversation-consent-fence.md`), and no provider is wired to them.
- Payments. The three methods are collected and shown to the customer, and nothing is charged or verified against a bank.
- Publishing. Ads, posts and replies are drafts by design, and the mock publishing path is labelled as a rehearsal.

Next steps, in order: wire one real channel behind the existing consent fence, then a payment verification path that marks an order paid only on evidence, then the deployment pack (HTTPS, proxy, backup timer, log monitoring) with a restore drill.

## The demo tenant

Every name, order, price, message and comment in this repository's screenshots is generated demo data written by the QA seed script. There is no real store, no real customer and no real money behind it.

Demo accounts use the `@onenest.local` domain. The production guard refuses to start on a database that still contains them.

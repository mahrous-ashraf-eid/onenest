# Stack and editing decisions, 23 November 2026

## Owner direction and engineering choice

Owner messages 14:04 and 14:07 Cairo: being able to edit later matters. React is the
chosen frontend framework if one is needed, not a request for a rewrite now. Real
AI connection comes after the local build. No new model account or spend follows
from those choices. At 14:03 the owner requested removal of the current ornament
and said they would send an example later. At14:12 they selected light brown/dark
beige instead of cyan for the dark accent, and asked for understandable simulation
wording. Dark accent is now warm beige #c8a77c; Arabic UI uses وضع تجريبي, retaining
the local/no-live-AI/no-send caveats. The header dash and decorative card
shadow have been removed, with no replacement.

Keep PostgreSQL: this implementation already uses transactions for credits and
orders, unique keys for replay, foreign keys, exact numeric amounts, RLS tenant
isolation, advisory locks for inventory/booking races and numbered migrations.
Those are concrete product needs. No database replacement is justified by the
current requirements. This is a fit judgment, not production certification.
Backup/restore, hosting, load and recovery tests are separate gates.

Keep the working HTML/CSS/JS + Node HTTP stack for the current build. Large app.js
and repo.mjs files are real maintenance debt. Extract new feature logic into small
modules with independent contracts, then extract old features while preserving
regressions. React is the preferred option for a future framework migration;
Next.js is not needed merely to serve the existing private dashboard.

## Run and edit

From repository root, Node ^22.12.0 || ^24.0.0 || >=26.0.0 and npm with the
committed package-lock.json. Compatibility is proven on22.23.5 only:

    npm ci
    npm run test --workspace @wakeel/core
    npm run start --workspace @wakeel/api

Run `npm run typecheck` for strict core TypeScript checking, currently passing after
round162/163. This does not statically check the JavaScript API/frontend.19core runtime
tests pass; dependency audit0 is a checkpoint, not a security guarantee.

The server defaults to localhost:8787. Embedded PostgreSQL is development-only.
Tests launch their own synthetic PostgreSQL databases and do not need live AI.
The browser tests require Google Chrome. Run an individual API test with:

    node --test apps/api/test/round158-catalog-import.test.mjs

Run API suites in small groups on modest machines: each file may boot a database.
Do not run against a real data directory. Never copy development DB credentials
into production. External-DB runtime expects independently provisioned app/auth/
platform credentials and a separate migration step. Do not put secrets in Git.

### Editing map

- Page structure: apps/web/public/index.html; landing.html is separate.
- Visual tokens/fonts: hd-tokens.css; dashboard layouts: styles.css.
- Dashboard actions/translations: app.js, HD_I18N ar/en dictionaries. Stored catalog
  and customer text stays verbatim. Escape values inserted into HTML.
- HTTP routing: apps/api/src/server.mjs; business operations: repo.mjs.
- New catalog parser: apps/api/src/catalog-csv.mjs; reviewed imports: migration111.
- Business-rule TypeScript: packages/core/src.
- AI interface: providers/ai.mjs; mock default. Do not enable a real model while
  editing/testing. Fixture pass is not model efficacy.
- Database changes: append a migration, never rewrite applied migrations. Test
  clean bootstrap and upgrade behavior, permissions, replay and concurrency.

A future frontend extraction should move one feature at a time with actual-pixel
and auth-transition tests. A framework rewrite is not a prerequisite for shipping
an edit guide, readable modules or a working merchant catalog import.

## Local typecheck/toolchain checkpoint (round162)

`npm run typecheck` now passes for the existing @wakeel/core TypeScript workspace.
Pinned @types/node22.20.5 matches the development Node22 runtime. Explicit Node types
and ESNext.Disposable declarations satisfy Vitest/Vite/Rollup dependency types while
target stays ES2022. Strict checking remains enabled, no skipLibCheck or error
suppression. An isolated temporary bad string-to-number assignment was rejected with
TS2322; removed fixture then clean command passes.19core tests remain green.
This does NOT typecheck the JavaScript API/frontend, add a production compile pipeline,
or prove whole-product correctness. Those keep their runtime/test contracts.

`npm audit` currently reports6 development-toolchain vulnerabilities (Vitest/Vite/
esbuild/tinypool family, including2critical). No audit-force/breaking upgrade was applied
in this correction. Do not expose the development test/UI server on untrusted networks;
review and regression-test a supported toolchain upgrade separately. A successful
typecheck is not a clean dependency-security audit or production-readiness claim.

### Round163 remediation supersedes the audit status above

After compatibility assessment, Vitest is pinned5.1.1 (not an audit-force override).
Current four core test files use describe/it/expect without custom config/plugins.
All19 tests and strict typecheck pass with the new runner; negative TS2322 probe still
fails as expected. Registry engine requirements are recorded at root:
Node ^22.12.0 || ^24.0.0 || >=26.0.0. Development proof uses Node22.23.5.
Older unsupported Node runtimes need upgrade before using this toolchain.

Fresh npm audit on the updated locked tree reports0 vulnerabilities at this checkpoint.
The old Vitest2/Vite5/tinypool1 chain is removed, not hidden with an audit exclusion.
This only means no currently reported registry advisories, not a security guarantee,
production exposure proof or permission to expose developer tooling. No application
runtime logic changed. Recheck npm audit when installing/updating dependencies.

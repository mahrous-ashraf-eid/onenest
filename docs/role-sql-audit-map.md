# OneNest role/SQL audit map — round92 (2026-11-23)

Read-only audit. No auth/schema mutations proposed or made. Each item lists the enforcing
layer (DB definer / DB role / repo gate / route) and the verdict.

## Identity and platform authority

| Question | Enforcement | Verdict |
|---|---|---|
| Can signup self-grant platform admin? | `signup()` blocks PLATFORM_ADMINS emails (403 reserved); `complete_signup` definer never touches `is_platform_admin`; column defaults false. Grant paths are direct-DB only: `scripts/grant-operator.mjs` and dev/test/screenshot harnesses with direct DB access. No app-layer escalation path found (signup blocks reserved emails; no route sets the flag). | Enforced |
| Who can mint sessions? | Only definer functions `login_user` / `complete_signup` / `change_password`, each requiring `session_user = 'wakeel_auth'` (mig 026). `wakeel_auth` has no direct insert on sessions/users. | Enforced |
| DB role topology | `wakeel_auth` (auth only), `wakeel_app` (tenant ops; no credit minting, no platform decisions, no app_settings), `wakeel_platform` (topup decisions, guard settings, reconciliation; column-granted users read, no password hashes). GUC flags documented as honesty rails only; definer functions check `session_user` (mig 026). | Enforced |
| Tenant context spoofing | Signed tenant context (mig 027) + session-bound (mig 029): `tenantSig` issued via `issue_tenant_context` definer over the session token hash. | Enforced |
| Trial grant abuse | `complete_signup`: fresh-user check (10 min), one membership per user, one trial batch per tenant, fixed 20 points, hourly rate cap with abuse circuit-breaker queueing manual review (mig 053: no expiry). | Enforced |

## Merchant roles and section gating

- `memberships.role` DB-constrained to `owner | member` (mig 001).
- Repo gate `access(user, tenantId, section)`: non-member 404, member missing section 403,
  owner bypass. Invite flow validates section names against SECTIONS enum.
- Route-to-section coverage (post-round93: 47 tenant dispatch blocks = 43 pre-round93 + 4 comments routes; 50 path.match blocks total with 3 non-tenant: meta webhook, channel inbound, platform topup decide; plus 10 path=== routes of which 8 non-tenant; all tenant dispatch goes through guarded repo methods):
  assistant 1, automation 3, billing 4, calendar 8, inbox 6, orders 9, products 5, settings 7
  call sites of `access()`; owner-only checks on members/payment-instructions/auto-confirm/
  audit-log/meta-config/erase/cleanup; platform-only checks on /api/platform/*.
- Customers endpoints gate on `orders` (customers derive from orders) — settled design,
  independently verified in rounds 82/83. Not re-opened.
- Internal helpers without entry guards verified unreachable from routes except through
  guarded parents: `refund` (sys: keys + tenant sig or platform role), `getPlanByKey`
  (called from calendar-gated generator), `lockPlanAndItem`, `_recordInbound`, `_channel*`.
- Webhook/channel ingress authenticates via channel credentials and Meta signature
  verification, not user sessions (`channelKeyContext`, `metaWebhookVerify`, mig 036-040, 048).

## Gaps (honest, non-blocking)

1. **comments / ads have no backend at all.** SECTIONS reserves both; the overview comments
   card and nav entries are honest empty/not-linked states. When built, endpoints MUST gate
   via `access(user, tenantId, 'comments'|'ads')` and follow the composite-tenant-FK and
   idempotency patterns. This is the largest authorization-shaped build ahead.
2. Section-gating is repo-layer, not DB-definer, for tenant reads/writes. Acceptable per
   current topology (wakeel_app is the only tenant path and all access flows through repo),
   but any future direct-SQL feature path must not bypass `access()`.
3. Credit minting is structurally single-batch-per-source (mig 026) — keep any new credit
   source on that pattern.

## Reconciliation notes vs original instructions

- Domain: one merchant scope selling products OR services, one FB/IG conversation journey
  ending in order or booking. Current backend models orders fully; booking/services shares the
  same order pipeline (no separate vertical schema needed) — services flag on products is a
  candidate next increment, not new scope.
- Operator-vs-merchant separation: enforced as mapped above.
- Store order creation != shopper payment authority: order intake creates drafts/records;
  payment instructions and confirmation are owner-gated with audit (mig 042-046).
- No simulation relabeled as learning AI: prompts stack is platform default + merchant
  instruction with safety boundary (repo `_composeSalesPrompt`); adaptive/learning claims
  remain unbuilt and unclaimed.

## Next actionable implementation recommendation

**Comments section backend on the proven simulated-channel pattern.** Rationale: it is the
largest honest-empty surface visible in nav and overview; it completes the reference journey
(comment -> reply -> order) locally without the blocked Meta pilot; the inbox simulate path
(mig 036-040, channel-scoped least privilege) is a proven template; it exercises the
'comments' section gate end to end. Scope: migration 076 (comments table, composite tenant
FK, idempotency, channel-scoped), repo methods gated on 'comments', routes, overview comments
card wired to real recorded data with the same truth labels, vm-slice + uicheck tests,
pixel verification. Then automation rules (comment -> draft reply with human approval gate)
as the following increment.

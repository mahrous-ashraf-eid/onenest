# Local authority and cost-reservation ledger

Migrations 064 and forward repairs065/066 are disconnected rehearsal infrastructure, not a production wallet or real authorization. Every grant is permanently tagged local_fixture. Returned results say sendAuthorized:false. There is no API route, worker, provider client, relationship to 062 outbox, platform-credit deduction, shopper-payment mutation or external effect.

## Durable behavior

- Grants bind one tenant, fixture provider account/action/recipient scope, explicit currency+scale, cap and bounded period. These fields are owner-supplied assertions, not verified account entitlement or rate provenance. There is no supported-currency/provider registry yet.
- All operations require a signed live owner session. The shared post-lock authority boundary locks live session/membership rows through each short transaction. No network call may be made while these locks are held.
- Tenant serialization makes cap reservation atomic. Arithmetic casts sums to numeric before cap/overflow comparisons, with stored amounts limited to nonnegative bigint units. Never convert these values to JavaScript Number.
- The operation key is unique across that tenant. Replays bind grant ID/revision, envelope hash, maximum cost, rate evidence/expiry, currency and scale. A changed operation conflicts. Terminal replay cannot reserve a second time.
- Grant ID fixes the budget period; there is no automatic refill, period rollover, cap increase or grant-edit path. Revocation increments the revision, stops new reservations and keeps outstanding holds.
- Settlement key is unique across the tenant. Identical settlement replay changes nothing. Another key/amount/kind for a terminal reservation conflicts.
- Unknown outcome retains its hold durably and idempotently. A later no-charge assertion cannot release it. A later exact fixture charge can settle it. Unknown/no-charge reconciliation and a release override are intentionally absent.
- Charge above the reservation or above budget latches stopped=true. Further reservations fail. The actual charge is recorded rather than clipped. Overflow latches a stop and a reservation-level reconciliation hold, records the attempted amount/key/kind, and retains the hold unresolved. All later settlement/release paths reject that reservation until a future explicit audited reconciliation feature exists.065 backfills existing held overflows from their events without changing totals/history; 066 flags every legacy reservation with overflow evidence, including already released/settled contradictions, without rewriting their terminal state, settlement, totals or history. Those contradictions require explicit review. Original064 did not retain the attempt key, so migrated rows leave that key unknown rather than invent it.
- Tables/events/sequences are not granted to the app role. Events append within the same transaction. There is no function to clear stop or delete history.

## What this does not prove

The local account/action/scope/evidence fields do not authenticate a merchant grant or bind a real provider asset. This ledger does not prove rate correctness, an upper bound on an actual bill, cash availability, legal eligibility, customer consent, provider support for currency/precision or account access. A settled local fixture is not a provider receipt or invoice. A caller cannot use these functions as evidence to send.

The two ledgers are not integrated. There is no atomic budget reservation plus outbox claim, dispatch-time recipient/content/account check, service worker identity, verified receipt ingestion, cash settlement from authenticated billing data, uncertain-outcome reconciliation or provider-specific retry guarantee. No live-cost test occurred.

## Tests

Concurrent reservations at cap; exact replay and changed-envelope conflict; settlement replay/unique identity; durable stop; unknown hold; no-charge-after-unknown rejection; revoke without releasing obligations; cross-tenant/direct-table denial; stale session; wrong currency/scale/revision/rate/period; overflow stop; and membership revocation during actual advisory-lock wait. The existing 036 upgrade chain includes064. These are local database guarantees only.

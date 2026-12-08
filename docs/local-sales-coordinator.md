# Sales operation preparation, disconnected

Migrations067/068 connect an existing persisted sales quote to one exact outgoing envelope and one cost reservation in a single local transaction. This is product-path integration, not a sender. There is no new UI or route, provider client, worker, live authority or external message. Every operation is local_fixture and every return says sendAuthorized:false.

The coordinator uses an existing inbound message/quote created by the repository paths. It derives recipient from the conversation participant, never model text; requires an active channel and a fixture grant whose account/action/recipient exactly match; checks current grant revision/window/revocation/stop; and checks the quoted product's current title/price/stock before first preparation. Quote title is now stored for new quotes. Legacy unknown title stays null and cannot prepare until a new inquiry/quote rather than guessing historical text.

A unique tenant+message operation binds quote/grant revision to exact envelope hash, hold and outbox ID. Repeated calls adopt that identity without new holds/envelopes, while conflicting cost inputs are rejected by reservation identity. Unknown outcomes keep the existing operation/hold and do not make the outbox retryable. If envelope preparation conflicts, the subtransaction rolls back its new reservation and event. Insufficient budget creates neither component.

The outgoing text is only an indicative product quote. It explicitly says it is not order/payment confirmation and asks for shipping/details/terms verification. It does not use missing_fields as checkout proof, mark paid, create an order, reserve stock or send. Existing shopper terms/order-confirmation paths remain independent and mandatory.

The duplicate salesAssist response now returns persisted title/quantity/money/missing fields under its old quote ID, rather than newly computed catalog values under an old identity. Suggestions may be regenerated separately and remain mock-tagged; they are not an approved envelope or order authority.

## Still missing

Real merchant grant provenance, provider asset verification, provider currency/rate support and authorized recipient/content scope are not established by these fixture rows. The coordinator is not a callable live dispatch path. There is no service identity, external model evaluation, verified receipt ingestion or unknown-outcome reconciliation. A real connector must not drain these rows. Current gates remain no spending, no public deployment, no accounts or customer sends without exact permission.

Tests exercise existing repository inbound/product/quote paths with synthetic data, then SQL preparation: concurrent replay, cap/scope/catalog failures, atomic rollback on conflicting envelope, grant revocation, unknown hold, tenant isolation and no order/stock mutation. This is not a real-provider end-to-end test.

## Merchant-visible read status (069)

The owner can read status from the conversation inbox. The read model exposes exact prepared text and local prepared/unknown/hold/revocation/stop/review/freshness warnings, never lease tokens or secret/evidence identifiers. It has no mutation buttons or send action. Unknown and stale catalog/inquiry states are warnings, not implicit reconciliation. Other members see that this status is owner-only. A missing/malformed/error response clears stale UI text and says the status is unverified, not delivered.

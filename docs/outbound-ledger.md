# Outbound preparation ledger, not a sender

Migration 062 adds durable exact-envelope identity and a local claim/outcome rehearsal. It is distinct from 061 publishing simulation, and has no connection to that simulator, channel webhook, HTTP API route, model response, provider wire module or network client.

All rows carry `evidence_mode=local_fixture`. An accepted state recorded by `record_outbound_local` is a fixture result, not proof of an actual provider acceptance. No function in this migration can mark delivered/read. Every result says sendAuthorized:false. Do not turn a prepared row into authority by adding a worker that blindly drains the table.

Migration 063 is the forward function repair for already-recorded 062 databases. The original 062 file is preserved; 063 replaces functions only, without deleting or rewriting ledger rows or events. Upgrade tests boot actual rounds47 and48 snapshots, preserve existing data, apply only063 through the real migrator, and retest timing boundaries.

## Implemented invariants

- Owner session must be valid and live after advisory/row-lock waits; authority session/membership rows are locked through the short local transition so a concurrent revocation cannot slip between the final check and write. Do not hold these locks over network calls. membership is re-read by the owner check. Tables/sequences are not granted to the application role. Security-definer functions pin search_path.
- Tenant + intent key is unique. Same exact destination/text adopts the existing row. Reuse with changed content or destination conflicts.
- Tenant advisory locks serialize prepare/claim/outcome/cancel; a claim gets a random fencing token and generation. A second claimant cannot acquire active or terminal work.
- Lease grants and expiry checks use the wall clock after the serialization boundary, not transaction-start time. Expiry within a transaction or during lock wait is covered by regression tests. Claim expiry becomes unknown, never automatically retried. A late result after expiry cannot claim acceptance.
- Cancellation before claim is cancelled. Revocation during an in-flight claim is unknown, because software cannot promise an unsend. Both clear the lease and fence stale results.
- Acceptance needs a provider message ID unique within the tenant. Fixtures cannot mark delivery or mutate an order, stock, credit, payment or publishing policy.
- Transition history is appended and inaccessible to the application except through these transitions. Direct table mutations are denied.

## Missing before live dispatch

A separate source-grounded authorization model must bind merchant, actual provider account/channel, recipient scope, permitted content/action classes, time window and cost cap. Dispatch must recheck current authorization and provider eligibility at the boundary. The owner-approved scope must explicitly cover autonomous operation; per-message manual review is not the intended ceiling. No local claim currently proves any of these permissions.

A real worker also needs a narrow service identity separate from owner sessions; secret custody; verified account binding; durable provider-receipt ingestion; append-only contradiction evidence; cost reservations/settlement; a reconciliation protocol for unknown results; operational holds; retention/deletion policies; and stop/revocation behavior under in-flight provider calls. The current ledger does not implement those features and must remain disconnected. A provider receipt must not be inferred from a local result.

The wire-only WhatsApp reducer preserves conflict evidence across duplicate/reordered valid receipts and held unsupported receipts. Held/invalid current states cannot be released by a matched failed receipt; they remain held pending a separate reconciliation decision. It is not yet wired into this ledger. This separation is intentional until signature verification, message/account/recipient lookup and durable evidence are designed together.

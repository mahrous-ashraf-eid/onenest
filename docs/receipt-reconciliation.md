# Receipt ingestion and reconciliation rehearsal, disconnected

Migration 070 adds durable fixture receipt evidence (`outbound_receipt_evidence`, append-only, function-only access) and `ingest_receipt_local`, wiring the semantics of `providers/whatsapp-wire.mjs` `reduceReceipt` into the outbound preparation ledger. Still no worker, route, network client, signature verification, account binding or budget mutation. Every verdict carries sendAuthorized:false and localFixture:true; an applied state is a rehearsal result, never proof of real provider delivery.

## Behavior

- Exact fixture payload replay is idempotent (tenant + raw sha256 unique); no duplicate evidence rows.
- Delivery ladder: sent/delivered/read only upgrade (accepted 0 < sent 1 < delivered 2 < read 3). Reordered or repeated receipts are recorded as duplicates, never downgrades.
- failed after acceptance moves the operation to `failed`. A later delivered/read supersedes it but records the conflict (`failure-superseded-by-delivery-evidence` hold).
- failed after delivery evidence (rank >= 2) does not downgrade; the operation keeps its state with a sticky `conflicting-receipts` hold for operator review.
- Receipts with no recorded acceptance, a mismatched provider message ID or recipient are quarantined (evidence row with outbound_id null); the operation is untouched.
- Receipts arriving on non-dispatch states (prepared/leased/unknown/cancelled/rejected) are held and flag the operation (`receipt-on-<state>` hold).
- Holds are sticky: nothing in this migration clears a hold; release requires a separate reviewed reconciliation decision, by design.

## Budget interaction

None. Unknown outcomes keep their cost reservations (064/065), and a failed delivery receipt is not trustworthy evidence that no charge occurred, so no reservation is released or settled here.

## Still missing before any live path

Raw-body HMAC verification, provider account/channel binding, durable raw-event capture, service identity, grant/budget recheck at dispatch, and operator hold-release workflow. A real receipt must never be inferred from a fixture row.

Tests: apps/api/test/receipt-reconciliation.test.mjs (6 tests) cover the ladder, reorder/duplicate handling, both conflict directions, quarantine paths, unknown-state hold, idempotent replay, malformed input and function-only evidence access.

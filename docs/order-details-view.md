# Order details view (round 60)

`GET /api/tenants/:tenant/orders/:id/details` — read-only, same access as the
order list (`orders` section). Returns exactly the stored order fields the
merchant needs to act: price breakdown (unit × qty + shipping = total),
customer contact and address, shopper-consent record (`customerConfirmedAt`,
`shopperHandle`, `termsFingerprint`), payment state (method, status, reference,
verification time, unpaid-override record) and provenance (manual vs channel,
linked conversation and quote draft).

Truthfulness limits, by design:

- Consent shown is the stored record only. A terms fingerprint is a matching
  artifact, not proof of payment or delivery.
- `paymentStatus: verified` means the owner marked a manual transfer as
  received; OneNest never sees the merchant's bank/wallet account.
- Nothing in this view proves shipment or delivery; status transitions remain
  merchant-declared.
- `localOnly: true` marks the response so the UI can keep its standing note
  that these are locally recorded facts.

The web UI expands the details inline per order card with a strict response
contract: any missing/mistyped rendered field, id mismatch, error or offline
response clears the panel and shows a fail-closed notice instead of partial
numbers.

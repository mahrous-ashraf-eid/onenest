# Round157: reply context and free-text draft gate

This is local provider-contract preparation, not a live AI evaluation.

## Shipped

- Suggest reply, sales assist and structured inference select the latest shopper
  source using the DB-assigned ingress sequence, not an editable/backdated timestamp.
- Their ten-message context windows use the same sequence in chronological order.
- All three exclude the existing reserved goods-summary, booking-summary and order
  confirmation prefixes. Goods sales assist previously missed booking summaries.
- Compatible-provider free-text suggestions now pass the existing draftCheck
  heuristic before being returned or persisted. Sales assist checks before quote work.
- Price/stock allowances are restricted to catalog titles literally present in the
  draft. A price without a named catalog item is rejected conservatively. No policy
  or payment-method allowance is inferred from the platform's order schema.
- A rejected draft returns 409/draft_rejected and a category, without its raw text.
  A passed draft explicitly requires merchant review and declares heuristic-only
  checks. Mock templates retain their existing labeled simulation contract.

## Evidence

Five synthetic integration tests in round157-grounded-reply-context.test.mjs use a
loopback HTTP fixture through the actual compatible-provider contract and a real
local PostgreSQL database. RED reproduced wrong history chronology, fabricated price
persisted with HTTP200, and sales assist accepting the unchecked draft. GREEN checks
sequence/source selection, all three reserved prefixes, price/policy/contact/stock
rejection, conservative unnamed price rejection, a grounded named price, refusal
acknowledgement, zero quote on rejected sales draft and unchanged inference replay.

## Limits

This gate is a regex heuristic, not proof of factuality, safe intent, policy truth,
privacy or prompt-injection resistance. It does not bind each amount in a mixed
multi-product sentence to its own product. Currency spellings outside the existing
checker can escape detection. Literal product-name matching is conservative and
can reject valid contextual pronouns. Passing text remains an unsent internal draft.
No model was evaluated, no paid inference was used and no external store/customer
was accessed. Mock quality is not model quality.

Reserved-prefix filtering is the existing local convention, not cryptographic
message provenance. A shopper using a reserved prefix can be excluded. Typed message
provenance is future work. The general inbox display keeps its existing timestamp
ordering for compatibility with the historical migration-only read contract; it is
not the source of consent or inference chronology. Provider latency can make a draft
stale while generation is in flight; these draft paths are not an execution permit.
The accepted round156 commitment fence remains the effect boundary.

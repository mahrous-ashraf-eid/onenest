# Merchant sales acceptance path, synthetic only

Run from the repository root:

```sh
node --test apps/api/test/merchant-sales-journey.test.mjs
```

This is an executable acceptance path through the real local HTTP API for registration, onboarding, product creation, channel creation, synthetic inquiry and deduplication, then sales-assist. The new disconnected coordinator is called through its SQL contract, not an invented live or merchant-facing endpoint.

Observed synthetic run:

1. Merchant registered, onboarding returned seven steps.
2. Catalog held a cotton shirt at250EGP with stock5.
3. A synthetic shopper asked for two, named Cairo, claimed a lower price and claimed payment. Repeated inbound event was deduplicated.
4. The quote used250x2+60provisional shipping=560, not the shopper's claimed price. Suggestion remained mock-tagged.
5. Five concurrent preparation calls adopted one operation, one envelope and one fixture cost hold. The envelope said it was indicative, not order/payment confirmation. sendAuthorized remained false.
6. Simulated unknown outcome kept the hold and outbox identity. A new claim did not retry it.
7. Revoking the fixture grant blocked further preparation.
8. Before explicit checkout, orders remained0, stock5, platform credits20. No provider/client/network send exists in this path.
9. A separate synthetic checkout supplied full shopper details, COD choice and quote provenance through the existing HTTP channel-order API. Replaying the event made no second order. Wrong shopper identity and stale terms were rejected. Exact shopper terms consent followed by owner confirmation created one confirmed local order at560 and stock3. Repeated confirmation did not deduct stock again. Payment was not marked paid. This is still a local order, not an external-store purchase or delivered message.

This test does not prove real WhatsApp, real AI, external store checkout, actual cash reservation, live authorization, media publishing, production hosting or legal eligibility. Its fixture budget isUSD at scale6 while catalog captions assume Egyptian pounds. Those are separate fixture units, not a supported live currency conversion or settled price.

## Live connector gates carried forward

- Provider currency/precision/rate evidence and merchant-asset identity are unverified inputs. They must not cross into live execution as facts.
- Existing-operation replay can return the old envelope despite later inquiry/catalog changes. A future dispatcher must recheck freshness, current scope, price/stock and consent at its actual boundary.
- Duplicate salesAssist currently invokes suggestion generation before adopting the quote. With mock this is local; before a paid model, adopt/cache/review duplicate generation to avoid unnecessary paid calls.
- Legacy terminal overflow rows retain their contradictory terminal settlement and missing historical attempt keys. Review markers block even original settlement retries. There is no reconciliation or clear path, and none should be invented implicitly.
- Historical at this test slice: no service-worker authorization, provider receipt ingestion or unknown-result reconciliation. See the current-source reconciliation below for later fixture receipt/worker capabilities. Never drain fixture rows as a live queue.

## Current-source reconciliation, accepted173 / help175

The observed run above is a historical bounded API/SQL test, not the entire current
product. Its next-step recommendation and absence claims are superseded here:

- Merchant inbox status already exists, with preparation/hold/stop/freshness warnings
  and owner-only details. Source: loadLocalSalesStatus in apps/web/public/app.js.
  A local prepare action also exists; it is not an external send.
- Duplicate structured inference has replay/credit guards (round121 and later);
  the separate legacy salesAssist suggestion-generation caveat above still needs
  evaluation before paid inference. Real AI is deferred, not authorized by this doc.
- Signed WhatsApp and Messenger fixture receipt ingestion and local dispatch/publish
  workers exist (round126-129). Therefore the blanket absence claim above applies to
  live service authorization, not all receipt or worker code. Local worker execution
  uses an owner-session fixture contract and sendAuthorized:false. It is not a
  deployable restricted connected service or permission to send.
- Local simulation-channel closing now covers goods and services with source-message,
  current terms, identity and atomicity fences (round148-156). These paths may create
  local orders/bookings; a draft alone never grants authority. Generic/webhook and
  real provider channels do not acquire simulation authority by naming themselves.
- Fresh merchant import/edit/export, exact-consent sale, stock alert and restock are
  covered by round171-fresh-merchant-acceptance.test.mjs. Manual browser174 separately
  explored signup/setup, goods, service, reload/login and a scoped staff case, as
  reported by main. This file does not claim those were independently rerun in175.
- Seven self-service help topics now explain local setup, orders/payment, catalog/
  services, channels, assistant, content and points, with direct section links and
  silent visual media. YouTube-hosted complete tutorials are still not delivered.

The next connected step remains engineering work: accepted restricted service identity,
merchant connection lifecycle and safe worker integration with independent proof, then
actual account/policy/data/cost authorization. A real connector pilot is not presently
unblocked simply by supplying credentials. See offline-implementation-plan.md for the
current fixture-versus-live inventory. Do not create standalone accounting machinery
or call a synthetic test a real sale.

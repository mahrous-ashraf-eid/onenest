# Real connector prerequisites: authority, budget and uncertain results

Checkpoint 50 remains disconnected. This document specifies the next execution boundary; it does not authorize dispatch and is not a claim those controls exist.

## Merchant authority record

A future grant needs: tenant; authorizing live owner; immutable grant ID/revision; exact provider account and channel binding; permitted action classes; recipient/audience scope; content rules; start/end in UTC; merchant timezone; operation count/rate caps; settlement currency; budget cap; approved provider cost source/version; and revocation state. Separate grants cover customer sales replies, order writes and public content publishing. A configured inbound channel, accepted SaaS terms, API token, simulated policy or message from a shopper cannot create any of these grants.

The owner can authorize autonomous operation within a bounded policy. Manual review is a pilot stage, not the product ceiling. Provider rules, customer opt-outs and merchant stops remain hard limits during autonomous operation.

Binding an asset must verify ownership/access through the provider and store the stable provider ID, not accept a display name or arbitrary URL as proof. Account availability has not been checked here. Do not ask the user to select new accounts merely because no account is in this repository.

## Budget boundary

Do not reuse merchant credits as the provider cash wallet. Platform credits, actual model/channel cost and shopper payment are separate ledgers. No exchange rate is implied between them.

Reserve a conservative approved maximum cost in the actual provider billing currency, represented as integer minor/subminor units with an explicit scale. Reject mixed currency, unsupported precision, missing/expired rate evidence or unknown upper bound. Never compute cash with floating-point numbers. Model token cost, message delivery cost and partner charges can be separate reservations under the same operation. An open customer service window is not a cost quote.

Reservation and outbox claim must be one durable transaction with unique operation keys and locks against the current grant revision and budget period. Concurrency must not oversubscribe the cap. At dispatch, check current authority and available budget again, not just at enqueue. Store an exact envelope hash and cost-source hash in the operation.

Unknown outcomes retain the reservation. A timeout is not proof of no bill or non-delivery. Release only on trustworthy evidence that the operation did not execute or incur charge, or an explicit audited reconciliation decision with the remaining risk surfaced. Settlement above reservation must stop further operations and record the excess, never hide it by clipping to the cap. Settlement with missing pricing stays unresolved. Merchant spending and provider billing are not necessarily identical, and must not be silently combined.

## Outbound state and reconciliation

The transport boundary must durably record intent/attempt/callback correlation before the external call, then acceptance ID if available. Do not hold SQL owner/session row locks across a network call. A service worker needs its own narrowly scoped identity and a dispatch-time grant check rather than borrowing an owner's browser session.

- Before call: prepared -> claimed, exact revision/envelope/budget locked.
- Response accepted: record acceptance ID, not delivery.
- Response lost or process crash: unknown, reserve retained, no automatic resend.
- Verified receipt: append exact normalized receipt plus raw-body evidence hash and verification/account metadata, match to exact provider account/message/recipient or opaque correlation ID.
- Duplicate: preserve evidence idempotently. Reordering cannot downgrade delivery. Contradiction is sticky and requires an operator hold.
- Unmatched/unsupported receipt: quarantine without assigning another tenant or mutating another operation.
- Receipt absent: absence is not failure. Provider-specific lookup can be used only if the API actually supports it. A guessed lookup-by-text/recipient or invented message ID is unsafe.
- Revocation in flight: stop new work; mark uncertain operations for reconciliation. Never promise an unsend.

WhatsApp documents `biz_opaque_callback_data` in status payloads. It can carry a non-secret internal correlation identifier; it is not authentication, consent, a unique-send guarantee or a universally supported lookup API. Verify signature and account binding before trusting it, and confirm the current send schema before integration.

Source: https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/status

## Store privacy and writes

Shopify public apps that need shopper name/address/phone/email require the documented protected-field access process. The distribution method and development-store rules differ from public production installs. API scope alone does not prove field approval. Redaction must result in incomplete/unverified checkout data, never a guessed address/phone. A custom app's access model must not be generalized to multi-merchant public distribution.

Sources fetched 22 November 2026:
- https://shopify.dev/docs/apps/launch/protected-customer-data
- https://shopify.dev/docs/apps/build/authentication-authorization/manage-access-scopes

Before an order write, choose the actual store and verify provider-side order idempotency, stock semantics, remote order lookup and cancellation/compensation rules. Do not independently decrement inventory if the order API already does so. Local SQL atomicity does not establish cross-system atomicity.

## Offline implementation in this checkpoint

`providers/cost-envelope.mjs` implements exact bounded integer arithmetic for reservation/settlement, currency/scale matching, rate-expiry checks and unknown-outcome retention. It has no wallet, DB, lock, source verification, grant or spending operation, and no caller. Flags/IDs passed to it are input assertions, not evidence of authorization or trusted pricing. Its tests do not prove concurrency safety; durable budget integration remains unimplemented.

## Required tests before connecting a worker

1. Grant revoked, expires or changes revision between queue/claim/call; account access revoked; customer opted out; policy changes while waiting on locks.
2. Concurrent cost reservations at cap; same operation replay; mixed currency; stale rate; unknown maximum; integer overflow; settlement mismatch; unknown result does not release budget.
3. Provider accepts then connection drops; crash at every write/call boundary; receipt before response; duplicate/reordered receipt; conflicting status; unknown recipient; wrong account/signature; unsupported BSUID-only identity.
4. Store returns partial GraphQL data plus user errors; rate limit; idempotency conflict; order created but response lost; duplicate webhook; inventory conflict; cancellation fails.
5. No path from shopper/model text or a local fixture row can grant authority, clear a hold, mark payment received, spend credits or send to a new audience.

## Owner-controlled decisions, when needed

No user question is required to write/test these contracts offline. Before proposing a real pilot, recover existing approval and live account state where allowed. Then ask only for unresolved merchant asset/account, external scope, customer-data disclosure and cash cap. Provider choice/market eligibility and the unreadable incorporated WhatsApp governing policy remain research/access gaps, not facts to assume. The stopped Facebook challenge stays stopped.

## Revocation guarantee (stated exactly, rounds 128/130)

The worker's revocation guarantee is an immediate pre-call recheck: the grant/budget
gate runs again after the outbound claim and before the provider call, and the
provider is never called when that recheck fails. It is NOT lock-held cancellation
through the network: no SQL lock spans the provider call, a revocation committed
while a call is in flight cannot unsend it, and that operation is marked unknown
with its reservation retained for reconciliation.

Channel origin binding (095): an outbound operation is bound once, immutably, to
its origin channel; the channel receipt path holds (never applies) receipts arriving
through a different channel. Unbound operations still rely on provider-MID
uniqueness within the tenant — a documented limit, not proof of channel isolation.

## Endpoint shape qualification vs official sources (2026-11-23, round141)

Checked against current official Meta documentation (all observed on v27.0 paths
or versionless current docs); clients take apiVersion as a parameter (default
v27.0, current per the 2026-11-04 v27 release announcement; v19.0 expired
2026-05-21).

- WhatsApp Cloud API: POST /{Version}/{Phone-Number-ID}/messages — MATCHES
  whatsapp-client.mjs. Response payload { contacts, messages[], messaging_product }
  matches decodeAcceptance's messages[0].id extraction.
  Source: https://developers.facebook.com/docs/whatsapp/cloud-api/reference/messages
- Messenger Send API: official doc now shows POST /<PAGE_ID>/messages (sample curl
  on graph.facebook.com/v27.0/{PAGE-ID}/messages) with { recipient:{id}, messaging_type,
  message:{text} } and response { recipient_id, message_id }. Our client used the
  legacy /me/messages alias; round141 switches messenger-client.mjs to the documented
  /<PAGE_ID>/messages shape (pageId was already a required parameter) and the fake
  provider proves that exact path. Note: doc warns that from 2026-04-27 the
  CONFIRMED_EVENT_UPDATE / ACCOUNT_UPDATE / POST_PURCHASE_UPDATE message tags error
  (code 100); we send no tags (messaging_type RESPONSE only).
  Source: https://developers.facebook.com/docs/messenger-platform/send-messages
- Instagram content publishing: POST /{IG_ID}/media (container), POST
  /{IG_ID}/media_publish, GET /{IG_CONTAINER_ID}?fields=status_code, GET
  /{IG_ID}/content_publishing_limit — all MATCH instagram-client.mjs. The doc
  carries two rate figures (100 API-published posts per 24h moving period in the
  overview; 50 in the carousel section), so no rate figure is hardcoded anywhere:
  the provider's content_publishing_limit response remains the only boundary
  (round129 design confirmed correct).
  Source: https://developers.facebook.com/docs/instagram-platform/content-publishing

Remaining unqualified: version-specific behavioral changes inside v27.0 (error
code catalogs, webhook field deprecations) and any live-call verification — those
stay gated on the owner's Meta app review and credentials. Fixture green =
documented-shape contract correctness only, never live readiness.

## Adapter exception boundary

The existing disconnected dispatch orchestrator now treats a thrown adapter call as an unknown outcome after a successful claim/re-gate. It attempts the same durable unknown recording and reservation hold as an explicit unknown result. It does not log or expose the exception body, retry the send, infer non-delivery or release the budget. Database errors while recording still propagate, so durable recording failure is not hidden as success. A DB-backed regression verifies unknown outbound state, held uncertain reservation, unchanged reserved/spent amounts and blocked replay. This repairs an execution boundary, not service identity, OAuth, asset binding or live-worker activation. A remains parked.

## Provider redirect boundary

The WhatsApp, Messenger and Instagram HTTP clients reject redirects rather than using fetch's default follow behavior. A307/308 could otherwise forward customer message/caption/media payloads to the new destination. This is separate from authorization-token forwarding rules and does not claim a real leak occurred. A redirect is treated as unknown, never automatic retry or no-charge proof. Local two-server regression verifies zero target requests for all three clients. Endpoint ownership/allowlisting, DNS and credential binding remain required before live wiring; disabling redirects is not an SSRF-complete transport.

The three social provider clients now read at most 64 KiB of response bytes through a shared strict UTF-8/JSON reader, rather than unbounded response.json(). Oversized or invalid encoding results become unknown and are never interpreted as rejection/no charge. The reader cancels an oversized still-open stream, releases its lock and has no unbounded fallback. Contract tests cover each client's oversized, invalid-encoding and valid response. Current callers' existing request deadline signals remain active during body reads. This is resource/error hardening, not proof of live throughput or a replacement for endpoint/account binding.

The dispatch orchestrator also verifies that outcome recording returns the exact intended state before reporting success or settling. Missing/malformed/different-state responses stop at record with record-unverified and do not invoke settlement. Database exceptions still propagate. Fault-injection tests cover these results alongside DB-backed dispatch/receipt tests. The existing DB function normally returns structured state/error, but a missing adapter result must not be assumed durable or permit budget release.

The Messenger HTTP client compares successful response recipient_id with the exact requested recipientPsid before accepting its message_id. A valid-looking acceptance for a different PSID is unknown/no retry, not accepted for the requested recipient. This correlates response to request, not proof of page ownership, customer consent, service window or delivery. The pure wire decoder remains shape-only; correlation belongs to the client with request context.

Migration143 adds two missing checks to both local dispatch gates: origin channel must still be active, and its current Meta phone/page ID must exactly match the captured origin_phone_id, including null-to-configured drift. A revoked channel or changed account stops before the provider call. Existing synthetic key-only fixtures with both IDs null remain valid; that is not evidence of a provider-verified account. Checks do not hold locks across network IO and cannot unsend an in-flight action or prove generic key custody/provider permission. Exact no-provider-call tests cover prepared operation followed by channel revoke or account rebind.

310 is proof hardening only. Revision tests304/305 require the dedicated ProviderIngressContextError with SQLSTATE42501 instead of accepting arbitrary rejection. Fence306 owns held callbacks and blocker clients in finally, observes all pending promises, and uses bounded lock polling; assertion failure releases work before database shutdown. Removing the boundary, removing isolation enforcement, or removing share locks now exits with assertion failures in roughly3–6seconds rather than leaving a held fixture. Wrong error code also fails both revision tests. These controls do not prove arbitrary deadlock freedom.

312 adds channel-status-only lock tests for Meta and store in both directions, independently: an active ingress transaction blocks a status revoke until commit; an uncommitted status revoke makes ingress wait, then reject without entering its callback. No configuration row is changed in either direction. Removing only channel FOR SHARE, keeping both config locks, fails all four cases and cleans up within about10seconds. This is evidence of that channel row boundary, not arbitrary deadlock freedom.

313 strengthens311 positive evidence: configured outbound captures exactly the current nonnull revision, unchanged configuration remains gate-eligible with no reasons, then rebind/delete-reinsert fails closed. Removing only revision assignment at bind now fails both configured positive controls while the null-to-configured rejection still passes. No runtime changes.

314 closes a supported local-worker gap: a claimed lease that expires before re-gate must not reach the provider adapter. Migration145 requires the matching leased outbound to have a future, nonnull lease deadline. Refusal follows existing cancellation semantics (unknown, not unsent) and keeps the cost reservation held. Actual database test forces expiry after claim and proves no provider call; before repair the provider adapter was called. This remains an immediate pre-call check, not a guarantee that a lease cannot expire after the check or during network IO.

315 honors the ledger's unknown downgrade when a lease expires during provider IO. The adapter was called, so return dispatched=true/outcome=unknown, not dispatched=false record-unverified. Both apparent acceptance and rejection remain uncertain, hold the reservation and mark outcome_uncertain; there is no automatic retry or no-charge release. Actual database tests force expiry inside the adapter callback. This does not prevent network-time lease expiry or prove remote acceptance, rejection or cost.

316 preserves valid accepted-response IDs arriving after local lease expiry in a separate observed_response_id field. It is evidence only, never provider_message_id acceptance authority. Exact lease token/generation must still match; invalid IDs are not saved. Owner-session recovery reads are tenant-scoped, not exposed as HTTP; unknown state, held budget, receipt quarantine and no-retry remain unchanged. The response ID may conflict with another response, so it is deliberately nonunique and cannot auto-promote a receipt or prove delivery/cost. No provider IO or live recovery worker is introduced.

317 distinguishes an adapter call from unverified recording. After the adapter ran, a thrown DB write or null/error/wrong-state record response returns dispatched=true, outcome=unknown, persistenceVerified=false and retrySafe=false. It does not claim the database write failed, because a response can be lost after commit. It does not settle or release any cost. Four real-database worker fault tests prove the call happened once, hold remains and a repeated invocation cannot send again. Recovery after a write whose acknowledgement was lost still requires a current ledger read.

318 validates accepted adapter IDs at the worker boundary. Missing, nonstring, empty, overlong, whitespace/control-bearing IDs become unknown before recording, then preserve held uncertain cost. Six real-database cases previously left invalid record state or accepted malformed IDs; now persist unknown. This is shape validation only, not proof of provider ownership, delivery, consent or cost.

319 reconciles the earlier286 result-shape tests with317 attempted-dispatch semantics. Record fault does not call settlement, so reservation remains as-is, not newly outcome_uncertain. Uncommitted write failure and committed write with lost acknowledgement are both unverified until a current ledger read. Only test consumers are currently known, not a production caller. Earlier317 14-pass and318 20-pass selections omitted286 and were incomplete neighbour coverage;319 includes that contract explicitly.

320 adds a prepared authorization request contract, not a live connection. Server-owned Facebook Business configuration uses config_id plus explicit API version; Instagram Login uses its own instagram_business_* scopes and fixed Instagram authorization endpoint. Both require code response and existing durable state, exact redirect, and no arbitrary endpoint/extra parameters. The complete plan participates in the attempt hash, with scope order canonicalized. The coordinator snapshots configuration and offers preparedBegin for private integration/tests only; no HTTP route uses it and production remains inactive. Callback completion still discards code and reports exchange-not-implemented. No provider request, account setup, app review, token custody, asset verification or dispatch permission is supplied.

Official sources re-fetched November24,2026:
- https://developers.facebook.com/docs/facebook-login/guides/advanced/manual-flow/
- https://developers.facebook.com/docs/facebook-login/facebook-login-for-business/
- https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/business-login
The distinct Instagram Unified Login guide was inspected, not added as an alias to either existing flow:
- https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/get-started

320 scope qualification: the prepared Instagram allowlist intentionally covers only basic/comments/messages/content-publish. It does not claim insights permission support or optional enable_fb_login/force_reauth behavior. Facebook config_id is directly documented in the owning Business guide under Invoke a login dialog / Build a manual login flow, including the literal parameter; the separate official Unified Login guide Step4 also describes config_id in a Facebook Login for Business dialog URL. That evidence does not implement Unified Login.

321 adds a disconnected metadata-only correlator for documented single-row Instagram Login exchange/profile envelopes. Exchange user_id must equal profile id (app-scoped subject); profile user_id is preserved separately as the professional/webhook identity. Requested permissions must be present; ambiguous shape or subject mismatch is unverifiable. No token is read into the returned metadata; username is not identity. This shape correlation is not provider authentication, token validity, owner-selected asset, connection activation or a dispatch grant. No runtime wiring or credential storage is added.
Sources: https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/business-login and https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/get-started
Facebook Business URL compatibility caveat:320 combines the versioned manual-flow endpoint style with Business config_id. The separate Unified Login example is unversioned. Current documentation supports the component parameters, but this exact versioned Business URL has not been live-validated; endpoint equivalence is not claimed.

322 performs one read-only recovery check after an unverified dispatch record response. Only current accepted state with the exact adapter response ID returns record-recovered/persistenceVerified=true. A prior evidence-only ID, mismatch, other state or unavailable read stays unknown/unverified. No resend, settlement or budget release occurs in this path. DB tests distinguish committed write with lost acknowledgement from uncommitted failure; both leave cost reservation held as-is without newly marking outcome_uncertain. Existing non-recovery failures keep317 result shape.

321 qualification: exchange.user_id == profile.id is an inference from the two app-scoped field descriptions, not an explicit equality statement or live sample. The guide example omits profile id. Live identity correlation remains unproven and this disconnected shape correlator cannot authenticate a provider or establish a verified connection.

323 handles settlement acknowledgement faults without losing the known adapter/ledger outcome. A thrown write, null or explicit error returns stage=settlement, settlementVerified=false and retrySafe=false, with the recorded rejected/unknown outcome intact. It does not claim whether settlement committed; no extra settlement or resend is attempted. Six actual database faults leave reservation held as-is and block another adapter call. Successful settlement shapes remain unchanged.
322 recovery confirms current ledger acceptance and exact ID, not attribution to one lease/generation attempt; low-level recording error details collapse to record-unverified.

324 adds owner/session/config-bound cancellation of pending inactive OAuth attempts. Local cancellation records a durable sanitized cancelled disposition, consumes the one-use state and frees the pending quota slot. Idempotent repeat cancellation is safe; callback-vs-cancel serializes to one winner. It does not revoke a remote authorization or erase retained attempt history. Claimed/expired attempts cannot be cancelled as pending. The explicit nonproduction API gains POST cancel with exact origin/body checks; normal production remains404 and no UI or provider call is added.
323 qualification: held-as-is is proved only for injected pre-SQL settlement faults. A committed settlement whose acknowledgement was lost may have changed reservation state; it is not read back and remains unverified, never blanket-held evidence.

325 supplies deterministic cancellation checks omitted by324: another live session for the same owner cannot cancel the attempt, an expired attempt stays expired and an explicitly callback-claimed attempt stays code-received. Removing only the cancellation session match or expiry condition fails the new test. No runtime change.

326 prepares provider-specific Instagram long-lived token metadata and refresh eligibility, disconnected from runtime. It preserves returned expires_in without inventing an absolute expiry from local receipt time, since transport delay can overestimate lifetime. The refresh check requires separately grounded issuance/expiry timestamps, age at least24hours, unexpired state and instagram_business_basic. Missing or inconsistent metadata fails closed. refreshAuthorized and connectionEstablished remain false, even when metadata is eligible. No refresh_token assumption, network, token return/storage, timers or credential read is added. This is not a verified credential lifecycle or active refresh service.
Source re-fetched November24,2026: https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/business-login , Step3 and Refresh a long-lived token.

327 integrates the inactive callback coordinator with injected offline exchange and quarantine adapters. A consumed code receipt atomically claims durable exchanging intent before the adapter call; quarantine acknowledgement records only an opaque receipt, never code/token. Exchange/custody ambiguity becomes uncertain; a failed final write leaves exchanging unresolved. Neither can replay the consumed code. Default adapter absence disables the method before state consumption; existing HTTP completion remains unchanged and no route calls completeToQuarantine. All tests use in-memory synthetic exchange/custody, not real token storage. Quarantined here means adapter acknowledgement only, not verified credential custody, asset selection or connected account. Real encrypted quarantine, key lifecycle, exchange transport and activation remain incomplete, but were not blocked from offline implementation by the historically unclear A label.

Settings/readiness audit at326 found home platform cards already say direct connection unavailable and technical webhook is separate. Onboarding channel completion counts any active local channel and calls it a demo webhook, so it is not verified social-account readiness. No misleading verified-connected state found on those inspected code paths; actual settings pixels not re-inspected in this delta.
326 assumptions retained: issuedAt provenance (original issue vs last refresh) remains unresolved, provider clock edge unvalidated,60-day cap inferred/fail-closed and token_type check case-sensitive. No grounded credential timestamps are supplied by that module.

328 supplies direct supported SQL tests for327 start/finish boundaries: denied disposition, duplicate start, expiry, same-owner alternate-session start, finish without start and alternate-session finish. Each of the six individual guard removals fails its intended direct test. Callback-path rejection alone did not establish these checks.
327 recovery limits remain explicit: a crash after callback claim but before start loses the unrecoverable code; exchanging has no recovery resolver; malformed custody acknowledgement can leave a token stored or lost while phase becomes uncertain. No retry, encryption guarantee or activation follows from this ledger.

329 makes callback consumption and exchanging intent one transaction in the integrated offline coordinator. Failure to persist intent rolls back callback claim before any adapter call, so a known local pre-call failure does not lose the one-use code. The atomic test injects start failure, observes pending/null disposition/null phase and zero adapter calls, then retries that rolled-back flow successfully. This does not recover a code after an ambiguous commit acknowledgement, process crash after commit or provider exchange; committed exchanging remains unresolved and nonretryable. HTTP legacy completion remains unchanged.

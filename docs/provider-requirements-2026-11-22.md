# OneNest integration requirements, 22 November 2026

## Recommendation

Continue toward merchant-authorized autonomous selling and scheduled publishing, but do not connect execution to the current simulator. The next live-capable layer is a durable outbound ledger with exact destination/content snapshots, permission generations, provider acceptance IDs, receipts and an uncertain-outcome state. A model answer, a configured channel, an open service window and a local publish log are each insufficient authority to dispatch.

No provider account was created or inspected in this research. No Facebook navigation, paid inference, customer message, public deployment or external store mutation occurred. Shopify below is a researched option, not a user-selected store platform. The pricing findings describe fetched documentation, not the applicability or balance of a specific account.

## Ranked implementation order

| Order | Work possible without external effects | Live prerequisite |
|---|---|---|
| 1 | Provider wire contracts, response/receipt fixtures, durable outbox and uncertain-result tests | Bound account/recipient, explicit owner scope, budget and live provider validation |
| 2 | Merchant authorization revisions, dispatch-time revocation/caps, reconciliation and operator holds | Verified account permissions and a specific approved pilot |
| 3 | Instagram container/status adapter against fixtures, media lifecycle checks | Professional account, selected login flow, matching permissions, accessible approved media hosting |
| 4 | Store-neutral IDs, money/stock conflict contract and webhook inbox | Actual external store choice and source-of-truth rules before a vendor-specific integration |

The wire-only WhatsApp module added with this checkpoint has no HTTP client, route, token, queue or sending capability. It handles explicit international 1:1 text only, with the documented 4096-character ceiling. Text wire constraints: https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/text-messages . It is preparation for a real adapter, not autonomous selling itself. The existing inbound adapter verifies signatures/configured phone binding, but does not yet maintain outbound receipts or a trusted customer-service-window ledger.

## WhatsApp onboarding and selling

Meta's App Review page distinguishes own-business direct development from developing on behalf of other businesses. Standard access for app-role testers is not the same as permission to operate a multi-merchant SaaS. A solution-provider route needs the corresponding advanced access and review; the page lists `whatsapp_business_management` and `whatsapp_business_messaging`. Review material can be prepared locally, but submission, app creation and business settings remain gated.

Source: https://developers.facebook.com/docs/whatsapp/embedded-signup/app-review/

The service-message guide requires opt-in and an open 24-hour customer service window. After expiry, approved templates are needed. A message API success means accepted, not delivered. Delivery comes through status webhooks; read can imply delivery without a separate delivered callback. Send order is not a delivery-order guarantee.

Sources:
- https://developers.facebook.com/docs/whatsapp/cloud-api/guides/send-messages?locale=fr_FR
- https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/status

### Pricing, provisional account applicability

The fetched pricing page explicitly says a monthly free tier of 1,000 delivered service messages per business phone number applies from 1 October 2026, with charges from the 1,001st service message. It separately describes free-entry-point windows and eligible government/non-profit exceptions. The status reference describes `regular`, `free_customer_service` and `free_tier` pricing values with the same October date. The service guide points to pricing rather than establishing zero cost.

This supports a narrow engineering conclusion: an open customer-service window must not be used as evidence of zero cost. It does not establish whether a particular OneNest/merchant account has a free tier remaining, qualifies for an exception, has a payment method, is categorized as an AI Provider or incurs partner fees. No exact Egypt rate or projected bill is asserted here. Rate currency, recipient market/category, account classification and current billing configuration need verification before a specific pilot budget is proposed.

Sources:
- https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing
- https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/status

The October general-business pricing update explicitly excludes the separate AI Providers class. General merchant AI-powered replies must not be conflated with the special general-purpose-AI class. That class uses webhook pricing category `general_purpose_ai` and analytics category `AI_BOT`, which are not interchangeable.

The separate AI Providers page restricts general-purpose assistants to markets where Meta is required to allow them. A merchant-specific sales assistant must not be silently classified as a general-purpose assistant, nor assumed exempt from the policy. The incorporated governing terms at https://www.facebook.com/legal/Meta-Terms-for-WhatsApp-Business-Platform were identified by independent review but not readable in this pass. No Facebook browser retry is authorized. Classification under applicable terms/onboarding remains unresolved, and is not a user decision to request before further research.

Sources:
- https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing/ai-providers/
- https://www.whatsapp.com/legal/WhatsApp-Terms-for-WhatsApp-Business-Platform

## Instagram authorized publishing

The publishing guide supports professional accounts and describes different permission/token/host combinations for Unified Login, Instagram Login and Facebook Login. Do not mix permission names across these flows. Instagram Login lists `instagram_business_basic` and `instagram_business_content_publish`; Facebook Login lists `instagram_basic`, `instagram_content_publish` and `pages_read_engagement`, with conditional extra permissions. The guide requires accessible media and a media-container then publish lifecycle. Container status includes expiry after 24 hours.

There is an internal contradiction in the fetched guide: its general rate-limit section says 100 API-published posts in a moving 24-hour period, while the carousel subsection says 50 in 24 hours. Do not hardcode either as the account's available capacity. A future connected worker must check the documented `content_publishing_limit` endpoint and handle provider rejection. This is separate from merchant-configured lower caps and revoked authorization.

Source: https://developers.facebook.com/documentation/instagram-platform/content-publishing

## External store integration, Shopify as an option

Background work uses offline access rather than a staff online-session token. Current documentation calls for expiring offline tokens for public apps, rotation/refresh handling and reading the returned expiry values rather than hardcoding duration. Embedded ID tokens are exchanged server-side; they are not themselves Admin API access tokens.

Sources:
- https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens
- https://shopify.dev/docs/apps/build/authentication-authorization/implement-token-exchange

Webhook processing requires raw-body HMAC before payload trust, durable duplicate detection and quick acknowledgement with queued processing. A delivery ID is not the same as an event correlation ID. Reconciliation is still needed; webhook delivery is not a complete database replication guarantee.

Sources:
- https://shopify.dev/docs/apps/build/webhooks/verify-deliveries
- https://shopify.dev/docs/apps/build/webhooks/delivery-structure

The current inventorySetQuantities page says the 2026-04+ contract requires `changeFromQuantity` and an `@idempotent` key. Older snippets using `compareQuantity` are not the current contract. Absolute inventory writes are for a system acting as inventory source of truth. OneNest must not assume that role over an existing merchant store. Local SQL order atomicity does not span a remote order API or inventory mutation.

Source: https://shopify.dev/docs/api/admin-graphql/latest/mutations/inventorySetQuantities

No order-write API or required protected-customer-data approval was fully evaluated in this pass. Those remain preconditions to a Shopify order adapter, not implied by the inventory research.

## Model provider and privacy

The current adapter is OpenAI-compatible chat completions with local fixture tests, DNS pinning and timeouts. Compatibility does not prove the actual provider's retention terms. OpenAI says API data is not used for training by default, but abuse-monitoring logs can include prompts/responses and are normally retained up to 30 days, with stated exceptions. Zero Data Retention requires approval and has feature limitations. These OpenAI terms must not be attributed to every compatible endpoint.

Source: https://developers.openai.com/api/docs/guides/your-data

Do not describe the application as zero-retention or private-by-default merely because training is disabled. A live pilot still requires model/provider selection, allowed data categories, disclosure and budget. No model ranking or exact inference cost was established in this pass.

## Inputs that genuinely remain owner-controlled

No new question is needed for the offline work. Before a live pilot, recover existing user evidence and current account state first. Only then ask for unresolved choices: the exact merchant asset/account for the pilot, approved customer-content scope, spend ceiling and external action scope. Secrets belong in the secure credential flow, never chat or source files. The stopped Facebook challenge is not a reason to retry or request a TOTP seed.

## Evidence and limitations

Official pages were fetched on 22 November 2026. The supporting `official-evidence.txt` preserves fetched page text, including contradictory rate-limit language and dated pricing paragraphs, for independent review. `sources.md` is the source ledger. Official documentation establishes documented behavior, not account entitlement, legal eligibility, working credentials, integration completeness or production readiness. All current gates remain in force.

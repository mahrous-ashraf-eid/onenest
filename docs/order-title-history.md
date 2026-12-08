# Order title history, round171

## Defect and correction

The new fresh-merchant acceptance found order unit prices were frozen but list,
details and customer history joined current product titles. Product rename thus
relabeled old orders. Quote titles already had snapshots. Earlier broad claims that
all order snapshots were unchanged were incomplete for names.

Migration112 captures product_title_snapshot before insert and on a deliberate
product-ID replacement. Product row FOR SHARE serializes capture with catalog row
writers. Other order updates keep the old value even if a caller supplies another.
The channel creator return is changed to the captured order value rather than its
pre-insert catalog read. List/details/customer-order reads use recorded names.

Legacy rows remain NULL: the original title was never stored, so current product
names are not promoted to historical truth. AR/EN views show an unrecorded-name
label. Migration does not rewrite legacy terms fingerprints or manufacture consent.
A catalog rename does not change an existing pending order's recorded title or
fingerprint. Confirmation continues against that original recorded identity.
Deliberate product-ID replacement uses existing fingerprint invalidation semantics.
Review found A→B→A replacement could return to an old fingerprint while recording
another title. Migration113 adds an immutable product identity revision: new orders
start1, each deliberate ID change increments, same-ID updates preserve it. The
fingerprint binds base terms + recorded title + revision. Legacy untouched rows stay0
using the original hash, no rewrite on deployment. Replacing a legacy product moves
to revision1 and cannot revive an old unknown-name consent, even on return to A.

## Evidence

round171-fresh-merchant-acceptance.test.mjs: fresh real local HTTP registration,
CSV review/no-write and replay, onboarding-derived flags, rename/price/stock edit,
stale-editor rejection, tenant denial, mock quote based on updated catalog, exact
checkout/identity/terms consent, replay with one stock deduction, one threshold
alert, no cross-tenant alert access, post-sale CSV roundtrip to another tenant,
restock/alert closure, old quote/order names and prices retained. Catalog rename
between pending presentation and consent leaves its original recorded title intact.

round171-order-title-upgrade.test.mjs stages pre112, seeds a legacy order, upgrades
via actual fresh:false migration and checks unchanged fingerprint/NULL name. Also
checks caller-supplied title suppression, product replacement, row-lock capture
under concurrent rename, and actual AR/EN mobile detail rendering. No overflow.
21focused tests passed plus standalone final upgrade/browser rerun and strict
TypeScript. This is not a full current API rerun. Round170617 baseline is prior.

Only synthetic local data. No real network connector, AI inference, spend, customer
messages, public deployment or nightly-backup activation. Remaining plan gaps stand.


### Review correction171b

Return-to-original-ID cases cover both fresh and legacy NULL rows. Fresh merchant
acceptance uses privileged DB replacement setup then proves original token rejected409
by actual HTTP channel order_confirm; refreshed token succeeds. This does not assert
an exposed public replacement endpoint. Existing payment-status exclusion is retained.

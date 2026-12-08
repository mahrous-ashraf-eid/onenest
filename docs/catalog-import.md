# Merchant catalog CSV setup

A merchant can download the UTF-8 template in Products, choose/paste a file,
preview it, then explicitly confirm the reviewed rows. The server stores the
normalized preview, not a client-supplied commit body. CSV does not connect or
change an external store. Current scope: new physical goods only, Egyptian pounds,
200 rows and100KB maximum. Services keep their separate scheduling form.

Columns, exact order:

    title,price,stock,lowStockThreshold
    قميص قطني,250.00,20,5

Price has at most two decimal places, stock/threshold are bounded nonnegative
integers, empty threshold means no alert. UTF-8 BOM and standard doubled-quote
escaping work. Wrong header, malformed quoting, duplicate title, formula-like title,
invalid amount or any invalid row rejects the batch. No partial import or overwrite.
Titles matching an existing product are held for review. This is intentionally
conservative, not SKU reconciliation, variant support or stock synchronization.

Preview lasts15minutes, bound to tenant, actor and login session. Commit rechecks
access and locks the batch plus tenant catalog. Normal product creation shares the
catalog lock. Manual creation has always permitted repeated titles; this is NOT a
global title uniqueness rule. A manual insert committed before the CSV commit
causes the CSV batch to hold. A later explicit manual insert may use the same title. Same batch replay returns saved product IDs; concurrent different
batches with the same title produce one winner and one review conflict. Database
errors roll back all product rows and the result marker. Preview itself persists
only the import draft, no products. This draft contains catalog data, not customer
information. No automatic pruning/retention policy is yet configured.

Commit uses current product permissions. No new role grant, connector credential,
provider call, credit deduction or customer message is involved. Raw catalog text
is rendered escaped; spreadsheet formula prefixes are rejected. No security or
external-store compatibility claim follows from this narrow parser.

Round158 tests: parser boundaries, preview/no-product effect, exact commit despite
mutated client rows, same-batch concurrent replay, cross-tenant/section/session,
expiry, all-or-none catalog collision, different-batch concurrency, forced SQL
rollback then retry, onboarding-derived steps and actual browser preview/confirm.

## Review correction

Title identity is deliberately NOT made globally unique. The normal manual product
API continues to permit repeated names (including intentional catalog variants).
The CSV rule is narrower: no existing title at the instant of its locked insertion.
Tests explicitly cover import-first then queued manual creation (both valid), and
manual-first then CSV commit (CSV held). Do not describe this as preventing all
manual/import duplicate titles forever.

The mobile form now has full-width labeled fields, preview is secondary, and the
confirmation appears after the reviewed rows only. Raw CSV fields get Unicode
bidirectional isolates for display; those editor-only isolates are removed before
server parsing, leaving field order and values unchanged. Preview and success
status translate on language switches. No automatic store sync is implied.

## Goods export (round169)

Authenticated products-section GET catalog-import/export returns current active goods
in the same four-column CSV format, quoted titles and EGP two-decimal price. Services
are excluded and their count explicitly returned/shown. At most200 goods/100KB under
the same importer contract. No silent truncation: >200, duplicate/formula-like/control
character titles, or values that cannot roundtrip cause whole-file409, no partial CSV.
Names are never prefixed/changed for spreadsheet safety. Merchant may rename through
reviewed editor or use full encrypted operator backup for a complete recovery copy.
This bounded CSV is NOT all-data export, service export, backup or external store sync.
Empty goods returns header-only, which intentionally has no importable rows. Browser
prepares UTF-8 BOM Blob download; download click is preparation, not proof file was
saved on the user's device. Route inherits tenant/session/products access checks.

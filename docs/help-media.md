# Local help walkthroughs

## Historical round167 checkpoint, superseded in coverage by175 below

Round167 adds one24-second silent, Arabic-step-captioned local walkthrough for actual
catalog creation and reviewed price/stock maintenance. It is built from rendered real
product UI using synthetic data, six4-second slides, not a claim of live operation or
continuous mouse recording. In-product player has controls and translated AR/EN shell
and text transcript; captured UI and burned-in steps remain Arabic, stated explicitly.
No external host, tracker, account, paid inference, voice cloning or public publishing.

This improves the requested help-video outcome locally, but does NOT fulfill the
specific YouTube-hosted tutorials requirement. No upload or account authorized.
Full-screen playback is recommended on phones; adjacent text gives readable steps
without needing tiny captured desktop text. At167 this covered one catalog topic, not all help; see175 for current coverage.

Rebuild only with disposable synthetic database: Node supported per root engine,
Chrome and ffmpeg required, run apps/api/scripts/build-help-media.mjs. It resets only
its fixed /tmp/onenest-help-media-pg fixture, never configure with production data.
Captured frames/tokens stay private; only rendered product pixels with synthetic
names/values are included. Source script and final webm/poster committed for maintenance.
Re-record whenever shown UI changes. No account/session secrets in the visible media.

## Round175: all seven help topics, bounded local coverage

Seven existing topics now have AR/EN step lists and direct section buttons. Goods
and services/timezone/availability are covered in catalog/setup. Wording distinguishes
manual merchant order entry from independent shopper consent and separates payments
from points. Later structured inference, simulation closing and fixture workers are
acknowledged without claiming any live model/social/store/publisher is connected.

Six additional20-second silent screen tours show actual synthetic local UI: setup,
orders, channels, assistant, content and balance. Each is four5-second stills with
Arabic captions, not continuous interaction or complete workflow proof. Some show
controls without submitting them, explicitly stated in captions. They neither enter
provider secrets nor authorize payments/real transfers. The existing24-second catalog
walkthrough remains. The six new players use preload="none"; the catalog player retains preload="metadata"; text stays
readable without playback and all shell/steps/links translate. Captured UI remains
Arabic, even when the help text is English. Use fullscreen for small captured labels.

Rebuild the six tours with `node apps/api/scripts/build-help-tours.mjs` from repo root.
It refuses NODE_ENV=production and external DATABASE_URL before database boot,
fixes a disposable local data directory and uses
AI_PROVIDER=mock. Node/Chrome/ffmpeg are required. The generator creates synthetic
signup/catalog/channel/instructions and an unconfirmed order summary (a local pending
order draft only), never a confirmed order or external effect. Its database is
disposable. No live credentials are used.
Do not run it against real data. A failed/interrupted encoding is not completion;
verify each output with ffprobe and actual playback/pixels before accepting.

Evidence: round175-help-topics.test.mjs checks seven localized topic step lists,
section targets, all six media durations/actual playback, same-origin sources and
390px AR/EN overflow. round167 retains the catalog player contract. Pixel inspection
covers desktop Arabic, mobile English and mobile dark Arabic, plus tour frame grids.
This is self-service local coverage, not YouTube hosting, narrated instruction, a full
booking video, every optional setup/staff case or production readiness.

## Round176: local service booking walkthrough and durable browser journey

The catalog topic now includes a40-second edited silent walkthrough, eight stills
with Arabic captions captured after actual local UI actions: signup, service creation,
timezone confirmation, service availability, date-grouped slot choice, merchant entry,
pending booking, explicit local merchant confirmation and reload persistence. The
initial record is pending_confirm, not already confirmed; the next action confirms it
locally. Neither merchant action proves independent shopper consent, payment, a sent
message or an external calendar reservation. This is not continuous mouse recording,
YouTube hosting, a resource/blackout/ICS tutorial or every booking edge case. The
adjacent AR/EN transcript explains the same sequence and boundaries.

Rebuild: `node apps/api/scripts/build-booking-help.mjs`. It refuses production or an
external database before boot, fixes its disposable local data directory and mock
provider. It creates exactly one synthetic30-minute booking, checks its status and
duration and reloads it through the UI. No charge or external effect. Chrome and
ffmpeg required. Actual playback and40-second duration are covered by the help test.

`round176-merchant-browser-journey.test.mjs` promotes the bounded174 exploratory path
to a durable regression: fresh signup, seven-step guidance, goods and service catalog,
merchant-entered local order with stock deduction and unpaid state, timezone/availability/
local booking, reload/login persistence, no fabricated channel, registered booking-only
staff invitation and tenant switch, forbidden products403, booking access and390px
layout. It does not assert independent shopper consent, every staff-negative case,
optional setup completion, actual provider effects or broad pointer/accessibility proof.
Invitation waits for enabled owner controls and the actual201 response, not a fixed
sleep; no exploratory staff availability write is kept. A passing journey is bounded
local evidence, not a production-readiness or full-suite claim.

# Service bookings: product model and current boundaries

This guide describes the service-booking part of OneNest. It is not a promise of external calendar integration, payment collection or production readiness. SQL migrations and runtime code are the source of truth for exact fields and transitions. Do not run schema snippets from documentation over an existing database.

## Products and services

A merchant can maintain goods and service products in the same catalog. Goods use the order and stock pipeline. Services use duration, availability, capacity and booking records instead of goods stock. A service label alone does not establish that a slot is available.

Service configuration includes duration, buffer between appointments, slot capacity and booking horizon. Resources represent staff, rooms or other bookable lanes. Resource configuration and availability must be checked together before offering appointments.

Relevant implementation locations:

- `apps/api/src/repo.mjs`: booking creation, availability, resource operations and reconciliation.
- `apps/api/migrations/`: numbered schema and permission changes.
- `apps/web/public/app.js` and `index.html`: service configuration and merchant booking screens.
- `apps/api/test/`: synthetic booking, capacity, timezone, isolation and reconciliation checks.

## Timezone and availability

A merchant must confirm the tenant timezone before using slots or creating bookings. A stored default is not treated as that confirmation. Instants are stored with timezone-aware timestamps; the display and slot calculations use the confirmed IANA timezone.

Weekly availability windows, closure intervals, existing active bookings and resource capacity determine the offered slots. Duration and buffer control spacing. The engine computes slots from current records rather than trusting a previously rendered choice. Daylight-saving behavior must come from runtime timezone data, not a fixed UTC offset.

Before a booking is committed, the server checks the selected slot again. Capacity checks and locking protect against concurrent bookings exceeding the configured limit. Duplicate intake identifiers do not create duplicate appointments.

## Permissions and UI

Bookings have their own `bookings` permission. The `calendar` permission relates to content planning and does not automatically grant access to booking or customer records. Service fields remain under Products. Timezone confirmation uses Settings.

The merchant can find bookings through Scheduling. A local merchant-entered booking is not proof of independent customer consent, external calendar delivery or payment. The screen and API must preserve those distinctions.

## Calendar conflicts

The available importer uses local ICS fixtures, not a live provider connection. Imported busy events have dedicated stored provenance. A new busy interval blocks new slots. If it overlaps an existing confirmed booking, a reconciliation item records the conflict for merchant review instead of silently deciding that either system wins.

Each source import is a full snapshot. A changed event updates its interval. Removed or cancelled events stop blocking while historical records remain. Re-importing unchanged data is idempotent.

A merchant can review, dismiss, cancel or rebook through the allowed workflow. Rebooking recomputes availability and excludes the booking itself from occupancy. An automatic closure caused by a changed import does not count as a merchant decision. A recurring conflict must be reviewed again unless the exact same conflict facts were explicitly settled. Changed booking times or event times create a new conflict requiring review.

## Customer journey

A service enquiry can lead to available-slot suggestions and a booking summary. Customer confirmation and merchant actions must follow the actual enabled workflow. A model-generated sentence is not authority to create a booking, send a reminder, charge a payment or change an external calendar.

Local simulation and fixture paths remain labelled. No live provider capability is inferred merely because the database has fields for its future integration.

## Cancellation and money

Cancellation and no-show policies are not invented by the software. Any fee, deposit, credit charge or prepayment requirement needs an explicit configured business policy before it can affect money. Current local behavior must not be described as an automatic refund or external calendar reversal.

Live calendar reads, writes, outbound reminders and payments are separate integration work. They need authenticated connections, reviewed permissions, failure handling and production-like verification before use.

## Test checklist for changes

- Availability windows, duration, buffers, closures and booking horizon.
- Resource isolation and capacity under concurrent requests.
- Timezone confirmation and daylight-saving boundary dates.
- Duplicate intake and repeated status transitions.
- Valid and invalid lifecycle transitions.
- Tenant isolation and separate Bookings versus Calendar permissions.
- Full-snapshot busy import updates, removals and returning conflicts.
- Merchant reconciliation and rebooking with a changed schedule.
- Arabic/English, mobile/desktop and settled light/dark rendering.

Passing a selected fixture test does not establish live integration behavior or whole-product readiness.

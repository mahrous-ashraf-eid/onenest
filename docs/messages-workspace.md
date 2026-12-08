# Messages workspace

The local inbox has a conversation list next to the selected thread on desktop, stacked on mobile. Search covers customer names and the latest message in the loaded pages only. Open, locally closed and draft-present filters use actual stored state. Draft-present means a saved suggestion exists, not a verified unread-message status.

Closing/reopening is an internal status change with an expected-state conflict check. It does not mark a message sent or authorize a reply. Internal notes are stored as system-origin notes, visually distinct from incoming shopper messages and Nabih suggestions; they are excluded from shopper inference. No customer-facing send composer exists. Available assistant actions remain explicitly labeled local/mock, and the settings shortcut opens the real modular editor.

Nabih's mascot button on the Assistant screen responds to mouse or keyboard activation with a short CSS bounce/tilt and a local greeting. Reduced-motion users get the greeting without motion. It is still the original generated PNG, not a rigged or animated 3D model. Its name remains Nabih until the owner chooses another.

Reference checks: the observed reference inbox has search and open/closed/needs-reply filters, but the connected reference account has no messages, so a populated reference thread was not observable. Its Assistant screen exposes page assignment, auto/suggest/off modes and modular configuration. This local build does not implement real page assignment or auto sending, and must not claim that saving knowledge fields establishes those capabilities. Complete structured store/shipping/payment settings, live AI, connected send and real external order routing remain separate gaps.

## Follow-up isolation

Internal notes are excluded from list previews and the message count. The list shows only their separate labeled count. A generic product greeting replaces the private conversational address in the mascot interaction.

Source audit originally found that inbound messages did not reopen locally closed conversations. Migration130 closes that gap with a trigger limited to newly inserted shopper-origin inbound rows. The INSERT must already pass signed tenant/channel context and message RLS. Duplicate events have no successful insert and cannot reopen. System-origin events and internal notes cannot reopen. The trigger mutates only the matching conversation status and has no public/app EXECUTE grant; it introduces no channel UPDATE policy. Manual close/reopen remains an internal action, not an external read receipt or reply.

Reference audit on November24: https://ecom-ai.org/assistant. The visible store-information, payment and FAQ dialogs are free-text fields; payment and FAQ display fixed catalog-price/customer-consent safety text. Shipping is structured country, currency, default fee and governorate overrides. Upsell presents a disabled-state enable switch; it was not toggled, so enabled subfields remain unobserved. No reference save, trial call or page switch was performed. Current local free-text shipping context is not a substitute for structured fees, and local upsell instruction text is not an enable/disable control.

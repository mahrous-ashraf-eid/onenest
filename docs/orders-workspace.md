# Orders

The orders list puts the useful details on one row: customer and phone, address, creation date in Cairo, product/quantity, total, stored status, then confirm/reject and details. Small screens use short cards with the same fields and labeled buttons. The manual-entry form starts closed. Details expand on demand, with existing payment verification and summary-edit tools kept there.

Confirm reads the current full order and shows its name, phone, address, product/quantity and recorded total before submitting the existing expected-total and terms-fingerprint checks. It deducts stock once and does not claim payment, independent shopper consent, shipping or an external message. Source-message order consent/review gates remain enforced by the server. Unverified transfers are blocked; the compact button never silently sets an unpaid-payment override.

Reject/cancel asks for confirmation. A pending summary has not deducted stock. Canceling a confirmed/shipped order restores recorded stock once under the existing lifecycle, not a physical return and not a refund. Delivered and canceled rows have no cancel button. Refresh and full details remain available.

No third-party screenshot names, phone numbers or customer records are included. Tests use invented local fixture data. No bookings capability is removed, but this orders layout does not introduce bookings into the merchant's order flow.

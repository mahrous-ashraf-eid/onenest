# Sensitive JSON cache policy

The shared JSON response helper now sets Cache-Control: no-store for success and error responses. These responses include sessions, private settings, tenant records and authorization errors. They previously had no explicit storage prohibition. This is a preventative browser/intermediary cache policy, not evidence of a demonstrated cross-user cache leak. Authorization and tenant isolation remain separate controls.

Static assets keep their existing header behavior. Health probes already had no-store and remain unchanged. The regression checks signup/session, authenticated and unauthenticated identity reads, private settings, forbidden, logout and missing-route JSON, plus an unaffected static JavaScript response. Neighbouring health, topup method and security-commerce tests run separately in the focused ledger. No live session, production cache or customer record is involved.

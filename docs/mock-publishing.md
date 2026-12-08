# Local delegated publishing simulator

This milestone is a local simulator, not a completed live publishing integration.

- Owner-only policy with an explicit start/end window (at most 31 days) and daily cap (1..50).
- Policy saves are audited and increment the policy generation. A saved change, including disable, invalidates old queued jobs.
- Enqueue snapshots item caption and version. Rejected items are excluded. Pending items can be simulated under delegation without being mislabeled as human-approved.
- Due jobs are checked again against current policy, content/version, rejection and cap. Times are calculated at 18:00 Africa/Cairo; the daily cap uses Cairo dates.
- A tenant advisory lock serializes policy writes, enqueue and execution. A partial unique index prevents simulating the same content version twice across policy generations.
- Simulation only writes its own job log. It does not change existing plan approval/scheduling statuses, send messages, contact providers, charge credits or mark anything as really published.

## Local API

Owner authenticated session required for all routes under `/api/tenants/:id/mock-publishing`:

- GET base: policy and newest 100 jobs.
- POST `/policy`: enabled, startsAt, endsAt, dailyCap. Timestamps require explicit UTC offset or Z.
- POST `/enqueue`: planId.
- POST `/run`: evaluate up to 100 due jobs using database time.

Execution is explicitly invoked. There is no background worker. Production publishing, provider-account binding, delivery reconciliation, retry/backoff and a service-worker identity are not implemented in this milestone. Never connect the mock log to a real publisher without a separate authority and delivery design.

A skipped job is terminal for that policy generation. Changing policy allows a fresh queue, but a content version already simulated cannot simulate again. Late jobs are accepted only while the configured authorization window remains open. No stronger freshness guarantee is claimed.

## Verification

Tests use local PostgreSQL and local HTTP only. Due times are advanced by the test administrator, not via an API-supplied clock. Concurrency, cap, unchanged human-approval state, version edits, rejection, revocation, policy generation, expiry, tenant isolation, signed owner context, forged identities and one simulation per content version are covered.

The disconnected publishing orchestrator now checks the final published-state write before reporting success or releasing its claim. A missing/error/non-published transition result returns record-published/unknown, retaining the claim and reservation. Provider acceptance alone is not durable local completion. Query exceptions still propagate; no automatic publish retry is added. Fault-injection tests cover conflict, missing and malformed record results, alongside the existing DB-backed publishing and identity tests. This does not enable connected publishing or replace the held service identity and account-binding work.

Adapter throws at container creation, status read or publish now use the existing unknown-outcome recovery path: reconciling operation, uncertain held reservation, no automatic provider retry. An exception from the quota read stops before creation/publish and retains budget. Exception bodies are not logged or returned. Database errors are not caught by the adapter wrapper. DB-backed tests verify each mutation-phase throw, durable states, retained amounts and no provider calls on replay. These boundaries do not supply account ownership, authorization, restricted worker identity or live credentials.

The publishing adapter boundary also validates phase-specific outcome states. Unknown/malformed quota cannot reach creation, only ready container status can proceed to publish, and accepted creation/publication needs the bounded opaque string identifier admitted by the existing wire contract. Malformed results take the same unknown path rather than falling through as success. Tests inject missing states, unknown status, invalid quota numbers and missing acceptance IDs; no claim release or subsequent publish is allowed. Earlier fault-injection doubles use valid fixture IDs, without weakening their failure assertions.

The publisher rechecks the existing grant gate after container readiness and before its separate publish transition/call. Container creation and status IO can take time, so the earlier pre-creation check alone did not cover revocation committed during those calls. A failed final gate stops publishing and releases only the claim, not the cost reservation. DB-backed proof revokes during the status call and verifies one creation, zero publish calls and retained reservation. This narrows the time-of-check gap; it cannot make a local check atomic with a remote provider effect or promise cancellation of in-flight work. No SQL lock spans network IO.

The Instagram status HTTP client verifies that a successful response's container ID exactly matches the requested ID before accepting ready/pending/error state. A ready status for another container becomes unknown, preventing its readiness from authorizing publication of the requested container. Matching response behavior remains unchanged. This is response correlation, not proof of account ownership or provider authenticity beyond the existing transport.

Before status or publish calls, the worker requires the preceding durable transition to return its exact intended state (container-created/publishing) without an error. Missing/malformed/wrong-state responses stop with record-unverified, retaining claim/reservation and making no subsequent provider call or settlement. This is defensive orchestration contract hardening; normal SQL returns state/error, and no observed production persistence failure is claimed. Database exceptions still propagate.

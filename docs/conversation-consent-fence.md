# Round156: source-bound mock closing commitment

Closes the independently recorded154/155 residual: a shopper correction can
commit between bookingAssist's planning transaction and its later channel route.

## Mechanism

Migration110 adds inbox_messages.ingress_seq. Existing rows are ranked by their
original created_at/id, then a sequence is reserved for subsequent writes. A
BEFORE INSERT/UPDATE/DELETE trigger takes the transaction-scoped advisory lock
conversation:<tenant>:<conversation> at the DB root. Inserts and body/direction
changes receive a sequence after locking; suggestion-only updates preserve the
sequence. Supplied sequence rewrites are ignored. Message identity moves are
refused; deletes take the same lock. No new definer function or wider RLS grant.

All channel order/confirm/booking transaction wrappers take this conversation
lock before existing resource locks. Mock salesAssist/bookingAssist plans carry
the exact latest source-message id/sequence. Under the lock, immediately before
execution, the wrapper re-reads the latest non-system inbound source. Any
mismatch returns409 conversation_changed before mutations. The existing exact
product-term check, offer membership, sender binding, channel minting and gates
remain unchanged. Direct explicit channel events without consentSource keep
their existing contract; this does not turn those events into authenticated
shopper conversation consent.

A newer committed correction/refusal wins and rejects the stale plan. If the
commit transaction wins the lock, ingress cannot commit inside its critical
section and is correctly a later event. It is not a promise that a future
message can undo a booking that committed first. Order/booking effects and their
system inbox record stay within one transaction. No new UI or external effects.

## Evidence

Exact154 residual reproduced RED on155: inject newer phone correction through
the actual local simulate-inbound door after planning/before routing; old code
creates a booking. GREEN now409 with zero bookings; renewed phone summary then
fresh consent creates the correct booking.

Six tests cover this interleaving, refusal/body mutation with identical message
id, sequence tamper resistance, goods order plan binding, DB-root direct INSERT
waiting on the lock and the reverse commit-first ordering. Existing149/152/154
regressions remain green. Full API:96 files592 tests (108+100+121+77+65+121),
all green. Core19 separately. Legacy backfill orders by the same legacy sort;
no destructive deletion or inferred historical consent is introduced.

Not claimed: real customer delivery, live model reasoning, source authentication
beyond existing channel contracts, arbitrary SQL-owner bypass resistance,
or whole-product commercial readiness. A non-human system line remains
identified by the existing prefix convention; redesigning that classification
is outside this bounded fix.

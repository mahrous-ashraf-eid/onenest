-- A legacy064 overflow could already have been released/settled before065.
-- Preserve contradictory terminal state, totals, settlement and history exactly;
-- flag every reservation with overflow evidence for explicit review.
with latest as (
 select distinct on(reservation_id) reservation_id,detail from local_cost_events
 where event='overflow-held' order by reservation_id,id desc
)
update local_cost_reservations r set reconciliation_required=true,outcome_uncertain=true,
 attempt_actual=coalesce(r.attempt_actual,(latest.detail->>'actual')::bigint),
 attempt_kind=coalesce(r.attempt_kind,'settled')
from latest where r.id=latest.reservation_id;

# Topup decision HTTP boundary

The platform approve/reject endpoint now requires POST. Previously any HTTP method reached the existing administrator-only decision function, including GET and HEAD. The authorization check remains, so this is not evidence that an unauthenticated visitor could grant credits. It is a state-change-on-read defect for an authenticated administrator or an API client using a safe method.

The transport regression checks GET, HEAD, PUT, PATCH, DELETE and OPTIONS for both decisions, asserting405 and no repository mutation; POST still calls the same approved/rejected path. Existing database tests independently retain role checks, single-decision concurrency and credit accounting behavior. No real topup was approved or rejected in this work.

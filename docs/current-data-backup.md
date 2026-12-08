# Current-data recovery: manual command and nightly server template

Status: implemented locally, synthetic non-empty restore tested. Nothing is deployed,
no timer enabled and no off-server destination selected. The old source/schema-only
archive remains a historical checkpoint, not this data-backup feature.

## What a run captures

`apps/api/scripts/current-backup.mjs create` reads the already-running configured
PostgreSQL database using pg_dump's consistent snapshot. It does not start, initialize,
migrate or reset that database. It captures all schemas/data in that ONE database:
all tenants, merchant/customer records, orders and customer addresses/phones,
products/stock, inbox history, bookings, ledger/credits, settings, operation state,
sessions/password hashes, database-held API ciphertexts and the internal keys needed
to restore them. Customer lists derived from orders restore with those orders.

This is highly sensitive, platform-wide operator data. It is NOT a merchant export,
and has no HTTP/dashboard endpoint. A restricted RLS application role must not be used
as the backup role: pg_dump must be able to read every table, otherwise it fails.
Use a dedicated operator account with the required complete read privileges and
RLS bypass, reviewed by the server administrator. Do not grant it to merchants.

Each encrypted archive also contains tracked committed source at HEAD, package lock,
migrations and exact Git revision. Dirty tracked source is refused, untracked files
are NOT included. Keep complete release-history Git bundles separately: one source
snapshot is not a complete repository history. Stop deploy/schema changes during backup
so source and database correspond. An optional absolute upload directory is included
only after ALL writers are stopped and the operator explicitly confirms quiescence.
Current server code has no local uploaded-file store. Remote media URLs are data,
not copies of the media. Configure/export future object storage separately.

Excluded: cluster-wide role definitions/passwords, .env/config/TLS credentials,
untracked files, external provider state/accounts, dependency directories and remote
object-store bytes. Keep those required config/secrets in a separately secured recovery
store, with offline access instructions. Never insert them into chat or commit them.

## One manual run

Requires Node ^22.12.0 || ^24.0.0 || >=26.0.0 (compatibility proven on22.23.5
only), Git checkout, tar, and PostgreSQL client pg_dump matching the server
major version (18 in the local fixture). Install these through the operator's normal
approved server setup. The backup runs from any working directory. Examples below
are operator templates, NOT commands already run on a production system.

1. Provision a random backup encryption key of at least 32 bytes through the approved
   secret manager, as a private regular file outside the checkout. chmod 600. Keep an
   independent secured recovery copy away from this server. Lost key = unrecoverable
   backup. Rotating a key does not change old backups: retain the matching old key.
2. Create private output directory (chmod 700) outside web roots, checkout and uploads.
   The script enforces exclusion of the whole checkout and standard /var/www, /srv/www,
   /usr/share/nginx/html roots. Set ONENEST_BACKUP_WEB_ROOTS to a colon-separated list
   of ALL other absolute static roots used by your server. Symlink ancestry is refused
   after canonicalization, before staging. The script cannot discover arbitrary proxy
   aliases, so review server configuration as part of setup. Upload roots containing
   or residing within the checkout are also refused.
   Keep the key outside it as well. Ensure sufficient free disk: dump, optional uploads,
   tar payload and encrypted archive temporarily coexist. Plaintext staging is inside
   this private directory and removed on normal success/failure. SIGKILL/power loss
   can leave private staging and lock files; this is not secure erase. Prefer an
   encrypted disk. Review/remove stale staging/lock only after confirming no run lives.
3. Privately configure PGHOST/PGPORT/PGDATABASE/PGUSER and PGPASSFILE (chmod 600),
   or DATABASE_URL in the process environment. No secrets in command arguments/logs.
   DATABASE_URL supports sslmode/sslrootcert/sslcert/sslkey/channel_binding; unknown
   URL options fail instead of being silently ignored. Explicit PG variables support
   other libpq options. Errors deliberately hide utility stderr to avoid secret leaks.
4. Set ONENEST_BACKUP_KEY_FILE, ONENEST_BACKUP_UPLOADS=none for current product,
   then run from the checkout:

```sh
node apps/api/scripts/current-backup.mjs create /private/backup-directory
# or npm run backup --workspace @wakeel/api -- /private/backup-directory
```

For actual local files, set ONENEST_BACKUP_UPLOADS to their real absolute directory.
Stop every writer (API, workers, external ingest) first, then set
ONENEST_BACKUP_QUIESCED=yes for that invocation. Keep writers stopped throughout;
the variable is an operator assertion, not an automatic lock. Restart in a failure-safe
wrapper. A live pg_dump alone is consistent, but a separate file snapshot is not atomic
with the database without this pause. Symlinks/devices in uploads are refused. Do not
place key, checkout/config secrets or backup output inside the upload tree.

Only a completed .onbackup file is success. Its SHA256 and revision are returned;
partial files are not final archives. Overlapping runs to the same output are refused.
Nothing is uploaded, pruned or scheduled by the manual command.

## Nightly setup, default 03:00 Africa/Cairo

Templates: deploy/backup/onenest-backup.{service,timer}, backup.env.example.
The timer is NOT installed or enabled. A server administrator must choose real paths,
create the unprivileged onenest-backup OS account, grant minimum database/file access,
install the matching utilities, and supply private environment/key/PGPASSFILE files.
The service writes only /var/lib/onenest-backup and uses umask 0077. The current source
checkout must be readable by that account and trusted by Git. Test actual permissions.

`nightly-backup.mjs` wraps the SAME backup implementation. It requires an absolute,
operator/root-owned off-server copy executable. Its entire canonical path must be
operator/root-owned and not group/world-writable, with no symlink ancestry. That program
receives exactly two arguments: final archive path and SHA256. It must upload to the
chosen separate destination, verify the remote bytes, and exit 0 ONLY when verified.
No shell evaluation is used. A separate nightly lock spans backup, transport and
success-marker update; unique private stamp files avoid overlap. Final archive and
stamp file/directory entries are fsynced on this Linux server target, but hardware
failure can still lose data: this is not an absolute crash-proof guarantee. No provider or credentials are invented. There is no
working transport until this program is supplied and tested. Failure leaves local
backup intact, returns nonzero, and does not advance last-nightly-success.json.

Choose destination and retention with the owner before activation. No paid account,
new storage, deletion policy or live deployment is authorized here. No automatic
pruning is implemented; monitor disk space. Retention must cover local AND remote
copies, key versions and incidents discovered late. Do not delete the only verified
copy. Connect OnFailure to an actual operator alert unit; no email recipient invented.
Monitor timer failures, free disk and last success age independently. Test the alert
by forcing a copy failure. A timer entry alone does not prove a recoverable backup.

After offsite, permissions, retention and alert setup, test one service run and a
restore from a downloaded remote copy, inspect journal/status, THEN enable the timer.
Persistent=true catches up after downtime. Cairo IANA timezone follows DST. A default
nightly backup may lose all changes since the latest successful snapshot (roughly up
to a day, or more after failures). It is not zero-loss, PITR/WAL archiving or a recovery
time guarantee. Agree RPO/RTO before production, then drill periodically.

## Isolated restore, NEVER over the live database

1. Retrieve a verified encrypted archive, matching key, source/release record and
   separate private environment/role recovery configuration. Use a private host,
   with outbound integrations/workers disabled. Restored session/API material may
   still be valid, so never expose this restore publicly during verification.
2. Set ONENEST_BACKUP_KEY_FILE and decrypt into a NEW private directory:

```sh
node apps/api/scripts/current-backup.mjs decrypt /private/archive.onbackup /private/NEW-restore
```

The decrypt command authenticates AES-GCM before reporting success, refuses existing
directories and removes partial plaintext on failure. Extract authenticated payload:

```sh
tar -xzf /private/NEW-restore/payload.tar.gz -C /private/NEW-restore
```

Inspect manifest.json; verify SHA256 of database.dump, source.tar.gz, uploads.tar.gz
if present against manifest hashes. Extract source to a new directory and verify its
release revision independently before running any code. Only decrypt archives from
the trusted backup process; encryption authenticates the key holder, not code safety.

3. On a NEW isolated PostgreSQL instance, provision the required cluster roles
   wakeel_app, wakeel_auth, wakeel_platform as NOSUPERUSER/NOCREATEDB/NOCREATEROLE,
   with secure NEW passwords. Archive ACLs and security-definer functions depend on
   these role names. Use a trusted administrative restore owner, NOT a runtime role.
   Create a NEW EMPTY database. Do not run product migrations into it first.

```sh
pg_restore --exit-on-error --no-owner --dbname=NEW_EMPTY_ISOLATED_DB /private/NEW-restore/database.dump
```

Connection/credentials stay in private PG environment/PGPASSFILE, not CLI arguments.
Do NOT add --clean against a live destination. Do NOT regenerate db_secrets: they
must stay paired with restored credential ciphertexts and signed sessions. Reconcile
external provider actions recorded since the backup before allowing any real effects.
After a suspected compromise, rotate/revoke sessions, provider credentials and keys
through their proper procedures before reopening, not blindly trust restored secrets.

4. Extract uploads.tar.gz into a NEW empty private upload directory, preserving paths;
   match configuration to it. Do not merge into an active upload tree. Restore other
   private configs/certificates separately and install locked dependencies from trusted
   sources. Keep new database/runtime passwords out of source.
5. Verify all tenant counts/migration markers, actual sign-in, product/customer/order
   and inbox reads, credits, tenant-isolation rejection and a synthetic write. Then
   test relevant services/files. Never send real messages or replay recorded external
   operations as part of a restore drill. Promote only after administrator review.
6. Delete isolated plaintext/test data securely per storage policy after the drill.

## Local proof

round160-current-backup.test.mjs boots only a disposable synthetic PostgreSQL fixture.
It snapshots two merchants, product, customer/order, inbox, credits, sessions and keys
plus an optional file; mutates the source after snapshot; restores actual dump into a
new empty DB; proves original rows/file, restored runtime session/read/write/customer
and cross-tenant denial. Wrong key, tampering, unsafe permissions, upload symlinks,
unquiesced files, overlapping lock and overwrite are rejected. No customer production
records, provider calls, off-server copy or live timer are involved. This is a bounded
local recovery proof, not proof of a live operator destination or deployment.

###114 fixture review: mandatory isolated-role recovery before traffic

Do NOT expose a restored database after row-hash checks alone. `--no-owner` changes
SECURITY DEFINER ownership. Fixture entries intentionally deny when their effective
owner is not the isolated role. Archive excludes cluster roles, so provision that role
before pg_restore. Use the reviewed source from this exact archive, a trusted owner
connection in DATABASE_URL and `ONENEST_RESTORE_QUIESCED=yes`, with runtime stopped:

```
node apps/api/scripts/recover-fixture-role.mjs provision
# pg_restore --exit-on-error --no-owner ... as above, into empty isolated UTF8 DB
node apps/api/scripts/recover-fixture-role.mjs finalize
```

Provision creates the NOLOGIN/nonprivileged role and refuses unexpected memberships.
Finalize repairs exact8entry owners/searchpaths/EXECUTE grants, helper invoker status,
FORCE-RLS, narrow table grants and refuses extra private-table grants/owned objects.
Unexpected pre-existing role access is a blocker for operator review, not silently
accepted. This does not restore existing auth/platform role passwords or grant their
access; follow the preceding bootstrap instructions. It does not convert SQL_ASCII.

Before traffic, use real restored app/auth pools to verify owner permitted, member,
forged signed context and revoked session denied, app direct fixture table/helper
reads and SETROLE denied, role flags/membership and effective ACL exact. Synthetic
`node apps/api/scripts/restore-fixture179.mjs` demonstrates encrypted archive creation,
decrypt and actual no-owner restore; wrong owner42501, finalize, restored owner read,
member/forged/revoked42501, four FORCE-RLS/appACL plus8owners. Its synthetic database
is disposable, never point it at production. Recovery remains offline until review.

## Current verification caveat (November24,2026)

The round160 backup drill is not currently green in this environment. A direct
synthetic diagnostic confirmed server PostgreSQL18.7 but installed pg_dump14.24;
pg_dump aborts on that version mismatch. Use matching PostgreSQL18 client utilities
via PG_DUMP_BIN and PG_RESTORE_BIN before repeating the entire isolated drill.
This diagnosis is not a successful backup, restore, offsite copy or active schedule.
Earlier local proof above is historical, not acceptance of current source. A later targeted run on the255 source tree
passed round160 end-to-end with explicitly selected matching18.7 pg_dump and
pg_restore. It restored into a NEW EMPTY isolated database and checked runtime
session/read/write and tenant boundaries, plus encryption/negative cases. This is
a synthetic targeted drill, not a deployed backup, active schedule, real remote
copy, production restoration approval or whole-current-suite acceptance. The
unqualified system pg_dump is still14.24 and still unsuitable for this server.

Migration130 requires signed runtime context for new shopper-origin inbox inserts.
This does not authorize an administrator bypass. Full restores into NEW EMPTY
instances restore data before the trigger definitions. Data-only restore into an
already migrated schema is unsupported and may fail this boundary; do not disable
triggers on an active database. The inbox182 mutable-preview fixture now inserts
through the authenticated simulation route rather than direct admin shopper INSERT.
Its pagination/race/read suite was rerun successfully with this change.

# Operator deployment pack, disabled templates

This is deployment preparation, not a launched service. Nothing here is installed,
enabled, purchased or connected. The accepted local regression baseline is193c,
b6f1653531a5d4dd69793c2e7fa210109b47b2d6:112files/637tests with mock AI and synthetic
data. The templates do not make production safe or authorize public exposure.

## What is supplied

- `deploy/onenest.service`: one unprivileged API/web process, read-only filesystem,
  private temp space, journal output, limited restarts and45-second stop deadline.
  The application drains HTTP for30seconds and has a further5-second resource
  watchdog. The service does not run migrations, workers or backup timers.
- `deploy/runtime.env.example`: nonfunctional placeholders, external PostgreSQL,
  three independent runtime role passwords, mock AI. All must be reviewed.
- `deploy/nginx.conf.example`: HTTPS termination, fixed hostname redirect, private
  loopback backend, overwritten forwarded address and no access log. Certificates
  and actual hostname are intentionally absent. No ACME account is created.

## Blocking conditions before even a private server trial

1. Owner approves infrastructure, region, recurring cost, domain and audience.
   Public launch is a separate decision. Choose an operator and incident contact.
2. Provision supported Node and PostgreSQL with UTF8 database encoding. Do not use
   the embedded database in production. Existing SQL_ASCII databases must STOP;
   this pack contains no conversion procedure. Production boot/migrate reject missing, placeholder, short, shared or
   trivial role secrets before database work. Each must be32..1024UTF8bytes with
   no whitespace/control characters and at least10distinct characters. This is
   not proof of entropy; use generated independent secrets. Match pg_dump/pg_restore to the server major version.
3. Supply independently generated app/auth/platform passwords through an approved
   secret manager. Protect `/etc/onenest/runtime.env` as root-owned0600 and keep it
   outside releases/web roots. systemd reads it before dropping privileges. Do not
   source it in a shell or put secrets in arguments, Git, journals or chat.
   Confirm systemd EnvironmentFile escaping with the chosen secret delivery method.
4. Network policy MUST deny direct public access to8787, IPv4 AND IPv6, and restrict
   DB access. The API now defaults to loopback127.0.0.1and only accepts explicit
   127.0.0.1or::1binds. Keep firewall denial as defense in depth; the shipped nginx
   template targets127.0.0.1so a::1bind needs matching proxy configuration. `TRUST_PROXY=1` is safe only
   when all requests arrive through the trusted nginx that overwrites XFF. With an
   additional CDN/LB this template is insufficient: review trusted client identity.
5. Back up complete data plus separate configuration/keys/roles; prove recovery on
   isolated infrastructure. Choose offsite copy, retention, alerting and restore
   ownership. See current-data-backup.md. No timer is enabled here. No real connector
   credentials may be ingested before the documented credential-custody debt closes.

## Operator-reviewed installation sequence, not executed

Use a dedicated unprivileged `onenest` OS user with no login shell or sudo. Put a
verified release checkout plus locked dependencies under root/operator-controlled
`/opt/onenest/releases/<revision>`. The service account may read but NOT modify the
source, dependencies, current symlink or runtime configuration. `npm ci` is a build
step that can execute dependency install scripts: do it in the reviewed build
context, not in a running service or with production secrets. Do not use a developer
Vite/test server as the frontend server. Current API serves the web assets itself.

Before migration, stop all writers and take the approved backup. The separate
migration invocation is `node apps/api/scripts/migrate.mjs` from the chosen release
with a private owner DATABASE_URL and all three intended runtime passwords. This
invocation mutates schema and provisions role passwords. It is NEVER ExecStartPre.
Provide owner credentials only to that process, not runtime.env or the service.
Inspect the migration result and exact filename set before switching releases.
Do not print or save secret-bearing process environment. Migrations may be irreversible.

Runtime DATABASE_URL only locates the database. Its username/password are replaced
for each role in code, so no owner password belongs there. The service needs the
three APP_* secrets because the current design uses three separate role pools.
Use verified TLS (`sslmode=verify-full`) with operator-provisioned trusted CA. The locked pg8.23.1URL parser overrides explicit SSL options when sslmode is
present: require currently has verify-full behavior, with version-sensitive
deprecation semantics. Keep explicit verify-full and retest before a pg upgrade;
no blanket libpq equivalence is claimed. A private CA can be supplied with the
sslrootcert URL parameter pointing at a service-readable, operator-owned protected
CA file outside releases. Do not put its private key on the application host. Test
actual target certificate trust, wrong-CA rejection and wrong-hostname rejection.

Provision the approved platform-operator identity separately. The existing
`grant-operator.mjs` resets credentials/revokes sessions and prints a temporary
password; it is not run by this service. Do not run it in a logged automation job
or copy its output into conversation. Plan its private credential handoff first.

After replacing every CHANGE_ME and validating ownership/paths, an authorized
operator can copy the service and nginx files, run `systemd-analyze verify` and
`nginx -t`, then install/start them under the approved change plan. Unit-file syntax
checks do not prove the named user, paths, DB, hardening or firewall work on that host.
Provision/renew TLS certificates before enabling the443site. Certificate issuance,
DNS and opening80/443are external changes, not actions performed by this pack.

## Acceptance on the approved target

- From another machine,8787and the DB port are unreachable. Check IPv4/IPv6 and
  provider security rules. Forged XFF cannot bypass authentication rate limiting.
- HTTPS certificate chain/hostname/expiry pass; HTTP redirects to the approved fixed
  hostname. No domain from an incoming Host header becomes a redirect destination.
- `/health/live`200means process responds; `/health/ready`200only means bounded
  SELECT1succeeded on the three role pools. Neither proves schema, business writes,
  workers, model quality, storage, backup freshness or launch readiness.
- Perform a synthetic tenant signup, least-privilege reads and a reviewed local-only
  merchant journey; verify denied cross-tenant access. Do not send real messages or
  enable connectors for a smoke test. Keep AI_PROVIDER=mock and disclose simulation.
- Stop/restart under an in-flight synthetic read and observe clean drain. Test a
  failed DB connection, missing migration and wrong TLS certificate. Confirm logs
  contain no passwords/tokens/customer data before retention or remote collection.
- Configure monitoring with a named responder: external TLS/HTTP availability,
  readiness503, repeated restarts, disk space, DB connections, certificate expiry,
  last verified backup/offsite copy and failed restore drills. These are checks to
  configure, not a monitoring system supplied or already running here.

## Rollback, rotation and limits

A source symlink rollback is safe only after schema/data compatibility is established.
Never auto-run down migrations or restore old data over current writes. Stop writers,
retain the failed release and capture non-secret diagnostics. If recovery is needed,
restore to an isolated database using the guarded role/authority procedure in
current-data-backup.md, verify actual runtime negative tests, and obtain cutover
approval. A recoverable old backup is not zero-data-loss rollback.

Password rotation requires a coordinated maintenance plan for each role, secret
file replacement and process restart; this pack does not implement automated rotation.
DB-held connector encryption-key rotation/recovery is still open and blocks live
credential use. Do not rotate it by replacing a value and hoping ciphertext survives.

This is a single-process topology. In-memory auth/webhook rate limits reset on
restart and are not shared across replicas. No HA/failover, sustained representative
load, fault budget, payment activation, real AI, store/calendar adapter, live delivery,
public deployment or perfect security is claimed. The service's read-only filesystem
assumes today's no-local-upload runtime; future writes need an explicitly reviewed
storage path and backup plan, not removing all hardening.

## Local template evidence, not target acceptance

`systemd-analyze verify deploy/onenest.service` returned exit0on the development
host. No unit was installed or started. `NGINX_BIN=/path/to/nginx python3
deploy/verify-local.py` substitutes an ephemeral localhost name/certificate and
high loopback ports into a temporary copy, not the shipped template. It proves
nginx parses that copy, trusted local TLS works, an untrusted certificate fails,
fixed-host redirect ignores an attacker Host header, and an injected XFF is
replaced by the loopback peer address. The temporary proxy and fake HTTP upstream
stop after the proof. It does not start the app or use any account.

The local parser/proxy check used an extracted Ubuntu nginx1.18.0binary without
installing a service. It reported a bootstrap warning about its compiled default
`/var/log/nginx/error.log` being absent before reading the temporary config; syntax
and all assertions still completed successfully. This binary is a syntax/proxy
fixture, NOT a recommendation to deploy that version. Provision a supported,
patched nginx package through the target operator's approved process and repeat
validation there. systemd confinement, actual certificate renewal, service user,
firewall, production PostgreSQL TLS and fault/recovery acceptance remain unverified.

External DATABASE_URL mode uses the same secret guard even if NODE_ENV is unset,
misspelled or not production. Local embedded development without DATABASE_URL
keeps synthetic defaults. Known-placeholder substring matching can reject an
otherwise random value by accident; regenerate it rather than bypass the guard.
Explicit::1requires a matching nginx upstream; the supplied upstream is127.0.0.1.

## Callback URL logging preparation

The disabled nginx template now suppresses error logging as well as access logging
only for the two exact connector callback paths. Upstream failure messages otherwise
contain full query URLs. This loses callback-specific nginx diagnostics deliberately;
provide sanitized status/availability monitoring before any authorized activation.
Ordinary path diagnostics remain. `verify-callback-logs.py` fault-tests both callback
paths against a dead synthetic upstream, scans local log files/stdout/stderr for a
synthetic marker, and requires an ordinary path failure still be logged. This does
not cover pre-routing parse/TLS/global/crash diagnostics or CDN/WAF/APM logs. Inspect
all target layers before live use. Callback routes are still absent by default and
forcibly disabled in production. trustProxy is global and affects rate-limit IPs too,
so it may only be enabled with the whole sole-managed-proxy/network boundary verified.

HTTP requests to the exact two callback paths now return400without a Location
header, not a query-preserving redirect. Other HTTP paths still redirect to the
fixed HTTPS hostname. The isolated callback proof covers both HTTP rejections and
HTTPS upstream-failure log suppression. This cannot undo material already sent in
a plaintext HTTP request and does not cover global/network/CDN/APM capture.

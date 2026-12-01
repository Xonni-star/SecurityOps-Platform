# Database migrations

SecurityOps uses the typed migration runner in `backend/src/db/migration-runner.ts`.
Migration files remain append-only and are ordered by their numeric prefix. The
runner computes a SHA-256 checksum for every file, applies pending files in one
transaction, and takes a PostgreSQL advisory lock so only one deploy can migrate
at a time.

## Local execution

```sh
npm run migrate
```

The command uses `DATABASE_URL` (or the backend default) and records state in
`securityops_migrations`. Re-running it is safe: applied files are skipped after
their checksums are verified.

## Deployments and upgrades

The production backend image runs the runner before starting Express. PostgreSQL
does not mount or execute migration files; this leaves one migration authority
and avoids the init container running seed/data migrations outside the runner.
When the runner finds a pre-existing schema, it validates the longest complete
schema prefix and records it as a baseline instead of executing it again.
DDL-free seed/data migrations are valid runner migrations and are executed on a
fresh database while remaining safe to baseline on an already provisioned
database. Subsequent migrations are applied normally.

Never edit an applied migration. Add the next contiguous `NNN_description.sql`
file. A missing sequence, unknown recorded migration, or checksum change fails
the deployment with an explicit error and rolls back the current transaction.

Baseline validation checks the longest complete prefix of the migration set.
This matters when a database predates the runner: the complete schema prefix
already present in that database is recorded as a baseline and the next
migration is then executed normally instead of being silently skipped.

## Phase 1, step 3: tenant isolation

Migration 010 is additive and must not be edited after release. Before adding
composite foreign keys it validates every tenant-bearing relationship and aborts
with an explicit error on the first cross-tenant row. It backfills tenant IDs
for `sessions`, `patrol_route_points`, and `incident_assignments`, then adds
`(tenant_id,id)`-based references and enables `FORCE ROW LEVEL SECURITY` on all
tenant data tables.

`tenants`, `permissions`, and `role_permissions` are deliberate global tables.
Login and session lookup use server-set, short-lived transaction settings;
authenticated requests use `app.tenant_id`, set by the backend request
context. The application does not use a superuser or `BYPASSRLS` path.

Run PostgreSQL integration checks against a disposable database with:

```sh
POSTGRES_TEST_DATABASE_URL=postgres://... npm test -w backend -- rls.integration
```

The test database role must be able to create a temporary `NOSUPERUSER
NOBYPASSRLS` role. Roll out first to a restored staging copy, inspect the
cross-tenant validation failure output, and monitor migration duration,
constraint creation locks, RLS-denied errors, and worker throughput. Rollback
requires restoring the pre-migration database or applying a separately
reviewed forward migration; do not disable RLS in production.

## Phase 2, step 6: idempotent offline sync

Migration 013 adds the tenant-scoped `sync_receipts` table. It requires
PostgreSQL `pgcrypto`, the Phase-1 composite user key `(tenant_id,id)`, and
RLS transaction context (`app.tenant_id`). The API stores a canonical SHA-256
payload hash and completes the receipt and mobile mutation in one transaction.
It is safe to retry the same mutation after a lost response; a changed payload
or action is rejected with HTTP 409.

## Phase 2, step 7: authenticated devices

Migration 014 is additive. It extends the existing tenant-scoped `devices`
table with authenticated-device metadata, `revoked_at`, and binds `sessions`
through `(tenant_id,device_id)`. It requires PostgreSQL `pgcrypto`, the
Phase-1 RLS and composite-FK setup, and PostgreSQL transactional DML.
Existing unbound sessions are no longer accepted by the auth middleware; users
must sign in again with a client-generated device UUID.

## Phase 3, step 8: digital watchbook

Migration 015 adds tenant-scoped watchbook categories, priorities, immutable
entries, and append-only revisions. PostgreSQL RLS, composite foreign keys,
and an immutable-history trigger enforce tenant isolation and prevent update or
delete of revisions. Corrections must reference the prior revision and are
bound to the authenticated user session and device.

The initial category and priority set is inserted for existing tenants and can
be extended only with the corresponding scoped permissions. New mobile entries
use `client_entry_id` or `Idempotency-Key` with the existing sync receipts;
there is no delta, pull, or cross-device synchronization contract. Retention
and deletion of watchbook history require a separately approved operational
policy; the API exposes no history deletion operation.

## Phase 3, step 9: duty scheduling

Migration 016 adds tenant-scoped rule profile versions, schedule periods,
shifts, employee assignments, qualifications, absences, and persisted conflict
findings. All mutations use the existing authenticated session, CSRF, RBAC,
audit, and offline idempotency mechanisms. Site-scoped grants are enforced for
site-bound schedule operations.

Rule profiles are configurable JSON parameters owned by the tenant. The
implementation deliberately contains no hardcoded tariff, labor-law, or other
legal rule and makes no legal or tariff statement. Legal/tariff acceptance is
explicitly open. Overlaps, missing qualifications, absences, and configured
parameter deviations are recorded as explainable conflict findings rather than
silently rejected.

## Phase 3, step 11: key management

Migration 018 is additive and introduces tenant/site-scoped `keys` plus the
append-only `key_movements` history. Migration 035 adds immutable,
tenant/site-scoped key bundles and explicit membership rows. These migrations
must not be edited after release. Issue, return, loss and deactivation
operations lock the current row, enforce the explicit status machine, write an
audit event and use offline idempotency receipts. Bundle partial returns lock
the bundle and every requested member, validate every member before mutation,
and append one movement and audit event per returned key. Holder references are
UUID-only and never duplicate personal data.
PostgreSQL integration tests require `POSTGRES_TEST_DATABASE_URL`; without it,
the RLS suite is skipped and the missing database is reported explicitly by
the test command.

## Phase 3, step 12: shift handover protocols

Migration 019 adds tenant/site-scoped shift handovers, identity-bound
participants, append-only confirmation rows, and hash-chained append-only
events. Each participant references exactly one existing user or employee.
Confirmations record the authenticated session and device; corrections and
revocations append new records rather than silently changing history.

Handover mutations use the existing `sync_receipts` actions and reject action or
payload-hash mismatches. Site grants limit site-bound access, while the
`handover:confirm` own scope binds ordinary confirmations to the participant's
authenticated user identity. No direct task/attachment contract, delta/pull
feed, or cross-device synchronization is introduced. Retention and DSGVO
deletion require a separately approved policy.

Migration `036_key_bundles.sql` adds tenant/site-scoped bundles with immutable
bundle movements and one-to-one key membership. Bundle issue and return
operations lock the bundle and all member keys in one transaction. Partial
returns remain `partial` until every issued member is returned; individual key
movement endpoints reject bundled keys to prevent split-brain accountability.
Migration `020_mfa.sql` adds encrypted TOTP fields, pending-MFA session state, tenant role policy, hashed recovery codes, RLS policies, and MFA permissions. Apply it with the normal migration runner. Set `MFA_ENCRYPTION_KEY` only in the deployment secret store; never commit it.

## Phase 1, step 1: CRM foundation

Migration `033_crm_foundation.sql` is additive. It enriches the existing
`customers` table and adds `customer_sites`, `customer_contacts`, `contracts`,
`contract_sites`, `services`, and `contract_services`. Every new relation uses
tenant-aware composite foreign keys, explicit status/date/value checks, indexes,
and forced RLS. Existing customers and sites remain valid and are not reassigned
to one another because the pre-existing schema contains no reliable relationship
to infer. Existing non-empty `customers.email` values are copied idempotently to
one primary `customer_contacts` row; names remain null because they are not
available in the legacy data.

The migration adds internal CRM read/write permissions only. It deliberately does
not add customer portal identities, external principals, portal scopes, report
sharing, or customer-facing API behavior. Those require a separate authorization
and portal migration after the customer-to-site model is exposed through APIs.

Roll out with the normal migration runner (`npm run migrate`) against a restored
staging copy first. Verify the backfill count, inspect constraint/RLS failures,
and monitor lock duration. The migration is append-only and must not be edited
after release; rollback requires a separately reviewed forward migration or a
database restore.

## Phase 1, step 2: object security hub

Migration `038_object_security_hub.sql` is additive. It keeps `sites` as the
canonical object record and adds tenant/RLS-protected buildings, areas and
zones, explainable hazard assessments with a persisted likelihood x impact
score, and versioned site instructions with optional employee
acknowledgements. All relationships use composite tenant-aware foreign keys.
The object-context endpoint exposes these records alongside existing customer,
contract and watchbook links, as well as existing site-linked employee
assignments, active/upcoming duty shifts, patrol route plans and the 20 most
recent site-linked checkpoint scans. These personnel, scheduling and patrol
projections remain permission-scoped; the source records are not duplicated.
Site staffing assignments can be created through the existing employee
assignment API with an audit reason and site-scope authorization. Existing
assignments remain read-only for correction/removal because no safe update or
rollback API exists. Site-scoped writers cannot alter the employee's
tenant-wide primary-assignment state. Scheduling and patrol projections remain
read-only.
Patrol access requires `patrols:read` for the requested site.
Employee names in patrol assignments and scans additionally require
`employees:read`; missing patrol access returns `null`, distinct from an
authorized empty result.

Existing key inventory, the last 20 key movements, key bundles and DMS
document/version metadata are also projected from their owning tables. Each
projection checks its own site-scoped permission independently; employee names
in key movement history require `employees:read`. DMS results omit customer
documents unless `customer_documents:read` is granted. Existing DMS upload and
download routes remain the only file-storage flows. Individual key issue and
return actions use the existing idempotent, audited key endpoints and are
limited to employees assigned to the object in the UI. No key or document
records are copied into object-specific tables.

Site-linked alarms and incidents, active-customer follow-up tasks and the
latest maintenance-category watchbook entries are projected with their
independent read permissions. Task creation/completion reuses the audited
customer-task endpoints; maintenance entry creation reuses the existing
idempotent, site-scoped watchbook endpoint and remains append-only evidence.
The journal now includes the latest revision and category/priority metadata.
These integrations add no schema or parallel workflow.

Object locations and hazard assessments can be edited through site-scoped,
CSRF-protected and audited updates. Location edits validate same-site parents
and reject hierarchy cycles; hazard edits validate same-site references and
the due/review date relationship. The existing tables and generated risk score
are sufficient, so these write flows require no migration.

Current or future site-assigned employees' qualifications and their computed
validity state are exposed only when both employee and qualification read
permissions allow it. Site handovers show existing protocol status and
participant confirmation counts under `handover:read`; event and confirmation
history remain in the dedicated handover module. No migration or secondary
record store was needed.

Object reports link to the existing audited report-export UI with the current
site preselected. That module retains its existing site authorization, date
filters, report types and CSV/PDF generation; no duplicate report store or
export endpoint was added.

Remaining gaps include any maintenance lifecycle beyond recording immutable
watchbook evidence.
Offline evidence and conflict handling remain governed by the existing sync
receipts; this migration introduces no simulated evidence or second workflow.

## Enterprise CRM cockpit

Migration 053 is additive: it adds `customer_tasks.priority` with a `normal`
default and check constraint, list/deadline/task/history indexes, and the
`customer_tasks:read`/`customer_tasks:write` permissions with role grants.
Existing customers, contacts, contracts, tasks, documents and history rows are
not rewritten. The cockpit reads those existing tables directly; reminders are
derived from live contract terms and deduplicated by `contractId:code`, so no
duplicate reminder table or parallel record store is introduced.

## Enterprise key management cockpit

Migration 054 is additive. It extends `keys` with serial/manufacturer/location,
responsible employee and due-date columns, widens the key-type, status and
movement check constraints, and replaces only the obsolete holder/status
equivalence constraint with `keys_single_holder_check`. Existing key and bundle
rows keep their IDs and histories. New tenant-scoped, RLS-protected tables store
issue/return receipts (`key_receipts`), loss reports with optional incident and
DMS linkage (`key_loss_reports`), HMAC-only QR references (`key_qr_tokens`),
inventory checks and items, and deduplicated reminder state
(`key_reminder_state`). Composite foreign keys include `tenant_id`; the
append-only movement triggers from earlier migrations remain in force.

Indexes cover tenant + due date/status, label, holder, responsible employee,
receipts, loss reports, QR expiry, inventory and reminder lookups. The migration
adds `keys:create`, `keys:update`, `keys:export`, `keys:view_history`,
`keys:qr:read`, `keys:report_loss`, `keys:inventory:read`,
`keys:inventory:write`, `keys:reminder:write`, `keys:bundle_history_read` and
`keys:bundle_deactivate` with admin/operator/superadmin grants and read-only
viewer grants. Existing `keys:*` codes are unchanged. `key_reminder_state.days`
permits `-1` (overdue) plus the configurable `0`, `1`, `3` and `7` day offsets;
`KEY_REMINDER_DAYS` accepts only that supported subset, so configuration can never
write a value rejected by the constraint. `KEY_QR_SECRET` and
`KEY_QR_SECRET_PREVIOUS` are environment-only signing keys; no migration stores
or rotates them. The multiple-token-per-key design already permits old and new
reference hashes to coexist during a rotation, so no schema change is needed.

## Watchbook security hardening

Migration 079 is additive: it inserts the dedicated
`watchbook:integrity:read` permission with tenant grants for `admin` and
`operator`, a system grant for `superadmin` and a site grant for
`watchbook_object_lead`. Viewers intentionally receive no integrity access.
It then verifies the unique constraint on
`watchbook_revisions (tenant_id, entry_id, revision_no)` already introduced by
migration 015: a missing constraint is recreated only when no duplicates exist.
Historical duplicates are never deleted or merged silently; the migration
raises an explicit error so they can be investigated and resolved deliberately.

## Watchbook operative workspace

Migration 080 is additive and creates only the two new watchbook-specific
tables `watchbook_incident_links` and `watchbook_handover_sections`; measures,
incidents and handover records remain the authoritative operational records.
Both tables enable `FORCE ROW LEVEL SECURITY` with a `tenant_isolation` policy,
use composite `(tenant_id, …)` foreign keys with explicit `ON DELETE SET NULL`,
and index the tenant-scoped lookup paths. Handover sections carry a trigger
that rejects `UPDATE` and `DELETE`: corrections are always a new revision.

The migration also adds additive deadline, reminder, escalation and exception
columns to `operations_measures` and `incidents`, extends `sync_receipts` with
the new watchbook actions and keeps all existing values intact. Run the
PostgreSQL integration suite with `POSTGRES_TEST_DATABASE_URL` against a
disposable database before rollout; it verifies RLS, composite foreign keys,
check constraints, the append-only trigger and the accepted sync actions.

## Watchbook intelligence and reporting

Migration 081 is additive and creates only `watchbook_report_templates` and
`watchbook_report_runs`; all key figures are still calculated from the existing
watchbook, measure, incident, handover, shift and audit records. Both tables
enable `FORCE ROW LEVEL SECURITY` with a `tenant_isolation` policy and use
composite `(tenant_id, …)` foreign keys. The migration grants existing
site-scoped read permissions to `watchbook_object_lead` and adds only
accelerating indexes. Report runs store an immutable, already authorized
snapshot; no new permission system is introduced. Migration 082 is also
additive: it only drops the `NOT NULL` constraint from
`watchbook_report_runs.created_by` so the `ON DELETE SET NULL (created_by)`
foreign key from 081 can release deleted users. Reports without a creator stay
inaccessible in site/own scopes. Existing entries, revisions, hashes, roles and
append-only triggers remain unchanged.

`WATCHBOOK_HASH_SECRET` is not stored by any migration. It is environment-only,
mandatory in production/staging and distinct from `MFA_ENCRYPTION_KEY`,
`BACKUP_SECRET_KEY` and the QR signing secrets. In development/test it may be
absent; SHA-256 chains then stay verifiable while HMAC evidence is explicitly
reported as unavailable.

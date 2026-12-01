# Changelog

## Unreleased

- Added migration 079 with the dedicated `watchbook:integrity:read` permission for admin/operator (tenant), superadmin (system) and `watchbook_object_lead` (site), plus a guard for the unique watchbook revision constraint without silently repairing duplicates.
- Centralized watchbook authorization across read/history/integrity/create/correct/close/attach/link/measure actions, including audited denials with reason, permission, scope, site and entry IDs; entries without a site remain inaccessible to site-only scopes.
- Made watchbook integrity reporting grouped and deterministic with explicit `valid|invalid|unverifiable|missing_hash|hmac_unavailable` statuses and no hash, HMAC or secret values in API responses or the UI.
- Made `WATCHBOOK_HASH_SECRET` mandatory in production/staging with strong-random and cross-secret uniqueness validation; local development/test may omit it and then reports `hmac_unavailable`/`authenticated:false` instead of assuming protection.
- Hardened corrections with a transaction, `FOR UPDATE`, in-transaction authorization, optional `expected_revision_no` and `409 WATCHBOOK_REVISION_CONFLICT`; correction reasons are no longer written verbatim to the audit event.
- Hardened offline `watchbook.entry` replays with re-authorization and the `SYNC_RECEIPT_OWNER_MISMATCH` and `SYNC_HASH_MISMATCH` conflict codes, both audited as `watchbook.sync.conflict`.
- Extended the OpenAPI watchbook paths, integrity schemas and reason codes, and updated deployment configuration and operational documentation for the new secret and permission rules.
- Added migration 080 and the operative watchbook workspace: task/incident/deadline views, structured append-only handover sections, reports, escalation levels and exception-based task closure on the existing operational records.
- Added central authorization and fresh in-transaction re-authorization for all operative watchbook mutations, including idempotent offline replays with sync conflict reason codes and audited denials.
- Added a tenant-scoped, lease-guarded watchbook reminder worker with deterministic notification event keys and transaction-local row locks.
- Added permission-gated watchbook navigation and operative panels plus backend, frontend, PostgreSQL and real-browser E2E coverage for the new workspace.
- Documented `WATCHBOOK_REMINDER_INTERVAL_MS` in the environment, production Compose, installer and readiness checklist.
- Added migration 081 and the permission-gated Watchbook Intelligence & Management Center: ten server-side analyses from existing records, narrowest-scope aggregation, explicit incomplete-data states and rule-based security status without invented risk values. Migration 082 makes report-run creators nullable so the existing `ON DELETE SET NULL` foreign key can actually release deleted users; ownerless reports remain inaccessible in site/own scopes.
- Added central report templates and immutable, already-filtered report snapshots with ten report types; PDF uses the existing PDF generator and CSV is UTF-8 BOM encoded with formula-injection hardening.
- Added an Intelligence section to the existing watchbook page with deep links, shared filters, preserved drill-down context and permission-derived area availability, using existing CSS components instead of a new chart library.
- Documented calculation rules and security thresholds and added backend, PostgreSQL/RLS, frontend, OpenAPI and browser coverage for the new reporting center.

## 1.3.0 - Enterprise key management cockpit

- Extended the existing `/keys` module into a server-side cockpit with six real KPIs, expandable secondary metrics and A/B/C actions that deep-link to the concrete key file.
- Added a bounded, tenant-scoped key list with combinable filters, sorting, pagination headers, selection, permission-gated CSV export and status badges.
- Added digital key files with permission-filtered sections, object/site linkage, holders and complete immutable movement history.
- Added guided issue/return flows with employee and site pickers, receipt documents, atomic availability re-checks, return conditions and consistent status resets.
- Added configurable, idempotent return reminders through the existing notification infrastructure and a loss workflow with risk, immediate measures, status and optional incident linkage.
- Added key bundles with membership, issue, partial/full return, deactivation, history, object linkage, safe QR references and inventory checks.
- Added migration 054 with columns, tables, indexes, RLS policies, `keys:*` role grants and widened CHECK constraints; existing keys, bundles and history rows are unchanged.
- Extended backend, frontend, PostgreSQL integration and real-browser E2E coverage, including a restricted viewer account.

## 1.2.0 - Enterprise customer cockpit

- Added a server-side customer list with combinable search/filter/sort/pagination, bounded page sizes and total-count headers.
- Added real KPIs plus A/B/C action buckets derived from risks, contract deadlines, overdue tasks, incidents and master-data gaps.
- Added permission-checked CSV export, atomic bulk archive/status/manager actions and audited reminders from live contract terms.
- Split the customer file into permission-filtered sections with `visible_sections`, dedicated `customer_tasks:*` scopes and safe read-only fallbacks.
- Added task priorities, unique primary-contact handling, object/contract/document linkage improvements and CRM indexes in a non-destructive migration.
- Extended backend, frontend, PostgreSQL integration and real-browser E2E coverage including a restricted viewer account.
- Kept object-file customer linking usable with the paginated customer list by adding a server-side customer search.

## 1.1.0 - Object management finalization and quality tooling

- Added A/B/C priorities from real backend metrics, grouped object navigation and record-level focus/highlighting for sites, employees, DMS, customers and the watchbook, with safe fallbacks for inaccessible or deleted records.
- Added optional `Idempotency-Key` receipts for maintenance-order creation; retries return the stored response, and key/payload mismatches are rejected with `409`.
- Added a repository-wide ESLint script and CI step, fixed the findings, and split the frontend production bundle so the Vite chunk-size warning no longer occurs.
- Added real-browser Desktop/Tablet verification for A/B/C groups, long chronicle lists, loading/empty/error states and viewer permissions.
- Added PostgreSQL integration-suite execution against a migrated test database and fixed the RLS/CRM/watchbook teardown; the DB pool now allows idle exit so Jest workers stop cleanly.
- Fixed the restore-drill role setup for isolated verification databases.
- Updated the Phase 9 quality report to the current verification baseline.

## 1.0.0 - Phase 6 completion

- Added NFC OWKS inventory with lifecycle and tenant-safe assignment to employees, sites and control points.
- Added management reports, TimeScan synchronization, audit/privacy tools and backup procedures.
- Added NSL communication, notification delivery, live telemetry, GPS, incidents and patrol workflows from phases 1-5.
- Added production compose configuration, security audit, release documentation and smoke-load harness.

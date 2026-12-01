# Kundenberichte P5 – Abschlussbericht

## Umfang
P5 erweitert den bestehenden Kundenberichtsbereich zu einem integrierten Reporting-Center mit KPI-Dashboard, geführtem Generator, Vorlagen, Freigaben, Automatisierung, Versandhistorie, Portal und Archiv. Es wurden keine Parallelstrukturen geschaffen; bestehende `customer_report_releases`, Snapshots, Portal- und DMS-Funktionen wurden erweitert.

## Migrationen
- `083_customer_reporting_center.sql`: Vorlagen, Release-Erweiterungen, Statuswerte `sent|archived`, Schedules/Runs/Deliveries, RLS/FORCE-RLS, Indizes, neue Rechte.
- `084_customer_report_schedule_period_default.sql`: Korrektur des ungültigen `period_mode`-Defaults.

## Services und Kernfunktionen
- `backend/src/services/customer-reporting-center.ts`: Berichtstypen A–H, Abschnitts-Allowlist, Vorlagen-Normalisierung/Snapshot, Safe-Release-Allowlist, DST-korrekte Zeitplanung, Idempotenz, Berichtsnummer, Dashboard-KPIs, Delivery-Erfassung.
- `backend/src/services/customer-report-domain.ts`: Nachweisarten inkl. `measures`, `handovers`, `combined`.
- `backend/src/services/pdf.ts`: Vorlagen-Branding/Farben/Logo, Deckblatt, Inhaltsübersicht, abschnittsgesteuerte Ausgabe, Fußzeile mit Version/Seite, Abschnitt „Nachweise und Vorfälle“, keine Hashes/Integritätsdetails.
- `backend/src/routes/customer-reporting-center.ts`: Dashboard, Typen, Vorlagen-CRUD/Duplizieren/Archivieren/Standard/Preview, Generator, Release-Liste/Filter/Pagination, Patch, neue Version, Archivieren, Versand, PDF, Versandhistorie, Archiv, Schedules/Runs/Worker, Auto-Versand nach Freigabe, DMS-Ablage.

## API-Endpunkte (Auszug)
- `/customer-reports/dashboard`, `/customer-reports/types`
- `/customer-reports/templates`, `/templates/:id`, `/duplicate`, `/archive`, `/default`, `/preview`
- `/customer-reports/releases`, `/releases/generate`, `/releases/pdf-preview`, `/releases/:id`, `/patch`, `/new-version`, `/archive`, `/send`, `/pdf`, `/deliveries`
- `/customer-reports/deliveries`, `/customer-reports/archive`
- `/customer-reports/schedules`, `/schedules/:id`, `/run`, `/runs`

## Sicherheit und Datenschutz
- Strikte Trennung intern/kundenrelevant serverseitig über Allowlist (`customerReportSafeRelease`, `customerReportSafeRow`, `customerReportPayloadIsSafe`).
- Portal-API ohne `fingerprint`, `integrity_status`, `data_version` technische Details.
- Kunden-PDF ohne Hashes, Audit-, Berechtigungs- und Integrationsdetails.
- Freigabe-Workflow mit Vier-Augen-Prinzip, unveränderliche Snapshots, getrennte Rechte.
- Mandanten-, Kunden- und Objektgrenzen in Router, Downloads, Preview und Jobs.

## UI
- `frontend/src/pages/CustomerReports.tsx`: Reporting-Center mit Tabs Übersicht, Alle Berichte, Bericht erstellen, Berichtsvorlagen, Automatisierte Berichte, Versandhistorie, Kundenfreigaben, Kundenportal, Archiv, Portalzugriff.
- `frontend/src/styles/customer-reports.css`: 5-Schritt-Generator, Vorlagen, Warnungen, responsive Breakpoints.

## Tests und Ergebnisse
- Lint: `npm run lint` grün.
- Typecheck: `npm run typecheck` grün (Backend und Frontend).
- Build: `npm run build` grün.
- Backend gezielt: `customer-reporting-center`, `customer-report-domain`, `openapi-coverage` = 4 Suites, 272 Tests grün.
- Frontend: 24 Testdateien, 324 Tests grün.
- E2E: `e2e/customer-reports.spec.ts` = 1 Test grün.
- Backend Gesamtlauf: 100 von 101 Suiten grün; zwei DB-Integrationssuiten (`nfc-lifecycle.integration`, `keys-rls.integration`) sind bei parallelem Gesamtlauf flaky, isoliert grün (24 Tests).

## Einschränkungen und offene Punkte
- Automatischer E-Mail-Versand erfordert konfiguriertes SMTP; Fehler werden in der Versandhistorie dokumentiert.
- Logos nur als begrenzte PNG-Data-URL (≤ 300 KB).
- Portal zeigt `approved` und `sent`, nicht `archived`.
- Flaky DB-Integrationstests bei paralleler Ausführung sollten bei Bedarf weiter stabilisiert werden.

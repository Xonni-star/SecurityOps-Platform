# Reporting Intelligence & Management Center — Implementierungsdokumentation

Branch: `feature/reporting-intelligence-management-center`  
Verbindliche Basis: `origin/master` / `aa692999b6cdf2b8131d10d1f2eedbd5cb5131e9` (PR #78)  
Stand: 29.11.2026

Dieses Dokument beschreibt die vollständige, eigenständige Umsetzung der P15-Erweiterung des bestehenden Reporting-Zentrums. Alle Aussagen beziehen sich auf echten Code, echte Migrationen und echte Tests. Es gibt keine simulierten Kennzahlen, keine Platzhalterdiagramme, keine erfundenen Historien und keine zweite Datenbank.

---

## 1. Zielsetzung und abgegrenzter Scope

Ziel ist ein Management- und Intelligence-Center innerhalb der bestehenden SecurityOps-Reporting-Fläche. Das bestehende Reporting-Zentrum bleibt der primäre, stabile Vertrag:

- 13 Fachmodule unverändert,
- 27 Dashboard-KPIs unverändert,
- zentraler Filter, Drilldowns, CSV/PDF/XLSX und historische Stichtagslogik unverändert,
- RLS, RBAC, Mandanten-, Objekt- und Fachbereichstrennung unverändert.

Die Erweiterung fügt keine neue Sidebar-Route hinzu. Sie wird über `/reports?ansicht=intelligence` als In-Page-Ansicht erreicht. Der Default-Pfad `/reports` öffnet weiterhin das klassische Zentrum. Unbekannte Werte von `ansicht` werden ignoriert; fremde Query-Parameter wie `ansicht`, `modul`, `von`, `bis` und `bereich` bleiben beim URL-Abgleich erhalten.

Nicht Teil der Umsetzung:

- keine Vereinheitlichung der Legacy-Vertragsfristen (P15.10 bleibt Diagnose/Prüfung),
- keine Änderung an Legacy-Exportpfaden `/api/v1/reports/*`,
- keine Bewegung oder Kopie von Fachdaten in einen Reporting-Store,
- keine Produktivdatenänderung.

---

## 2. Phasenplan und tatsächliche Reihenfolge

| Phase | Inhalt | Status |
|---|---|---|
| 1 | Bestandsaufnahme, Architektur, Entscheidungen | abgeschlossen |
| 2 | Sicherheit, Migration, Datenbasis | abgeschlossen |
| 3 | Management Intelligence, Ampel, KPI-Drilldown | abgeschlossen |
| 4 | Anomalie-Engine, Trends, Prognosen | abgeschlossen |
| 5 | Kunden-/Objektvergleich | abgeschlossen |
| 6 | Berichtsplaner, PDF, Dokumentenbereich | abgeschlossen |
| 7 | Maßnahmen, Data Quality, Fachrolle | abgeschlossen |
| 8 | Frontend, In-Page-Navigation, A11y | abgeschlossen |
| 9 | QS: Unit, Security, RLS-Integration, E2E, Regression | abgeschlossen |
| 10 | Dokumentation, Commit, Push, PR | abgeschlossen mit PR |

Vor dem Beginn wurde eine Baseline erfasst: Backend 88 Suites / 894 Tests, Frontend 22 Dateien / 245 Tests, `typecheck`, `lint` und `build` grün.

---

## 3. Modulare Architektur und Dateien

### Backend

- `backend/migrations/075_reporting_intelligence.sql` — additive Migration mit sechs mandantenfähigen Tabellen, Indizes, `FORCE ROW LEVEL SECURITY`, Fachrolle und Rechten.
- `backend/src/services/reporting-intelligence.ts` — zentrale Fachlogik: Ampel, Schwellenwerte, Erkennung, Trends, Benchmark, Qualitätsprüfung, Maßnahmen, Pläne, Läufe, Jobs, PDF-Erzeugung.
- `backend/src/routes/reporting-intelligence.ts` — abgesicherte REST-Endpunkte mit RBAC, CSRF, Zod-Validierung und Audit.
- `backend/src/app.ts` — Registrierung des Routers vor `phase5Router` und `GET /reports/:kind`.
- `backend/src/server.ts` — periodische Hintergrundjobs mit `worker-lease`.
- `backend/src/openapi.ts` — vollständige Pfadbeschreibung, 27 statt 26 KPIs, Merkmal `ungeklaert`.
- Die bestehende CI-Integrationsregex `(rls|...)\.integration\.test\.ts` erfasst die neue Zwei-Mandanten-Suite bereits; der Test setzt `DATABASE_URL` selbst auf `POSTGRES_TEST_DATABASE_URL`. Die Workflowdatei musste daher nicht geändert werden.

### Frontend

- `frontend/src/pages/Reports.tsx` — alleiniger Orchestrator für State, Refs, Effects und Handler beider Ansichten.
- `frontend/src/components/reporting/state.ts` — URL-Vertrag mit `readReportingView()` und `reportingViewUrl()`.
- `frontend/src/components/reporting/intelligence-types.ts` — reine API-Vertragstypen.
- `frontend/src/components/reporting/intelligence-parts.tsx` — reusable, präsentationale Komponenten ohne eigenen Fetch-State.
- `frontend/src/styles/operative.css` — ergänzte responsive Regeln für Tabs und schmale Viewports.

Bestehende DOM-Struktur, IDs, deutsche Strings, `.ops-*-Klassen` und URL-Verhalten des Centers bleiben erhalten.

---

## 4. Datenmodell und Migration

Migration `075` ergänzt ausschließlich neue Tabellen:

| Tabelle | Zweck | Besonderheit |
|---|---|---|
| `reporting_intelligence_thresholds` | Schwellenwertregeln je Mandant | partielle Unique-Regel pro KPI/Modus/Operator, `enabled` |
| `reporting_intelligence_anomalies` | erkannte Abweichungen | `source_key` macht Erkennung idempotent |
| `reporting_data_quality_findings` | Datenqualitätsbefunde | `source_key` pro Prüfung/Entität |
| `reporting_schedules` | Berichtspläne | `created_by`, `created_session_id`, Empfänger, Objektbezug |
| `reporting_schedule_runs` | Ausführungshistorie | `idempotency_key`, Status, Versuche, Fehler, Retry, Dokument, Hash |
| `reporting_job_runs` | Hintergrundjobhistorie | Jobtyp, Jobkey, Status, Gestartet/Beendet, Fehler |

Alle Tabellen besitzen:

- `tenant_id` mit zusammengesetztem Fremdschlüssel,
- `ENABLE ROW LEVEL SECURITY` und `FORCE ROW LEVEL SECURITY`,
- Richtlinie `tenant_isolation` über `app.tenant_id`,
- Indizes für Mandant, Status, Zeitraum, KPI und Idempotenz.

Es wurden keine Views, kein Reporting-Store und keine zweite Datenbank eingeführt. Kennzahlen werden weiterhin zur Laufzeit aus `reportingQuery()` und `reportingDashboard()` abgeleitet.

---

## 5. Berechtigungen, RLS und Fachrollen

Neue Rechte:

- `reporting_intelligence:read`
- `reporting_intelligence:write`

Neue echte Datenbankrolle:

- `reporting_manager`: erbt die Leserechte der Betrachterrolle und erhält Intelligence-Schreibrechte.

Scope-Matrix bleibt restriktiv:

- `customers`, `worktime`, `audit`: nur `tenant`/`system`,
- alle übrigen Module: `tenant`/`site`/`system`,
- `own` bleibt für alle 13 Module `false`,
- `customer_documents:read` bleibt nur tenant-/systemweit mit `n.customer_id IS NULL`.

Jeder Intelligence-Endpunkt verlangt zusätzlich zu `reports:read` das Intelligence-Leserecht. Mutationen verlangen zusätzlich das Schreibrecht und einen gültigen CSRF-Token. Rechte werden pro Request live aus `sessions`, `users`, `role_permissions`, `user_sites`, Rolle und `is_system_admin` geladen; ein veralteter Browser-Cache `securityops_user` ist daher kein Zugriffsvektor.

Objektbezogene Aktionen prüfen doppelt:

1. `assertSiteAccess()` gegen den berechtigten Objekt-Scope des Benutzers,
2. `assertTenantSite()` gegen die Objekte des eigenen Mandanten.

Damit werden fremde Objekt-IDs mit 400 statt eines Datenbankfehlers abgewiesen.

---

## 6. Management-Ampel (P15.1, P15.3)

`GET /reports/intelligence/management` kombiniert:

- echte KPI-Werte aus `reportingDashboard()`,
- den Vorperiodenvergleich,
- konfigurierte Schwellenwerte,
- offene Anomalien.

Daraus entstehen ausschließlich `green`, `amber` oder `red` je KPI und eine Gesamtbewertung inklusive `keine_daten`. Jede Bewertung trägt nachvollziehbare `reasons`. Es gibt keine fest verdrahteten Ampelwerte.

Die UI zeigt Gesamtstufe, Rot/Gelb/Grün-Anzahl, Zeitraum, Stichtag, Zeitzonenhinweis und je Kennzahl einen Drilldown mit identischem Filterkontext zurück ins Reporting-Zentrum. Die KPI-Anzahl des Dashboards beträgt 27: Die 26 bestehenden Kennzahlen bleiben erhalten, P15 ergänzt ausschließlich `schluessel_ungeklaert` aus der echten Schlüsselhistorie.

---

## 7. Anomalie-Engine (P15.4)

Schwellenwertregeln besitzen:

- `mode: absolute|change`,
- `operator: gt|lt`,
- `threshold` als positive Zahl,
- `severity: info|warning|critical`,
- `enabled`.

`POST /reports/intelligence/anomalies/detect` bewertet echte KPI-Werte und speichert Treffer mit `source_key = anomaly:<threshold_id>:<from>:<to>`. Wiederholte Erkennung aktualisiert denselben Datensatz (`ON CONFLICT ... DO UPDATE`), statt Duplikate zu erzeugen. Aufgelöste Anomalien werden bei erneutem Auftreten bewusst wieder geöffnet.

Statuswechsel (`acknowledged`, `resolved`) sind nur für erreichbare Mandanten-/Objektdatensätze möglich und werden auditiert (`reporting.anomaly.status_changed`).

---

## 8. Trends und Prognosen (P15.4)

`GET /reports/intelligence/trends` nutzt echte Tagesaggregate aus `reportingQuery()`. Die Prognose ist eine lineare Regression über die vorhandenen Kalendertage:

- mindestens 7 Datenpunkte: 7 Prognosepunkte mit 95%-Streuband,
- weniger als 7 Datenpunkte: `forecast: []` plus explizite Nachricht,
- keine Erfindung fehlender Tage, keine geglätteten Ersatzwerte.

Die UI kennzeichnet Prognosewerte optisch und textlich als statistische Erwartung, nicht als Zusage.

Ein DST-Fehler in `localWallToUtc()` wurde behoben: Der Versatz wird gegen eine feste Wandzeit berechnet. Beispiel `Europe/Berlin`, 08:30:

- Sommer: `2026-07-15T06:30:00.000Z`,
- Winter: `2026-01-15T07:30:00.000Z`.

---

## 9. Kunden- und Objektvergleich (P15.5)

`GET /reports/intelligence/benchmark` gruppiert dasselbe berechtigte `reportingQuery()`-Aggregat nach `site_id` oder `customer_id` und nutzt `siteText` bzw. `customerText` für die Beschriftung.

Ausgegeben werden Rang, Wert, Anteil, Mittelwert, Median, prozentuale Abweichung und ein `drilldown`. Der Drilldown enthält dieselben Filter plus `site_id`/`customer_id` und öffnet das bestehende Modul im Center. Vergleichswerte bleiben auf den eigenen Mandanten und den berechtigten Objekt-Scope begrenzt.

---

## 10. Berichtsplaner, PDF und Dokumentenbereich (P15.6)

`POST /reports/intelligence/schedules` speichert:

- echte Modulslugs, Format `pdf`,
- Frequenz `daily|weekly|monthly` mit Stunde, Minute, Zeitzone, Wochentag oder Kalendertag,
- den vollständig validierten Filterkontext,
- Empfänger aus dem eigenen Mandanten,
- optionales Objekt,
- `created_by` und `created_session_id` aus dem Anlage-Request.

`POST /reports/intelligence/schedules/:id/run` erzeugt einen Lauf mit Idempotency-Key. Der Lauf generiert serverseitig ein echtes PDF aus `pdfReportLines()` mit KPIs, Verläufen, Anomalien und Maßnahmen. Das PDF wird über den DMS-Adapter geprüft, gespeichert und als freigegebenes Dokument vom Typ `reporting_intelligence` abgelegt. Der Lauf speichert `document_id`, `file_sha256`, `size_bytes`, Status und Zeitpunkte.

Wiederholung mit gleichem Schlüssel liefert denselben Lauf (`reused: true`). Der Dokumentenbereich verlinkt `/dms?bereich=berichte&document=<id>`; DMS-Read- und Freigabeprüfungen bleiben voll wirksam.

---

## 11. Maßnahmen und Datenqualität (P15.7, P15.8)

`POST /reports/intelligence/quality/scan` prüft echte Fachdaten und speichert Befunde idempotent pro Prüfschlüssel und Entität. Statuswechsel werden auditiert (`reporting.quality.status_changed`).

`POST /reports/intelligence/measures` erlaubt Maßnahmen ausschließlich mit existierender, mandantzugehöriger Quelle vom Typ `reporting_anomaly` oder `reporting_quality`. Die Maßnahme speichert `source_type`, `source_id`, optional `source_key`, `document_id`, `affected_employee_ids` und Status. Unbekannte Quellen liefern 404, fremde Objekte 400. Zusätzlich wird `operations_measures:write` geprüft.

---

## 12. Hintergrundjobs, Lease und Retry (P15.12)

Periodische Arbeit läuft in `backend/src/server.ts` über `setInterval()` mit `timer.unref()`. Jeder Tick nutzt `tryAcquireWorkerLease()` auf `worker_leases`; Doppelausführung wird damit verhindert.

Jobs:

- `anomaly_detection`,
- `data_quality_scan`,
- `schedule_dispatch`.

`reporting_job_runs` protokolliert Jobtyp, Jobkey, Status, Versuche, Start, Ende und Fehlertext. `reporting_schedule_runs` protokolliert zusätzlich Idempotency-Key, Zeitraum, Retry-Zeitpunkt, Dokument, Hash und Größe. Fehlgeschlagene Läufe erhalten `next_retry_at` bis zur maximalen Versuchszahl. Die Ausführung hängt nicht von einem offenen Browserfenster ab.

---

## 13. Frontend-Navigation, Deep-Links und Zustände

- `readReportingView()` liest `ansicht=intelligence`; alles andere ist `center`.
- `reportingViewUrl()` verändert nur `ansicht` und lässt alle übrigen Parameter unangetastet.
- `syncUrl()` schreibt weiterhin deutsche Parameternamen (`von`, `bis`, `modul`, `seite`, `groesse`), während `queryString()` intern snake_case an die API sendet. Beide Verträge bleiben bewusst getrennt.
- Die Ampel und der Vergleich übernehmen KPI-Drilldowns in das Center, ohne den Filter zu verlieren.
- Neue Panels besitzen eigene IDs (`#intelligence-ampel`, `#intelligence-trends`, `#intelligence-benchmark`, `#intelligence-thresholds`, `#intelligence-anomalies`, `#intelligence-quality`, `#intelligence-measures`, `#intelligence-schedules`, `#intelligence-documents`, `#intelligence-jobs`).
- Lade-, Leer- und Fehlerzustände nutzen dieselben Common-Komponenten wie das Center. Es gibt keine lokalen Ersatzvalues bei API-Fehlern.

---

## 14. UX, Barrierefreiheit und responsive Prüfung

- Semantische `Section`-Überschriften, Tabellen mit `caption`, Status-Badges und fokussierbare Buttons.
- Der Ansichtswechsel ist eine `nav` mit `aria-label="Reporting-Ansichten"` und `aria-current`.
- Drilldown-Fokus wird auf die Detailüberschrift gesetzt; `prefers-reduced-motion` wird respektiert.
- Formulare sind beschriftet, Validierung läuft zusätzlich serverseitig.
- Response-Kompensation bis 390 px: Tabs bleiben innerhalb der Breite scrollbar, Tabellen werden zu Karten, Grid-Spalten fallen auf eine Spalte zurück.
- E2E-Szenario 14 prüft Desktop (1440), Tablet (768) und Smartphone (390) inklusive `scrollWidth`-Grenze und leerer Browser-Konsole.

---

## 15. Legacy-Prüfung und Rückwärtskompatibilität

- Legacy-Verträge bleiben getrennt: 90 Tage und `open,escalated` gegenüber Center 30 Tage und `open,acknowledged,escalated`.
- Das Legacy-Verhalten ist nicht vereinheitlicht und wird nicht als erledigt ausgegeben.
- Bestehende Exporte liefern weiterhin `x-report-row-count` und `x-report-truncated`; das Audit-Event `reporting.center.exported` bleibt unverändert.
- P15.10 bleibt eine Diagnose/Prüfung. E2E-Szenario 13 prüft, dass 13 Module, unbekannte `ansicht`-Werte und CSV/PDF/XLSX weiterhin funktionieren.

---

## 16. Auditierung sicherheitsrelevanter Aktionen

Neue Events:

- `reporting.threshold.upserted`, `reporting.threshold.updated`
- `reporting.anomaly.detected`, `reporting.anomaly.status_changed`
- `reporting.quality.scanned`, `reporting.quality.status_changed`
- `reporting.measure.created_from_source`
- `reporting.schedule.created`, `reporting.schedule.updated`, `reporting.schedule.deleted`, `reporting.schedule.run_requested`

Alle Events enthalten mandantenbezogene Entity-IDs und die relevanten Filter-, Status- oder Quelldaten. Die Audit-Tabelle selbst bleibt unverändert und RLS-geschützt.

---

## 17. Testmatrix und Ergebnisse

### Befehle

```bash
POSTGRES_TEST_DATABASE_URL='postgres://securityops:securityops@localhost:5432/securityops_qa_test' \
  npm test -w backend -- --runInBand
npm test -w frontend -- --run
npm run typecheck
npm run lint
npm run build
DATABASE_URL='postgres://securityops:securityops@localhost:5432/securityops_qa_test' \
POSTGRES_TEST_DATABASE_URL='postgres://securityops:securityops@localhost:5432/securityops_qa_test' \
  npm test -w backend -- --runInBand tests/reporting-intelligence-rls.integration.test.ts
npx playwright test e2e/reporting-intelligence.spec.ts
```

### Ergebnisse

| Prüfung | Ergebnis |
|---|---|
| Backend-Suite | 91 Suites / 912 Tests grün |
| Frontend-Suite | 23 Dateien / 252 Tests grün |
| Typecheck | grün (Backend und Frontend) |
| Lint | grün |
| Production Build | grün; bekannter Hinweis: Chunk > 500 kB (bereits in Baseline vorhanden) |
| RLS-Integration | 4 Tests grün |
| E2E Intelligence | 14 Szenarien grün |

Neue Backend-Tests:

- `backend/tests/reporting-intelligence.test.ts` — Schedule-Zeitbereiche inklusive DST, Regeln, Ampel, Trends, Benchmark.
- `backend/tests/reporting-intelligence-routes.test.ts` — 401/403/400, CSRF, Module, Mandantenkontext, Site-Scope, Validierung.
- `backend/tests/reporting-intelligence-rls.integration.test.ts` — Zwei-Mandanten-Trennung, Idempotenz, echtes PDF im DMS, Jobhistorie, doppelte Regeln.

Neue Frontend-Tests:

- `frontend/tests/reporting-intelligence.test.tsx` — Deep-Link, echte API-Daten, Schwellenwerte, Statuswechsel, Erkennung, Maßnahme, Plan, Dokumentenlink, Fehler-/Leerzustände, Berechtigung, Center-Rücksprung.

---

## 18. Die 14 E2E-Szenarien im Detail

Die Szenarien liegen in `e2e/reporting-intelligence.spec.ts` und nutzen echte API-Antworten sowie echte Browser-Sessions.

| Nr. | Szenario | Kernprüfung |
|---|---|---|
| 01 | In-Page-Ansicht | Wechsel ohne Filterverlust, Default bleibt Center |
| 02 | Ampel | 27 KPIs, echte Werte, Gründe, UI-Panels |
| 03 | Schwellenwerte | Fachrolle schreibt, Validierung, Upsert, Deaktivierung |
| 04 | Anomalien | Idempotente Erkennung, `source_key`, Status und Notiz |
| 05 | Trends | `<7` Tage leer mit Hinweis, sonst Regression und Streuband |
| 06 | Benchmark | Objekt und Kunde, Drilldown-Parameter, UI-Umschaltung |
| 07 | Berichtsplan | Filterkontext, Empfänger, Session-ID, ungültige Pläne |
| 08 | PDF/DMS | Echtes PDF, SHA-256, Größe, doppelter Lauf, DMS-Metadaten |
| 09 | Läufe/Jobs | Status, Zeiten, Versuche, Fehlerfeld, Jobhistorie |
| 10 | Datenqualität | Echte Prüfung, Befundliste, Statuswechsel |
| 11 | Maßnahmen | Nur existierende Quelle, Verknüpfung, Auflistung |
| 12 | Sicherheit | Viewer ohne Schreibrecht, CSRF, 401, Fremdmandant, Fremdobjekt |
| 13 | Legacy | 13 Module, Exporte mit Headern, unbekannte `ansicht` |
| 14 | UX/A11y | Drei Viewports, alle Panels, keine horizontale Überbreite, keine Konsolenfehler |

E2E-Zugangsdaten werden ausschließlich über Umgebungsvariablen gesetzt (`E2E_EMAIL`, `E2E_PASSWORD`, `E2E_ADMIN_EMAIL`, `E2E_VIEWER_EMAIL`). Es werden keine Produktivdaten verändert.

---

## Abschlussbewertung

P15 ist vollständig umgesetzt: Management-Ampel, Anomalie-Engine, Prognosen, Benchmarking, Berichtsautomatisierung, Maßnahmen, Datenqualität, Fachrolle, Mandantentrennung, Hintergrundjobs und umfassende Tests. Alle bestehenden Reporting-Verträge bleiben intakt. Die Umsetzung folgt dem Grundsatz, dass jede angezeigte Zahl aus echten, berechtigten Fachdaten stammt und jede sicherheitsrelevante Aktion serverseitig geprüft und protokolliert wird.

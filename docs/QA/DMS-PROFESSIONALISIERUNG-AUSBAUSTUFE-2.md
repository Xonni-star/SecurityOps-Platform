# DMS-Ausbaustufe 2 – QA- und Abnahmebericht

Stand: 2026-11-28  
Branch: `feature/dms-professionalization-stage-2`  
Basis: `origin/master` / `9cf1659` (PR #73)  
Ziel: Review-PR gegen `master`, **kein Merge ohne Freigabe**.

## 1. Einordnung

Die Ausbaustufe 2 baut ausschließlich auf dem gemergten PR #73 auf. Bestehende
DOM-, RLS-, Rollen-, Freigabe-, Audit-, Benachrichtigungs- und
Eskalationsmechanismen wurden wiederverwendet, nicht dupliziert. DMS-Aufgaben
nutzen `operations_measures` mit `module='dokument'`; Erinnerungen nutzen
`dms_reminder_state`, `notification_deliveries`, `notification_subscriptions`,
`escalation_rules` und `escalation_log`.

Die additive Migration `backend/migrations/073_dms_stage2.sql` wurde nur lokal
angewendet. Lokale Checksumme und DB-Eintrag stimmen überein:

`4d53d528de14f9edbf0accbbc9cd08c18e4247e517aadfdd08746559a27a7300`

## 2. Implementiert

### Backend

- Zentrale SQL-Pagination in `loadDmsDocuments()` mit `LIMIT/OFFSET`,
  `X-Total-Count`-Äquivalent im JSON (`total`, `pages`, `page_size`),
  stabiler Zweitsortierung über `d.id DESC`, serverseitigen Filtern und
  SQL-Aggregationen. `/dms/documents` bleibt kompatibel als Array;
  `/dms/documents/query` liefert `rows`, `total`, `page`, `pages`,
  `page_size`, `stats`, `filter_options`, `filters`.
- Die Dokumentenliste lädt Fassungen als skalare Unterabfrage. Bei Pagination
  wird die Seite zuerst als ID-Menge in einer Materialized CTE begrenzt; teure
  Fassungs-, Stammdaten- und Namensabfragen laufen nur für gelieferte Zeilen.
- Die Volltextsuche über Titel, Nummer, Beschreibung, Art, Kategorien,
  Fassungen und verknüpfte Stammdaten nutzt eine UNION aus Treffer-IDs statt
  korrelierter Unterabfragen pro Dokument. Dadurch werden Trigram- und
  Fremdschlüsselindizes genutzt.
- Kennzahlen und Filteroptionen werden in einer einzigen SQL-Aggregation
  erzeugt; Filteroptionslisten sind pro_bucket auf 200 Einträge begrenzt und
  nutzen eigene indizierte Teilabfragen.
- Exporte `/dms/documents/export?format=csv|pdf|xlsx` und die
  Stage-2-Berichtsexporte nutzen aktive Filter, `Europe/Berlin`, Audit
  `dms.report.exported` sowie `x-report-row-count`, `x-report-total`,
  `x-report-truncated`. Serverseitige harte Grenze: 5.000 Zeilen.
- Freigabe, Download und Vorschau bleiben an `approved_version_id` gebunden;
  eine neue Fassung entzieht die Freigabe transaktional. Selbstfreigabe ist
  auch für Systemadministratoren verboten.
- Fristenhistorie, Aufgaben, Qualität, Berichte, Archivierung, Löschvorschläge,
  Sperren, Wiederherstellung und Erinnerungen laufen über die zentralen
  Dienste in `backend/src/services/dms-stage2.ts` und
  `backend/src/services/dms-reminders.ts`.
- `archive-stage2` und `restore-stage2` rufen die Basisimplementierung
  `changeDocumentState` auf und erzwingen zusätzlich eine Begründung.
  `PATCH /dms/documents/:id/deadline` nutzt `updateDmsDocument` und schreibt
  Audit und Fristenhistorie in einer Transaktion.
- Erinnerungen/Eskalation verwenden Worker-Lease, idempotente Event-Keys,
  Retry, `delivery_status`, `attempts`, `last_error`, `delivered_at`,
  `acknowledged_at` und `next_action`. Als zugestellt gilt nur
  `notification_deliveries.status='sent'`.
- Alle 20 Stage-2-Endpunkte sind in `backend/src/openapi.ts` dokumentiert.
  `archive-stage2`/`restore-stage2` haben `requestBody.required=true` und
  ein Body-Schema mit `required:['reason']`; die OpenAPI-Coverage-Prüfung
  ist entsprechend erweitert.

### Frontend

- Neue Arbeitsbereiche unter **Dokumente & Auswertungen → Dokumente**:
  `Fristen`, `Aufgaben`, `Berichte`, `Qualität`, `Archiv`; navigation über
  `?bereich=...` in `frontend/src/pages/Dms.tsx`.
- Gemeinsame Typen/Hooks und Workspace-Komponenten in
  `frontend/src/components/dms2/`; additive Styles in `frontend/src/polish.css`.
- Lade-, Leer-, Fehler- und Erfolgszustände, deutsche Beschriftungen,
  responsive Desktop-/Tablet-Layouts, Bestätigungsdialoge und keine toten
  Buttons in den Stage-2-Arbeitsbereichen.

## 3. Automatisiert getestet

| Prüfung | Ergebnis |
|---|---|
| Backend `npm run typecheck` | grün |
| Backend `npm run build` | grün |
| Backend `npm test -- --runInBand` | 72 Suites / 728 Tests grün, 65 skipped |
| Backend `openapi-coverage.test.ts` | 123 Tests grün |
| Frontend `npm run typecheck` | grün |
| Frontend `npm test` | 20 Dateien / 217 Tests grün |
| Frontend `npm run build` | grün |
| Root `npm run lint` | grün |

Backend-Stage-2-Tests: `backend/tests/dms-stage2.test.ts` (23 Tests).  
Frontend-Stage-2-Tests: `frontend/tests/dms-stage2.test.tsx` (11 Tests).  
Negative Tests umfassen fehlende CSRF, unberechtigte Kundendaten,
Mandantengrenze, Selbstfreigabe, Fassungszugriff, ungültige Page-Size,
fehlende Begründung bei Archivierung/Wiederherstellung sowie Sperren.

Hinweis: Frontend `npm test` gibt jsdom-Warnungen
`Not implemented: navigation (except hash changes)` aus; alle Tests bestehen.
Der Hinweis ist bekannt und nicht durch Stage 2 eingeführt.

## 4. Im Browser geprüft

Playwright/E2E gegen die isolierte Fixture, Backend `127.0.0.1:3000`,
Frontend `localhost:5173`:

```
E2E_FIXTURE=isolated ... npx playwright test \
  e2e/customer-reports.spec.ts e2e/reporting-center.spec.ts e2e/dms.spec.ts \
  --reporter=line
```

Ergebnis: **20/20 Tests grün**, davon 17 DMS-Tests (13 Stage-2-Abläufe plus
Upload, Metadaten, Freigabe, Frist, Aufgabe, Zuweisung, Erinnerung,
Eskalation, Bericht, Export, Archivierung, Wiederherstellung, Rollen und
Browser-Navigation der Arbeitsbereiche).

Für den lokalen E2E-Lauf wurden Rate-Limits erhöht
(`API_RATE_LIMIT_MAX=1000`, `LOGIN_RATE_LIMIT_MAX=100`); Produktionsdefaults
bleiben unverändert. Ein manueller Browser-Test außerhalb der automatisierten
Playwright-Läufe wurde nicht durchgeführt.

## 5. Isoliert geprüft – Performance

### 5.1 SQL mit `EXPLAIN (ANALYZE, BUFFERS)`

Temporäre, in einer Transaktion wieder zurückgerollte Datensätze in der
isolierten Testdatenbank: 1.000 / 10.000 / 50.000 Dokumente.

| Messung | 1.000 | 10.000 | 50.000 |
|---|---:|---:|---:|
| `count(*)` aktive Dokumente | 0,401 ms | 2,147 ms | 11,185 ms |
| Seite 25, `ORDER BY created_at DESC,id DESC` | 0,192 ms | 0,170 ms | 0,140 ms |
| Seite 100 bei `OFFSET 20000` | 3,482 ms | 21,583 ms | 71,132 ms |
| Titel-Filter `ILIKE` | 1,150 ms | 6,901 ms | 3,339 ms |

Die erste Seite wird über `dms_documents_stage2_page_idx`
(`tenant_id, created_at DESC, id DESC`, `WHERE document_status='active'`)
als Index Scan bedient; die vorherige `GroupAggregate`-Variante wurde durch
die skalare Fassungsunterabfrage ersetzt.

### 5.2 API mit 50.000 dauerhaft isolierten Dokumenten

Nach der finalen Code-Änderung wurden 50.000 isolierte Dokumente in die
Testdatenbank eingefügt, die API fünfmal pro Variante gemessen und danach
alle 50.000 Testdokumente wieder gelöscht.

| Variante | Median | p95 | Ergebnis |
|---|---:|---:|---|
| `page_size=1`, Seite 1, `q=DMS-LASTTEST` | 433 ms | 461 ms | HTTP 200 |
| `page_size=25`, Seite 1, `q=DMS-LASTTEST` | 439 ms | 465 ms | HTTP 200 |
| `page_size=100`, Seite 1, `q=DMS-LASTTEST` | 486 ms | 501 ms | HTTP 200 |
| `page_size=101` / `1000` | 12 ms | 15 ms | HTTP 400 |
| `page_size=25`, `OFFSET 20000`, `q=DMS-LASTTEST` | 447 ms | 454 ms | HTTP 200 |
| `page_size=100`, `OFFSET 20000`, `q=DMS-LASTTEST` | 495 ms | 525 ms | HTTP 200 |
| Ohne `q`, Seite 1 / `OFFSET 20000` | 266–315 ms | 285–353 ms | HTTP 200 |

Der finale `EXPLAIN (ANALYZE, BUFFERS)` für die paginierte
Treffer-ID-Abfrage mit `q` und `OFFSET 20000` liegt bei **146 ms**
(Planning 23 ms). Die page-size-Grenze liegt serverseitig bei 100.

Relevante Indizes: `dms_documents_stage2_page_idx`,
`dms_documents_stage2_title_trgm_idx`,
`dms_documents_stage2_number_idx`, `dms_documents_stage2_review_idx`,
`dms_documents_stage2_responsible_idx`, `dms_documents_validity_idx`,
`dms_documents_status_approval_idx` sowie die Fremdschlüsselindizes der
verknüpften Stammdaten.

Es gab keine künstlichen Erfolgsmeldungen: Zustellstatus, Berichtsgrenzen,
Freigabe- und Löschvorschlags-Entscheidungen stammen aus echten
Datenbank- bzw. Provider-Ergebnissen.

## 6. Produktion nicht geprüft

- Keine Produktionsmigration, kein Produktionsdatenabgleich, kein Deployment.
- Kein Merge in `master`, kein PR ohne Freigabe.
- Keine Produktionsbenutzer-, Kunden- oder Kundendokumentendaten verwendet.
- Keine (!) vertraulichen Inhalte in Logs; Logs wurden auf request-/status-
  Ebene geprüft.
- Produktionslast, echte Mail-/Push-Provider-Zustellung, echte
  Vier-Augen-Freigaben mit Produktionsrollen und echte
  Aufbewahrungsfristen sind **nicht** geprüft.

## 7. Offene Entscheidungen / Grenzen

- Die Filteroptionslisten sind bewusst auf 200 Einträge pro Gruppe begrenzt;
  bei sehr großen, individuellen Wertemengen werden nicht alle Werte in der
  Dropdown-Auswahl angezeigt. Die Trefferzahl bleibt unverändert korrekt.
- Berichtsexporte sind serverseitig auf 5.000 Zeilen begrenzt und markieren
  abgeschnittene Exporte über `x-report-truncated`. Ein vollständiger Export
  größerer Bestände ist nicht Bestandteil dieser Ausbaustufe.
- Die Löschung bleibt ein Vorschlag mit Vier-Augen-Entscheid; es findet keine
  automatische irreversible Produktivlöschung statt.
- `iptv-android/` ist untracked und wurde nicht verändert.

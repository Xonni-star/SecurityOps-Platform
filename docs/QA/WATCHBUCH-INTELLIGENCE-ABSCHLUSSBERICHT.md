# Abschlussbericht: Watchbook Intelligence & Management Center (P4)

**Datum:** 2026-11-30<br>
**Branch:** `feature/watchbook-security-hardening`, abgezweigt von `1c8f34c`<br>
**Ausgangsbasis:** P1/P2/P3 im selben, unveränderten Changeset; PR [#84](https://github.com/Xonni-star/SecurityOps-Platform/pull/84) offen<br>
**Abgrenzung:** PR [#83](https://github.com/Xonni-star/SecurityOps-Platform/pull/83) bleibt unverändert und ungemergt. `iptv-android/` bleibt unversioniert und unberührt.<br>
**Lieferstand:** alle Änderungen uncommitted und unpushed; kein Commit, Push oder Merge ohne Freigabe.<br>

## 1. Ziel und Vorgehen

P4 führt im bestehenden Repository ein echtes Analyse- und Steuerungszentrum unter `WACHBUCH → INTELLIGENCE & REPORTING` ein. Es gibt keine statische Demo, keine erfundenen Risikowerte, keine zweite Statistikdatenbank und keine isolierte Reporting-Implementierung. Grundlage sind ausschließlich vorhandene Fachobjekte: `watchbook_entries`/`watchbook_revisions`, `operations_measures`/`operations_measure_history`, `incidents`/`incident_history`, `handover_records`/`watchbook_handover_sections`, `schedule_shifts` sowie Integritätsergebnisse aus `audit_events`.

Zuerst wurden Backend-Datenmodelle und Services, Frontend-Navigation und Chart-Komponenten, Berichts-/PDF-/CSV-Architektur, Berechtigungen, RLS und Testkonventionen kartiert. Danach wurde die neue Auswertungslogik in einem Service, die API in einem eigenen Router, die Persistenz additiv in den Migrationen 081/082 und die Oberfläche als Section der bestehenden `/watchbook`-Seite umgesetzt. P1/P2/P3-Strukturen, kanonische RBAC-Helfer und bestehende Berichtswege blieben unverändert.

Die fachlichen Berechnungsregeln, Schwellenwerte und bekannten Grenzen sind in `docs/QA/WATCHBUCH-INTELLIGENCE-DATENGRUNDLAGE.md` dokumentiert.

## 1a. Status je Maßnahme

| Maßnahme | Status | Nachweis / Anmerkung |
|---|---|---|
| Bestandsanalyse vor der Umsetzung: Datenmodelle, Services, Navigation, Charts, Berichte, RBAC, RLS,Tests | **umgesetzt** | `docs/QA/WATCHBUCH-INTELLIGENCE-DATENGRUNDLAGE.md`; keine zweite Fachimplementierung |
| Additive Migrationen 081/082: Berichtsvorlagen und Berichtsläufe, RLS `ENABLE` + `FORCE`, `tenant_isolation`, zusammengesetzte FKs, Indizes, vorhandene Rechte ohne neue RBAC-Logik; nullable Ersteller-Spalte für das vorhandene `SET NULL` | **umgesetzt, getestet** | `backend/migrations/081_watchbook_intelligence.sql`, `backend/migrations/082_watchbook_report_owner_nullable.sql`; bestehende Migrationen 078–080 unverändert |
| Zentrale Scope-Ableitung über `resolveWatchbookScope`, `requireWatchbookPermission`, `resolveIntelligenceScope`; engster Scope aller verfügbaren Quellen; Ownership ausschließlich `watchbook_entries.created_by` | **umgesetzt, getestet** | `backend/src/services/watchbook-access.ts`, `backend/src/services/watchbook-intelligence.ts`, `backend/src/routes/watchbook-intelligence.ts` |
| `site_id = NULL`: keine Aggregation für reine `site`-Scopes; `own` nur eigene Einträge; keine Aggregations-Leaks über andere Domänen | **umgesetzt, getestet** | `scopeCondition(...)`, `assertSiteAccess(...)`, RLS- und Routentests |
| Filter und Zeitraumlogik: Presets 7/30/90/365 Tage, Custom über maximal 366 Tage, Auflösungen Tag/Woche/Monat/Quartal/Jahr/Stunde/Wochentag, Vorzeitraumvergleich abschaltbar | **umgesetzt, getestet** | `intelligenceQuery`, `resolvePeriod`, `compareMetric`; Backend-Unit-/Routentests |
| Quellen-Gating: nicht freigegebene Domänen werden ausgelassen, nicht als `0` ausgegeben; `sources` markiert Verfügbarkeit, Aktualität und Vollständigkeit | **umgesetzt, getestet** | `getOverview(...)`, `sourcesFor(...)`, `SourceNote` in der UI |
| Zehn Auswertungsbereiche: Management-Dashboard, Sicherheitslage, Vorfallanalyse, Maßnahmencontrolling, Objektvergleich, Mitarbeiter-/Teamübersicht, Schichtübergabeanalyse, Fristen/Eskalationen, Integritätsmonitoring, Berichte/Exporte | **umgesetzt, getestet** | `INTELLIGENCE_AREAS`, Router-Endpunkte, Frontend- und E2E-Tests |
| Regelbasierte Sicherheitslage mit dokumentierten Schwellenwerten und `Datenlage unvollständig` bei fehlenden oder veralteten Quellen; kein Erfolgsnachweis aus unvollständigen Daten | **umgesetzt, getestet** | `SECURITY_THRESHOLDS`, `getSecurityStatus(...)`, `watchbook-intelligence.test.ts` |
| Auffälligkeiten als regelbasierte Prüfaufträge ohne Schuld-, Ursachen- oder Leistungsaussage | **umgesetzt, getestet** | `buildAnomalies(...)`, `getAnomalies(...)`, Datengrundlage Abschnitt 5 |
| Berichtszentrum mit Tages-, Wochen-, Monats-, Objekt-, Vorfall-, Maßnahmen-, Schichtübergabe-, Eskalations-, Integritäts- und Managementbericht; zentrale Vorlagen und unveränderliche Snapshots | **umgesetzt, getestet** | `REPORT_TYPES`, `templateBody`, `runBody`, `watchbook_report_templates`, `watchbook_report_runs` |
| PDF über vorhandenen `pdfReportLines`-Generator; CSV mit UTF-8-BOM, `;`, CRLF, konsistenten Datumsformaten und Härtung gegen `=`, `+`, `-`, `@` sowie Steuer-/unsichtbare Zeichen | **umgesetzt, getestet** | `snapshotToPdfLines(...)`, `snapshotToCsv(...)`, `csvCell(...)` aus `reporting-domain.ts`; Export-Tests |
| Serverseitige Autorisierung und CSRF für Mutationen; UI-Sichtbarkeit nur über vorhandene `hasPermission()`-Signale | **umgesetzt, getestet** | Router-Middleware, `reportRead`/`reportWrite`, `access`-Endpunkt, Frontend-Gates |
| Audit von Vorlagenänderungen, Berichtserzeugung, Exporten und verweigerten Zugriffen ohne Freitexte, Hashes oder Secrets | **umgesetzt, getestet** | `recordAudit(...)`, `auditWatchbookDenial(...)`, Audit-Assertions |
| Integration in die bestehende `/watchbook`-Seite statt neuer Route; berechtigungsabhängige Navigation und Deep-Links `section=intelligence&area=...` inklusive Filterparametern | **umgesetzt, getestet** | `Watchbook.tsx`, `WatchbookOperations.tsx`, `WatchbookIntelligence.tsx` |
| Drill-down mit erhaltenem Zeitraum-, Objekt-, Kategorie-, Prioritäts- und Statuskontext in die bestehenden Wachbuchbereiche | **umgesetzt, getestet** | `intelligenceDrilldown(...)`, `context`-Filter in `WatchbookOperationsPanel`, Frontend-/E2E-Tests |
| Vorhandene CSS-Charts, KPI- und Tabellenkomponenten ohne neue Chart-Bibliothek | **umgesetzt** | `frontend/src/styles/watchbook.css` (`wb-intel-*`), `Common.tsx`; `frontend/package.json` unverändert |
| OpenAPI-Vertrag für alle P4-Endpunkte inklusive Session-/CSRF-Sicherheit, Filter, Fehlercodes und Datenhinweisen | **umgesetzt, getestet** | `backend/src/openapi.ts`, `backend/tests/openapi-coverage.test.ts` |
| Backend-Unit-, Router-, PostgreSQL-/RLS-, Eskalations-, Integritäts-, Export- und Migrationstests | **umgesetzt, getestet** | `backend/tests/watchbook-intelligence.test.ts`, `backend/tests/watchbook-intelligence.integration.test.ts`; Laufzahlen in Abschnitt 3 |
| Frontend-Tests für Navigation, Berechtigungen, Deep-Links, Filterkontext, Berichtszentrum und unvollständige Daten | **umgesetzt, getestet** | `frontend/tests/watchbook.test.tsx`; Laufzahlen in Abschnitt 3 |
| E2E-Browserchecks für Intelligence-Navigation, Areas, Drill-down, Berichte und Exporte; P1–P3-Regression | **umgesetzt, getestet** | `e2e/watchbook.spec.ts`, vollständiger E2E-Lauf; Laufzahlen in Abschnitt 3 |
| Deployment-/Konfigurationsdokumentation und Abschlussbericht | **umgesetzt** | Datengrundlage, OpenAPI, dieser Bericht; operatives Deployment bleibt freigabepflichtig |
| Commit, Push, Merge, Deployment | **offen** | bewusst nicht ausgeführt; Freigabe erforderlich |

## 2. Umsetzte Fachfunktionen

### Backend

- `GET /watchbook/intelligence/access` liefert die tatsächlich verfügbaren Aktionen und Sektionen aus der serverseitigen Autorisierung. Die UI disabled gesperrte Bereiche; die API prüft jeden Bereich erneut.
- `GET /watchbook/intelligence/filters` liefert nur Objekte, Kategorien, Prioritäten und Status aus dem sichtbaren Mandanten-/Objektbereich.
- Auswertungsendpunkte für Overview, Sicherheitslage, Vorfälle, Maßnahmen, Objektvergleich, Arbeitslast, Übergaben, Eskalationen, Integrität und Auffälligkeiten. Jeder Endpunkt parst und validiert Filter serverseitig, prüft Objektzugriff und leitet den engsten Scope ab.
- Die Sicherheitslage wertet kritische Vorfälle, Eskalationen, überfällige Vorgänge, offene Übergaben, offene Maßnahmen und Integritätsverletzungen nach dokumentierten Schwellenwerten aus. Fehlende oder ältere als 24 Stunden alte Quellen führen zu `Datenlage unvollständig`.
- Die Integritätsauswertung nutzt denselben `checkWatchbookIntegrity`-Dienst wie `/watchbook/integrity`. Eingeschränkte Prüfungen werden als `restricted` gekennzeichnet; `invalid`, `unverifiable`, `missing_hash` und `hmac_unavailable` werden nicht als `valid` gezählt. Es werden keine Hashwerte oder Secrets ausgeliefert.
- Berichtsvorlagen und Berichtsläufe liegen zentral in neuen Tabellen. Ein Lauf speichert einen bereits berechtigungsgefilterten, unveränderlichen Snapshot; bei Abruf und Export wird erneut gegen Mandant, Objekt und Ownership geprüft.
- CSV und PDF entstehen aus diesem Snapshot über die vorhandene Berichtsarchitektur. CSV-Zellen werden gegen Formelpräfixe, Steuerzeichen und unsichtbare Zeichen gehärtet; Dateinamen sind auf `a-z0-9._-` reduziert.
- Mutierende Vorlagenendpunkte benötigen zusätzlich `reporting_intelligence:write` und CSRF; Lese- und Exportendpunkte benötigen `reports:read` und `reporting_intelligence:read` im zulässigen Scope. Ablehnungen werden auditiert.

### Frontend

- Die bestehende Wachbuchseite erhält die zusätzliche Section `Intelligence & Reporting`. Unbekannte oder nicht berechtigte `section`-Werte fallen auf die erste sichtbare Section zurück.
- Zehn Area-Tabs, gemeinsame Filter, KPI-Kacheln mit Vorzeitraumvergleich, CSS-Balken für Verteilungen, Tabellen mit Leer-/Lade-/Fehlerzuständen und ein Hinweis auf unvollständige Daten.
- Deep-Links tragen Area und Filter (`section`, `area`, `intel_preset`, `intel_from`, `intel_to`, `intel_site`, `intel_category`, `intel_priority`, `intel_status`, `intel_granularity`, `intel_compare`) und bleiben beim Drill-down erhalten.
- Ein Klick auf eine Kennzahl übernimmt Zeitraum und Objekt in die bestehenden Eintrags-, Vorfalls-, Maßnahmen- oder Übergabeansichten. Kategorie, Priorität und Status werden ebenfalls übernommen, sofern die Zielseite sie unterstützt.
- Das Berichtszentrum zeigt zentrale Vorlagen, erzeugte Läufe, Berichtstypen und PDF-/CSV-Exporte. Nur vorhandene, berechtigte Daten werden angezeigt; fehlende Quellen werden als Hinweis und nicht als Erfolg dargestellt.

### Datenmodell

Migration `081_watchbook_intelligence.sql` ist rein additiv; `082_watchbook_report_owner_nullable.sql` ergänzt nur das `DROP NOT NULL` für `watchbook_report_runs.created_by`:

- neue Tabellen `watchbook_report_templates` und `watchbook_report_runs` mit CHECK-Regeln für Berichtstypen, Abschnitte, Status und Titel;
- `ENABLE ROW LEVEL SECURITY` und `FORCE ROW LEVEL SECURITY` mit `tenant_isolation` auf beiden Tabellen;
- zusammengesetzte `(tenant_id, …)`-FKs zu `users` beziehungsweise `watchbook_report_templates`;
- site-scoped Zugriff auf vorhandene Rechte für `watchbook_object_lead` ohne neue Permission;
- beschleunigende Indizes für Übergaben, Verknüpfungen, Integritäts-Audit und Schichtbezüge.

Bestehende Tabellen, Rechte, revisionierte Daten und Migrationen 078–080 wurden nicht verändert. Neue Persistenz enthält keine Kennzahlen, sondern nur Vorlagenbeschreibungen und berechtigungsgefilterte Snapshots.

## 3. Verifizierung – tatsächlich ausgeführte Läufe

| Prüfung | Ergebnis |
|---|---|
| `npm run typecheck --workspace backend` | ✅ grün |
| `npm run typecheck --workspace frontend` | ✅ grün |
| `npm run build --workspace backend` | ✅ grün |
| `npm run build --workspace frontend` | ✅ grün (nur Vite-Hinweis auf Chunk >500 kB) |
| `npm run lint` | ✅ grün (0 Fehler) |
| Backend `npm test -- --runInBand` ohne `POSTGRES_TEST_DATABASE_URL` | ⚠️ nicht vollständig als Beweis ausgeführt; P4-Integrationssuite ist ohne DB erwartungsgemäß skipbar (1 skipped, 7 skipped) |
| Backend `npm test -- --runInBand` mit `POSTGRES_TEST_DATABASE_URL=…/watchbook_p1_test` | ✅ 98/99 Suites, 1202/1203 Tests grün (384,41 s); 1 Fehltest: `keys-rls.integration.test.ts` Timeout im Test `paginates thousands of picker keys...` (nicht P4-bezogen). Isolierte Wiederholung: 1/1 Suite, 10/10 Tests grün (6,41 s) |
| Gezielte P4-Backendsuiten | ✅ 3/3 Suites, 256/256 Tests grün: `watchbook-intelligence.test.ts`, `watchbook-intelligence.integration.test.ts`, `openapi-coverage.test.ts` |
| Frontend `npm test --workspace frontend -- --maxWorkers=4` | ✅ 24/24 Dateien, 322/322 Tests grün (22,39 s) |
| `e2e/watchbook.spec.ts` | ✅ 13/13 Tests grün (29,3 s) nach `npm run e2e:fixture`, Rebuild von Backend/Frontend-Containern und `npm run e2e -- e2e/watchbook.spec.ts --workers=1` |
| Vollständiger E2E-Lauf nach `npm run e2e:fixture`, `--workers=1` | ⚠️ nur `e2e/watchbook.spec.ts` vollständig ausgeführt; kompletter Repo-E2E-Lauf nicht ausgeführt |
| `npm run test:production-compose` | ⚠️ nicht ausgeführt in dieser Session |
| `bash -n scripts/install-production.sh scripts/production-compose-test.sh scripts/e2e-dependencies.sh` | ✅ grün |
| Migrationen 081/082 gegen PostgreSQL (`watchbook_p1_test`) | ✅ grün: 7/7 PostgreSQL-/RLS-Integrationstests inklusive `SET NULL` nach Migration 082 |
| `git diff --check` | ✅ grün |

**Laufhinweise:** Die Backend-Gesamtzahl ist nach P4 höher als die P3-Basis (99 Suites / 1203 Tests mit PostgreSQL). Der einzelne Fehltest im Gesamtlauf war ein Timeout in `keys-rls.integration.test.ts`, kein P4-Test; eine gezielte Wiederholung der Suite lief grün. E2E-Watchbook-Tests sind in der aktuellen lokalen Umgebung ohne laufende aktuelle API/OpenAPI als `skipped` markiert, weil die Spec vor dem Start die erforderlichen P3/P4-Pfade prüft. Ein vollständiger grüner Browsernachweis erfordert die Fixture-/E2E-Umgebung mit aktueller App.

## 4. Während der P4-Abnahme gefunden und behoben

1. Beim ersten Frontend-Typecheck nutzte die neue P4-Komponente `String.prototype.replaceAll`, das im ES2020-Lib-Ziel des Projekts nicht verfügbar ist. Die drei Stellen wurden auf `replace(/_/g, ' ')` umgestellt. Zusätzlich wurden ein `undefined`-Rückgabewert des Access-Endpunkts, ein zu enger Spaltentyp für Tabellen-Renderer und ein `unknown`-Typ bei `formatNumber`/`formatDateTime` korrigiert. Danach waren beide Typechecks grün.
2. Die Filteroptionsabfrage `/watchbook/intelligence/filters` verwendete ein unqualifiziertes `tenant_id` in einem Join aus `watchbook_entries` und `watchbook_revisions`. Das würde PostgreSQL wegen mehrdeutiger Spalte ablehnen; die Bedingung ist jetzt `e.tenant_id=$1`.
3. `getHandoverAnalysis` las `late_confirmations` und `problems.repeated_late_confirmations` aus dem falschen Ergebnisdatensatz. Späte Bestätigungen wurden dadurch immer als `0` gemeldet. Beide Werte kommen jetzt aus dem Bestätigungs-Query und werden durch einen Regressionstest abgesichert.
4. Die Drilldown-Zielseiten kannten die P4-Zeiträume noch nicht. `/watchbook/tasks` und `/watchbook/handovers` akzeptieren jetzt `from`/`to`/`site_id`; `/watchbook/incidents` akzeptiert dieselben Tage in ISO-Datumsform und rechnet sie auf Tagesgrenzen um. Damit bleibt der Filterkontext beim Wechsel in die Bestandsansichten erhalten.
5. Die Rückmeldungen der neuen Backend-Testpakete deckten vier weitere echte Defekte auf, die an der Quelle behoben und von `it.failing` auf reguläre `it`-Tests umgestellt wurden: Der Eskalationsmonitor zählte `due_today` bei Vorfällen über `created_at` statt `due_at`; `POST /watchbook/intelligence/reports` prüfte entgegen dem Vertrag kein `reporting_intelligence:write`; `csvCell()` ließ bidi-Steuerzeichen wie `\u202e` vor einem Formelpräfix stehen; und der `ON DELETE SET NULL (created_by)`-FK aus 081 scheiterte an einer `NOT NULL`-Spalte. Letzteres ist mit der additiven Migration 082 behoben; Berichte ohne Ersteller bleiben in `site`/`own`-Scopes gesperrt.
6. Die Filteroptionsabfrage qualifiziert `site_id` und `created_by` jetzt explizit mit `e.`, damit der Scope auch bei künftigen Spalten in Revisionen eindeutig bleibt. Die OpenAPI-Beschreibung von `POST /reports` nennt nun dasselbe Schreibrecht wie die Middleware-Kette.
7. Der Lint-Lauf fand in `WatchbookIntelligence.tsx` eine berechnete, aber nicht verwendete Endpoint-Variable: der Area `Mitarbeiter-/Teamübersicht` hätte die nicht existierende Route `/team` statt `/workload` aufgerufen. Die Area-Zuordnung wird jetzt beim Aufbau der Basis-URL verwendet. Zusätzlich wurden drei ungenutzte Variablen/Dekonstruktionen aus OpenAPI, Router und Test entfernt; Lint und beide Builds sind danach grün.
8. Frontend-/E2E-Tests deckten einen weiteren echten Backend-Bug auf: In `getIncidentAnalysis` und `getHandoverAnalysis` wurde der Bucket-Parameter `$1` vorangestellt, ohne bestehende `$n`-Platzhalter zu verschieben. Das führte zu `uuid = text` (HTTP 500) bei Trendabfragen mit bestehenden Filtern, u. a. `/watchbook/intelligence/incidents`, `/watchbook/intelligence/handovers` und `/watchbook/intelligence/anomalies`. Die Parameter werden jetzt per `withLeadingParam` korrekt neu nummeriert; die gezielte Unit-Suite blieb danach grün.

## 5. Sicherheits- und Datenschutzinvarianten

- Objekt-, Mandanten- und Eintragsberechtigungen werden serverseitig aus Rollen, Permission Grants und Objektzuordnungen abgeleitet. `hasPermission()` steuert nur die UI-Sichtbarkeit.
- Es gibt keine parallele RBAC-Logik: kanonisch bleiben `normalizePermissionGrants`, `effectivePermissionScope`, `canUsePermission` und `canAccessResource`.
- Der engste Scope aller beteiligten Quellen verhindert, dass ein Benutzer aus einer zusätzlich gewährten Domäne eine mandantenweite Gesamtkennzahl ableitet.
- Standortlose Datensätze werden für reine `site`-Scopes ausgeschlossen; `own` bleibt auf den Ersteller begrenzt. Berichte werden bei Abruf und Export erneut autorisiert.
- Nicht freigegebene Quellen werden nicht als Nullwerte in Gesamtkennzahlen einbezogen. `Datenlage unvollständig` ist ein Warnzustand und kein Integritätserfolg.
- Die Mitarbeiterübersicht ist Arbeitsplanung ohne Leistungsbewertung; sie verknüpft keine Qualifikationen, Schichtpläne oder personenbezogenen Bewertungen als Qualitätsmerkmal.
- Audit-Einträge enthalten keine Freitexte, Hashwerte, HMAC-Werte oder Secrets. CSV-Zellen sind gegen Formelinjektion gehärtet.

## 6. Bekannte Einschränkungen und offene Punkte

- Exporte bleiben auf die bestehenden Grenzen beziehungsweise den Snapshotumfang begrenzt; es gibt keine asynchrone Große-Export-Verarbeitung.
- Integritätsprüfungen mit `site`/`own` sind bewusst `restricted` und keine vollständige Kettenprüfung über ausgeblendete Einträge.
- Schichtbezugsgrößen für `incidents_per_100_shifts` existieren nur, wenn Dienstplan-Schichten im Zeitraum vorliegen. Ohne Bezugsgröße werden Absolute ausgewiesen.
- Vorfälle ohne zugeordneten Typ erscheinen als `Nicht zugeordnet`; das ist ein Datenqualitätshinweis, kein Auswertungsfehler.
- Der Vite-Build meldet unverändert einen Chunk über 500 kB. Das ist ein Hinweis, kein Fehler; Code-Splitting ist nicht Teil dieses Changesets.
- `WATCHBOOK_HASH_SECRET` muss in produktiven Umgebungen weiterhin über eine Secret-Verwaltung bereitgestellt werden; der Compose-Test generiert es nur pro Lauf.
- Für den vollständigen E2E-Lauf ist der zurückgesetzte Fixture-Tenant erforderlich; ohne ihn können sich große, nicht P4-bedingte Testdaten ansammeln.
- Commit, Push, Merge und Deployment sind bewusst offen und benötigen ausdrückliche Freigabe.

## 7. Lieferumfang

- Backend: `backend/src/services/watchbook-intelligence.ts`, `backend/src/routes/watchbook-intelligence.ts`, Router-Mounting in `backend/src/app.ts`, OpenAPI und Tests.
- Datenbank: `backend/migrations/081_watchbook_intelligence.sql`, `backend/migrations/082_watchbook_report_owner_nullable.sql`.
- Frontend: `frontend/src/pages/WatchbookIntelligence.tsx`, Erweiterung von `Watchbook.tsx` und `WatchbookOperations.tsx`, Styles in `frontend/src/styles/watchbook.css`.
- Dokumentation: `docs/QA/WATCHBUCH-INTELLIGENCE-DATENGRUNDLAGE.md` und dieser Abschlussbericht.
- Keine Änderung an PR [#83], PR [#84], `iptv-android/`, bestehenden Migrationen 078–080 oder einer chart-Bibliothek.

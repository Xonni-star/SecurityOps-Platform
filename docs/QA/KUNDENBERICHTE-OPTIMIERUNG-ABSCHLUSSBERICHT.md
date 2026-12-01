# Kundenberichte-Optimierung – Abschlussbericht (P23)

## 1 Ausgangslage und Ziel

Das Modul `SECURITYOPS → DOKUMENTE & AUSWERTUNGEN → KUNDENBERICHTE` war bereits funktionsfähig, wies aber in der abschließenden Review noch Sicherheits-, Konsistenz- und Qualitätslücken auf. Ziel von P23 war die produktionsreife Absicherung des bestehenden Moduls ohne zweite Datenbank, ohne parallelen Reporting-Store und ohne Änderung an bereits veröffentlichten Migrationen.

Erhalten bleiben Vorschau, Snapshots mit SHA-256, Vier-Augen-Freigabe, Statushistorie, Widerruf, Kundenportal, CSV/PDF/XLSX, Audit, RBAC und Managementübersicht. Die Umsetzung erfolgt auf dem vorhandenen Kundenbericht-Branch `feature/customer-reports-enterprise-professionalization`; PR #80 ist zwischenzeitlich nach `master` gemergt, daher wird P23 als Follow-up-PR desselben Branches dokumentiert.

## 2 Scope und Grenzen

- Bestandsdaten und bereits angewendete Migrationen bleiben unverändert; neue Schemaänderungen erfolgen ausschließlich über Migration `077`.
- Bestehende Snapshot-Version 2 und SHA-256-Semantik bleiben erhalten; es gibt keine stillschweigende Kürzung unvollständiger Snapshots.
- Externe Kundenidentität stammt ausschließlich aus der Datenbank; `customer_id` aus der URL ist nur Filter, nie Berechtigungsnachweis.
- `iptv-android/` ist untracked und wurde nicht gestaget oder verändert.
- Keine Änderung an GitHub-Workflows (fehlender OAuth-Scope), kein `gh`-CLI-Einsatz.

## 3 Änderungen Backend

- `backend/src/routes/customer-report-center.ts`
  - `portalIdentities()` lädt alle aktiven Portalzuordnungen des Benutzers; `portalIdentity()` ist nur noch ein Wrapper und verweigert eine nicht zugeordnete Kunden-ID mit 403 statt auf die erste Identität zurückzufallen.
  - Zeitliche Kundengültigkeit (`started_on`/`ended_on`) wird bei Portalidentität, Linkprüfung und Zuordnungsvergabe geprüft.
  - `hasValidPortalLinks()` und `assertPortalLinks()` prüfen jeweils alle Objekte, jede Snapshot-Zeile, die Kunden-/Objektbeziehung und die Portalzuordnung; Liste und Detail verwenden dieselbe Logik, auch für interne Portalaufrufe.
  - `GET /customer-portal/customers` liefert nur freigegebene Portalkunden; neue Integritätsendpunkte `POST /customer-reports/management/integrity/check` und `GET /customer-reports/management/integrity`.
  - Integritätsläufe sind scope-basiert, auditiert, transaktional mit `pg_advisory_xact_lock`, markieren veraltete Läufe nach zehn Minuten als `failed` und aktualisieren `unchecked` auch bei synchronem Lauf konsistent.
  - `boundedInt()` verhindert `NaN` und HTTP 500 bei nicht numerischem `page`/`page_size`.
  - Managementübersicht nutzt vollständige SQL-Aggregation, liefert `metric_definitions`, `completeness_label`, Integritätsfortschritt und `null` statt `0` für noch ungeprüfte Kennzahlen.
- `backend/src/routes/customer-reports.ts`: Legacy-Portalpfad `/customer-portal/{kind}` nutzt ebenfalls alle Portalidentitäten und filtert Freigaben sowie Zeilen auf erlaubte Kunden/Objekte.
- `backend/src/services/customer-report-domain.ts`: Snapshot-Grenze 5.000, doppelte Datensatz-IDs, gültige `site_id` in der Vollständigkeit und `isCurrentDataBasis()`-Prüfung (Fingerprint **und** Zeilenlimit).
- `backend/src/openapi.ts`: Dokumentation der neuen Endpunkte, Parameter, RBAC und Mehrkundenfilterlogik.

## 4 Änderungen Frontend

- `frontend/src/pages/CustomerReports.tsx`
  - Eigene Portalkundenauswahl (`Alle meine Kunden`), getrennt vom Entwurfskunden; Zurücksetzen des Details bei Wechsel und Hinweis bei fehlender Zuordnung.
  - Integritätsfortschritt mit Status-Badge, Fortschrittsbalken, Definitionsliste und „Noch keine Integritätsprüfung durchgeführt“.
  - Bestätigungsdialoge für `submit`, `approve`, `reject` und `revoke`; Begründungen mindestens drei Zeichen; `q` wird beim Entwurf übernommen.
  - Exportbuttons nur bei `approved`, gültiger Integrität und aktueller Datenbasis; Portal zeigt `read_only` und `export_allowed:false`.
  - Zentrale `retry()`, Lade-, Leer- und Fehlerzustände.
- `frontend/src/styles/customer-reports.css`: Styles für Integritätsanzeige, Fortschritt, Definitionen, Warnungen und Portalselektor.

## 5 Änderungen Exporte und Migrationen

- `backend/migrations/077_customer_report_integrity_queue.sql` (additiv): `customer_report_integrity_runs` und `customer_report_integrity_checks` mit Status-, Validitäts-, Grund- und Zeitfeldern, vier Scope-/Queue-Indizes, kompositen FKs, `ENABLE`/`FORCE ROW LEVEL SECURITY` und Policy `tenant_isolation`. `ON DELETE RESTRICT` am `created_by`-FK, weil `tenant_id NOT NULL` ist. Rollback ist kommentiert; keine Änderung an `customer_report_releases`.
- `backend/src/services/pdf.ts`: korrekte Content-Stream-IDs, Header/Fußzeile nach Seiteninhalt, Langtextumbruch und Zellbegrenzung, Deckblattmetadaten inkl. `report_number`, `release_status`, `report_version`, deutsches Statuslabel und Berlin-Datum.
- `backend/src/services/reporting-domain.ts`: `csvCell()` neutralisiert NUL, BOM, unsichtbare Unicode-Zeichen (`U+200B–200D`, `U+2028/2029`, `U+2060`) und Steuerzeichen; Präfixprüfung vor und nach Bereinigung gegen Formeleinschleusung.
- `backend/src/services/xlsx.ts`: Zelltext auf 32.767 Zeichen begrenzt; Customer-CSV/XLSX nutzen `customerReportBerlinDateTime()` und konsistente Dateinamen.

## 6 Geschlossene Sicherheitslücken

- Freigabeprodukte konnten trotz entkoppelter Objekte oder beendeter Kundenbeziehung im Portal erscheinen: jetzt vollständige Verweigerung statt Teilausgabe.
- Listenansicht zeigte teilweise Berichte, deren Detailaufruf mit 403 abgelehnt wurde: nun identische Prüfung in Liste und Detail.
- Portalbenutzer mit mehreren Kunden wurden auf eine Zuordnung reduziert: jetzt werden alle aktiven Zuordnungen berücksichtigt, auch im Legacy-Exportpfad.
- Nicht zugeordnete `customer_id` führte zum Fallback auf die erste Identität: jetzt 403.
- Zeitlich inaktive Kunden konnten zugeordnet oder über Portalzugriff gelesen werden: jetzt 404/403.
- `GET/PUT/PATCH /customer-portal/access` benötigen `account_security:manage` und auditieren Gewährung, Änderung und Deaktivierung inkl. Vorherwerten.
- CSV-Formeleinschleusung durch unsichtbare Präfixzeichen ist blockiert.
- Überlange Snapshots (> 5.000 Zeilen) werden mit HTTP 409 abgelehnt; gespeicherte überlange Snapshots gelten als Integritätsfehler.

## 7 RBAC, Mandanten- und Kundentrennung

`REPORT_SCOPE_SQL`, `reportScope()` und `integrityRunScope()` wenden `tenant_id`, Objekt-Scope und Own-Scope einheitlich auf Overview, Integritätsläufe und Prüfeinträge an. Eingeschränkte Rollen sehen nur selbst ausgelöste Läufe, `tenant`/`system` alle. Portallesen benötigt `customer_portal:read`, besitzt aber weder `customer_reports:read` noch `customer_reports:export`. Jede Snapshot-Zeile muss einem autorisierten, aktuell verknüpften Objekt des jeweiligen Kunden zugeordnet sein.

## 8 Snapshot-, Integritäts- und Freigabeprozess

Die Integritätsprüfung vergleicht SHA-256, Zeilenanzahl, doppelte IDs, Vollständigkeit und die heutige Datenbasis (`isCurrentDataBasis()`). Der Standardaufruf ist synchron (200), `wait=false` liefert 202 und setzt die Verarbeitung mit `setImmediate()` fort. Der Fortschritt ist über `GET /customer-reports/management/integrity?page=&page_size=` abrufbar. Ein Advisory Lock je Mandant/Owner verhindert Paralleläufe; Läufe älter als zehn Minuten werden als `failed` markiert und auditiert. Vier Augen, Statushistorie und Widerruf bleiben erhalten; Freigabe lehnt Selbstfreigabe weiterhin ab.

## 9 Exportqualität CSV, PDF und XLSX

CSV ist gegen Formelpräfixe gehärtet; Zeitstempel erscheinen in `Europe/Berlin`. PDF besitzt stabile Content-IDs, Deckblattmetadaten, Statuslabel, Berlin-Datum, umbrechenden Langtext und begrenzte Zellhöhen. XLSX begrenzt Zellen auf das Excel-Maximum. Alle Exporte bleiben an `status='approved'`, gültige Integrität und die gespeicherte Snapshot-Version 2 gebunden; `x-report-truncated` bleibt hart `false`, weil überlange Snapshots nicht erzeugt oder exportiert werden.

## 10 UI-Korrekturen und Verifikation

Die Portalseite trennt Entwurfskunde und Portalkunde, zeigt Zuordnungsfehler und leere Zustände verständlich an. Der Integritätsfortschritt ist sichtbar, nicht geprüfte Kennzahlen werden als „–“ mit Hinweis statt als 0 dargestellt. Kennzahlenbeschreibungen entsprechen jetzt der Implementierung (`Objekt-ID` in der Vollständigkeit, Nachweisstatus bei `abgeschlossen`, Berichte bei `auffällig`). Aktionen erfordern Bestätigungen; fehlgeschlagene Aktionen bleiben über `ErrorState` erneut ausführbar.

## 11 Tests, Migrationen, Rollback und Einschränkungen

Ausgeführte Prüfungen (finale Läufe nach allen Änderungen):

| Prüfung | Ergebnis |
| --- | --- |
| Backend-Gesamtsuite mit `POSTGRES_TEST_DATABASE_URL` | 93 Suites / 962 Tests bestanden |
| Gezielte Kundenbericht-Suites | 5 Suites / 198 Tests bestanden; abschließend einzeln 32/32 im Kundenbericht-Center |
| Frontend-Gesamtsuite | 23 Dateien / 265 Tests bestanden (abschließender Lauf ohne Nebenlast) |
| `npm run typecheck` | bestanden (Backend und Frontend) |
| `npm run lint` | bestanden (eslint, keine Fehler) |
| `npm run build` | bestanden (Production-Build Backend und Frontend; nur bekannter Chunk-Größen-Hinweis) |
| Migration 077 gegen Testdb und lokale Compose-DB | bestanden (Katalogprüfung RLS/Force RLS, Policies, Indizes und FKs; erneuter Lauf `Applied 0 migration(s)`) |
| E2E `e2e/customer-reports.spec.ts` | 1/1 bestanden (isolierter Fixture-Tenant, echte Container) |

Ein früher Frontend-Sammellauf unter paralleler Backend-Last hatte fünf fachfremde Zeitlimitfehler (Kunden, DMS, Schlüssel, NFC, Objekte); der isolierte Abschlusslauf war vollständig grün. Die E2E-Screenshots in `docs/QA/screenshots/` wurden durch den erfolgreichen Lauf mit der geänderten Oberfläche aktualisiert.

Migration `077` wurde gegen `securityops_crm_enterprise_test` und die lokale Compose-Datenbank `securityops` angewendet: Version `77` in `securityops_migrations`, beide Tabellen mit RLS/Force RLS und `tenant_isolation`, erwartete Indizes und FKs; zweiter Lauf meldet `Applied 0 migration(s)`. Rollback: `DROP TABLE` der beiden neuen Tabellen in umgekehrter Reihenfolge und Entfernen des Migrationseintrags `version=77`; Bestandsdaten werden nicht verändert.

Einschränkungen: Der asynchrone Integritätslauf ist prozesslokal (`setImmediate()`) und nutzt kein verteiltes Queue-System; nach einem Prozessabbruch bleibt ein Lauf bis zur 10-Minuten-Stale-Markierung sichtbar. Bestätigungsdialoge nutzen `window.confirm`, die Begründungslänge wird clientseitig validiert. Das PDF verwendet Base-14-Helvetica mit WinAnsiEncoding; nicht darstellbare Codepoints werden als `?` ausgegeben. Ohne `POSTGRES_TEST_DATABASE_URL` wird der Katalog-Test der Migration übersprungen; mit gesetztem Wert wurde er ausgeführt.

## 12 Abschluss und PR

Die Kundenberichtskette ist vollständig abgesichert und produktionsreif: Backend, Frontend, Exporte, RBAC, Audit, Migration und QA sind konsistent. PR #80 wurde zwischenzeitlich gemergt; P23 wird als Follow-up-PR desselben Branches ausgeliefert und verweist auf #80. Abschließender PR: [PR #81 – Kundenberichte: Portal-, Integritäts- und Exportkette absichern (P23-Follow-up zu #80)](https://github.com/Xonni-star/SecurityOps-Platform/pull/81).

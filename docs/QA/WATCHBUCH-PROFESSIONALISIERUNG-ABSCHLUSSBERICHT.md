# Abschlussbericht: Professionalisierung des digitalen Wachbuchs

**Datum:** 2026-11-30<br>
**Ursprungsbranch der Professionalisierung:** `feature/watchbook-professionalization`<br>
**Ausgangsbasis:** `origin/master` `9465861`<br>
**Commit der Professionalisierung:** `825e03d` (unverändert)<br>
**Aktueller Branch der P1-Sicherheitshärtung:** `feature/watchbook-security-hardening`, abgezweigt von `1c8f34c`<br>
**PR:** [#84](https://github.com/Xonni-star/SecurityOps-Platform/pull/84) offen; kein Merge ohne Freigabe. Die P1- und P2-Änderungen sind nicht committet und nicht gepusht.<br>
**Abgrenzung:** Der offene P3-PR [#83](https://github.com/Xonni-star/SecurityOps-Platform/pull/83) wurde nicht verändert oder gemergt. `iptv-android/` ist unversioniert und wird nicht Teil dieses Changesets.

## 1. Ziel und Vorgehen

Das bestehende Modul `SECURITYOPS / BETRIEB / WACHBUCH` wurde direkt im Repository produktionsorientiert weitergeführt. Die vorhandene Architektur blieb Grundlage: append-only Revisionen, Hash-/HMAC-Kette, Idempotenz, Mandantentrennung per RLS und Auditierung. Es wurde keine zweite Übergabe-, Maßnahmen- oder Dokumentenverwaltung eingeführt.

Zuerst wurden Backend, Frontend, Datenmodell, Migrationen und Tests analysiert. Danach wurden die fehlenden Fähigkeiten additiv ergänzt und mit echten Datenbank-, HTTP- und Browserläufen geprüft. Die anschließende P2-Oberflächenarbeit nutzte dieselbe Analyse und denselben Changeset; es entstand keine parallele Wachbuchseite und kein zweites Berechtigungsmodell.

## 1a. P1-Sicherheitshärtung – Status je Maßnahme

Die Härtung baut auf der Professionalisierung auf und führt keine zweite Berechtigungs-, Übergabe-, Maßnahmen- oder DMS-Verwaltung ein. Kanonische Grundlage bleiben `normalizePermissionGrants`, `effectivePermissionScope` und `canAccessResource` aus `backend/src/types/authorization.ts`.

| Maßnahme | Status | Nachweis / Anmerkung |
|---|---|---|
| Zentrale Autorisierung `authorizeWatchbookEntryAccess(...)` für `read`, `create`, `correct`, `close`, `integrity`, `history` sowie Verknüpfungs- und Maßnahmenaktionen | **umgesetzt, getestet** | `backend/src/services/watchbook-access.ts`; Tests in `watchbook-access.test.ts`, `watchbook-routes.test.ts`, `object-management.test.ts` |
| SQL-Scope-Filter statt Laden und anschließendem Filtern bei allen Lese- und Schreibendpunkten | **umgesetzt, getestet** | `buildEntryFilter`/`measureScopeWhere` in `watchbook.ts`; Listen-, Export-, Historien-, Integritäts- und Maßnahmenpfade |
| `site_id = NULL`: `tenant`/`system` dürfen lesen und bearbeiten, `site` nie, `own` nur eigene Einträge und keine Neuanlage ohne Owner | **umgesetzt, getestet** | explizite Matrix in `watchbook-access.test.ts`; Ownership ausschließlich `watchbook_entries.created_by` |
| Dedizierte Integritätsberechtigung `watchbook:integrity:read` statt allgemeinem `watchbook:read` | **umgesetzt, getestet** | Migration `079_watchbook_security_hardening.sql`, Rollen-Mappings für admin/operator/superadmin/watchbook_object_lead, 403-Test |
| Korrekturen: Transaktion, Autorisierung in derselben Transaktion, `FOR UPDATE`, Pflichtbegründung, Revision/HMAC/Hash, Audit, Rollback, HTTP 409 bei Versionskonflikt, optionales `expected_revision_no` | **umgesetzt, getestet** | Korrektur-Tests inklusive 409, Rollback, Audit, Reautorisierung nach Widerruf und `first_failure.revision_no` |
| Gruppierte, deterministische Integritätsprüfung mit `valid`, `invalid`, `unverifiable`, `missing_hash`, `hmac_unavailable` | **umgesetzt, getestet** | `watchbook-integrity.ts`; 500-Eintrags-Test, Statusfälle, Regression für PostgreSQL-`Date`-Werte mit Millisekunden |
| HMAC-Secret `WATCHBOOK_HASH_SECRET` serverseitig, Pflicht in persistenten Umgebungen, lokal/Test optional, keine unsicheren Defaults, kein Hashkette-HMAC-Ersatz | **umgesetzt, getestet** | `config/env.ts`, `env.test.ts`; `hmac_unavailable` und `authenticated:false` ohne Secret; Secret nur im Server und in `production-compose-test.sh` pro Lauf generiert |
| Offline-Sync `watchbook.entry`: Reautorisierung in der Transaktion, kein Vertrauen in Payload-Mandant/Site, Idempotenz und nachvollziehbare Konflikte | **umgesetzt, getestet** | `reauthorizeWatchbookCreate(...)`, Sync-Replay- und Konflikt-Tests, `SYNC_*`-ReasonCodes im Audit |
| Audit verweigerter Zugriffe, Korrekturen, Statuswechsel, Integrität, Sync-Konflikte und Verknüpfungen mit Benutzer, Mandant, Eintrag, Objekt, Aktion, Ergebnis, Zeitstempel und technischem Kontext | **umgesetzt, getestet** | `auditWatchbookDenial(...)`, Audit-Assertions in Routen- und E2E-Tests; keine Secrets oder Freitexte in Audit-Details |
| Frontend: keine fremden Einträge/Aktionen ohne Berechtigung, klare 403/409-Behandlung, keine Stacktraces/Secrets, `window.prompt` ersetzt, Pflichtbegründung | **umgesetzt, getestet** | `ReasonDialog`, `ApiError`-Behandlung, Berechtigungs-Gates in `Watchbook.tsx`; `frontend/tests/watchbook.test.tsx` |
| Migration 079 (Integritätsberechtigung, Rollen, bestandsverträgliche Unique-Prüfung ohne Dubletten-Reparatur) | **umgesetzt, getestet** | frische PostgreSQL-16-Datenbank, 79 Migrationen, `watchbook.integration.test.ts` 4/4 |
| Bereitstellung des HMAC-Secrets in produktiven Umgebungen und Review/Freigabe des Changesets | **offen (operativ)** | Code und Compose-Test erzwingen/produzieren das Secret; Deployment und Merge erfolgen nicht ohne Freigabe |

Bewusst nicht eingeführt wurde ein paralleles RBAC-System. Die Rechte bleiben in den bestehenden Rollen, Permission Grants und Objektzuordnungen; das Frontend ist ausschließlich eine Anzeige- und Bedienhilfe, nicht die Entscheidungsinstanz.

## 1b. P2 – Wachbuchoberfläche – Status je Maßnahme

P2 baut auf derselben Branch und derselben API auf; es gibt keine zweite Wachbuchimplementierung. Zuerst wurden die bestehende Oberfläche, das Designsystem, die Endpunkte, Migrationen und Tests analysiert; danach wurde die Hauptansicht direkt in `frontend/src/pages/Watchbook.tsx` ausgebaut.

| Maßnahme | Status | Nachweis / Anmerkung |
|---|---|---|
| Bestandsanalyse und UI-/Komponentenplanung vor der Umsetzung | **umgesetzt** | Analyse von Seite, Designsystem, API, Migrationen und Tests; Umsetzung in der vorhandenen Seite und den vorhandenen `operative`-Komponenten |
| Kopfbereich mit echten Objekt-, Benutzer- und Datumsinformationen, „Neuer Eintrag“, „Aktualisieren“, Integritätszugriff nur mit Berechtigung | **umgesetzt, getestet** | `Watchbook.tsx`; Rollen-Gate `watchbook:integrity:read`; Frontend-Tests |
| Kennzahlen aus echter API mit Klick-Filtern: heute, offen, abgeschlossen, kritisch, hohe Priorität, noch nicht bearbeitet | **umgesetzt, getestet** | `/watchbook/summary` liefert `closed_entries` und `unprocessed_entries`; KPI-Drilldowns setzen echte Filter; E2E-Drilldown |
| Kompakte Tabelle und chronologische Ereignisansicht; Auswahl bleibt während der Sitzung erhalten | **umgesetzt, getestet** | `view=table|timeline`, `sessionStorage`; E2E prüft Wechsel, Persistenz und Deep-Link |
| Kombinierbare Filter: Freitext, Zeitraum, Kategorie, Priorität, Status, Objekt, Mitarbeiter, kritisch, korrigiert; Reset, aktive Filter, Ergebnisanzahl, Leer-/Lade-/Fehlerzustände | **umgesetzt, getestet** | `entryFilters` inklusive `corrected`; Filter-Chips mit Entfernen; 21 gezielte Frontend-Tests |
| Serverseitige Pagination und Sortierung mit Seitennummern, Seitengrößen 25/50/100 und Sortierung nach Datum, Priorität, Kategorie, Status, Objekt, letzter Änderung | **umgesetzt, getestet** | zod-Enum im Backend, stabiler zweiter Schlüssel `e.id`, `site` mit `NULLS LAST`; Backend- und Browser-Tests |
| Detailansicht als Drawer mit Ereignis-, Revisions-, Maßnahmen-, Dokument-, Übergabe- und Integritätsbereich ohne erfundene Felder | **umgesetzt, getestet** | neuer `GET /watchbook/entries/:id` für Deep-Links; alle Bereiche mit Berechtigungs-Gates und echten API-Daten |
| Erfassungs- und Korrekturdialoge ohne Browser-Prompts: Pflichtfelder, Feldfehler, Doppelübermittlungsschutz, Ladezustand, Eingaben bei Fehler, Listenaktualisierung | **umgesetzt, getestet** | `ReasonDialog`, `ApiError`-Behandlung, `busy`-Gate; Korrektur mit `expected_revision_no` und 409-Konfliktmeldung |
| Erfolgsmeldung mit Revisionsnummer und Zeitpunkt; unveränderte Historie; Revisionsanzeige mit Bearbeiter, Begründung, Inhalt und Hashstatus ohne Secrets/Rohhashwerte | **umgesetzt, getestet** | `Korrektur als Revision … vom …`; Historie- und Integritätsbereiche; `expected_hash`/`actual_hash` bleiben `null` |
| Integritätszustände klar erklärt: geprüft, fehlerhaft, nicht prüfbar, historisch unzureichend, HMAC nicht verfügbar; keine unbelegten Manipulations-/Rechtssicherheitsaussagen | **umgesetzt, getestet** | `integrityStatusLabels`, `hmac_unavailable`, `authenticated:false` ohne Secret; Frontend- und Backend-Tests |
| Einheitliche Bestätigungs-, Eingabe-, Erfolgs-, Fehler-, Lade- und Leerdialoge; verständliche 403/409/Netzwerkfehler | **umgesetzt, getestet** | `actionMessage(...)`, `Modal`, `ReasonDialog`, `ErrorState`, `EmptyState`, `LoadingSkeleton` |
| Responsive Bedienung für Desktop, Notebook, Tablet und Smartphone; Fokus, Tastatur, Semantik, Screenreader, Priorität/Status nicht nur per Farbe | **umgesetzt** | `watchbook.css`, `operative.css`, `aria-current="page"`, Tab-Rollen, Text-Badges; manuelle und E2E-Browserabnahme |
| Backend-Erweiterungen: `corrected`-Filter, neue Summary-Werte, Detailendpunkt, Korrekturzeitpunkt statt Korrekturgrund in Exporten, OpenAPI | **umgesetzt, getestet** | `routes/watchbook.ts`, `openapi.ts`, `openapi-coverage.test.ts`, `watchbook-routes.test.ts` |
| Tests, Builds, E2E und Dokumentation | **umgesetzt** | 289 Frontend-Tests, 212 gezielte Backend-Tests, vollständige Läufe siehe Abschnitt 3; dieser Bericht |

## 1c. P3 – Operatives Wachbuch – Status je Maßnahme

P3 baut auf derselben Branch, derselben Wachbuchseite und derselben API auf. Es gibt keine zweite Wachbuchimplementierung und keine zusätzliche P1/P2-Migration. Die vorhandenen Strukturen `operations_measures`, `operations_measure_history`, `incidents`, `handover_records`, `notifications`, `audit_events` und DMS werden wiederverwendet; neu sind nur die Verknüpfungs-/Abschnittstabellen aus Migration `080_watchbook_operative_workspace.sql`. Die Reihenfolge Datenmodell/Geschäftslogik → Maßnahmen → Vorfälle → Schichtübergabe → Meine Aufgaben → Fristen/Eskalationen → Benachrichtigungen → UI → Berechtigungen/Datenschutz → Offline-Sync → Tests/Dokumentation wurde eingehalten.

| Maßnahme | Status | Nachweis / Anmerkung |
|---|---|---|
| Datenmodell und Geschäftslogik (Migration 080, RLS `ENABLE` + `FORCE`, zusammengesetzte FKs, CHECK-Regeln, append-only Revisionen, Abschlussbedingungen, Ausnahme ≥ 10 Zeichen, Eskalationsstufen 24 h/12 h/4 h/1 h) | **umgesetzt, getestet** | `backend/migrations/080_watchbook_operative_workspace.sql`, `backend/src/services/watchbook-operations.ts`, `backend/tests/watchbook-operations.test.ts`, `backend/tests/watchbook-operations.integration.test.ts` |
| Maßnahmen: Anlage aus Wachbucheinträgen, Statuswechsel, Historie, Fristen, Scope-Filter und idempotente Mutationen | **umgesetzt, getestet** | `backend/src/routes/watchbook-operations.ts`, `runIdempotentMutation`, `operations_measures` / `operations_measure_history`; HTTP-, RLS- und Browser-Tests |
| Vorfälle: Verknüpfung mit Einträgen, Erstellung aus Einträgen, `source_key`-Replays und frische Reautorisierung der verknüpften Ressource | **umgesetzt, getestet** | `watchbook_incident_links`, `POST /watchbook/incidents`, `GET /watchbook/incidents`, Tests für fremde Vorfälle, Replay und Reautorisierung |
| Schichtübergaben: Abschnitte, Angebote, Rückfragen/Ausnahmen mit Begründung, append-only Bestätigungsrevisionen und Benachrichtigungen | **umgesetzt, getestet** | `watchbook_handover_sections`, `handover_records`; Tests zu Revisionen, WATCHBOOK_HANDOVER_OFFER_INVALID, Rückfragen und Scope |
| Meine Aufgaben: serverseitige Filterung nach Scope, Zuständigkeit, Status, Priorität, Frist und Sortierung/Pagination | **umgesetzt, getestet** | `GET /watchbook/tasks` mit `X-Total-Count`/`X-Page-Count`; Ownership ausschließlich über `watchbook_entries.created_by`; Tests für `own`/`site`/`tenant` |
| Fristen und Eskalationen: echte Datumswerte, Überfälligkeits-/Eskalationsfilter, Eskalationsdialog und -aktion, Erinnerungsworker mit `worker_leases` | **umgesetzt, getestet** | `GET /watchbook/due`, Eskalations-UI in `WatchbookOperations.tsx`, `WATCHBOOK_REMINDER_INTERVAL_MS` (60 s–7 d, Default 1 h); Sortierungs-Regression knapp nach Mitternacht |
| Benachrichtigungen: deterministische Event-Keys, Benachrichtigungen bei Rückfragen, Ausnahmen, Fristen und Eskalationen, Zustellung über bestehende Tabellen | **umgesetzt, getestet** | `notifications`, `notification_deliveries`; Replay-Tests ohne doppelte Benachrichtigung |
| UI in der bestehenden Seite: Übersicht, Einträge, Maßnahmen, Vorfälle, Schichtübergaben, Meine Aufgaben, Auswertungen mit Berechtigungsnavigation und Deep-Links | **umgesetzt, getestet** | `frontend/src/pages/Watchbook.tsx`, `frontend/src/pages/WatchbookOperations.tsx`; unbekannte `section`-Parameter fallen auf Einträge zurück; `overview`/`analytics` erfordern Lese- und Vorfallsberechtigung |
| Berechtigungen und Datenschutz: keine neuen P3-Permissions, Backend autoritativ, `hasPermission()` nur UI-Sichtbarkeit, RLS auf allen neuen Tabellen, keine Freitexte/Secrets in Audit-Details | **umgesetzt, getestet** | Mapping auf `watchbook:read/write`, `watchbook:link:read`, `incidents:read/write`, `operations_measures:write`; zentrale Autorisierung und Audit-Reason-Codes |
| Offline-Sync: neue Sync-Aktionen, `runIdempotentMutation`, Replays ohne zweite Verknüpfung/Aufgabe, Reautorisierung in der Transaktion | **umgesetzt, getestet** | `backend/src/services/offline-sync.ts`; Sync-Replay- und Mutations-ID-Tests in `watchbook-operations.test.ts` |
| Auswertungen/Reports: echte Zahlen aus Maßnahmen, Vorfällen und Übergaben ohne Demo-Werte | **umgesetzt, getestet** | `GET /watchbook/reports`, Frontend- und E2E-Assertions |
| Tests, OpenAPI, Deployment-Doku und Konfiguration | **umgesetzt, getestet** | 60 P3-Unit-/Routentests, 10 PostgreSQL-Integrationstests, 20 Frontend-Tests, 3 neue E2E-Checks, 16 OpenAPI-Pfade/23 Coverage-Tests; `.env.example`, `docker-compose.production.yml`, `scripts/install-production.sh`, `scripts/production-compose-test.sh`, `README.md`, `CHANGELOG.md`, `docs/migrations.md`, `docs/production-readiness-checklist.md` |

### Während der P3-Abnahme gefunden und behoben

1. Die Maßnahmenliste selektierte `e.subject` aus `watchbook_entries`, wo das Feld nicht existiert; der Betreff liegt in der neuesten Revision. Ein `JOIN LATERAL` auf `watchbook_revisions` liefert jetzt `r.subject`; die HTTP-500 im Browser ist behoben und durch einen SQL-Assertionstest gesichert.
2. Die Idempotenzreihenfolge bei Task-PATCH und Eskalation sowie ein undefined `reason` in `authorizeWatchbookEntryAccess` wurden korrigiert.
3. Verweigerte Zugriffe wurden zeitweise doppelt auditiert; die Audit-Stelle ist jetzt eindeutig.
4. Vorfall-Links prüfen die verknüpfte Ressource jetzt gegen den frischen Berechtigungsstand statt gegen den bei Sessionbeginn gecachten Stand.
5. Die Benutzerbereinigung und der Trigger in Migration 080 wurden ergänzt; inhaltliche Übergabe-Revisionen bleiben unverändert append-only, erlaubt sind nur FK-interne `SET NULL`-Bereinigungen einschließlich `confirmed_at`.
6. Die fehlende Eskalationsaktion in der UI wurde ergänzt; die Bedienung ist im Browser- und Frontend-Test abgesichert.
7. Zwei Objektmanagement-E2E-Tests sind abhängig vom gemeinsamen isolierten Fixture-Tenant und scheitern nach wiederholten Läufen an angesammelten Testdaten. Sie sind nicht P3-bedingt; der vollständige Lauf wird daher nach `npm run e2e:fixture` ausgeführt.

## 2. Umgesetzte Fachfunktionen

### Backend

- Serverseitige Filter, Sortierung und Pagination für Einträge; die bestehende Array-Antwort bleibt rückwärtskompatibel und trägt `X-Total-Count`, `X-Page-Count`, `X-Page`, `X-Page-Size`.
- Scope-Prüfung nach Mandant, Objekt, Eigenverantwortung und Systemrolle; Objektzugriffe werden serverseitig erzwungen, nicht nur in der UI.
- Neue Endpunkte: `/watchbook/summary`, `/watchbook/export`, `/watchbook/users`, Maßnahmen inklusive Status/Historie, DMS-Links, Übergabe-Links und Revisionen-Historie.
- `GET /watchbook/summary` liefert echte Kennzahlen inklusive `open_actions`, `pending_handovers`, `entries_without_hash` und Zeitpunkt der letzten Integritätsprüfung.
- Freitextsuche durchsucht Betreff, Inhalt, Korrekturgrund, Kategorie, Priorität, Autor und Objekt. Wildcards werden maskiert.
- CSV- und PDF-Exporte nutzen dieselben Filter wie die Listenansicht; der Export ist auf 200 Zeilen begrenzt und wird auditiert.
- `sha256-v2` bindet `subject` und `revision_reason` in das kanonische Hashmaterial ein. Bestehende `sha256-v1`-Revisionen bleiben verifizierbar.
- Integritätsprüfung lädt Revisionen gefiltert je Eintrag und gruppiert statt wiederholter Einzelabfragen; jede Prüfung wird auditiert.
- Korrekturen sind an Sessionautor und Begründung gebunden; der vorherige Revisionseintrag bleibt unverändert.

P2-API-Änderungen, alle rückwärtskompatibel bzw. additiv:

- `GET /watchbook/entries` akzeptiert zusätzlich `corrected=true|false` und die Sortierwerte `category`, `status`, `updated`; `sort` ist serverseitig als Enum validiert, `e.id` ist immer zweiter Sortierschlüssel, `site` sortiert standortlose Einträge zuletzt.
- `GET /watchbook/summary` liefert zusätzlich `closed_entries` und `unprocessed_entries` (`status=open` und Revisionsnummer 1) für die KPI-Drilldowns.
- `GET /watchbook/entries/:id` ist neu und liefert einen einzelnen berechtigungsgefilterten Eintrag für Deep-Links und den Detail-Drawer.
- `POST /watchbook/entries/:id/corrections` akzeptiert optional `expected_revision_no` als Optimistic Lock und antwortet bei Konflikt mit HTTP 409 `WATCHBOOK_REVISION_CONFLICT`.
- CSV/PDF-Exporte zeigen den Korrekturzeitpunkt statt des Korrekturgrundes; OpenAPI beschreibt die neuen Filter, Sortierwerte, den Detailendpunkt und die Aktionen.

### Frontend

- Neues Wachbuch-Dashboard mit echten KPIs, Objekt-/Status-/Prioritäts-/Kategorie-/Zeitfiltern, Suche und serverseitiger Pagination.
- Professionelle Erfassung mit Betreff, Inhalt, Objekt, Kategorie und Priorität; Korrekturen erfordern eine Begründung.
- Detailansicht mit Revisionshistorie, Eintragsprüfung, Maßnahmen, DMS-Anhängen und Schichtübergaben; alle Dialoge führen echte API-Aktionen aus.
- Exportlinks zu CSV/PDF, responsive Styles und Statusdarstellungen für offene/geschlossene Einträge und Fehlerfälle.
- Kontoverwaltung: Rolle `watchbook_object_lead` und Objektzuordnung sind in `AccountSecurity.tsx` bedienbar.
- P2: Kopfbereich mit echten Objekt-, Benutzer- und Datumsinformationen, KPI-Drilldowns, kombinierbare Filter mit Chips und Reset, Tabellen-/Ereignisansicht mit Sitzungsauswahl, serverseitige Pagination mit Seitengrößen 25/50/100, Detail-Drawer, Echtzeitaktualisierung und Exportvarianten.
- P2: Erfassungs-, Korrektur-, Kategorie- und Prioritätsdialoge ohne Browser-Prompts, mit Pflichtfeldern, Feldfehlern, Doppelübermittlungsschutz, Ladezuständen und verständlichen 403/409/Netzwerkfehlern.
- P3: Dieselbe Seite bietet berechtigungsabhängige Navigation zu Übersicht, Einträgen, Maßnahmen, Vorfällen, Schichtübergaben, Meine Aufgaben und Auswertungen; Filter, Statuswechsel, Fristen, Eskalationsdialog, Historie und Deep-Links arbeiten mit echten API-Daten.

### P3-Backend und Geschäftslogik

- `GET /watchbook/tasks`, `/watchbook/due`, `/watchbook/handovers`, `/watchbook/incidents`, `/watchbook/reports` und die zugehörigen Mutationsendpunkte nutzen dieselbe zentrale Autorisierung wie P1/P2; `hasPermission()` steuert nur die UI-Sichtbarkeit.
- Maßnahmen und Vorfälle liegen in den bestehenden Fachstabellen. Neue Tabellen sind ausschließlich `watchbook_incident_links` und `watchbook_handover_sections`; alle neuen Tabellen haben Mandanten-FKs und erzwungene RLS.
- Abschluss einer Maßnahme setzt einen geschlossenen Quelleintrag oder eine mindestens zehn Zeichen lange Begründung voraus. Fristen und Eskalationsstufen (24 h/12 h/4 h/1 h) werden serverseitig berechnet; der Erinnerungsworker nutzt `worker_leases` und ein konfigurierbares Intervall.
- Schichtübergaben speichern Abschnitte und Angebote append-only; Bestätigungen erzeugen neue Revisionen, Rückfragen und Ausnahmen lösen deterministische Benachrichtigungen aus.
- Idempotente Mutationen laufen über `runIdempotentMutation` mit frischer Reautorisierung in der Transaktion; Replays erzeugen keine zweiten Vorfälle, Verknüpfungen oder Benachrichtigungen.

### Datenmodell

Die additive Migration `078_watchbook_professionalization.sql` ergänzt:

- nullable Felder `subject`, `revision_reason` sowie Check-Constraints für Hash-/HMAC-Versionen an `watchbook_revisions`;
- die Fachrolle `watchbook_object_lead` mit ausschließlich `site`-scopeigen Rechten;
- `source_type='watchbook'` für Maßnahmen in `operations_measures`;
- `watchbook_documents` als DMS-Links und `watchbook_handover_links` zu `handover_records`, beide mit erzwungener RLS;
- Indizes für Berlin-Datum, Objekt, Revisionen, Audit und Wachbuch-Maßnahmen.

Applied Migrationen und bestehende Daten wurden nicht verändert.

P2 hat **keine zusätzliche Datenbankänderung** eingeführt: keine weitere Migration, kein neues Schemafeld und keine Änderung an bestehenden Zeilen. Die hier genannten Migrationen 078 und 079 gehören zur Professionalisierung bzw. P1-Sicherheitshärtung und bleiben unverändert.

P3 ergänzt additiv die Migration `080_watchbook_operative_workspace.sql`:

- Fristen-, Eskalations-, Erinnerungs- und Abschlussfelder an `operations_measures` und `incidents`;
- `watchbook_incident_links` und `watchbook_handover_sections` als Verknüpfungs-/Abschnittstabellen;
- RLS `ENABLE` + `FORCE` inklusive `tenant_isolation`, zusammengesetzte `(tenant_id, …)`-FKs und explizites `ON DELETE SET NULL (<Spalte>)`;
- Trigger/Bereinigungen nur für FK-interne `SET NULL`-Fälle, inhaltliche Revisionen bleiben append-only.

Es gibt keine zweite P2- oder P3-Migration und keine Änderung an bestehenden Migrationsdateien.

## 3. Verifizierung – tatsächlich ausgeführte Läufe

| Prüfung | Ergebnis (finaler Stand) |
|---|---|
| `npm run lint` | grün |
| `npm run typecheck` (Backend + Frontend) | grün |
| Backend `npm test -- --runInBand` ohne `POSTGRES_TEST_DATABASE_URL` | **81/97 Suites bestanden, 16 Suites übersprungen; 1013/1013 ausgeführte Tests bestanden** (nach P3) |
| Backend `npm test -- --runInBand` mit `POSTGRES_TEST_DATABASE_URL` | **97/97 Suites, 1130/1130 Tests bestanden** (nach P3, inklusive aller PostgreSQL-Integrationstests) |
| Gezielte Wachbuch-/OpenAPI-Suiten | **6/6 Suites, 295/295 Tests bestanden** (`openapi-coverage`, `watchbook`, `watchbook-access`, `watchbook-routes`, `watchbook-integrity`, `watchbook-operations`) |
| PostgreSQL-Integration `watchbook.integration.test.ts` + `watchbook-operations.integration.test.ts` mit `POSTGRES_TEST_DATABASE_URL` | **2/2 Suiten, 14/14 Tests bestanden** (Tenant-Isolation, Revisions-Immunität, Migrationen 078–080) |
| Frontend `npm test --workspace frontend -- --maxWorkers=4` | **24/24 Dateien, 313/313 Tests bestanden** (davon 20 P3-Tests in `tests/watchbook.test.tsx`) |
| `npm run build` (Backend + Frontend) | grün; nur Vite-Hinweis auf Chunk >500 kB |
| Migrationen 078–080 auf frischer PostgreSQL-16-Datenbank | 80 Migrationen angewendet |
| `bash -n scripts/install-production.sh scripts/production-compose-test.sh scripts/e2e-dependencies.sh` | grün |
| Wachbuch-E2E `e2e/watchbook.spec.ts` | **8/8 bestanden** (echte API, Browseransicht, Ansichtswechsel, KPI-Filter, Sortierung/Pagination, Korrektur mit Revisionshistorie, Berechtigungsnavigation und Deep-Links auf Maßnahmen/Vorfälle) |
| Vollständige E2E gegen lokalen Compose-Stack | **104/104 bestanden** nach `npm run e2e:fixture` (eine Worker, echte API und Browser) |
| `npm run test:production-compose` | bestanden; frisch generiertes `WATCHBOOK_HASH_SECRET`, 80 Migrationen, Neustart ohne Datenverlust, additive Upgrade-Migration |

Hinweis zum Gesamtlauf mit gemeinsam gesetzter `POSTGRES_TEST_DATABASE_URL`: dabei trat zeitweise ein Fehler im nicht Wachbuch-bezogenen `keys-rls.integration.test.ts` (Key-Pagination) auf. Der isolierte Lauf dieser Suite war anschließend **10/10 grün**; der finale Backend-Gesamtlauf mit gemeinsamer Integrations-DB war **97/97 Suiten und 1130/1130 Tests grün**. Dieser Befund wird nicht als Wachbuch-Ergebnis ausgegeben.

Die E2E lief gegen den isolierten Fixture-Tenant mit echtem Login, echtem Objekt, echter Kategorie/Priorität, echtem revisionssicheren Eintrag und echter Maßnahme. Sie prüfte Kennzahlen, Filter, CSV-Export, Integritätsprüfung, Maßnahmenanlage inklusive Historie und die Browseransicht mit Verknüpfungsdialogfenstern. Die Maßnahme wurde zum Abschluss storniert und das E2E-Objekt dekommissioniert; der Wachbucheintrag bleibt bewusst als revisionssicherer Beleg erhalten.

### Während der Abnahme gefunden und behoben

1. Die Migration enthielt einen PostgreSQL-Syntaxfehler im Berlin-Datum-Index (`::date` ohne Klammer um den Ausdruck). Der Fehler wurde durch den echten Migrationslauf gefunden, korrigiert und erneut validiert.
2. `GET /watchbook/summary` berechnete Kennzahlen, sendete aber keine Antwort. Behoben und mit HTTP-Test gegen Regression gesichert.
3. Die Freitextsuche fand neu angelegte Einträge nicht, weil `subject` und `revision_reason` nicht durchsucht wurden. Behoben und per Unit- und E2E-Test gesichert.
4. Export und Integritätsprüfung schrieben Nicht-UUID-Werte (`'export'`, `'integrity'`) in `audit_events.entity_id` und lieferten HTTP 500. Behoben; Audit-Einträge verwenden jetzt `watchbook_report` / `watchbook_integrity_check` mit UUID oder `NULL`.
5. Ein Frontend-Test nutzte `Array.prototype.at`, das nicht im ES2020-Lib-Ziel des Projekts enthalten ist und den Docker-Build brach. Ersetzt durch einen kompatiblen Zugriff.

### Während der P1-Abnahme gefunden und behoben

1. Ein bestehender Objektmanagement-Test mockte die neue Reautorisierungsabfrage nicht mehr vollständig; das Fixture wurde um den aktuellen Datenbankberechtigungsstand ergänzt.
2. Zwei neue Hash-Schutz-Assertions prüften zunächst auch die erlaubte Hash-Präsenz-Auswahl; die Prüfung wurde auf tatsächliche Hashwert-Spalten präzisiert.
3. Die vollständige E2E deckte einen SQL-Fehler in der zentralen Autorisierung auf: `r.revision_no` wurde selektiert, obwohl die LATERAL-Abfrage nur `authored_by` liefert. Die nicht verwendete Spalte wurde entfernt.
4. Die vollständige E2E deckte einen Zeitstempelverlust auf: `pg` liefert `timestamp` als `Date`, `String(date)` entfernt Millisekunden und ließ alle Revisionshashes als `invalid` erscheinen. `isoTimestamp(...)` erhält jetzt die volle Präzision; ein Regressionstest mit `.423Z` sichert den Fall ab.

### Während der P2-Abnahme gefunden und behoben

1. Die Integritätsprüfung sortierte PostgreSQL-`Date`-Werte über `String(date).localeCompare(...)`, wodurch Einträge über einen Monatswechsel hinweg falsch als `chain_predecessor_mismatch` erschienen. `timestampKey(...)` sortiert jetzt zeitlich korrekt; Regressionstest mit `2026-11-29T23:00:00.000Z` und `2026-11-30T00:00:00.000Z` sichert den Fall ab.
2. Der vollständige E2E-Lauf scheiterte vorübergehend in nicht Wachbuch-bezogenen Objektmanagement-Suites, weil sich 308 generierte Fixture-Qualifikationen im isolierten Tenant angesammelt hatten und die `object-context`-Antwort auf 200 Zeilen begrenzt ist. Nach Bereinigung dieser Testdaten lief die Suite isoliert 3/3 und der vollständige Lauf 101/101 grün; es lag kein Anwendungsfehler und keine Änderung am Wachbuch vor.

### Während der P3-Abnahme gefunden und behoben

Die P3-spezifischen Befunde sind in Abschnitt 1c aufgeführt. Zusätzlich trat im gemeinsamen Backend-Gesamtlauf mit `POSTGRES_TEST_DATABASE_URL` erneut der bekannte, nicht Wachbuch-bezogene Flake in `keys-rls.integration.test.ts` (Key-Pagination) auf; die isolierte Suite war anschließend 10/10 grün. Die vollständige E2E lief nach `npm run e2e:fixture` 104/104 grün.

## 4. Sicherheits- und Integritätsinvarianten

- Objektberechtigungen werden serverseitig aus Rollen, Permission Grants und Objektzuordnungen abgeleitet. Die UI zeigt nur Optionen, sie entscheidet nicht über Zugriff.
- Alle neuen Verknüpfungstabellen haben Mandanten-FKs und `FORCE ROW LEVEL SECURITY`.
- Revisionen bleiben append-only; der bestehende Trigger verhindert Update/Delete.
- `closed → open` bleibt verboten.
- Audit-Ereignisse bleiben erhalten; es gibt keine Lösch- oder Retention-API für Wachbucheinträge ohne freigegebene Policy.
- Maßnahmen liegen in `operations_measures`, Anhänge im DMS, Übergaben in `handover_records`; das Wachbuch speichert nur Verknüpfungen.

## 5. Bekannte Einschränkungen und offene Punkte

- `WATCHBOOK_HASH_SECRET` wird in persistenten/produktiven Umgebungen beim Start zwingend validiert; fehlt oder ist der Wert ungültig, startet der Server nicht. Lokal und in Tests ist das Secret optional: ohne Secret bleibt die SHA-256-Hashkette prüfbar, der HMAC wird aber ausdrücklich als `hmac_unavailable` mit `authenticated:false` ausgewiesen und nicht als kryptografischer Nachweis ausgegeben. Der Produktions-Compose-Test generiert das Secret pro Lauf; für echte Deployments muss es über eine Secret-Verwaltung bereitgestellt werden. Eine Key-ID und Schlüsselrotation gibt es noch nicht.
- Die Gesamtintegritätsprüfung prüft bei `site`/`own` nur sichtbare Einträge. Die Kettenkontinuität wird dort bewusst nicht gegen ausgeblendete Einträge geprüft.
- Exporte sind auf 200 Zeilen begrenzt; für größere Auswertungen ist keine Hintergrundverarbeitung vorhanden.
- Suche mit führendem Wildcard und sehr tiefe `OFFSET`-Seiten können bei großen Datenmengen performancekritisch werden.
- `hasPermission()` in `frontend/src/lib/api.ts` berücksichtigt jetzt auch `permissionGrants`, bleibt aber eine grobe UI-Sichtbarkeit. Die UI darf daraus keine endgültige Objekt-, Mandanten- oder Eintragsberechtigung ableiten; maßgeblich ist die serverseitige Autorisierung.
- Der Legacy-Endpunkt `GET /customer-reports/watchbook` selektiert weiterhin Freitext und Autoren-E-Mail. Die sichere Snapshot-Projektion liegt in `customer-report-domain.ts`; eine Vereinheitlichung ist separat zu bewerten.
- Der Backend-Gesamtlauf ohne `POSTGRES_TEST_DATABASE_URL` überspringt die DB-Integrationstests; die echte PostgreSQL-Suite wurde deshalb separat gegen `watchbook_p1_test` ausgeführt.
- Der Erinnerungsworker läuft mit `worker_leases` und einem Intervall zwischen 60 s und 7 d (Default 1 h). Für sehr große Installationen ist die Lastverteilung auf mehrere Worker nicht Teil dieses Changesets.
- Der Vite-Build meldet einen Chunk über 500 kB. Das ist ein Hinweis, kein Fehler; Code-Splitting ist nicht Teil dieses Changesets.
- `iptv-android/` bleibt unversioniert und wurde nicht verändert, gestagt oder in dieses Changeset einbezogen.

## 6. Lieferumfang und Status

Kernänderungen im aktuellen Arbeitsbaum:

- Backend/P1: `backend/src/config/env.ts`, `backend/src/services/watchbook-access.ts` (neu), `backend/src/services/offline-sync.ts`
- Backend/P2: `backend/src/routes/watchbook.ts`, `backend/src/services/watchbook-integrity.ts`, `backend/src/openapi.ts`
- Datenbank/P1: `backend/migrations/079_watchbook_security_hardening.sql` (neu); P2 ohne weitere Migration
- Datenbank/P3: `backend/migrations/080_watchbook_operative_workspace.sql` (neu)
- Backend/P3: `backend/src/routes/watchbook-operations.ts` (neu), `backend/src/services/watchbook-operations.ts` (neu), `backend/src/openapi.ts`, `backend/src/app.ts`, `backend/src/server.ts`, `backend/src/services/offline-sync.ts`
- Frontend/P1: `frontend/src/lib/api.ts`
- Frontend/P2: `frontend/src/pages/Watchbook.tsx`, `frontend/src/components/operative/Common.tsx`, `frontend/src/styles/watchbook.css`, `frontend/src/styles/operative.css`
- Frontend/P3: `frontend/src/pages/Watchbook.tsx`, `frontend/src/pages/WatchbookOperations.tsx` (neu)
- Tests/P1: `backend/tests/watchbook-access.test.ts` (neu), `backend/tests/env.test.ts`, `backend/tests/offline-sync.test.ts`, `backend/tests/object-management.test.ts`
- Tests/P2: `backend/tests/watchbook.test.ts`, `backend/tests/watchbook-routes.test.ts`, `backend/tests/watchbook-integrity.test.ts`, `backend/tests/watchbook.integration.test.ts`, `backend/tests/openapi-coverage.test.ts`
- Tests/P3: `backend/tests/watchbook-operations.test.ts` (neu), `backend/tests/watchbook-operations.integration.test.ts` (neu), `frontend/tests/watchbook.test.tsx`, `e2e/watchbook.spec.ts`
- Betrieb/Doku: `docker-compose.production.yml`, `scripts/install-production.sh`, `scripts/production-compose-test.sh`, `.env.example`, `README.md`, `CHANGELOG.md`, `docs/production-readiness-checklist.md`, dieser Bericht sowie weitere begleitende ADR-/Runbook-Aktualisierungen

Die E2E-Läufe haben außerdem mehrere Screenshots unter `docs/QA/screenshots/` neu geschrieben. Diese Binäränderungen sind Testartefakte und sollten vor einer Freigabe bewusst geprüft werden.

Die Änderungen liegen uncommitted und unpushed auf `feature/watchbook-security-hardening` (abgezweigt von `1c8f34c`). Der Commit `825e03d` der Professionalisierung blieb unverändert. PR [#84](https://github.com/Xonni-star/SecurityOps-Platform/pull/84) ist offen und wurde nicht angefasst; es gibt keinen Merge und keinen Push ohne Freigabe. `iptv-android/` bleibt ausdrücklich ausgeschlossen.

## 7. Fazit

Die Wachbuch-Professionalisierung, die darauf aufbauende P1-Sicherheitshärtung, die P2-Oberflächenumsetzung und das P3-operationsorientierte Wachbuch sind fachlich und technisch umgesetzt und mit echten Daten, echter PostgreSQL, echten HTTP-Aktionen, echten Fehlerfällen und echter Browserabnahme geprüft. Alle oben aufgeführten Läufe wurden ausgeführt; der vollständige E2E-Lauf ist 104/104 grün, der Production-Compose-Test ebenfalls. Die während der Abnahme gefundenen Fehler wurden behoben und durch Regressionstests abgesichert.

Offen bleiben die operative Bereitstellung des `WATCHBOOK_HASH_SECRET` in echten Produktivumgebungen, Schlüsselrotation/Key-ID, Performance bei sehr großen Datenmengen und die Legacy-Kundenbericht-Schnittstelle. Der Changeset wartet auf Review und Freigabe; ohne Freigabe wird nicht committet, gepusht oder gemergt.

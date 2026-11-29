# Abschlussbericht: Professionalisierung des digitalen Wachbuchs

**Datum:** 2026-11-29  
**Branch:** `feature/watchbook-professionalization`  
**Ausgangsbasis:** `origin/master` `9465861`  
**Commit:** `825e03d`  
**PR:** [#84](https://github.com/Xonni-star/SecurityOps-Platform/pull/84) offen; kein Merge ohne Freigabe  
**Abgrenzung:** Der offene P33-PR [#83](https://github.com/Xonni-star/SecurityOps-Platform/pull/83) wurde nicht verändert oder gemergt. `iptv-android/` ist unversioniert und wird nicht Teil dieses Changesets.

## 1. Ziel und Vorgehen

Das bestehende Modul `SECURITYOPS / BETRIEB / WACHBUCH` wurde direkt im Repository produktionsorientiert weitergeführt. Die vorhandene Architektur blieb Grundlage: append-only Revisionen, Hash-/HMAC-Kette, Idempotenz, Mandantentrennung per RLS und Auditierung. Es wurde keine zweite Übergabe-, Maßnahmen- oder Dokumentenverwaltung eingeführt.

Zuerst wurden Backend, Frontend, Datenmodell, Migrationen und Tests analysiert. Danach wurden die fehlenden Fähigkeiten additiv ergänzt und mit echten Datenbank-, HTTP- und Browserläufen geprüft.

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

### Frontend

- Neues Wachbuch-Dashboard mit echten KPIs, Objekt-/Status-/Prioritäts-/Kategorie-/Zeitfiltern, Suche und serverseitiger Pagination.
- Professionelle Erfassung mit Betreff, Inhalt, Objekt, Kategorie und Priorität; Korrekturen erfordern eine Begründung.
- Detailansicht mit Revisionshistorie, Eintragsprüfung, Maßnahmen, DMS-Anhängen und Schichtübergaben; alle Dialoge führen echte API-Aktionen aus.
- Exportlinks zu CSV/PDF, responsive Styles und Statusdarstellungen für offene/geschlossene Einträge und Fehlerfälle.
- Kontoverwaltung: Rolle `watchbook_object_lead` und Objektzuordnung sind in `AccountSecurity.tsx` bedienbar.

### Datenmodell

Die additive Migration `078_watchbook_professionalization.sql` ergänzt:

- nullable Felder `subject`, `revision_reason` sowie Check-Constraints für Hash-/HMAC-Versionen an `watchbook_revisions`;
- die Fachrolle `watchbook_object_lead` mit ausschließlich `site`-scopeigen Rechten;
- `source_type='watchbook'` für Maßnahmen in `operations_measures`;
- `watchbook_documents` als DMS-Links und `watchbook_handover_links` zu `handover_records`, beide mit erzwungener RLS;
- Indizes für Berlin-Datum, Objekt, Revisionen, Audit und Wachbuch-Maßnahmen.

Applied Migrationen und bestehende Daten wurden nicht verändert.

## 3. Verifizierung – tatsächlich ausgeführte Läufe

| Prüfung | Ergebnis |
|---|---|
| `npm run lint` | grün |
| `npm run typecheck` (Backend + Frontend) | grün |
| Backend `npm test -- --runInBand` mit `POSTGRES_TEST_DATABASE_URL` | **94/94 Suites, 979/979 Tests bestanden** |
| Frontend `npm test` | **24/24 Dateien, 273/273 Tests bestanden** |
| `npm run build` | grün; nur Vite-Hinweis auf Chunk >500 kB |
| Migration 078 auf frischer PostgreSQL-16-Datenbank | 78 Migrationen angewendet; zweiter Lauf: 0 Migrationen |
| PostgreSQL-Integrationstests | 3/3 bestanden (Tenant-Isolation, Revisions-Immunität, Migration 078) |
| Wachbuch-E2E gegen lokalen Compose-Stack | **3/3 bestanden** |

Die E2E lief gegen den isolierten Fixture-Tenant mit echtem Login, echtem Objekt, echter Kategorie/Priorität, echtem revisionssicheren Eintrag und echter Maßnahme. Sie prüfte Kennzahlen, Filter, CSV-Export, Integritätsprüfung, Maßnahmenanlage inklusive Historie und die Browseransicht mit Verknüpfungsdialogfenstern. Die Maßnahme wurde zum Abschluss storniert und das E2E-Objekt dekommissioniert; der Wachbucheintrag bleibt bewusst als revisionssicherer Beleg erhalten.

### Während der Abnahme gefunden und behoben

1. Die Migration enthielt einen PostgreSQL-Syntaxfehler im Berlin-Datum-Index (`::date` ohne Klammer um den Ausdruck). Der Fehler wurde durch den echten Migrationslauf gefunden, korrigiert und erneut validiert.
2. `GET /watchbook/summary` berechnete Kennzahlen, sendete aber keine Antwort. Behoben und mit HTTP-Test gegen Regression gesichert.
3. Die Freitextsuche fand neu angelegte Einträge nicht, weil `subject` und `revision_reason` nicht durchsucht wurden. Behoben und per Unit- und E2E-Test gesichert.
4. Export und Integritätsprüfung schrieben Nicht-UUID-Werte (`'export'`, `'integrity'`) in `audit_events.entity_id` und lieferten HTTP 500. Behoben; Audit-Einträge verwenden jetzt `watchbook_report` / `watchbook_integrity_check` mit UUID oder `NULL`.
5. Ein Frontend-Test nutzte `Array.prototype.at`, das nicht im ES2020-Lib-Ziel des Projekts enthalten ist und den Docker-Build brach. Ersetzt durch einen kompatiblen Zugriff.

## 4. Sicherheits- und Integritätsinvarianten

- Objektberechtigungen werden serverseitig aus Rollen, Permission Grants und Objektzuordnungen abgeleitet. Die UI zeigt nur Optionen, sie entscheidet nicht über Zugriff.
- Alle neuen Verknüpfungstabellen haben Mandanten-FKs und `FORCE ROW LEVEL SECURITY`.
- Revisionen bleiben append-only; der bestehende Trigger verhindert Update/Delete.
- `closed → open` bleibt verboten.
- Audit-Ereignisse bleiben erhalten; es gibt keine Lösch- oder Retention-API für Wachbucheinträge ohne freigegebene Policy.
- Maßnahmen liegen in `operations_measures`, Anhänge im DMS, Übergaben in `handover_records`; das Wachbuch speichert nur Verknüpfungen.

## 5. Bekannte Einschränkungen und offene Punkte

- `WATCHBOOK_HASH_SECRET` ist nicht gesetzt. Der HMAC ist in diesem Zustand bewusst fail-open; ohne sichere Schlüsselverwaltung ist keine kryptografische Fälschungssicherheit gegeben. Eine Key-ID und Schlüsselrotation gibt es noch nicht.
- Die Gesamtintegritätsprüfung prüft bei `site`/`own` nur sichtbare Einträge. Die Kettenkontinuität wird dort bewusst nicht gegen ausgeblendete Einträge geprüft.
- Exporte sind auf 200 Zeilen begrenzt; für größere Auswertungen ist keine Hintergrundverarbeitung vorhanden.
- Suche mit führendem Wildcard und sehr tiefe `OFFSET`-Seiten können bei großen Datenmengen performancekritisch werden.
- `hasPermission()` in `frontend/src/lib/api.ts` prüft nur Legacy-`permissions`, nicht `permissionGrants`. Die UI darf daraus keine endgültige Objektberechtigung ableiten; maßgeblich ist das Backend.
- Der Legacy-Endpunkt `GET /customer-reports/watchbook` selektiert weiterhin Freitext und Autoren-E-Mail. Die sichere Snapshot-Projektion liegt in `customer-report-domain.ts`; eine Vereinheitlichung ist separat zu bewerten.
- Full-Testlauf ohne `POSTGRES_TEST_DATABASE_URL` überspringt die DB-Integrationstests; die Ergebnisse oben stammen aus dem Lauf mit gesetzter Variable.
- Der Vite-Build meldet einen Chunk über 500 kB. Das ist ein Hinweis, kein Fehler; Code-Splitting ist nicht Teil dieses Changesets.

## 6. Lieferumfang und Status

Geänderte bzw. neue Dateien dieses Changesets:

- Backend: `src/routes/watchbook.ts`, `src/services/watchbook-integrity.ts`, `src/services/watchbook.ts`, `src/routes/auth.ts`, `src/services/auth.ts`, `src/types/models.ts`, `src/openapi.ts`
- Datenbank: `migrations/078_watchbook_professionalization.sql`
- Frontend: `src/pages/Watchbook.tsx`, `src/pages/AccountSecurity.tsx`, `src/lib/api.ts`, `src/lib/status.ts`, `src/styles/watchbook.css`
- Tests: `backend/tests/watchbook.test.ts`, `backend/tests/watchbook-integrity.test.ts`, `backend/tests/watchbook.integration.test.ts`, `backend/tests/watchbook-routes.test.ts`, `frontend/tests/watchbook.test.tsx`, `e2e/watchbook.spec.ts`
- Doku: dieser Bericht

Die Änderungen wurden als `825e03d` committet und auf `origin/feature/watchbook-professionalization` gepusht. PR [#84](https://github.com/Xonni-star/SecurityOps-Platform/pull/84) ist offen und wartet auf Review; ein Merge erfolgt ohne Freigabe nicht. `iptv-android/` bleibt ausdrücklich ausgeschlossen.

## 7. Fazit

Die Wachbuch-Professionalisierung ist fachlich und technisch umgesetzt und mit echten Daten, echter PostgreSQL, echten HTTP-Aktionen und echter Browserabnahme geprüft. Die dabei aufgetretenen Fehler wurden behoben und durch Tests abgesichert. Die verbleibenden Punkte betreffen vor allem HMAC-Schlüsselverwaltung, Performance bei sehr großen Datenmengen und die Legacy-Kundenbericht-Schnittstelle; sie sind hier transparent dokumentiert und nicht als erledigt ausgegeben.

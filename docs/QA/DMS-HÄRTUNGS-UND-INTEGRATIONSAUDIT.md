# DMS-Härtungs-, Sicherheits-, Integrations-, Performance- und Datenbankaudit

## 1. Auftrag, Branch und Grenzen

Dieses Audit prüft den gemergten Stand `origin/master` / `883fdfb` (Merge von PR [#74]) im Hinblick auf referenzielle Integrität, Rechte- und Freigabegrenzen, Stage-2-Integration, Erinnerungen, Export- und Uploadsicherheit, Frontend-Verhalten sowie Performance der DMS-Listen- und Exportabfragen.

Arbeitsbranch: `feature/dms-hardening-integration-audit`. Der Branch wurde von `origin/master` abgezweigt. Die Änderungen liegen als Review-PR gegen `master` bereit; ein Merge erfolgt nicht eigenmächtig.

Nicht durchgeführt wurden:

- keine Produktionsmigration, kein Deployment und keine Produktivdatenänderung,
- keine Manipulation von Audit-Einträgen, Rollen oder Rechten in Produktivsystemen,
- keine Umgehung einer Sicherheitsprüfung und keine Abschwächung von Berechtigungen,
- keine Änderung unter `iptv-android/`,
- keine Verifikation in einer echten Zielumgebung (Produktivbetrieb, anderer Mandant, echter Virenscanner oder echter Provider).

Alle Nachweise stammen aus lokalen, isolierten Testdatenbanken, gemockten Providern, automatisierten Tests und einer praktischen Browserprüfung gegen eine lokal gestartete Anwendung.

## 2. Referenzstand und Methodik

Der Ausgangsstand wurde mit `origin/master` bei `883fdfb` festgehalten. PR [#74] war bereits gemergt (`merged: true`, https://github.com/Xonni-star/SecurityOps-Platform/pull/74) und wurde nicht verändert.

Vorgehen:

1. Bestehende Migrationsdateien wurden wegen des Checksum-Schutzes nicht verändert. Korrekturen liegen ausschließlich in der additiven Migration `backend/migrations/074_dms_referential_hardening.sql`.
2. Für jeden Befund wurde zuerst ein reproduzierbarer, fehlschlagender Test bzw. ein `EXPLAIN (ANALYZE)`-Plan erstellt und danach die Ursache behoben.
3. Datenbankintegrität wurde gegen `postgres://securityops:securityops@localhost:5432/securityops_qa_test` geprüft.
4. Performance wurde gegen frisch migrierte, isolierte Datenbanken mit 1.000, 10.000 und 50.000 Dokumenten gemessen; zusätzlich wurde ein Kaltstart ohne aktuelles `ANALYZE` reproduziert.
5. Die Browserprüfung erfolgte praktisch mit den Rollen Admin, Viewer und Operator in der lokalen Oberfläche; die Konsole blieb ohne DMS-Fehler.

Bewertungsskala:

- **P0** – Datenschutz-/Integritätsverlust oder nicht autorisierter Schreibzugriff im Normalbetrieb.
- **P1** – konkrete Rechts-/Rechteverletzung, Datenverlust oder Ausfall eines Kernprozesses.
- **P2** – erheblicher Qualitäts-, Konsistenz- oder Performancefehler mit reproduzierbarem Nachweis.
- **P3** – Spezifikationslücke, Komfort- oder Randfallthema ohne unmittelbaren Datenverlust.

## 3. Ergebnisübersicht

| Bereich | Befunde | Priorität | Status |
|---|---|---|---|
| Referenzielle Integrität / Migration | `ON DELETE SET NULL` in `063/067/071/073`, `069:27_CHECK`, Holds, partielle Indizes | P1/P2 | implementiert, automatisiert getestet |
| Freigabe und Löschkaskaden | Self-Approval, Site-Re-Check, Direktstatus, Holds in `changeDocumentState()` | P0/P1 | implementiert, automatisiert getestet |
| Upload-Atomarität und Sperren | Auditfehler nach Receipt-Commit, generische Richtliniensperren | P1 | implementiert, automatisiert getestet |
| Stage 2 | Richtlinien-Sperren, Hold-Race, Eskalation, verwaiste Aufgaben, Truncation | P1/P2 | implementiert, automatisiert getestet, teils browser-geprüft |
| Erinnerungen / Worker | doppelte Eskalation, falsche Lease-Verwendung, überlappende Ticks | P1/P2 | implementiert, automatisiert getestet |
| Suche / Export / Upload | Datumsgrenzen, CSV-Injektion, Dateinamen, MIME-Grenzen, Rate-Limits | P1/P2/P3 | implementiert, automatisiert getestet, teils browser-geprüft |
| Performance | Kaltstart-Explosion der Filteroptionen und Aggregation | P2 | implementiert, automatisiert getestet, lokal gemessen |
| Frontend | Upload-Typen, Größenprüfung, Content-Disposition, Anzeige | P2/P3 | implementiert, automatisiert getestet, browser-geprüft |
| E2E-Fixture | Mitarbeiter nicht am Isolationsobjekt zugeordnet | P3 | implementiert, automatisiert getestet |
| Zielumgebung | keine echte Zielumgebung geprüft | – | nicht verifiziert |

Die wichtigsten Nachweise:

- Domain-Before: `domain-before.log` mit 2 Fehlern, `domain-before2.log` mit 3 Fehlern; danach `domain-after.log` mit **35 bestandenen Tests**.
- Security-Before: `security-before3.log` mit 5 Fehlern; danach `security-after.log` mit **39 bestandenen und 10 übersprungenen Tests**.
- Reminders-Before: `reminders-before.log` mit 4 Fehlern; danach `reminders-after.log` mit **4 bestandenen Tests**.
- FK-Before/After: `dms-fk-before.log` 7 Fehler, `dms-fk-after.log` 1 Fehler, `dms-fk-after2.log` **10 bestandene PostgreSQL-Integrationstests**.
- Query-Before/After: `query-before.log` 13 Fehler, `query-after.log` 2 Fehler, `query-perf-test2.log` **16 bestandene Tests** inklusive Performance-Regressionsschutz.
- Stage-2-Before/After: `stage2-before.log` und `followup-before.log` jeweils 10 Fehler, danach `focused-after3.log` **36 bestanden** und `followup-after1.log` **45 bestanden**; die isolierte Härtungssuite umfasst 17 Tests.
- Frontend-Upload-Before/After: `frontend-hardening-before.log` 9 Fehler, `frontend-hardening-after.log` **10 bestandene Tests**.
- DMS-E2E: Der erste 17/17-Lauf (`e2e-dms-final-after-build.log`) nutzte unbemerkt einen veralteten lokalen API-Prozess. Nach Neustart mit dem finalen Build und den CI-Diensten: **17/17** in `e2e-dms-fresh-server.log` und **70/70** im vollständigen E2E-Lauf `e2e-full-fresh-services.log`.
- Backend-Gesamtsuite: **850/850 bestanden** im ruhigen Endlauf `backend-final-quiet.log`. Ein früherer 5-Sekunden-Timeout von `tests/keys-rls.integration.test.ts` trat nur unter paralleler Lastmessung auf und ist kein DMS-Befund.
- Frontend-Gesamtsuite: **227/227 bestanden** mit zwei Workern; Zeitüberschreitungen bei 21 Workern traten nur unter paralleler Lastmessung auf und sind keine DMS-Regression.

## 4. Referenzielle Integrität und Migration 074

### Befund DB-1 (P1) – falsche `ON DELETE`-Ziele

In `063/067/071/073` waren Fremdschlüssel so definiert, dass beim Löschen eines Stammdatensatzes nicht die DMS-Beziehung, sondern ein anderer, fachlich tragender Wert auf `NULL` gesetzt wurde. Bei Kunden führte dies zu `23514`-Check-Verletzungen; bei Richtlinien gingen Holds verloren.

Erster reproduzierbarer Fehlschlag: `backend/tests/dms-referential-integrity.integration.test.ts`

- `löst einen Kunden samt Dokumenten-Kategorie konsistent`
- `löst eine verwendete Aufbewahrungsrichtlinie nicht stillschweigend auf`

Korrektur: `074_dms_referential_hardening.sql` setzt die Fremdschlüssel mit expliziten `ON DELETE SET NULL (<spalte>)`-Listen neu. `tenant_id` wird niemals nullbar. Zusätzlich wird die nicht validierte `069:27_CHECK` ersetzt und werden teilweise Unique-Indizes für idempotente Löschvorschläge ergänzt.

### Befund DB-2 (P2) – fehlende Eindeutigkeit und Indizes

Löschvorschläge konnten mehrfach angelegt werden, und häufige Filterpfade hatten keinen passenden Teilindex.

Erster reproduzierbarer Fehlschlag:

- `M16: Migration 074 ergänzt einen teilweisen Unique-Index ohne Datenverlust` (`dms-stage2-hardening.test.ts`)
- `belässt keine Zeile mit manipuliertem Mandanten in den geprüften DMS-Tabellen` (`dms-referential-integrity.integration.test.ts`)

Korrektur: partielle Unique-Indizes in `074`, `ON CONFLICT ... DO NOTHING` im Erzeugungspfad und Mandanten-Gleichheit in den geprüften Beziehungen.

## 5. Domänen- und Freigabe-Härtung

### H1 / H2 (P0) – Selbstfreigabe und Site-Re-Check

Ein Hochlader bzw. Einreicher konnte seine eigene Akte freigeben; bei der Freigabe wurde die Objektberechtigung nicht mehr gegen den gesperrten Datensatz geprüft. Auch Systemadministratoren durften die eigene Hochladung nicht zurückgeben.

Erste fehlschlagende Tests (`dms-approval.test.ts`):

- `blocks a submitter from approving a document uploaded by somebody else`
- `blocks a system administrator from returning their own upload for revision`
- `re-evaluates site authorization on the locked document before approval`

Korrektur: `backend/src/routes/dms.ts` prüft `submitted_by`/`uploaded_by` und `approved_by` unabhängig von der Admin-Rolle und führt die `siteAccess(..., 'dms:approve')`-Prüfung nach `FOR UPDATE` auf dem gesperrten Datensatz aus.

### H3 (P1) – Auditfehler nach Idempotenz-Commit

In einem separaten Domänenausschnitt wurde dieselbe Kurz-ID H1 für einen anderen Befund verwendet: Ein Auditfehler nach dem Commit einer Idempotenzquittung hinterließ eine erfolgreiche Quittung, obwohl der Blob nicht mehr vorhanden war.

Erster fehlschlagender Test (`dms-upload.test.ts`): `does not commit the idempotency receipt when the upload audit fails`. Zusätzlich: `does not commit the version receipt when the version audit fails`.

Korrektur: `runIdempotentMutation()` in `dms.ts` führt Virenscan und `recordAudit(..., tx)` vor dem Commit aus; bei Auditfehler werden sowohl Quittung als auch Blob zurückgerollt.

### H4 (P1) – generische Richtliniensperren im Aufbewahrungslauf

Ein weiterer Domänenbefund nutzte dieselbe Kurz-ID H2: `document_type IS NOT DISTINCT FROM NULL` ignorierte Richtlinien ohne Typbindung, sodass fällige Versionen trotz Sperre gelöscht werden konnten.

Erster fehlschlagender Test (`dms-retention-backup.test.ts`): `berücksichtigt auch generische Richtliniensperren im Aufbewahrungslauf`.

Korrektur: `changeDocumentState()` und `retention/apply` in `dms.ts` sowie `hasPolicyHold()` in `dms-stage2.ts` verwenden `bool_or(p.legal_hold)` / `bool_or(p.deletion_hold)` über alle passenden Richtlinien.

### M1 / M2 (P2) – Datumsgrenzen

`created_from/created_to` und Prüfstatusvergleiche nutzten UTC statt `Europe/Berlin` und damit über DST-Grenzen hinweg falsche Kalendertage.

Erste fehlschlagende Tests (`dms-query-hardening.test.ts`):

- `M1: created_from/to nutzt echte Europe/Berlin-Kalendertage im Winter`
- `M1: created_from/to nutzt echte Europe/Berlin-Kalendertage im Sommer`
- `M2: Prüfstatus-Vergleiche nutzen über die DST-Grenze hinweg Berliner Kalendertage`

Korrektur: (`now() AT TIME ZONE 'Europe/Berlin')::date` und ein gemeinsamer `dmsTodaySql`-Ausdruck in allen Vergleichspfaden.

### M7 (P2) – Zustellstatus

Ein späterer Fehlversuch konnte einen bereits zugestellten Erinnerungszustand überschreiben.

Erster fehlschlagender Test (`dms-stage2-hardening.test.ts`): `M7: zugestellte Erinnerungen gewinnen auch hinter einer späteren Fehlzustellung`.

Korrektur: Der Zustellstatus wird monolithisch aus den tatsächlichen Provider-Ereignissen abgeleitet; bereits zugestellte Einträge bleiben erhalten.

### M9 / M10 (P2) – Idempotenz und Abschlussrace

Unterschiedliche Aufgaben-Payloads wurden trotz gleicher Idempotenz-ID wiedergegeben; beim Abschluss wurden DMS-Quellen nicht erneut gesperrt geprüft.

Erste fehlschlagende Tests (`dms-stage2-hardening.test.ts`):

- `M9: unterschiedliche Aufgabenpayloads erzeugen keine idempotente Wiedergabe`
- `M10: Abschluss prüft DMS-Quellen mit FOR UPDATE erneut und normalisiert nfc`

Korrektur: Payload-Hash in der Idempotenzprüfung und `FOR UPDATE`-Re-Prüfung der verknüpften DMS-Quellen beim Abschluss.

### M12 (P2) – policy-basierter Endtermin

Der Aufbewahrungslauf berücksichtigte den aus der Richtlinie berechneten Endtermin nicht.

Erster fehlschlagender Test (`dms-query-hardening.test.ts`): `M12: der Aufbewahrungslauf berücksichtigt den policy-basierten Endtermin`.

Korrektur: Der wirksame Endtermin wird aus `policy_days`, `valid_until` und `retention_until` abgeleitet.

### M14 (P3) – Spezifikationslücke

Es wurden ausschließlich Kalendertage gefunden; eine fachliche Schieberegel (z. B. auf den nächsten Werktag) ist im Repo nicht dokumentiert und nicht ableitbar. Deshalb bleibt M14 eine bewusst offene P3-Spezifikationslücke. Es wurde keine eigene Fachregel erfunden.

## 6. Sicherheitshärtung

### Befund S1 (P0) – Rechteaufweitungen in Stage 2

Aufgaben konnten ohne passende Dokumentenberechtigung angelegt, gelesen und geschlossen werden; die Aufgabenhistorie war standortgebunden nicht abgesichert; Employee-Zuordnungen wurden nicht gegen das Zielobjekt geprüft.

Erste fehlschlagende Tests (`security-before3.log`, `dms-stage2.test.ts`):

- `erstellt eine DMS-Aufgabe idempotent und protokolliert die Erstellung`
- `filtert Aufgaben auch auf die Dokumentenberechtigung des standortgebundenen Lesers`
- `verweigert die Aufgabenhistorie außerhalb des zugelassenen Standorts`
- `verlangt für standortgebundene Aufgaben eine Mitarbeiterzuordnung am Zielobjekt`

Korrektur: `authorizedDocumentClauses()` in `tasks/query`, `siteAccess(..., 'dms:read')` in `tasks/:id/history`, Employee-Object-Assignment und `ON CONFLICT ... DO NOTHING` in `dms-stage2.ts`.

### Befund S2 (P1) – Systemadmin-Ausnahme bei `return-for-revision`

Die Systemadministratorrolle durfte die eigene Hochladung zur Revision zurückgeben. Die Ausnahme wurde entfernt.

Erster fehlschlagender Test: `blocks a system administrator from returning their own upload for revision` (`dms-approval.test.ts`).

### Befund S3 (P1) – Rechtesperren in `changeDocumentState()`

Eine Richtliniensperre blockierte Archivierung und Löschfreigabe nicht, wenn die Sperre zwischen Prüfung und Commit gesetzt wurde.

Erste fehlschlagende Tests:

- `blockiert Archivierung auch durch eine Richtlinien-Rechtssperre` (`dms-stage2.test.ts`)
- `N2: eine zwischen Prüfung und Commit gesetzte Rechtssperre verhindert die Archivierung` (`dms-stage2-hardening.test.ts`)
- `N2: eine zwischen Prüfung und Commit gesetzte Rechtssperre verhindert die Löschfreigabe` (`dms-stage2-hardening.test.ts`)

Korrektur: Sperren werden in `changeDocumentState()` mit `FOR UPDATE` und `bool_or`-Policy-Ausdrücken geprüft; eine Sperre beliebiger passender Richtlinie verhindert den Statuswechsel.

### Befund S4 (P2) – fehlende DMS-Rate-Limits

DMS-Mutationen und -Exporte hatten keine eigene Grenze. Neue Grenzen in `dms.ts`; first failing tests:

- `begrenzt DMS-Mutationen pro Benutzer, ohne die globale API-Grenze zu erhöhen`
- `begrenzt DMS-Exporte pro Benutzer` (`dms-query-hardening.test.ts`)

## 7. Stage-2-Arbeitsbereiche

### N1 (P1) – verdeckte Richtliniensperre

Eine allgemeine Sperre wurde von einer neueren typspezifischen Richtlinie verdeckt. Erster fehlschlagender Test: `N1: eine allgemeine Richtliniensperre wird nicht von einer neueren Typspezifischen verdeckt` (`dms-stage2-hardening.test.ts`). Korrektur: `bool_or` über alle passenden Richtlinien statt `LIMIT 1`.

### N2 (P1) – Hold-Race

Siehe S3. Zusätzlich werden Holds beim Löschen einer Richtlinie nicht mehr verloren.

### N3 / N4 (P2) – Truncation und verwaiste Aufgaben

Bei genau 5.000 Zeilen wurde fälschlich `truncated=true` gemeldet; Aufgaben ohne Dokumentverknüpfung verschwanden aus der DMS-Abfrage.

Erste fehlschlagende Tests:

- `N3: der Aktivitätsexport meldet bei genau 5000 Zeilen keine Kürzung`
- `N4: Aufgaben ohne Dokumentverknüpfung bleiben in der DMS-Abfrage sichtbar`

Korrektur: `exportLimit + 1` als Grenze und `LEFT JOIN` für Dokumentverknüpfungen.

### M3 / M4 / M5 / M11 / M13 / M16 (P2) – Semantik und Audit

- `M3: Aktivitätsberichte verwenden nur gefilterte Dokumente und melden die echte Zeilenzahl`
- `M4: Archivfilter und Anzeige verwenden denselben Ablaufausdruck`
- `M5: Archivklassifikation nutzt die tatsächliche Fassungslage`
- `M11: Rechtssperren liefern die klassifizierte Fassungslage des Dokuments`
- `M13: Eskalationsbestätigung setzt acknowledged_at der Eskalationserinnerung` mit `event_type='dms.escalation.raised'` und `review_status='due'`
- `M16: Löschvorschläge ohne Version sind idempotent und auditieren nur die Neuanlage`

Alle Tests liegen in `backend/tests/dms-stage2-hardening.test.ts` und sind nach der Korrektur grün.

### E2E-1 (P3) – fehlende Objektzuordnung im Isolationsobjekt

Der CI-Lauf von PR #75 (`browser-e2e`) schlug mit `Zugewiesene Aufgabe: HTTP 400 {"error":"Mitarbeiter nicht am Zielobjekt zugeordnet"}` fehl. Die neue serverseitige Prüfung für Aufgabenzuordnungen verlangt eine echte Objektzuordnung; die E2E-Fixture hatte den Mitarbeiter jedoch nur am Fixture-Objekt, nicht am eigens für den Lauf angelegten Isolationsobjekt zugeordnet. Ein lokaler 17/17-Lauf hatte dies verdeckt, weil er gegen einen veralteten API-Prozess ohne die neue Prüfung lief.

Erster fehlschlagender Test: `e2e/dms.spec.ts:517 › DMS-Ausbaustufe 2 – echte API-Abläufe › 06 Zuweisung: verantwortliche und betroffene Mitarbeitende` (CI-Retry ebenfalls fehlgeschlagen).

Korrektur: Der Test legt vor der Aufgabenerstellung über `POST /api/v1/employees/:id/object-assignments` eine reale Zuordnung zum Isolationsobjekt an. Nach Neustart des API mit dem finalen Build und den CI-Diensten: `e2e-dms-fresh-server.log` 17/17 und `e2e-full-fresh-services.log` 70/70. Die Produktionslogik wurde nicht abgeschwächt; lediglich die Test-Fixture wurde realistischer.

## 8. Erinnerungen und Worker-Leases

### M6 (P1) / M8 (P2) – doppelte Eskalation und Lease-Fehler

Gültigkeits- und Prüffristen wurden mit demselben Schlüssel eskaliert; bestätigte oder gelöste Eskalationen wurden erneut gesetzt. Der Worker nutzte nicht die übergebenen Lease-Token, gab fremde Leases frei und ließ überlappende Ticks zu.

Erste fehlschlagende Tests (`reminders-before.log`, `dms-reminders-hardening.test.ts`):

- `eskaliert Gültigkeit und Prüfung getrennt mit jeweiliger Frist im Schlüssel und Text`
- `setzt bestätigte und gelöste Eskalationen nicht erneut auf escalated`
- `verwendet übergebene Lease-Token für Acquisition und Release`
- `überspringt überlappende Ticks und gibt nur die eigene Lease frei`

Korrektur in `backend/src/services/dms-reminders.ts` und `worker-lease.ts`: gestaffelte Ereignisschlüssel, Respekt vor `acknowledged_at`/`resolved_at`, explizite Tokenverwendung und Tick-Überlappungsschutz. Danach 4/4 Tests grün.

## 9. Export-, Upload- und Dateinamen-Härtung

### N5 (P2) – CSV-Injektion

Filterwerte konnten in einer neuen Zeile eine Tabellenkalkulationsformel einleiten. Erster fehlschlagender Test: `N5: Filterwerte können keine CSV-Formel in eine neue Zeile schmuggeln` (`dms-query-hardening.test.ts`). Korrektur: exportiertes `csvCell()` in `reporting-domain.ts` und Verwendung in `dms.ts`.

### M15 (P3) – Downloadnamen

Download und Vorschau verwendeten nicht den Originaldateinamen mit Versionssuffix bzw. ergänzten bei fehlender Endung nicht den MIME-Typ. Erste fehlschlagende Tests:

- `M15: der Download benutzt den Originaldateinamen mit Versionssuffix`
- `M15: die Vorschau ergänzt bei fehlender Endung die zum MIME-Typ passende`
- `M15: exportiert eine stabile Hilfsfunktion für Dateinamen` (`dms-query-hardening.test.ts`)

### N6 (P2) – `review_status=due`

`due` wurde mit `pending_approval` vermischt und lieferte/ zählte die falsche Menge. Erster fehlschlagender Test (`dms-query-hardening.test.ts`): `N6: review_status=due zählt und liefert nur fällige/überfällige Prüfungen`. Korrektur: eigener `case 'due'` in `loadDmsDocuments()` mit Berlin-Kalendertag.

### M17 / Upload-Grenzen (P2)

Der Client bot MIME-Typen an, die der Server ablehnt, und prüfte Größe/Typ erst nach Base64-Konvertierung. Erster fehlschlagender Test: `bietet beiden Datei-Inputs genau die serverseitig erlaubten Typen an` (`frontend/tests/dms-upload-hardening.test.tsx`). Korrektur in `frontend/src/pages/Dms.tsx`: gemeinsame Typ-/Größenkonstante, Prüfung vor Konvertierung und saubere `Content-Disposition`-Auswertung.

## 10. Frontend-Härtung

Zehn neue Frontend-Tests in `frontend/tests/dms-upload-hardening.test.tsx` decken 50-MiB-Grenze, MIME-Whitelist, beide Datei-Inputs, Version-Upload, Base64-Reihenfolge, Download- und Vorschauname sowie den Fallback ohne Header ab. Die Tests sind automatisiert grün. Zusätzlich wurden die Rollenansichten im Browser praktisch geprüft (siehe Abschnitt 13).

## 11. Performance

### PERF-1 (P2) – Kaltstart-Explosion der DMS-Abfragen

Nach einem Bulk-Load ohne frisches `ANALYZE` stand `reltuples=-1`. Der Planner schätzte `dms_documents`-Scans auf eine Zeile und wählte Nested Loops mit `actual rows=50000 loops=1` je Filteroption. Der erste `EXPLAIN (ANALYZE)`-Plan lag bei **189.876,431 ms**.

Erster reproduzierbarer Fehlschlag: `P2: Filteroptionen bleiben ohne frische Tabellenstatistiken mastergetrieben` (`backend/tests/dms-query-hardening.test.ts`).

Korrekturen in `loadDmsAggregates()` / `backend/src/routes/dms.ts`:

1. Filteroptionen reduzieren zuerst die Fremdschlüsselwerte aus den autorisierten Dokumenten (`SELECT DISTINCT ...`) und joinen erst danach die Stammdaten. Damit entstehen keine Nested Loops mehr pro Stammdatensatz.
2. Die Aggregation nutzt `counted AS MATERIALIZED` und liest die letzte Fassung über den Fassungsindex pro Dokument statt eine `DISTINCT-ON`-Menge mehrfach zu erzeugen.
3. Zusätzliche `EXISTS`-Varianten wurden verworfen, weil sie das gleiche Problem in die korrelierte Unterabfrage verlagern.

Ein separater, zuerst falsch interpretierter Messlauf nutzte eine veraltete `dist/server.js`. Nach `npm run build` und erneutem Lastlauf sind die Werte in `perf-results.csv` belastbar. Der reine Kaltstart-Plan liegt bei **1.080,707 ms** (vorher 189.876,431 ms), die Filteroptionen damit bei unter zwei Sekunden statt über drei Minuten.

Finale Lastmessung (1.000 / 10.000 / 50.000 Dokumente, isolierte Datenbank, gebauter Server):

| Dokumente | Query (s) | Export (s) | Exportzeilen | Gesamt | gekürzt | Historie (s) |
|---:|---:|---:|---:|---:|:---:|---:|
| 1.000 | 0,128061 | 0,199800 | 1.000 | 1.000 | nein | 0,047549 |
| 10.000 | 0,259074 | 0,659583 | 5.000 | 10.000 | ja | 0,056661 |
| 50.000 | 0,671912 | 0,554452 | 5.000 | 50.000 | ja | 0,029830 |

Diese Werte stammen aus dem ungestörten Abschlusslauf `perf-run-clean.log` / `perf-results.csv` nach dem Rebuild. Ein zwischenzeitlicher Lauf mit parallelen Backend-/Frontend-Gesamtsuites zeigte bei 50.000 Dokumenten einen Ausreißer von 1.196 s; derselbe Lastfall liegt ohne Ressourcenkonkurrenz bei 0,672 s. Zusätzlich wurde der Kaltpfad mit deaktiviertem Autovacuum und `reltuples=-1` in `perf-stale-repro.log` mit 0,589 s bei 50.000 Dokumenten bestätigt. Die warm gemessenen Werte nach Statistikaktualisierung lagen bei `query=0,243861 s` und `export=0,478838 s`.

## 12. Reproduzierbare Before/After-Nachweise

| Nachweis | Vorher | Nachher |
|---|---:|---:|
| `domain-before.log` / `domain-after.log` | 2 Fehler / 34 Tests | 35 bestanden |
| `domain-before2.log` / `domain-after.log` | 3 Fehler / 35 Tests | 35 bestanden |
| `security-before3.log` / `security-after.log` | 5 Fehler / 27 Tests | 39 bestanden, 10 übersprungen |
| `reminders-before.log` / `reminders-after.log` | 4 Fehler / 4 Tests | 4 bestanden |
| `dms-fk-before.log` / `dms-fk-after2.log` | 7 Fehler, danach 1 Fehler | 10 bestanden |
| `query-before.log` / `query-perf-test2.log` | 13 Fehler, Kaltstart-Plan 189.876 ms | 16 bestanden, Kaltplan 1.081 ms |
| `stage2-before.log` / `focused-after3.log` | 10 Fehler | 36 bestanden; isolierte Härtung 17 bestanden |
| `frontend-hardening-before.log` / `frontend-hardening-after.log` | 9 Fehler, falsche MIME-/Größenprüfung | 10 bestanden |
| DMS-E2E / Gesamt-E2E | CI: 1 Fehler (E2E-1), lokaler 17/17-Lauf gegen veralteten API-Prozess | 17/17 gegen frischen Build, 70/70 Gesamt-E2E |
| Root `npm run typecheck` | – | bestanden |
| Root `npm run build` | – | bestanden, nur bekannter Chunk-Size-Hinweis |
| Root `npm run lint` | – | bestanden |
| Backend-Gesamtsuite (`backend-final-quiet.log`) | 5-s-Timeout unter Parallellast | 850/850 bestanden im ruhigen Endlauf |
| Frontend-Gesamtsuite (`frontend-all-final2.log`) | 13 Timeouts bei 21 Workern unter Parallellast | 227/227 mit 2 Workern |

Kein Test wurde entfernt oder abgeschwächt. Die neuen Tests ergänzen die bestehenden Suites; bestehende Tests wurden nur um zusätzliche Regressionen erweitert.

## 13. Praktische Browserprüfung

Die Oberfläche wurde praktisch in einer lokal gestarteten Anwendung mit den Rollen Admin, Viewer und Operator geprüft.

- Admin: DMS-Übersicht, Kennzahlen, Filter, Detailansicht und Freigaben; Screenshot `docs/QA/screenshots/dms-audit-admin-dms.jpeg`.
- Viewer: Lesebestätigung und beschränkte Aktionen; Screenshot `docs/QA/screenshots/dms-audit-viewer-dms.jpeg`.
- Operator: Upload- und Bearbeitungspfad ohne Browserkonsole-Fehler.
- Browserkonsole: keine DMS-bezogenen Fehlermeldungen.
- E2E: `npm run test:e2e -- e2e/dms.spec.ts` mit isolierter Fixture gegen den frisch gestarteten finalen Build, 17/17 bestanden (`e2e-dms-fresh-server.log`); vollständiger Lauf `npm run test:e2e` 70/70 (`e2e-full-fresh-services.log`).

Die Browserprüfung ist eine praktische Prüfung in der lokalen Entwicklungsumgebung. Sie ist **nicht** mit einer Verifikation in der echten Zielumgebung gleichzusetzen.

## 14. Verifikationsstufen und offene Punkte

| Aussage | Implementiert | Automatisiert getestet | Praktisch im Browser geprüft | In echter Zielumgebung verifiziert |
|---|:---:|:---:|:---:|:---:|
| FK-/CHECK-Korrekturen (074) | ja | ja (10) | nein | nein |
| Freigabe-/Site-/Self-Approval-Regeln | ja | ja | teilweise | nein |
| Stage-2-Sperren und Holds | ja | ja | teilweise | nein |
| Erinnerungen/Leases | ja | ja | nein | nein |
| CSV/Dateinamen/Rate-Limits | ja | ja | nein | nein |
| Frontend-Upload-Härtung | ja | ja | ja | nein |
| Performance-Kaltstart | ja | ja | nein | nein |
| E2E-Fixture Objektzuordnung | ja | ja (17/17, 70/70) | ja | nein |
| M14 Schieberegel | nein (offen) | nein | nein | nein |

Offene Punkte:

1. M14 bleibt eine P3-Spezifikationslücke ohne fachliche Schieberegel.
2. Der Ausreißer von 1.196 s in einem parallelen Lastlauf ist auf Ressourcenkonkurrenz zurückzuführen; der ungestörte Endlauf und der Kaltstart mit `reltuples=-1` sind grün. Eine echte Produktionslastmessung liegt nicht vor.
3. Die echte Zielumgebung (Produktionsmigration, echte Provider, echte Rollen) wurde nicht geprüft; dafür ist eine gesonderte Freigabe erforderlich.
4. Der einmalige Backend-Timeout in `keys-rls.integration.test.ts` ist kein DMS-Befund; der ruhige Endlauf ist mit 850/850 bestanden bestätigt.
5. Der rote CI-Check `browser-e2e` in PR #75 war ein Fixture- und Testumgebungsproblem (E2E-1), kein Produktionsfehler; die Korrektur ist lokal mit frischem Build und vollständigem E2E-Lauf bestätigt und wird im PR erneut durch CI geprüft.

## 15. After-Action-Meldung

1. Auditbranch `feature/dms-hardening-integration-audit` von `origin/master` `883fdfb` abgezogen; kein eigenmächtiger Merge.
2. Bestehende Migrationen wegen Checksum-Schutz unverändert gelassen.
3. Korrekturen in der additiven Migration `074_dms_referential_hardening.sql` gebündelt.
4. Falsche `ON DELETE SET NULL`-Ziele in `063/067/071/073` mit expliziten Spaltenlisten korrigiert.
5. `tenant_id` bleibt in allen geprüften Beziehungen nicht nullbar.
6. Nicht validierte `069:27_CHECK` ersetzt und Mandantenmanipulation getestet.
7. Verlorene Holds bei Richtlinienlöschung behoben.
8. Self-Approval und Site-Re-Check auch für Systemadministratoren gehärtet.
9. `return-for-revision`-Ausnahme für Systemadministratoren entfernt.
10. Richtliniensperren in `changeDocumentState()` und im Aufbewahrungslauf mit `FOR UPDATE` geprüft.
11. Stage-2-Aufgaben, Historie und Employee-Zuordnungen auf echte Dokumentenrechte zurückgeführt.
12. Eskalations-, Erinnerungs- und Lease-Zustände eindeutig und idempotent gemacht.
13. CSV-, Export-, Dateinamen- und Upload-Grenzen serverseitig und im Frontend vereinheitlicht.
14. DMS-Rate-Limits für Mutationen und Exporte ergänzt.
15. Performance-Kaltstart durch mastergetriebene Filteroptionen und materialisierte Aggregation behoben; Regressionstest ergänzt.
16. Bericht, Screenshots, E2E-Fixture-Korrektur und Review-PR ohne Produktions-, Deploy- oder Audit-Datenänderung erstellt.

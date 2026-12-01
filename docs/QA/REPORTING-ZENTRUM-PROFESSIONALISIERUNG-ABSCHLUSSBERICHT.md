# Reporting-Zentrum – Professionalisierung: Abschlussbericht

**Branch:** `feature/reporting-zentrum-professionalisierung`  
**Ausgangsbasis:** `origin/master` `2dfb832`  
**Zeitzone:** `Europe/Berlin`  
**Sprache:** durchgehend Deutsch  
**Stand:** 29. November 2026

## 1. Ziel und Scope

Das bestehende Reporting-Zentrum mit den Modulen **A–M** wurde fachlich, sicherheitstechnisch, funktional und testtechnisch professionalisiert. Dabei gilt unverändert:

- keine zweite Reporting-Datenbank, keine Views, keine Materialized Views, keine Mock- oder Beispieldaten;
- alle Kennzahlen entstehen live aus den vorhandenen Fachtabellen über den einzigen PostgreSQL-Pool;
- Mandantentrennung, RLS, RBAC, Objekt-Scope und bestehende Leserechte bleiben erhalten und wurden nicht abgeschwächt;
- bestehende Endpunkte und Legacy-Exporte bleiben rückwärtskompatibel;
- neue Endpunkte sind additiv;
- keine neuen Produktionsabhängigkeiten;
- keine Produktionsmigration, kein Deployment, keine Änderung an Produktivdaten oder Audit-Historie;
- `iptv-android/` blieb unangetastet und wird nicht committet.

## 2. Ausgangslage und Befunde

Die Ausgangsbasis war mit `npm run typecheck`, `npm run lint`, `npm run build`, 227 Frontend-Tests und den bestehenden Reporting-Backend-Tests grün. Die Detailanalyse ergab dennoch erhebliche Fach- und Sicherheitsrisiken:

| Priorität | Befund | Auswirkung |
| --- | --- | --- |
| P0 | Das Zentrum prüfte nur `reports:read`, nicht die Fachleserechte der Module. | Site-/Tenant-User konnten fachlich geschützte Bereiche öffnen. |
| P0 | Legacy-CSV-Exporte quotierten Zellen nur unzureichend. | Excel-Formeleinschleusung über benutzerkontrollierte Werte möglich. |
| P0 | `incidents.customer_id` wurde als `NULL::uuid` projiziert; Kundenfilter wirkten teilweise nicht. | Fachlich falsche Zuordnungen und Filterergebnisse. |
| P1 | PDF konvertierte WinAnsi-Sonderzeichen doppelt. | Eurozeichen, Apostrophe und Gedankenstriche erschienen als `?`. |
| P1 | Zeitfelder bei Qualifikationen, Fristen und Instandhaltung waren falsch gewählt. | Abgelaufene bzw. fällige Datensätze fielen aus dem Default-Zeitraum. |
| P1 | Der `status`-Filter war nicht dokumentiert, nicht auditiert und nicht in den Modulmetadaten sichtbar. | Nicht nachvollziehbare Filterung. |
| P1 | Die 5.000-Zeilen-Grenze war nur im Header sichtbar. | Empfänger konnten eine Kürzung übersehen. |
| P2 | XLSX-Zellen konnten XML-illegale Steuerzeichen enthalten; Zahlen waren stets Text. | Ungültige Arbeitsmappen bzw. falsche Excel-Typen. |
| P2 | `scope: 'site'` blieb auch bei leerer Site-Liste bestehen. | Falsche Scope-Ausweisung. |
| P2 | Dashboard, Diagramme, Vorperiodenvergleich, Drilldowns und Deep-Links fehlten. | Keine managementtaugliche Auswertung. |
| P2 | Performance: doppelte Abfragen, ungeeignete Count-Strategie, Full-Text-Scans. | Hohe Latenz bei großen Datenmengen. |

## 3. Umgesetzte Maßnahmen nach Phasen

### Phase 1 – Datenkorrektheit und Fachsemantik

- Zentrale Kunden- und Objektauflösung in `backend/src/services/reporting-domain.ts` überarbeitet.
- Zeitlich gültige Objektbeziehung über `customer_sites.starts_on`, `ends_on`, `relationship_status`, `is_primary` sowie `customers.started_on` / `ended_on` berücksichtigt. Mehrdeutige Beziehungen ergeben bewusst `NULL`.
- `incidents.customer_id` wird direkt projiziert.
- Schichten werden als **eine Zeile pro Schicht** ausgewiesen:
  - Status `unbesetzt`, `besetzt`, `mehrfach besetzt`;
  - Kennzahl `Zugewiesene Mitarbeiter`;
  - Mitarbeiter über `employee_ids` filterbar.
- Fachliche Zeitfelder je Modul explizit in den Modulmetadaten dokumentiert, u. a.:
  - Qualifikationen: `Gültigkeitsende (Ablauf)`;
  - Aufbewahrung: `Gültigkeitsende (Frist)`;
  - Instandhaltung: `Fälligkeit oder Anlagedatum`.
- Kundenberichtspfade nutzen jetzt dieselbe zeitliche Gültigkeit für Kunden- und Objektbeziehungen.

### Phase 2 – Exporte

- Zentrale, gehärtete CSV-Zellenfunktion `csvCell()` in `reporting-domain.ts`:
  - neutralisiert `=`, `+`, `-`, `@` auch nach Whitespace, BOM und Zero-Width-Space;
  - entfernt CR, LF, TAB, U+2028 und U+2029 aus Zellinhalten;
  - quotiert Anführungszeichen korrekt;
  - schreibt BOM und CRLF.
- Die Härtung wurde auf alle identifizierten Legacy-Exportrouten ausgedehnt: Kundenberichte, CRM-Export, Qualifikationen, Schlüssel, Vorfälle, DMS und Phase-4-Alarmberichte.
- PDF-Generator ohne neue Abhängigkeit:
  - echte Mehrseitigkeit mit korrekten Seitenzahlen, Kopf- und Fußzeile;
  - echte xref-Offsets und `/Count`;
  - WinAnsi wird genau einmal angewendet;
  - Datum deterministisch aus `Europe/Berlin`.
- XLSX-Generator gehärtet:
  - XML-illegale Steuerzeichen werden entfernt;
  - numerische Werte werden als `t="n"`-Zellen geschrieben.
- Exporte weisen Kürzungen jetzt **im Dateiinhalt**, in den Headern und im Audit-Ereignis aus. Das Audit enthält zusätzlich `status`, `scope`, `site_count`, `truncated`, `count` und `total`.

### Phase 3 – Management-Dashboard

Neuer additiver Endpunkt:

`GET /api/v1/reports/center/dashboard`

- 18 definierte Management-KPIs aus denselben zentralen SQL-Verträgen wie die Module;
- je KPI: Fachdefinition, Einheit, aktueller Wert, Vorperiode, Delta, Prozentdelta, Trend, Bewertung und Drilldown-Ziel;
- Vorperiode ist der direkt vorausgehende, gleich lange Kalenderzeitraum;
- Scope und Objektanzahl werden aus den sichtbaren Modulen abgeleitet.

Beispielhafte KPIs: Besetzungsquote, unbesetzte Schichten, abgelaufene Qualifikationen, bald fällige Qualifikationen, überfällige Dokumentfristen, offene Alarme, offene Vorfälle, abgeschlossene Maßnahmen, erfasste Arbeitszeit.

### Phase 4 – Module A–M

- Alle 13 Module bleiben erhalten; die Modulmetadaten enthalten jetzt zusätzlich `time_field`.
- Neuer additiver Endpunkt:

  `GET /api/v1/reports/center/analytics?module=<slug>`

  mit Statusverteilung, Tages- und Wochenverlauf, Objektverteilung und Kategorien inklusive Fachdefinition je Diagramm.

- Modul-spezifische Fachrechte werden vollständig berücksichtigt:

  | Modul | Zusätzlich erforderliches Leserecht |
  | --- | --- |
  | A Schicht- und Dienstplanung | `scheduling:read` |
  | B Qualifikationen | `qualifications:read` |
  | C/D Dokumente und Fristen | `dms:read` |
  | E Schlüssel | `keys:read` |
  | F Übergaben | `handover:read` |
  | G Instandhaltung | `devices:read` |
  | H Vorfälle | `incidents:read` |
  | I Alarme | `alarms:read` |
  | J Kunden und Objekte | `customers:read` |
  | K Arbeitszeit | `timescan:read` |
  | L Maßnahmen | `operations_measures:read` |
  | M Audit | `audit:read` |

- Module mit `own`-Scope bleiben bewusst ausgeblendet, weil der zentrale SQL-Vertrag keinen Owner-Filter kennt. Das ist eine restriktive, rechteerhaltende Entscheidung.
- Der Objekt-Scope wird je Modul aus dem jeweiligen Fachrecht abgeleitet, nicht aus dem allgemeinen `reports:read`.

### Phase 5 – Drilldowns und UI

`frontend/src/pages/Reports.tsx` wurde zum Management-Dashboard ausgebaut:

- `ops-page`-Wrapper und durchgängig genutzte operative Komponenten;
- 18 KPI-Kacheln mit Definition, Vorperiodenvergleich und Bewertung;
- Klick auf eine KPI-Kachel öffnet das Zielmodul mit dem gleichen Zeitraum und ggf. dem passenden Status;
- fünf Diagrammbereiche mit klickbaren Balken als Status-/Kategorie-Drilldowns;
- getrennte Lade-, Fehler- und Leerzustände für Übersicht, Dashboard, Module, Diagramme und Detailtabelle;
- Statusfilter, Sortierung, Seite, Seitengröße und Modulauswahl als teilbare **Deep-Links**;
- exportierte CSV-, PDF- und XLSX-Dateien;
- responsive KPI- und Chart-Layouts für Desktop, Tablet und Smartphone;
- ARIA-Labels für KPIs und Chart-Balken sowie Tastaturfokus-Sichtbarkeit.

### Phase 6 – Performance

- Count, Detailzeilen, Aggregate und Diagramme nutzen einen gemeinsamen normalisierten SQL-Vertrag.
- Count- und Aggregatabfragen enthalten weder `LIMIT` noch `OFFSET`; übergebene Parameter wurden typisiert (`::integer`, `::uuid`, `::date`, `::uuid[]`) und auf das tatsächlich benötigte Parameter-Set reduziert.
- Die Gesamtzahl wird in einer eigenen, join-freien Abfrage ermittelt. Damit bleibt sie auch auf leeren Seiten korrekt.
- Status-, Tages-, Wochen-, Objekt- und Kategoriegruppen werden direkt in PostgreSQL aggregiert statt im Node-Prozess.
- Es wurde bewusst **keine zusätzliche Migration** eingefügt: die vorhandenen Fachtabellen und Indizes werden unverändert genutzt; das neue Dashboard erzeugt keine dauerhaft gespeicherten Aggregate.

### Phase 7 – Tests

Neue und erweiterte Tests:

- `backend/tests/reporting-center.integration.test.ts` gegen echte PostgreSQL-Testbank:
  - zeitlich gültige Kunden-/Objektauflösung;
  - direkte Kunden-ID darf fremden Kundenfilter nicht überschreiben;
  - Ableitung aus zeitlich gültiger Mitarbeiterzuordnung;
  - Mehrfachbesetzung zählt als eine Schicht;
  - korrekte Gesamtzahl außerhalb des Seitenbereichs;
  - Site-Scope über direkte und abgeleitete Zuordnungen;
  - Fristenbewertung am Stichtag unabhängig vom Berichtszeitraum (30/14/1/0/−1/−90 Tage, NULL, ungültige und widerrufene Datensätze);
  - echte Schlüsselbestände mit Halter, Rückgabezustand, Verlustmeldung und Inventur.
- Backend-Unit- und Routentests:
  - CSV-Formelschutz inklusive Whitespace-Varianten;
  - PDF-Mehrseitigkeit, Umlaute, WinAnsi-Sonderzeichen, xref;
  - XLSX-Zelltypen und Steuerzeichen;
  - 26 Dashboard-KPIs mit Vorperiode und Drilldown;
  - Analytics-Definitionen;
  - Modulberechtigungen und fachlicher Site-Scope;
  - gekürzte Exporte im Dateiinhalt und Audit;
  - zeitliche Kundenbeziehungen im Kundenbericht.
- Frontend-Tests:
  - Dashboard-KPIs, Vorperiodenvergleich, Drilldown und Chart-Drilldown;
  - bestehende Filter-, Export-, Detaildialog- und Berechtigungstests.
- E2E-Spezifikation erweitert um Dashboard, Drilldown/Deep-Link, Tablet und Smartphone und mit isolierter Fixture ausgeführt.

## 4. Verifikation

| Prüfung | Ergebnis |
| --- | --- |
| `npm run typecheck` | grün |
| `npm run lint` | grün |
| `npm run build` | grün; bekannter, nicht regressiver Chunk-Size-Hinweis des Vite-Builds |
| Backend mit `POSTGRES_TEST_DATABASE_URL=...` | **88 Suites, 877 Tests, alle grün** |
| Frontend | **21 Dateien, 236 Tests, alle grün** |
| PostgreSQL-Reporting-Integration | **9 von 9 Tests grün** |
| Reporting-E2E mit isolierter Fixture | **4 von 4 Tests grün** |

Die E2E-Szenarien wurden mit `E2E_FIXTURE=isolated` gegen den laufenden lokalen Stack ausgeführt: zentraler Filter, Live-Module, auditierte Exporte, KPI- und Chart-Drilldowns sowie Tablet- und Smartphone-Ansichten. Die Screenshots liegen unter `docs/QA/screenshots/reporting-center-tablet.png` und `docs/QA/screenshots/reporting-center-mobile.png`. Die E2E-Läufe ergänzen die Unit- und Integrationstests und ersetzen sie nicht.

## 5. Kompatibilität und Rechte

- `/reports/center/modules`, `/overview`, `/modules/:slug`, `/export` und Legacy-`/reports/:kind` bleiben kompatibel.
- `/dashboard` und `/analytics` sind neu und additiv.
- `customer_documents:read` bleibt weiterhin ausschließlich auf Mandanten-/Systemebene wirksam und niemals bei Site-Scope.
- Es wurden keine Berechtigungen hinzugefügt, erweitert oder umgangen. Fachlich geschützte Module werden für nicht berechtigte Benutzer ausgeblendet und liefern bei direkter URL `403`.

## 6. Bekannte Restriktionen

- Der bestehende Vite-Hinweis zu einem Chunk über 500 kB ist nicht Teil dieses Arbeitspakets und wurde nicht verändert.
- Es wurden keine neuen Datenbankindizes eingeführt. Bei sehr großen Beständen bleibt die Query-Performance abhängig von den bestehenden Fachtabellenindizes; ein separates Performance-Monitoring wäre sinnvoll, aber nicht Gegenstand dieser Änderung.
- Module mit ausschließlichem `own`-Scope werden im Zentrum nicht angeboten, bis es einen expliziten Owner-Filter im zentralen SQL-Vertrag gibt.

## 7. Fazit

Das Reporting-Zentrum liefert jetzt nachvollziehbare, fachlich korrekte und berechtigungsgetreue Managementkennzahlen aus den realen Betriebsdaten. Die kritischen Export- und Rechtefehler sind behoben, alle 13 Module bleiben erhalten, und die neuen Dashboard-, Analyse- und Drilldown-Funktionen sind rückwärtskompatibel ergänzt. Die vollständige Testmatrix ist grün; Produktivsysteme, Auditbestände und die Produktionsmigrationen wurden nicht verändert.

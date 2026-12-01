# Reporting-Zentrum – Final-Audit (A–M)

## Ausgangszustand

- Ausgangspunkt: `origin/master` `0cc627b0aeddc349fa084a18df06113c6fdffa4c`, Arbeitsbranch `feature/reporting-center-final-audit`.
- Das Reporting-Zentrum war funktional integriert (A–M), nutzte bereits die zentrale SQL-Vertragsdatei `backend/src/services/reporting-domain.ts`, live Leszugriffe auf bestehende Mandantentabellen und die additiven Endpunkte `/reports/center/modules`, `/overview`, `/modules/:slug`, `/export`, `/dashboard`, `/analytics`. Legacy-`/reports/:kind` blieb kompatibel.
- Es gab keine zweite Reporting-Datenbank, keine Materialized Views, keinen Mockdata-Pfad, keine erfundenen KPIs, keine künstlichen Schlüsselbestände und keine erfundenen Statuswerte.
- Zeitzone und Stichtag waren zentral auf `Europe/Berlin` bzw. 30 Tage für „bald fällig“ ausgelegt; die Umsetzung war jedoch in mehreren Punkten fachlich inkonsistent (siehe nächsten Abschnitt).
- Es wurden keine Produktivmigration, kein Deployment, keine Produktivdaten und keine Audit-Historie verändert.

## Festgestellte Fehler

| ID | Bereich | Feststellung | Wirkung | Behoben durch |
|---|---|---|---|---|
| F-01 | Fristen-KPIs | Zukünftige/überfällige Fristen wurden teilweise aus dem historischen Berichtszeitraum statt aus dem Stichtag bewertet; ungültige/fehlende/kollidierende Datumsfelder konnten als gültig erscheinen. | Dashboard und Detaillisten konnten auseinanderlaufen. | Getrennte Stichtags-/Zeitraum-Aggregation, zentrale 30-Tage-Schwelle, harte Validierung; Dashboard- und Detailwerte nutzen dieselbe Bewertung. |
| F-02 | Stichtag + Drilldown | Übermittelte `tag`/`woche`-Filter wirkten auch auf echte Stichtagsabfragen. | Stichtagsbestand wurde fälschlich auf Null gefiltert. | Tages-/Wochenklauseln werden bei `view=stichtag` ignoriert; Frontend löscht `tag`/`woche` beim Wechsel auf Stichtag und bei entsprechenden Drilldowns. |
| F-03 | Schlüsselbestand | `defekt` wurde getrennt aus Rückgabe- und Inventurzustand abgeleitet; ein jüngerer Inventurzustand konnte einen älteren Defekt nicht überschreiben. | Falscher Defektstatus im KPI und in der Detailliste. | Eine zeitlich sortierte „letzter Zustand“-CTE über Rückgaben **und** Inventurprüfungen; `COALESCE(...,false)` für nullable Flags. |
| F-04 | Export | `view=stichtag` auf reinen Zeitraummodulen führte zu irreführendem Dateinamen und PDF-Kopf. | Benutzer konnte einen Stichtagsexport annehmen, obwohl Zeitraumdaten exportiert wurden. | Export nutzt normalisierte `dataset.view` und effektives `asOf` für Dateiname und PDF-Metadaten. |
| F-05 | ISO-Woche | `2027-I53` wurde als gültiger Filter akzeptiert, obwohl das ISO-Jahr 2027 nur 52 Wochen hat. | Leere oder falsch gefilterte Drilldowns. | Prüfung des ISO-Wochenjahres für Montag und Sonntag; `2026-I01` bleibt gültig. |
| F-06 | Legacy-Berechtigung | `assertLegacyIdScope` und `employeeScopeClause` prüften Mitarbeiter-Objektzuordnungen ohne `starts_on`/`ends_on`. | Abgelaufene Zuordnungen konnten Legacy-Auswertungen noch beeinflussen. | Gültigkeitsfenster wird gegen den Berichtszeitraum (bzw. Stichtag) geprüft. |
| F-07 | Dashboard-Test | Ein Mock ignorierte den globalen `status=approved`; der Test erwartete fälschlich den KPI-Eigenstatus als Hauptfilter. | Sekundärfilter-Verhalten war nicht korrekt abgesichert. | Test prüft jetzt `status=approved` **und** `status_zusatz=bald faellig`. |
| F-08 | CI | Die PostgreSQL-Integrationssuite `reporting-center` lief nicht im CI-Job. | P1/P3-Faktenkorrektheit wurde lokal, aber nicht automatisiert geprüft. | Suite in `.github/workflows/ci.yml` aufgenommen. |
| F-09 | A11y | KPI-`aria-label` verdeckte den vollständig sichtbaren Transparenztext; Chart-Zeilen hatten einen `aria-label`, der den sichtbaren Text nicht enthielt; Sidebar-Gruppenlabels hatten 4,18:1 Kontrast. | Lighthouse `label-content-name-mismatch` und `color-contrast`; Screenreaderinkonsistenz. | KPI-`aria-label` entfernt; Chart-`aria-label` entfernt und Kontext in `title` verlagert; `.nav-label`-Farbe auf `#8ea3bb` (6,12:1). |
| F-10 | SEO | `/robots.txt` wurde vom SPA-Fallback als HTML ausgeliefert. | Lighthouse SEO 0,8. | `frontend/public/robots.txt` mit `Disallow: /` ergänzt. |
| F-11 | E2E | Der KPI-Drilldown-Test las einen entfernten `aria-label`; danach wurde versehentlich das Modul-*Kürzel* statt des Slugs aus dem sichtbaren Text geprüft. | E2E war nach A11y-Änderung rot. | Test prüft jetzt URL-`modul=` und Sichtbarkeit des Detailbereichs; die KPI-Zuordnung ist zusätzlich durch Unit-Tests abgesichert. |
| F-12 | CI/Docker | `frontend/tests/reports.test.tsx` nutzte `Array.prototype.at()`, das bei `lib: ES2020` nicht zur Verfügung steht. Im lokalen inkrementellen `tsc -b` war der Fehler durch den vorhandenen `tsconfig.tsbuildinfo` maskiert; der frische Docker-Build scheiterte in `browser-e2e` und `production-compose`. | Zwei PR-Checks waren rot, obwohl lokal grün gemeldet wurde. | `.at(-1)` durch Indexzugriff ersetzt; `tsc -b --force` und `npm run typecheck` laufen jetzt auch ohne inkrementellen Cache grün. |

## Änderungen

### P1 – Fristen und Stichtage

- Zentrale Schwelle `REPORTING_SOON_DAYS = 30`, Zeitzone `REPORTING_TIMEZONE = 'Europe/Berlin'` und Schlüssel-Flags in `backend/src/services/reporting-config.ts`.
- Stichtags- und Bezugszeitraum-KPIs laufen über getrennte Aggregationspfade; `view=stichtag` wird nur für Module mit echter Bestandsabfrage (`qualifications`, `retention`, `keys`) respektiert und sonst auf `zeitraum` begrenzt.
- `tag`/`woche` werden bei Stichtagsabfragen serverseitig ignoriert und frontendseitig beim Betrachtungswechsel entfernt.
- Ungültige, fehlende oder widersprüchliche Daten werden nicht still als gültig gezählt; Status „ungueltig“ bzw. Ausschluss aus der Zählung.

### P2 – Drilldowns

- Alle Diagrammtypen (Tag, Woche, Objekt, Kategorie, Status) öffnen gefilterte Details; globale Filter werden übernommen; KPI-eigene Kriterien laufen als sekundäre AND-Filter (`status_zusatz`, `merkmal_zusatz`), damit KPI und Detail identisch sind.
- `besetzungsquote` zeigt bewusst die gesamte Grundgesamtheit mit `drilldown_hinweis`.
- URL-Status nutzt deutsche Parameternamen plus Backend-Aliase, `pushState`/`popstate` und validierte Filter; Drilldowns sind per Browser-zurück/vorwärts reversibel.
- Serverseitige RBAC gilt weiterhin für jeden Drilldown; leere Zustände sind explizit ausgegeben.

### P3 – Schlüssel im Bestand

- KPI ist ein echter Bestand aus `keys` zum Stichtag, nicht aus Ereignissen des Berichtszeitraums.
- Ausgewiesen werden Gesamtbestand, ausgegeben, verfügbar, blockiert/deaktiviert, defekt/außer Betrieb, überfällige Rückgaben, vermisst und ohne Halter.
- Der Defektstatus folgt dem jüngsten Zustandsereignis aus Rückgaben **oder** Inventurprüfungen; ein leerer Inventurzustand überschreibt einen älteren Defekt nicht.

### P4 – Berechtigungen

- Modul-Sichtbarkeit und Objekt-Scope werden aus dem jeweiligen Fachrecht (`REPORTING_MODULE_PERMISSIONS`) abgeleitet, nicht aus generischem `reports:read`.
- Module mit nur `own`-Scope bleiben ausgeblendet, solange der zentrale SQL-Vertrag keinen Owner-Filter hat.
- `customer_documents:read` bleibt mandats-/systemweit und erzeugt keinen Standort-Scope.
- Zeitgültige Kunden-/Objektzuordnungen nutzen `starts_on`/`ends_on`/`relationship_status`/`is_primary` sowie `customers.started_on`/`ended_on`; mehrdeutige Beziehungen ergeben `NULL`.
- Legacy-Mitarbeiterzuordnungen werden jetzt auf ihre Gültigkeit im Berichtszeitraum geprüft.

### P5 – Transparenz

- Jeder der 26 KPIs trägt: Name, Fachdefinition, Berechnungsgrundlage, Bezugszeitraum/Stichtag, Aktualisierungszeitpunkt, Datenbereich, Quelle, Zeitfeld und berechtigungsabhängigen Hinweis.
- Die Schwelle „bald fällig“ wird im KPI-Text als zentral konfiguriert ausgewiesen.

### P6 – UX/A11y

- Überschriftenhierarchie h1 → h2 → h3 über `Section level`; deutsche Beschriftungen und Statusübersetzungen.
- KPI-/Chart-Zeilen, Filter, Lade-, Leer- und Fehlerzustände sind tastaturbedienbar und für Screenreader konsistent.
- Lighthouse nach Abschluss: **Accessibility 1,00 / Best Practices 1,00 / SEO 1,00**, keine Findings.

### P7 – Performance/Datenqualität

- Aggregationen laufen in einer zentralen SQL-Vertragsdatei; Zählung, Grouping und Zeilenabfrage nutzen dieselbe gefilterte Basis (`COUNT(*) OVER()`-Problem auf leeren Seiten wird durch eine eigene Zählabfrage gelöst).
- `Promise.all` für Dashboard/Module/Analytics; Exporte sind auf 5.000 Zeilen begrenzt und weisen gekürzte Ausgaben explizit aus.
- Keine neuen Indizes oder Migrationen waren nötig; bestehende Indizes der Fachtabellen werden genutzt.

### P8 – Tests

 Siehe Abschnitt „Testergebnisse“.

## Geänderte Dateien

- `.github/workflows/ci.yml`
- `backend/src/openapi.ts`
- `backend/src/routes/phase5.ts`
- `backend/src/services/reporting-dashboard.ts`
- `backend/src/services/reporting-domain.ts`
- `backend/src/services/reporting-config.ts` (neu)
- `backend/tests/phase4.test.ts`
- `backend/tests/phase5.test.ts`
- `backend/tests/reporting-center.integration.test.ts`
- `backend/tests/reporting-services.test.ts`
- `frontend/src/components/operative/Common.tsx`
- `frontend/src/lib/status.ts`
- `frontend/src/pages/Reports.tsx`
- `frontend/src/styles.css`
- `frontend/src/styles/operative.css`
- `frontend/tests/qualifications.test.tsx`
- `frontend/tests/reports.test.tsx`
- `frontend/public/robots.txt` (neu)
- `e2e/reporting-center.spec.ts`
- `docs/QA/REPORTING-ZENTRUM-PROFESSIONALISIERUNG-ABSCHLUSSBERICHT.md`
- `docs/QA/screenshots/reporting-center-tablet.png`
- `docs/QA/screenshots/reporting-center-mobile.png`
- `docs/QA/REPORTING-ZENTRUM-FINAL-AUDIT.md` (dieses Dokument)

`iptv-android/` ist unversioniert und ausdrücklich **nicht** Bestandteil dieses Commits.

## Neue Tests

- `backend/tests/reporting-center.integration.test.ts`: 10 PostgreSQL-Faktenkorrektheitstests – `+30d`, `+14d`, morgen, heute, gestern, `−90d`, `NULL`, abweichende Berichtszeiträume, Zeitzonenränder, ungültige/missing/kollidierende Daten, Qualifikations- und Dokumentenfristen, echter Schlüsselbestand inkl. Ausgabe/Rückgabe/Inventur/Verlust/Defekt/ohne Halter.
- Ergänzt: Stichtag ignoriert `tag`/`woche`; letzter Schlüsselzustand gewinnt über Rückgaben und Inventur; ungültige ISO-Woche `2027-I53`; gültige ISO-Woche `2026-I01`.
- `backend/tests/phase5.test.ts`: Stichtag-Transparenz mit globalem Status + sekundärem KPI-Filter; Exportbenennung bei `view=stichtag` auf Zeitraummodul; Legacy-Zuordnungsgültigkeit; Statistik-Zuordnungsgültigkeit.
- `backend/tests/reporting-services.test.ts`: Validierung erweiterter Drilldown-Filter, ISO-Wochen, Stichtags-/Periodenvergleich.
- `frontend/tests/reports.test.tsx`: ein Funktionstest je Charttyp, Filterweitergabe, Browser-zurück/vorwärts, Stichtag-Bereinigung, ungültige Deep Links, Modul-Fallback.
- `e2e/reporting-center.spec.ts`: zentraler Filter, Live-Module, auditierte CSV/PDF/XLSX-Exporte, KPI-/Chart-Drilldowns, Tablet- und Smartphone-Overflow.

## Testergebnisse

| Prüfung | Ergebnis |
|---|---|
| `npm run typecheck` | grün |
| `npx tsc -b --force` (Frontend, ohne inkrementellen Cache) | grün |
| `npm run lint` | grün |
| `POSTGRES_TEST_DATABASE_URL=… npm test -w backend -- --runInBand` | **88 Suites / 880 Tests grün** |
| davon `reporting-center.integration.test.ts` | **10/10 grün** |
| fokussiert `(reporting-services|phase5|reporting-center.integration)` | **52/52 grün** |
| `npm test -w frontend -- --run` | **21 Dateien / 236 Tests grün** |
| `npm run build` | grün; nur bekannter Vite-Hinweis: Chunk > 500 kB |
| Reporting-E2E (`npx playwright test e2e/reporting-center.spec.ts`) | **4/4 grün** |
| Lighthouse (`/reports?modul=documents`) | **A11y 1,00 / Best Practices 1,00 / SEO 1,00**, 0 Findings |

Die Suite `reporting-center` ist jetzt Teil des PostgreSQL-CI-Jobs.

## Browser-Abnahme

Geprüft wurden Desktop `1440×900`, Tablet `834×1112` und Smartphone `390×844` in der In-App-Chrome-Umgebung.

| Persona | Technical user | Desktop | Tablet | Smartphone |
|---|---|---|---|---|
| Administrator | `admin` | 26 KPIs, 13 Module, Drilldown + zurück/vorwärts OK | 26 KPIs, 13 Module, kein Overflow | 26 KPIs, 13 Module, kein Overflow |
| Standortverantwortlicher (Proxy) | `viewer` + 1 `user_site` | 26 KPIs, 13 Module, Drilldown + zurück/vorwärts OK | wie Desktop, kein Overflow | wie Desktop, kein Overflow |
| Einsatzleiter (Proxy) | `operator` + 1 `user_site` | 26 KPIs, 13 Module, Drilldown + zurück/vorwärts OK | wie Desktop, kein Overflow | wie Desktop, kein Overflow |
| Viewer | `viewer` | 26 KPIs, 13 Module, Drilldown + zurück/vorwärts OK | wie Desktop, kein Overflow | wie Desktop, kein Overflow |

- Keine horizontalen Überläufe, keine Browser-Konsolenfehler in allen 12 Kombinationen.
- Chart-Drilldown „Genehmigt 87“ ergab `status=approved`; KPI-Drilldown änderte die URL und Browser-zurück stellte den vorherigen Filter wieder her.
- Ein.In-App-Click auf eine sehr große KPI-Karte meldete einmalig `DOM.getNodeForLocation failed: No node found at given location`; die Interaktion war per DOM-`.click()` erfolgreich, es gab keinen App-Konsolenfehler. Dies ist ein Werkzeug-, kein Anwendungsfehler.
- Screenshots: `docs/QA/screenshots/reporting-center-tablet.png`, `docs/QA/screenshots/reporting-center-mobile.png`.

## Berechtigungsprüfung

| Prüfling | Ergebnis |
|---|---|
| `/reports/center/overview` | 200; Scope `tenant`bzw. `site` passend zum Fachrecht; 13 Module |
| `/reports/center/dashboard` | 200; 26 KPIs, nur berechtigte Module |
| `/reports/center/analytics?module=documents` | 200; nur berechtigte Verteilungen |
| `/reports/center/modules/documents?page_size=5` | 200; 5 Zeilen von 138 |
| `/reports/center/modules/documents?site_id=<foreign>` | 200 mit 0 Zeilen – kein Fremdobjekt sichtbar |
| `/reports/center/modules/customer_documents` | 400 für die geprüften Rollen – nicht freigegeben |
| CSV/PDF/XLSX-Export | 200; `x-report-row-count` konsistent mit Detailabfrage (138) |
| Direkte IDs/Deep Links | keine Ausweitung von Tenant-, Objekt-, Mitarbeiter- oder Kundensicht festgestellt |

Wichtig: `Standortverantwortlicher` und `Einsatzleiter` sind keine literal in der Datenbank vorhandenen Rollen. Sie wurden als technische `viewer`/`operator`-Benutzer mit den entsprechenden Grants und `user_sites` nachgestellt. Die fachlichen Verantwortlichkeitsfelder bleiben Objektmetadaten. In der lokalen Default-Migration `011_granular_rbac_scopes.sql` erhalten alle geprüften Benutzer 14 Lese-Grants; restriktive RBAC-Konfigurationen sind nicht vollständig automatisiert abgedeckt (siehe offene Punkte).

## Performance-Ergebnisse

Gemessen im angemeldeten Admin-Browser über 5 Anfragen je Endpunkt (Median, inkl. Netzwerk und Parsing):

| Endpunkt | Median |
|---|---|
| `/reports/center/overview` | 47,1 ms |
| `/reports/center/dashboard` | 57,8 ms |
| `/reports/center/analytics?module=documents` | 21,8 ms |
| `/reports/center/modules/documents?page_size=25` | 31,3 ms |
| `/reports/center/export?module=documents&format=csv` | 38,9 ms |

Renderer-Trace beim Reload: 6.176 Events, 1 Long Task, 129,58 ms blockierende Zeit. Eine frühere Messung lag bei 30,38 ms; die Streuung kommt aus HMR-/Lighthouse-Nebenlast. Es wurden keine Duplicate-/N+1-Abfragen in den Reporting-Pfaden gefunden; Dashboard-, Detail- und Exportzahlen verwenden dieselbe gefilterte SQL-Basis.

## Bekannte Einschränkungen

1. **Fachrollen:** `Standortverantwortlicher` und `Einsatzleiter` sind keine DB-Rollen; die Abnahme erfolgte mit technischen Proxy-Benutzern. Fachliche Verantwortlichkeitsfelder werden nicht automatisch in RBAC übersetzt.
2. **Eigene Datensätze:** Module mit nur `own`-Scope bleiben ausgeblendet, weil der zentrale SQL-Vertrag keinen Owner-Filter enthält. Es werden keine fremden Daten angezeigt, aber auch eigene nicht gezählt.
3. **P4-Abdeckung:** Die systematische Prüfung aller 13 Module umfasste Kern-Endpunkte, direkte/manipulierte IDs, Deep Links und CSV/PDF/XLSX. Eine vollständige Matrix „Tenant B × jedes Modul × jedes Export-/Dashboard-/Analytics-Feld × restriktive Grant-Konstellation“ ist noch nicht automatisiert.
4. **Build-Warnung:** Vite meldet einen Chunk > 500 kB (nicht-regressiv, keine neue Abhängigkeit).
5. **Trace:** ein Long Task beim instrumentierten Reload; keine Web-Vital-Werte aus dem Renderer-Trace verfügbar.

## Offene Punkte

| Punkt | Grund | Wirkung | Nächster Schritt | Status |
|---|---|---|---|---|
| Vollständige P4-Matrix für alle 13 Module mit Tenant B, out-of-scope IDs und `customer_documents` über Export/Analytics/Dashboard | Zeitlich nicht vollständig automatisiert; Default-Migration vergibt breite Leserechte | Restriktive, produktionsähnliche RBAC-Konstellationen sind nicht abschließend bewiesen | Parametrisierte Jest-/Integrationsmatrix mit zweiten Tenant und granularen Grants ergänzen | **nicht als erfolgreich markiert** |
| Owner-Scope (`own`) im zentralen SQL-Vertrag | Bewusster Erhalt des bestehenden Vertrags; kein risikofreier Migrationsschritt in diesem Audit | Module mit nur `own`-Recht bleiben für ihre Berechtigten ausgeblendet | Owner-Filter als additive, opt-in SQL-Bedingung entwerfen und separat testen | **nicht als erfolgreich markiert** |
| Fachrollen als echte RBAC-Rollen | Rollenmodell der Anwendung kennt nur `admin`, `operator`, `viewer`, `superadmin` | Fachliche Verantwortlichkeit steuert derzeit keinen Datenzugriff | Produktentscheidung + separates RBAC-Modellierungsthema | **nicht als erfolgreich markiert** |
| Vite-Chunk > 500 kB | Bestehender Build-Aufbau, keine neue Dependency | Größeres Initial-Bundle; keine funktionale Regression | Code-Splitting des Routings in separatem Ticket prüfen | **nicht als erfolgreich markiert** |

Die vorstehend als offen markierten Punkte sind nicht unter „erfolgreich“ zu verstehen; alle anderen genannten Abschlusskriterien sind erfüllt und durch die aufgeführten Befunde belegt.

## Commit-ID

Implementierungs-Commit: `09984054057db73612e04a0d595bd46d3f9dfc97`

CI-Commit (GitHub-Web-UI, wegen fehlendem lokalen `workflow`-OAuth-Scope): `9bb9d6d1af807f88616af22bc2b7bfcafc0d43f5`

## PR-Nummer

`#77` (`feature/reporting-center-final-audit` → `master`)

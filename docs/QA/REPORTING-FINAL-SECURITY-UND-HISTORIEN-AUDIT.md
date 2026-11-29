# Reporting-Zentrum – Finaler Sicherheits- und Historien-Audit

> Status: abgeschlossen mit ausdrücklich offen markierten Punkten (Abschnitt 12). Alle nachfolgend als grün bezeichneten Prüfungen wurden tatsächlich ausgeführt. Nicht erneut ausgeführte Prüfungen werden nicht als aktueller Nachweis ausgegeben.

## 1. Ausgangszustand

- Ausgangsbasis: `origin/master` `ad69d11a240e00235998288f3ec32a567e175033` (Merge von PR #77).
- Feature-Branch: `feature/reporting-final-security-audit`, erstellt aus dem aktuellen `master`; keine direkten Commits auf `master`.
- Arbeitsbaum bei Beginn: keine fremden Änderungen an versionierten Dateien. Das unversionierte Verzeichnis `iptv-android/` wurde bewusst nicht angefasst und ist nicht Bestandteil der Änderungen.
- Referenzdokumente: `docs/QA/REPORTING-ZENTRUM-FINAL-AUDIT.md`, `docs/QA/REPORTING-ZENTRUM-PROFESSIONALISIERUNG-ABSCHLUSSBERICHT.md`.
- Architektur unverändert: eine SQL-Vertragsdatei `backend/src/services/reporting-domain.ts`, additive Reporting-Endpunkte, ein PostgreSQL-Pool, keine zweite Reporting-Datenbank, keine Materialized Views, keine Mockdaten, keine erfundenen KPIs, keine künstlichen Schlüsselinventare und keine erfundenen Statuswerte.
- Es wurden keine Produktivdaten verändert. Alle Datenbankoperationen betrafen die lokale Test-/E2E-Datenbank.

### Baseline vor Änderungen

| Prüfung | Ergebnis |
|---|---|
| `npm run typecheck` | grün |
| `npm run lint` | grün |
| `npm run build` | grün; bekannter Vite-Hinweis Chunk > 500 kB |
| Backend-Regression | 88 Suites / 880 Tests grün |
| Frontend-Regression | 21 Dateien / 236 Tests grün |
| Reporting-E2E (alt) | 4/4 grün |
| Lokaler Stack | Backend `/health` ok, Frontend `/login` 200 |

## 2. Auftrag und Prioritäten

| Priorität | Ziel | Ergebnis |
|---|---|---|
| P1 | Fachlich korrekte historische Schlüsselzustände aus vorhandenen Ereignisquellen | umgesetzt und mit echten PostgreSQL-Daten getestet |
| P2 | Vollständige, maschinenlesbare Berechtigungsmatrix aller 13 Module | umgesetzt |
| P3 | Rechteparität Reporting ↔ Fachmodule, echte Rollen, Zwei-Mandanten- und manipulierte IDs | umgesetzt; `own` bewusst weiterhin gesperrt und offen markiert |
| P4 | Wartbare Aufteilung von `Reports.tsx` ohne Verhaltens-, URL-, Mobile- oder A11y-Regression | umgesetzt; 22 fokussierte Frontend-Tests grün |
| P5 | Konsistenz von Dashboard, Charts, Details und Exporten | über denselben SQL-Vertrag abgesichert; 27 statt 26 KPIs |
| P6 | Exportgrenze, Audit und Transparenz | 5.000-Zeilen-Grenze explizit getestet |
| P7 | Vollständige Regression, Browser-Abnahme, Abschlussbericht, Commit, Push, PR | Regression und Abnahme grün; Commit/PR siehe Abschnitte 13/14 |

## 3. Geprüfte Architektur und Rechtepfade

- Ein zentraler Einstieg `reports:read` erlaubt `tenant`, `site` und `system`, aber niemals `own` (`backend/src/routes/phase5.ts:206` bzw. nach Änderung `:43`).
- Jedes der 13 Module prüft zusätzlich sein bestehendes Fachrecht aus `REPORTING_MODULE_PERMISSIONS`; die zulässigen Scopes stehen neu in `REPORTING_MODULE_SCOPES`.
- `customer_documents:read` bleibt ausdrücklich nur `tenant`/`system`; ein Standort-Scope erzeugt hier keinen Zugriff.
- Dashboard, Analytics, Moduldetails, Overview und Exporte rufen denselben `reportingQuery`-Vertrag auf. Damit gelten Filter, Mandantenzugehörigkeit, Objekt-Scope und Auditregeln für alle Ausgaben identisch.
- Grants werden bei Login in den Browser gespeichert, aber serverseitig bei **jeder** Anfrage live aus `role_permissions`, `user_sites`, Rolle und `is_system_admin` geladen. Eine Rechteänderung wirkt daher ohne Re-Login auf der Serverseite; eine veraltete Browser-Anzeige wird erst nach `/auth/me`-Aktualisierung korrigiert. Dies ist jetzt automatisiert geprüft.
- `Standortverantwortlicher` und `Einsatzleiter` sind keine Datenbankrollen. Die Abnahme nutzt die realen technischen Rollen `viewer`/`operator` mit echten `user_sites`; fachliche Verantwortlichkeitsfelder bleiben Objektmetadaten und werden nicht in RBAC übersetzt.
- Der Nachweisstatus im Modul `qualifications` wird aus demselben DMS-Zustand abgeleitet wie im Fachmodul `qualifications`; eine zusätzliche `customer_documents:read`-Prüfung würde hier eine Abweichung zum Fachmodul darstellen und wurde daher nicht eingeführt.

## 4. Festgestellte Fehler

| ID | Bereich | Feststellung | Wirkung | Behoben durch |
|---|---|---|---|---|
| F-01 | Schlüsselhistorie | Der Stichtagsbestand nutzte aktuelle Felder der Tabelle `keys` (`status`, `due_at`, Halter). | Der berichtete historische Zustand konnte vom Zustand am Stichtag abweichen. | Rekonstruktion ausschließlich aus `key_movements`, `key_receipts`, Inventur- und Verlustereignissen; siehe Abschnitt 5. |
| F-02 | Verlustmeldungen | `key_loss_reports` wurde über `lost_at` und den heutigen `status` bewertet; `reported_at` wurde ignoriert. | Meldungen mit Berichtsdatum nach dem Stichtag konnten in ältere Stichtage hineinwirken. | Harte Grenze `reported_at < Tagesende des Stichtags`; ein nach dem Stichtag geschlossener Verlauf wird als ungeklärt markiert. |
| F-03 | Transparenz | Schlüssel ohne auswertbare Ereignisse wurden still als normaler Zustand ausgewiesen. | Unvollständige Historie sah aus wie ein belastbarer Bestand. | Neues Merkmal `ungeklaert`, Detailhinweis und neuer KPI `schluessel_ungeklaert`. |
| F-04 | Aggregation | `NULL`-Status wurde nicht als eigener fachlicher Wert ausgewiesen. | Statusverteilung eines ungeklärten Bestands war nicht nachvollziehbar. | `jsonb_object_agg(COALESCE(status,'ungeklaert'),anzahl)`. |
| F-05 | Rechteparität | `customers`, `worktime` und `audit` erlaubten im Center `site`, obwohl die Fachmodule diesen Scope nicht anbieten. | Reporting konnte weiter lesen als das Fachmodul; Auditzeilen haben zusätzlich keinen Objektbezug. | `REPORTING_MODULE_SCOPES` beschränkt diese drei Module auf `tenant`/`system`. |
| F-06 | Own-Scope | `own` wurde zwar abgelehnt, es gab aber keine maschinenlesbare Matrix und keine Tests gegen versehentliche Ausweitung. | Ein späteres Hinzufügen von `own` zu einer Scope-Liste hätte mangels Owner-Filter zu mandantenweitem Lesen führen können. | Explizite Matrix mit `own_scope:false`, Overview-Felder `permission`/`allowed_scopes`/`own_scope`, Tests für Ablehnung. |
| F-07 | Legacy-Reports | `/reports/statistics` und `/reports/:kind` nutzten `reports:read` mit Default-Scope, nicht die Center-Regel. | Site-scoped Benutzer konnten das Center, aber nicht die Legacy-Berichte nutzen; keine Datenleck, aber inkonsistente UX. | Beide Routen nutzen jetzt dasselbe `reportingPermission`; die Fachrechte bleiben zusätzlich aktiv. |
| F-08 | Frontend | `Reports.tsx` enthielt 527 Zeilen mit State, URL-Vertrag, Effekten und Darstellung. | Geringe Wartbarkeit; URL-/Drilldown-Vertrag war nur über UI-Tests indirekt abgesichert. | Reine Module `types.ts`, `state.ts`, `labels.ts`, `parts.tsx`; `Reports.tsx` bleibt alleiniger Owner von State/Refs/Effekten/Handlern. |
| F-09 | E2E | Bestehende Spec prüfte nur einen Operator-Login, einen Deep Link und zwei Viewports. | Rollen, zwei Mandanten, manipulierte IDs, Pagination, Exportgrenzen und Konsolenfehler waren nicht abgedeckt. | Spec auf 14 Tests erweitert, inklusive 9 Kombinationen aus Rolle × Viewport. |
| F-10 | Exporttest | Der Kürzungstest simulierte nur 2 statt mehr als 5.000 Datensätze. | Die eigentliche Exportgrenze war nicht bewiesen. | Mock mit 5.001 Treffern und 5.000 gelieferten Zeilen; Header, Dateitext und Auditdetail geprüft. |

## 5. P1 – Rekonstruktion historischer Schlüsselzustände

### 5.1 Verwendete echte Quellen

| Quelle | Verwendung |
|---|---|
| `key_movements` (append-only) | Letzter Zustand/Halter vor dem Stichtag; determination über `created_at DESC, id DESC`. |
| `key_receipts` (`kind='issue'`/`'return'`) | Letzte Ausgabe inklusive Fälligkeit sowie letzte Rückgabe vor dem Stichtag. |
| `key_inventory_checks` / `key_inventory_check_items` | Letzte Inventur mit `found`/`expected_present`; konkurriert zeitlich mit Rückgabezuständen. |
| `key_loss_reports` | Offene Verlustmeldung nur bei `reported_at < Stichtagsende`; später geschlossener Verlauf ⇒ ungeklärt. |
| `keys.created_at` | Existenzprüfung: Schlüssel, die am Stichtag noch nicht angelegt waren, erscheinen nicht im Bestand. |

Es wurde keine neue Tabelle, keine Migration und kein neues Ereignisformat eingeführt.

### 5.2 Stichtagslogik

- Tagesende: `(asOf + 1)::timestamp AT TIME ZONE 'Europe/Berlin'`; alle Ereignisse müssen strikt davor liegen.
- Status: aus dem jüngsten `key_movements.to_status`; `overdue` wird aus der jüngsten Ausgabe und deren `due_at` abgeleitet.
- Halter: historisch aus der Bewegung, nicht aus `keys.holder_*`.
- Zustand: jüngster Defekt-/Zustandswert aus Rückgaben und Inventur; leere Inventurwerte überschreiben keinen älteren Defekt.
- Nicht aus Ereignissen rekonstruierbare Stammfelder (`site_id`, `label`, `key_type`, `responsible_employee_id`) bleiben sichtbar, werden aber im Detailtext ausdrücklich als „aktueller Stamm“ gekennzeichnet.
- Unvollständige Historie: kein Ereignis bis zum Stichtag oder ein nach dem Stichtag geschlossener Verlustmeldungsverlauf ⇒ `status = NULL`, `flag_ungeklaert = true`, Detailtext „unvollständig …“, KPI `schluessel_ungeklaert`.

### 5.3 Neue/relevante Kennzahl

Der KPI-Katalog steigt von 26 auf **27**. Der Transparenztext des neuen KPIs benennt Definition, Berechnung, Stichtag, Datenbereich, Quelle und Drilldown-Hinweis. Die Definition nennt ausdrücklich beide Fälle: keine auswertbare Bewegung bis zum Stichtag oder ein erst danach geschlossener Verlustmeldungsverlauf. `phase5.test.ts` und `reporting-services.test.ts` wurden entsprechend aktualisiert. Zusätzlich erhielt der KPI „Zugewiesene Mitarbeiter“ einen Drilldown-Hinweis, weil die Detailzeilen Schichten sind und die Spaltenwerte sich auf die Kennzahl summieren.

## 6. P2/P3 – Berechtigungsmatrix und Own-Scope

### 6.1 Maschinenlesbare Matrix

`backend/src/services/reporting-domain.ts` exportiert `REPORTING_MODULE_SCOPES`. Overview und Modulliste liefern je Modul zusätzlich `permission`, `allowed_scopes` und `own_scope`.

| Nr. | Slug | Fachrecht | Erlaubte Scopes | `own` |
|---|---|---|---|---|
| A | `schedule` | `scheduling:read` | tenant, site, system | nein |
| B | `qualifications` | `qualifications:read` | tenant, site, system | nein |
| C | `documents` | `dms:read` + `customer_documents:read` (tenant/system) | tenant, site, system | nein |
| D | `retention` | `dms:read` + `customer_documents:read` (tenant/system) | tenant, site, system | nein |
| E | `keys` | `keys:read` | tenant, site, system | nein |
| F | `handover` | `handover:read` | tenant, site, system | nein |
| G | `maintenance` | `devices:read` | tenant, site, system | nein |
| H | `incidents` | `incidents:read` | tenant, site, system | nein |
| I | `alarms` | `alarms:read` | tenant, site, system | nein |
| J | `customers` | `customers:read` | tenant, system | nein |
| K | `worktime` | `timescan:read` | tenant, system | nein |
| L | `measures` | `operations_measures:read` | tenant, site, system | nein |
| M | `audit` | `audit:read` | tenant, system | nein |

Maschinenlesbar, wie von der API ausgeliefert:

```json
{
  "schedule": ["tenant", "site", "system"],
  "qualifications": ["tenant", "site", "system"],
  "documents": ["tenant", "site", "system"],
  "retention": ["tenant", "site", "system"],
  "keys": ["tenant", "site", "system"],
  "handover": ["tenant", "site", "system"],
  "maintenance": ["tenant", "site", "system"],
  "incidents": ["tenant", "site", "system"],
  "alarms": ["tenant", "site", "system"],
  "customers": ["tenant", "system"],
  "worktime": ["tenant", "system"],
  "measures": ["tenant", "site", "system"],
  "audit": ["tenant", "system"]
}
```

### 6.2 Own-Scope-Entscheidung

`own` bleibt für alle 13 Module **`false`**. Begründung:

- Der zentrale SQL-Vertrag besitzt keinen Owner-Filter.
- `resource_owners` existiert nur für Objekte/Geräte, nicht für die hier zusammengeführten Fachdatensätze; es gibt genau einen Owner pro Ressource.
- Ein bloßes Hinzufügen von `own` zu den erlaubten Scopes würde `reportingSiteScope()` `null` ergeben und damit fälschlich mandantenweiten Lesen bedeuten.
- Es wurden keine erfundenen Halter-/Owner-Beziehungen eingeführt.

Damit werden eigene Datensätze in diesem Center nicht gezählt; es werden aber auch keine fremden Daten angezeigt. Die Entscheidung bleibt als offener Punkt ausgewiesen (Abschnitt 12).

### 6.3 Zwei Mandanten, manipulierte IDs, Rechteänderungen

- Die echte PostgreSQL-Suite prüft für **alle 13 Module**, dass Objekt-, Kunden- und Mitarbeiter-IDs aus Mandant B als wirkungslose Filter in Mandant A behandelt werden (0 Zeilen, kein Count-Leak).
- Die Routensuite prüft dieselben fremden IDs über Detail, Analytics und Export; der gesetzte `site_id`-Scope bleibt `null`, die Mandanten-ID bleibt die des angemeldeten Benutzers.
- `site_id=not-a-uuid`, unbekannte Modul-Slugs und ungültige Formate liefern 400; fehlende Fachrechte liefern 403.
- Rechteänderungen werden ohne Re-Login aus der Datenbank übernommen: Entzug des Modulrechts führt im selben Session-Cookie von 200 auf 403, Wiederherstellung zurück auf 200.

## 7. P4 – Frontend-Refactoring ohne Regression

- `frontend/src/pages/Reports.tsx` wurde von 527 auf eine schlanke Orchestrierungsseite reduziert.
- Neue reine Module:
  - `types.ts` – geteilte Typen inklusive `Flag='ungeklaert'`;
  - `state.ts` – URL-/Filter-/Drilldown-Vertrag, German-first-Parameter mit Backend-Aliasen, Validierung, Fallback;
  - `labels.ts` – deutsche Beschriftungen;
  - `parts.tsx` – präsentationale Sektionen ohne State/Refs/Effects.
- `Reports.tsx` bleibt alleiniger Owner von State, Refs, Effects und Handlern; DOM-Struktur, Sections/IDs, deutsche Strings, `.ops-*`-Klassen und URL-Verhalten wurden bewusst beibehalten.
- `queryString()` (snake_case, leere Werte ausgelassen) und `syncUrl()` (deutsche Keys, Defaults ausgelassen) bleiben getrennt; leere Werte wie `site_id=` werden nicht künstlich erzeugt.
- Regression: die 13 bestehenden Reporting-UI-Tests plus 9 neue reine URL-/Drilldown-Tests in `frontend/tests/reporting-state.test.ts` sind grün (22/22 fokussiert).

## 8. P5/P6 – Konsistenz, Exporte und Transparenz

- Dashboard-KPIs, Charts, Moduldetails, Overview und CSV/PDF/XLSX nutzen denselben gefilterten SQL-Vertrag; `moduleSiteScope()` wird für alle Endpunkte aus dem Fachrecht des jeweiligen Moduls abgeleitet.
- Stichtags-KPIs bleiben unabhängig vom gewählten Berichtszeitraum am Stichtag.
- Exporte sind hart auf 5.000 Zeilen begrenzt. Test mit 5.001 Treffern: `x-report-row-count: 5000`, `x-report-truncated: true`, Dateitext `Hinweis: Ausgabe gekürzt – 5000 von 5001 Datensätzen.`, Auditdetail mit `count=5000,total=5001,truncated=true`.
- Dateiname und PDF-Kopf folgen der tatsächlich wirksamen Betrachtung; ein Stichtagswunsch für ein reines Zeitraummodul erzeugt keinen irreführenden Stichtagsexport.
- Jeder KPI trägt weiterhin Fachdefinition, Berechnung, Bezugszeitraum/Stichtag, Aktualisierungszeitpunkt, Datenbereich, Quelle und berechtigungsabhängigen Hinweis.

## 9. Geänderte und neue Dateien

- `backend/src/routes/phase5.ts`
- `backend/src/services/reporting-config.ts`
- `backend/src/services/reporting-dashboard.ts`
- `backend/src/services/reporting-domain.ts`
- `backend/tests/phase5.test.ts`
- `backend/tests/reporting-center.integration.test.ts`
- `backend/tests/reporting-services.test.ts`
- `frontend/src/pages/Reports.tsx`
- `frontend/src/components/reporting/types.ts` (neu)
- `frontend/src/components/reporting/state.ts` (neu)
- `frontend/src/components/reporting/labels.ts` (neu)
- `frontend/src/components/reporting/parts.tsx` (neu)
- `frontend/tests/reporting-state.test.ts` (neu)
- `e2e/reporting-center.spec.ts`
- `docs/QA/REPORTING-FINAL-SECURITY-UND-HISTORIEN-AUDIT.md` (neu)
- `docs/QA/screenshots/reporting-center-admin-*.png` (neu)
- `docs/QA/screenshots/reporting-center-operator-*.png` (neu)
- `docs/QA/screenshots/reporting-center-viewer-*.png` (neu)
- `docs/QA/screenshots/reporting-center-tablet.png` (aktualisiert)

`iptv-android/` bleibt unversioniert und wird nicht committet. Die lokalen `.env`-Dateien sind von `.gitignore` erfasst und werden nicht committet.

## 10. Neue und erweiterte Tests

- `backend/tests/reporting-center.integration.test.ts`: Lebenslauf über mehrere Ausgabe-/Rückgabe-Zyklen, zukünftig angelegter Schlüssel, gleiche Zeitstempel mit ID-Tiebreak, spätere Inventur-/Verlustereignisse, nach dem Stichtag geschlossener Verlustmeldungsverlauf, ungeklärte Historie, Zwei-Mandanten-/Standorttrennung, Stichtag unabhängig vom Berichtszeitraum, fremde Objekt-/Kunden-/Mitarbeiter-IDs in allen 13 Modulen.
- `backend/tests/phase5.test.ts`: 13-Modul-Matrix inklusive Felder `permission`/`allowed_scopes`/`own_scope`, Site-Scope-Ablehnung für `customers`/`worktime`/`audit`, `own`-Ablehnung, Rechteänderung ohne Re-Login, fremde Fach-IDs, 5.000-Zeilen-Exportgrenze.
- `backend/tests/reporting-services.test.ts`: Dashboard-Vertrag mit 27 KPIs.
- `frontend/tests/reporting-state.test.ts`: 9 reine URL-, Alias-, Validierungs- und Drilldown-Tests.
- `e2e/reporting-center.spec.ts`: 14 Tests – Filter/Module/Exporte, KPI-/Chart-Drilldown mit Browser-zurück, Deep-Link-Normalisierung und unbekanntes Modul, Pagination, echte Rollen, zwei Mandanten/manipulierte IDs, 9 Kombinationen aus Rolle × Viewport mit Konsolenfehlerprüfung.

## 11. Testergebnisse

| Prüfung | Ergebnis |
|---|---|
| `npm run typecheck` | grün |
| `npm run lint` | grün |
| `npx tsc -b --force frontend` (ohne inkrementellen Cache) | grün |
| `npm run build` | grün; nur bekannter Vite-Hinweis Chunk > 500 kB |
| Backend-Regression `POSTGRES_TEST_DATABASE_URL=… npm test -w backend -- --runInBand` | **88 Suites / 894 Tests grün** |
| Fokussiert `(reporting-services\|phase5\|reporting-center\.integration)` | **3 Suiten / 66 Tests grün** |
| `reporting-center.integration.test.ts` | **20/20 grün** |
| `phase5.test.ts` | **32/32 grün** |
| Frontend-Regression `npm test -w frontend -- --run` | **22 Dateien / 245 Tests grün** |
| Fokussiert `reports.test.tsx` + `reporting-state.test.ts` | **2 Dateien / 22 Tests grün** |
| Reporting-E2E `npx playwright test e2e/reporting-center.spec.ts --workers=1` | **14/14 grün** |
| Lighthouse `/reports?modul=schedule` | **A11y 1,00 / Best Practices 1,00 / SEO 1,00**, 0 Findings |
| Lokaler Stack nach Änderungen | Backend `/health` ok, Frontend `/login` 200 |

Hinweis zur CI: der PostgreSQL-Integrationsjob enthält weiterhin die Suite `reporting-center`; die Unit-Suite `phase5.test.ts` wurde in diesem Audit lokal und fokussiert ausgeführt, ist aber nicht Teil des genannten CI-Regex.

## 12. Browser-Abnahme

Durchgeführt mit echten, isoliert geseedeten Benutzern gegen den lokalen Stack (`http://localhost:5173`, API `http://localhost:3000`) und Playwright/Chromium.

| Persona | Technischer User | Desktop 1440×900 | Tablet 768×1024 | Smartphone 390×844 |
|---|---|---|---|---|
| Administrator | `reporting-audit-admin@example.invalid` (`admin`) | 27 KPIs, 13 Module, kein Overflow, keine Konsolenfehler | wie Desktop | wie Desktop |
| Einsatzleiter (Proxy) | `reporting-audit-operator@example.invalid` (`operator`) | 27 KPIs, 13 Module, kein Overflow, keine Konsolenfehler | wie Desktop | wie Desktop |
| Standortverantwortlicher (Proxy) | `e2e-viewer@example.invalid` (`viewer`, 1 `user_site`) | 27 KPIs, 13 Module, kein Overflow, keine Konsolenfehler | wie Desktop | wie Desktop |

- Screenshots: `docs/QA/screenshots/reporting-center-{admin,operator,viewer}-{desktop,tablet,smartphone}.png`.
- Der KPI-Drilldown ändert die URL, fokussiert den Detailbereich und ist über Browser-zurück reversibel; Chart-Drilldowns setzen `status=`.
- Deep-Links mit Backend-Aliasen werden auf deutsche Parameternamen normalisiert; ein unbekannter Modul-Slug wird nicht als Datenquelle übernommen.
- CSV/PDF/XLSX antworten 200 mit `content-disposition`, `x-report-row-count` und `x-report-truncated`.
- Ein Benutzer aus Mandant B sieht bei fremder `site_id` 0 Zeilen; `site_id=not-a-uuid` wird mit 400 abgewiesen.
- Lighthouse wurde in diesem Audit erneut auf dem finalen Stand ausgeführt (`/reports?modul=schedule`): **Accessibility 1,00 / Best Practices 1,00 / SEO 1,00**, keine Findings. Berichte: `lighthouse.json` und `lighthouse.html` aus der Browser-Sitzung.

## 13. Berechtigungsprüfung – kompakte Befunde

| Prüfling | Ergebnis |
|---|---|
| `/reports/center/overview` | 200; 13 Module; Scope passend zum Fachrecht; Matrixfelder vorhanden |
| `/reports/center/dashboard` | 200; 27 KPIs; nur berechtigte Module |
| `/reports/center/analytics?module=<slug>` | 200; alle 13 Slugs mit echten Rollen geprüft |
| `/reports/center/modules/<slug>` | 200 für berechtigte Module; 403 bei fehlendem Fachrecht |
| `/reports/center/modules/documents?site_id=<foreign>` | 200 mit 0 Zeilen; kein Fremdobjekt sichtbar |
| `/reports/center/export?module=documents&format=csv|pdf|xlsx` | 200; Header, Audit und Kürzung geprüft |
| `own`-Grant | 403 am Center und an allen Modul-Deep-Links |
| Site-Grant für `customers`/`worktime`/`audit` | Modul ausgeblendet, Deep-Link 403 |
| Rechteentzug ohne Re-Login | 200 → 403 → 200 nach Wiederherstellung |

## 14. Performance und Indizes

Geprüft wurden die echten SQL-Verträge aus `backend/src/services/reporting-domain.ts` gegen die lokale Datenbank mit dem isolierten E2E-Tenant `00000000-0000-4000-8000-000000000101`. Die Pläne wurden mit `EXPLAIN (ANALYZE, BUFFERS, TIMING, COSTS OFF)` ausgeführt; die Parameter wurden aus `parseReportingFilters()` und `reportingQuery()` erzeugt, also nicht von Hand nachgebaut.

| Fall | Beobachtung |
|---|---|
| `keys_snapshot_agg` | ca. 31–115 ms, abhängig vom Cache; nutzt `key_inventory_checks_tenant_bundle_idx` und `key_inventory_check_items_pkey`, ca. 10k Shared-Buffer-Treffer über 129 Schleifen. Kein fehlender Index. |
| `keys_snapshot_rows` | ca. 63 ms. |
| `schedule_period_agg` | ca. 0,26 ms. |
| `documents_status_chart` | ca. 0,78 ms. |

Bestehende, passende Indizes:

- `backend/migrations/018_key_management.sql:37,62` – append-only `key_movements` mit `(tenant_id, key_id, created_at DESC)`.
- `backend/migrations/054_key_management_cockpit.sql:172-178` – Indizes für Belege, Verlustmeldungen und Inventuren.
- `backend/migrations/056_key_actions_pagination_indexes.sql:4` – Bewegungstyp/Zeit-Index.

**Ergebnis:** keine neue Migration und kein neuer Index sind durch die gemessenen Pläne gerechtfertigt. Künftige Beobachtungskandidaten bei deutlich größerem Produktionsdatenvolumen wären `key_inventory_checks(tenant_id, checked_at DESC, id DESC)` und/oder `key_receipts(tenant_id, key_id, kind, created_at DESC, id DESC)`; sie wurden bewusst **nicht** angelegt.

Reproduzierbare Planerzeugung (Auszug):

```bash
docker compose exec -T db psql -U securityops -d securityops -P pager=off \
  -c "SELECT tablename,indexname,indexdef FROM pg_indexes WHERE schemaname='public' \
      AND tablename IN ('key_movements','key_receipts','key_loss_reports', \
      'key_inventory_checks','key_inventory_check_items') ORDER BY tablename,indexname;"
```

Die `EXPLAIN ANALYZE`-Anweisungen wurden aus denselben `reportingQuery()`-Verträgen generiert, die auch Overview, Dashboard, Analytics, Details und Exporte verwenden. Damit wurde nicht gegen eine abweichende Test-SQL gemessen.

## 15. Bekannte Einschränkungen

1. `Standortverantwortlicher` und `Einsatzleiter` sind keine Datenbankrollen; die Abnahme erfolgte mit echten `viewer`/`operator`-Benutzern plus `user_sites`.
2. `own` ist für alle 13 Module nicht implementiert; eigene Datensätze werden nicht gezählt, fremde aber auch nicht angezeigt.
3. Die lokale Default-Migration vergibt breite Leserechte. Restriktive produktionsähnliche Grant-Konstellationen sind über Mock-/DB-Tests abgedeckt, aber nicht exhaustiv für jede denkbare Kombination.
4. Der CI-Integrationsjob prüft `reporting-center`, aber nicht die `phase5`-Unitsuite; diese wurde hier lokal ausgeführt.
5. Die Legacy-Berichte `/reports/statistics` und `/reports/:kind` bleiben ein bewusst separater SQL-Vertrag: sie nutzen weiterhin eine 90-Tage-Frist und die Alarmstatusmenge `open,escalated`, während das Reporting-Zentrum zentral 30 Tage und `open,acknowledged,escalated` verwendet. Die Legacy-Ausgaben sind nicht Teil der Center-KPI-/Drilldown-Konsistenz und wurden nicht auf den Center-Vertrag umgestellt.
6. Vite meldet weiterhin einen Chunk > 500 kB (nicht-regressiv, keine neue Abhängigkeit).

## 16. Offene Punkte

| Punkt | Grund | Wirkung | Nächster Schritt | Status |
|---|---|---|---|---|
| `own`-Scope im zentralen SQL-Vertrag | Kein Owner-Filter; `resource_owners` passt nicht auf die zusammengeführten Fachdatensätze | Module mit nur `own`-Recht bleiben ausgeblendet | Additiven Owner-Filter mit echter Fachbeziehung entwerfen, separat migrieren und testen | **nicht als erfolgreich markiert** |
| Fachrollen als echte RBAC-Rollen | Anwendung kennt nur `admin`, `operator`, `viewer`, `superadmin` | Fachliche Verantwortlichkeit steuert keinen Datenzugriff | Produktentscheidung + separates RBAC-Modellierungsthema | **nicht als erfolgreich markiert** |
| Legacy-Berichte auf Center-Vertrag umstellen | Bewusst separater, bestehender Vertrag; nicht Gegenstand dieses Audits | Andere Frist-/Statusdefinition als die 27 Center-KPIs | In separatem fachlichem Ticket entscheiden und migrieren | **nicht als erfolgreich markiert** |
| `phase5.test.ts` im CI-Regex | Bestehender CI-Aufbau wurde nicht verändert | Rechte-/Exporttests laufen lokal, aber nicht automatisch im Integrationsjob | CI-Regex um `phase5\.test\.ts` erweitern | **nicht als erfolgreich markiert** |
| Vite-Chunk > 500 kB | Bestehender Build-Aufbau | Größeres Initial-Bundle, keine funktionale Regression | Code-Splitting in separatem Ticket prüfen | **nicht als erfolgreich markiert** |

Die vorstehend offen markierten Punkte sind nicht unter „erfolgreich“ zu verstehen. Alle anderen genannten Kriterien sind durch die aufgeführten, tatsächlich ausgeführten Prüfungen belegt.

## 17. Commit-ID

Implementierungs-Commit: `7437ac3e23490d18869c3e9fdfda62854cbbb6dd`

Kurzform: `7437ac3`. Der anschließende, reine Metadaten-Commit ergänzt lediglich diese Angaben und die PR-Nummer im Bericht.

## 18. PR-Nummer

PR #78: `feature/reporting-final-security-audit` → `master`

URL: https://github.com/Xonni-star/SecurityOps-Platform/pull/78

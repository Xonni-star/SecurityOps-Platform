# Abschlussbericht – Kundenbericht-Center: Export-, Kennzahlen- und Portalprofessionalisierung

Datum: 2026-11-29 · Branch: `feature/customer-report-center-professionalization` · Basis: `dc0f770` · PR: [#82](https://github.com/Xonni-star/SecurityOps-Platform/pull/82) (PR #81 bleibt offen; kein direkter Merge auf `master`)

Dieser Bericht ersetzt die frühere P23-Dokumentation in dieser Datei. Deren Stand ist über den Merge `dc0f770` und PR #81 im Git-Verlauf erhalten.

## 1. Auftrag und Abgrenzung

Der Auftrag umfasste die verlustfreie PDF-/XLSX-Ausgabe, eindeutige Kennzahlen, eine serverseitig paginierte Portalzugriffsliste, Tests, Dokumentation und einen PR. Bestehende Datenmodelle, Migrationen, RBAC-, Mandanten-, Kunden-, Objekt-, Vier-Augen-, Widerrufs-, Audit- und SHA-256-Mechanismen blieben unverändert. Es wurde keine zweite Reporting-Architektur, keine Demo-Kennzahl, keine stille Kürzung und keine Produktivmigration eingeführt. `iptv-android/` wurde nicht verändert.

## 2. Geänderte Dateien und neue Assets

- Export: `backend/src/services/pdf.ts`, `backend/src/services/xlsx.ts`.
- Fachlogik/API: `backend/src/services/customer-report-domain.ts`, `backend/src/services/reporting-intelligence.ts`, `backend/src/routes/customer-report-center.ts`, `backend/src/routes/customer-reports.ts`, `backend/src/routes/dms.ts`, `backend/src/routes/dms-stage2.ts`, `backend/src/routes/phase4.ts`, `backend/src/routes/phase5.ts`, `backend/src/openapi.ts`.
- Frontend: `frontend/src/pages/CustomerReports.tsx`, `frontend/src/styles/customer-reports.css`.
- Abhängigkeiten/Container: `backend/package.json`, `package-lock.json`, `backend/Dockerfile`.
- Neue, geprüfte Font-Assets: `backend/assets/fonts/DejaVuSans.ttf`, `DejaVuSans-Bold.ttf`, `LICENSE-DejaVu.txt` und `README.md` mit SHA-256 und Lizenznachweis.
- Tests: `backend/tests/reporting-services.test.ts`, `backend/tests/customer-report-center.test.ts`, `backend/tests/customer-report-domain.test.ts`, `backend/tests/phase5.test.ts`, `backend/tests/helpers/pdf-text.ts`, `frontend/tests/customer-reports.test.tsx`, `e2e/customer-reports.spec.ts`, `e2e/helpers/pdf-text.ts`.
- Keine neue Datenbankmigration; bestehende Migrationen blieben unangetastet.

## 3. PDF-Funktionsumfang

`pdf.ts` nutzt jetzt `pdf-lib@1.17.1` mit `@pdf-lib/fontkit@1.1.1` und lokal vendorierten, subgesetzten DejaVu-Sans-/Bold-Schriften. Die erzeugten Dokumente enthalten ToUnicode-CMaps; Umlaute, Eurozeichen und typografische Zeichen bleiben kopier- und durchsuchbar. Deckblatt, Management-Kennzahlen, Vorperiodenvergleich, Verteilungen, Detailtabelle, Kopf-/Fußzeilen und dynamische Seitenzahlen sind vorhanden. Alle Zeitangaben nutzen `DD.MM.YYYY, HH:mm Uhr` in `Europe/Berlin`; Beispiel aus der echten Dateiprüfung: `29.11.2026, 21:45 Uhr`.

## 4. PDF-Kürzung und Umbruch behoben

Es gibt keinen `maxLines`-Parameter und keine Ellipsen mehr. `wrapText()` umbrochen zeichenerhaltend mit Font-Messung; Tabellenköpfe werden gewrappt und auf jeder Folgeseite wiederholt. Eine einzelne sehr lange Zelle wird über mehrere Seiten fortgesetzt, ohne Zeilen zu verlieren. Die echte Dateiprüfung erzeugte einen 187.687-Byte-PDF mit 42 Seiten: Der 72.674 Zeichen lange Testtext war vollständig enthalten (2.600/2.600 Wiederholungen, Anfang und `ENDE` vorhanden), der Tabellenkopf erschien 39-mal, Seitenzahlen und der vollständige Zeitstempel waren vorhanden, keine Auslassungspunkte. Die undotierte Fontlizenz erlaubt ausdrücklich Einbettung und Weitergabe; die Checksummen stehen in `backend/assets/fonts/README.md`.

## 5. XLSX-Langtexte und Zellgrenze

`xlsx.ts` begrenzt Zellen weiterhin auf 32.767 UTF-16-Zeichen, lagert längere Texte aber verlustfrei in das Blatt `Langtexte` aus. Die Ursprungszelle verweist mit `[Volltext im Blatt „Langtexte“: Bericht!A2, 2 Teile]` auf Referenz, Feld und Teilezahl.Überschriften, Spaltenbreiten, eingefrorene Kopfzeilen, AutoFilter, Zeitstil und `wrapText` bleiben erhalten; XML wird für `& < > " '` escaped und Zeilenumbrüche bleiben erhalten. Die echte Dateiprüfung ergab 83.715 Bytes, 72.930 Zeichen, 3 Teile, alle ≤ 32.767 Zeichen; nach XML-Dekodierung war der Langtext einschließlich `<Tag>`, `&`, Anführungszeichen, Eurozeichen und Zeilenumbruch vollständig rekonstruierbar.

## 6. Eindeutige Kennzahlen

Die Managementübersicht und die UI verwenden jetzt `Offene Berichtsprozesse`, `Nicht abgeschlossene Nachweise`, `Abgeschlossene Nachweise` und `Auffällige Nachweise`. `metric_definitions` wurden auf die neuen Keys `offene_berichtsprozesse`, `nicht_abgeschlossene_nachweise`, `abgeschlossene_nachweise` und `auffällig` umgestellt. `completeness_percent` heißt `Datenfeld-Vollständigkeit` und wird exakt erklärt mit „Anteil der Datensätze, bei denen alle definierten Pflichtfelder vorhanden sind.“ Diese Bezeichnung und Erläuterung erscheinen auch in PDF und XLSX.

## 7. Serverseitige Portal-Pagination

`GET /customer-portal/access` akzeptiert `page` (ab 1), `limit` (1–100, Standard 25), `search` und `status` (`active|disabled`). Suche und Filter laufen in der Datenbank mit `ILIKE ... ESCAPE`, Mandantenfilter und stabiler Sortierung `pa.updated_at DESC, pa.id DESC`; `count(*)` liefert `total`, `pages` und `page_count`. Die Antwort enthält zusätzlich `page`, `limit`, `search` und `status`. Das Frontend zeigt den Tab nur mit `account_security:manage` und bietet Suche, Statusfilter, Lade-, Leer- und Fehlerzustände sowie `ResponsiveTable`/`Pagination` in responsiver Darstellung. OpenAPI beschreibt Parameter und Response.

## 8. Sicherheitsprüfungen

Die Portalzugriffsliste benötigt weiterhin `account_security:manage` mit Tenant-/Systemscope; ein Portalbenutzer erhält 403. Alle Abfragen sind auf `pa.tenant_id` des angemeldeten Mandanten begrenzt. Der Suchausdruck maskiert `\`, `%` und `_`; ein ungültiger Statusfilter liefert 400. Der E2E-Lauf prüfte echte Rollen,CSRF, Mandantentrennung, Vier-Augen-Freigabe, Widerruf und die 403 für das Portal. Freigabe, Widerruf, Snapshot-Integrität, Export-Audit und schreibgeschütztes Portal blieben unverändert. Keine Tokens oder Zugangsdaten wurden in den Commit aufgenommen.

## 9. Tatsächlich ausgeführte Prüfungen

| Prüfung | Ergebnis |
|---|---|
| `npm test -w backend -- --runInBand` | 78/93 Suites grün, 858 Tests grün, 105 übersprungen, 0 fehlgeschlagen |
| `npm test -w frontend -- --run` | 23/23 Dateien, 268/268 Tests grün, 0 fehlgeschlagen |
| `npm run typecheck` | Backend und Frontend grün |
| `npm run lint` | Grün |
| `npm run build` | Backend `tsc` und Frontend `tsc -b` + Vite grün; nur Vite-Hinweis auf Chunk > 500 kB |
| `E2E_FIXTURE=isolated npx playwright test e2e/customer-reports.spec.ts` | 1/1 grün gegen den neu gebauten lokalen Stack |
| Echte PDF-Dateiprüfung | 42 Seiten, 187.687 Bytes, vollständiger Langtext, 39 wiederholte Tabellenköpfe, vollständiger Zeitstempel, Seitenzahlen, keine Ellipsen |
| Echte XLSX-Dateiprüfung | 3 Chunks ≤ 32.767 Zeichen, vollständiger Text, XML-Escaping, Zeilenumbruch, Frost/Filter, Referenzzelle |
| Font-Checksummen | Regular `7da195a7…848954`, Bold `e6476c1b…f27724`, Lizenz `7a083b13…8a93`; geprüft gegen das npm-Tarball |

## 10. Fehlgeschlagene Prüfungen und Ursachen

- Der erste vollständige Backend-Lauf hatte zwei `phase5.test.ts`-Fehler: alte Tests prüften rohe `%PDF-1.4`-Bytes/`xref` statt echter PDF-Inhalte, und eine OpenAPI-Einschübung hatte eine überzählige Klammer. Die Tests wurden auf ToUnicode-basierte Textextraktion umgestellt und die Klammer korrigiert; anschließend grün.
- Der erste E2E-Lauf lief gegen einen 2 Stunden alten Backend-Container ohne die neue Pagination; nach `docker compose up --build -d backend frontend` war der Endpunkt aktuell.
- Der zweite E2E-Lauf deckte einen echten Filterfehler auf: Suche auf E-Mail/Kundenname und Suche auf Benutzer-/Kunden-ID standen in zwei `AND`-Gruppen, sodass eine UUID-Suche 0 Treffer lieferte. Die Bedingungen wurden in eine `OR`-Gruppe zusammengefasst;_backend-Tests und E2E sind danach grün.
- Ein paralleler Frontend-Lauf zusammen mit Backend-Tests/Build meldete drei 5-Sekunden-Timeouts durch Ressourcenkonkurrenz. Der isolierte Wiederholungslauf war 268/268 grün; die Timeouts waren nicht fachlich. JSdom-Navigationsmeldungen im Frontend-Log sind bekannte Testumgebungs-Warnungen, keine Fehlschläge.

## 11. Offene Punkte und Risiken

- Der Vite-Build meldet einen Chunk über 500 kB. Das betrifft die bestehende Bundle-Struktur und ist kein Funktionsfehler.
- Die lokale Migrationstabelle enthält weiterhin die bereits aus P23 bekannte Lücke bei `069_dms_professionalisierung.sql`; diese Arbeit benötigt keine neue Migration und hat keine Migration erneut ausgeführt.
- Externe Benachrichtigungs-/Notrufkanäle sind nicht konfiguriert; ein Versand wird nicht vortäuscht.
- Es erfolgte kein Produktionszugriff und kein Produktionsdatenabgleich. Push und PR #82 sind erfolgt; beim Erstellen des PRs liefen 5 von 10 CI-Checks bereits erfolgreich, die übrigen standen noch aus. PR #81 bleibt getrennt offen.

## 12. Produktionsbereitschaft

Die fachlichen und technischen Prüfungen sind grün; PDF und XLSX wurden anhand echter erzeugter Dateien verifiziert, nicht nur anhand von Mocks. Die Änderungen sind additiv bzw. ersetzen ausschließlich die verlustbehafteten Export- und Paginationsteile. Nach PR-Review und vollständig grüner CI ist der Stand für die Integration in den Regelbetrieb geeignet. Ein Produktions-Rollout sollte wie bisher über den bestehenden Compose-/Migrationsprozess und mit bestätigter CI erfolgen; ohne diese Freigabe bleibt der Stand eine geprüfte, noch nicht ausgerollte Änderung.

## 13. P33 – PDF-Layoutoptimierung

Branch: `feature/customer-reports-pdf-layout-p33` · Basis: `origin/master` `9465861` (Merge von PR #82) · PR: [#83](https://github.com/Xonni-star/SecurityOps-Platform/pull/83) (offen, nicht gemergt). P33 baut auf dem gemergten P32-Stand auf, arbeitet nicht im alten P32-Branch und verändert keine Migrationen, kein Datenmodell und keine Abhängigkeiten.

### 13.1 Kopfzeilen und Seitenzahlen

`headerGeometry()` misst den Titel mit derselben eingebetteten Bold-Schrift und derselben Schriftgröße, mit der er gezeichnet wird. Für Titel und Seitenzahl sind getrennte horizontale Bereiche reserviert: Der Titelbereich endet 16 pt vor dem gemessenen Seitenzahltext. Die Schriftgröße wird von 9 pt bis 7 pt reduziert, wenn der Titel mehr als vier Zeilen benötigt; danach wächst die Kopfzeilenhöhe dynamisch und verschiebt den Body-Anfang kontrolliert nach unten. Der Titel wird vollständig gezeichnet, nicht gekürzt, mit Ellipsen oder hart abgeschnittenen Zeilen. Alle Zeilen bleiben innerhalb des dunklen Kopfzeilenbereichs. Die Seitenzahl wird mit `widthOfTextAtSize()` rechtsbündig gemessen und läuft auch bei mehrstelligen Seitenzahlen nicht in den Titel oder über den rechten Rand. Die Kopfzeile wird pro Seite aus der gespeicherten Geometrie gezeichnet; Abschnittswechsel (Deckblatt, Management-Zusammenfassung, Verteilung, Nachweisdetails) behalten das bestehende Verhalten, Folgeseiten derselben Tabelle wiederholen ihren jeweiligen Kopfzeilentitel.

### 13.2 KPI-Karten

Die harte Begrenzung auf zwei Zeilen (`slice(0, 2)`) ist entfernt. `kpiCards()` misst Labels und Werte zeilenweise mit den eingebetteten Fonts, wählt für große Werte absteigend 18/16/14/12/10 pt und berechnet eine gemeinsame Kartenhöhe aus der tatsächlich längsten Kartenkolumnen. Die Trennlinie liegt unterhalb der letzten Wertzeile, nicht mehr bei einer festen y-Koordinate. Deckblatt und Management-Zusammenfassung übernehmen die berechnete Höhe; das frühere `layout.y += 82` entfällt. Auch die Statusverteilung reserviert jetzt Platz für mehrzeilige Labels wie `Reihenfolge abweichend`. Ein Test mit `12345678901`, `1234567890`, `123456789`, langem Statuswert und dem dreizeiligen Label `Nicht abgeschlossene Nachweise` prüft den vollständigen Text und die tatsächliche Linienposition im erzeugten PDF.

### 13.3 Unicode und Grammatik

Die DejaVu-Regular/Bold-Assets und ihre Einbettung bleiben unverändert. `ÄÖÜ äöü ß`, `€`, typografische Zeichen und weitere von DejaVu unterstützte europäische Zeichen bleiben verlustfrei und mit ToUnicode extrahierbar. Nicht vorhandene Glyphen werden sichtbar als `[U+XXXX]` markiert; ein Test mit `Å É Ð Ł Þ Ş Č Ž µ † ‡ • …`, CJK-Zeichen und einem Emoji prüft genau dieses Verhalten. Messung und Zeichnung verwenden dieselben Fontparameter. Die zentrale Konstante `COMPLETENESS_NOTE` lautet jetzt korrekt „Anteil der Datensätze, bei denen alle definierten Pflichtfelder vorhanden sind.“ Die Tests in Backend und Frontend sowie dieser Bericht wurden nachgezogen. Der fachlich anders lautende Text in `customer-report-domain.ts` (`Anteil der Datensätzen ...` im Kontext eines anderen Feldes) blieb unverändert.

### 13.4 Testsupport und tatsächlich ausgeführte Prüfungen

`backend/tests/helpers/pdf-text.ts` extrahiert jetzt zusätzlich zu Text pro Seite die Segmentkoordinaten `x`, `y`, Schriftgröße, gemessene Breite und gezeichnete Linien aus dem echten Content-Stream. Die Prüfungen arbeiten mit real erzeugten PDF-Dateien, nicht mit geratenen Byte-Mustern.

| Prüfung | Ergebnis |
|---|---|
| `npm test -w backend -- --runInBand tests/reporting-services.test.ts` | 20/20 grün, einschließlich neuer P33-Tests für langen/extremen Titel, Unicode und KPI-Geometrie |
| `npm test -w backend -- --runInBand tests/customer-report-center.test.ts` | 34/34 grün, einschließlich neuem Route-Test für langen Titel und überarbeiteter Grammatikerwartung |
| `npm test -w backend -- --runInBand --testPathPattern='customer-report|reporting-services'` | 4 Suites grün, 1 Suite übersprungen; 66 Tests grün, 6 übersprungen |
| `npm test -w backend -- --runInBand` (vollständig) | 78/93 Suites grün, 862 Tests grün, 105 übersprungen, 0 fehlgeschlagen |
| `npx vitest run tests/customer-reports.test.tsx` (Frontend) | 19/19 grün |
| `npm run typecheck -w backend` | grün |
| `npm run build -w backend` | grün |
| `npm run lint` (Repository) | grün |

### 13.5 Abgrenzung und bekannte Einschränkungen

Es gibt keine neue Abhängigkeit, keine neue Migration, kein Redesign und keine Änderung an Exportlogik, Snapshots, SHA-256, Vier-Augen, Audit, Mandantentrennung, Portal-RBAC, CSV-Injection-Schutz oder XLSX-Langtexten. Pixelgenaue Bildvergleiche wurden nicht durchgeführt; die Layoutprüfung stützt sich auf extrahierten ToUnicode-Text und echte Content-Stream-Koordinaten. CJK-Zeichen werden mangels Glyphe sichtbar markiert statt gerendert. Ein PR wird vorbereitet, aber ohne Freigabe nicht gemergt.

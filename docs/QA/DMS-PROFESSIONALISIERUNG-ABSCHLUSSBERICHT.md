# Abschlussbericht – DMS-Master-Professionalisierung

## 1. Auftrag und Stand

Der Bereich **Dokumente & Auswertungen → Dokumente** wurde auf dem eigenen Branch
`feature/dms-master-professionalization` ausgehend von `origin/master` /
`2292e8c` (Merge von PR [#72]) vollständig analysiert, fachlich vervollständigt
und qualitätsgesichert.

PR [#72] und die vorausgegangenen Arbeiten aus PR [#69], PR [#70] und PR [#71]
sind bereits in `master` enthalten und wurden nicht verändert. Der neue Branch
enthält ausschließlich die in diesem Auftrag identifizierten P0-/P1-Lücken.

Es wurden keine Produktionsmigration, kein Produktionsdatenabgleich, kein
Deployment und kein Merge ohne ausdrückliche Freigabe ausgeführt.
`iptv-android/` blieb unberührt.

## 2. Bestandsaufnahme und konkrete Lücken

Die Analyse ergab folgende reproduzierbare Defizite:

- Der Metadaten-PATCH prüfte nicht den Zielzustand aus gespeicherter Zeile plus
  Patch, war nicht transaktional, auditierte keine Vorher-/Nachher-Werte und
  entzog eine Freigabe nicht zuverlässig bei fachlich relevanter Änderung.
- Kunde/Mitarbeiter, Gerät/NFC und Objektbereich konnten in unzulässigen
  Kombinationen gespeichert werden; dependente Auswahlmöglichkeiten fehlten.
- Die Dokumentenakte war nicht nach Stammdaten, Zuordnungen, Gültigkeit/
  Prüfpflichten, Freigabe, Dateiinformationen und Versionen gegliedert.
- Fristen waren nur teilweise als KPI und Filter abgebildet; Erinnerungen gab es
  nicht.
- Suche und Filter umfassten nicht alle geforderten Entitäten; Kennzahlen und
  Filteroptionen mussten weiterhin aus autorisierten Basiszeilen statt aus der
  gefilterten Seite stammen.
- Es gab keine DMS-eigenen, berechtigungsgeprüften Exporte mit aktiven Filtern.
- Die Klickfilter setzten die bisherige Sicht ganz zurück statt die gewählte
  KPI-Dimension additiv zu ersetzen; „Filter anwenden“ löste eine Doppelanfrage
  aus.
- Serverseitige Feldfehler wurden im Formular nicht an der jeweiligen Eingabe
  angezeigt.

## 3. Backend-Umsetzung

### 3.1 Metadaten, Zuordnungen und Freigabe

- Neues `backend/src/services/dms-metadata.ts` mit gemeinsamer
  Zielzustandsvalidierung für Upload und PATCH. Die Regeln verbieten gleichzeitige
  Kunden-/Mitarbeiterzuordnung sowie gleichzeitige Geräte-/NFC-Zuordnung,
  erzwingen die passende Kategorie und prüfen Gültigkeits-/Prüfdaten in
  `Europe/Berlin`.
- `dmsMetadataFieldErrors()` überführt Fachfehler in `ApiError.fields`, damit API
  und UI dieselbe Fehlerdomäne verwenden.
- Der PATCH in `backend/src/routes/dms.ts` lädt die Zeile mit `FOR UPDATE`,
  verwendet einen Advisory Lock, prüft alte und neue Objekt-/Kundenrechte, die
  aktive Kunden-/Objektbeziehung sowie Geräte-, NFC- und Bereichszugehörigkeit.
- Fachlich relevante Änderungen setzen die Freigabe in derselben Transaktion auf
  `pending_approval` zurück, löschen `approved_by`, `approved_at`,
  `approved_version_id`, `reviewed_at`, `approval_feedback` und
  `rejection_reason` und auditieren `dms.document.approval_invalidated` mit
  `changes`, `changed_fields` und `approval_reset`. Ein No-Op lässt die Freigabe
  unangetastet.
- Freigabe, Download und Vorschau bleiben auf `approved_version_id` gepinnt;
  eine neue Fassung entzieht die Freigabe transaktional. Selbstfreigabe bleibt
  auch für Systemadmins verboten.

### 3.2 Suche, Kennzahlen und Exporte

- Erweiterte `dms:read`-abgesicherte Liste mit `deadline`-Kategorien
  (`today`, `within_7d`, `within_30d`, `overdue`, `not_yet_valid`, `unlimited`,
  `no_validity`, `review_pending`), `location_id`, Mitarbeiter-, Kunden-, Geräte-,
  NFC- und Kategoriefiltern sowie Suche über Titel, Nummer, Beschreibung,
  Dateiname, Art, Kunde, Objekt, Bereich, Mitarbeiter, Verantwortlicher, Gerät
  und NFC.
- Neue Kennzahlen für alle Fristenlagen, Prüfstatusse und fehlende
  Verantwortlichkeiten. Kennzahlen und Filteroptionen stammen weiterhin aus
  `result.base`, die Tabelle aus `result.filtered`.
- Neuer Export `GET /api/v1/dms/documents/export?format=csv|pdf|xlsx` nutzt die
  bestehenden Helfer `pdfReportLines`, `xlsxWorkbook`, `reportCsv` und
  `reportHeaders`. Er verwendet exakt die aktiven Filter, den Zeitstempel in
  `Europe/Berlin`, eine Überschrift, CSV-Injektionsschutz und das Audit-Ereignis
  `dms.report.exported` inklusive betroffener Dokument-IDs. Die PDF-Vorschau ist
  bewusst auf 25 Datensätze begrenzt und verweist für vollständige Daten auf
  CSV/XLSX.
- Die Route ist vor `GET /dms/documents/:documentId` registriert, damit `export`
  nicht als UUID interpretiert wird.

### 3.3 Fristen, Reporting und Dokumentation

- Neue additive Migration `072_dms_deadline_reminders.sql` mit RLS und
  In-App-Subscriptions.
- Neuer Dienst `backend/src/services/dms-reminders.ts` nutzt
  `queueNotificationEvent`, `notification_deliveries`, Worker-Lease und
  Idempotenzstatus aus den bestehenden Erinnerungsdiensten. Es wird kein neuer
  Provider eingeführt und keine Erfolgsmeldung ohne eingerichteten/getesteten
  Provider ausgegeben. Konfiguration: `DMS_REMINDER_DAYS` und
  `DMS_REMINDER_INTERVAL_MS`.
- `reportingQuery(..., customerDocumentsVisible)` und
  `customerDocumentsVisible(req)` schützen die DMS-Module `documents` und
  `retention` vor nicht berechtigten Kundendokumenten; `customer_documents:read`
  gilt dort nur auf Mandanten-/Systemebene.
- OpenAPI dokumentiert den Export, alle 16 erlaubten PATCH-Felder mit
  `additionalProperties: false` und die Filterparameter; die Coverage-Prüfung
  wurde entsprechend erweitert.

## 4. Frontend-Umsetzung

`frontend/src/pages/Dms.tsx` wurde vollständig umgebaut:

- Die Dokumentenakte ist in **Stammdaten**, **Zuordnungen**, **Gültigkeit und
  Prüfpflichten**, **Freigabe**, **Dateiinformationen**, **Fassungen** und
  **Änderungshistorie** gegliedert. Die Fristenlage zeigt deutsche Beschriftungen.
- Ein bearbeitbarer Draft umfasst alle 16 PATCH-Felder. Objektbereich, Geräte und
  NFC-Geräte werden abhängig vom gewählten Objekt aus den zuständigen
  Fachmodulen geladen (`object-context`, `devices/locations`,
  `devices/inventory`, `nfc-devices/filter-options`). Es entstehen keine
  doppelten Stammdaten.
- Serverseitige `ApiError.fields` werden direkt an den Eingabefeldern angezeigt.
  Lade-, Leer-, Fehler-, Erfolgs- und Sperrzustände sind eindeutig und ohne
  funktionslose Buttons.
- Die KPI-Klicks ersetzen nur die KPI-Dimension und erhalten Objekt-, Kunden-,
  Mitarbeiter- und weitere Fachfilter. Die Fristen-KPIs sind vollständig
  anklickbar. „Filter anwenden“ löst keine zweite Anfrage mehr aus.
- Upload und neue Fassung übermitteln alle Metadaten inklusive Objektbereich,
  Verantwortlichem, Gerät/NFC und Fristen; der Upload validiert unzulässige
  Kombinationen bereits im Client. Ein erfolgreicher Virenscan wird nicht als
  fachliche Freigabe dargestellt.
- Exportbuttons für CSV, Excel und PDF verwenden die aktiven Filter und zeigen
  Erfolg erst nach erfolgreichem Download an.
- Versionen werden absteigend sortiert; die freigegebene Fassung bleibt eindeutig
  erkennbar.

## 5. Tests und Verifikation

| Prüfung | Ergebnis |
| --- | --- |
| Backend vollständig (`npm test -w backend -- --runInBand`) | **71 Suites / 677 Tests bestanden**, 11 Suites / 65 Tests übersprungen |
| Frontend vollständig (`npm test -w frontend`) | **19 Dateien / 206 Tests bestanden** |
| Typecheck Backend + Frontend | bestanden |
| ESLint (`npm run lint`) | 0 Fehler, 0 Warnungen |
| Build Backend + Frontend | bestanden (nur bekannter Chunk-Größenhinweis) |
| E2E isoliert (`customer-reports.spec.ts`, `reporting-center.spec.ts`, `dms.spec.ts`) | **5 Tests bestanden** |
| Migration `072` lokal angewendet | bestanden |
| Echte Browserabnahme `/dms` inklusive Konsole und Netzwerk | bestanden |
| GitHub-Checks an PR [#73] | **10/10 erfolgreich** |

Neue bzw. erweiterte Testdateien:

- `backend/tests/dms-metadata-validation.test.ts`: Zielzustandsregeln und
  Feldfehler.
- `backend/tests/dms-completeness.test.ts`: vollständige Metadaten, Audit mit
  Vorher-/Nachher-Werten, Freigabe-Reset, gelöschte Dokumente, Feldfehler.
- `backend/tests/dms-patch-export.test.ts`: PATCH, Export, Suche und Filter.
- `backend/tests/dms-reminders.test.ts`: Idempotenz, Mandantentrennung,
  Europe/Berlin und Worker-Lease.
- `backend/tests/dms-migration.test.ts`, `openapi-coverage.test.ts`,
  `phase5.test.ts`, `reporting-services.test.ts`: Migration `072`, OpenAPI,
  Kundendokumentenrechte und CSV-Schutz.
- `frontend/tests/dms.test.tsx`: vollständige Akte, abhängige Zuordnungen,
  Upload neuer Fassung, Fristen-KPIs, Exporte, Feldfehler und Lade-/Fehlerzustände.
- `e2e/dms.spec.ts`: Zielzustandsprüfung, Fristenfilter, echte Exporte,
  Audit-Ereignis `dms.report.exported`, Browserbearbeitung und Download.

Alle E2E-Läufe nutzten die isolierte Fixture (`E2E_FIXTURE=isolated`) mit
Testkonten. Es wurden keine produktiven Dokumente verändert.

## 6. Browserabnahme

Die Abnahme erfolgte gegen `http://localhost:5173/dms` mit dem Operator-Konto
`reporting-e2e@example.invalid`.

- Anmeldung mit gültiger Geräte-ID; Seite ohne Weiterleitung und ohne
  Konsolenfehler geöffnet.
- Dokument mit Objekt, Mitarbeiter, Personaldokumentkategorie und Datei über die
  Oberfläche hochgeladen; Virenscan „Geprüft“, SHA-256 und Version v1 sichtbar.
- Akte mit allen Fachsektionen geöffnet; `Fristenlage: Kein Ablaufdatum`
  deutsch beschriftet.
- Titel über die Akte geändert; Erfolgsmeldung und Audit-Eintrag mit
  Vorher-/Nachher-Wert in der Änderungshistorie sichtbar.
- CSV-Export ausgelöst: HTTP 200, `Content-Disposition: attachment`,
  103 Zeilen, vollständiger Download `dms-bericht-2026-11-28.csv`.
- Console: 0 Fehler. Netzwerk: 0 fehlgeschlagene Anfragen in dieser Abnahme.
- Das Testdokument wurde anschließend mit Administratorrecht wieder gelöscht.

Die früheren `net::ERR_ABORTED`-Einträge in einer älteren Fassung von
`docs/QA/screenshots/dms-browser-acceptance.json` stammten aus vorherigen
Navigationen und werden nicht als aktuelle Anwendungsfehler oder als Beleg für
„0 API-Fehler“ in dieser Abnahme gewertet. Die Datei wurde entsprechend
aktualisiert.

## 7. Sicherheit und Datenhaltung

- Alle Schreib- und Lesezugriffe bleiben serverseitig mandanten-, objekt-,
  kunden- und berechtigungsgeprüft; Frontend-Sichtbarkeit ist keine
  Sicherheitsgrenze.
- Nicht freigegebene, quarantänisierte oder scanfehlerhafte Fassungen sind nicht
  downloadbar; Downloads nutzen sanitierte Dateinamen, Content-Disposition,
  SHA-256 und Blob-Größe.
- Freigabeentzug, Metadatenänderungen, Import, Export und Statuswechsel werden
  vollständig auditiert.
- Die zentrale Qualifikationsstatusberechnung wurde nicht dupliziert; DMS nutzt
  dieselben Berliner Tageswerte und `daysUntil`-Logik.
- Erinnerungen laufen ausschließlich über den realen Notification-Provider;
  ohne Provider wird kein Versand behauptet.

## 8. Bekannte Einschränkungen

- Ein Abgleich mit Produktionsdaten, eine Produktionsmigration und ein
  Produktionsdeploy wurden ohne ausdrückliche Freigabe nicht durchgeführt.
- Die PDF-Vorschau ist auf 25 Zeilen begrenzt; vollständige Exporte stehen als
  CSV/XLSX zur Verfügung.
- Externe Benachrichtigungen setzen eine konfigurierte Subscription und einen
  getesteten Provider voraus.
- Der Frontend-Build meldet unverändert einen nicht funktionalen
  Chunk-Größenhinweis über 500 kB.
- `iptv-android/` bleibt untracked und wurde nicht einbezogen.

## 9. Review-Übergabe

Die Änderungen liegen auf `feature/dms-master-professionalization` (Commit
`1ee5ece`) und wurden als Review-PR
[#73 – Vollständige DMS-Professionalisierung: Metadaten, Fristen, Exporte und Akten](https://github.com/Xonni-star/SecurityOps-Platform/pull/73)
eingereicht. Zum Abschluss waren dort **10 von 10 Checks erfolgreich**. Ein
Merge in `master` erfolgt nicht durch die ausführende Instanz.

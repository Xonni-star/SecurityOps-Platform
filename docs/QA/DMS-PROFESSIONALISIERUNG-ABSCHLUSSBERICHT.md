# Abschlussbericht – DMS-Professionalisierung (Follow-up)

## 1. Auftrag und Stand

Der Bereich **Dokumente & Auswertungen → Dokumente** wurde auf dem eigenen Branch
`feature/dms-professionalization` (Basis nach Merge von `origin/master` /
`8fbe8e3`, Stand 28.11.2026) fachlich und technisch vervollständigt. Die
vorausgegangenen Arbeiten aus PR [#68], PR [#69], PR [#70] und PR [#71] sind in
`master` gemergt; der Branch wurde nach dem Merge von PR [#71] integriert.

Der Fokus dieses Follow-ups lag auf den reproduzierbaren P0-Fehlern und den
P1-Anforderungen aus der Bestandsaufnahme:

- „Prüfung fällig“ filtert tatsächlich serverseitig und ist von „überfällig“ getrennt.
- Kennzahlen und Filteroptionen stammen aus autorisierten Basiszeilen, nicht aus der
  gefilterten Tabellenseite.
- Dokumentenakten sind direkt per ID ladbar – auch außerhalb der aktuellen Liste.
- Selbstfreigabe ist im Frontend ausgeblendet und im Backend auch für Systemadmins
  verbindlich untersagt.
- Unzulässige Statuswechsel, Freigabeentzug bei neuer Fassung und Download-Sperren
  sind serverseitig erzwungen.
- Fristen, Aktivitäten, vollständige Fassungen, kombinierbare Filter, Debouncing und
  Race-Schutz sind umgesetzt.

Es wurden keine Produktionsmigrationen, keine Produktionsdatenabgleiche und keine
Deployments ausgeführt. `iptv-android/` blieb untracked und unberührt.

## 2. Umsetzung

### 2.1 Backend und Datenbank

- Neue additive Migration `backend/migrations/071_dms_review_metadata.sql`
  (nach dem Merge von PR [#71] von `070` auf `071` umnummeriert, damit die
  Kundenberichte-Migration `070` ihre eigene Version behält):
  `submitted_at`, `submitted_by`, `approved_version_id`, `original_filename`,
  Fremdschlüssel `dms_documents_approved_version_fkey` sowie Indizes. Die Migration
  wurde lokal angewendet (`Applied 1 migration(s)`); bestehende Migrationen wurden
  nicht verändert. `backend/tests/dms-migration.test.ts` prüft die Sortierung.
- `backend/src/routes/dms.ts`:
  - `review_status`-Filter mit `due|overdue|due_soon|pending|none` und Trennung in
    `result.base` (Kennzahlen/Optionen) und `result.filtered` (Tabelle).
  - `document_id`-Filter und direkter, autorisierter Abruf
    `GET /api/v1/dms/documents/{documentId}` über `result.filtered[0]`.
  - Erweiterte Kennzahlen: `scan_error`, `review_overdue`, `frist_today`,
    `frist_7d`, `frist_30d`, `frist_overdue` und quarantänebereinigte Statuswerte.
  - Overview liefert `document_number`, `submitted_at`, `submitted_by_email`,
    `created_by`, `scan_status` und einen autorisierten `activities`-Feed.
  - Einreichung, Freigabe, Rückgabe, Archivierung, Wiederherstellung und Löschen
    pflegen die neuen Review-Metadaten und den `approval_feedback`.
  - Download und Vorschau sind auf die freigegebene Fassung gepinnt; eine neue
    Version entzieht Freigabe und `approved_version_id` transaktional.
  - Die Audit-Historie ist mit `dms:read` erreichbar; Viewer sehen echte Einträge
    statt eines künstlichen Hinweises oder einer `403`.
- Selbstfreigabe: Die bisherige Systemadmin-Ausnahme wurde entfernt. Ein expliziter
  Test prüft, dass auch ein `superadmin` das eigene Dokument nicht freigeben kann.
- Dateitypen: WebP wurde in Whitelist, Magic-Bytes-Prüfung, `.env.example` und
  `docker-compose.production.yml` ergänzt.
- OpenAPI: `GET /dms/documents/{documentId}` und `review_status` sind dokumentiert
  und in der Coverage-Prüfung erfasst.

### 2.2 Frontend

`frontend/src/pages/Dms.tsx` wurde entsprechend erweitert:

- 13 KPI-Karten inklusive „Virenscanfehler“, „Prüfung fällig“ und „Prüfung
  überfällig“; Klick setzt den echten Filter (`review_status=due|overdue`), „Gesamt“
  setzt ihn zurück.
- Neue Sektion „Fristen und Sicherheit“ mit heute / 7 / 30 Tagen / überfällig und
  Quarantäne-Hinweis; Berechnung erfolgt serverseitig in `Europe/Berlin`.
- Neue Sektion „Aktuelle Aktivitäten“ mit echten Audit-Ereignissen und direkter
  Aktenöffnung.
- Offene Freigaben als vollständige Tabelle mit Titel, Nummer, Kunde, Objekt,
  Ersteller, Einreichdatum, Fassung, Virenscanstatus und Aktion. Die Akte wird über
  `GET /dms/documents/:id` geladen, nicht über die aktuelle Tabellenauswahl.
- Freigabe-Button wird bei `created_by === storedUser().id` ausgeblendet; der
  Hinweis auf die unabhängige Prüfperson ist rollengerecht formuliert.
- Vollständige Dokumentenakte mit Stammdaten, Gültigkeit, Prüf- und Freigabestatus,
  freigegebener Fassung, Dateiname, Verknüpfungen, Fassungsverlauf und Historie.
- Sichere versionsbezogene Vorschau und Downloads: PDF, Bild, Text mit Zoom und
  Vollbild; Downloadname nutzt `original_filename`; nicht freigegebene, abgelehnte
  und quarantänisierte Fassungen bieten keinen Download an.
- Listenladen mit `AbortController`, Sequenz-Guard und 250-ms-Debouncing für die
  Suche; verspätete Antworten älterer Filter werden verworfen.
- Upload und neue Fassung übermitteln `file_name`, damit der Originaldateiname in
  Akte und Download erhalten bleibt.

Styles für Aktivitätsliste, Vorschau-Steuerung, Vollbild und Textvorschau wurden in
`frontend/src/polish.css` ergänzt. Bestehende Komponenten und deutsche
Formatierungshelper wurden weiterverwendet.

## 3. Tests und Verifikation

| Prüfung | Ergebnis |
| --- | --- |
| Backend vollständig (`npm test -w backend -- --runInBand`) | **67 Suites / 643 Tests bestanden**, 11 Suites / 65 Tests übersprungen |
| Frontend vollständig (`npm test -w frontend`) | **19 Dateien / 201 Tests bestanden** |
| Typecheck Backend + Frontend | bestanden |
| ESLint (`npm run lint`) | 0 Fehler, 0 Warnungen |
| Build Backend + Frontend | bestanden (nur bekannter Chunk-Größenhinweis) |
| Production-Compose-Integration (`npm run test:production-compose`) | bestanden; Migrationen `070`/`071` ohne Versionskollision |
| E2E isoliert (`customer-reports.spec.ts`, `dms.spec.ts`, `reporting-center.spec.ts`) | **5 Tests bestanden** |
| Migration `071` lokal angewendet | bestanden |
| Browserabnahme `/dms` (reload, KPI, Rückweg, Konsole, Netzwerk) | bestanden |

Neue bzw. erweiterte Testdateien:

- `backend/tests/dms-review-metadata.test.ts` (neu): Review-Filter, direkte Akte,
  404/400, Kennzahlen, Aktivitäten.
- `backend/tests/dms-approval.test.ts`: expliziter Test gegen Selbstfreigabe mit
  Systemadmin-Recht.
- `backend/tests/dms-professionalisierung.test.ts`,
  `backend/tests/dms-migration.test.ts`, `backend/tests/openapi-coverage.test.ts`,
  `backend/tests/device-management.test.ts`: an neue Felder/Filter angepasst.
- `frontend/tests/dms.test.tsx`: KPI-Filter, direkte ID-Öffnung, Selbstfreigabe,
  Debouncing und Race-Schutz.
- `e2e/dms.spec.ts`: P0-Regressionen inklusive Freigabe außerhalb der Seite,
  Selbstfreigabe 403, Versions-Pinnung, Review-Filter und KPI-Unabhängigkeit.

Die E2E-Läufe nutzten ausschließlich die isolierte Fixture
(`E2E_FIXTURE=isolated`) mit Testkonten. Es wurden keine produktiven Dokumente
verändert.

## 4. Browserabnahme

Die aktuelle Oberfläche wurde gegen `http://localhost:5173/dms` erneut geladen und
geprüft:

- Alle 13 KPI-Karten, die Fristenübersicht, „Aktuelle Aktivitäten“, offene
  Freigaben und die gefilterte Dokumenttabelle werden gerendert.
- Klick auf „Prüfung fällig“ setzt `Prüfstatus = Prüfung fällig` und löst
  `GET /api/v1/dms/documents/query?review_status=due&…` mit HTTP 200 aus.
- Klick auf „Gesamt“ entfernt den Prüffilter wieder und lädt die ungefilterte
  Übersicht erneut mit HTTP 200.
- Console: 0 Fehler. Netzwerk: 0 fehlgeschlagene Anfragen in dieser Prüfung.

Historisch enthält `docs/QA/screenshots/dms-browser-acceptance.json` aus der
vorherigen Abnahme `net::ERR_ABORTED`-Einträge. Diese traten bei wiederholten
Navigationen/Reloads auf und waren keine Anwendungsfehler; in der erneuten
gezielten Prüfung traten keine abgebrochenen Anfragen auf.

## 5. Sicherheit und Datenhaltung

- Mandanten-, Standort-, Kunden-/Mitarbeiter- und RBAC-Prüfungen bleiben
  serverseitig; Frontend-Sichtbarkeit ist keine Sicherheitsgrenze.
- Freigabe und Download folgen dem Zustandsautomaten Entwurf → Virenprüfung →
  Prüfung → Freigabe/Rückgabe. Quarantäne, `rejected` und nicht freigegebene
  Fassungen sind nicht herunterladbar.
- Freigabeentzug bei neuer Version ist transaktional und betrifft auch
  `approved_version_id`; Download und Vorschau folgen genau dieser Fassung.
- Selbstfreigabe ist auch für Systemadmins verboten und wird zusätzlich im UI
  ausgeblendet.
- Uploads bleiben idempotent und werden nach Typ, Magic Bytes, Größe und Scanstatus
  geprüft; der Originaldateiname wird sanitisiert und auditiert.
- Statuswechsel und alle Workflow-Schritte werden als Audit-Ereignisse
  protokolliert; die Historie ist mit `dms:read` autorisiert sichtbar.

## 6. Bekannte Einschränkungen

- Ein Abgleich mit Produktionsdaten, eine Produktionsmigration und ein
  Produktionsdeploy wurden ohne ausdrückliche Freigabe nicht durchgeführt.
- Externe Benachrichtigungen werden weiterhin nur über einen real konfigurierten
  Provider versendet; lokal wird kein erfolgreicher Versand vortäuscht.
- DMS-spezifische PDF-/XLSX-/CSV-Exporte (P2) wurden in diesem Follow-up nicht neu
  eingeführt; das bestehende Reporting-Zentrum blieb unverändert und ist über die
  E2E-Tests gegen Regressionen geprüft.
- Der Frontend-Build meldet unverändert einen nicht funktionalen
  Chunk-Größenhinweis über 500 kB.
- `iptv-android/` bleibt untracked und wurde nicht einbezogen.

## 7. Review-Übergabe

Die Änderungen liegen auf `feature/dms-professionalization` und wurden als Review-PR
[#72 – DMS-Professionalisierung: Prüffilter, Akten und Freigabesicherheit vervollständigen](https://github.com/Xonni-star/SecurityOps-Platform/pull/72)
eingereicht. Ein Merge in `master` erfolgt nicht durch die ausführende Instanz.

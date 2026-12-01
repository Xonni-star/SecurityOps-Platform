# P5 – SecurityOps Kundenberichte: Bestandsaufnahme und Umsetzungsplan

Stand: 2026-11-30
Basis: Branch `feature/watchbook-security-hardening`, uncommittete P1–P4-Änderungen.
Dieses Dokument ist die Analyse vor der P5-Implementierung. Es beschreibt den
tatsächlich vorhandenen Stand, die Wiederverwendungspunkte, die Lücken und die
daraus abgeleiteten technischen Entscheidungen. Es enthält keine erfundenen
Kennzahlen und keine Demo-Daten.

## 1. Vorhandene Kundenberichts-Architektur

### 1.1 Datenmodell (real vorhanden)

| Objekt | Migration | Zweck | Für P5 relevant |
| --- | --- | --- | --- |
| `customer_report_releases` | 070, 076 | Unveränderlicher Nachweis-Snapshot mit Status, Fristen, Fingerprint, Vier-Augen-Feldern | Ja, zentrale Tabelle; wird additiv erweitert |
| `customer_report_status_history` | 076 | Append-only Statushistorie je Freigabe | Ja, wird um neue Statuswerte erweitert |
| `customer_report_integrity_runs` / `_checks` | 077 | Auditierte Integritätsprüfung | Ja, bleibt intern |
| `customer_portal_access` | 076 | Serverseitige Kunden-/Objektzuordnung für Portalbenutzer | Ja, bleibt Autoritätsquelle |
| `dms_documents`, `dms_versions` | 017, 069, 071, 073 | Vorhandene DMS-Ablage inkl. Versionen, Lifecycle, Metadaten | Ja, Ablageziel für Berichts-PDFs |
| `reporting_schedules`, `reporting_schedule_runs` | 075 | Generische Reporting-Zentrum-Planung mit DMS-Ausgabe | Nein für Kundenfreigabe-Workflow; eigene, fachlich getrennte Planung nötig |
| `customers`, `customer_sites`, `sites` | 033, 042, 001 | Kunden-/Objektzuordnung | Ja, Mandanten-/Objektgrenzen |
| `watchbook_entries` / `_revisions` | 015, 078 | Wachbuchnachweise | Ja, Datenquelle für Tages-/Wochen-/Monats-/Objektbericht |
| `incidents`, `alarms`, `patrol_scans` | 005, 015 | Vorfall-/Alarm-/Kontrollgangsdaten | Ja, Datenquellen |
| `operations_measures` | 066 | Maßnahmen | Ja, Datenquelle Maßnahmenbericht |
| `handover_records` | 019 | Schichtübergaben | Ja, Datenquelle Schichtübergabebericht |

Wichtige bestehende Garantien, die erhalten bleiben:

- `customer_report_releases` ist RLS- und FORCE-RLS-geschützt.
- Der Freigabestatus `approved` erfordert `approved_by` und `approved_at`.
- Vier-Augen-Prinzip ist als DB-Constraint und im Service erzwungen.
- Export ist nur bei `approved`, gültigem Snapshot und unveränderter Datenbasis möglich.
- Portalzugriff wird serverseitig aus `customer_portal_access` abgeleitet, nie aus Request-Parametern.
- Integritätsprüfungen laufen über eine eigene Warteschlange und werden auditiert.

### 1.2 Backend-Services und Routen

| Datei | Rolle | P5-Entscheidung |
| --- | --- | --- |
| `backend/src/services/customer-report-domain.ts` | Vier Nachweisarten, Projektion ohne Freitexte/Personaldaten, Fingerprint, Summary, Comparison, CSV | Wird um Berichtstypen und sectionsfähige Projektion ergänzt; bestehende Funktionen bleiben |
| `backend/src/routes/customer-report-center.ts` | Entwurf, Freigabe, Portal, Managementübersicht, Integrität, Export | Bleibt; neue P5-Endpunkte kommen in einen eigenen Router und werden davor montiert |
| `backend/src/routes/customer-reports.ts` | Legacy-Exporte `/customer-reports/:kind` und `/customer-portal/:kind` | Bleibt unverändert erreichbar; Portalpfad liefert weiterhin nur freigegebene Snapshots |
| `backend/src/services/pdf.ts` | pdf-lib/DejaVu-PDF mit Deckblatt, Kennzahlen, Tabellen, Seitenumbruch | Wird um Vorlagen-Branding, Inhaltsübersicht, Abschnitte und kundensichere Metadaten erweitert |
| `backend/src/services/dms-providers.ts` | MinIO/S3- und ClamAV-Adapter | Wird für Berichtsablage wiederverwendet |
| `backend/src/services/notifications.ts` | SMTP/SMS-Versand und Queue | Wird für E-Mail-Versand wiederverwendet, ohne neue Versandinfrastruktur |
| `backend/src/services/reporting-intelligence.ts` | Generische Berichtsplanung und DMS-Ablage | Dient als Muster; keine zweite generische Reporting-Engine |

### 1.3 Frontend

| Datei | Rolle | Lücke |
| --- | --- | --- |
| `frontend/src/pages/CustomerReports.tsx` | Tabs Übersicht, Bericht erstellen, Entwürfe/Freigaben, Kundenportal, Portalzugriff | Kein P5-KPI-Dashboard, keine Vorlagen, keine Automatisierung, keine Versandhistorie, kein Archiv, kein 5-Schritt-Generator |
| `frontend/src/styles/customer-reports.css` | Vorhandene UI-Konventionen | Wird erweitert, nicht ersetzt |
| `frontend/src/components/operative/Common.tsx` | Badge, EmptyState, ErrorState, LoadingSkeleton, Modal, Pagination, ResponsiveTable, Section | Wird wiederverwendet |
| `frontend/tests/customer-reports.test.tsx` | Bestehende Frontend-Abdeckung | Wird auf neue Tabs/Endpunkte erweitert |
| `e2e/customer-reports.spec.ts` | Bestehender Browserpfad | Wird um P5-Kernpfad ergänzt |

## 2. Fachliche Lücken gegenüber P5

1. **Berichtstypen A–H fehlen.** Vorhanden sind nur die Nachweisarten
   `control-walks`, `watchbook`, `alarms`, `incidents`. P5 verlangt Tages-,
   Wochen-, Monats-, Vorfall-, Maßnahmen-, Objekt-, Schichtübergabe- und
   Sonderbericht. Diese Typen sind Berichtsformate, keine zusätzlichen
   Datenquellen. Deshalb wird `report_type` additiv neben `kind` eingeführt:
   `kind` bleibt die belegte Datenquelle, `report_type` bestimmt Zeitraum,
   Abschnitte und Vorlage.
2. **Vorlagen fehlen vollständig.** Es gibt weder Tabelle noch API. Änderungen
   an Vorlagen dürfen bestehende Berichte nicht verändern. Lösung:
   `customer_report_templates` mit Version und `template_snapshot` im Release.
3. **Automatisierung fehlt für Kundenberichte.** `reporting_schedules` erzeugt
   direkt ein DMS-PDF ohne Kundenfreigabe und ist damit fachlich nicht
   verwendbar. Lösung: eigene, kundenbezogene Planung, die ausschließlich
   Entwürfe erzeugt; Versand erst nach Freigabe.
4. **Versandhistorie fehlt.** Es gibt Benachrichtigungsdeliveries, aber keine
   berichtsbezogene Historie mit Kanal, Empfänger, Status und Fehler.
5. **Status `sent` und `archived` fehlen.** Vorhanden sind nur
   `draft|in_review|approved|rejected|revoked`.
6. **Versionierung ist nur ein Fingerprint.** P5 verlangt sichtbare
   Berichtsversion, Vorlagenversion, Vorgängerversion und unveränderliche
   Snapshots.
7. **Kunden-PDF enthält technische Integritätsdetails.** Aktuell druckt das
   Deckblatt `SHA-256` und `Snapshotschutz`. Das widerspricht der
   P5-Vorgabe „keine Hashes/HMAC/Integritätsdetails in Kunden-PDFs/API/Metadaten“.
   Der Fingerprint bleibt intern in DB, Historie und Audit, wird aber aus
   Kunden-PDF und Portal-API entfernt.
8. **Kein Inhaltsverzeichnis, keine Abschnittssteuerung, kein Branding.**
9. **Keine serverseitige Klassifizierung.** Es gibt keine explizite
   Allowlist-Schicht, die vor PDF/Portal/API alle Felder filtert. Sie wird
   zentral ergänzt.
10. **Keine Filter/Pagination/Sortierung in der Freigabeliste.** Die Liste lädt
    bis 500 Datensätze und filtert teilweise im Frontend.
11. **Keine Rechte für Vorlagen, Versand, Archiv, Automatisierung,
    Versandhistorie.** Vorhanden sind nur `read/write/approve/export`.

## 3. Wiederverwendung statt Parallelstruktur

- **Keine neue Dateiverwaltung:** Berichts-PDFs werden als `dms_documents` +
  `dms_versions` gespeichert. Download erfolgt serverseitig autorisiert über die
  Berichtsroute; es gibt keine öffentliche URL.
- **Keine neue E-Mail-Infrastruktur:** Versand nutzt `sendEmail` aus
  `notifications.ts`. Ohne konfiguriertes SMTP wird der Versand als
  fehlgeschlagen mit klarer Fehlermeldung dokumentiert, nicht simuliert.
- **Keine neue Portal-Identität:** `customer_portal_access` und
  `portalIdentities()` bleiben die einzige Autoritätsquelle.
- **Keine neue Audit-Infrastruktur:** `recordAudit` wird verwendet.
- **Keine neue PDF-Bibliothek:** pdf-lib + DejaVu bleiben.
- **Keine neue RBAC-Logik:** `normalizePermissionGrants`, `effectivePermissionScope`,
  `canUsePermission`, `canAccessResource` bleiben kanonisch.

## 4. Zielarchitektur P5

### 4.1 Migration `083_customer_reporting_center.sql` (additiv)

- `customer_report_templates`
  - Mandant, optional Kunde, Name, `report_type`, Status, Version,
    `is_default`, Branding/Sektionen als validiertes JSONB, Ersteller/Änderer.
- `customer_report_releases` Erweiterung
  - `report_type`, `template_id`, `template_version`, `template_snapshot`,
    `report_number`, `version_no`, `series_id`, `supersedes_id`,
    `settings`, `archived_at`, `sent_at`, `document_id`.
  - Status-Constraint um `sent` und `archived` erweitern.
- `customer_report_schedules`
  - Kunde, Objekt, Typ, Vorlage, Frequenz, Zeit, Zeitzone, Zeitraummodus,
    Verantwortlicher, `auto_send` (nur nach Freigabe), aktiv, nächster Lauf.
- `customer_report_schedule_runs`
  - Idempotenzschlüssel, Status, Zeitraum, `release_id`, Retry, Fehler.
- `customer_report_deliveries`
  - Freigabe, Kanal, Empfänger, Status, Fehler, Anforderer, Zeitstempel.
- RLS/FORCE-RLS und Indizes für alle neuen Tabellen.
- Neue Rechte:
  `customer_reports:templates`, `customer_reports:send`,
  `customer_reports:archive`, `customer_reports:automate`,
  `customer_reports:delivery`.

### 4.2 Berichtstypen A–H

| Code | Typ | Datenquellen | Standardzeitraum |
| --- | --- | --- | --- |
| A | Tagesbericht | Wachbuch, Alarme, Einsätze, Kontrollgänge | letzter Kalendertag |
| B | Wochenbericht | wie A | letzte Kalenderwoche |
| C | Monatsbericht | wie A | letzter Kalendermonat |
| D | Vorfallbericht | Einsätze, Alarme, verknüpfte Maßnahmen | letzte 30 Tage |
| E | Maßnahmenbericht | `operations_measures` | letzte 30 Tage |
| F | Objektbericht | alle objektbezogenen Nachweise | letzte 30 Tage |
| G | Schichtübergabebericht | `handover_records` | letzter Kalendertag |
| H | Sonderbericht | frei gewählter Zeitraum, gleiche Allowlist | benutzerdefiniert |

Jeder Typ hat eine feste Abschnittsliste. Abschnitte können in der Vorlage
deaktiviert, aber nicht durch beliebige Freitexte ersetzt werden. Interne
Felder sind nicht Teil des Vertrags.

### 4.3 Kunden-/Intern-Trennung

Zentrale Allowlist `customerReportSafeRow` und `safeTemplateSnapshot`:

- Erlaubt: Zeitpunkt, Objektname, Kategorie, Bezeichnung, Status, Kennzahl,
  aggregierte Verteilungen, Zeitraum, Berichtsversion, Kundenname.
- Verboten und serverseitig entfernt: Fingerprint, HMAC, Audit-IDs,
  Berechtigungen, interne Notizen, Mitarbeiternamen/-bewertungen, private
  Kontaktdaten, Eskalationsdetails, Roh-Freitexte, DMS-Objektpfade.
- Portal-API und Kunden-PDF verwenden ausschließlich diese Allowlist.
- Interne API (`/customer-reports/releases/:id`) darf technische Metadaten
  für berechtigte Mitarbeiter enthalten; sie werden nie an Portalrouten
  weitergegeben.

### 4.4 PDF

- Deckblatt mit Kundenbranding, Logo (optional PNG-Data-URL, Größenlimit),
  Titel, Zeitraum, Kunde, Berichtsnummer, Version.
- Inhaltsübersicht mit Abschnittsnamen und Seitenzahl.
- Abschnitte: Management-Zusammenfassung, Verteilungen, Nachweistabelle,
  Maßnahmen, Vorfälle, Schichtübergabe, Objektübersicht, Unterschrift/Anlagen.
- Fußzeile mit Berichtsversion, Seite/Gesamt, Vertraulichkeitshinweis.
- Keine Hashes, keine Audit-/Berechtigungsdetails, keine internen Notizen.
- Tabellen: wiederholte Kopfzeilen, zeilenweise Seitenfortsetzung, keine
  abgeschnittenen Zellen; bestehende `drawTable`-Logik wird erweitert.
- Leerzustände: „Keine Nachweise im Berichtszeitraum.“ statt leerer Tabellen.

### 4.5 Workflow

`draft → in_review → approved → sent → archived`
sowie `rejected` und `revoked`.

- Bearbeiten nur in `draft`/`rejected`.
- Einreichen nur mit unveränderter Datenbasis.
- Freigabe nur durch andere Person.
- `approved`/`sent`/`archived` sind unveränderlich; Änderungen erzeugen eine
  neue Version (`supersedes_id`, `version_no + 1`).
- Versand nur aus `approved`; danach `sent`.
- Archivieren aus `approved` oder `sent`; danach `archived`.
- Portal zeigt `approved` und `sent`, aber nicht `archived`.

### 4.6 Automatisierung

- Frequenzen täglich/wöchentlich/monatlich/individuell (Cron-Ausdruck nicht
  nötig; individuelle Zeitfenster über `period_mode`).
- Zeitberechnung in `Europe/Berlin` über `Intl.DateTimeFormat`, DST-korrekt.
- Lauf erzeugt ausschließlich einen Entwurf mit Snapshot und Vorlagenversion.
- Idempotenz über `(tenant_id, schedule_id, period_from, period_to)`.
- Retry mit `attempts`, `max_attempts`, `next_retry_at`, Fehlerhistorie.
- `auto_send` versendet erst nach manueller Freigabe; ohne Freigabe kein Versand.
- Deaktivierbar; nächster Lauf wird beim Aktivieren neu berechnet.

### 4.7 API (neu, additiv)

- `GET /customer-reports/dashboard`
- `GET /customer-reports/types`
- `GET|POST /customer-reports/templates`
- `GET|PATCH /customer-reports/templates/:id`
- `POST /customer-reports/templates/:id/duplicate|archive|default|preview`
- `GET /customer-reports/releases` (Filter, Sortierung, Pagination)
- `POST /customer-reports/releases/generate`
- `PATCH /customer-reports/releases/:id`
- `POST /customer-reports/releases/:id/new-version|archive|send`
- `GET /customer-reports/releases/:id/pdf`
- `GET /customer-reports/releases/:id/deliveries`
- `GET /customer-reports/deliveries`
- `GET|POST /customer-reports/schedules`
- `PATCH|DELETE /customer-reports/schedules/:id`
- `POST /customer-reports/schedules/:id/run`
- `GET /customer-reports/schedules/:id/runs`
- `GET /customer-reports/archive`

Bestehende Endpunkte bleiben unverändert erreichbar. Neue Endpunkte werden vor
`/customer-reports/:kind` montiert.

## 5. Rollen und Rechte

| Recht | admin | reporting_manager | operator | viewer | portal |
| --- | --- | --- | --- | --- | --- |
| `customer_reports:read` | ja | ja | ja | ja | nein |
| `customer_reports:write` | ja | ja | ja | nein | nein |
| `customer_reports:templates` | ja | ja | nein | nein | nein |
| `customer_reports:approve` | ja | ja | nein | nein | nein |
| `customer_reports:send` | ja | ja | nein | nein | nein |
| `customer_reports:archive` | ja | ja | nein | nein | nein |
| `customer_reports:automate` | ja | ja | nein | nein | nein |
| `customer_reports:delivery` | ja | ja | nein | nein | nein |
| `customer_reports:export` | ja | ja | nein | nein | nein |
| `customer_portal:read` | ja | nein | ja | ja | ja |

Mandanten-, Kunden- und Objektgrenzen werden in jeder neuen Route serverseitig
über die bestehenden Helfer geprüft. Downloads sind nie öffentlich.

## 6. Teststrategie

- **Service-Unit-Tests:** Typen A–H, Vorlagen-Normalisierung, Klassifizierung,
  DST-Zeitberechnung, Idempotenzschlüssel, KPI-Vertrag.
- **Routen-Tests:** Dashboard, Vorlagen-CRUD, Generator, Versand-Guards,
  Portal-Redaktion, Rollen-/Scope-Grenzen.
- **PDF-Tests:** Unicode, keine Hashes/Fingerprints, Inhaltsübersicht,
  Abschnittssteuerung, leere Datenmengen, lange Tabellen.
- **Integrationstests (PostgreSQL):** RLS, Statusconstraints, Vier-Augen,
  unveränderliche Snapshots, neue Tabellen.
- **Frontend-Tests:** Tabs, KPI-Dashboard, 5-Schritt-Generator, Vorlageneditor,
  Automatisierung, Versandhistorie, Archiv, Fehler-/Leerzustände.
- **E2E:** Bericht erzeugen → prüfen → freigeben → PDF laden → versenden →
  Archiv; Portal zeigt nur freigegebene Inhalte.
- **Regression:** Watchbook, DMS, Kunden, Objekte, Reporting-Zentrum.

Ausführung: Lint, Typecheck, Backend-/Frontend-Build, Backend- und
Frontend-Tests, relevante E2E- und Sicherheitstests. Ergebnisse werden im
Abschlussbericht mit echten Zahlen dokumentiert.

## 7. Bewusst nicht umgesetzt / Grenzen

- Kein automatischer E-Mail-Versand ohne konfiguriertes SMTP; der Fehler wird
  transparent in der Versandhistorie ausgewiesen.
- Kein Logo-Upload in ein öffentliches CDN; Logos werden als begrenzte
  PNG-Data-URL in der Vorlage gespeichert und ins PDF eingebettet.
- Keine öffentlichen Download-URLs; PDFs werden autorisiert gestreamt.
- Keine neuen erfundenen Kennzahlen; nicht belegbare Werte bleiben `null` und
  werden im Frontend als „nicht verfügbar“ gekennzeichnet.
- Bestehende Migrationen werden nicht verändert; alle Änderungen sind additiv.

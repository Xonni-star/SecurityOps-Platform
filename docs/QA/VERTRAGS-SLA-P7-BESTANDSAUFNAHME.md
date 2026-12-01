# Vertrags- & SLA-Management P7 – Bestandsaufnahme

## 1. Vorhandene Funktionen

- Kundenverwaltung und Objektverwaltung vorhanden (`customers`, `sites`, `customer_sites`).
- Mitarbeiter-, Qualifikations- und Dienstplanungsstrukturen vorhanden.
- Wachbuch, Vorfälle, Maßnahmen, Schichtübergaben vorhanden.
- Kundenberichte P5 und Kundenportal P6 vorhanden.
- DMS mit Versionierung, Freigaben und Scan vorhanden.
- Rollen/Berechtigungen, Audit-Protokollierung und Benachrichtigungen vorhanden.

## 2. Fehlende Funktionen für P7

- Keine Vertragstabellen oder Vertragsversionen.
- Keine vertraglichen Leistungspositionen.
- Keine SLA-Definitionen, SLA-Bewertungen oder SLA-Ereignisse.
- Keine vertragsbezogenen Fristen/Eskalationen.
- Keine Vertrags-/SLA-Oberfläche.
- Keine Integration von Vertragsdaten in Berichte oder Portal.

## 3. Sicherheitsrisiken / zu härten

- Vertrags- und SLA-Daten sind kaufmännisch sensibel und müssen mandanten-/rollenbasiert geschützt werden.
- Historische Vertragsversionen dürfen nicht durch neue Versionen ersetzt werden.
- Fehlende Daten dürfen nicht automatisch als Vertragsverletzung gewertet werden.

## 4. Erforderliche Datenbankänderungen

- Neue additive Migration für Verträge, Versionen, Objektzuordnungen, Leistungspositionen, SLA-Definitionen, SLA-Bewertungen/Ereignisse/Eskalationen, Änderungen und Fristen.
- RLS/FORCE-RLS und Indizes für alle neuen Tabellen.
- Keine Änderung bestehender Migrationen.

## 5. Geplante Backend-/Frontend-Erweiterungen

- Backend: Contract/SLA-Services und Router.
- Frontend: Vertragsdashboard, Vertragsübersicht, Vertragseditor, Leistungspositionen, SLA-Regeln, SLA-Überwachung, Ereignisse, Eskalationen, Vertragskalender, Dokumente, Änderungsanträge, Leistungscontrolling.
- Integration in Berichte und Portal nur für freigegebene Informationen.

## 6. Annahmen

- Verträge werden intern verwaltet; Kundenportal erhält nur freigegebene Zusammenfassungen.
- SLA-Berechnungen basieren auf vorhandenen operativen Daten und müssen Datenlücken transparent kennzeichnen.

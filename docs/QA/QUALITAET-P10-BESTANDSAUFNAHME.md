# Qualitätsmanagement P10 – Bestandsaufnahme

## 1. Vorhandene Funktionen

- Kunden, Objekte, Verträge, SLA, Personal, Finanzen vorhanden.
- Vorfälle, Maßnahmen, Wachbuch, DMS vorhanden.
- Kundenportal vorhanden.
- Audit-Logging und RBAC vorhanden.

## 2. Fehlende Funktionen für P10

- Keine Qualitätsvorgänge, Checklisten, Ursachenanalysen oder Eskalationen.
- Keine Qualitätsprüfungen oder Wirksamkeitskontrollen.
- Kein Qualitäts-Dashboard.

## 3. Sicherheitsrisiken / zu härten

- Interne Kommentare und Ursachenanalysen dürfen nicht ins Kundenportal.
- Personalbezogene Daten müssen geschützt werden.
- Dokumentenzugriffe müssen serverseitig autorisiert werden.

## 4. Erforderliche Datenbankänderungen

- Neue additive Migration für Qualitätsfälle, Historie, Prüfungen, Kriterien, Ergebnisse, Maßnahmen, Ursachen, Kommunikation, Eskalationen, Nachweise.

## 5. Geplante Backend-/Frontend-Erweiterungen

- Backend: Quality-Router mit Dashboard, Vorgängen, Prüfungen, Maßnahmen, Ursachen, Eskalationen.
- Frontend: Qualitäts-Dashboard, Vorgangsübersicht, Detailansicht, Prüfungen, Maßnahmen.
- Integration mit Kunden, Objekten, Vorfällen, SLA, DMS und Kundenportal.

## 6. Annahmen

- Qualitätsmängel werden intern dokumentiert und nicht automatisch als SLA-Verletzung gewertet.
- Wirksamkeitsprüfung erfolgt manuell durch berechtigte Benutzer.

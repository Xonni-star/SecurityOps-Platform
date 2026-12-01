# Alarmierung & Notfallmanagement P13 – Bestandsaufnahme

## 1. Vorhandene Funktionen

- Vorfälle, Maßnahmen, Wachbuch, Dienstplanung vorhanden.
- Benachrichtigungen und Aufgaben vorhanden.
- Dokumenten- und Wissensmanagement vorhanden.
- RBAC, Audit-Logging und Mandantentrennung vorhanden.

## 2. Fehlende Funktionen für P13

- Keine Alarmierungs- und Krisenmanagement-Entitäten.
- Keine Alarmketten, Bereitschaftsgruppen oder Notfallpläne.
- Kein Simulationsmodus für Notfallübungen.
- Keine Lagechronologie für Notfälle.

## 3. Sicherheitsrisiken / zu härten

- Alarmierungen müssen idempotent und nachvollziehbar sein.
- Interne Lageninformationen dürfen nicht ins Kundenportal gelangen.
- Simulationsalarme dürfen niemals echte Alarmierungen auslösen.

## 4. Erforderliche Datenbankänderungen

- Neue additive Migration für Notfälle, Historie, Pläne, Versionen, Alarmketten, Schritte, Alarmierungen, Bestätigungen, Bereitschaftsgruppen, Krisenfälle, Übungen, Ergebnisse.

## 5. Geplante Backend-/Frontend-Erweiterungen

- Backend: Emergency-Router mit Dashboard, Notfällen, Plänen, Alarmketten, Bereitschaften, Krisenfällen, Übungen.
- Frontend: Alarmierungs-Dashboard, aktive Alarme, Notfallpläne, Alarmketten, Bereitschaften, Krisenmanagement, Übungen.
- Integration mit Wachbuch, Dienstplanung, Maßnahmen und Benachrichtigungen.

## 6. Annahmen

- Kommunikationskanäle werden nur als vorhanden markiert, wenn sie tatsächlich implementiert sind.
- Echte externe Alarmierung wird nur über vorhandene Infrastruktur durchgeführt.
- Simulationsmodus ist strikt von Echtbetrieb getrennt.

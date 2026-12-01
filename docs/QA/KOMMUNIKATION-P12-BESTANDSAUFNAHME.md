# Kommunikation & Aufgabenmanagement P12 – Bestandsaufnahme

## 1. Vorhandene Funktionen

- Benachrichtigungen und Direktnachrichten in der Datenbank vorhanden.
- Maßnahmen, Qualitätsvorgänge, Wissensmanagement vorhanden.
- Audit-Logging und RBAC vorhanden.
- Kundenportal-Nachrichten für Tickets vorhanden.

## 2. Fehlende Funktionen für P12

- Kein zentrales Aufgabenmanagement.
- Kein persönlicher Arbeitsbereich mit Priorisierung.
- Keine Eskalationsregeln oder Workflow-Orchestrierung.
- Keine Benachrichtigungsregeln oder Kanalverwaltung.

## 3. Sicherheitsrisiken / zu härten

- Interne und externe Kommunikation müssen strikt getrennt bleiben.
- Aufgaben dürfen nicht ohne Berechtigung übernommen oder geändert werden.
- Benachrichtigungen dürfen keine vertraulichen Inhalte in Betreffzeilen offenlegen.

## 4. Erforderliche Datenbankänderungen

- Neue additive Migration für Aufgaben, Zuweisungen, Kommentare, Erinnerungen, Eskalationen, Ankündigungen, Benachrichtigungsregeln und Historie.

## 5. Geplante Backend-/Frontend-Erweiterungen

- Backend: Communication-Router mit Dashboard, Posteingang, Aufgaben, Nachrichten, Ankündigungen, Regeln.
- Frontend: Kommunikations-Dashboard, Posteingang, Aufgaben, Nachrichten, Ankündigungen.
- Integration mit vorhandenen Modulen und Benachrichtigungen.

## 6. Annahmen

- In-App-Benachrichtigungen sind der primäre Kanal.
- E-Mail/Push werden nur verwendet, wenn vorhandene Infrastruktur dies unterstützt.
- Aufgaben werden regelbasiert aus vorhandenen Vorgängen erzeugt.

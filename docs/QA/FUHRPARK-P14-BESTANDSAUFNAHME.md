# Fuhrpark- & Einsatzmittelmanagement P14 – Bestandsaufnahme

## 1. Vorhandene Funktionen

- Geräte- und NFC-Geräteverwaltung vorhanden.
- Mitarbeiter-, Objekt- und Dienstplanverwaltung vorhanden.
- Dokumentenmanagement vorhanden.
- RBAC, Audit-Logging und Benachrichtigungen vorhanden.

## 2. Fehlende Funktionen für P14

- Keine Fahrzeugverwaltung.
- Keine Fahrzeugzuweisungen, Buchungen oder Übergaben.
- Keine Wartungs-, Prüf- oder Mängelverwaltung.
- Keine Einsatzmittelverwaltung.

## 3. Sicherheitsrisiken / zu härten

- Fahrzeug- und Einsatzmitteldaten müssen mandanten- und berechtigungssicher sein.
- Überschneidende Zuweisungen müssen serverseitig verhindert werden.
- Sicherheitsrelevante Mängel müssen eine Sperrung auslösen können.

## 4. Erforderliche Datenbankänderungen

- Neue additive Migration für Fahrzeuge, Zuweisungen, Buchungen, Übergaben, Kilometerstände, Tankvorgänge, Wartungen, Prüfungen, Mängel, Kosten, Einsatzmittel, Ausgaben/Rückgaben.

## 5. Geplante Backend-/Frontend-Erweiterungen

- Backend: Fleet-Router mit Dashboard, Fahrzeugen, Zuweisungen, Buchungen, Übergaben, Wartungen, Prüfungen, Mängeln, Tankvorgängen, Einsatzmitteln.
- Frontend: Fuhrpark-Dashboard, Fahrzeugübersicht, Detailansicht, Zuweisung, Buchung, Wartung, Mängel, Einsatzmittel.
- Integration mit Mitarbeitern, Objekten, DMS und Benachrichtigungen.

## 6. Annahmen

- Fahrzeugstatus wird regelbasiert aus Wartungen, Prüfungen und Mängeln abgeleitet.
- Automatische Zuweisungen erfolgen nur nach expliziter Bestätigung.
- Kosten werden nur erfasst, wenn entsprechende Daten vorhanden sind.

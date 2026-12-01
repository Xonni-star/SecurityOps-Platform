# Personal- & Ressourcencontrolling P8 – Bestandsaufnahme

## 1. Vorhandene Funktionen

- Mitarbeiterverwaltung und Stammdaten vorhanden.
- Qualifikationen mit Gültigkeiten vorhanden.
- Dienstplanung mit Schichten, Zuweisungen und Konflikten vorhanden.
- Abwesenheiten vorhanden.
- Objekt- und Kundenverwaltung vorhanden.
- Vertrags-/SLA-Daten aus P7 vorhanden, sofern angewendet.

## 2. Fehlende Funktionen für P8

- Kein eigenständiges Ressourcen-Dashboard.
- Keine zentrale Personalverfügbarkeitsberechnung.
- Kein Personalbedarfsmodell aus Verträgen/Objekten.
- Keine Soll-Ist-Besetzungsübersicht als Controlling-Modul.
- Keine Personalengpass- oder Prognosefunktion.
- Keine Besetzungsmatrix.
- Keine Ressourcenberichte.

## 3. Sicherheitsrisiken / zu härten

- Personenbezogene Daten und Abwesenheitsgründe sind besonders schützenswert.
- Verfügbarkeits- und Bedarfsberechnungen dürfen keine automatischen Personalentscheidungen auslösen.
- Gesundheitsdaten dürfen in Controllingansichten nicht unnötig offengelegt werden.

## 4. Erforderliche Datenbankänderungen

- Neue additive Migration für Ressourcenbedarfe, Verfügbarkeitssnapshots, Engpassereignisse und Prognosen.
- Keine doppelte Mitarbeiter-/Qualifikations-/Dienstplanverwaltung.

## 5. Geplante Backend-/Frontend-Erweiterungen

- Backend: Workforce-Router mit Dashboard, Verfügbarkeit, Bedarf, Besetzung, Engpässen, Prognose.
- Frontend: Ressourcen-Dashboard, Verfügbarkeitskalender, Besetzungsmatrix, Engpassanalyse, Personalbedarf, Berichte.
- Integration in vorhandene Dienstplan-, Qualifikations- und Vertragsdaten.

## 6. Annahmen

- Verfügbarkeit wird regelbasiert aus vorhandenen Dienstplan-, Abwesenheits- und Qualifikationsdaten berechnet.
- Personalbedarf basiert auf aktiven Verträgen und Leistungspositionen.
- Prognosen legen ihre Datenbasis offen und kennzeichnen Unsicherheiten.

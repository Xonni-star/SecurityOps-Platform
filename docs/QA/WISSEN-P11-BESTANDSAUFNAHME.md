# Dokumenten- & Wissensmanagement P11 – Bestandsaufnahme

## 1. Vorhandene Funktionen

- DMS mit Dokumenten, Versionen, Upload, Download, Scan und Freigaben vorhanden.
- Mitarbeiter-, Objekt- und Kundenverwaltung vorhanden.
- RBAC, Audit-Logging und Benachrichtigungen vorhanden.
- Qualitätsmanagement P10 vorhanden.

## 2. Fehlende Funktionen für P11

- Keine zentrale Wissensdatenbank mit Artikeln.
- Keine Dienstanweisungs-Veröffentlichungs- und Kenntnisnahmeverwaltung.
- Keine Zielgruppen- und Fristensteuerung für Dokumente.
- Kein Wissens-Dashboard.

## 3. Sicherheitsrisiken / zu härten

- Dokumentversionen müssen eindeutig referenziert werden.
- Kenntnisnahmen dürfen nicht durch das bloße Öffnen eines Dokuments entstehen.
- Vertrauliche Dokumente dürfen nicht über Suchergebnisse offengelegt werden.

## 4. Erforderliche Datenbankänderungen

- Neue additive Migration für Wissensdokumente, Versionen, Veröffentlichungen, Zielgruppen, Kenntnisnahmen, Prüfungen und Audit-Ereignisse.

## 5. Geplante Backend-/Frontend-Erweiterungen

- Backend: Knowledge-Router mit Dashboard, Dokumenten, Versionen, Veröffentlichungen, Kenntnisnahmen, Suchfunktion.
- Frontend: Wissens-Dashboard, Dokumentenbibliothek, Detailansicht, Kenntnisnahme-Center, Mitarbeiteransicht.
- Integration mit DMS, Mitarbeitern, Objekten und Qualifikationen.

## 6. Annahmen

- DMS bleibt die technische Dateiablage; Wissensmanagement ergänzt Metadaten, Zielgruppen und Kenntnisnahmen.
- Kenntnisnahmen verweisen immer auf eine konkrete Dokumentversion.

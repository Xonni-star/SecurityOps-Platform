# Kundenportal P6 – Bestandsaufnahme

## 1. Vorhandene Funktionen

- Authentifizierung über Sessions, CSRF, Rollen und `customer_portal_user`.
- `customer_portal_access` mit kunden-/objektbezogener Zuordnung und Status `active|disabled`.
- Portal-Identitäten werden ausschließlich aus der Datenbank abgeleitet (`portalIdentities`), keine Vertrauensstellung auf Client-IDs.
- Kundenportal-Lesezugriff (`customer_portal:read`) und Verwaltung über `account_security:manage`.
- Kundenberichte P5 mit freigegebenen/versendeten Snapshots, Portal-Liste und Detailansicht.
- DMS, Kunden, Objekte, Vorfälle, Maßnahmen, Benachrichtigungen und interne Direktnachrichten vorhanden.
- Interne Verwaltungsoberfläche für Portalzugänge vorhanden (Frontend `CustomerReports` → Portalzugriff).
- Frontend-Routing und bestehendes Enterprise-Layout vorhanden.

## 2. Fehlende Funktionen für P6

- Eigenständige Portal-Oberfläche für Kunden (derzeit nur eingebettet in interne Seite).
- Portal-Dashboard mit KPIs und Aktivitäten.
- Kundenprofil/Unternehmensdaten im Portal.
- Objekt-Detailansichten im Portal.
- Dokumentenportal auf freigegebene DMS-Dokumente.
- Kundenfreigegebene Vorfälle und Maßnahmen im Portal.
- Serviceanfragen/Tickets für Kunden.
- Kundenöffentliche Nachrichtenkonversationen.
- Mitteilungscenter im Portal.
- Interne Verwaltungsansicht für Portalinhalte (Dokumente, Vorfälle, Tickets, Nachrichten, Mitteilungen).
- Kundenseitige Benutzerverwaltung nur bei expliziter Berechtigung.
- Einladungsworkflow mit sicheren Tokens (derzeit Zugang über interne Zuordnung, keine Einladungstoken).

## 3. Sicherheitsrisiken / zu härten

- Portalzugriff ist derzeit stark an Berichte gekoppelt; allgemeine Portal-APIs fehlen.
- Objekt-/Kundengrenzen müssen für jede neue Portalressource serverseitig erneut geprüft werden.
- Interne Notizen dürfen niemals über Kunden-APIs ausgeliefert werden.
- Dokumenten-Downloads müssen serverseitig autorisiert werden.
- Neue Ticket-/Nachrichten-Endpunkte müssen IDOR-Tests erhalten.

## 4. Erforderliche Datenbankänderungen

- Wiederverwendung vorhandener Tabellen: `users`, `customer_portal_access`, `customers`, `customer_sites`, `sites`, `customer_report_releases`, `dms_documents`, `dms_versions`, `incidents`, `operations_measures`, `notifications`, `direct_messages`.
- Neue Migration für P6-Portalmetadaten, falls erforderlich: Portalfreigaben für Dokumente/Vorfälle/Maßnahmen, Service-Tickets, Nachrichtenkonversationen, Einladungstoken, Portal-Audit.
- Migrationen werden additiv erstellt; bestehende Migrationen nicht geändert.

## 5. Geplante Backend-/Frontend-Erweiterungen

- Backend: Portal-Router mit Dashboard, Profil, Objekte, Berichte, Dokumente, Vorfälle, Maßnahmen, Serviceanfragen, Nachrichten, Mitteilungen, Ansprechpartner.
- Frontend: eigenständige `CustomerPortal`-Seite mit Navigation und responsive B2B-Oberfläche.
- Interne Verwaltung: Erweiterung der bestehenden Portalzugriffsverwaltung.
- Tests: Auth, RBAC, IDOR, Mandanten-/Objektgrenzen, Datei-Downloads, E2E.

## 6. Annahmen

- Bestehende Rollen und `customer_portal_user` werden beibehalten.
- Portalbenutzer sind normale `users` mit eingeschränkter Rolle.
- Alle Portal-APIs liegen unter `/api/v1/customer-portal/*` und prüfen `customer_portal:read` oder spezifische Portalrechte.

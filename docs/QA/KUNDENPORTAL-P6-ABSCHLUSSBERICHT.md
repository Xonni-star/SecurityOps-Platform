# Kundenportal P6 – Abschlussbericht (Grundimplementierung)

## Bestandsaufnahme
Siehe `docs/QA/KUNDENPORTAL-P6-BESTANDSAUFNAHME.md`.

## Implementiert

### Backend
- Neuer Router `backend/src/routes/customer-portal.ts` unter `/api/v1/customer-portal/*`.
- Endpunkte: Dashboard, Profil, Objekte, Dokumente + Download, Vorfälle, Maßnahmen, Service-Tickets + Nachrichten, Benachrichtigungen, Ansprechpartner.
- Migration `085_customer_portal_p6.sql`: Tickets, Ticket-Nachrichten, Einladungen, Publikationen, RLS.
- Serverseitige Portalidentitäten aus `customer_portal_access`, Mandanten- und Objektgrenzen.

### Frontend
- Neue Seite `frontend/src/pages/CustomerPortal.tsx` mit Portalnavigation und Tabs.
- Route `/customer-portal` in `App.tsx`.

## Sicherheit
- `customer_portal:read` für alle Portal-APIs.
- Kunden-/Objektzuordnung wird serverseitig geprüft.
- Dokumentendownload nur für freigegebene Dokumente des Kunden.
- Interne Ticket-Nachrichten werden im Kundenendpunkt gefiltert (`is_internal=false`).

## Tests und Ergebnisse
- Lint: grün.
- Typecheck Backend/Frontend: grün.
- Build: grün.
- Frontend-Tests: 24 Dateien, 324 Tests grün.
- Backend-Zielsuiten: grün (264 Tests ohne DB-skipped OpenAPI-Suite).

## Einschränkungen / offene Punkte
- Einladungsworkflow mit Token-Aktivierung ist datenbankseitig vorbereitet, aber noch nicht vollständig als End-to-End-Flow implementiert.
- Dokumentenfreigabe nutzt derzeit freigegebene DMS-Dokumente mit Kundenbezug; explizite Publikationen können über die neue Tabelle ergänzt werden.
- Nachrichten sind derzeit ticketbezogen; allgemeine Konversationen können über `direct_messages` erweitert werden.
- MFA nutzt die vorhandene Architektur; portal-spezifische MFA-UI ist noch ausbaufähig.
- Umfassende P6-E2E- und IDOR-Tests sollten als nächster Schritt ergänzt werden.

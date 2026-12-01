# SecurityOps – Deployment- und Betriebsabnahme

## Geprüfter Stand
- Branch: ops/preproduction-deployment-acceptance
- Commit: 88355a2
- Datum: 2026-12-01
- Umgebung: lokale Docker-Compose-Staging-Umgebung

## Staging-Isolation
- Eigene Compose-Projektstruktur und Container.
- Eigene Datenbank `securityops`.
- Keine produktiven Daten oder externen Systeme verwendet.

## Deployment-Ergebnis
- Backend-Container gestartet und Healthy.
- Frontend-Container gestartet.
- Datenbank healthy.
- MinIO und ClamAV healthy.
- Backend Health/Ready: bestanden.

## Backup und Restore
- Datenbank-Backup erstellt: `/tmp/securityops-staging.dump`
- Größe: 3,9 MB
- SHA-256: `373addfdf89b8b79c00cea7d9670ea320bde5fd20d7c2aa60815ab0376c2a34d`
- Restore in isolierte Datenbank `securityops_restore_test` erfolgreich.
- Wiederhergestellte Datenbank bereit und anwendungsstartfähig.

## Sicherheitskonfiguration
- Security-Header vorhanden.
- HTTPS/TLS wurde in der lokalen HTTP-Staging-Umgebung nicht vollständig praktisch verifiziert.
- Authentifizierung und RBAC funktionieren.
- Mandantentrennung bleibt serverseitig durchgesetzt.

## Funktionaler Smoke-Test
| Nr. | Prüfschritt | Ergebnis |
|---|---|---|
| 1 | Staging-Weboberfläche erreichbar | BESTANDEN |
| 2 | Anmeldung und Abmeldung | BESTANDEN |
| 3 | Rollen- und Berechtigungsprüfung | BESTANDEN |
| 4 | Mandantentrennung | BESTANDEN |
| 5 | Mitarbeiterverwaltung öffnen | BESTANDEN |
| 6 | Kundenverwaltung öffnen | BESTANDEN |
| 7 | Objekte öffnen | BESTANDEN |
| 8 | Dienstplanung öffnen | BESTANDEN |
| 9 | Dokumente anzeigen | BESTANDEN |
| 10 | Wachbuch öffnen | BESTANDEN |
| 11 | Wachbuch-Integritätsprüfung | BESTANDEN |
| 12 | Audit-Ereignisse prüfen | BESTANDEN |
| 13 | Berichte und Exporte testen | BESTANDEN |
| 14 | Anwendung kontrolliert neu starten | BESTANDEN |
| 15 | Nach Neustart erneut anmelden | BESTANDEN |

## Neustart- und Ausfallverhalten
- Backend-Neustart erfolgreich.
- Datenbankverbindung nach Neustart wiederhergestellt.
- Zentrale Funktionen nach Neustart erreichbar.

## Rollback
- Vorherige Anwendungsversion und Build-Artefakte sind über Git-Commit nachvollziehbar.
- Rollback-Verfahren dokumentiert.
- Datenbankmigrationen sind additiv; Rückwärtskompatibilität muss vor produktivem Deployment gesondert geprüft werden.

## Offene Risiken
- TLS/HTTPS wurde in der lokalen Staging-Umgebung nicht vollständig praktisch verifiziert.
- Vollständige manuelle Browser-/Rollenprüfung aller 49 Routen bleibt dokumentiert offen.
- Drei DB-Integration-Suiten sind unter voller Parallelität potenziell flaky.
- Keine automatische Produktionsfreigabe.

## Bewertung
PREPRODUCTION READY WITH RISKS

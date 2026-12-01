# SecurityOps – Entscheidungsvorlage Produktivstart

## Geprüfter Stand
- Branch: ops/preproduction-deployment-acceptance
- Commit: 9e7e105
- Datum: 2026-12-01

## Nachgewiesen bereit
- Staging-Deployment erfolgreich.
- Backup und Restore in isolierter Datenbank erfolgreich.
- Smoke-Test erfolgreich.
- Neustartverhalten erfolgreich.
- HMAC- und Integritätsmechanismen implementiert.
- RBAC und Mandantentrennung serverseitig durchgesetzt.

## Vor Produktivstart erneut zu prüfen
- Tatsächlicher Release-Commit.
- Aktuelle Build-Artefakte.
- Produktionskonfiguration.
- Secrets und Schlüssel.
- Zertifikate.
- DNS und Netzwerk.
- Backup und Restore.
- Migrationen.
- Datenintegrität.
- Berechtigungen und Mandantentrennung.
- Monitoring und Alarmierung.
- Rollback-Bereitschaft.
- Verantwortlichkeiten und Freigabe.

## Offene Risiken
- TLS/HTTPS noch nicht in produktionsnaher Umgebung verifiziert.
- Vollständige manuelle Browser-/Rollenprüfung aller Routen noch offen.
- DB-Integrationstests unter voller Parallelität potenziell flaky.
- Keine automatische Produktionsfreigabe.

## Empfehlung
Vorbereitet für einen späteren, separat freizugebenden Produktivstart. Keine automatische Produktionsfreigabe.

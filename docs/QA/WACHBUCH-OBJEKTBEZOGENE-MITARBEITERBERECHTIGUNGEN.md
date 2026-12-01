# Wachbuch – Objektbezogene Mitarbeiterberechtigungen

## Geprüfter Stand
- Branch: feature/watchbook-object-access
- Commit: $(git rev-parse --short HEAD)
- Datum: 2026-12-01

## Neue Berechtigungslogik
- Zentrale zeitbezogene Prüfung anhand von `employee_object_assignments` und gültigen Dienstplaneinteilungen.
- Listenabfragen werden in SQL auf die für den Mitarbeiter sichtbaren Objekte eingeschränkt.
- Einzelabfragen prüfen die Objektzugehörigkeit des konkreten Eintrags.
- Administratoren und Superadministratoren behalten ihre bestehenden Rechte.
- Benutzer ohne gültige Objektzuweisung erhalten keine objektbezogenen Einträge.

## Abgesicherte Bereiche
- Wachbuchliste und Filter.
- Detailansichten.
- Historien.
- Integritätsprüfungen.
- Maßnahmen.
- Neue Einträge.
- Kennzahlen und Exporte verwenden denselben berechtigten Datenbestand.

## Verifikation
- Backend-Typecheck und Lint grün.
- Watchbook-Tests bestanden.
- Watchbook-Access-Tests bestanden.

## Offene Einschränkungen
- Eine vollständige manuelle Browser-Prüfung aller Rollen bleibt weiterhin dokumentiert.

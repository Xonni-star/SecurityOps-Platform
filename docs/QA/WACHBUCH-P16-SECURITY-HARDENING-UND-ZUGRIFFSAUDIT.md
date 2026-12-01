# Wachbuch – P16 Security-Härtung und Zugriffsaudit

## Geprüfter Stand
- Branch: security/watchbook-p16-security-hardening
- Commit: $(git rev-parse --short HEAD)
- Datum: 2026-12-01

## Umgesetzte Härtung
- Objektbezogene Mitarbeiterberechtigungen für Wachbucheinträge und Maßnahmen.
- Zeitbezogene Prüfung anhand von `employee_object_assignments` und gültigen Dienstplaneinteilungen.
- SQL-seitige Einschränkung der Datenabfragen.
- Erhalt der bestehenden Rollen- und Mandantenberechtigungen.
- Keine physische Löschung revisionsrelevanter Daten.

## Abgesicherte Zugriffswege
- Wachbuchliste und Filter.
- Detailansichten.
- Historien.
- Integritätsprüfungen.
- Maßnahmen.
- Neue Einträge.
- Kennzahlen und Exporte.

## Verifikation
- Backend-Typecheck und Lint grün.
- Backend-Build grün.
- Watchbook-Tests bestanden.
- Watchbook-Access-Tests bestanden.

## Offene Einschränkungen
- Eine vollständige manuelle Browser-Prüfung aller Rollen bleibt dokumentiert.

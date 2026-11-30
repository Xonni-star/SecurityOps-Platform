# SecurityOps – HMAC-Key-Rotation Abnahme

## Geprüfter Stand
- Branch: qa/final-acceptance-p2
- Commit: f8ffcc9

## Implementierung
- Migration `095_watchbook_hmac_key_id.sql`
- Persistente Key-Referenz für Wachbucheinträge und Revisionen.
- Integritätsprüfung verwendet die zum Datensatz gehörende Key-ID.
- Historische Einträge ohne Key-ID werden mit allen konfigurierten Schlüsseln geprüft.
- Unbekannte oder fehlende Key-IDs führen zu einem nachvollziehbaren Integritätsfehler.

## Verifikation
- `watchbook-integrity`: bestanden.
- Backend-Typecheck und Lint: grün.
- Migration angewendet.

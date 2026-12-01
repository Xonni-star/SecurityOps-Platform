# ADR-012: Digitales Wachbuch (Phase 3, Schritt 8)

Das Wachbuch wird als tenant-scoped, append-only Fachmodell eingeführt. Kategorien und Prioritäten sind tenantbezogene Stammdaten. Ein Eintrag besitzt eine unveränderliche Identität; jede fachliche Änderung wird als neue Revision mit fortlaufender Nummer, Korrekturbezug, Autor, authentifizierter Session und – sofern vorhanden – Gerät gespeichert. Revisionen können weder aktualisiert noch gelöscht werden.

## API und Offline-Grenzen

- `GET /api/v1/watchbook/categories`, `GET /api/v1/watchbook/priorities`
- `GET /api/v1/watchbook/entries`, `GET /api/v1/watchbook/entries/:id/history`
- `GET /api/v1/watchbook/entries/:id/integrity` und `GET /api/v1/watchbook/integrity` mit `watchbook:integrity:read`
- `POST /api/v1/watchbook/entries` mit `client_entry_id` oder `Idempotency-Key`
- `POST /api/v1/watchbook/entries/:id/corrections` mit Pflichtbegründung und optionalem `expected_revision_no`
- Stammdaten: `POST /api/v1/watchbook/categories` und `/priorities` mit administrativer Berechtigung

Alle eintragsbezogenen Aktionen (`read`, `history`, `integrity`, `create`,
`correct`, `close`, `attach:read`, `attach:write`, `link:read`, `link:write`,
`measure`) werden zentral aus Session und Datenbankzuordnungen autorisiert und
nutzen `requireWatchbookPermission`, damit auch 403-Ablehnungen auditiert werden.
Das Audit enthält `result=denied`, Aktion, Reason, Permission, Scope, `site_id`,
`entry_id` und Zeitstempel. Einträge ohne Objekt dürfen nur Tenant- und
System-Scopes sehen und bearbeiten; reine Site-Scopes erhalten nie Zugriff,
`own` nur auf eigene Einträge.

Offline-Erstellung ist idempotent und nutzt die bestehende Sync-Receipt-Struktur. Es gibt bewusst keinen Delta-/Pull-/Cross-Device-Mechanismus; die Outbox darf nur dieselbe Mutation erneut senden. Replays werden erneut autorisiert: eine Mutation-ID gehört nur zum ursprünglichen Benutzer und zur Aktion `watchbook.entry`. Abweichungen liefern `403 SYNC_RECEIPT_OWNER_MISMATCH` oder `409 SYNC_HASH_MISMATCH` und werden als `watchbook.sync.conflict` auditiert.

## Retention und Löschung

Wachbuchhistorie ist revisionssicher und nicht über die API löschbar. Aufbewahrung, Export und rechtliche Löschsperren müssen durch eine separate, freigegebene Betriebsrichtlinie umgesetzt werden. Ein Tenant-Löschen entfernt die Daten gemäß FK-Kaskaden; einzelne Einträge bleiben bis dahin vollständig auditierbar.

## Betriebsgrenzen

Jede Anfrage benötigt eine opaque, gerätegebundene Session und die passende Scope-Berechtigung. PostgreSQL-RLS und tenant-komposite Fremdschlüssel verhindern Quer-Tenant-Zugriffe. Ein geschlossener Eintrag kann nicht wieder geöffnet werden; eine Korrektur ist stets eine neue, autor- und sessiongebundene Revision. Korrekturen laufen in einer Transaktion mit `FOR UPDATE` auf dem Eintrag und `FOR SHARE` auf der letzten Revision; ein Konflikt liefert `409 WATCHBOOK_REVISION_CONFLICT`. Das Audit `watchbook.entry.corrected` enthält nur `reason_provided=true`, nicht den Begründungstext. `WATCHBOOK_HASH_SECRET` bleibt serverseitig und ist in Produktion und Staging Pflicht; in Entwicklung/Test darf es fehlen, dann ist der HMAC-Nachweis nicht verfügbar.

# ADR-021: Qualifikationsverwaltung und Wachbuch-Integrität

## Status

Accepted.

## Entscheidung

Die bestehende Tabelle `employee_qualifications` bleibt die einzige Quelle für
Mitarbeiter-Qualifikationen und wird nicht dupliziert. Ein tenant-scoped
`qualification_catalog` beschreibt Codes, Bezeichnungen und optionale
Standardgültigkeiten. `qualification_reminder_settings` speichert die
konfigurierbaren Vorlauftage (Standard: 90, 60, 30, 7). Der tägliche Worker
stellt ein dedupliziertes Notification-Event über die vorhandenen E-Mail-, SMS-
und In-App-Kanäle ein; der Nachrichtentext enthält keine Secrets.

Neue Wachbuch-Einträge und Revisionen erhalten einen SHA-256-Content-Hash und
einen Hash aus Inhalt plus Vorgänger. Die serverseitige Umgebungsvariable
`WATCHBOOK_HASH_SECRET` ergänzt einen HMAC; sie ist in Produktion und Staging
zwingend, muss stark sein und darf nicht mit `MFA_ENCRYPTION_KEY`,
`BACKUP_SECRET_KEY` oder `KEY_QR_SECRET`/`KEY_QR_SECRET_PREVIOUS` übereinstimmen.
Die gruppierte, deterministische Integritätsprüfung meldet manipulierte oder
unvollständige Datensätze mit den Statuswerten `valid`, `invalid`,
`unverifiable`, `missing_hash` und `hmac_unavailable`. Sie gibt weder Hash- noch
HMAC-Werte noch Secrets an API oder UI zurück: die Antwort enthält nur Zähler,
`issues` beziehungsweise `first_failure` mit Ursache und `status_counts`.

Integritätsabfragen benötigen die eigene Berechtigung `watchbook:integrity:read`.
Admin und Operator erhalten sie im Mandanten-Scope, Superadmin im System-Scope
und `watchbook_object_lead` ausschließlich für zugeordnete Objekte; Viewer
erhalten bewusst keinen Zugriff. Für Objekt- und Own-Scopes wird die
Kettenkontinuität nur im sichtbaren Bereich geprüft und die Antwort mit
`scope=restricted` gekennzeichnet. Ein fehlendes Secret ist nur in Entwicklung
und Test erlaubt: dort bleibt die SHA-256-Kette prüfbar, aber `authenticated`
ist false und der Status `hmac_unavailable`; es gibt kein fail-open.

## Grenzen

Die Funktion ist eine technische Manipulationserkennung und keine rechtliche
oder zertifizierungsbezogene Aussage. Alte Datensätze ohne Integritätsfelder
werden als nicht prüfbar gemeldet und müssen bei einer Datenmigration bewusst
behandelt werden. Migration 079 ergänzt die Berechtigung additiv und prüft die
Unique-Constraint `watchbook_revisions(tenant_id,entry_id,revision_no)`;
vorhandene Dubletten werden nicht stillschweigend bereinigt, sondern brechen
die Migration mit einer klaren Meldung ab.

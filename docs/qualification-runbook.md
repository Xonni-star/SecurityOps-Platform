# Runbook: Qualifikationen und Wachbuch-Prüfung

Nach Migration `026_qualification_management.sql` werden die Standardcodes je
Mandant angelegt. Admins verwalten Katalog, Mitarbeiter-Zeiträume und
Reminder-Tage unter `/qualifications`; jede Änderung benötigt eine Begründung
und erzeugt einen Audit-Eintrag. Der Reminder-Worker läuft im API-Prozess
einmal täglich. Für produktive Mail-/SMS-Zustellung müssen die bestehenden
Notification-Abonnements und Provider konfiguriert sein.

Migration `027_watchbook_integrity.sql` ergänzt die Hashfelder additiv; Migration
`079_watchbook_security_hardening.sql` ergänzt `watchbook:integrity:read` und
prüft die Eindeutigkeit der Revisionsnummern ohne stille Dublettenbereinigung.
Neue Einträge und Revisionen werden automatisch verkettet. Die Endpunkte
`GET /api/v1/watchbook/integrity` und `GET /api/v1/watchbook/entries/:id/integrity`
benötigen `watchbook:integrity:read` (admin/operator tenant, superadmin system,
`watchbook_object_lead` site). Sie liefern `valid`, `hashChainValid`,
`authenticated`, `hmacAvailable`/`hmac_available`, `checked_entries`,
`checked_revisions`, `invalid`, `issues` beziehungsweise `first_failure` und
`status_counts` mit `valid`, `invalid`, `unverifiable`, `missing_hash` und
`hmac_unavailable`. Hash- und HMAC-Werte erscheinen nicht in API oder UI. Bei
`valid: false` zuerst den Audit-/DB-Zugriff sichern, keine Hashwerte überschreiben
und die Ursache der Manipulation untersuchen; erste Ursache und Statuszähler
stehen im Antwortobjekt, nicht die Hashwerte selbst.

`WATCHBOOK_HASH_SECRET` ist in Produktion und Staging Pflicht, serverseitig und
ausschließlich über den Secret-Store zu setzen: stark erzeugt mit
`openssl rand -hex 32`, verschieden von `MFA_ENCRYPTION_KEY`,
`BACKUP_SECRET_KEY` und `KEY_QR_SECRET`/`KEY_QR_SECRET_PREVIOUS`, niemals in
Repository, Logs oder Frontend. Ohne Secret startet der Backend außerhalb von
Entwicklung/Test nicht. In Entwicklung/Test bleibt die SHA-256-Kette prüfbar,
das Ergebnis meldet aber `hmac_unavailable` und `authenticated: false`; es gilt
nicht als HMAC-gesichert.

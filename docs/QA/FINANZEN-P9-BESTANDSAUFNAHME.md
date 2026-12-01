# Finanzen & Abrechnung P9 – Bestandsaufnahme

## 1. Vorhandene Funktionen

- Vertrags- und SLA-Daten aus P7 vorhanden.
- Personal-/Ressourcendaten aus P8 vorhanden.
- Dienstplanung, Wachbuch, Vorfälle und Maßnahmen vorhanden.
- Kundenberichte und Kundenportal vorhanden.
- DMS, Audit-Logging und RBAC vorhanden.
- Exportfunktionen für Berichte vorhanden.

## 2. Fehlende Funktionen für P9

- Keine Billing-Tabellen, Perioden, Positionen, Tarife, Zuschläge, Korrekturen oder Exporte.
- Keine abrechnungsrelevante kaufmännische Oberfläche.
- Keine Leistungsnachweis-Verknüpfung für Abrechnungen.
- Keine Freigabe-/Übergabeworkflows für Abrechnungen.

## 3. Sicherheitsrisiken / zu härten

- Finanzdaten sind besonders schützenswert und müssen mandanten-/rollenbasiert gesichert werden.
- Freigegebene Abrechnungspositionen dürfen nicht unbemerkt verändert werden.
- Doppelabrechnungen müssen zuverlässig verhindert werden.
- Interne Kalkulationen dürfen nicht ins Kundenportal gelangen.

## 4. Erforderliche Datenbankänderungen

- Neue additive Migration für Billing-Perioden, Tarifregeln, Positionen, Quellen, Prüfungen, Freigaben, Korrekturen, Exporte.
- RLS/FORCE-RLS und Indizes für alle neuen Tabellen.
- Berechtigungen für Finanzfunktionen.

## 5. Geplante Backend-/Frontend-Erweiterungen

- Backend: Billing-Router mit Dashboard, Perioden, Positionen, Tarifen, Zuschlägen, Prüfungen, Freigaben, Korrekturen, Exporten.
- Frontend: Finanz-Dashboard, Abrechnungsübersicht, Leistungsabrechnung, Tarife, Zusatzleistungen, Perioden, Prüfzentrum, Export.
- Integration mit Verträgen, Dienstplanung, Wachbuch und Audit-Logging.

## 6. Annahmen

- Abrechnung basiert auf vorhandenen Vertrags-, Dienstplan- und Nachweisdaten.
- Rechnungsstellung im steuerrechtlichen Sinne wird nur vorbereitet, nicht automatisiert durchgeführt.
- Fehlende Daten werden transparent als Prüffall gekennzeichnet.

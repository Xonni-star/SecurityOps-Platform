# Finanzen & Abrechnung P9 – Abschlussbericht (Grundimplementierung)

## Implementiert

### Datenbank
- Migration `089_billing_p9.sql`: Billing-Perioden, Tarifregeln, Abrechnungspositionen, Korrekturen, Exporte, Berechtigungen.

### Backend
- `backend/src/routes/billing.ts`: Dashboard, Perioden, Positionen, Tarife, Prüfung, Freigabe, Korrekturen, Exporte.

### Frontend
- `frontend/src/pages/Billing.tsx`: Finanz-Dashboard, Perioden, Positionen, Tarife.
- Route `/billing`.

## Tests und Ergebnisse
- Lint: grün.
- Typecheck Backend/Frontend: grün.
- Build: grün.

## Einschränkungen / offene Punkte
- Automatische Leistungserzeugung aus Dienstplan/Wachbuch ist als Ausbauschritt vorgesehen.
- Zuschlagsberechnung und steuerrechtliche Rechnungsstellung sind bewusst nicht automatisiert implementiert.
- Umfassende P9-E2E- und Idempotenztests fehlen noch.

/**
 * Zentrale, herdbare Konfiguration des Reporting-Zentrums.
 *
 * Die Werte sind bewusst an einer Stelle definiert: Dashboard, Moduldetails,
 * Diagramme und Exporte müssen denselben Schwellenwert und dieselbe Zeitzone
 * verwenden. Es gibt keine umgebungsabhängige oder mandantenspezifische
 * Abweichung, damit Kennzahlen vergleichbar bleiben.
 */

/** Tage bis zu einer Frist, die als „bald fällig“ ausgewiesen wird. */
export const REPORTING_SOON_DAYS = 30;

/** Einzige Zeitzone für Kalendertage, Stichtage und Wochenzuordnung. */
export const REPORTING_TIMEZONE = 'Europe/Berlin';

/** Fachlich zulässige Zusatzmerkmale realer Schlüsseldaten. */
export const REPORTING_KEY_FLAGS = ['defekt', 'ohne_halter', 'vermisst', 'ungeklaert'] as const;
export type ReportingKeyFlag = typeof REPORTING_KEY_FLAGS[number];

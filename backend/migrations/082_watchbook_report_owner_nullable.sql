-- Wachbuch P4, additive Korrektur zu 081:
-- Der FK watchbook_report_runs_tenant_created_by_fk setzt created_by bei einer
-- gelöschten Person auf NULL. Die Spalte war in 081 jedoch NOT NULL, sodass die
-- Löschung mit 23502 abgebrochen ist. Die Spalte wird nun nullable; Berichte
-- ohne Ersteller werden in site-/own-Scopes weiterhin verweigert (fail closed).
-- Alle übrigen Strukturen, RLS-Regeln und Rechte bleiben unverändert.

ALTER TABLE public.watchbook_report_runs ALTER COLUMN created_by DROP NOT NULL;

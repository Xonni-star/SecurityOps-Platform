-- Kundenberichte P23: nachvollziehbare Integritätsprüfung.
--
-- Additiv und rückwärtskompatibel. Es entsteht kein zweiter Reporting-Store:
-- die Queue speichert ausschließlich Prüfstatus und Prüfergebnisse zu bereits
-- vorhandenen customer_report_releases. Bestehende Migrationen bleiben
-- unverändert; vorhandene Freigaben erhalten keine neuen Pflichtfelder.

CREATE TABLE IF NOT EXISTS customer_report_integrity_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  -- Der auslösende Benutzer begrenzt Sichtbarkeit und Wiederverwendung des
  -- Laufs: ein Objekt- oder Ownerscope darf keinen mandantenweiten Lauf anderer
  -- Personen sehen oder blockieren.
  created_by uuid,
  status text NOT NULL CHECK (status IN ('running','completed','failed')),
  total integer NOT NULL DEFAULT 0 CHECK (total >= 0),
  checked integer NOT NULL DEFAULT 0 CHECK (checked >= 0),
  unchecked integer NOT NULL DEFAULT 0 CHECK (unchecked >= 0),
  failed integer NOT NULL DEFAULT 0 CHECK (failed >= 0),
  outdated integer NOT NULL DEFAULT 0 CHECK (outdated >= 0),
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  last_success_at timestamptz,
  UNIQUE (tenant_id, id),
  -- RESTRICT, weil tenant_id NOT NULL ist: SET NULL würde den Löschvorgang
  -- sonst unabhängig von created_by scheitern lassen.
  FOREIGN KEY (tenant_id, created_by) REFERENCES users(tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS customer_report_integrity_runs_tenant_started_idx
  ON customer_report_integrity_runs(tenant_id, started_at DESC);
CREATE INDEX IF NOT EXISTS customer_report_integrity_runs_scope_idx
  ON customer_report_integrity_runs(tenant_id, created_by, started_at DESC);

CREATE TABLE IF NOT EXISTS customer_report_integrity_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  run_id uuid NOT NULL,
  release_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','running','done','failed')),
  valid boolean,
  reason text,
  data_basis_current boolean,
  row_count integer CHECK (row_count IS NULL OR row_count >= 0),
  started_at timestamptz,
  checked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, run_id, release_id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES customer_report_integrity_runs(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, release_id) REFERENCES customer_report_releases(tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS customer_report_integrity_checks_queue_idx
  ON customer_report_integrity_checks(tenant_id, run_id, status);
CREATE INDEX IF NOT EXISTS customer_report_integrity_checks_release_idx
  ON customer_report_integrity_checks(tenant_id, release_id, checked_at DESC);

ALTER TABLE customer_report_integrity_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_report_integrity_runs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON customer_report_integrity_runs;
CREATE POLICY tenant_isolation ON customer_report_integrity_runs
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE customer_report_integrity_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_report_integrity_checks FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON customer_report_integrity_checks;
CREATE POLICY tenant_isolation ON customer_report_integrity_checks
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Rollback (nur in einer Wiederherstellungsumgebung, niemals in Produktion):
--   DROP TABLE IF EXISTS customer_report_integrity_checks;
--   DROP TABLE IF EXISTS customer_report_integrity_runs;
-- Die Migration ist additiv; vorhandene customer_report_releases und deren
-- Snapshots werden weder verändert noch gelöscht. Nach dem Drop bleibt 077 als
-- angewendete Migration in securityops_migrations stehen; für eine echte
-- Rücknahme ist anschließend ein kontrollierter Eintrag in der
-- Migrationstabelle erforderlich. Produktivdaten werden nicht verändert.

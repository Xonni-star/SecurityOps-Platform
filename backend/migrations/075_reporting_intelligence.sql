-- Reporting Intelligence & Management Center.
-- Additiv: bestehende Reporting-Module, Kennzahlen, Rollen, RLS-Regeln und
-- Fachdaten bleiben unverändert. Alle neuen Entitäten sind mandantenbezogen,
-- haben zusammengesetzte Mandanten-FKs und dieselbe erzwungene RLS wie der
-- bestehende Reporting-Vertrag. Es gibt keine zweiten Datenbestände für KPIs.

-- ---------------------------------------------------------------------------
-- 1) Echte Datenbank-Fachrolle für Reporting-Verantwortliche
-- ---------------------------------------------------------------------------
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
  CHECK (role IN ('admin','operator','viewer','superadmin','reporting_manager'));
ALTER TABLE role_permissions DROP CONSTRAINT IF EXISTS role_permissions_role_check;
ALTER TABLE role_permissions ADD CONSTRAINT role_permissions_role_check
  CHECK (role IN ('admin','operator','viewer','superadmin','reporting_manager'));

INSERT INTO permissions (id,key,description)
VALUES
  ('00000000-0000-4000-8000-000000000911','reporting_intelligence:read','Reporting-Intelligence auslesen'),
  ('00000000-0000-4000-8000-000000000912','reporting_intelligence:write','Schwellenwerte, Zeitpläne und Befunde bearbeiten')
ON CONFLICT (id) DO UPDATE SET key=EXCLUDED.key,description=EXCLUDED.description,updated_at=now();

INSERT INTO role_permissions (role,permission_id,scope)
SELECT r.role,p.id,'tenant' FROM permissions p
CROSS JOIN (VALUES ('admin'),('operator'),('viewer')) AS r(role)
WHERE p.key='reporting_intelligence:read'
ON CONFLICT (role,permission_id) DO NOTHING;
INSERT INTO role_permissions (role,permission_id,scope)
SELECT 'superadmin',p.id,'system' FROM permissions p
WHERE p.key='reporting_intelligence:read'
ON CONFLICT (role,permission_id) DO NOTHING;
INSERT INTO role_permissions (role,permission_id,scope)
SELECT r.role,p.id,'tenant' FROM permissions p
CROSS JOIN (VALUES ('admin'),('reporting_manager')) AS r(role)
WHERE p.key='reporting_intelligence:write'
ON CONFLICT (role,permission_id) DO NOTHING;
INSERT INTO role_permissions (role,permission_id,scope)
SELECT 'superadmin',p.id,'system' FROM permissions p
WHERE p.key='reporting_intelligence:write'
ON CONFLICT (role,permission_id) DO NOTHING;

-- Die Fachrolle erbt exakt die Leserechte der Betrachterrolle und erhält
-- zusätzlich die Schreibrechte der Intelligence-Funktionen.
INSERT INTO role_permissions (role,permission_id,scope)
SELECT 'reporting_manager',permission_id,scope FROM role_permissions
WHERE role='viewer' AND NOT EXISTS (
  SELECT 1 FROM role_permissions existing
  WHERE existing.role='reporting_manager' AND existing.permission_id=role_permissions.permission_id
);

-- ---------------------------------------------------------------------------
-- 2) Schwellenwerte und erkannte Anomalien
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS reporting_intelligence_thresholds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  kpi_id text NOT NULL CHECK (length(btrim(kpi_id)) BETWEEN 1 AND 120),
  mode text NOT NULL CHECK (mode IN ('absolute','change')),
  operator text NOT NULL CHECK (operator IN ('gt','lt')),
  threshold numeric NOT NULL CHECK (threshold > 0),
  severity text NOT NULL CHECK (severity IN ('info','warning','critical')),
  enabled boolean NOT NULL DEFAULT true,
  created_by uuid,
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,kpi_id,mode,operator),
  FOREIGN KEY (tenant_id,created_by) REFERENCES users(tenant_id,id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS reporting_thresholds_enabled_idx
  ON reporting_intelligence_thresholds(tenant_id,enabled,kpi_id);
ALTER TABLE reporting_intelligence_thresholds ENABLE ROW LEVEL SECURITY;
ALTER TABLE reporting_intelligence_thresholds FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON reporting_intelligence_thresholds;
CREATE POLICY tenant_isolation ON reporting_intelligence_thresholds
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS reporting_intelligence_anomalies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  threshold_id uuid,
  kpi_id text NOT NULL,
  module text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('info','warning','critical')),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 240),
  description text NOT NULL,
  value numeric NOT NULL,
  previous_value numeric NOT NULL,
  threshold numeric NOT NULL,
  mode text NOT NULL CHECK (mode IN ('absolute','change')),
  operator text NOT NULL CHECK (operator IN ('gt','lt')),
  delta_percent numeric,
  period_from date NOT NULL,
  period_to date NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','acknowledged','resolved')),
  source_key text NOT NULL,
  site_id uuid,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  first_detected_at timestamptz NOT NULL DEFAULT now(),
  last_detected_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  acknowledged_by uuid,
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,source_key),
  FOREIGN KEY (tenant_id,threshold_id) REFERENCES reporting_intelligence_thresholds(tenant_id,id) ON DELETE SET NULL,
  FOREIGN KEY (tenant_id,site_id) REFERENCES sites(tenant_id,id) ON DELETE SET NULL,
  FOREIGN KEY (tenant_id,acknowledged_by) REFERENCES users(tenant_id,id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS reporting_anomalies_period_idx
  ON reporting_intelligence_anomalies(tenant_id,period_to DESC,status,severity);
CREATE INDEX IF NOT EXISTS reporting_anomalies_kpi_idx
  ON reporting_intelligence_anomalies(tenant_id,kpi_id,last_detected_at DESC);
CREATE INDEX IF NOT EXISTS reporting_anomalies_site_idx
  ON reporting_intelligence_anomalies(tenant_id,site_id) WHERE site_id IS NOT NULL;
ALTER TABLE reporting_intelligence_anomalies ENABLE ROW LEVEL SECURITY;
ALTER TABLE reporting_intelligence_anomalies FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON reporting_intelligence_anomalies;
CREATE POLICY tenant_isolation ON reporting_intelligence_anomalies
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ---------------------------------------------------------------------------
-- 3) Datenqualität: Befunde ohne automatische Datenänderung
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS reporting_data_quality_findings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  check_key text NOT NULL CHECK (length(btrim(check_key)) BETWEEN 1 AND 120),
  entity_type text NOT NULL CHECK (length(btrim(entity_type)) BETWEEN 1 AND 80),
  entity_id text NOT NULL CHECK (length(btrim(entity_id)) BETWEEN 1 AND 160),
  severity text NOT NULL CHECK (severity IN ('info','warning','critical')),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 240),
  description text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','acknowledged','resolved')),
  source_key text NOT NULL,
  site_id uuid,
  measure_id uuid,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  first_detected_at timestamptz NOT NULL DEFAULT now(),
  last_detected_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by uuid,
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,source_key),
  FOREIGN KEY (tenant_id,site_id) REFERENCES sites(tenant_id,id) ON DELETE SET NULL,
  FOREIGN KEY (tenant_id,measure_id) REFERENCES operations_measures(tenant_id,id) ON DELETE SET NULL,
  FOREIGN KEY (tenant_id,resolved_by) REFERENCES users(tenant_id,id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS reporting_quality_open_idx
  ON reporting_data_quality_findings(tenant_id,status,severity,last_detected_at DESC);
CREATE INDEX IF NOT EXISTS reporting_quality_check_idx
  ON reporting_data_quality_findings(tenant_id,check_key,last_detected_at DESC);
CREATE INDEX IF NOT EXISTS reporting_quality_site_idx
  ON reporting_data_quality_findings(tenant_id,site_id) WHERE site_id IS NOT NULL;
ALTER TABLE reporting_data_quality_findings ENABLE ROW LEVEL SECURITY;
ALTER TABLE reporting_data_quality_findings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON reporting_data_quality_findings;
CREATE POLICY tenant_isolation ON reporting_data_quality_findings
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ---------------------------------------------------------------------------
-- 4) Berichtsplanung, Läufe und Jobhistorie
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS reporting_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  modules text[] NOT NULL CHECK (cardinality(modules) BETWEEN 1 AND 13),
  format text NOT NULL CHECK (format IN ('pdf','csv','xlsx')),
  frequency text NOT NULL CHECK (frequency IN ('daily','weekly','monthly')),
  hour int NOT NULL CHECK (hour BETWEEN 0 AND 23),
  minute int NOT NULL CHECK (minute BETWEEN 0 AND 59),
  weekday int CHECK (weekday BETWEEN 1 AND 7),
  day_of_month int CHECK (day_of_month BETWEEN 1 AND 28),
  timezone text NOT NULL DEFAULT 'Europe/Berlin' CHECK (length(btrim(timezone)) BETWEEN 1 AND 80),
  filters jsonb NOT NULL DEFAULT '{}'::jsonb,
  recipient_user_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  site_id uuid,
  enabled boolean NOT NULL DEFAULT true,
  next_run_at timestamptz,
  last_run_at timestamptz,
  last_status text CHECK (last_status IN ('queued','running','completed','failed','skipped')),
  created_by uuid NOT NULL,
  created_session_id uuid NOT NULL,
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,name),
  FOREIGN KEY (tenant_id,site_id) REFERENCES sites(tenant_id,id) ON DELETE SET NULL,
  FOREIGN KEY (tenant_id,created_by) REFERENCES users(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,updated_by) REFERENCES users(tenant_id,id) ON DELETE SET NULL,
  FOREIGN KEY (tenant_id,created_session_id) REFERENCES sessions(tenant_id,id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS reporting_schedules_due_idx
  ON reporting_schedules(tenant_id,enabled,next_run_at) WHERE enabled=true;
ALTER TABLE reporting_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE reporting_schedules FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON reporting_schedules;
CREATE POLICY tenant_isolation ON reporting_schedules
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS reporting_schedule_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  schedule_id uuid NOT NULL,
  idempotency_key text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','completed','failed','skipped')),
  period_from date NOT NULL,
  period_to date NOT NULL,
  attempts int NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts int NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 10),
  started_at timestamptz,
  finished_at timestamptz,
  next_retry_at timestamptz,
  error_message text,
  document_id uuid,
  file_sha256 text,
  size_bytes bigint,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,idempotency_key),
  FOREIGN KEY (tenant_id,schedule_id) REFERENCES reporting_schedules(tenant_id,id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,document_id) REFERENCES dms_documents(tenant_id,id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS reporting_runs_schedule_idx
  ON reporting_schedule_runs(tenant_id,schedule_id,created_at DESC);
CREATE INDEX IF NOT EXISTS reporting_runs_retry_idx
  ON reporting_schedule_runs(tenant_id,status,next_retry_at) WHERE status IN ('queued','failed');
ALTER TABLE reporting_schedule_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE reporting_schedule_runs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON reporting_schedule_runs;
CREATE POLICY tenant_isolation ON reporting_schedule_runs
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS reporting_job_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  job_type text NOT NULL CHECK (job_type IN ('anomaly_detection','data_quality_scan','schedule_dispatch')),
  job_key text NOT NULL,
  status text NOT NULL CHECK (status IN ('running','completed','failed')),
  attempts int NOT NULL DEFAULT 1 CHECK (attempts >= 1),
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  error_message text,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,job_type,job_key)
);
CREATE INDEX IF NOT EXISTS reporting_job_runs_history_idx
  ON reporting_job_runs(tenant_id,job_type,started_at DESC);
ALTER TABLE reporting_job_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE reporting_job_runs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON reporting_job_runs;
CREATE POLICY tenant_isolation ON reporting_job_runs
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

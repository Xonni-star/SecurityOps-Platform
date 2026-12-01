CREATE TABLE IF NOT EXISTS quality_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  case_number text NOT NULL,
  title text NOT NULL,
  description text NOT NULL,
  category text NOT NULL,
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','critical')),
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','incomplete','review','investigation','confirmed','not_confirmed','action_required','action_in_progress','effectiveness_check','customer_reply_pending','closed','reopened','archived')),
  customer_id uuid REFERENCES customers(id) ON DELETE SET NULL,
  site_id uuid REFERENCES sites(id) ON DELETE SET NULL,
  contract_id uuid REFERENCES contracts(id) ON DELETE SET NULL,
  sla_event_id uuid REFERENCES contract_sla_events(id) ON DELETE SET NULL,
  incident_id uuid REFERENCES incidents(id) ON DELETE SET NULL,
  assigned_to uuid REFERENCES users(id) ON DELETE SET NULL,
  source_channel text NOT NULL DEFAULT 'internal',
  due_at timestamptz,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  UNIQUE (tenant_id, case_number)
);
ALTER TABLE quality_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE quality_cases FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON quality_cases;
CREATE POLICY tenant_isolation ON quality_cases
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE INDEX IF NOT EXISTS quality_cases_customer_idx ON quality_cases(tenant_id,customer_id,status);

CREATE TABLE IF NOT EXISTS quality_case_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  case_id uuid NOT NULL REFERENCES quality_cases(id) ON DELETE CASCADE,
  from_status text,
  to_status text NOT NULL,
  actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE quality_case_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE quality_case_history FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON quality_case_history;
CREATE POLICY tenant_isolation ON quality_case_history
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS quality_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  case_id uuid NOT NULL REFERENCES quality_cases(id) ON DELETE CASCADE,
  action_type text NOT NULL,
  description text NOT NULL,
  responsible_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','critical')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','assigned','in_progress','waiting','completed','effectiveness_pending','effective','not_effective','reopened','closed')),
  due_at timestamptz,
  evidence_note text,
  effectiveness_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
ALTER TABLE quality_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE quality_actions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON quality_actions;
CREATE POLICY tenant_isolation ON quality_actions
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS quality_root_causes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  case_id uuid NOT NULL REFERENCES quality_cases(id) ON DELETE CASCADE,
  method text NOT NULL,
  category text,
  description text NOT NULL,
  is_confirmed boolean NOT NULL DEFAULT false,
  evidence text,
  analyzed_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE quality_root_causes ENABLE ROW LEVEL SECURITY;
ALTER TABLE quality_root_causes FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON quality_root_causes;
CREATE POLICY tenant_isolation ON quality_root_causes
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS quality_audits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  audit_number text NOT NULL,
  title text NOT NULL,
  audit_type text NOT NULL,
  customer_id uuid REFERENCES customers(id) ON DELETE SET NULL,
  site_id uuid REFERENCES sites(id) ON DELETE SET NULL,
  planned_at timestamptz,
  performed_at timestamptz,
  auditor_id uuid REFERENCES users(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','in_progress','completed','cancelled')),
  result_summary text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, audit_number)
);
ALTER TABLE quality_audits ENABLE ROW LEVEL SECURITY;
ALTER TABLE quality_audits FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON quality_audits;
CREATE POLICY tenant_isolation ON quality_audits
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS quality_audit_criteria (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  audit_id uuid NOT NULL REFERENCES quality_audits(id) ON DELETE CASCADE,
  criterion text NOT NULL,
  result text NOT NULL CHECK (result IN ('met','not_met','not_applicable','not_checked')),
  comment text,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE quality_audit_criteria ENABLE ROW LEVEL SECURITY;
ALTER TABLE quality_audit_criteria FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON quality_audit_criteria;
CREATE POLICY tenant_isolation ON quality_audit_criteria
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS quality_escalations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  case_id uuid NOT NULL REFERENCES quality_cases(id) ON DELETE CASCADE,
  level integer NOT NULL,
  assigned_to uuid REFERENCES users(id) ON DELETE SET NULL,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
ALTER TABLE quality_escalations ENABLE ROW LEVEL SECURITY;
ALTER TABLE quality_escalations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON quality_escalations;
CREATE POLICY tenant_isolation ON quality_escalations
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

INSERT INTO permissions(key,description) VALUES
 ('quality:read','Qualitätsmanagement ansehen'),
 ('quality:write','Qualitätsvorgänge bearbeiten'),
 ('quality:audit','Qualitätsprüfungen durchführen'),
 ('quality:close','Qualitätsvorgänge abschließen')
ON CONFLICT (key) DO NOTHING;
INSERT INTO role_permissions(role,permission_id)
SELECT 'admin', p.id FROM permissions p WHERE p.key LIKE 'quality:%'
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role,permission_id)
SELECT 'reporting_manager', p.id FROM permissions p WHERE p.key IN ('quality:read','quality:audit')
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role,permission_id)
SELECT 'superadmin', p.id FROM permissions p WHERE p.key LIKE 'quality:%'
ON CONFLICT DO NOTHING;

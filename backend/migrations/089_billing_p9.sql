CREATE TABLE IF NOT EXISTS billing_periods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  contract_id uuid REFERENCES contracts(id) ON DELETE SET NULL,
  period_start date NOT NULL,
  period_end date NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','preparing','review','approval_ready','approved','exported','completed','corrected')),
  reviewer_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  approver_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  approved_at timestamptz,
  exported_at timestamptz
);
ALTER TABLE billing_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_periods FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON billing_periods;
CREATE POLICY tenant_isolation ON billing_periods
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE INDEX IF NOT EXISTS billing_periods_customer_idx ON billing_periods(tenant_id,customer_id,period_start);

CREATE TABLE IF NOT EXISTS billing_rate_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  contract_id uuid REFERENCES contracts(id) ON DELETE SET NULL,
  site_id uuid REFERENCES sites(id) ON DELETE SET NULL,
  service_type text NOT NULL,
  billing_model text NOT NULL CHECK (billing_model IN ('hourly','flat','shift','unit','additional')),
  rate numeric NOT NULL,
  unit text NOT NULL,
  currency text NOT NULL DEFAULT 'EUR',
  valid_from date NOT NULL,
  valid_to date,
  rounding_rule text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE billing_rate_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_rate_rules FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON billing_rate_rules;
CREATE POLICY tenant_isolation ON billing_rate_rules
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS billing_positions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  billing_period_id uuid NOT NULL REFERENCES billing_periods(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  site_id uuid REFERENCES sites(id) ON DELETE SET NULL,
  contract_id uuid REFERENCES contracts(id) ON DELETE SET NULL,
  service_type text NOT NULL,
  description text NOT NULL,
  quantity numeric NOT NULL DEFAULT 1,
  unit text NOT NULL,
  rate numeric NOT NULL DEFAULT 0,
  amount numeric NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'documented' CHECK (status IN ('planned','confirmed','documented','incomplete_evidence','review','reviewed','billable','approved','exported','corrected','cancelled')),
  source_type text NOT NULL,
  source_id uuid,
  review_note text,
  approved_by uuid REFERENCES users(id) ON DELETE SET NULL,
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, source_type, source_id, billing_period_id)
);
ALTER TABLE billing_positions ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_positions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON billing_positions;
CREATE POLICY tenant_isolation ON billing_positions
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE INDEX IF NOT EXISTS billing_positions_period_idx ON billing_positions(tenant_id,billing_period_id,status);

CREATE TABLE IF NOT EXISTS billing_corrections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  billing_position_id uuid NOT NULL REFERENCES billing_positions(id) ON DELETE CASCADE,
  correction_type text NOT NULL CHECK (correction_type IN ('quantity','price','cancellation','credit','supplement')),
  reason text NOT NULL,
  original_value numeric,
  corrected_value numeric,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','review','approved','applied','rejected')),
  requested_by uuid REFERENCES users(id) ON DELETE SET NULL,
  approved_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  applied_at timestamptz
);
ALTER TABLE billing_corrections ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_corrections FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON billing_corrections;
CREATE POLICY tenant_isolation ON billing_corrections
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS billing_exports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  billing_period_id uuid NOT NULL REFERENCES billing_periods(id) ON DELETE CASCADE,
  export_format text NOT NULL,
  status text NOT NULL DEFAULT 'created' CHECK (status IN ('created','failed')),
  position_count integer NOT NULL DEFAULT 0,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  error_message text
);
ALTER TABLE billing_exports ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_exports FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON billing_exports;
CREATE POLICY tenant_isolation ON billing_exports
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

INSERT INTO permissions(key,description) VALUES
 ('billing:read','Finanzen und Abrechnung ansehen'),
 ('billing:write','Abrechnungspositionen und Perioden bearbeiten'),
 ('billing:review','Abrechnungen prüfen'),
 ('billing:approve','Abrechnungen freigeben'),
 ('billing:export','Abrechnungen exportieren')
ON CONFLICT (key) DO NOTHING;
INSERT INTO role_permissions(role,permission_id)
SELECT 'admin', p.id FROM permissions p WHERE p.key LIKE 'billing:%'
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role,permission_id)
SELECT 'reporting_manager', p.id FROM permissions p WHERE p.key IN ('billing:read','billing:review','billing:export')
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role,permission_id)
SELECT 'superadmin', p.id FROM permissions p WHERE p.key LIKE 'billing:%'
ON CONFLICT DO NOTHING;

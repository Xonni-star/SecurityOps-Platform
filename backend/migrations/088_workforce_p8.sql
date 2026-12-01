CREATE TABLE IF NOT EXISTS workforce_demands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  customer_id uuid REFERENCES customers(id) ON DELETE SET NULL,
  site_id uuid REFERENCES sites(id) ON DELETE SET NULL,
  contract_id uuid REFERENCES contracts(id) ON DELETE SET NULL,
  title text NOT NULL,
  required_staff_count integer NOT NULL DEFAULT 1,
  required_qualifications text[] NOT NULL DEFAULT '{}'::text[],
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'identified' CHECK (status IN ('identified','review','approved','recruiting','partially_filled','filled','closed')),
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','critical')),
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE workforce_demands ENABLE ROW LEVEL SECURITY;
ALTER TABLE workforce_demands FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON workforce_demands;
CREATE POLICY tenant_isolation ON workforce_demands
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE INDEX IF NOT EXISTS workforce_demands_site_idx ON workforce_demands(tenant_id,site_id,starts_at);

CREATE TABLE IF NOT EXISTS workforce_risk_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  risk_type text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('info','observation','elevated','critical')),
  site_id uuid REFERENCES sites(id) ON DELETE SET NULL,
  employee_id uuid REFERENCES employees(id) ON DELETE SET NULL,
  period_start timestamptz,
  period_end timestamptz,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','acknowledged','resolved')),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE workforce_risk_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE workforce_risk_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON workforce_risk_events;
CREATE POLICY tenant_isolation ON workforce_risk_events
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

INSERT INTO permissions(key,description) VALUES
 ('workforce:read','Personal- und Ressourcencontrolling ansehen'),
 ('workforce:write','Personalbedarf und Ressourcenplanung bearbeiten')
ON CONFLICT (key) DO NOTHING;
INSERT INTO role_permissions(role,permission_id)
SELECT 'admin', p.id FROM permissions p WHERE p.key IN ('workforce:read','workforce:write')
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role,permission_id)
SELECT 'reporting_manager', p.id FROM permissions p WHERE p.key IN ('workforce:read','workforce:write')
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role,permission_id)
SELECT 'superadmin', p.id FROM permissions p WHERE p.key IN ('workforce:read','workforce:write')
ON CONFLICT DO NOTHING;

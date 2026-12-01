CREATE TABLE IF NOT EXISTS contracts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  contract_number text NOT NULL,
  title text NOT NULL,
  contract_type text NOT NULL DEFAULT 'service',
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','review','approval_pending','active','paused','cancelled','expired','archived')),
  starts_on date,
  ends_on date,
  minimum_term_months integer,
  notice_period_days integer,
  renewal_rule text,
  contract_value numeric,
  responsible_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  signed_on date,
  internal_notes text,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, contract_number)
);
ALTER TABLE contracts ENABLE ROW LEVEL SECURITY;
ALTER TABLE contracts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON contracts;
CREATE POLICY tenant_isolation ON contracts
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE INDEX IF NOT EXISTS contracts_customer_idx ON contracts(tenant_id,customer_id,status);

CREATE TABLE IF NOT EXISTS contract_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  contract_id uuid NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  version_no integer NOT NULL,
  status text NOT NULL DEFAULT 'draft',
  valid_from date,
  valid_to date,
  change_summary text,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, contract_id, version_no)
);
ALTER TABLE contract_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE contract_versions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON contract_versions;
CREATE POLICY tenant_isolation ON contract_versions
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS contract_object_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  contract_id uuid NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  contract_version_id uuid REFERENCES contract_versions(id) ON DELETE SET NULL,
  site_id uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  valid_from date,
  valid_to date,
  service_description text,
  responsible_contact text,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE contract_object_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE contract_object_assignments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON contract_object_assignments;
CREATE POLICY tenant_isolation ON contract_object_assignments
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE INDEX IF NOT EXISTS contract_object_assignments_contract_idx ON contract_object_assignments(tenant_id,contract_id,site_id);

CREATE TABLE IF NOT EXISTS contract_service_positions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  contract_id uuid NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  contract_version_id uuid REFERENCES contract_versions(id) ON DELETE SET NULL,
  site_id uuid REFERENCES sites(id) ON DELETE SET NULL,
  position_number text,
  title text NOT NULL,
  description text,
  service_model text NOT NULL DEFAULT 'fixed',
  unit text NOT NULL DEFAULT 'hours',
  quantity numeric,
  weekday_mask integer,
  service_start time,
  service_end time,
  required_staff_count integer,
  required_qualifications text[],
  control_interval_minutes integer,
  reaction_time_minutes integer,
  documentation_required boolean NOT NULL DEFAULT false,
  valid_from date,
  valid_to date,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE contract_service_positions ENABLE ROW LEVEL SECURITY;
ALTER TABLE contract_service_positions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON contract_service_positions;
CREATE POLICY tenant_isolation ON contract_service_positions
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS contract_sla_definitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  contract_id uuid NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  contract_version_id uuid REFERENCES contract_versions(id) ON DELETE SET NULL,
  service_position_id uuid REFERENCES contract_service_positions(id) ON DELETE SET NULL,
  site_id uuid REFERENCES sites(id) ON DELETE SET NULL,
  name text NOT NULL,
  category text NOT NULL,
  target_value numeric NOT NULL,
  unit text NOT NULL,
  measurement_method text NOT NULL,
  start_trigger text NOT NULL,
  end_trigger text NOT NULL,
  service_calendar text,
  tolerance_value numeric,
  escalation_levels jsonb NOT NULL DEFAULT '[]'::jsonb,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE contract_sla_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE contract_sla_definitions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON contract_sla_definitions;
CREATE POLICY tenant_isolation ON contract_sla_definitions
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS contract_sla_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  contract_id uuid NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  sla_definition_id uuid NOT NULL REFERENCES contract_sla_definitions(id) ON DELETE CASCADE,
  site_id uuid REFERENCES sites(id) ON DELETE SET NULL,
  period_start timestamptz NOT NULL,
  period_end timestamptz NOT NULL,
  measured_value numeric,
  target_value numeric NOT NULL,
  deviation numeric,
  status text NOT NULL CHECK (status IN ('met','at_risk','violated','incomplete_data','not_measurable','suspended','not_applicable')),
  data_basis text NOT NULL,
  source_reference jsonb NOT NULL DEFAULT '{}'::jsonb,
  calculated_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolution_note text
);
ALTER TABLE contract_sla_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE contract_sla_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON contract_sla_events;
CREATE POLICY tenant_isolation ON contract_sla_events
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE INDEX IF NOT EXISTS contract_sla_events_contract_idx ON contract_sla_events(tenant_id,contract_id,calculated_at DESC);

CREATE TABLE IF NOT EXISTS contract_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  contract_id uuid NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  from_version_id uuid REFERENCES contract_versions(id) ON DELETE SET NULL,
  to_version_id uuid REFERENCES contract_versions(id) ON DELETE SET NULL,
  change_type text NOT NULL,
  description text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','review','approved','rejected','applied')),
  requested_by uuid REFERENCES users(id) ON DELETE SET NULL,
  approved_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  applied_at timestamptz
);
ALTER TABLE contract_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE contract_changes FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON contract_changes;
CREATE POLICY tenant_isolation ON contract_changes
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS contract_deadlines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  contract_id uuid NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  deadline_type text NOT NULL,
  due_on date NOT NULL,
  reminder_days integer[] NOT NULL DEFAULT ARRAY[30,14,7],
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','completed','cancelled')),
  responsible_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE contract_deadlines ENABLE ROW LEVEL SECURITY;
ALTER TABLE contract_deadlines FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON contract_deadlines;
CREATE POLICY tenant_isolation ON contract_deadlines
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE INDEX IF NOT EXISTS contract_deadlines_due_idx ON contract_deadlines(tenant_id,due_on,status);

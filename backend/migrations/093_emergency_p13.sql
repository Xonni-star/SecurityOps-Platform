CREATE TABLE IF NOT EXISTS emergency_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  event_number text NOT NULL,
  event_type text NOT NULL,
  alarm_class text NOT NULL CHECK (alarm_class IN ('info','warning','significant','critical','acute_danger')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','assessed','dispatched','in_progress','escalated','closed','cancelled')),
  simulation boolean NOT NULL DEFAULT false,
  customer_id uuid REFERENCES customers(id) ON DELETE SET NULL,
  site_id uuid REFERENCES sites(id) ON DELETE SET NULL,
  reported_by uuid REFERENCES users(id) ON DELETE SET NULL,
  responsible_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  title text NOT NULL,
  description text NOT NULL,
  reported_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  closure_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, event_number)
);
ALTER TABLE emergency_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE emergency_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON emergency_events;
CREATE POLICY tenant_isolation ON emergency_events
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE INDEX IF NOT EXISTS emergency_events_site_idx ON emergency_events(tenant_id,site_id,status,reported_at DESC);

CREATE TABLE IF NOT EXISTS emergency_event_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  event_id uuid NOT NULL REFERENCES emergency_events(id) ON DELETE CASCADE,
  from_status text,
  to_status text NOT NULL,
  actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE emergency_event_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE emergency_event_history FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON emergency_event_history;
CREATE POLICY tenant_isolation ON emergency_event_history
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS emergency_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  title text NOT NULL,
  scope text NOT NULL DEFAULT 'company',
  customer_id uuid REFERENCES customers(id) ON DELETE SET NULL,
  site_id uuid REFERENCES sites(id) ON DELETE SET NULL,
  event_type text,
  alarm_class text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','review','approved','published','superseded','withdrawn','archived')),
  version_no integer NOT NULL DEFAULT 1,
  valid_from date,
  valid_until date,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE emergency_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE emergency_plans FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON emergency_plans;
CREATE POLICY tenant_isolation ON emergency_plans
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS emergency_plan_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  plan_id uuid NOT NULL REFERENCES emergency_plans(id) ON DELETE CASCADE,
  version_no integer NOT NULL,
  change_summary text,
  content text NOT NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, plan_id, version_no)
);
ALTER TABLE emergency_plan_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE emergency_plan_versions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON emergency_plan_versions;
CREATE POLICY tenant_isolation ON emergency_plan_versions
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS alarm_chains (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name text NOT NULL,
  scope text NOT NULL DEFAULT 'company',
  customer_id uuid REFERENCES customers(id) ON DELETE SET NULL,
  site_id uuid REFERENCES sites(id) ON DELETE SET NULL,
  event_type text,
  alarm_class text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE alarm_chains ENABLE ROW LEVEL SECURITY;
ALTER TABLE alarm_chains FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON alarm_chains;
CREATE POLICY tenant_isolation ON alarm_chains
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS alarm_chain_steps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  chain_id uuid NOT NULL REFERENCES alarm_chains(id) ON DELETE CASCADE,
  step_no integer NOT NULL,
  recipient_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  recipient_role text,
  channel text NOT NULL DEFAULT 'in_app',
  confirmation_timeout_minutes integer NOT NULL DEFAULT 5,
  escalation_on_timeout boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE alarm_chain_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE alarm_chain_steps FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON alarm_chain_steps;
CREATE POLICY tenant_isolation ON alarm_chain_steps
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS alarm_dispatches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  event_id uuid NOT NULL REFERENCES emergency_events(id) ON DELETE CASCADE,
  chain_id uuid REFERENCES alarm_chains(id) ON DELETE SET NULL,
  step_id uuid REFERENCES alarm_chain_steps(id) ON DELETE SET NULL,
  recipient_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  channel text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','delivered','read','acknowledged','rejected','unreachable','failed','cancelled')),
  sent_at timestamptz,
  acknowledged_at timestamptz,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE alarm_dispatches ENABLE ROW LEVEL SECURITY;
ALTER TABLE alarm_dispatches FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON alarm_dispatches;
CREATE POLICY tenant_isolation ON alarm_dispatches
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS on_call_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE on_call_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE on_call_groups FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON on_call_groups;
CREATE POLICY tenant_isolation ON on_call_groups
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS on_call_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  group_id uuid NOT NULL REFERENCES on_call_groups(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','active','completed','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE on_call_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE on_call_assignments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON on_call_assignments;
CREATE POLICY tenant_isolation ON on_call_assignments
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS crisis_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  title text NOT NULL,
  description text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','monitoring','closed')),
  lead_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz
);
ALTER TABLE crisis_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE crisis_cases FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON crisis_cases;
CREATE POLICY tenant_isolation ON crisis_cases
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS crisis_case_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  crisis_case_id uuid NOT NULL REFERENCES crisis_cases(id) ON DELETE CASCADE,
  event_id uuid REFERENCES emergency_events(id) ON DELETE SET NULL,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE crisis_case_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE crisis_case_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON crisis_case_events;
CREATE POLICY tenant_isolation ON crisis_case_events
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS emergency_exercises (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  title text NOT NULL,
  exercise_type text NOT NULL,
  simulation boolean NOT NULL DEFAULT true,
  site_id uuid REFERENCES sites(id) ON DELETE SET NULL,
  planned_at timestamptz,
  performed_at timestamptz,
  lead_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  result_summary text,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE emergency_exercises ENABLE ROW LEVEL SECURITY;
ALTER TABLE emergency_exercises FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON emergency_exercises;
CREATE POLICY tenant_isolation ON emergency_exercises
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

INSERT INTO permissions(key,description) VALUES
 ('emergency:read','Alarmierung und Notfallmanagement ansehen'),
 ('emergency:write','Notfälle und Alarme bearbeiten'),
 ('emergency:dispatch','Alarmierungen auslösen'),
 ('emergency:manage','Notfallpläne und Alarmketten verwalten')
ON CONFLICT (key) DO NOTHING;
INSERT INTO role_permissions(role,permission_id)
SELECT 'admin', p.id FROM permissions p WHERE p.key LIKE 'emergency:%'
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role,permission_id)
SELECT 'superadmin', p.id FROM permissions p WHERE p.key LIKE 'emergency:%'
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role,permission_id)
SELECT 'operator', p.id FROM permissions p WHERE p.key IN ('emergency:read','emergency:write','emergency:dispatch')
ON CONFLICT DO NOTHING;

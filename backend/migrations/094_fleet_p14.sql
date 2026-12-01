CREATE TABLE IF NOT EXISTS fleet_vehicles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  internal_number text NOT NULL,
  license_plate text,
  manufacturer text,
  model text,
  vehicle_type text NOT NULL DEFAULT 'car',
  status text NOT NULL DEFAULT 'available' CHECK (status IN ('available','assigned','reserved','maintenance','repair_required','locked','out_of_service','retired')),
  mileage integer,
  location text,
  owner_type text NOT NULL DEFAULT 'owned',
  responsible_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, internal_number)
);
ALTER TABLE fleet_vehicles ENABLE ROW LEVEL SECURITY;
ALTER TABLE fleet_vehicles FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON fleet_vehicles;
CREATE POLICY tenant_isolation ON fleet_vehicles
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS fleet_vehicle_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  vehicle_id uuid NOT NULL REFERENCES fleet_vehicles(id) ON DELETE CASCADE,
  employee_id uuid REFERENCES employees(id) ON DELETE SET NULL,
  site_id uuid REFERENCES sites(id) ON DELETE SET NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz,
  mileage_start integer,
  mileage_end integer,
  handover_note text,
  return_note text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','completed','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE fleet_vehicle_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE fleet_vehicle_assignments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON fleet_vehicle_assignments;
CREATE POLICY tenant_isolation ON fleet_vehicle_assignments
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE INDEX IF NOT EXISTS fleet_vehicle_assignments_vehicle_idx ON fleet_vehicle_assignments(tenant_id,vehicle_id,starts_at);

CREATE TABLE IF NOT EXISTS fleet_vehicle_bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  vehicle_id uuid NOT NULL REFERENCES fleet_vehicles(id) ON DELETE CASCADE,
  employee_id uuid REFERENCES employees(id) ON DELETE SET NULL,
  site_id uuid REFERENCES sites(id) ON DELETE SET NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  purpose text,
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','reserved','confirmed','active','completed','cancelled','rejected')),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE fleet_vehicle_bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE fleet_vehicle_bookings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON fleet_vehicle_bookings;
CREATE POLICY tenant_isolation ON fleet_vehicle_bookings
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS fleet_vehicle_handovers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  vehicle_id uuid NOT NULL REFERENCES fleet_vehicles(id) ON DELETE CASCADE,
  employee_id uuid REFERENCES employees(id) ON DELETE SET NULL,
  handover_type text NOT NULL CHECK (handover_type IN ('handover','return')),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  mileage integer,
  fuel_level numeric,
  condition_note text,
  damage_note text,
  confirmed_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE fleet_vehicle_handovers ENABLE ROW LEVEL SECURITY;
ALTER TABLE fleet_vehicle_handovers FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON fleet_vehicle_handovers;
CREATE POLICY tenant_isolation ON fleet_vehicle_handovers
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS fleet_vehicle_maintenance (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  vehicle_id uuid NOT NULL REFERENCES fleet_vehicles(id) ON DELETE CASCADE,
  maintenance_type text NOT NULL,
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','ordered','in_progress','waiting_parts','completed','cancelled')),
  planned_at timestamptz,
  completed_at timestamptz,
  mileage integer,
  cost numeric,
  workshop text,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE fleet_vehicle_maintenance ENABLE ROW LEVEL SECURITY;
ALTER TABLE fleet_vehicle_maintenance FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON fleet_vehicle_maintenance;
CREATE POLICY tenant_isolation ON fleet_vehicle_maintenance
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS fleet_vehicle_inspections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  vehicle_id uuid NOT NULL REFERENCES fleet_vehicles(id) ON DELETE CASCADE,
  inspection_type text NOT NULL,
  due_at date NOT NULL,
  completed_at date,
  result text CHECK (result IN ('passed','failed','pending')),
  evidence_reference text,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE fleet_vehicle_inspections ENABLE ROW LEVEL SECURITY;
ALTER TABLE fleet_vehicle_inspections FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON fleet_vehicle_inspections;
CREATE POLICY tenant_isolation ON fleet_vehicle_inspections
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS fleet_vehicle_defects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  vehicle_id uuid NOT NULL REFERENCES fleet_vehicles(id) ON DELETE CASCADE,
  defect_type text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('low','medium','high','critical')),
  description text NOT NULL,
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','review','repair_required','repair_ordered','in_repair','resolved','closed')),
  safety_relevant boolean NOT NULL DEFAULT false,
  reported_by uuid REFERENCES users(id) ON DELETE SET NULL,
  reported_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
ALTER TABLE fleet_vehicle_defects ENABLE ROW LEVEL SECURITY;
ALTER TABLE fleet_vehicle_defects FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON fleet_vehicle_defects;
CREATE POLICY tenant_isolation ON fleet_vehicle_defects
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS fleet_equipment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  inventory_number text NOT NULL,
  name text NOT NULL,
  category text NOT NULL,
  manufacturer text,
  model text,
  serial_number text,
  status text NOT NULL DEFAULT 'available' CHECK (status IN ('available','assigned','reserved','inspection','repair','defective','locked','retired')),
  location text,
  responsible_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  site_id uuid REFERENCES sites(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, inventory_number)
);
ALTER TABLE fleet_equipment ENABLE ROW LEVEL SECURITY;
ALTER TABLE fleet_equipment FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON fleet_equipment;
CREATE POLICY tenant_isolation ON fleet_equipment
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS fleet_equipment_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  equipment_id uuid NOT NULL REFERENCES fleet_equipment(id) ON DELETE CASCADE,
  employee_id uuid REFERENCES employees(id) ON DELETE SET NULL,
  site_id uuid REFERENCES sites(id) ON DELETE SET NULL,
  starts_at timestamptz NOT NULL DEFAULT now(),
  ends_at timestamptz,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','completed','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE fleet_equipment_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE fleet_equipment_assignments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON fleet_equipment_assignments;
CREATE POLICY tenant_isolation ON fleet_equipment_assignments
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

INSERT INTO permissions(key,description) VALUES
 ('fleet:read','Fuhrpark und Einsatzmittel ansehen'),
 ('fleet:write','Fuhrpark und Einsatzmittel bearbeiten'),
 ('fleet:assign','Fahrzeuge und Einsatzmittel zuweisen'),
 ('fleet:maintenance','Wartungen und Prüfungen verwalten')
ON CONFLICT (key) DO NOTHING;
INSERT INTO role_permissions(role,permission_id)
SELECT 'admin', p.id FROM permissions p WHERE p.key LIKE 'fleet:%'
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role,permission_id)
SELECT 'superadmin', p.id FROM permissions p WHERE p.key LIKE 'fleet:%'
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role,permission_id)
SELECT 'operator', p.id FROM permissions p WHERE p.key IN ('fleet:read','fleet:write','fleet:assign')
ON CONFLICT DO NOTHING;

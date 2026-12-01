CREATE TABLE IF NOT EXISTS comm_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  title text NOT NULL,
  description text,
  task_type text NOT NULL DEFAULT 'follow_up',
  source_type text,
  source_id uuid,
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('info','normal','important','urgent','critical')),
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','assigned','accepted','in_progress','waiting','blocked','completed','cancelled','reopened')),
  owner_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  team_name text,
  site_id uuid REFERENCES sites(id) ON DELETE SET NULL,
  due_at timestamptz,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
ALTER TABLE comm_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE comm_tasks FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON comm_tasks;
CREATE POLICY tenant_isolation ON comm_tasks
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE INDEX IF NOT EXISTS comm_tasks_owner_idx ON comm_tasks(tenant_id,owner_user_id,status,due_at);

CREATE TABLE IF NOT EXISTS comm_task_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  task_id uuid NOT NULL REFERENCES comm_tasks(id) ON DELETE CASCADE,
  from_status text,
  to_status text NOT NULL,
  actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE comm_task_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE comm_task_history FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON comm_task_history;
CREATE POLICY tenant_isolation ON comm_task_history
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS comm_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  sender_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  subject text,
  body text NOT NULL,
  visibility text NOT NULL DEFAULT 'internal' CHECK (visibility IN ('internal','external')),
  source_type text,
  source_id uuid,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE comm_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE comm_messages FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON comm_messages;
CREATE POLICY tenant_isolation ON comm_messages
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE INDEX IF NOT EXISTS comm_messages_recipient_idx ON comm_messages(tenant_id,recipient_user_id,read_at,created_at DESC);

CREATE TABLE IF NOT EXISTS comm_announcements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  title text NOT NULL,
  body text NOT NULL,
  target_scope text NOT NULL DEFAULT 'all',
  priority text NOT NULL DEFAULT 'normal',
  published_by uuid REFERENCES users(id) ON DELETE SET NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  requires_acknowledgment boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE comm_announcements ENABLE ROW LEVEL SECURITY;
ALTER TABLE comm_announcements FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON comm_announcements;
CREATE POLICY tenant_isolation ON comm_announcements
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS comm_escalations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  source_type text NOT NULL,
  source_id uuid NOT NULL,
  level integer NOT NULL,
  assigned_to uuid REFERENCES users(id) ON DELETE SET NULL,
  reason text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','acknowledged','resolved')),
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
ALTER TABLE comm_escalations ENABLE ROW LEVEL SECURITY;
ALTER TABLE comm_escalations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON comm_escalations;
CREATE POLICY tenant_isolation ON comm_escalations
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS comm_notification_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  event_type text NOT NULL,
  target_scope text NOT NULL DEFAULT 'role',
  target_value text,
  channel text NOT NULL DEFAULT 'in_app' CHECK (channel IN ('in_app','email')),
  priority text NOT NULL DEFAULT 'normal',
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE comm_notification_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE comm_notification_rules FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON comm_notification_rules;
CREATE POLICY tenant_isolation ON comm_notification_rules
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

INSERT INTO permissions(key,description) VALUES
 ('communication:read','Kommunikation und Aufgaben ansehen'),
 ('communication:write','Nachrichten und Aufgaben bearbeiten'),
 ('communication:manage','Kommunikationsregeln verwalten')
ON CONFLICT (key) DO NOTHING;
INSERT INTO role_permissions(role,permission_id)
SELECT 'admin', p.id FROM permissions p WHERE p.key LIKE 'communication:%'
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role,permission_id)
SELECT 'reporting_manager', p.id FROM permissions p WHERE p.key IN ('communication:read','communication:write')
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role,permission_id)
SELECT 'superadmin', p.id FROM permissions p WHERE p.key LIKE 'communication:%'
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role,permission_id)
SELECT 'operator', p.id FROM permissions p WHERE p.key IN ('communication:read','communication:write')
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role,permission_id)
SELECT 'viewer', p.id FROM permissions p WHERE p.key IN ('communication:read')
ON CONFLICT DO NOTHING;

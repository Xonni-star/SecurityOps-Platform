-- Additive P6 customer portal tables.
CREATE TABLE IF NOT EXISTS customer_portal_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  site_id uuid,
  created_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title text NOT NULL,
  description text NOT NULL,
  category text NOT NULL DEFAULT 'general',
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','received','review','in_progress','waiting_customer','completed','closed')),
  assigned_to_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz
);
ALTER TABLE customer_portal_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_portal_tickets FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON customer_portal_tickets;
CREATE POLICY tenant_isolation ON customer_portal_tickets
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE INDEX IF NOT EXISTS customer_portal_tickets_customer_idx ON customer_portal_tickets(tenant_id,customer_id,created_at DESC);
CREATE INDEX IF NOT EXISTS customer_portal_tickets_status_idx ON customer_portal_tickets(tenant_id,status,updated_at DESC);

CREATE TABLE IF NOT EXISTS customer_portal_ticket_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  ticket_id uuid NOT NULL REFERENCES customer_portal_tickets(id) ON DELETE CASCADE,
  sender_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body text NOT NULL,
  is_internal boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE customer_portal_ticket_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_portal_ticket_messages FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON customer_portal_ticket_messages;
CREATE POLICY tenant_isolation ON customer_portal_ticket_messages
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE INDEX IF NOT EXISTS customer_portal_ticket_messages_ticket_idx ON customer_portal_ticket_messages(tenant_id,ticket_id,created_at);

CREATE TABLE IF NOT EXISTS customer_portal_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE customer_portal_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_portal_invitations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON customer_portal_invitations;
CREATE POLICY tenant_isolation ON customer_portal_invitations
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS customer_portal_publications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  resource_type text NOT NULL CHECK (resource_type IN ('document','incident','measure')),
  resource_id uuid NOT NULL,
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  site_id uuid,
  published_by uuid REFERENCES users(id) ON DELETE SET NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  customer_title text,
  customer_summary text,
  UNIQUE (tenant_id, resource_type, resource_id, customer_id)
);
ALTER TABLE customer_portal_publications ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_portal_publications FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON customer_portal_publications;
CREATE POLICY tenant_isolation ON customer_portal_publications
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE INDEX IF NOT EXISTS customer_portal_publications_customer_idx ON customer_portal_publications(tenant_id,customer_id,resource_type,published_at DESC);

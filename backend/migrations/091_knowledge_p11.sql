CREATE TABLE IF NOT EXISTS knowledge_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  dms_document_id uuid REFERENCES dms_documents(id) ON DELETE SET NULL,
  document_number text NOT NULL,
  title text NOT NULL,
  description text,
  category text NOT NULL,
  document_type text NOT NULL DEFAULT 'instruction',
  department text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','review','approval_pending','approved','published','superseded','withdrawn','archived')),
  confidentiality text NOT NULL DEFAULT 'internal' CHECK (confidentiality IN ('public','internal','confidential','restricted')),
  valid_from date,
  valid_until date,
  review_interval_days integer,
  next_review_at date,
  published_version_id uuid,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, document_number)
);
ALTER TABLE knowledge_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE knowledge_documents FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON knowledge_documents;
CREATE POLICY tenant_isolation ON knowledge_documents
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS knowledge_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  document_id uuid NOT NULL REFERENCES knowledge_documents(id) ON DELETE CASCADE,
  version_no integer NOT NULL,
  change_summary text,
  file_reference text,
  checksum text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','published','superseded','withdrawn')),
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, document_id, version_no)
);
ALTER TABLE knowledge_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE knowledge_versions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON knowledge_versions;
CREATE POLICY tenant_isolation ON knowledge_versions
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS knowledge_publications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  document_id uuid NOT NULL REFERENCES knowledge_documents(id) ON DELETE CASCADE,
  version_id uuid NOT NULL REFERENCES knowledge_versions(id) ON DELETE CASCADE,
  published_by uuid REFERENCES users(id) ON DELETE SET NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  withdrawn_at timestamptz,
  requires_acknowledgment boolean NOT NULL DEFAULT true,
  acknowledgment_due_days integer NOT NULL DEFAULT 14,
  target_scope text NOT NULL DEFAULT 'all'
);
ALTER TABLE knowledge_publications ENABLE ROW LEVEL SECURITY;
ALTER TABLE knowledge_publications FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON knowledge_publications;
CREATE POLICY tenant_isolation ON knowledge_publications
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS knowledge_acknowledgments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  publication_id uuid NOT NULL REFERENCES knowledge_publications(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version_id uuid NOT NULL REFERENCES knowledge_versions(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'assigned' CHECK (status IN ('assigned','opened','acknowledged','overdue','escalated','not_required')),
  assigned_at timestamptz NOT NULL DEFAULT now(),
  opened_at timestamptz,
  acknowledged_at timestamptz,
  due_at timestamptz NOT NULL,
  comment text,
  UNIQUE (tenant_id, publication_id, user_id)
);
ALTER TABLE knowledge_acknowledgments ENABLE ROW LEVEL SECURITY;
ALTER TABLE knowledge_acknowledgments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON knowledge_acknowledgments;
CREATE POLICY tenant_isolation ON knowledge_acknowledgments
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE INDEX IF NOT EXISTS knowledge_acknowledgments_user_idx ON knowledge_acknowledgments(tenant_id,user_id,status,due_at);

CREATE TABLE IF NOT EXISTS knowledge_articles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  title text NOT NULL,
  summary text,
  content text NOT NULL,
  category text NOT NULL,
  tags text[] NOT NULL DEFAULT '{}'::text[],
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','archived')),
  author_id uuid REFERENCES users(id) ON DELETE SET NULL,
  responsible_id uuid REFERENCES users(id) ON DELETE SET NULL,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE knowledge_articles ENABLE ROW LEVEL SECURITY;
ALTER TABLE knowledge_articles FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON knowledge_articles;
CREATE POLICY tenant_isolation ON knowledge_articles
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

INSERT INTO permissions(key,description) VALUES
 ('knowledge:read','Wissens- und Dokumentenmanagement ansehen'),
 ('knowledge:write','Wissensdokumente bearbeiten'),
 ('knowledge:publish','Wissensdokumente veröffentlichen'),
 ('knowledge:acknowledge','Kenntnisnahmen bestätigen')
ON CONFLICT (key) DO NOTHING;
INSERT INTO role_permissions(role,permission_id)
SELECT 'admin', p.id FROM permissions p WHERE p.key LIKE 'knowledge:%'
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role,permission_id)
SELECT 'reporting_manager', p.id FROM permissions p WHERE p.key IN ('knowledge:read','knowledge:publish')
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role,permission_id)
SELECT 'superadmin', p.id FROM permissions p WHERE p.key LIKE 'knowledge:%'
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role,permission_id)
SELECT 'operator', p.id FROM permissions p WHERE p.key IN ('knowledge:read','knowledge:acknowledge')
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role,permission_id)
SELECT 'viewer', p.id FROM permissions p WHERE p.key IN ('knowledge:read','knowledge:acknowledge')
ON CONFLICT DO NOTHING;

-- Wachbuch-Professionalisierung: additiv, ohne Änderung angewendeter Migrationen.
-- Bestehende Einträge, Revisionen, Hashes, Rollen und Append-only-Trigger bleiben unverändert.
-- Neue Objekte verwenden durchgängig Mandanten-FKs mit expliziter ON DELETE SET NULL-Spaltenliste
-- und erzwungene RLS nach dem bestehenden Projektvertrag.

-- ---------------------------------------------------------------------------
-- 1) Fachrolle Objektleitung mit objektbezogenem Wachbuchzugriff
-- ---------------------------------------------------------------------------
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
  CHECK (role IN ('admin','operator','viewer','superadmin','customer_portal_user','reporting_manager','watchbook_object_lead'));
ALTER TABLE role_permissions DROP CONSTRAINT IF EXISTS role_permissions_role_check;
ALTER TABLE role_permissions ADD CONSTRAINT role_permissions_role_check
  CHECK (role IN ('admin','operator','viewer','superadmin','customer_portal_user','reporting_manager','watchbook_object_lead'));

INSERT INTO permissions (id,key,description)
VALUES
  ('00000000-0000-4000-8000-00000000092a','watchbook:attach:read','Wachbuch-Anhangverknüpfungen lesen'),
  ('00000000-0000-4000-8000-00000000092b','watchbook:attach:write','Wachbuch-Anhangverknüpfungen herstellen'),
  ('00000000-0000-4000-8000-00000000092c','watchbook:link:read','Wachbuch-Verknüpfungen zu Maßnahmen und Übergaben lesen')
ON CONFLICT (id) DO UPDATE SET key=EXCLUDED.key,description=EXCLUDED.description,updated_at=now();

-- Administratoren und Operatoren behalten ihre tenantweiten Rechte; die neue
-- Objektleitungsrolle erhält ausschließlich site-scoped Wachbuchrechte.
INSERT INTO role_permissions (role,permission_id,scope)
SELECT r.role,p.id,r.scope FROM permissions p
CROSS JOIN (VALUES ('admin','tenant'),('operator','tenant'),('superadmin','system')) AS r(role,scope)
WHERE p.key IN ('watchbook:attach:read','watchbook:attach:write','watchbook:link:read')
ON CONFLICT (role,permission_id) DO NOTHING;
INSERT INTO role_permissions (role,permission_id,scope)
SELECT 'watchbook_object_lead',p.id,'site' FROM permissions p
WHERE p.key IN (
  'watchbook:read','watchbook:write','watchbook:correct','watchbook:attach:read',
  'watchbook:attach:write','watchbook:link:read','operations_measures:read',
  'operations_measures:write','handover:read','sites:read'
)
ON CONFLICT (role,permission_id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2) Weitere präzise Felder in Revisionen (bestandsverträglich nullable)
-- ---------------------------------------------------------------------------
ALTER TABLE watchbook_revisions ADD COLUMN IF NOT EXISTS subject text;
ALTER TABLE watchbook_revisions ADD COLUMN IF NOT EXISTS revision_reason text;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='watchbook_revisions_subject_check') THEN
    ALTER TABLE watchbook_revisions ADD CONSTRAINT watchbook_revisions_subject_check
      CHECK (subject IS NULL OR length(btrim(subject)) BETWEEN 1 AND 200);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='watchbook_revisions_reason_check') THEN
    ALTER TABLE watchbook_revisions ADD CONSTRAINT watchbook_revisions_reason_check
      CHECK (revision_reason IS NULL OR length(btrim(revision_reason)) BETWEEN 1 AND 2000);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='watchbook_revisions_hash_version_check') THEN
    ALTER TABLE watchbook_revisions ADD CONSTRAINT watchbook_revisions_hash_version_check
      CHECK (hash_algorithm_version IS NULL OR hash_algorithm_version IN ('sha256-v1','sha256-v2'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='watchbook_revisions_hmac_version_check') THEN
    ALTER TABLE watchbook_revisions ADD CONSTRAINT watchbook_revisions_hmac_version_check
      CHECK (hmac_version IS NULL OR hmac_version IN ('hmac-sha256-v1','hmac-sha256-v2'));
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 3) Wachbuch-Maßnahmen nutzen das bestehende operations_measures-Modell.
--    'watchbook' wird als Modul und Herkunft zugelassen; es entsteht kein
--    zweites Maßnahmenmodell und keine doppelte Stammdatenhaltung.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname='operations_measures_module_check') THEN
    ALTER TABLE operations_measures DROP CONSTRAINT operations_measures_module_check;
  END IF;
  ALTER TABLE operations_measures ADD CONSTRAINT operations_measures_module_check
    CHECK (module IN (
      'leitstelle','einsatz','schicht','objekt','mitarbeiter','qualifikation',
      'dokument','nfc','schluessel','kunde','system','watchbook'));
END $$;

-- ---------------------------------------------------------------------------
-- 4) Anhänge als DMS-Links (keine Bytes in Wachbuchtabellen)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS watchbook_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  entry_id uuid NOT NULL,
  document_id uuid NOT NULL,
  linked_by uuid,
  category text NOT NULL DEFAULT 'attachment',
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,entry_id,document_id,category),
  CONSTRAINT watchbook_documents_category_check
    CHECK (category IN ('attachment','photo','report','evidence')),
  CONSTRAINT watchbook_documents_tenant_entry_fk
    FOREIGN KEY (tenant_id,entry_id) REFERENCES watchbook_entries(tenant_id,id) ON DELETE CASCADE,
  CONSTRAINT watchbook_documents_tenant_document_fk
    FOREIGN KEY (tenant_id,document_id) REFERENCES dms_documents(tenant_id,id) ON DELETE CASCADE,
  CONSTRAINT watchbook_documents_tenant_linked_by_fk
    FOREIGN KEY (tenant_id,linked_by) REFERENCES users(tenant_id,id) ON DELETE SET NULL (linked_by)
);
CREATE INDEX IF NOT EXISTS watchbook_documents_entry_idx
  ON watchbook_documents(tenant_id,entry_id,category,created_at DESC);
CREATE INDEX IF NOT EXISTS watchbook_documents_document_idx
  ON watchbook_documents(tenant_id,document_id);
ALTER TABLE watchbook_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE watchbook_documents FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON watchbook_documents;
CREATE POLICY tenant_isolation ON watchbook_documents
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ---------------------------------------------------------------------------
-- 5) Verknüpfung zu bestehenden Schichtübergaben ohne zweite Übergabeverwaltung
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS watchbook_handover_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  entry_id uuid NOT NULL,
  handover_id uuid NOT NULL,
  linked_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,entry_id,handover_id),
  CONSTRAINT watchbook_handover_links_tenant_entry_fk
    FOREIGN KEY (tenant_id,entry_id) REFERENCES watchbook_entries(tenant_id,id) ON DELETE CASCADE,
  CONSTRAINT watchbook_handover_links_tenant_handover_fk
    FOREIGN KEY (tenant_id,handover_id) REFERENCES handover_records(tenant_id,id) ON DELETE CASCADE,
  CONSTRAINT watchbook_handover_links_tenant_linked_by_fk
    FOREIGN KEY (tenant_id,linked_by) REFERENCES users(tenant_id,id) ON DELETE SET NULL (linked_by)
);
CREATE INDEX IF NOT EXISTS watchbook_handover_links_entry_idx
  ON watchbook_handover_links(tenant_id,entry_id,created_at DESC);
CREATE INDEX IF NOT EXISTS watchbook_handover_links_handover_idx
  ON watchbook_handover_links(tenant_id,handover_id);
ALTER TABLE watchbook_handover_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE watchbook_handover_links FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON watchbook_handover_links;
CREATE POLICY tenant_isolation ON watchbook_handover_links
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ---------------------------------------------------------------------------
-- 6) Indizes für Suche, Filter, Audit und Kennzahlen
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS watchbook_entries_berlin_date_idx
  ON watchbook_entries (tenant_id,((created_at AT TIME ZONE 'Europe/Berlin')::date) DESC,created_at DESC);
CREATE INDEX IF NOT EXISTS watchbook_entries_site_created_idx
  ON watchbook_entries (tenant_id,site_id,created_at DESC);
CREATE INDEX IF NOT EXISTS watchbook_revisions_lookup_idx
  ON watchbook_revisions (tenant_id,category_id,priority_id,status,revision_no DESC);
CREATE INDEX IF NOT EXISTS audit_events_watchbook_lookup_idx
  ON audit_events (tenant_id,entity_type,entity_id,event_type,created_at DESC);
CREATE INDEX IF NOT EXISTS operations_measures_watchbook_source_idx
  ON operations_measures (tenant_id,source_type,source_id,status,due_at)
  WHERE source_type='watchbook';

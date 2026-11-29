-- Kundenberichte: Enterprise-Professionalisierung.
--
-- Additiv und rückwärtskompatibel: bestehende Spalten, Snapshots und Rollen
-- bleiben unverändert. Neue Felder ergänzen die Revisionsfähigkeit und die
-- erweiterte Integritätsprüfung; vorhandene Datensätze behalten Version 1.
-- Es entsteht keine zweite Datenbank und keine Reporting-Parallelstruktur.

ALTER TABLE customer_report_releases
  ADD COLUMN IF NOT EXISTS fingerprint_version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS export_version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS snapshot_at timestamptz,
  ADD COLUMN IF NOT EXISTS data_version text,
  ADD COLUMN IF NOT EXISTS comparison jsonb,
  ADD COLUMN IF NOT EXISTS submitted_by uuid,
  ADD COLUMN IF NOT EXISTS reviewed_by uuid,
  ADD COLUMN IF NOT EXISTS review_note text,
  ADD COLUMN IF NOT EXISTS approval_note text;

-- Vier-Augen-Prinzip zusätzlich auf Datenbankebene. NOT VALID erhalten
-- vorhandene historische Datensätze, während alle neuen Schreibzugriffe
-- geprüft werden.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'customer_report_releases_four_eyes_check') THEN
    ALTER TABLE customer_report_releases
      ADD CONSTRAINT customer_report_releases_four_eyes_check
      CHECK (status <> 'approved' OR approved_by IS DISTINCT FROM created_by) NOT VALID;
  END IF;
END $$;

-- Unveränderliche, fortlaufende Statushistorie je Freigabe.
CREATE TABLE IF NOT EXISTS customer_report_status_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  release_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  from_status text,
  to_status text NOT NULL CHECK (to_status IN ('draft','in_review','approved','rejected','revoked')),
  actor_id uuid,
  reason text,
  note text,
  fingerprint text NOT NULL CHECK (length(fingerprint) = 64),
  snapshot_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, release_id, version),
  FOREIGN KEY (tenant_id, release_id) REFERENCES customer_report_releases(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, actor_id) REFERENCES users(tenant_id, id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS customer_report_status_history_release_idx
  ON customer_report_status_history(tenant_id, release_id, version DESC);

ALTER TABLE customer_report_status_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_report_status_history FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON customer_report_status_history;
CREATE POLICY tenant_isolation ON customer_report_status_history
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Serverseitig verifizierte Kundenidentität für externe Portalbenutzer.
-- Die Zuordnung stammt ausschließlich aus der Datenbank, niemals aus einem
-- Request-Parameter. Ein deaktiviertes Kundenkonto sperrt den Zugriff.
CREATE TABLE IF NOT EXISTS customer_portal_access (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  allowed_site_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, user_id, customer_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers(tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS customer_portal_access_user_idx
  ON customer_portal_access(tenant_id, user_id, status);
CREATE INDEX IF NOT EXISTS customer_portal_access_customer_idx
  ON customer_portal_access(tenant_id, customer_id, status);

ALTER TABLE customer_portal_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_portal_access FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON customer_portal_access;
CREATE POLICY tenant_isolation ON customer_portal_access
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Externe Portalrolle besitzt ausschließlich die Portal-Lese berechtigung.
-- Sie gewährt weder interne Berichtsrechte noch Exportrechte.
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
  CHECK (role IN ('admin','operator','viewer','superadmin','customer_portal_user','reporting_manager'));
ALTER TABLE role_permissions DROP CONSTRAINT IF EXISTS role_permissions_role_check;
ALTER TABLE role_permissions ADD CONSTRAINT role_permissions_role_check
  CHECK (role IN ('admin','operator','viewer','superadmin','customer_portal_user','reporting_manager'));

INSERT INTO role_permissions(role, permission_id, scope)
  SELECT 'customer_portal_user', id, 'tenant' FROM permissions
  WHERE key = 'customer_portal:read'
  ON CONFLICT (role, permission_id) DO UPDATE SET scope='tenant';

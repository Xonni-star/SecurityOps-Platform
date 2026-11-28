-- DMS-Ausbaustufe 2: Fristen-, Aufgaben-, Qualitäts-, Berichts- und
-- Aufbewahrungsarbeitsbereiche. Alle Änderungen sind additiv; bestehende
-- Dokumente, Fassungen, Rollen und Freigaben bleiben unverändert. Neue
-- Entitäten nutzen dieselbe Mandantentrennung/RLS wie der bestehende DMS.

-- ---------------------------------------------------------------------------
-- 1) Gemeinsame Statusdomäne direkt an der Akte
-- ---------------------------------------------------------------------------
ALTER TABLE dms_documents
  ADD COLUMN IF NOT EXISTS deputy_employee_id uuid,
  ADD COLUMN IF NOT EXISTS next_action text,
  ADD COLUMN IF NOT EXISTS next_review_on date,
  ADD COLUMN IF NOT EXISTS archived_at timestamptz,
  ADD COLUMN IF NOT EXISTS legal_hold boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS deletion_hold boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS escalation_status text NOT NULL DEFAULT 'none';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='dms_documents_deputy_employee_fk') THEN
    ALTER TABLE dms_documents ADD CONSTRAINT dms_documents_deputy_employee_fk
      FOREIGN KEY (tenant_id, deputy_employee_id) REFERENCES employees(tenant_id,id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='dms_documents_next_action_check') THEN
    ALTER TABLE dms_documents ADD CONSTRAINT dms_documents_next_action_check
      CHECK (next_action IS NULL OR length(btrim(next_action)) BETWEEN 1 AND 1000);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='dms_documents_escalation_status_check') THEN
    ALTER TABLE dms_documents ADD CONSTRAINT dms_documents_escalation_status_check
      CHECK (escalation_status IN ('none','reminded','escalated','acknowledged','resolved'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS dms_documents_stage2_responsible_idx
  ON dms_documents(tenant_id,responsible_employee_id,created_at DESC) WHERE document_status='active';
CREATE INDEX IF NOT EXISTS dms_documents_stage2_review_idx
  ON dms_documents(tenant_id,next_review_on,review_on) WHERE document_status='active';
CREATE INDEX IF NOT EXISTS dms_documents_stage2_escalation_idx
  ON dms_documents(tenant_id,escalation_status,next_review_on);
CREATE INDEX IF NOT EXISTS dms_documents_stage2_type_idx
  ON dms_documents(tenant_id,document_type,created_at DESC);
CREATE INDEX IF NOT EXISTS dms_documents_stage2_number_idx
  ON dms_documents(tenant_id,document_number);
CREATE INDEX IF NOT EXISTS dms_documents_stage2_updated_idx
  ON dms_documents(tenant_id,updated_at DESC);
-- Sortierte Seite ohne Full-Scan: WHERE tenant_id + document_status und
-- ORDER BY created_at DESC,id DESC werden durch denselben Index bedient.
CREATE INDEX IF NOT EXISTS dms_documents_stage2_page_idx
  ON dms_documents(tenant_id,created_at DESC,id DESC)
  WHERE document_status='active';

-- Trigram-Indizes für die bestehende ILIKE-Suche. Sie ersetzen keine
-- Berechtigung, verhindern aber vollständige Scans bei Trefferabfragen.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX IF NOT EXISTS dms_documents_stage2_title_trgm_idx
  ON dms_documents USING gin (title gin_trgm_ops);
CREATE INDEX IF NOT EXISTS dms_documents_stage2_number_trgm_idx
  ON dms_documents USING gin (document_number gin_trgm_ops) WHERE document_number IS NOT NULL;
CREATE INDEX IF NOT EXISTS dms_versions_stage2_filename_trgm_idx
  ON dms_versions USING gin (original_filename gin_trgm_ops) WHERE original_filename IS NOT NULL;
CREATE INDEX IF NOT EXISTS dms_versions_stage2_available_idx
  ON dms_versions(tenant_id,document_id,version_no DESC) WHERE lifecycle_state='available';

-- ---------------------------------------------------------------------------
-- 2) Fristenhistorie: alter/neuer Termin, Grund, Person, Bearbeitungsstatus
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS dms_deadline_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  document_id uuid NOT NULL,
  field text NOT NULL CHECK (field IN ('valid_until','review_on','next_review_on')),
  old_due_date date,
  new_due_date date,
  actor_user_id uuid,
  reason text NOT NULL,
  processing_status text NOT NULL DEFAULT 'open'
    CHECK (processing_status IN ('open','in_progress','done')),
  next_action text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  FOREIGN KEY (tenant_id,document_id) REFERENCES dms_documents(tenant_id,id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,actor_user_id) REFERENCES users(tenant_id,id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS dms_deadline_history_document_idx
  ON dms_deadline_history(tenant_id,document_id,created_at DESC);
CREATE INDEX IF NOT EXISTS dms_deadline_history_processing_idx
  ON dms_deadline_history(tenant_id,processing_status,created_at DESC);
ALTER TABLE dms_deadline_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE dms_deadline_history FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON dms_deadline_history;
CREATE POLICY tenant_isolation ON dms_deadline_history
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ---------------------------------------------------------------------------
-- 3) DMS-Aufgaben nutzen die vorhandene operative Maßnahmen-Infrastruktur
-- ---------------------------------------------------------------------------
ALTER TABLE operations_measures
  ADD COLUMN IF NOT EXISTS document_id uuid,
  ADD COLUMN IF NOT EXISTS affected_employee_ids uuid[],
  ADD COLUMN IF NOT EXISTS completion_comment text;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname='operations_measures_status_check') THEN
    ALTER TABLE operations_measures DROP CONSTRAINT operations_measures_status_check;
  END IF;
  ALTER TABLE operations_measures ADD CONSTRAINT operations_measures_status_check
    CHECK (status IN ('open','in_progress','on_hold','waiting_document','waiting_approval','done','cancelled'));
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='operations_measures_tenant_document_fk') THEN
    ALTER TABLE operations_measures ADD CONSTRAINT operations_measures_tenant_document_fk
      FOREIGN KEY (tenant_id,document_id) REFERENCES dms_documents(tenant_id,id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS operations_measures_stage2_document_idx
  ON operations_measures(tenant_id,document_id,status,due_at);
CREATE INDEX IF NOT EXISTS operations_measures_stage2_assigned_idx
  ON operations_measures(tenant_id,assigned_employee_id,status,due_at);
CREATE INDEX IF NOT EXISTS operations_measures_stage2_affected_idx
  ON operations_measures USING gin (affected_employee_ids) WHERE affected_employee_ids IS NOT NULL;

CREATE TABLE IF NOT EXISTS operations_measure_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  measure_id uuid NOT NULL,
  event_type text NOT NULL,
  from_status text,
  to_status text,
  actor_user_id uuid,
  comment text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  FOREIGN KEY (tenant_id,measure_id) REFERENCES operations_measures(tenant_id,id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,actor_user_id) REFERENCES users(tenant_id,id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS operations_measure_history_measure_idx
  ON operations_measure_history(tenant_id,measure_id,created_at DESC);
ALTER TABLE operations_measure_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE operations_measure_history FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON operations_measure_history;
CREATE POLICY tenant_isolation ON operations_measure_history
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ---------------------------------------------------------------------------
-- 4) Erinnerungsstufen, Zustellstatus und Eskalationsnachweis
-- ---------------------------------------------------------------------------
ALTER TABLE dms_reminder_state
  ADD COLUMN IF NOT EXISTS stage integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS delivery_status text NOT NULL DEFAULT 'queued',
  ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_error text,
  ADD COLUMN IF NOT EXISTS delivered_at timestamptz,
  ADD COLUMN IF NOT EXISTS acknowledged_at timestamptz,
  ADD COLUMN IF NOT EXISTS next_action text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='dms_reminder_state_delivery_check') THEN
    ALTER TABLE dms_reminder_state ADD CONSTRAINT dms_reminder_state_delivery_check
      CHECK (delivery_status IN ('queued','processing','delivered','failed'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS dms_reminder_state_stage_idx
  ON dms_reminder_state(tenant_id,kind,stage,due_date);
CREATE INDEX IF NOT EXISTS dms_reminder_state_event_type_idx
  ON dms_reminder_state(tenant_id,event_type,created_at DESC);

ALTER TABLE escalation_log ADD COLUMN IF NOT EXISTS document_id uuid;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='escalation_log_tenant_document_fk') THEN
    ALTER TABLE escalation_log ADD CONSTRAINT escalation_log_tenant_document_fk
      FOREIGN KEY (tenant_id,document_id) REFERENCES dms_documents(tenant_id,id) ON DELETE CASCADE;
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS escalation_log_stage2_document_idx
  ON escalation_log(tenant_id,document_id,created_at DESC) WHERE document_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS notification_deliveries_stage2_due_idx
  ON notification_deliveries(tenant_id,status,next_attempt_at,created_at);
CREATE INDEX IF NOT EXISTS audit_events_stage2_dms_idx
  ON audit_events(tenant_id,event_type,created_at DESC) WHERE event_type LIKE 'dms.%';
CREATE INDEX IF NOT EXISTS audit_events_stage2_document_idx
  ON audit_events(tenant_id,entity_id,created_at DESC) WHERE entity_type='dms_document';
CREATE INDEX IF NOT EXISTS audit_events_stage2_document_details_idx
  ON audit_events(tenant_id,(details->>'document_id'),created_at DESC);

-- ---------------------------------------------------------------------------
-- 5) Aufbewahrung: Richtlinien je Art und Freigabeprozess für Löschvorschläge
-- ---------------------------------------------------------------------------
ALTER TABLE dms_retention_policies
  ADD COLUMN IF NOT EXISTS document_type text,
  ADD COLUMN IF NOT EXISTS start_basis text NOT NULL DEFAULT 'version_created',
  ADD COLUMN IF NOT EXISTS legal_hold boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS deletion_hold boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS responsible_employee_id uuid;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='dms_retention_policies_start_check') THEN
    ALTER TABLE dms_retention_policies ADD CONSTRAINT dms_retention_policies_start_check
      CHECK (start_basis IN ('version_created','valid_until','review_on'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='dms_retention_policies_responsible_fk') THEN
    ALTER TABLE dms_retention_policies ADD CONSTRAINT dms_retention_policies_responsible_fk
      FOREIGN KEY (tenant_id,responsible_employee_id) REFERENCES employees(tenant_id,id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS dms_deletion_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  document_id uuid NOT NULL,
  version_id uuid,
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'proposed'
    CHECK (status IN ('proposed','approved','rejected','executed','cancelled')),
  requested_by uuid,
  reviewed_by uuid,
  reviewed_at timestamptz,
  legal_hold boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  FOREIGN KEY (tenant_id,document_id) REFERENCES dms_documents(tenant_id,id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,version_id) REFERENCES dms_versions(tenant_id,id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,requested_by) REFERENCES users(tenant_id,id) ON DELETE SET NULL,
  FOREIGN KEY (tenant_id,reviewed_by) REFERENCES users(tenant_id,id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS dms_deletion_requests_status_idx
  ON dms_deletion_requests(tenant_id,status,created_at DESC);
-- Idempotenz des Aufbewahrungslaufs: pro Version und Mandant darf es nur
-- einen offenen oder bereits entschiedenen Löschvorschlag geben.
CREATE UNIQUE INDEX IF NOT EXISTS dms_deletion_requests_tenant_version_uq
  ON dms_deletion_requests(tenant_id,version_id) WHERE version_id IS NOT NULL;
ALTER TABLE dms_deletion_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE dms_deletion_requests FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON dms_deletion_requests;
CREATE POLICY tenant_isolation ON dms_deletion_requests
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

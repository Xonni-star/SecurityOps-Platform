-- P5: Integriertes Kundenberichts- und Reporting-Center.
--
-- Ausschließlich additiv. Bestehende Snapshots, Statuswerte, Rechte und
-- Routen bleiben erhalten. Neue Tabellen sind mandantengetrennt und mit
-- FORCE ROW LEVEL SECURITY geschützt. Es entsteht keine zweite Datei- oder
-- Versandinfrastruktur: PDFs werden im vorhandenen DMS abgelegt, E-Mails
-- nutzen den vorhandenen SMTP-Versand.

-- ---------------------------------------------------------------------------
-- 1) Kundenindividuelle Berichtsvorlagen
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.customer_report_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  customer_id uuid,
  name text NOT NULL,
  report_type text NOT NULL DEFAULT 'daily',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  is_default boolean NOT NULL DEFAULT false,
  branding jsonb NOT NULL DEFAULT '{}'::jsonb,
  sections jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by uuid NOT NULL,
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CONSTRAINT customer_report_templates_name_check CHECK (length(btrim(name)) BETWEEN 3 AND 160),
  CONSTRAINT customer_report_templates_type_check CHECK (report_type IN (
    'daily','weekly','monthly','incident','measures','site','shift_handover','special')),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, created_by) REFERENCES users(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, updated_by) REFERENCES users(tenant_id, id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS customer_report_templates_name_idx
  ON public.customer_report_templates(tenant_id, COALESCE(customer_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name))
  WHERE status = 'active';
CREATE UNIQUE INDEX IF NOT EXISTS customer_report_templates_default_idx
  ON public.customer_report_templates(tenant_id, COALESCE(customer_id, '00000000-0000-0000-0000-000000000000'::uuid), report_type)
  WHERE is_default = true AND status = 'active';
CREATE INDEX IF NOT EXISTS customer_report_templates_tenant_idx
  ON public.customer_report_templates(tenant_id, status, report_type, updated_at DESC);

ALTER TABLE public.customer_report_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_report_templates FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.customer_report_templates;
CREATE POLICY tenant_isolation ON public.customer_report_templates
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ---------------------------------------------------------------------------
-- 2) Releases um P5-Felder und Statuswerte erweitern
-- ---------------------------------------------------------------------------
ALTER TABLE public.customer_report_releases
  ADD COLUMN IF NOT EXISTS report_type text NOT NULL DEFAULT 'daily',
  ADD COLUMN IF NOT EXISTS template_id uuid,
  ADD COLUMN IF NOT EXISTS template_version integer,
  ADD COLUMN IF NOT EXISTS template_snapshot jsonb,
  ADD COLUMN IF NOT EXISTS report_number text,
  ADD COLUMN IF NOT EXISTS version_no integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS series_id uuid,
  ADD COLUMN IF NOT EXISTS supersedes_id uuid,
  ADD COLUMN IF NOT EXISTS settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS archived_at timestamptz,
  ADD COLUMN IF NOT EXISTS sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS document_id uuid;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'customer_report_releases_type_check') THEN
    ALTER TABLE public.customer_report_releases
      ADD CONSTRAINT customer_report_releases_type_check CHECK (report_type IN (
        'daily','weekly','monthly','incident','measures','site','shift_handover','special'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'customer_report_releases_version_check') THEN
    ALTER TABLE public.customer_report_releases
      ADD CONSTRAINT customer_report_releases_version_check CHECK (version_no > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'customer_report_releases_supersedes_fk') THEN
    ALTER TABLE public.customer_report_releases
      ADD CONSTRAINT customer_report_releases_supersedes_fk
      FOREIGN KEY (tenant_id, supersedes_id) REFERENCES public.customer_report_releases(tenant_id, id)
      ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'customer_report_releases_template_fk') THEN
    ALTER TABLE public.customer_report_releases
      ADD CONSTRAINT customer_report_releases_template_fk
      FOREIGN KEY (tenant_id, template_id) REFERENCES public.customer_report_templates(tenant_id, id)
      ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'customer_report_releases_document_fk') THEN
    ALTER TABLE public.customer_report_releases
      ADD CONSTRAINT customer_report_releases_document_fk
      FOREIGN KEY (tenant_id, document_id) REFERENCES public.dms_documents(tenant_id, id)
      ON DELETE SET NULL;
  END IF;
END $$;

-- Statuswerte sent/archived sind additiv. Bestehende Werte bleiben gültig.
ALTER TABLE public.customer_report_releases
  DROP CONSTRAINT IF EXISTS customer_report_releases_kind_check;
ALTER TABLE public.customer_report_releases
  ADD CONSTRAINT customer_report_releases_kind_check
  CHECK (kind IN ('control-walks','watchbook','alarms','incidents','measures','handovers','combined'));

ALTER TABLE public.customer_report_releases
  DROP CONSTRAINT IF EXISTS customer_report_releases_status_check;
ALTER TABLE public.customer_report_releases
  ADD CONSTRAINT customer_report_releases_status_check
  CHECK (status IN ('draft','in_review','approved','rejected','revoked','sent','archived'));

ALTER TABLE public.customer_report_status_history
  DROP CONSTRAINT IF EXISTS customer_report_status_history_to_status_check;
ALTER TABLE public.customer_report_status_history
  ADD CONSTRAINT customer_report_status_history_to_status_check
  CHECK (to_status IN ('draft','in_review','approved','rejected','revoked','sent','archived'));

CREATE INDEX IF NOT EXISTS customer_report_releases_type_idx
  ON public.customer_report_releases(tenant_id, report_type, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS customer_report_releases_series_idx
  ON public.customer_report_releases(tenant_id, series_id, version_no DESC);
CREATE INDEX IF NOT EXISTS customer_report_releases_template_idx
  ON public.customer_report_releases(tenant_id, template_id);

-- ---------------------------------------------------------------------------
-- 3) Automatisierte Kundenberichte
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.customer_report_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name text NOT NULL,
  customer_id uuid NOT NULL,
  site_id uuid,
  report_type text NOT NULL,
  template_id uuid,
  title_template text NOT NULL,
  frequency text NOT NULL CHECK (frequency IN ('daily','weekly','monthly','individual')),
  hour integer NOT NULL CHECK (hour BETWEEN 0 AND 23),
  minute integer NOT NULL CHECK (minute BETWEEN 0 AND 59),
  weekday integer CHECK (weekday BETWEEN 1 AND 7),
  day_of_month integer CHECK (day_of_month BETWEEN 1 AND 28),
  timezone text NOT NULL DEFAULT 'Europe/Berlin' CHECK (length(btrim(timezone)) BETWEEN 1 AND 80),
  period_mode text NOT NULL DEFAULT 'previous_period'
    CHECK (period_mode IN ('previous_day','previous_week','previous_month','rolling_30d','current_period')),
  responsible_user_id uuid,
  requires_approval boolean NOT NULL DEFAULT true,
  auto_send boolean NOT NULL DEFAULT false,
  delivery_channel text NOT NULL DEFAULT 'portal'
    CHECK (delivery_channel IN ('portal','download','email')),
  delivery_recipient text,
  enabled boolean NOT NULL DEFAULT true,
  next_run_at timestamptz,
  last_run_at timestamptz,
  last_status text CHECK (last_status IN ('queued','running','completed','failed','skipped')),
  last_error text,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name),
  CONSTRAINT customer_report_schedules_name_check CHECK (length(btrim(name)) BETWEEN 3 AND 160),
  CONSTRAINT customer_report_schedules_title_check CHECK (length(btrim(title_template)) BETWEEN 3 AND 200),
  CONSTRAINT customer_report_schedules_type_check CHECK (report_type IN (
    'daily','weekly','monthly','incident','measures','site','shift_handover','special')),
  CONSTRAINT customer_report_schedules_no_auto_send_without_approval CHECK (
    NOT auto_send OR requires_approval = true),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, site_id) REFERENCES sites(tenant_id, id) ON DELETE SET NULL,
  FOREIGN KEY (tenant_id, template_id) REFERENCES customer_report_templates(tenant_id, id) ON DELETE SET NULL,
  FOREIGN KEY (tenant_id, responsible_user_id) REFERENCES users(tenant_id, id) ON DELETE SET NULL,
  FOREIGN KEY (tenant_id, created_by) REFERENCES users(tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS customer_report_schedules_due_idx
  ON public.customer_report_schedules(tenant_id, enabled, next_run_at) WHERE enabled = true;

ALTER TABLE public.customer_report_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_report_schedules FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.customer_report_schedules;
CREATE POLICY tenant_isolation ON public.customer_report_schedules
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS public.customer_report_schedule_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  schedule_id uuid NOT NULL,
  idempotency_key text NOT NULL,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','running','completed','failed','skipped')),
  period_from date NOT NULL,
  period_to date NOT NULL,
  release_id uuid,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 10),
  started_at timestamptz,
  finished_at timestamptz,
  next_retry_at timestamptz,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, schedule_id) REFERENCES customer_report_schedules(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, release_id) REFERENCES customer_report_releases(tenant_id, id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS customer_report_schedule_runs_schedule_idx
  ON public.customer_report_schedule_runs(tenant_id, schedule_id, created_at DESC);
CREATE INDEX IF NOT EXISTS customer_report_schedule_runs_retry_idx
  ON public.customer_report_schedule_runs(tenant_id, status, next_retry_at)
  WHERE status IN ('queued','failed');

ALTER TABLE public.customer_report_schedule_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_report_schedule_runs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.customer_report_schedule_runs;
CREATE POLICY tenant_isolation ON public.customer_report_schedule_runs
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ---------------------------------------------------------------------------
-- 4) Versandhistorie
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.customer_report_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  release_id uuid NOT NULL,
  channel text NOT NULL CHECK (channel IN ('portal','download','email','internal')),
  recipient text,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','failed')),
  error_message text,
  requested_by uuid,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  UNIQUE (tenant_id, id),
  CONSTRAINT customer_report_deliveries_recipient_check CHECK (
    length(coalesce(recipient, '')) <= 320),
  FOREIGN KEY (tenant_id, release_id) REFERENCES customer_report_releases(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, requested_by) REFERENCES users(tenant_id, id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS customer_report_deliveries_release_idx
  ON public.customer_report_deliveries(tenant_id, release_id, created_at DESC);
CREATE INDEX IF NOT EXISTS customer_report_deliveries_tenant_idx
  ON public.customer_report_deliveries(tenant_id, status, created_at DESC);

ALTER TABLE public.customer_report_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_report_deliveries FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.customer_report_deliveries;
CREATE POLICY tenant_isolation ON public.customer_report_deliveries
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ---------------------------------------------------------------------------
-- 5) Getrennte Rechte für Vorlagen, Versand, Archiv und Automatisierung
-- ---------------------------------------------------------------------------
INSERT INTO permissions(key, description) VALUES
  ('customer_reports:templates','Kundenberichtsvorlagen erstellen, bearbeiten, duplizieren und archivieren'),
  ('customer_reports:send','Freigegebene Kundenberichte über vorhandene Kanäle versenden'),
  ('customer_reports:archive','Kundenberichte archivieren und wieder bereitstellen'),
  ('customer_reports:automate','Automatisierte Kundenberichte planen und ausführen'),
  ('customer_reports:delivery','Versandhistorie und Zustellstatus einsehen')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions(role, permission_id, scope)
  SELECT 'admin', id, 'tenant' FROM permissions WHERE key IN (
    'customer_reports:templates','customer_reports:send','customer_reports:archive',
    'customer_reports:automate','customer_reports:delivery')
  ON CONFLICT (role, permission_id) DO UPDATE SET scope = 'tenant';

INSERT INTO role_permissions(role, permission_id, scope)
  SELECT 'superadmin', id, 'system' FROM permissions WHERE key IN (
    'customer_reports:read','customer_reports:write','customer_reports:approve',
    'customer_reports:export','customer_reports:templates','customer_reports:send',
    'customer_reports:archive','customer_reports:automate','customer_reports:delivery',
    'customer_portal:read')
  ON CONFLICT (role, permission_id) DO UPDATE SET scope = 'system';

INSERT INTO role_permissions(role, permission_id, scope)
  SELECT 'reporting_manager', id, 'tenant' FROM permissions WHERE key IN (
    'customer_reports:read','customer_reports:write','customer_reports:approve',
    'customer_reports:export','customer_reports:templates','customer_reports:send',
    'customer_reports:archive','customer_reports:automate','customer_reports:delivery')
  ON CONFLICT (role, permission_id) DO UPDATE SET scope = 'tenant';

INSERT INTO role_permissions(role, permission_id, scope)
  SELECT 'operator', id, 'tenant' FROM permissions WHERE key IN (
    'customer_reports:read','customer_reports:write','customer_portal:read')
  ON CONFLICT (role, permission_id) DO NOTHING;

INSERT INTO role_permissions(role, permission_id, scope)
  SELECT 'viewer', id, 'tenant' FROM permissions WHERE key IN (
    'customer_reports:read','customer_portal:read')
  ON CONFLICT (role, permission_id) DO NOTHING;

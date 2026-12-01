-- Wachbuch P4: Intelligence & Management Center.
--
-- Additiv zu 001-080: bestehende Fachobjekte, Rollen, Hashketten und
-- Append-only-Trigger bleiben unverändert. Neue Persistenz gibt es nur dort,
-- wo keine passende vorhandene Struktur existiert: zentrale Berichtsvorlagen
-- und deren erzeugte Berichtsläufe mit Snapshot. Die Kennzahlen selbst werden
-- ausschließlich aus den bestehenden Tabellen berechnet.

-- ---------------------------------------------------------------------------
-- 1) Berechtigungen: vorhandene Codes, keine parallele RBAC-Logik.
--    Die Objektleitung erhält site-scoped Leserechte für die Auswertungen;
--    die enge Scope-Grenze wird zusätzlich serverseitig aus watchbook:read
--    abgeleitet (siehe watchbook-intelligence.ts).
-- ---------------------------------------------------------------------------
INSERT INTO public.role_permissions (role, permission_id, scope)
SELECT 'watchbook_object_lead', p.id, 'site' FROM public.permissions p
WHERE p.key IN (
  'incidents:read','operations_measures:read','employees:read',
  'reporting_intelligence:read','reports:read'
)
ON CONFLICT (role, permission_id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2) Zentrale Berichtsvorlagen. Eine Vorlage beschreibt nur, welche echten
--    Daten ein Bericht enthalten soll; sie enthält keine Kennzahlen.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.watchbook_report_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  created_by uuid NOT NULL,
  name text NOT NULL,
  report_type text NOT NULL,
  sections jsonb NOT NULL DEFAULT '[]'::jsonb,
  filters jsonb NOT NULL DEFAULT '{}'::jsonb,
  options jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name, created_by),
  CONSTRAINT watchbook_report_templates_name_check
    CHECK (length(btrim(name)) BETWEEN 2 AND 120),
  CONSTRAINT watchbook_report_templates_report_type_check
    CHECK (report_type IN (
      'day','week','month','object','incident','actions',
      'handover','escalation','integrity','management'
    )),
  CONSTRAINT watchbook_report_templates_sections_check
    CHECK (jsonb_typeof(sections)='array' AND jsonb_array_length(sections)<=20),
  CONSTRAINT watchbook_report_templates_filters_check
    CHECK (jsonb_typeof(filters)='object'),
  CONSTRAINT watchbook_report_templates_options_check
    CHECK (jsonb_typeof(options)='object'),
  CONSTRAINT watchbook_report_templates_tenant_created_by_fk
    FOREIGN KEY (tenant_id, created_by) REFERENCES public.users(tenant_id,id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS watchbook_report_templates_tenant_idx
  ON public.watchbook_report_templates(tenant_id, report_type, name);

ALTER TABLE public.watchbook_report_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.watchbook_report_templates FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.watchbook_report_templates;
CREATE POLICY tenant_isolation ON public.watchbook_report_templates
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ---------------------------------------------------------------------------
-- 3) Erzeugte Berichte mit unveränderlichem Snapshot. Der Snapshot enthält
--    ausschließlich bereits berechtigungsgefilterte Zahlen; PDF und CSV werden
--    beim Export aus diesem Snapshot mit der vorhandenen PDF-/CSV-Architektur
--    erzeugt. Es werden keine Dokumentbytes in dieser Tabelle gespeichert.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.watchbook_report_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  template_id uuid,
  report_type text NOT NULL,
  created_by uuid NOT NULL,
  title text NOT NULL,
  filters jsonb NOT NULL DEFAULT '{}'::jsonb,
  snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'ready',
  file_name text,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  UNIQUE (tenant_id, id),
  CONSTRAINT watchbook_report_runs_title_check
    CHECK (length(btrim(title)) BETWEEN 2 AND 160),
  CONSTRAINT watchbook_report_runs_status_check
    CHECK (status IN ('ready','failed')),
  CONSTRAINT watchbook_report_runs_report_type_check
    CHECK (report_type IN (
      'day','week','month','object','incident','actions',
      'handover','escalation','integrity','management'
    )),
  CONSTRAINT watchbook_report_runs_tenant_template_fk
    FOREIGN KEY (tenant_id, template_id) REFERENCES public.watchbook_report_templates(tenant_id,id)
    ON DELETE SET NULL (template_id),
  CONSTRAINT watchbook_report_runs_tenant_created_by_fk
    FOREIGN KEY (tenant_id, created_by) REFERENCES public.users(tenant_id,id)
    ON DELETE SET NULL (created_by)
);

CREATE INDEX IF NOT EXISTS watchbook_report_runs_tenant_idx
  ON public.watchbook_report_runs(tenant_id, created_at DESC);

ALTER TABLE public.watchbook_report_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.watchbook_report_runs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.watchbook_report_runs;
CREATE POLICY tenant_isolation ON public.watchbook_report_runs
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ---------------------------------------------------------------------------
-- 4) Indizes für die serverseitigen Aggregationen. Bestehende Indizes werden
--    nicht verändert; alle neuen Indizes sind nur beschleunigend.
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS watchbook_intelligence_handover_created_idx
  ON public.handover_records(tenant_id, created_at DESC, status);
CREATE INDEX IF NOT EXISTS watchbook_intelligence_handover_link_site_idx
  ON public.watchbook_handover_links(tenant_id, handover_id, entry_id);
CREATE INDEX IF NOT EXISTS watchbook_intelligence_integrity_audit_idx
  ON public.audit_events(tenant_id, event_type, created_at DESC)
  WHERE event_type IN ('watchbook.integrity.checked','watchbook.integrity.violation');
CREATE INDEX IF NOT EXISTS watchbook_intelligence_shift_site_idx
  ON public.schedule_shifts(tenant_id, site_id, starts_at);

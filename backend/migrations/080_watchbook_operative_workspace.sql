-- Wachbuch P3: operativer Arbeitsbereich für Maßnahmen, Vorfälle,
-- Schichtübergaben, Fristen, Eskalationen und Benachrichtigungen.
--
-- Additiv: bestehende Einträge, Revisionen, Hashketten, Rollen und Griffe
-- bleiben unverändert. Neue Daten nutzen dieselben Mandanten-FKs, RLS-
-- Policies und SET NULL-Regeln wie Migration 078/079. Es entsteht kein
-- zweites Maßnahmen-, Vorfall-, Übergabe- oder Benachrichtigungsmodell.

-- ---------------------------------------------------------------------------
-- 1) Watchbuch <-> Vorfall als nachvollziehbare n:m-Beziehung
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.watchbook_incident_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  entry_id uuid NOT NULL,
  incident_id uuid NOT NULL,
  linked_by uuid,
  category text NOT NULL DEFAULT 'related',
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, entry_id, incident_id, category),
  CONSTRAINT watchbook_incident_links_category_check
    CHECK (category IN ('related','caused','resulted_in','evidence')),
  CONSTRAINT watchbook_incident_links_note_check
    CHECK (note IS NULL OR length(btrim(note)) <= 2000),
  CONSTRAINT watchbook_incident_links_tenant_entry_fk
    FOREIGN KEY (tenant_id, entry_id) REFERENCES public.watchbook_entries(tenant_id,id) ON DELETE CASCADE,
  CONSTRAINT watchbook_incident_links_tenant_incident_fk
    FOREIGN KEY (tenant_id, incident_id) REFERENCES public.incidents(tenant_id,id) ON DELETE CASCADE,
  CONSTRAINT watchbook_incident_links_tenant_linked_by_fk
    FOREIGN KEY (tenant_id, linked_by) REFERENCES public.users(tenant_id,id) ON DELETE SET NULL (linked_by)
);

CREATE INDEX IF NOT EXISTS watchbook_incident_links_entry_idx
  ON public.watchbook_incident_links(tenant_id,entry_id,category,created_at DESC);
CREATE INDEX IF NOT EXISTS watchbook_incident_links_incident_idx
  ON public.watchbook_incident_links(tenant_id,incident_id);

ALTER TABLE public.watchbook_incident_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.watchbook_incident_links FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.watchbook_incident_links;
CREATE POLICY tenant_isolation ON public.watchbook_incident_links
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ---------------------------------------------------------------------------
-- 2) Strukturierte, append-only Schichtübergabe-Abschnitte im Wachbuch
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.watchbook_handover_sections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  handover_id uuid NOT NULL,
  entry_id uuid,
  section_code text NOT NULL,
  revision_no integer NOT NULL DEFAULT 1 CHECK (revision_no > 0),
  state text NOT NULL DEFAULT 'draft',
  content jsonb NOT NULL DEFAULT '{}'::jsonb,
  offered_measure_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  offered_incident_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  question text,
  answer text,
  exception_reason text,
  confirmed_by uuid,
  confirmed_at timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, handover_id, section_code, revision_no),
  CONSTRAINT watchbook_handover_sections_code_check
    CHECK (section_code IN ('situation','measures','incidents','open_points','questions','decisions','exceptions')),
  CONSTRAINT watchbook_handover_sections_state_check
    CHECK (state IN ('draft','confirmed','supplemented','answered','exception')),
  CONSTRAINT watchbook_handover_sections_text_check
    CHECK ((question IS NULL OR length(btrim(question)) BETWEEN 1 AND 2000)
      AND (answer IS NULL OR length(btrim(answer)) BETWEEN 1 AND 4000)
      AND (exception_reason IS NULL OR length(btrim(exception_reason)) BETWEEN 10 AND 2000)),
  CONSTRAINT watchbook_handover_sections_confirmed_check
    CHECK ((state='confirmed' AND
      ((confirmed_by IS NOT NULL AND confirmed_at IS NOT NULL)
       OR (confirmed_by IS NULL AND confirmed_at IS NULL)))
      OR state <> 'confirmed'),
  CONSTRAINT watchbook_handover_sections_tenant_handover_fk
    FOREIGN KEY (tenant_id, handover_id) REFERENCES public.handover_records(tenant_id,id) ON DELETE CASCADE,
  CONSTRAINT watchbook_handover_sections_tenant_entry_fk
    FOREIGN KEY (tenant_id, entry_id) REFERENCES public.watchbook_entries(tenant_id,id) ON DELETE SET NULL (entry_id),
  CONSTRAINT watchbook_handover_sections_tenant_confirmed_by_fk
    FOREIGN KEY (tenant_id, confirmed_by) REFERENCES public.users(tenant_id,id) ON DELETE SET NULL (confirmed_by),
  CONSTRAINT watchbook_handover_sections_tenant_created_by_fk
    FOREIGN KEY (tenant_id, created_by) REFERENCES public.users(tenant_id,id) ON DELETE SET NULL (created_by)
);

CREATE INDEX IF NOT EXISTS watchbook_handover_sections_handover_idx
  ON public.watchbook_handover_sections(tenant_id,handover_id,section_code,revision_no DESC);
CREATE INDEX IF NOT EXISTS watchbook_handover_sections_entry_idx
  ON public.watchbook_handover_sections(tenant_id,entry_id,created_at DESC)
  WHERE entry_id IS NOT NULL;

ALTER TABLE public.watchbook_handover_sections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.watchbook_handover_sections FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.watchbook_handover_sections;
CREATE POLICY tenant_isolation ON public.watchbook_handover_sections
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Append-only bleibt die Regel. Die FKs auf created_by/confirmed_by nutzen
-- ON DELETE SET NULL; diese impliziten UPDATEs dürfen nur innerhalb der
-- FK-Aktion beim Löschen eines Benutzers und ausschließlich für genau diese
-- Referenzspalten (sowie das zugehörige bestätigungsdatum) passieren.
CREATE OR REPLACE FUNCTION public.prevent_watchbook_handover_section_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='UPDATE'
     AND current_setting('app.watchbook_user_cleanup',true)='on'
     AND pg_trigger_depth()>1
  THEN
    IF OLD.confirmed_by IS NOT NULL AND NEW.confirmed_by IS NULL THEN
      NEW.confirmed_at := NULL;
    END IF;
    IF OLD.id IS NOT DISTINCT FROM NEW.id
       AND OLD.tenant_id IS NOT DISTINCT FROM NEW.tenant_id
       AND OLD.handover_id IS NOT DISTINCT FROM NEW.handover_id
       AND OLD.entry_id IS NOT DISTINCT FROM NEW.entry_id
       AND OLD.section_code IS NOT DISTINCT FROM NEW.section_code
       AND OLD.revision_no IS NOT DISTINCT FROM NEW.revision_no
       AND OLD.state IS NOT DISTINCT FROM NEW.state
       AND OLD.content IS NOT DISTINCT FROM NEW.content
       AND OLD.offered_measure_ids IS NOT DISTINCT FROM NEW.offered_measure_ids
       AND OLD.offered_incident_ids IS NOT DISTINCT FROM NEW.offered_incident_ids
       AND OLD.question IS NOT DISTINCT FROM NEW.question
       AND OLD.answer IS NOT DISTINCT FROM NEW.answer
       AND OLD.exception_reason IS NOT DISTINCT FROM NEW.exception_reason
       AND OLD.created_at IS NOT DISTINCT FROM NEW.created_at
       AND (NEW.confirmed_by IS NOT DISTINCT FROM OLD.confirmed_by OR NEW.confirmed_by IS NULL)
       AND (NEW.created_by IS NOT DISTINCT FROM OLD.created_by OR NEW.created_by IS NULL)
       AND ((OLD.confirmed_by IS NOT NULL AND NEW.confirmed_by IS NULL)
            OR (OLD.created_by IS NOT NULL AND NEW.created_by IS NULL))
    THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'Watchbook handover sections are append-only' USING ERRCODE = '55006';
END;
$$;

CREATE OR REPLACE FUNCTION public.watchbook_handover_user_cleanup_flag()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('app.watchbook_user_cleanup','on',true);
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.watchbook_handover_user_cleanup_reset()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('app.watchbook_user_cleanup','off',true);
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS watchbook_handover_user_cleanup ON public.users;
CREATE TRIGGER watchbook_handover_user_cleanup
  BEFORE DELETE ON public.users
  FOR EACH STATEMENT EXECUTE FUNCTION public.watchbook_handover_user_cleanup_flag();
DROP TRIGGER IF EXISTS watchbook_handover_user_cleanup_reset ON public.users;
CREATE TRIGGER watchbook_handover_user_cleanup_reset
  AFTER DELETE ON public.users
  FOR EACH STATEMENT EXECUTE FUNCTION public.watchbook_handover_user_cleanup_reset();

DROP TRIGGER IF EXISTS watchbook_handover_sections_immutable ON public.watchbook_handover_sections;
CREATE TRIGGER watchbook_handover_sections_immutable
  BEFORE UPDATE OR DELETE ON public.watchbook_handover_sections
  FOR EACH ROW EXECUTE FUNCTION public.prevent_watchbook_handover_section_mutation();

-- ---------------------------------------------------------------------------
-- 3) Fristen, Erinnerungen, Eskalationsstufen und Ausnahmen an bestehenden
--    Fachobjekten. Keine neuen Aufgaben- oder Vorfalltabellen.
-- ---------------------------------------------------------------------------
ALTER TABLE public.operations_measures
  ADD COLUMN IF NOT EXISTS escalation_level integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS escalated_at timestamptz,
  ADD COLUMN IF NOT EXISTS reminder_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS next_reminder_at timestamptz,
  ADD COLUMN IF NOT EXISTS exception_reason text,
  ADD COLUMN IF NOT EXISTS exception_approved_by uuid,
  ADD COLUMN IF NOT EXISTS exception_approved_at timestamptz;

ALTER TABLE public.incidents
  ADD COLUMN IF NOT EXISTS due_at timestamptz,
  ADD COLUMN IF NOT EXISTS escalation_level integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS escalated_at timestamptz,
  ADD COLUMN IF NOT EXISTS reminder_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS next_reminder_at timestamptz,
  ADD COLUMN IF NOT EXISTS exception_reason text,
  ADD COLUMN IF NOT EXISTS exception_approved_by uuid,
  ADD COLUMN IF NOT EXISTS exception_approved_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='operations_measures_escalation_level_check') THEN
    ALTER TABLE public.operations_measures ADD CONSTRAINT operations_measures_escalation_level_check
      CHECK (escalation_level BETWEEN 0 AND 3);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='incidents_escalation_level_check') THEN
    ALTER TABLE public.incidents ADD CONSTRAINT incidents_escalation_level_check
      CHECK (escalation_level BETWEEN 0 AND 3);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='operations_measures_exception_reason_check') THEN
    ALTER TABLE public.operations_measures ADD CONSTRAINT operations_measures_exception_reason_check
      CHECK (exception_reason IS NULL OR length(btrim(exception_reason)) BETWEEN 10 AND 2000);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='incidents_exception_reason_check') THEN
    ALTER TABLE public.incidents ADD CONSTRAINT incidents_exception_reason_check
      CHECK (exception_reason IS NULL OR length(btrim(exception_reason)) BETWEEN 10 AND 2000);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='operations_measures_tenant_exception_approved_by_fk') THEN
    ALTER TABLE public.operations_measures ADD CONSTRAINT operations_measures_tenant_exception_approved_by_fk
      FOREIGN KEY (tenant_id,exception_approved_by) REFERENCES public.users(tenant_id,id)
      ON DELETE SET NULL (exception_approved_by);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='incidents_tenant_exception_approved_by_fk') THEN
    ALTER TABLE public.incidents ADD CONSTRAINT incidents_tenant_exception_approved_by_fk
      FOREIGN KEY (tenant_id,exception_approved_by) REFERENCES public.users(tenant_id,id)
      ON DELETE SET NULL (exception_approved_by);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS operations_measures_watchbook_due_idx
  ON public.operations_measures(tenant_id,due_at,status,escalation_level)
  WHERE source_type='watchbook' AND due_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS incidents_watchbook_due_idx
  ON public.incidents(tenant_id,due_at,status,escalation_level)
  WHERE due_at IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 4) Idempotente Offline-Vormerkungen für die neuen Mutationen
-- ---------------------------------------------------------------------------
ALTER TABLE public.sync_receipts DROP CONSTRAINT IF EXISTS sync_receipts_action_check;
ALTER TABLE public.sync_receipts ADD CONSTRAINT sync_receipts_action_check
  CHECK (action IN (
    'alarms.panic','patrol.scan','watchbook.entry','scheduling.period',
    'scheduling.shift','scheduling.assignment','scheduling.rule_profile',
    'dms.document','dms.document.version','keys.create','keys.issue',
    'keys.return','keys.lost','keys.deactivate','handover.create',
    'handover.participant','handover.confirm','handover.revoke','handover.correct',
    'keys.bundle.create','keys.bundle.item','keys.bundle.issue',
    'keys.bundle.return','maintenance.order.create','keys.update','keys.block',
    'keys.reactivate','keys.loss.report','keys.loss.update','keys.qr.issue',
    'keys.inventory.check','keys.bundle.deactivate','keys.bundle.item_removed',
    'watchbook.task','watchbook.task.status','watchbook.incident','watchbook.handover.section',
    'watchbook.escalation'
  ));

-- Bestehende 080-Installationen auf die append-only-konforme
-- Bestätigungsregel nach User-Löschungen nachziehen.
ALTER TABLE public.watchbook_handover_sections
  DROP CONSTRAINT IF EXISTS watchbook_handover_sections_confirmed_check;
ALTER TABLE public.watchbook_handover_sections ADD CONSTRAINT watchbook_handover_sections_confirmed_check
  CHECK ((state='confirmed' AND
    ((confirmed_by IS NOT NULL AND confirmed_at IS NOT NULL)
     OR (confirmed_by IS NULL AND confirmed_at IS NULL)))
    OR state <> 'confirmed');

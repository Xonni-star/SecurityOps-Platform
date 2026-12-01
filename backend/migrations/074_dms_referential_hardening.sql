-- Härtungsaudit: gezielte Reparatur zusammengesetzter Mandanten-FKs und
-- konsistenter Löschpfade. Migration 057 hatte denselben Defekt bereits für
-- damals vorhandene FKs behoben; 063/067/071/073 haben ihn erneut eingeführt.
-- PostgreSQL setzt bei ON DELETE SET NULL ohne Spaltenliste die gesamte
-- Referenzmenge auf NULL, also auch das NOT NULL-Mandanten-Feld. Eine Änderung
-- bestehender Migrationen ist wegen der Checksummen nicht zulässig; diese Migration ist
-- additiv und verändert keine bestehenden Zeilen oder Audit-Einträge.

-- 1) Nur exakt die fehlerhafte FK-Klasse umschreiben: zweispaltiger FK mit
-- tenant_id als erster Spalte, ON DELETE SET NULL ohne Spaltenliste. Die
-- zweite Spalte muss nullable und darf nicht tenant_id sein. Referenzierte
-- Spalten und Constraint-Name bleiben erhalten.
DO $$
DECLARE
  fk record;
  null_column text;
  referenced_columns text;
  target_table text;
  reference_table text;
  rewritten integer := 0;
BEGIN
  FOR fk IN
    SELECT c.oid,c.conname,c.conrelid,c.confrelid,c.conkey,c.confkey,c.convalidated
    FROM pg_constraint c
    JOIN pg_class t ON t.oid=c.conrelid
    WHERE c.contype='f'
      AND c.confdeltype='n'
      AND t.relnamespace='public'::regnamespace
      AND array_length(c.conkey,1)=2
      AND (SELECT a.attname FROM pg_attribute a WHERE a.attrelid=c.conrelid AND a.attnum=c.conkey[1])='tenant_id'
      AND pg_get_constraintdef(c.oid) ~* 'ON DELETE SET NULL'
      AND pg_get_constraintdef(c.oid) !~* 'ON DELETE SET NULL\s*\('
    LOOP
      SELECT a.attname INTO null_column
      FROM pg_attribute a WHERE a.attrelid=fk.conrelid AND a.attnum=(fk.conkey)[2];

      SELECT string_agg(quote_ident(a.attname),',' ORDER BY cols.ord) INTO referenced_columns
      FROM unnest(fk.confkey) WITH ORDINALITY AS cols(attnum,ord)
      JOIN pg_attribute a ON a.attrelid=fk.confrelid AND a.attnum=cols.attnum;

      SELECT c.relname INTO target_table FROM pg_class c WHERE c.oid=fk.conrelid;
      SELECT c.relname INTO reference_table FROM pg_class c WHERE c.oid=fk.confrelid;

      IF null_column IS NULL OR null_column='tenant_id' OR referenced_columns IS NULL THEN
        RAISE EXCEPTION 'Refusing to rewrite ambiguous tenant foreign key % on %',fk.conname,target_table;
      END IF;
      IF EXISTS (
        SELECT 1 FROM pg_attribute a
        WHERE a.attrelid=fk.conrelid AND a.attnum=(fk.conkey)[2] AND a.attnotnull
      ) THEN
        RAISE EXCEPTION 'Refusing to rewrite NOT NULL reference column % on %',null_column,target_table;
      END IF;

      EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I',target_table,fk.conname);
      EXECUTE format(
        'ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (tenant_id,%I) REFERENCES public.%I(%s) ON DELETE SET NULL (%I)%s',
        target_table,fk.conname,null_column,reference_table,referenced_columns,null_column,
        CASE WHEN fk.convalidated THEN '' ELSE ' NOT VALID' END
      );
      IF fk.convalidated THEN
        EXECUTE format('ALTER TABLE public.%I VALIDATE CONSTRAINT %I',target_table,fk.conname);
      END IF;
      rewritten := rewritten + 1;
    END LOOP;
  RAISE NOTICE 'Rewrote % tenant foreign keys with explicit SET NULL columns',rewritten;
END $$;

-- 2) submitted_by war bisher eine freie UUID ohne FK. Nur gültige Zuordnungen
-- werden nachträglich validiert; verwaiste Altwerte bleiben als Hinweis erhalten.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='dms_documents_submitted_by_fk') THEN
    ALTER TABLE public.dms_documents ADD CONSTRAINT dms_documents_submitted_by_fk
      FOREIGN KEY (tenant_id,submitted_by) REFERENCES public.users(tenant_id,id)
      ON DELETE SET NULL (submitted_by) NOT VALID;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.dms_documents d
    LEFT JOIN public.users u ON u.tenant_id=d.tenant_id AND u.id=d.submitted_by
    WHERE d.submitted_by IS NOT NULL AND u.id IS NULL
  ) THEN
    ALTER TABLE public.dms_documents VALIDATE CONSTRAINT dms_documents_submitted_by_fk;
  END IF;
END $$;

-- 3) Der Kundenhistorien-FK setzt customer_id auf NULL. Die Paar-CHECK-
-- Bedingung verlangt, dass Kategorie und Kunden-ID gemeinsam gesetzt oder
-- leer sind. Ohne Trigger bricht jede Kundenlöschung mit 23514 ab. Die Akte
-- bleibt erhalten; nur die bereits durch den FK vorgesehene Zuordnung wird
-- kontrolliert gelöst.
CREATE OR REPLACE FUNCTION dms_detach_customer_documents() RETURNS trigger AS $$
BEGIN
  UPDATE public.dms_documents
     SET customer_id=NULL,customer_document_category=NULL
   WHERE tenant_id=OLD.tenant_id AND customer_id=OLD.id;
  RETURN OLD;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS dms_detach_customer_documents ON public.customers;
CREATE TRIGGER dms_detach_customer_documents
  BEFORE DELETE ON public.customers
  FOR EACH ROW EXECUTE FUNCTION dms_detach_customer_documents();

-- 4) Eine aktive Aufbewahrungsrichtlinie darf nicht gelöscht werden, solange
-- dokumententyp-basierte Sperren daraus abgeleitet werden. Beim Mandanten-
-- löschen wird der Schutz aufgehoben, damit der CASCADE nicht blockiert.
CREATE OR REPLACE FUNCTION dms_guard_retention_policy_delete() RETURNS trigger AS $$
BEGIN
  IF OLD.enabled
     AND COALESCE(current_setting('app.dms_tenant_delete',true),'') <> '1'
     AND EXISTS (
       SELECT 1 FROM public.dms_documents d
       WHERE d.tenant_id=OLD.tenant_id
         AND d.document_status='active'
         AND (OLD.document_type IS NULL OR d.document_type=OLD.document_type)
     ) THEN
    RAISE EXCEPTION USING
      ERRCODE='23514',
      MESSAGE='Aufbewahrungsrichtlinie wird noch von aktiven Dokumenten verwendet; bitte zuerst deaktivieren';
  END IF;
  RETURN OLD;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS dms_guard_retention_policy_delete ON public.dms_retention_policies;
CREATE TRIGGER dms_guard_retention_policy_delete
  BEFORE DELETE ON public.dms_retention_policies
  FOR EACH ROW EXECUTE FUNCTION dms_guard_retention_policy_delete();

CREATE OR REPLACE FUNCTION dms_mark_tenant_delete() RETURNS trigger AS $$
BEGIN
  PERFORM set_config('app.dms_tenant_delete','1',true);
  RETURN OLD;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS dms_mark_tenant_delete ON public.tenants;
CREATE TRIGGER dms_mark_tenant_delete
  BEFORE DELETE ON public.tenants
  FOR EACH ROW EXECUTE FUNCTION dms_mark_tenant_delete();

-- 5) Bestandsunabhängige, enge CHECKs für Zähler, die nie negativ sein dürfen.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='dms_reminder_state_stage_nonnegative_check') THEN
    ALTER TABLE public.dms_reminder_state ADD CONSTRAINT dms_reminder_state_stage_nonnegative_check
      CHECK (stage >= 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='dms_reminder_state_attempts_nonnegative_check') THEN
    ALTER TABLE public.dms_reminder_state ADD CONSTRAINT dms_reminder_state_attempts_nonnegative_check
      CHECK (attempts >= 0) NOT VALID;
  END IF;
  ALTER TABLE public.dms_reminder_state VALIDATE CONSTRAINT dms_reminder_state_stage_nonnegative_check;
  ALTER TABLE public.dms_reminder_state VALIDATE CONSTRAINT dms_reminder_state_attempts_nonnegative_check;
END $$;

-- 6) Ein dokumentbezogener Löschvorschlag ohne Version darf nur einmal pro
-- Akte offen sein. Bestehende Dubletten werden nicht gelöscht, sondern machen
-- die Migration sichtbar abweisbar; 'pending' wird zusätzlich zugelassen, damit
-- der Idempotenzpfad einen eigenen, expliziten Zustand hat.
ALTER TABLE public.dms_deletion_requests DROP CONSTRAINT IF EXISTS dms_deletion_requests_status_check;
ALTER TABLE public.dms_deletion_requests ADD CONSTRAINT dms_deletion_requests_status_check
  CHECK (status IN ('pending','proposed','approved','rejected','executed','cancelled')) NOT VALID;
ALTER TABLE public.dms_deletion_requests VALIDATE CONSTRAINT dms_deletion_requests_status_check;

DO $$
DECLARE duplicate record;
BEGIN
  SELECT tenant_id,document_id,status INTO duplicate
  FROM public.dms_deletion_requests
  WHERE version_id IS NULL AND status IN ('pending','proposed')
  GROUP BY tenant_id,document_id,status
  HAVING count(*)>1
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Duplicate open deletion request for tenant %, document %, status %',
      duplicate.tenant_id,duplicate.document_id,duplicate.status;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS dms_deletion_requests_tenant_document_pending_uq ON public.dms_deletion_requests(tenant_id,document_id) WHERE version_id IS NULL AND status='pending';
CREATE UNIQUE INDEX IF NOT EXISTS dms_deletion_requests_tenant_document_proposed_uq ON public.dms_deletion_requests(tenant_id,document_id) WHERE version_id IS NULL AND status='proposed';

-- 7) Dauerhafte Invariante: kein zusammengesetzter Mandanten-FK darf künftig
-- wieder ON DELETE SET NULL ohne Spaltenliste einsetzen.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON t.oid=c.conrelid
    WHERE c.contype='f'
      AND c.confdeltype='n'
      AND t.relnamespace='public'::regnamespace
      AND array_length(c.conkey,1)=2
      AND (SELECT a.attname FROM pg_attribute a WHERE a.attrelid=c.conrelid AND a.attnum=c.conkey[1])='tenant_id'
      AND pg_get_constraintdef(c.oid) ~* 'ON DELETE SET NULL'
      AND pg_get_constraintdef(c.oid) !~* 'ON DELETE SET NULL\s*\('
  ) THEN
    RAISE EXCEPTION 'A tenant foreign key still uses ON DELETE SET NULL without an explicit column list';
  END IF;
END $$;

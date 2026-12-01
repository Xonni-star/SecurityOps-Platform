-- Wachbuch-Security-Hardening: additiv und bestandsverträglich.
-- Bestehende Einträge, Revisionen, Hashes, Rollen und Append-only-Trigger bleiben unverändert.

-- Dedicated Integritätsberechtigung: allgemeiner Wachbuchlesezugriff reicht
-- künftig nicht mehr für mandantenweite Integritätsinformationen aus.
INSERT INTO permissions (id,key,description)
VALUES ('00000000-0000-4000-8000-00000000092d','watchbook:integrity:read','Wachbuch-Integritätsprüfungen lesen')
ON CONFLICT (id) DO UPDATE SET key=EXCLUDED.key,description=EXCLUDED.description,updated_at=now();

-- Administratoren und Operatoren behalten die mandantenweite Prüfung,
-- Superadmins die systemweite. Die Objektleitung erhält ausschließlich
-- site-scoped Integritätsprüfungen für zugeordnete Objekte. Viewer erhalten
-- bewusst keinen Integritätszugriff.
INSERT INTO role_permissions (role,permission_id,scope)
SELECT r.role,p.id,r.scope FROM permissions p
CROSS JOIN (VALUES ('admin','tenant'),('operator','tenant'),('superadmin','system'),('watchbook_object_lead','site')) AS r(role,scope)
WHERE p.key='watchbook:integrity:read'
ON CONFLICT (role,permission_id) DO NOTHING;

-- Die Eindeutigkeit der Revisionsnummer ist bereits Bestandteil von Migration
-- 015. Die Prüfung stellt sicher, dass sie auf bestehenden Datenbanken nicht
-- versehentlich fehlt; vorhandene Dubletten werden nicht stillschweigend
-- bereinigt, sondern machen die Migration mit einer klaren Meldung ab.
DO $$
DECLARE
  has_unique boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM pg_constraint c
    WHERE c.conrelid='watchbook_revisions'::regclass
      AND c.contype='u'
      AND (
        SELECT array_agg(a.attname ORDER BY x.ord)
        FROM unnest(c.conkey) WITH ORDINALITY AS x(attnum,ord)
        JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=x.attnum
      ) = ARRAY['tenant_id','entry_id','revision_no']::name[]
  ) INTO has_unique;

  IF NOT has_unique THEN
    IF EXISTS (
      SELECT 1 FROM watchbook_revisions
      GROUP BY tenant_id,entry_id,revision_no
      HAVING count(*) > 1
    ) THEN
      RAISE EXCEPTION 'Watchbook revision numbers are not unique; migration 079 refuses to repair historical duplicates automatically';
    END IF;
    CREATE UNIQUE INDEX watchbook_revisions_tenant_entry_revision_no_uidx
      ON watchbook_revisions (tenant_id,entry_id,revision_no);
  END IF;
END $$;

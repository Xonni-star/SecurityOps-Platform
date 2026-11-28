-- Additive DMS review metadata: submission time, approved version and source filename.
-- Existing rows stay valid; reads use a documented fallback for legacy documents.

ALTER TABLE dms_documents ADD COLUMN IF NOT EXISTS submitted_at timestamptz;
ALTER TABLE dms_documents ADD COLUMN IF NOT EXISTS submitted_by uuid;
ALTER TABLE dms_documents ADD COLUMN IF NOT EXISTS approved_version_id uuid;

ALTER TABLE dms_versions ADD COLUMN IF NOT EXISTS original_filename text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'dms_documents_approved_version_fkey') THEN
    ALTER TABLE dms_documents ADD CONSTRAINT dms_documents_approved_version_fkey
      FOREIGN KEY (tenant_id, approved_version_id) REFERENCES dms_versions(tenant_id, id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS dms_documents_submitted_idx
  ON dms_documents(tenant_id, submitted_at DESC) WHERE submitted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS dms_documents_approved_version_idx
  ON dms_documents(tenant_id, approved_version_id) WHERE approved_version_id IS NOT NULL;

import {readFile} from 'node:fs/promises';
import {join} from 'node:path';

const migrationPath=join(process.cwd(),'migrations','069_dms_professionalisierung.sql');

test('DMS professionalisierung migration erweitert die Idempotenzaktion additiv',async()=>{
  const sql=await readFile(migrationPath,'utf8');
  expect(sql).toContain('ALTER TABLE sync_receipts DROP CONSTRAINT IF EXISTS sync_receipts_action_check');
  expect(sql).toContain('ALTER TABLE sync_receipts ADD CONSTRAINT sync_receipts_action_check');
  expect(sql).toContain("'dms.document.version'");
  expect(sql).toContain("'dms.document'");
  expect(sql).not.toMatch(/DROP TABLE|DROP COLUMN|TRUNCATE|DELETE FROM|UPDATE dms_documents/i);
});

test('DMS professionalisierung migration sichert Löschstatus und Performance indiziert',async()=>{
  const sql=await readFile(migrationPath,'utf8');
  expect(sql).toContain('dms_documents_deleted_at_check');
  expect(sql).toContain("CHECK ((document_status='deleted')=(deleted_at IS NOT NULL)) NOT VALID");
  expect(sql).toContain('CREATE INDEX IF NOT EXISTS dms_documents_status_approval_idx');
  expect(sql).toContain('CREATE INDEX IF NOT EXISTS dms_documents_deleted_idx');
  expect(sql).toContain('CREATE INDEX IF NOT EXISTS dms_versions_lifecycle_idx');
  expect(sql).toContain('CREATE TRIGGER dms_documents_touch_updated_at');
  expect(sql).toContain('BEFORE UPDATE ON dms_documents');
});

const reviewMigrationPath=join(process.cwd(),'migrations','071_dms_review_metadata.sql');

test('DMS-Review-Migration ergänzt Einreich-, Freigabe- und Dateimetadaten additiv',async()=>{
  const sql=await readFile(reviewMigrationPath,'utf8');
  expect(sql).toContain('ADD COLUMN IF NOT EXISTS submitted_at timestamptz');
  expect(sql).toContain('ADD COLUMN IF NOT EXISTS submitted_by uuid');
  expect(sql).toContain('ADD COLUMN IF NOT EXISTS approved_version_id uuid');
  expect(sql).toContain('ADD COLUMN IF NOT EXISTS original_filename text');
  expect(sql).toContain('dms_documents_approved_version_fkey');
  expect(sql).toContain('REFERENCES dms_versions(tenant_id, id) ON DELETE SET NULL');
  expect(sql).toContain('CREATE INDEX IF NOT EXISTS dms_documents_submitted_idx');
  expect(sql).toContain('CREATE INDEX IF NOT EXISTS dms_documents_approved_version_idx');
  expect(sql).not.toMatch(/DROP TABLE|DROP COLUMN|TRUNCATE|DELETE FROM|UPDATE /i);
});

const reminderMigrationPath=join(process.cwd(),'migrations','072_dms_deadline_reminders.sql');

test('DMS-Fristenerinnerungs-Migration ergänzt Idempotenzstatus und RLS additiv',async()=>{
  const sql=await readFile(reminderMigrationPath,'utf8');
  expect(sql).toContain('CREATE TABLE IF NOT EXISTS dms_reminder_state');
  expect(sql).toContain('UNIQUE (tenant_id, event_key)');
  expect(sql).toContain("kind text NOT NULL CHECK (kind IN ('validity','review'))");
  expect(sql).toContain('ALTER TABLE dms_reminder_state ENABLE ROW LEVEL SECURITY');
  expect(sql).toContain('CREATE POLICY tenant_isolation ON dms_reminder_state');
  expect(sql).toContain("'dms.validity.expiring'");
  expect(sql).toContain("'dms.review.due'");
  expect(sql).toContain("'in_app'");
  expect(sql).not.toMatch(/DROP TABLE|DROP COLUMN|TRUNCATE|DELETE FROM|UPDATE /i);
});

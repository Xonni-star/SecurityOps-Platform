ALTER TABLE watchbook_entries ADD COLUMN IF NOT EXISTS entry_hmac_key_id text;
ALTER TABLE watchbook_revisions ADD COLUMN IF NOT EXISTS integrity_hmac_key_id text;
CREATE INDEX IF NOT EXISTS watchbook_entries_hmac_key_idx ON watchbook_entries(tenant_id,entry_hmac_key_id);
CREATE INDEX IF NOT EXISTS watchbook_revisions_hmac_key_idx ON watchbook_revisions(tenant_id,integrity_hmac_key_id);

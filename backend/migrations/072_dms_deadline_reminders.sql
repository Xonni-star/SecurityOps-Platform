-- Additive Fristen-Erinnerungen für Dokumente. Es wird keine zweite
-- Benachrichtigungs- oder Qualifikationslogik eingeführt; genutzt werden
-- ausschließlich der vorhandene Notification-Provider und die bestehende
-- Auditierung. Die State-Tabelle macht jede Erinnerung je Ereignisschlüssel
-- idempotent. Bestehende Dokumente und Berechtigungen bleiben unverändert.

CREATE TABLE IF NOT EXISTS dms_reminder_state (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  event_key text NOT NULL,
  document_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('validity','review')),
  days integer NOT NULL,
  due_date date NOT NULL,
  event_type text NOT NULL,
  title text NOT NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, event_key),
  FOREIGN KEY (tenant_id, document_id) REFERENCES dms_documents(tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS dms_reminder_state_document_idx
  ON dms_reminder_state(tenant_id, document_id, created_at DESC);

ALTER TABLE dms_reminder_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE dms_reminder_state FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON dms_reminder_state;
CREATE POLICY tenant_isolation ON dms_reminder_state
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Nur In-App-Abonnements werden angelegt. E-Mail/SMS bleiben ausdrücklich
-- abhängig von tatsächlich konfigurierten und getesteten Providern.
INSERT INTO notification_subscriptions(tenant_id,role,event_type,channel)
SELECT t.id,r.role,e.event_type,'in_app'
FROM tenants t
CROSS JOIN (VALUES ('admin'),('operator')) AS r(role)
CROSS JOIN (VALUES ('dms.validity.expiring'),('dms.review.due')) AS e(event_type)
WHERE NOT EXISTS (
  SELECT 1 FROM notification_subscriptions s
  WHERE s.tenant_id=t.id AND s.role=r.role AND s.event_type=e.event_type AND s.channel='in_app'
);

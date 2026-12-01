INSERT INTO permissions(key,description) VALUES
 ('contracts:read','Verträge und SLA-Daten ansehen'),
 ('contracts:write','Verträge und SLA-Daten bearbeiten')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions(role,permission_id)
SELECT 'admin', p.id FROM permissions p WHERE p.key IN ('contracts:read','contracts:write')
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role,permission_id)
SELECT 'reporting_manager', p.id FROM permissions p WHERE p.key IN ('contracts:read','contracts:write')
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions(role,permission_id)
SELECT 'superadmin', p.id FROM permissions p WHERE p.key IN ('contracts:read','contracts:write')
ON CONFLICT DO NOTHING;

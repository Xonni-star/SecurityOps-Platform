import {describe,expect,it} from '@jest/globals';
import {openapi} from '../src/openapi.js';

type Operation = {security?: Array<Record<string, unknown>>;responses?: Record<string,{description?:string}>};
const paths = openapi.paths as unknown as Record<string, Record<string, Operation>>;

describe('object management OpenAPI coverage', () => {
  const endpoints: Array<[string, string, boolean]> = [
    ['/sites/overview-dashboard', 'get', false],
    ['/sites/{id}/object-context', 'get', false],
    ['/sites/{id}/chronicle', 'get', false],
    ['/sites/{id}/shifts/{shiftId}/eligibility', 'get', false],
    ['/sites/{id}/document-requirements', 'post', true],
    ['/sites/{id}/document-requirements/{requirementId}', 'patch', true],
    ['/sites/{id}/document-requirements/{requirementId}', 'delete', true],
    ['/sites/{id}/maintenance-orders', 'get', false],
    ['/sites/{id}/maintenance-orders', 'post', true],
    ['/maintenance-orders/{id}', 'patch', true],
    ['/maintenance-orders/{id}/complete', 'post', true],
    ['/maintenance-orders/{id}/cancel', 'post', true],
    ['/maintenance-orders/{id}/documents', 'post', true],
    ['/maintenance-orders/{id}/documents/{documentId}', 'delete', true],
    ['/dms/documents', 'get', false],
    ['/dms/documents/query', 'get', false],
    ['/dms/documents/export', 'get', false],
    ['/dms/overview', 'get', false],
    ['/dms/documents', 'post', true],
    ['/dms/documents/{documentId}', 'get', false],
    ['/dms/documents/{documentId}', 'patch', true],
    ['/dms/documents/{documentId}', 'delete', true],
    ['/dms/documents/{documentId}/history', 'get', false],
    ['/dms/documents/{documentId}/archive', 'post', true],
    ['/dms/documents/{documentId}/restore', 'post', true],
    ['/dms/documents/{documentId}/request-review', 'post', true],
    ['/dms/documents/{documentId}/approve', 'post', true],
    ['/dms/documents/{documentId}/return-for-revision', 'post', true],
    ['/customers', 'get', false],
    ['/customers/action-list', 'get', false],
    ['/customers/export', 'get', false],
    ['/customers/bulk', 'post', true],
    ['/customers/{id}/profile', 'get', false],
    ['/customers/{id}/tasks', 'post', true],
    ['/customers/{id}/tasks/{taskId}', 'patch', true],
    ['/customer-reports/kinds', 'get', false],
    ['/customer-reports/preview/{kind}', 'get', false],
    ['/customer-reports/management/overview', 'get', false],
    ['/customer-reports/management/integrity', 'get', false],
    ['/customer-reports/management/integrity/check', 'post', true],
    ['/customer-reports/releases', 'post', true],
    ['/customer-reports/releases/{id}/history', 'get', false],
    ['/customer-reports/releases/{id}/export', 'get', false],
    ['/customer-portal/customers', 'get', false],
    ['/customer-portal/releases', 'get', false],
    ['/customer-portal/access', 'get', false],
    ['/customer-portal/access', 'put', true],
    ['/customer-portal/access/{userId}/{customerId}', 'patch', true],
  ];

  it.each(endpoints)('documents %s %s with session security', (path, method, requiresCsrf) => {
    const operation = paths[path]?.[method];
    expect(operation).toBeDefined();
    const security = operation?.security ?? [];
    expect(security.length).toBeGreaterThan(0);
    expect(security[0]).toHaveProperty('sessionCookie');
    if (requiresCsrf) expect(security[0]).toHaveProperty('csrfToken');
  });

  it('documents all server-side customer list parameters and permission headers', () => {
    const parameters = (paths['/customers'].get as unknown as {parameters:Array<{name:string}>}).parameters;
    expect(parameters.map(parameter=>parameter.name)).toEqual(expect.arrayContaining([
      'q','customer_status','risk_classification','priority','account_manager_employee_id','contract_status','active','sort','dir','page','pageSize',
    ]));
    expect(paths['/customers'].get.responses?.['200']?.description).toContain('X-Total-Count');
  });

  it('keeps approval off the generic metadata update description', () => {
    expect(paths['/dms/documents/{documentId}'].patch.summary).toContain('dafür vorgesehenen Workflow-Endpunkte');
    expect(paths['/dms/documents'].post.summary ?? '').toBeTruthy();
  });

  it('documents every metadata patch field, forbidden approval fields and DMS export', () => {
    type Schema = {additionalProperties?: boolean; properties?: Record<string, unknown>};
    const patch = paths['/dms/documents/{documentId}'].patch as unknown as {
      requestBody: {content: {'application/json': {schema: Schema}}};responses: Record<string, {description?: string}>;
    };
    const schema = patch.requestBody.content['application/json'].schema;
    expect(schema.additionalProperties).toBe(false);
    expect(Object.keys(schema.properties ?? {})).toEqual(expect.arrayContaining([
      'title','description','document_number','document_type','site_id','location_id','customer_id','employee_id',
      'customer_document_category','employee_document_category','responsible_employee_id','device_id',
      'nfc_device_id','valid_from','valid_until','review_on','next_review_on','next_action','reason',
    ]));
    expect(Object.keys(schema.properties ?? {})).not.toContain('approval_status');
    expect(Object.keys(patch.responses)).toEqual(expect.arrayContaining(['400', '403', '409']));

    const exportOperation = paths['/dms/documents/export'].get as unknown as {
      parameters: Array<{name: string}>;responses: Record<string, {description?: string}>;
    };
    expect(exportOperation.parameters.map(parameter => parameter.name)).toEqual(expect.arrayContaining([
      'format','q','site_id','location_id','customer_id','employee_id','device_id','nfc_device_id','deadline',
    ]));
    expect(exportOperation.responses['200']?.description).toContain('X-Report-Row-Count');
  });
});

describe('operative control centre and incident management OpenAPI coverage', () => {
  const endpoints: Array<[string, string, boolean]> = [
    ['/operations/control-center', 'get', false],
    ['/operations/control-center/candidates', 'get', false],
    ['/operations/measures', 'get', false],
    ['/operations/measures', 'post', true],
    ['/operations/measures/{id}', 'patch', true],
    ['/einsatz/incidents', 'get', false],
    ['/einsatz/incidents', 'post', true],
    ['/einsatz/incidents/{id}', 'get', false],
    ['/einsatz/incidents/{id}', 'patch', true],
    ['/einsatz/incidents/{id}/status', 'post', true],
    ['/einsatz/incidents/{id}/assignments', 'post', true],
    ['/einsatz/incidents/{id}/documents', 'get', false],
    ['/einsatz/incidents/{id}/documents', 'post', true],
    ['/einsatz/incidents/{id}/documents', 'delete', true],
    ['/einsatz/incidents/{id}/report', 'get', false],
    ['/einsatz/incidents/{id}/report', 'patch', true],
    ['/einsatz/incidents/{id}/escalations', 'get', false],
    ['/einsatz/incidents/{id}/escalations', 'post', true],
    ['/einsatz/alarms', 'get', false],
    ['/einsatz/alarms', 'post', true],
    ['/einsatz/alarms/{id}/acknowledge', 'post', true],
    ['/einsatz/alarms/{id}/resolve', 'post', true],
    ['/einsatz/alarms/{id}/history', 'get', false],
    ['/einsatz/measures', 'get', false],
    ['/einsatz/escalation-rules', 'get', false],
    ['/einsatz/escalation-rules/{id}', 'patch', true],
    ['/einsatz/notifications/{incidentId}', 'get', false],
    ['/einsatz/reports', 'get', false],
  ];

  it.each(endpoints)('documents %s %s with session security', (path, method, requiresCsrf) => {
    const operation = paths[path]?.[method];
    expect(operation).toBeDefined();
    const security = operation?.security ?? [];
    expect(security.length).toBeGreaterThan(0);
    expect(security[0]).toHaveProperty('sessionCookie');
    if (requiresCsrf) expect(security[0]).toHaveProperty('csrfToken');
  });

  it('states that document links never expose DMS blobs and incident closure has conditions', () => {
    expect(paths['/einsatz/incidents/{id}/documents'].post.summary).toMatch(/DMS/);
    expect(paths['/einsatz/incidents/{id}/status'].post.description).toMatch(/Abschlussbedingungen/);
    expect(paths['/operations/measures/{id}'].patch.description).toMatch(/source_open/);
  });
});

describe('key management OpenAPI coverage', () => {
  const endpoints: Array<[string, string, boolean]> = [
    ['/keys', 'get', false],
    ['/keys', 'post', true],
    ['/keys/dashboard', 'get', false],
    ['/keys/action-list', 'get', false],
    ['/keys/export', 'get', false],
    ['/keys/inventory-checks', 'get', false],
    ['/keys/inventory-checks', 'post', true],
    ['/keys/{id}', 'get', false],
    ['/keys/{id}', 'patch', true],
    ['/keys/{id}/issue', 'post', true],
    ['/keys/{id}/return', 'post', true],
    ['/keys/{id}/report-loss', 'post', true],
    ['/keys/{id}/loss-reports/{reportId}', 'patch', true],
    ['/keys/{id}/block', 'post', true],
    ['/keys/{id}/reactivate', 'post', true],
    ['/keys/{id}/history', 'get', false],
    ['/keys/{id}/qr', 'get', false],
    ['/keys/{id}/lost', 'post', true],
    ['/keys/{id}/deactivate', 'post', true],
    ['/key-bundles', 'get', false],
    ['/key-bundles', 'post', true],
    ['/key-bundles/{id}', 'get', false],
    ['/key-bundles/{id}/history', 'get', false],
    ['/key-bundles/{id}/items', 'post', true],
    ['/key-bundles/{id}/items/{keyId}', 'delete', true],
    ['/key-bundles/{id}/deactivate', 'post', true],
    ['/key-bundles/{id}/issue', 'post', true],
    ['/key-bundles/{id}/return', 'post', true],
  ];

  it.each(endpoints)('documents %s %s with session security', (path, method, requiresCsrf) => {
    const operation = paths[path]?.[method];
    expect(operation).toBeDefined();
    const security = operation?.security ?? [];
    expect(security.length).toBeGreaterThan(0);
    expect(security[0]).toHaveProperty('sessionCookie');
    if (requiresCsrf) expect(security[0]).toHaveProperty('csrfToken');
  });

  it('documents all server-side key list filters and pagination headers', () => {
    const parameters = (paths['/keys'].get as unknown as {parameters:Array<{name:string}>}).parameters;
    expect(parameters.map(parameter=>parameter.name)).toEqual(expect.arrayContaining([
      'q','status','key_type','site_id','holder_user_id','holder_employee_id','bundle_id','location','sort','dir','page','pageSize',
    ]));
    expect(paths['/keys'].get.responses?.['200']?.description).toContain('X-Total-Count');
  });

  it('removes the stale keys/bundles paths and keeps the key-bundles paths', () => {
    expect(paths['/keys/bundles']).toBeUndefined();
    expect(paths['/keys/bundles/{id}/return']).toBeUndefined();
    expect(paths['/key-bundles']).toBeDefined();
  });

  it('documents that QR tokens carry no secrets and history endpoints are paginated', () => {
    expect(paths['/keys/{id}/qr'].get.summary).toMatch(/kein Geheimnis/i);
    expect((paths['/keys/{id}/history'].get as unknown as {parameters:Array<{name:string}>}).parameters.map(parameter=>parameter.name)).toEqual(
      expect.arrayContaining(['page','pageSize']),
    );
  });
});

describe('DMS stage 2 OpenAPI coverage', () => {
  type Stage2Operation = {
    summary?: string;
    description?: string;
    security?: Array<Record<string, unknown>>;
    parameters?: Array<{name:string;in?:string;required?:boolean}>;
    requestBody?: {required?:boolean;content:{'application/json':{schema:Record<string, any>}}};
    responses?: Record<string, {description?:string}>;
  };
  const stage2Paths=paths as unknown as Record<string, Record<string, Stage2Operation>>;
  const endpoints:Array<[string,string,boolean]>=[
    ['/dms/deadlines/query','get',false],
    ['/dms/deadlines/history','get',false],
    ['/dms/documents/{documentId}/deadline','patch',true],
    ['/dms/tasks/query','get',false],
    ['/dms/tasks','post',true],
    ['/dms/tasks/{id}','patch',true],
    ['/dms/tasks/{id}/history','get',false],
    ['/dms/quality/query','get',false],
    ['/dms/reports/overview','get',false],
    ['/dms/reports/{kind}/export','get',false],
    ['/dms/archive/query','get',false],
    ['/dms/retention/policies','get',false],
    ['/dms/retention/policies','put',true],
    ['/dms/deletion-requests','post',true],
    ['/dms/deletion-requests/{id}/decision','post',true],
    ['/dms/documents/{documentId}/archive-stage2','post',true],
    ['/dms/documents/{documentId}/restore-stage2','post',true],
    ['/dms/documents/{documentId}/holds','patch',true],
    ['/dms/documents/{documentId}/escalation/acknowledge','post',true],
    ['/dms/reminders/history','get',false],
  ];

  it.each(endpoints)('documents %s %s with session security, parameters and responses', (path, method, requiresCsrf) => {
    const operation=stage2Paths[path]?.[method];
    expect(operation).toBeDefined();
    expect(operation?.security?.[0]).toHaveProperty('sessionCookie');
    if(requiresCsrf)expect(operation?.security?.[0]).toHaveProperty('csrfToken');
    expect(Array.isArray(operation?.parameters)).toBe(true);
    expect(Object.keys(operation?.responses??{}).some(status=>/^2/.test(status))).toBe(true);
  });

  it('documents the consolidated deadline patch with reason, processing status and audit', () => {
    const operation=stage2Paths['/dms/documents/{documentId}/deadline'].patch;
    const schema=operation.requestBody!.content['application/json'].schema;
    expect(operation.requestBody!.required).toBe(true);
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toEqual(expect.arrayContaining(['reason']));
    expect(Object.keys(schema.properties)).toEqual(expect.arrayContaining([
      'valid_until','review_on','next_review_on','next_action','deputy_employee_id','reason','processing_status',
    ]));
    expect(operation.parameters?.map(parameter=>parameter.name)).toEqual(['documentId']);
    expect(operation.description).toContain('dms.deadline.changed');
    expect(Object.keys(operation.responses!)).toEqual(expect.arrayContaining(['400','404','409']));
  });

  it('documents task creation, completion conditions and history', () => {
    const create=stage2Paths['/dms/tasks'].post;
    const createSchema=create.requestBody!.content['application/json'].schema;
    expect(createSchema.required).toEqual(expect.arrayContaining(['title','document_id']));
    expect(Object.keys(createSchema.properties)).toEqual(expect.arrayContaining(['source_type','priority','assigned_employee_id','affected_employee_ids']));
    expect(Object.keys(create.responses!)).toEqual(expect.arrayContaining(['200','201','400']));
    const patch=stage2Paths['/dms/tasks/{id}'].patch;
    expect(patch.requestBody!.content['application/json'].schema.minProperties).toBe(1);
    expect(patch.description).toContain('Abschlusskommentar');
    expect(Object.keys(patch.responses!)).toEqual(expect.arrayContaining(['400','409']));
    expect(stage2Paths['/dms/tasks/{id}/history'].get.parameters?.map(parameter=>parameter.name)).toEqual(['id']);
  });

  it('documents server-side report filters, headers and the 5000 row limit', () => {
    expect(stage2Paths['/dms/reports/overview'].get.description).toContain('5000');
    const exportOperation=stage2Paths['/dms/reports/{kind}/export'].get;
    const names=exportOperation.parameters!.map(parameter=>parameter.name);
    expect(names).toEqual(expect.arrayContaining([
      'kind','format','from','to','site_id','customer_id','location_id','employee_id',
      'responsible_employee_id','document_type','approval_status','deadline','quality',
    ]));
    expect(exportOperation.parameters!.find(parameter=>parameter.name==='format')?.required).toBe(true);
    expect(exportOperation.responses!['200'].description).toContain('X-Report-Row-Count');
    expect(exportOperation.responses!['200'].description).toContain('X-Report-Total');
    expect(exportOperation.responses!['200'].description).toContain('X-Report-Truncated');
    expect(exportOperation.description).toContain('5000');
  });

  it('documents shared archive transitions, retention decisions and holds', () => {
    for(const path of ['/dms/documents/{documentId}/archive-stage2','/dms/documents/{documentId}/restore-stage2']){
      const operation=stage2Paths[path].post;
      expect(operation.description).toContain('changeDocumentState');
      expect(operation.requestBody!.required).toBe(true);
      expect(operation.requestBody!.content['application/json'].schema.required).toContain('reason');
      expect(Object.keys(operation.responses!)).toEqual(expect.arrayContaining(['400','403','404','409']));
    }
    const policy=stage2Paths['/dms/retention/policies'].put;
    expect(policy.requestBody!.content['application/json'].schema.required).toEqual(expect.arrayContaining(['name','retention_days']));
    expect(Object.keys(policy.requestBody!.content['application/json'].schema.properties)).toEqual(expect.arrayContaining([
      'document_type','start_basis','legal_hold','deletion_hold','responsible_employee_id','enabled',
    ]));
    const decision=stage2Paths['/dms/deletion-requests/{id}/decision'].post;
    expect(decision.description).toContain('irreversible_deletion=false');
    expect(Object.keys(decision.responses!)).toEqual(expect.arrayContaining(['200','404','409']));
    const holds=stage2Paths['/dms/documents/{documentId}/holds'].patch;
    expect(holds.requestBody!.content['application/json'].schema.required).toEqual(expect.arrayContaining([
      'legal_hold','deletion_hold','reason',
    ]));
  });

  it('documents paginated dead-line, archive, quality and reminder reads', () => {
    expect(stage2Paths['/dms/deadlines/query'].get.parameters?.map(parameter=>parameter.name)).toEqual(expect.arrayContaining([
      'page','page_size','deadline','document_id',
    ]));
    expect(stage2Paths['/dms/tasks/query'].get.parameters?.map(parameter=>parameter.name)).toEqual(expect.arrayContaining([
      'page','page_size','status','document_id','assigned','source_type',
    ]));
    expect(stage2Paths['/dms/quality/query'].get.parameters?.map(parameter=>parameter.name)).toEqual(expect.arrayContaining(['page','page_size','quality']));
    expect(stage2Paths['/dms/archive/query'].get.parameters?.map(parameter=>parameter.name)).toEqual(expect.arrayContaining(['page','page_size','status']));
    const reminders=stage2Paths['/dms/reminders/history'].get;
    expect(reminders.parameters?.map(parameter=>parameter.name)).toEqual(expect.arrayContaining(['document_id','page','page_size']));
    expect(reminders.description).toContain('delivered');
    expect(reminders.responses!['200'].description).toContain('X-Total-Count');
  });
});

describe('customer report enterprise OpenAPI coverage', () => {
  it('documents server-side portal identity, immutable history and export headers', () => {
    expect(paths['/customer-portal/releases'].get.description).toContain('customer_id');
    expect(paths['/customer-reports/releases/{id}/history'].get.summary).toContain('Statushistorie');
    expect(paths['/customer-reports/releases/{id}/export'].get.description).toContain('X-Report-Export-Version');
    expect(paths['/customer-portal/access'].get.description).toContain('account_security:manage');
    expect(paths['/customer-portal/access'].put.description).toContain('account_security:manage');
    expect(paths['/customer-portal/customers'].get.description).toContain('aktiven Datenbankzuordnungen');
    expect(paths['/customer-reports/management/integrity/check'].post.description).toContain('wait=false');
    expect(paths['/customer-reports/management/overview'].get.description).toContain('ohne eigenen Reporting-Store');
  });
});

describe('watchbook security hardening OpenAPI coverage', () => {
  type WatchbookOperation = {
    summary?: string;
    description?: string;
    security?: Array<Record<string, unknown>>;
    requestBody?: {required?: boolean; content: {'application/json': {schema: Record<string, any>}}};
    responses?: Record<string, {description?: string; content?: {'application/json': {schema: Record<string, any>}}}>;
  };
  const watchbookPaths = paths as unknown as Record<string, Record<string, WatchbookOperation>>;
  const components = openapi.components as unknown as {schemas: Record<string, Record<string, any>>};
  const endpoints: Array<[string, string, boolean]> = [
    ['/watchbook/summary', 'get', false],
    ['/watchbook/export', 'get', false],
    ['/watchbook/users', 'get', false],
    ['/watchbook/measures', 'get', false],
    ['/watchbook/measures', 'post', true],
    ['/watchbook/measures/{id}', 'patch', true],
    ['/watchbook/measures/{id}/history', 'get', false],
    ['/watchbook/entries', 'get', false],
    ['/watchbook/entries', 'post', true],
    ['/watchbook/entries/{id}', 'get', false],
    ['/watchbook/entries/{id}/history', 'get', false],
    ['/watchbook/entries/{id}/integrity', 'get', false],
    ['/watchbook/entries/{id}/corrections', 'post', true],
    ['/watchbook/entries/{id}/documents', 'get', false],
    ['/watchbook/entries/{id}/documents', 'post', true],
    ['/watchbook/entries/{id}/handover-links', 'get', false],
    ['/watchbook/entries/{id}/handover-links', 'post', true],
    ['/watchbook/integrity', 'get', false],
  ];

  it.each(endpoints)('documents %s %s with session security and denial responses', (path, method, requiresCsrf) => {
    const operation = watchbookPaths[path]?.[method];
    expect(operation).toBeDefined();
    expect(operation?.security?.[0]).toHaveProperty('sessionCookie');
    if (requiresCsrf) expect(operation?.security?.[0]).toHaveProperty('csrfToken');
    expect(Object.keys(operation?.responses ?? {})).toEqual(expect.arrayContaining(['401', '403']));
  });

  it('documents all watchbook reason codes and the audited actions', () => {
    expect(components.schemas.WatchbookReasonCode.enum).toEqual(expect.arrayContaining([
      'WATCHBOOK_UNAUTHENTICATED', 'WATCHBOOK_FORBIDDEN', 'WATCHBOOK_ENTRY_NOT_FOUND',
      'WATCHBOOK_REVISION_CONFLICT', 'SYNC_RECEIPT_OWNER_MISMATCH', 'SYNC_HASH_MISMATCH',
    ]));
    expect(components.schemas.WatchbookAction.enum).toEqual(expect.arrayContaining([
      'read', 'history', 'integrity', 'create', 'correct', 'close', 'category:write', 'priority:write',
      'attach:read', 'attach:write', 'link:read', 'link:write', 'measure',
    ]));
    expect(components.schemas.WatchbookError.properties.reason_code.enum).toEqual(components.schemas.WatchbookReasonCode.enum);
  });

  it('documents grouped integrity response fields without exposing hash values', () => {
    const summary = components.schemas.WatchbookIntegritySummary;
    expect(summary.required).toEqual(expect.arrayContaining([
      'valid', 'hashChainValid', 'authenticated', 'hmacAvailable',
      'checked_entries', 'checked_revisions', 'invalid', 'issues', 'status_counts', 'scope',
    ]));
    expect(components.schemas.WatchbookIntegrityStatus.enum).toEqual([
      'valid', 'invalid', 'unverifiable', 'missing_hash', 'hmac_unavailable',
    ]);
    expect(Object.keys(components.schemas.WatchbookIntegrityStatusCounts.properties)).toEqual(expect.arrayContaining([
      'valid', 'invalid', 'unverifiable', 'missing_hash', 'hmac_unavailable',
    ]));
    expect(summary.properties.scope.enum).toEqual(['tenant', 'restricted']);
    expect(watchbookPaths['/watchbook/integrity'].get.description).toContain('watchbook:integrity:read');
    expect(watchbookPaths['/watchbook/integrity'].get.description).toContain('hashChainValid');
    expect(watchbookPaths['/watchbook/integrity'].get.description).toContain('status_counts');
    expect(watchbookPaths['/watchbook/integrity'].get.responses?.['200']?.content?.['application/json'].schema.$ref)
      .toBe('#/components/schemas/WatchbookIntegritySummary');
  });

  it('documents entry integrity first failure with null hash values', () => {
    const entry = components.schemas.WatchbookEntryIntegrity;
    expect(entry.required).toEqual(expect.arrayContaining([
      'valid', 'checked_revisions', 'first_failure', 'status_counts', 'hmac_available', 'authenticated',
    ]));
    const failure = entry.properties.first_failure;
    expect(failure.required).toEqual([
      'kind', 'revision_id', 'revision_no', 'status', 'reason', 'expected_hash', 'actual_hash',
    ]);
    expect(failure.properties.expected_hash.enum).toEqual([null]);
    expect(failure.properties.actual_hash.enum).toEqual([null]);
    const description = watchbookPaths['/watchbook/entries/{id}/integrity'].get.description ?? '';
    expect(description).toContain('hmac_unavailable');
    expect(description).toContain('authenticated');
    expect(description).toContain('WATCHBOOK_HASH_SECRET');
  });

  it('documents correction locking, conflict and audit redaction', () => {
    const correction = watchbookPaths['/watchbook/entries/{id}/corrections'].post;
    expect(correction.requestBody?.required).toBe(true);
    expect(correction.requestBody?.content['application/json'].schema.required).toContain('reason');
    expect(Object.keys(correction.requestBody?.content['application/json'].schema.properties ?? {}))
      .toEqual(expect.arrayContaining(['reason', 'expected_revision_no']));
    expect(correction.description).toContain('FOR UPDATE');
    expect(correction.description).toContain('reason_provided=true');
    expect(correction.responses?.['409']?.description).toContain('WATCHBOOK_REVISION_CONFLICT');
  });

  it('documents create replay authorization and sync conflict reason codes', () => {
    const create = watchbookPaths['/watchbook/entries'].post;
    expect(create.requestBody?.required).toBe(true);
    expect(Object.keys(create.requestBody?.content['application/json'].schema.properties ?? {}))
      .toEqual(expect.arrayContaining(['site_id', 'client_entry_id', 'conflict_strategy']));
    expect(create.description).toContain('SYNC_RECEIPT_OWNER_MISMATCH');
    expect(create.responses?.['403']?.description).toContain('SYNC_RECEIPT_OWNER_MISMATCH');
    expect(create.responses?.['409']?.description).toContain('SYNC_HASH_MISMATCH');
    expect(create.parameters?.map(parameter => parameter.name)).toEqual(expect.arrayContaining(['Idempotency-Key']));
    expect(watchbookPaths['/watchbook/entries/{id}/history'].get.responses?.['404']?.description)
      .toContain('WATCHBOOK_ENTRY_NOT_FOUND');
  });
});

describe('P3 watchbook operations OpenAPI coverage', () => {
  type P3Operation = {
    summary?: string;
    description?: string;
    security?: Array<Record<string, unknown>>;
    parameters?: Array<{name:string;in?:string;schema?:Record<string, any>}>;
    requestBody?: {required?:boolean; content:{'application/json':{schema:Record<string, any>}}};
    responses?: Record<string, {description?:string; content?:{'application/json':{schema:Record<string, any>}}}>;
  };
  const p3Paths=paths as unknown as Record<string, Record<string, P3Operation>>;
  const components = openapi.components as unknown as {schemas: Record<string, Record<string, any>>};
  const endpoints:Array<[string,string,boolean]>=[
    ['/watchbook/tasks','get',false],
    ['/watchbook/tasks/{id}','patch',true],
    ['/watchbook/tasks/{id}/history','get',false],
    ['/watchbook/tasks/{id}/escalate','post',true],
    ['/watchbook/incident-options','get',false],
    ['/watchbook/incidents','get',false],
    ['/watchbook/entries/{id}/incidents','get',false],
    ['/watchbook/entries/{id}/incidents','post',true],
    ['/watchbook/incidents','post',true],
    ['/watchbook/handovers','get',false],
    ['/watchbook/handovers/{id}/sections','get',false],
    ['/watchbook/entries/{id}/handover-sections','get',false],
    ['/watchbook/entries/{id}/handover-sections','post',true],
    ['/watchbook/handover-sections/{id}/confirm','post',true],
    ['/watchbook/due','get',false],
    ['/watchbook/reports','get',false],
  ];
  const mutations=endpoints.filter(([, ,requiresCsrf])=>requiresCsrf);
  const operationFor=(path:string,method:string):P3Operation=>{
    const operation=p3Paths[path]?.[method];
    expect(operation).toBeDefined();
    return operation!;
  };
  const parameterNames=(path:string,method:string)=>
    (operationFor(path,method).parameters??[]).map(parameter=>parameter.name);
  const responseText=(path:string,method:string)=>
    JSON.stringify(operationFor(path,method).responses??{});

  it.each(endpoints)('documents %s %s with session security and centralized authorization', (path, method, requiresCsrf) => {
    const operation=operationFor(path,method);
    expect(operation.security?.[0]).toHaveProperty('sessionCookie');
    if(requiresCsrf)expect(operation.security?.[0]).toHaveProperty('csrfToken');
    expect(Object.keys(operation.responses??{})).toEqual(expect.arrayContaining(['401','403']));
    expect(operation.description).toContain('Zentrale Autorisierung');
    expect(operation.description).toContain('watchbook:read/watchbook:write');
    expect(operation.description).toContain('incidents:read/incidents:write');
    expect(operation.description).toContain('operations_measures:write');
    expect(operation.description).toContain('watchbook:link:read');
    expect(operation.description).toContain('Frontend-Berechtigungen');
    expect(operation.description).toContain('site_id=NULL');
    if(path.includes('{id}'))expect(parameterNames(path,method)).toContain('id');
  });

  it('documents CSRF, idempotency headers and fresh replay authorization on every mutation', () => {
    for(const [path,method] of mutations){
      const operation=operationFor(path,method);
      expect(operation.security?.[0]).toHaveProperty('csrfToken');
      expect(operation.requestBody?.required).toBe(true);
      expect(parameterNames(path,method)).toEqual(expect.arrayContaining(['Idempotency-Key']));
      expect(operation.parameters?.find(parameter=>parameter.name==='Idempotency-Key')?.in).toBe('header');
      expect(operation.description).toContain('Idempotenz über Idempotency-Key');
      expect(operation.description).toContain('client_mutation_id');
      expect(operation.description).toContain('Replays werden frisch reautorisiert');
      expect(operation.description).toContain('watchbook.sync.conflict');
      expect(operation.responses?.['403']?.description).toContain('WATCHBOOK_FORBIDDEN');
    }
    expect(Object.keys(p3Paths['/watchbook/tasks/{id}'])).toEqual(['patch']);
    expect(Object.keys(p3Paths['/watchbook/handover-sections/{id}/confirm'])).toEqual(['post']);
  });

  it('documents all server-side task filters, statuses and paging headers', () => {
    expect(parameterNames('/watchbook/tasks','get')).toEqual(expect.arrayContaining([
      'mine','assigned_user_id','status','overdue','escalated','due_from','due_to','q','sort','dir','page','pageSize',
    ]));
    const taskOperation=operationFor('/watchbook/tasks','get');
    const taskParameter=(name:string)=>taskOperation.parameters!.find(parameter=>parameter.name===name)!;
    expect(taskParameter('status').schema?.enum).toEqual([
      'open','in_progress','on_hold','waiting_document','waiting_approval','done','cancelled',
    ]);
    expect(taskParameter('sort').schema?.enum).toEqual(['due','priority','status','created']);
    expect(taskParameter('dir').schema?.enum).toEqual(['asc','desc']);
    expect(taskParameter('q').schema?.maxLength).toBe(200);
    expect(taskParameter('due_from').schema?.format).toBe('date-time');
    expect(taskParameter('due_to').schema?.format).toBe('date-time');
    expect(taskParameter('page').schema?.minimum).toBe(1);
    expect(taskParameter('pageSize').schema?.maximum).toBe(200);
    expect(taskOperation.responses?.['200']?.description).toEqual(expect.stringContaining('X-Total-Count'));
    for(const header of ['X-Page-Count','X-Page','X-Page-Size'])
      expect(taskOperation.responses?.['200']?.description).toContain(header);
  });

  it('documents incident and handover filters, statuses and paging headers', () => {
    expect(parameterNames('/watchbook/incidents','get')).toEqual(expect.arrayContaining([
      'entry_id','site_id','status','escalated','q','from','to','sort','dir','page','pageSize',
    ]));
    expect(parameterNames('/watchbook/handovers','get')).toEqual(expect.arrayContaining([
      'status','site_id','entry_id','q','page','pageSize',
    ]));
    const incidents=operationFor('/watchbook/incidents','get');
    const handovers=operationFor('/watchbook/handovers','get');
    expect(incidents.parameters!.find(parameter=>parameter.name==='status')?.schema?.enum).toEqual([
      'initiated','en_route','on_site','completed','cancelled',
    ]);
    expect(incidents.parameters!.find(parameter=>parameter.name==='sort')?.schema?.enum).toEqual([
      'created','priority','status','due',
    ]);
    expect(incidents.parameters!.find(parameter=>parameter.name==='from')?.schema?.format).toBe('date-time');
    expect(handovers.parameters!.find(parameter=>parameter.name==='status')?.schema?.enum).toEqual([
      'open','confirmed','voided',
    ]);
    for(const operation of [incidents,handovers]){
      for(const header of ['X-Total-Count','X-Page-Count','X-Page','X-Page-Size'])
        expect(operation.responses?.['200']?.description).toContain(header);
    }
  });

  it('documents mutation bodies with UUID, length and date constraints', () => {
    const patch=operationFor('/watchbook/tasks/{id}','patch').requestBody!.content['application/json'].schema;
    expect(patch.additionalProperties).toBe(false);
    expect(patch.minProperties).toBe(1);
    expect(Object.keys(patch.properties)).toEqual(expect.arrayContaining([
      'status','assigned_user_id','due_at','completion_comment','exception_reason','client_mutation_id',
    ]));
    expect(patch.properties.assigned_user_id.nullable).toBe(true);
    expect(patch.properties.due_at.nullable).toBe(true);
    expect(patch.properties.due_at.format).toBe('date-time');
    expect(patch.properties.completion_comment.maxLength).toBe(2000);
    expect(patch.properties.exception_reason.minLength).toBe(10);
    expect(patch.properties.exception_reason.maxLength).toBe(2000);
    expect(patch.properties.client_mutation_id.format).toBe('uuid');

    const escalation=operationFor('/watchbook/tasks/{id}/escalate','post').requestBody!.content['application/json'].schema;
    expect(escalation.required).toEqual(expect.arrayContaining(['level','reason']));
    expect(escalation.properties.level.enum).toEqual([1,2,3]);
    expect(escalation.properties.reason.minLength).toBe(10);
    expect(escalation.properties.reason.maxLength).toBe(2000);
    expect(escalation.properties.notify.default).toBe(true);

    const link=operationFor('/watchbook/entries/{id}/incidents','post').requestBody!.content['application/json'].schema;
    expect(link.properties.incident_id.format).toBe('uuid');
    expect(link.properties.category.enum).toEqual(['related','caused','resulted_in','evidence']);
    expect(link.properties.category.default).toBe('related');
    expect(link.properties.note.maxLength).toBe(2000);

    const create=operationFor('/watchbook/incidents','post').requestBody!.content['application/json'].schema;
    expect(create.required).toEqual(expect.arrayContaining(['entry_id','incident_type_code','priority_id','description']));
    expect(create.properties.incident_type_code.maxLength).toBe(120);
    expect(create.properties.description.maxLength).toBe(5000);
    expect(create.properties.site_id.nullable).toBe(true);
    expect(create.properties.employee_id.nullable).toBe(true);
    expect(create.properties.due_at.format).toBe('date-time');

    const section=operationFor('/watchbook/entries/{id}/handover-sections','post').requestBody!.content['application/json'].schema;
    expect(Object.keys(section.properties)).toEqual(expect.arrayContaining([
      'handover_id','section_code','state','content','offered_measure_ids','offered_incident_ids',
      'question','answer','exception_reason','client_mutation_id',
    ]));
    expect(section.properties.section_code.enum).toEqual([
      'situation','measures','incidents','open_points','questions','decisions','exceptions',
    ]);
    expect(section.properties.state.enum).toEqual(['draft','confirmed','supplemented','answered','exception']);
    expect(section.properties.state.default).toBe('draft');
    expect(section.properties.content.type).toBe('object');
    expect(section.properties.offered_measure_ids.maxItems).toBe(200);
    expect(section.properties.offered_incident_ids.maxItems).toBe(200);
    expect(section.properties.question.maxLength).toBe(2000);
    expect(section.properties.answer.maxLength).toBe(4000);
    expect(section.properties.exception_reason.minLength).toBe(10);

    const confirm=operationFor('/watchbook/handover-sections/{id}/confirm','post').requestBody!.content['application/json'].schema;
    expect(confirm.properties.state.enum).toEqual(['confirmed','answered','supplemented']);
    expect(confirm.properties.exception_reason.minLength).toBe(10);
  });

  it('documents every new reason code in responses and in the shared error schema', () => {
    const reasonCodes=[
      'WATCHBOOK_TASK_NOT_FOUND','WATCHBOOK_MUTATION_ID_REQUIRED','WATCHBOOK_MUTATION_ID_MISMATCH',
      'WATCHBOOK_SOURCE_OPEN','WATCHBOOK_INCIDENT_NOT_FOUND','WATCHBOOK_HANDOVER_NOT_FOUND',
      'WATCHBOOK_HANDOVER_SECTION_NOT_FOUND','WATCHBOOK_HANDOVER_OFFER_INVALID',
      'SYNC_RECEIPT_OWNER_MISMATCH','SYNC_ACTION_MISMATCH','SYNC_HASH_MISMATCH','SYNC_IN_PROGRESS',
      'SYNC_INVALID_CONFLICT_STRATEGY',
    ];
    expect(components.schemas.WatchbookReasonCode.enum).toEqual(expect.arrayContaining(reasonCodes));
    expect(components.schemas.WatchbookError.properties.reason_code.enum).toEqual(components.schemas.WatchbookReasonCode.enum);
    expect(components.schemas.WatchbookAction.enum).toEqual(expect.arrayContaining([
      'task:read','task:write','incident:read','incident:write','handover:read','handover:write','escalation:write',
    ]));
    const documented=endpoints.map(([path,method])=>responseText(path,method)).join(' ');
    for(const code of reasonCodes)expect(documented).toContain(code);

    expect(operationFor('/watchbook/tasks/{id}','patch').responses?.['400']?.description)
      .toContain('WATCHBOOK_MUTATION_ID_REQUIRED');
    expect(operationFor('/watchbook/tasks/{id}','patch').responses?.['400']?.description)
      .toContain('WATCHBOOK_MUTATION_ID_MISMATCH');
    expect(operationFor('/watchbook/tasks/{id}','patch').responses?.['404']?.description)
      .toContain('WATCHBOOK_TASK_NOT_FOUND');
    expect(operationFor('/watchbook/tasks/{id}','patch').responses?.['409']?.description)
      .toContain('WATCHBOOK_SOURCE_OPEN');
    expect(operationFor('/watchbook/entries/{id}/incidents','post').responses?.['404']?.description)
      .toContain('WATCHBOOK_INCIDENT_NOT_FOUND');
    expect(operationFor('/watchbook/entries/{id}/handover-sections','post').responses?.['400']?.description)
      .toContain('WATCHBOOK_HANDOVER_OFFER_INVALID');
    expect(operationFor('/watchbook/handovers/{id}/sections','get').responses?.['404']?.description)
      .toContain('WATCHBOOK_HANDOVER_NOT_FOUND');
    expect(operationFor('/watchbook/handover-sections/{id}/confirm','post').responses?.['404']?.description)
      .toContain('WATCHBOOK_HANDOVER_SECTION_NOT_FOUND');
    for(const code of ['SYNC_RECEIPT_OWNER_MISMATCH','SYNC_ACTION_MISMATCH','SYNC_HASH_MISMATCH','SYNC_IN_PROGRESS'])
      expect(operationFor('/watchbook/tasks/{id}/escalate','post').responses?.['409']?.description).toContain(code);
  });

  it('documents closure conditions, redacted audits and append-only handover revisions', () => {
    const patch=operationFor('/watchbook/tasks/{id}','patch');
    expect(patch.description).toContain('Abschlussbedingung');
    expect(patch.description).toContain('geschlossen ist oder eine begründete Ausnahme mit mindestens 10 Zeichen');
    expect(patch.description).toContain('watchbook.task.changed');
    expect(patch.description).toContain('exception=true');
    expect(patch.description).toContain('niemals den Klartext');

    const escalation=operationFor('/watchbook/tasks/{id}/escalate','post').description ?? '';
    expect(escalation).toContain('Eskalationsstufen 1..3');
    expect(escalation).toContain('12 Stunden');
    expect(escalation).toContain('4 Stunden');
    expect(escalation).toContain('1 Stunde');
    expect(escalation).toContain('watchbook.task.escalated');
    expect(escalation).toContain('deterministischen event key');
    expect(escalation).toContain('reason_provided=true');

    for(const [path,method] of [
      ['/watchbook/handovers/{id}/sections','get'],
      ['/watchbook/entries/{id}/handover-sections','get'],
      ['/watchbook/entries/{id}/handover-sections','post'],
      ['/watchbook/handover-sections/{id}/confirm','post'],
    ] as Array<[string,string]>){
      const description=operationFor(path,method).description ?? '';
      expect(description.toLowerCase()).toContain('append-only');
    }
    expect(operationFor('/watchbook/handovers/{id}/sections','get').description)
      .toContain('keinen Update- oder Delete-Endpunkt');
    expect(operationFor('/watchbook/entries/{id}/handover-sections','post').description).toContain('neue Revision');
    expect(operationFor('/watchbook/handover-sections/{id}/confirm','post').description).toContain('watchbook.handover.confirmed');
    expect(Object.keys(p3Paths['/watchbook/entries/{id}/handover-sections']).sort()).toEqual(['get','post']);
  });

  it('documents due items and real-data report KPIs', () => {
    expect(parameterNames('/watchbook/due','get')).toEqual(expect.arrayContaining(['overdue','escalated','limit']));
    const due=operationFor('/watchbook/due','get');
    expect(due.parameters!.find(parameter=>parameter.name==='limit')?.schema).toMatchObject({minimum:1,maximum:200,default:100});
    const dueItem=components.schemas.WatchbookDueItem;
    expect(Object.keys(dueItem.properties)).toEqual(expect.arrayContaining([
      'type','id','title','due_at','status','escalation_level','entry_id','site_name','assignee_email','exception_reason',
    ]));
    expect(dueItem.properties.type.enum).toEqual(['measure','incident']);
    expect(components.schemas.WatchbookDueResponse.properties.items.items.$ref)
      .toBe('#/components/schemas/WatchbookDueItem');

    const reports=operationFor('/watchbook/reports','get');
    expect(reports.description).toContain('keine Demo-, Beispiel- oder Between-Werte');
    expect(components.schemas.WatchbookReports.required).toEqual(expect.arrayContaining([
      'entries','tasks','incidents','handovers','by_site',
    ]));
    expect(Object.keys(components.schemas.WatchbookReports.properties)).toEqual(expect.arrayContaining([
      'entries','tasks','incidents','handovers','by_site',
    ]));
    expect(reports.responses?.['200']?.content?.['application/json'].schema.$ref)
      .toBe('#/components/schemas/WatchbookReports');
  });
});

describe('watchbook intelligence OpenAPI coverage', () => {
  type IntelligenceOperation = {
    summary?: string;
    description?: string;
    security?: Array<Record<string, unknown>>;
    parameters?: Array<{name:string;in?:string;required?:boolean;schema?:Record<string,any>;description?:string}>;
    requestBody?: {required?:boolean; content:{'application/json':{schema:Record<string, any>}}};
    responses?: Record<string, {description?:string; content?:Record<string,{schema:Record<string, any>}>}>;
  };
  const iPaths = paths as unknown as Record<string, Record<string, IntelligenceOperation>>;
  const components = openapi.components as unknown as {schemas: Record<string, Record<string, any>>};
  const endpoints: Array<[string, string, boolean]> = [
    ['/watchbook/intelligence/access', 'get', false],
    ['/watchbook/intelligence/filters', 'get', false],
    ['/watchbook/intelligence/overview', 'get', false],
    ['/watchbook/intelligence/security', 'get', false],
    ['/watchbook/intelligence/incidents', 'get', false],
    ['/watchbook/intelligence/actions', 'get', false],
    ['/watchbook/intelligence/sites', 'get', false],
    ['/watchbook/intelligence/workload', 'get', false],
    ['/watchbook/intelligence/handovers', 'get', false],
    ['/watchbook/intelligence/escalations', 'get', false],
    ['/watchbook/intelligence/integrity', 'get', false],
    ['/watchbook/intelligence/anomalies', 'get', false],
    ['/watchbook/intelligence/templates', 'get', false],
    ['/watchbook/intelligence/templates', 'post', true],
    ['/watchbook/intelligence/templates/{id}', 'patch', true],
    ['/watchbook/intelligence/templates/{id}', 'delete', true],
    ['/watchbook/intelligence/reports', 'get', false],
    ['/watchbook/intelligence/reports', 'post', true],
    ['/watchbook/intelligence/reports/{id}', 'get', false],
    ['/watchbook/intelligence/reports/{id}/export', 'get', false],
  ];

  it.each(endpoints)('documents %s %s with session security and required responses', (path, method, requiresCsrf) => {
    const operation = iPaths[path]?.[method];
    expect(operation).toBeDefined();
    expect(operation?.security?.[0]).toHaveProperty('sessionCookie');
    if (requiresCsrf) expect(operation?.security?.[0]).toHaveProperty('csrfToken');
    else expect(operation?.security?.[0]).not.toHaveProperty('csrfToken');
    const statuses = Object.keys(operation?.responses ?? {});
    expect(statuses.some(s => ['200','201','204'].includes(s))).toBe(true);
    expect(statuses).toEqual(expect.arrayContaining(['401','403']));
    const hasFilters = (operation?.parameters ?? []).some(p => ['preset','from','to','site_id','category','priority','status','granularity','compare','page','pageSize','format'].includes(p.name));
    const hasBody = Boolean(operation?.requestBody);
    if (hasFilters || hasBody) expect(statuses).toContain('400');
  });

  it('documents intelligence filter parameters, drilldown and comparison', () => {
    const overview = iPaths['/watchbook/intelligence/overview'].get;
    const paramNames = (overview.parameters ?? []).map(p => p.name);
    expect(paramNames).toEqual(expect.arrayContaining([
      'preset','from','to','site_id','category','priority','status','granularity','compare','page','pageSize',
    ]));
    expect(overview.description).toContain('Vorzeitraumvergleich');
    expect(overview.description).toContain('Datenlage unvollständig');
    expect(overview.description).toContain('Drilldown');
    expect(components.schemas.WatchbookIntelligenceOverview.required).toEqual(expect.arrayContaining(['drilldown','security','sources','kpis']));
    expect(components.schemas.WatchbookIntelligenceOverview.properties.drilldown.description).toContain('Drilldown');
  });

  it('documents CSV export hardening, PDF architecture and incomplete data status', () => {
    const exportOp = iPaths['/watchbook/intelligence/reports/{id}/export'].get;
    const format = (exportOp.parameters ?? []).find(p => p.name === 'format');
    expect(format?.required).toBe(true);
    expect(format?.schema?.enum).toEqual(['pdf', 'csv']);
    expect(exportOp.description).toContain('UTF-8');
    expect(exportOp.description).toContain('BOM');
    expect(exportOp.description).toContain('Formelinjektionsschutz');
    expect(exportOp.description).toContain('= + - @');
    expect(exportOp.description).toContain('pdfReportLines');
    expect(exportOp.description).toContain('Snapshot');
    expect(components.schemas.WatchbookIntelligenceSecurity.properties.status.enum).toContain('Datenlage unvollständig');
  });

  it('documents tenant/site isolation, permissions, scopes and report template/run schemas', () => {
    for (const [path, method] of endpoints) {
      const op = iPaths[path][method];
      const text = `${op.summary ?? ''} ${op.description ?? ''}`;
      expect(text).toMatch(/Berechtigung|Autorisierung|Scope|reports:read|reporting_intelligence|watchbook:read/);
      expect(text).toMatch(/Tenant|Mandant|Objekt-Scope|site/i);
    }
    expect(components.schemas.WatchbookIntelligenceTemplate.required).toEqual(expect.arrayContaining(['id','name','report_type','sections','filters','options']));
    expect(components.schemas.WatchbookIntelligenceReportRun.required).toEqual(expect.arrayContaining(['report_type']));
    expect(components.schemas.WatchbookIntelligenceReport).toBeDefined();
  });
});

describe('customer reporting center P5 OpenAPI coverage', () => {
  const endpoints: Array<[string, string, boolean]> = [
    ['/customer-reports/types', 'get', false],
    ['/customer-reports/dashboard', 'get', false],
    ['/customer-reports/templates', 'get', false],
    ['/customer-reports/templates', 'post', true],
    ['/customer-reports/templates/{id}', 'get', false],
    ['/customer-reports/templates/{id}', 'patch', true],
    ['/customer-reports/templates/{id}/duplicate', 'post', true],
    ['/customer-reports/templates/{id}/archive', 'post', true],
    ['/customer-reports/templates/{id}/default', 'post', true],
    ['/customer-reports/templates/{id}/preview', 'post', true],
    ['/customer-reports/releases/pdf-preview', 'post', true],
    ['/customer-reports/releases/generate', 'post', true],
    ['/customer-reports/releases/{id}/new-version', 'post', true],
    ['/customer-reports/releases/{id}/archive', 'post', true],
    ['/customer-reports/releases/{id}/send', 'post', true],
    ['/customer-reports/releases/{id}/pdf', 'get', false],
    ['/customer-reports/releases/{id}/deliveries', 'get', false],
    ['/customer-reports/deliveries', 'get', false],
    ['/customer-reports/archive', 'get', false],
    ['/customer-reports/schedules', 'get', false],
    ['/customer-reports/schedules', 'post', true],
    ['/customer-reports/schedules/{id}', 'patch', true],
    ['/customer-reports/schedules/{id}', 'delete', true],
    ['/customer-reports/schedules/{id}/runs', 'get', false],
    ['/customer-reports/schedules/{id}/run', 'post', true],
  ];

  it.each(endpoints)('documents %s %s with session security', (path, method, requiresCsrf) => {
    const operation = paths[path]?.[method];
    expect(operation).toBeDefined();
    const security = operation?.security ?? [];
    expect(security.length).toBeGreaterThan(0);
    expect(security[0]).toHaveProperty('sessionCookie');
    if (requiresCsrf) expect(security[0]).toHaveProperty('csrfToken');
  });

  it('states the customer-safe separation and DMS delivery guarantees', () => {
    expect(paths['/customer-reports/releases/generate'].post.summary).toContain('Entwurf');
    expect(paths['/customer-reports/releases/generate'].post.description).toContain('Interne Kommentare');
    expect(paths['/customer-reports/releases/{id}/send'].post.description).toContain('Versandhistorie');
    expect(paths['/customer-reports/releases/{id}/pdf'].get.description).toContain('keine Hashes');
    expect(paths['/customer-reports/schedules'].post.summary).toContain('Entwürfe');
    expect(paths['/customer-reports/schedules'].post.description).toContain('DST');
  });
});

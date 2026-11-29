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

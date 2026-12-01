import request from 'supertest';
import type {QueryResult} from 'pg';
import {beforeEach,describe,expect,it,jest} from '@jest/globals';

const queryMock=jest.fn();
jest.unstable_mockModule('../src/db/pool.js',()=>({
  query:queryMock,
  withTransaction:async(work:(client:unknown)=>Promise<unknown>)=>work({query:queryMock}),
  withLoginContext:async(_value:string,work:()=>Promise<unknown>)=>work(),
  withSessionContext:async(_value:string,work:()=>Promise<unknown>)=>work(),
  withTenantContext:async(_value:string,work:()=>Promise<unknown>)=>work(),
}));

const {app}=await import('../src/app.js');
const {configureDmsAdapters}=await import('../src/routes/dms.js');
const {classifyDmsQuality,classifyRetention,dmsQualityLabels,dmsQualityStatuses,dmsTaskStatuses,dmsTaskSourceTypes,dmsEscalationStatuses,dmsReportKinds}=await import('../src/services/dms-stage2.js');

type Row=Record<string,unknown>;
const tenant='00000000-0000-4000-8000-00000000000a';
const site='00000000-0000-4000-8000-0000000000aa';
const documentId='00000000-0000-4000-8000-0000000000b1';
const versionId='00000000-0000-4000-8000-0000000000c1';
const employeeId='00000000-0000-4000-8000-0000000000d1';
const taskId='00000000-0000-4000-8000-0000000000e1';
const requestId='00000000-0000-4000-8000-0000000000f1';
const policyId='00000000-0000-4000-8000-0000000000f2';
const userId='00000000-0000-4000-8000-000000000002';
const csrf=['securityops_session=opaque','securityops_csrf=csrf-value'];
const result=(rows:unknown[],rowCount=rows.length)=>({rows,rowCount}) as unknown as QueryResult;

const admin:Row={
  id:userId,tenantId:tenant,email:'admin@example.invalid',role:'admin',
  permissions:['dms:read','dms:write','dms:delete','customer_documents:read','customer_documents:write'],
  permissionGrants:[],siteIds:[site],permission_grants:[],site_ids:[site],is_system_admin:false,
  session_id:'00000000-0000-4000-8000-0000000000ac',
  csrf_token:'csrf-value',expires_at:'2099-01-01',device_id:'00000000-0000-4000-8000-0000000000ee',
};
const viewer:Row={...admin,permissions:['dms:read'],role:'viewer',id:'00000000-0000-4000-8000-000000000003'};
const readOnlyCsrf=['securityops_session=opaque'];
const policy:Row={
  id:policyId,tenant_id:tenant,name:'Konzepte',retention_days:3650,document_type:'Konzept',
  start_basis:'version_created',legal_hold:false,deletion_hold:false,responsible_employee_id:employeeId,
  enabled:true,
};

let user:Row;
let document:Row;
let documents:Row[];
let measure:Row;
let measures:Row[];
let deadlineHistory:Row[];
let measureHistory:Row[];
let reminderHistory:Row[];
let policies:Row[];
let deletionRequest:Row;
let existingTask:Row|null;
let employeeMissing:boolean;
let employeeSiteAssignmentMissing:boolean;
let policyHold:boolean;
let taskInsertConflict:boolean;
let sourceKeyLookups:number;
let siteScopedTaskLeak:boolean;
let sourceOpen:boolean;
let totalOverride:number|null;
let blobDeletes:string[];

function auth(requestBuilder:request.Test){
  return requestBuilder.set('Cookie',csrf).set('x-csrf-token','csrf-value');
}
function auditEvents(){
  return queryMock.mock.calls
    .filter(([sql])=>String(sql).includes('INSERT INTO audit_events'))
    .map(([,values])=>({event:String((values as unknown[])[2]),details:(values as unknown[])[5]}));
}
function stats(){
  const count=(key:string,value:unknown)=>documents.filter(row=>row[key]===value).length;
  return {
    total:documents.length,approved:count('approval_status','approved'),draft:count('approval_status','draft'),
    pending_approval:count('approval_status','pending_approval'),returned:0,archived:count('approval_status','archived'),
    expired:0,expiring_30d:0,missing_file:0,scan_pending:0,scan_error:0,quarantined:0,review_due:0,review_overdue:0,
    frist_today:0,frist_7d:0,frist_30d:0,frist_60d:0,frist_overdue:0,frist_expired:0,frist_not_yet_valid:0,
    frist_unlimited:0,frist_no_validity:0,review_pending:0,review_due_soon:0,review_none:0,responsibility_missing:0,
  };
}
function filterOptions(){
  return {
    sites:documents.length?[{id:site,name:'Objekt Nord'}]:[],customers:[],employees:[],responsible_employees:[],
    locations:[],devices:[],nfc_devices:[],employee_categories:[],customer_categories:[],
    types:['Konzept'],document_numbers:['DMS-1'],
  };
}
function archiveRow(){
  return {
    ...document,total:1,policy_name:'Konzepte',policy_legal_hold:false,policy_deletion_hold:false,
    retention_days:3650,start_basis:'version_created',retention_until:'2020-01-01T00:00:00Z',
    retention_planned_end:'2020-01-01T00:00:00Z',retention_start:'2026-01-01T00:00:00Z',
    deletion_proposed:false,responsible_employee_name:'Ada',scan_status:'available',
  };
}
function applyDocumentUpdate(sql:string,values:unknown[]){
  const normalized=String(sql).replace(/\s+/g,' ');
  const where=normalized.slice(normalized.indexOf(' WHERE '));
  if(where.includes("approval_status<>'archived'")&&document.approval_status==='archived')return result([]);
  if(where.includes("approval_status='archived'")&&document.approval_status!=='archived')return result([]);
  if(where.includes("document_status='active'")&&document.document_status!=='active')return result([]);
  const patch:Row={};
  if(normalized.includes("SET approval_status='archived'")){patch.approval_status='archived';patch.archived_at='2026-02-01T00:00:00Z';}
  if(normalized.includes("SET approval_status='draft'")){patch.approval_status='draft';patch.archived_at=null;}
  if(normalized.includes("escalation_status='acknowledged'"))patch.escalation_status='acknowledged';
  if(normalized.includes("escalation_status='resolved'"))patch.escalation_status='resolved';
  for(const match of normalized.matchAll(/\b([a-z_]+)=\$(\d+)/g))patch[match[1]]=values[Number(match[2])-1];
  document={...document,...patch};
  return result([document]);
}

beforeEach(()=>{
  user=admin;
  document={
    id:documentId,tenant_id:tenant,site_id:site,title:'Sicherheitskonzept',description:null,
    document_number:'DMS-1',document_type:'Konzept',approval_status:'approved',document_status:'active',
    customer_id:null,employee_id:null,responsible_employee_id:employeeId,deputy_employee_id:null,
    valid_from:'2026-01-01',valid_until:'2027-01-01',review_on:null,next_review_on:null,next_action:null,
    legal_hold:false,deletion_hold:false,escalation_status:'none',archived_at:null,
    created_at:'2026-01-01T00:00:00Z',updated_at:'2026-01-02T00:00:00Z',site_name:'Objekt Nord',
  };
  documents=[document];
  measure={
    id:taskId,tenant_id:tenant,title:'Frist prüfen',description:null,status:'open',source_type:'document',
    source_id:documentId,source_key:`dms-task:${documentId}:document:${userId}`,document_id:documentId,site_id:site,
    assigned_employee_id:employeeId,affected_employee_ids:null,due_at:'2027-01-01T00:00:00Z',
    priority:'medium',completion_comment:null,created_at:'2026-01-01T00:00:00Z',updated_at:'2026-01-01T00:00:00Z',
  };
  measures=[measure];
  deadlineHistory=[{id:versionId,document_id:documentId,field:'valid_until',old_due_date:'2026-03-01',
    new_due_date:'2026-03-16',reason:'Frist verschoben',processing_status:'open',next_action:'Nachweis prüfen',
    created_at:'2026-02-01T00:00:00Z',actor_email:'admin@example.invalid'}];
  measureHistory=[{id:versionId,measure_id:taskId,event_type:'status_changed',from_status:'open',to_status:'done',
    actor_user_id:userId,comment:'Frist geprüft',actor_email:'admin@example.invalid',created_at:'2026-02-01T00:00:00Z'}];
  reminderHistory=[{event_key:`dms-validity:${documentId}:s2:2027-01-01`,kind:'validity',stage:2,due_date:'2027-01-01',
    days:14,event_type:'dms.validity.expiring',delivery_status:'delivered',delivered_at:'2026-03-02T10:00:00Z',
    acknowledged_at:null,attempts:1,last_error:null,created_at:'2026-03-02T09:00:00Z'}];
  viewer.permissions=['dms:read'];
  policies=[{...policy,responsible_employee_name:'Ada'}];
  deletionRequest={id:requestId,tenant_id:tenant,document_id:documentId,version_id:versionId,status:'proposed',
    reason:'Aufbewahrungsfrist abgelaufen',requested_by:userId,reviewed_by:null,reviewed_at:null,legal_hold:false,
    created_at:'2026-01-01T00:00:00Z'};
  existingTask=null;employeeMissing=false;employeeSiteAssignmentMissing=false;policyHold=false;
  taskInsertConflict=false;sourceKeyLookups=0;siteScopedTaskLeak=false;sourceOpen=false;totalOverride=null;blobDeletes=[];
  configureDmsAdapters({
    put:async()=>undefined,
    get:async()=>({content:Buffer.from('x')}),
    delete:async(key:string)=>{blobDeletes.push(key);},
    ready:async()=>undefined,
  },{scan:async()=>({clean:true}),ready:async()=>undefined});
  queryMock.mockReset();
  queryMock.mockImplementation(async(sql:string,values:unknown[]=[])=>{
    const text=String(sql).replace(/\s+/g,' ');
    if(text.includes('FROM sessions'))return result([user]);
    if(text.includes('pg_advisory_xact_lock'))return result([]);
    if(text.includes('WITH authorized AS'))return result([{stats:JSON.stringify(stats()),filter_options:JSON.stringify(filterOptions())}]);
    if(text.includes('SELECT d.id::text AS id'))return result(documents.map(row=>({id:row.id})));
    if(text.includes('SELECT count(*)::integer AS total FROM dms_documents d WHERE'))return result([{total:totalOverride??documents.length}]);
    if(text.includes("json_agg(json_build_object('lifecycle_state'")){
      return result(sourceOpen?[{...document,approval_status:'draft',versions:[]}]:[{...document,versions:[{lifecycle_state:'available'}]}]);
    }
    if(text.includes('/* dms:documents-select */')){
      return result(documents.map(row=>({...row,versions:[{id:versionId,version_no:1,lifecycle_state:'available',content_type:'application/pdf'}],
        site_name:'Objekt Nord',employee_name:null,responsible_employee_name:'Ada',deputy_employee_name:null})));
    }
    if(text.includes('SELECT * FROM dms_documents WHERE tenant_id=$1 AND id=$2'))return result(values[1]===documentId?[document]:[]);
    if(text.includes('UPDATE dms_documents'))return applyDocumentUpdate(text,values);
    if(text.includes('FROM dms_deadline_history h LEFT JOIN users'))return result(deadlineHistory);
    if(text.includes('FROM dms_deadline_history'))return result([{total:deadlineHistory.length}]);
    if(text.includes('FROM dms_retention_policies p WHERE p.tenant_id=$1 AND p.enabled=true')){
      return result(policyHold?[{legal_hold:true,deletion_hold:false}]:[]);
    }
    if(text.includes('FROM employee_object_assignments')){
      if(employeeSiteAssignmentMissing)return result([]);
      return result((Array.isArray(values[1])?values[1]:[]).map(id=>({employee_id:id})));
    }
    if(text.includes('SELECT id FROM employees WHERE tenant_id=$1 AND user_id=$2'))return result([{id:employeeId}]);
    if(text.includes('SELECT id FROM employees WHERE tenant_id=$1 AND id=$2'))return result([{id:employeeId}]);
    if(text.includes('SELECT id FROM employees WHERE tenant_id=$1 AND id=ANY')){
      if(employeeMissing)return result([]);
      return result((Array.isArray(values[1])?values[1]:[]).map(id=>({id})));
    }
    if(text.includes('SELECT count(*)::integer total FROM operations_measures m'))return result([{total:measures.length}]);
    if(text.includes('FROM operations_measures m')){
      if(siteScopedTaskLeak)return result(text.includes('d.site_id=ANY')?[]:measures.map(row=>({...row,document_title:document.title,
        site_name:'Objekt Nord',assigned_employee_name:'Ada',affected_employee_names:['Ada']})));
      return result(measures.map(row=>({...row,document_title:document.title,
        site_name:'Objekt Nord',assigned_employee_name:'Ada',affected_employee_names:['Ada']})));
    }
    if(text.includes('SELECT * FROM operations_measures WHERE tenant_id=$1 AND id=$2'))return result([measure]);
    if(text.includes('SELECT * FROM operations_measures WHERE tenant_id=$1 AND source_key=$2')){
      sourceKeyLookups+=1;
      if(existingTask)return result([existingTask]);
      if(taskInsertConflict&&sourceKeyLookups>1)return result([measure]);
      return result([]);
    }
    if(text.includes('INSERT INTO operations_measures')){
      if(taskInsertConflict)return result([],0);
      return result([{...measure,id:String(values[0]),title:String(values[2]),
        source_type:String(values[8]),source_id:String(values[9]),document_id:String(values[11])}]);
    }
    if(text.includes('INSERT INTO operations_measure_history'))return result([],1);
    if(text.includes('FROM operations_measure_history h'))return result(measureHistory);
    if(text.includes('UPDATE operations_measures SET'))return result([{...measure,status:'done',completion_comment:'Frist geprüft'}]);
    if(text.includes('SELECT p.*,e.name responsible_employee_name'))return result(policies);
    if(text.includes('INSERT INTO dms_retention_policies'))return result([{...policy,name:String(values[2]),
      retention_days:Number(values[3]),start_basis:String(values[7]),legal_hold:values[8],deletion_hold:values[9]}]);
    if(text.includes('SELECT id FROM dms_versions WHERE tenant_id=$1 AND id=$2 AND document_id=$3'))return result([{id:versionId}]);
    if(text.includes('SELECT * FROM dms_deletion_requests WHERE tenant_id=$1 AND id=$2'))return result([deletionRequest]);
    if(text.includes('INSERT INTO dms_deletion_requests'))return result([{...deletionRequest,id:requestId,status:'proposed'}]);
    if(text.includes('UPDATE dms_deletion_requests SET')){
      if(deletionRequest.status!=='proposed')return result([]);
      deletionRequest={...deletionRequest,status:String(values[2]),reviewed_by:String(values[3]),reviewed_at:'2026-02-01T00:00:00Z'};
      return result([deletionRequest]);
    }
    if(text.includes('FROM dms_documents d LEFT JOIN LATERAL'))return result([archiveRow()]);
    if(text.includes('FROM dms_reminder_state s LEFT JOIN LATERAL'))return result(reminderHistory);
    if(text.includes('FROM dms_reminder_state'))return result([{total:reminderHistory.length}]);
    if(text.includes('FROM audit_events a'))return result([{id:versionId,event_type:'dms.document.approved',
      entity_id:documentId,details:{version_no:1},actor_email:'admin@example.invalid',created_at:'2026-01-02T00:00:00Z'}]);
    if(text.includes('INSERT INTO audit_events'))return result([],1);
    return result([]);
  });
});

describe('DMS Ausbaustufe 2: Fristen, Aufgaben und Qualität',()=>{
  it('liefert berechtigungsgefilterte Fristen mit Eskalationslabel und Kennzahlen',async()=>{
    document.escalation_status='escalated';
    const response=await auth(request(app).get('/api/v1/dms/deadlines/query').query({page:1,page_size:10,deadline:'within_60d'}));
    expect(response.status).toBe(200);
    expect(response.body.rows).toHaveLength(1);
    expect(response.body.rows[0]).toEqual(expect.objectContaining({id:documentId,escalation_status:'escalated',
      escalation_label:'Eskaliert',computed_status:'gueltig'}));
    expect(response.body.stats.total).toBe(1);
    expect((await request(app).get('/api/v1/dms/deadlines/query').query({deadline:'unbekannt'}).set('Cookie',csrf)).status).toBe(400);
  });

  it('gibt die Fristenhistorie nur für ein autorisiertes Dokument seitenweise zurück',async()=>{
    const response=await auth(request(app).get('/api/v1/dms/deadlines/history').query({document_id:documentId,page:1,page_size:10}));
    expect(response.status).toBe(200);
    expect(response.headers['x-total-count']).toBe('1');
    expect(response.body.rows[0]).toEqual(expect.objectContaining({field:'valid_until',reason:'Frist verschoben',
      processing_status:'open',actor_email:'admin@example.invalid'}));
    const missing=await auth(request(app).get('/api/v1/dms/deadlines/history').query({document_id:'00000000-0000-4000-8000-0000000000ff'}));
    expect(missing.status).toBe(404);
  });

  it('schreibt eine Fristenänderung mit zwingender Begründung und Bearbeitungsstatus in einer Historie',async()=>{
    const missing=await auth(request(app).patch(`/api/v1/dms/documents/${documentId}/deadline`).send({valid_until:'2027-04-01'}));
    expect(missing.status).toBe(400);
    const response=await auth(request(app).patch(`/api/v1/dms/documents/${documentId}/deadline`)
      .send({valid_until:'2027-04-01',reason:'Neue Prüffrist',processing_status:'in_progress',next_action:'Nachweis anfordern'}));
    expect(response.status).toBe(200);
    expect(response.body.valid_until).toBe('2027-04-01');
    const history=queryMock.mock.calls.find(([sql])=>String(sql).includes('INSERT INTO dms_deadline_history'));
    expect(history?.[1]).toEqual(expect.arrayContaining([tenant,documentId,'valid_until','Neue Prüffrist','in_progress']));
    const audit=auditEvents().find(event=>event.event==='dms.deadline.changed');
    expect(audit?.details).toEqual(expect.objectContaining({reason:'Neue Prüffrist',processing_status:'in_progress'}));
  });

  it('verlangt für Fristenänderungen ein CSRF-Token und lehnt gelöschte Dokumente ab',async()=>{
    const noCsrf=await request(app).patch(`/api/v1/dms/documents/${documentId}/deadline`)
      .set('Cookie',readOnlyCsrf).send({valid_until:'2027-04-01',reason:'Test'});
    expect(noCsrf.status).toBe(403);
    document.document_status='deleted';
    const deleted=await auth(request(app).patch(`/api/v1/dms/documents/${documentId}/deadline`)
      .send({valid_until:'2027-04-01',reason:'Test'}));
    expect(deleted.status).toBe(409);
  });

  it('erstellt eine DMS-Aufgabe idempotent und protokolliert die Erstellung',async()=>{
    const invalid=await auth(request(app).post('/api/v1/dms/tasks').send({title:'Prüfen'}));
    expect(invalid.status).toBe(400);
    const response=await auth(request(app).post('/api/v1/dms/tasks').send({title:'Frist prüfen',document_id:documentId,
      source_type:'document',due_at:'2027-01-01T00:00:00Z',assigned_employee_id:employeeId}));
    expect(response.status).toBe(201);
    expect(response.body).toEqual(expect.objectContaining({title:'Frist prüfen',status:'open',document_id:documentId}));
    expect(auditEvents().some(event=>event.event==='dms.task.created')).toBe(true);
    expect(queryMock.mock.calls.some(([sql])=>String(sql).includes('INSERT INTO operations_measure_history'))).toBe(true);
    queryMock.mockClear();
    sourceKeyLookups=0;
    taskInsertConflict=true;
    const replay=await auth(request(app).post('/api/v1/dms/tasks').send({title:'Frist prüfen',document_id:documentId,source_type:'document'}));
    expect(replay.status).toBe(200);
    expect(replay.body.id).toBe(taskId);
    expect(queryMock.mock.calls.filter(([sql])=>String(sql).includes('INSERT INTO operations_measure_history'))).toHaveLength(0);
    expect(auditEvents().some(event=>event.event==='dms.task.created')).toBe(false);
  });

  it('verlangt beim Abschluss einer Aufgabe einen Kommentar und prüft die Ursache',async()=>{
    const noComment=await auth(request(app).patch(`/api/v1/dms/tasks/${taskId}`).send({status:'done'}));
    expect(noComment.status).toBe(400);
    sourceOpen=true;
    const open=await auth(request(app).patch(`/api/v1/dms/tasks/${taskId}`).send({status:'done',completion_comment:'Frist geprüft'}));
    expect(open.status).toBe(409);
    sourceOpen=false;
    const done=await auth(request(app).patch(`/api/v1/dms/tasks/${taskId}`).send({status:'done',completion_comment:'Frist geprüft'}));
    expect(done.status).toBe(200);
    expect(done.body.status).toBe('done');
    const history=queryMock.mock.calls.find(([sql])=>String(sql).includes('INSERT INTO operations_measure_history'));
    expect(history?.[1]).toEqual(expect.arrayContaining([tenant,taskId,'status_changed','done','Frist geprüft']));
    expect(auditEvents().some(event=>event.event==='dms.task.status')).toBe(true);
  });

  it('filtert Aufgaben serverseitig und gibt die Historie einer Aufgabe zurück',async()=>{
    const query=await auth(request(app).get('/api/v1/dms/tasks/query').query({status:'open',assigned:'me',source_type:'document',page:1,page_size:10}));
    expect(query.status).toBe(200);
    expect(query.headers['x-total-count']).toBe('1');
    expect(query.body.rows[0]).toEqual(expect.objectContaining({id:taskId,document_title:'Sicherheitskonzept'}));
    const history=await auth(request(app).get(`/api/v1/dms/tasks/${taskId}/history`));
    expect(history.status).toBe(200);
    expect(history.body[0]).toEqual(expect.objectContaining({event_type:'status_changed',comment:'Frist geprüft'}));
  });

  it('filtert Aufgaben auch auf die Dokumentenberechtigung des standortgebundenen Lesers',async()=>{
    const otherSite='00000000-0000-4000-8000-0000000000cc';
    user={...admin,permission_grants:[{code:'dms:read',scope:'site'}]};
    document.site_id=otherSite;
    siteScopedTaskLeak=true;
    const query=await auth(request(app).get('/api/v1/dms/tasks/query').query({status:'open',page:1,page_size:10}));
    expect(query.status).toBe(200);
    expect(query.body.rows).toEqual([]);
    const taskQuery=queryMock.mock.calls.find(([sql])=>String(sql).includes('FROM operations_measures m'));
    expect(String(taskQuery?.[0])).toContain('d.site_id=ANY');
  });

  it('verweigert die Aufgabenhistorie außerhalb des zugelassenen Standorts',async()=>{
    const otherSite='00000000-0000-4000-8000-0000000000cd';
    user={...admin,permission_grants:[{code:'dms:read',scope:'site'},{code:'dms:write',scope:'site'}]};
    measure={...measure,document_id:null,site_id:otherSite};
    measures=[measure];
    const history=await auth(request(app).get(`/api/v1/dms/tasks/${taskId}/history`));
    expect(history.status).toBe(403);
    expect(history.body).toEqual({error:expect.any(String)});
  });

  it('verlangt für standortgebundene Aufgaben eine Mitarbeiterzuordnung am Zielobjekt',async()=>{
    user={...admin,permission_grants:[{code:'dms:write',scope:'site'}]};
    employeeSiteAssignmentMissing=true;
    const response=await auth(request(app).post('/api/v1/dms/tasks').send({
      title:'Frist prüfen',document_id:documentId,assigned_employee_id:employeeId,
    }));
    expect(response.status).toBe(400);
    expect(response.body.error).toContain('Mitarbeiter');
    expect(queryMock.mock.calls.some(([sql])=>String(sql).includes('INSERT INTO operations_measures'))).toBe(false);
  });

  it('liefert die Qualitätsbewertung aus der zentralen Statusdomäne',async()=>{
    document.next_action='Nachweis anfordern';
    const response=await auth(request(app).get('/api/v1/dms/quality/query').query({quality:'handlungsbedarf',page:1,page_size:10}));
    expect(response.status).toBe(200);
    expect(response.body.rows[0]).toEqual(expect.objectContaining({id:documentId,quality_status:expect.any(String),
      quality_label:expect.any(String),issue_summary:expect.any(String)}));
    expect((await auth(request(app).get('/api/v1/dms/quality/query').query({quality:'unbekannt'}))).status).toBe(400);
  });
});

describe('DMS Ausbaustufe 2: Berichte, Archiv und Aufbewahrung',()=>{
  it('bietet die zulässigen Berichtsarten mit Europe/Berlin-Zeitzone an',async()=>{
    const response=await auth(request(app).get('/api/v1/dms/reports/overview'));
    expect(response.status).toBe(200);
    expect(response.body.kinds.map((kind:Row)=>kind.kind)).toEqual(expect.arrayContaining([...dmsReportKinds]));
    expect(response.body.timezone).toBe('Europe/Berlin');
    expect(response.body.max_rows).toBe(5000);
    expect(response.body.stats.total).toBe(1);
  });

  it('exportiert Berichte mit autorisierten Filtern, harten Grenzen und Audit',async()=>{
    totalOverride=5001;
    document.review_on='2027-02-01';
    const response=await auth(request(app).get('/api/v1/dms/reports/inventory/export').query({format:'csv',site_id:site,quality:'vollstaendig'}));
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('text/csv');
    expect(response.headers['x-report-row-count']).toBe('1');
    expect(response.headers['x-report-total']).toBe('5001');
    expect(response.headers['x-report-truncated']).toBe('true');
    expect(response.text).toContain('Bestandsbericht');
    expect(queryMock.mock.calls.some(([sql,values])=>String(sql).includes('/* dms:documents-select */')
      &&(values as unknown[]).includes(5000))).toBe(true);
    const audit=auditEvents().find(event=>event.event==='dms.report.exported');
    expect(audit?.details).toEqual(expect.objectContaining({kind:'inventory',format:'csv',total:5001,truncated:true}));
    expect((await auth(request(app).get('/api/v1/dms/reports/inventory/export').query({format:'docx'}))).status).toBe(400);
  });

  it('verwendet für Aktivitätsberichte nur die gefilterten Dokument-IDs',async()=>{
    const response=await auth(request(app).get('/api/v1/dms/reports/activity/export').query({format:'pdf'}));
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('application/pdf');
    const auditQuery=queryMock.mock.calls.find(([sql])=>String(sql).includes('FROM audit_events a'));
    expect(auditQuery?.[1]?.[1]).toEqual([documentId]);
  });

  it('verweigert Berichtsexporte ohne dms:read',async()=>{
    user=viewer;
    viewer.permissions=[];
    const response=await auth(request(app).get('/api/v1/dms/reports/quality/export').query({format:'csv'}));
    expect(response.status).toBe(403);
    expect(auditEvents().some(event=>event.event==='dms.report.exported')).toBe(false);
  });

  it('klassifiziert archivierte, gesperrte und fällige Dokumente im Archiv',async()=>{
    const active=await auth(request(app).get('/api/v1/dms/archive/query').query({status:'abgelaufen',page:1,page_size:10}));
    expect(active.status).toBe(200);
    expect(active.body.rows[0]).toEqual(expect.objectContaining({id:documentId,retention_status:'abgelaufen',
      policy_name:'Konzepte',legal_hold:false}));
    document.legal_hold=true;
    const held=await auth(request(app).get('/api/v1/dms/archive/query').query({status:'gesperrt'}));
    expect(held.status).toBe(200);
    expect(held.body.rows[0].retention_status).toBe('gesperrt');
    expect((await auth(request(app).get('/api/v1/dms/archive/query').query({status:'unbekannt'}))).status).toBe(400);
  });

  it('speichert Aufbewahrungsrichtlinien mit Sperren und protokolliert sie',async()=>{
    const read=await auth(request(app).get('/api/v1/dms/retention/policies'));
    expect(read.status).toBe(200);
    expect(read.body.rows[0]).toEqual(expect.objectContaining({name:'Konzepte',retention_days:3650}));
    const invalid=await auth(request(app).put('/api/v1/dms/retention/policies').send({name:'X',retention_days:0}));
    expect(invalid.status).toBe(400);
    const saved=await auth(request(app).put('/api/v1/dms/retention/policies').send({name:'Konzepte',retention_days:730,
      document_type:'Konzept',start_basis:'valid_until',legal_hold:true,deletion_hold:false,
      responsible_employee_id:employeeId,enabled:true}));
    expect(saved.status).toBe(200);
    expect(saved.body.retention_days).toBe(730);
    expect(auditEvents().some(event=>event.event==='dms.retention.policy_saved'
      &&(event.details as Row).legal_hold===true)).toBe(true);
  });

  it('erzeugt einen Löschvorschlag ohne irreversible Löschung und entscheidet ihn auditiert',async()=>{
    document.legal_hold=true;
    const held=await auth(request(app).post('/api/v1/dms/deletion-requests').send({document_id:documentId,reason:'Prüfung'}));
    expect(held.status).toBe(409);
    document.legal_hold=false;
    const proposed=await auth(request(app).post('/api/v1/dms/deletion-requests')
      .send({document_id:documentId,version_id:versionId,reason:'Aufbewahrungsfrist abgelaufen'}));
    expect(proposed.status).toBe(201);
    expect(proposed.body.status).toBe('proposed');
    expect(auditEvents().some(event=>event.event==='dms.deletion.proposed')).toBe(true);
    const decision=await auth(request(app).post(`/api/v1/dms/deletion-requests/${requestId}/decision`)
      .send({decision:'approved',reason:'Freigabe geprüft'}));
    expect(decision.status).toBe(200);
    expect(decision.body.status).toBe('approved');
    expect(queryMock.mock.calls.some(([sql])=>/\bDELETE\s+FROM\b/i.test(String(sql)))).toBe(false);
    expect(queryMock.mock.calls.some(([sql])=>String(sql).includes('UPDATE dms_documents'))).toBe(false);
    expect(blobDeletes).toEqual([]);
    expect(auditEvents().some(event=>event.event==='dms.deletion.approved'
      &&(event.details as Row).irreversible_deletion===false)).toBe(true);
    const replay=await auth(request(app).post(`/api/v1/dms/deletion-requests/${requestId}/decision`).send({decision:'approved'}));
    expect(replay.status).toBe(409);
  });
});

describe('DMS Ausbaustufe 2: Archivstatus, Sperren und Erinnerungsverlauf',()=>{
  it('archiviert und stellt über den gemeinsamen Statuswechsel mit Begründung wieder her',async()=>{
    const archived=await auth(request(app).post(`/api/v1/dms/documents/${documentId}/archive-stage2`).send({reason:'Projekt abgeschlossen'}));
    expect(archived.status).toBe(200);
    expect(archived.body.approval_status).toBe('archived');
    expect(auditEvents().some(event=>event.event==='dms.document.archived'
      &&(event.details as Row).reason==='Projekt abgeschlossen')).toBe(true);
    const restored=await auth(request(app).post(`/api/v1/dms/documents/${documentId}/restore-stage2`).send({reason:'Reaktivierung'}));
    expect(restored.status).toBe(200);
    expect(restored.body.approval_status).toBe('draft');
    expect(auditEvents().some(event=>event.event==='dms.document.restored'
      &&(event.details as Row).reason==='Reaktivierung')).toBe(true);
    expect(blobDeletes).toEqual([]);
  });

  it('blockiert Archivierung auch durch eine Richtlinien-Rechtssperre',async()=>{
    policyHold=true;
    const before=queryMock.mock.calls.length;
    const blocked=await auth(request(app).post(`/api/v1/dms/documents/${documentId}/archive-stage2`).send({reason:'Projekt abgeschlossen'}));
    expect(blocked.status).toBe(409);
    expect(queryMock.mock.calls.slice(before).some(([sql])=>String(sql).includes('UPDATE dms_documents'))).toBe(false);
  });

  it('setzt Rechtssperren nur mit Begründung und passender Berechtigung',async()=>{
    const noReason=await auth(request(app).patch(`/api/v1/dms/documents/${documentId}/holds`).send({legal_hold:true,deletion_hold:false}));
    expect(noReason.status).toBe(400);
    const response=await auth(request(app).patch(`/api/v1/dms/documents/${documentId}/holds`)
      .send({legal_hold:true,deletion_hold:false,reason:'Rechtsstreit'}));
    expect(response.status).toBe(200);
    expect(response.body.legal_hold).toBe(true);
    const audit=auditEvents().find(event=>event.event==='dms.document.holds_changed');
    expect(audit?.details).toEqual(expect.objectContaining({legal_hold:true,reason:'Rechtsstreit',
      previous:{legal_hold:false,deletion_hold:false}}));
    user=viewer;
    expect((await auth(request(app).patch(`/api/v1/dms/documents/${documentId}/holds`)
      .send({legal_hold:false,deletion_hold:false,reason:'Test'}))).status).toBe(403);
  });

  it('bestätigt Eskalationen mit nächster Maßnahme und löst sie auf',async()=>{
    document.escalation_status='escalated';
    const invalid=await auth(request(app).post(`/api/v1/dms/documents/${documentId}/escalation/acknowledge`).send({reason:''}));
    expect(invalid.status).toBe(400);
    const acknowledged=await auth(request(app).post(`/api/v1/dms/documents/${documentId}/escalation/acknowledge`)
      .send({reason:'Frist geprüft',next_action:'Nachweis einholen',next_review_on:'2027-02-01',resolved:false}));
    expect(acknowledged.status).toBe(200);
    expect(acknowledged.body.escalation_status).toBe('acknowledged');
    expect(acknowledged.body.escalation_label).toBe('Bestätigt');
    expect(acknowledged.body.next_action).toBe('Nachweis einholen');
    const resolved=await auth(request(app).post(`/api/v1/dms/documents/${documentId}/escalation/acknowledge`)
      .send({reason:'Maßnahme erledigt',resolved:true}));
    expect(resolved.body.escalation_status).toBe('resolved');
    expect(auditEvents().some(event=>event.event==='dms.escalation.resolved')).toBe(true);
  });

  it('zeigt den tatsächlichen Zustellstatus der Fristenerinnerungen',async()=>{
    const response=await auth(request(app).get('/api/v1/dms/reminders/history').query({document_id:documentId,page:1,page_size:10}));
    expect(response.status).toBe(200);
    expect(response.headers['x-total-count']).toBe('1');
    expect(response.body.rows[0]).toEqual(expect.objectContaining({stage:2,due_date:'2027-01-01',
      delivery_status:'delivered',attempts:1}));
    const sql=queryMock.mock.calls.find(([sql])=>String(sql).includes('FROM dms_reminder_state s LEFT JOIN LATERAL'))?.[0];
    expect(String(sql)).toContain('EXISTS (SELECT 1 FROM notification_deliveries');
    expect(String(sql)).toContain('d.sent_at delivered_at');
    expect(String(sql)).toContain('max(x.attempts)');
    expect((await auth(request(app).get('/api/v1/dms/reminders/history').query({document_id:'00000000-0000-4000-8000-0000000000ff'}))).status).toBe(404);
  });

  it('erzwingt Session und CSRF für alle schreibenden Ausbaustufe-2-Endpunkte',async()=>{
    const writes:Array<[string,string,unknown]> = [
      ['patch',`/api/v1/dms/documents/${documentId}/deadline`,{valid_until:'2027-04-01',reason:'Test'}],
      ['post','/api/v1/dms/tasks',{title:'Test',document_id:documentId}],
      ['patch',`/api/v1/dms/tasks/${taskId}`,{status:'in_progress'}],
      ['put','/api/v1/dms/retention/policies',{name:'Test',retention_days:30}],
      ['post','/api/v1/dms/deletion-requests',{document_id:documentId,reason:'Test'}],
      ['post',`/api/v1/dms/deletion-requests/${requestId}/decision`,{decision:'approved'}],
      ['post',`/api/v1/dms/documents/${documentId}/archive-stage2`,{reason:'Test'}],
      ['post',`/api/v1/dms/documents/${documentId}/restore-stage2`,{reason:'Test'}],
      ['patch',`/api/v1/dms/documents/${documentId}/holds`,{legal_hold:true,deletion_hold:false,reason:'Test'}],
      ['post',`/api/v1/dms/documents/${documentId}/escalation/acknowledge`,{reason:'Test'}],
    ];
    for(const [method,path,payload] of writes){
      const anonymous=await request(app)[method as 'patch'|'post'|'put'](path).set('x-csrf-token','csrf-value').send(payload);
      expect(anonymous.status).toBe(401);
      const noCsrf=await request(app)[method as 'patch'|'post'|'put'](path).set('Cookie',readOnlyCsrf).send(payload);
      expect(noCsrf.status).toBe(403);
    }
  });
});

describe('DMS Ausbaustufe 2: Domainsregeln',()=>{
  it('bewertet Qualität ohne Freigabe oder Gültigkeit zu ersetzen',()=>{
    expect(dmsQualityStatuses).toEqual(['vollstaendig','kleine_unvollstaendigkeit','handlungsbedarf','kritisch']);
    expect(dmsQualityLabels.kritisch).toBe('Kritisch');
    expect(classifyDmsQuality({...document,approval_status:'approved',valid_until:'2020-01-01'})).toBe('kritisch');
    expect(classifyDmsQuality({...document,approval_status:'draft',versions:[{lifecycle_state:'available'}]})).toBe('handlungsbedarf');
    expect(classifyDmsQuality({...document,responsible_employee_id:null,versions:[{lifecycle_state:'available'}]})).toBe('kleine_unvollstaendigkeit');
  });

  it('stellt Sperren vor Fälligkeit und Löschvorschläge vor Ablauf',()=>{
    const expired=classifyRetention({approval_status:'active',retention_until:'2020-01-01',created_at:'2026-01-01'});
    expect(expired.status).toBe('abgelaufen');
    expect(classifyRetention({...expired,legal_hold:true}).status).toBe('gesperrt');
    expect(classifyRetention({approval_status:'archived',deletion_proposed:true}).status).toBe('loeschvorschlag');
    expect(classifyRetention({approval_status:'archived'}).status).toBe('archiviert');
  });

  it('hält Status-, Quell-, Eskalations- und Berichtsvokabular fest',()=>{
    expect(dmsTaskStatuses).toContain('waiting_approval');
    expect(dmsTaskSourceTypes).toContain('quality');
    expect(dmsEscalationStatuses).toContain('acknowledged');
    expect(dmsReportKinds).toEqual(['inventory','deadlines','quality','activity']);
  });
});

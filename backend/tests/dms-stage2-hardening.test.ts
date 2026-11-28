import {readFileSync} from 'node:fs';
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

type Row=Record<string,unknown>;
const tenant='00000000-0000-4000-8000-00000000000a';
const site='00000000-0000-4000-8000-0000000000aa';
const otherSite='00000000-0000-4000-8000-0000000000ab';
const documentId='00000000-0000-4000-8000-0000000000b1';
const otherDocumentId='00000000-0000-4000-8000-0000000000b2';
const versionId='00000000-0000-4000-8000-0000000000c1';
const employeeId='00000000-0000-4000-8000-0000000000d1';
const taskId='00000000-0000-4000-8000-0000000000e1';
const nfcId='00000000-0000-4000-8000-0000000000e2';
const requestId='00000000-0000-4000-8000-0000000000f1';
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

let user:Row;
let document:Row;
let documents:Row[];
let visibleDocuments:Row[];
let documentTotal:number;
let auditRows:Row[];
let measure:Row;
let tasks:Row[];
let documentSourceChecks:number;
let documentSourceOpen:boolean[];
let nfcSourceOpen:boolean;
let archiveRow:Row;
let availableVersions:Row[];
let reminderRow:Row;
let reminderAcknowledged:boolean;
let deletionRequests:Row[];
let policyRows:Row[];
let auditLimitRows:Row[];
let documentAtLock:Row|null;

function orderedPolicies(){
  return [...policyRows].sort((left,right)=>{
    const generic=(Number(left.document_type===null)-Number(right.document_type===null));
    return generic||String(right.updated_at??'').localeCompare(String(left.updated_at??''));
  });
}
function policyHold(aggregated:boolean){
  if(aggregated)return {
    legal_hold:policyRows.some(row=>row.legal_hold===true),
    deletion_hold:policyRows.some(row=>row.deletion_hold===true),
  };
  const policy=orderedPolicies()[0]??{};
  return {legal_hold:policy.legal_hold===true,deletion_hold:policy.deletion_hold===true};
}
function visibleTask(row:Row,sql:string){
  if(row.document_id)return true;
  return sql.includes('d.id IS NULL');
}

function auth(requestBuilder:request.Test){
  return requestBuilder.set('Cookie',csrf).set('x-csrf-token','csrf-value');
}
function auditEvents(){
  return queryMock.mock.calls
    .filter(([sql])=>String(sql).includes('INSERT INTO audit_events'))
    .map(([,values])=>({event:String((values as unknown[])[2]),details:(values as unknown[])[5]}));
}
function sqlCalls(){
  return queryMock.mock.calls.map(([sql])=>String(sql));
}
function normalizedSqlCalls(){
  return queryMock.mock.calls.map(([sql])=>String(sql).replace(/\s+/g,' '));
}
function stats(){
  const rows=visibleDocuments;
  const by=(key:string,value:unknown)=>rows.filter(row=>row[key]===value).length;
  return {
    total:rows.length,approved:by('approval_status','approved'),draft:by('approval_status','draft'),
    pending_approval:by('approval_status','pending_approval'),returned:0,archived:by('approval_status','archived'),
    expired:0,expiring_30d:0,missing_file:0,scan_pending:0,scan_error:0,quarantined:0,review_due:0,review_overdue:0,
    frist_today:0,frist_7d:0,frist_30d:0,frist_60d:0,frist_overdue:0,frist_expired:0,frist_not_yet_valid:0,
    frist_unlimited:0,frist_no_validity:0,review_pending:0,review_due_soon:0,review_none:0,responsibility_missing:0,
  };
}
function filterOptions(){
  return {
    sites:visibleDocuments.length?[{id:site,name:'Objekt Nord'}]:[],customers:[],employees:[],responsible_employees:[],
    locations:[],devices:[],nfc_devices:[],employee_categories:[],customer_categories:[],
    types:['Konzept'],document_numbers:['DMS-1'],
  };
}
function applyDocumentUpdate(sql:string,values:unknown[]){
  const text=String(sql).replace(/\s+/g,' ');
  if(text.includes("document_status='active'")&&document.document_status!=='active')return result([]);
  const patch:Row={};
  if(text.includes("escalation_status='acknowledged'"))patch.escalation_status='acknowledged';
  if(text.includes("escalation_status='resolved'"))patch.escalation_status='resolved';
  for(const match of text.matchAll(/\b([a-z_]+)=\$(\d+)/g))patch[match[1]]=values[Number(match[2])-1];
  document={...document,...patch};
  return result([document]);
}
function makeDocument(id:string,title:string,siteId:string):Row{
  return {
    id,tenant_id:tenant,site_id:siteId,title,description:null,document_number:id===documentId?'DMS-1':'DMS-2',
    document_type:'Konzept',approval_status:'approved',document_status:'active',customer_id:null,
    employee_id:null,responsible_employee_id:employeeId,deputy_employee_id:null,
    valid_from:'2026-01-01',valid_until:'2027-01-01',review_on:'2027-12-01',next_review_on:null,next_action:null,
    legal_hold:false,deletion_hold:false,escalation_status:'none',archived_at:null,
    created_at:'2026-01-01T00:00:00Z',updated_at:'2026-01-02T00:00:00Z',
  };
}

beforeEach(()=>{
  user=admin;
  document=makeDocument(documentId,'Sicherheitskonzept',site);
  documents=[document,makeDocument(otherDocumentId,'Fremdakt',otherSite)];
  visibleDocuments=[document];
  documentTotal=5001;
  auditRows=[{
    id:versionId,event_type:'dms.document.approved',entity_id:otherDocumentId,
    details:{version_no:1},actor_email:'admin@example.invalid',created_at:'2026-01-02T00:00:00Z',
  }];
  measure={
    id:taskId,tenant_id:tenant,title:'Frist prüfen',description:null,status:'open',source_type:'quality',
    source_id:documentId,source_key:'legacy',document_id:documentId,site_id:site,
    assigned_employee_id:employeeId,affected_employee_ids:null,due_at:'2027-01-01T00:00:00Z',
    priority:'medium',completion_comment:null,created_at:'2026-01-01T00:00:00Z',updated_at:'2026-01-01T00:00:00Z',
  };
  tasks=[measure];
  documentSourceChecks=0;
  documentSourceOpen=[false,false];
  nfcSourceOpen=false;
  archiveRow={
    ...document,total:1,policy_name:'Konzepte',policy_legal_hold:false,policy_deletion_hold:false,
    retention_days:3650,start_basis:'version_created',retention_until:'2020-01-01T00:00:00Z',
    retention_planned_end:'2030-01-01T00:00:00Z',retention_start:'2026-01-01T00:00:00Z',
    latest_lifecycle_state:'available',scan_status:'available',deletion_proposed:false,
    responsible_employee_name:'Ada',
  };
  availableVersions=[{lifecycle_state:'available'}];
  reminderRow={event_key:`dms-validity:${documentId}:s2:2027-01-01`,kind:'escalation',stage:2,due_date:'2027-01-01',
    days:14,event_type:'dms.validity.expiring',delivery_status:'failed',delivered_at:null,
    acknowledged_at:null,attempts:1,last_error:'provider down',created_at:'2026-03-02T09:00:00Z'};
  reminderAcknowledged=false;
  deletionRequests=[];
  policyRows=[];
  auditLimitRows=auditRows;
  documentAtLock=null;
  configureDmsAdapters({
    put:async()=>undefined,
    get:async()=>({content:Buffer.from('x')}),
    delete:async()=>undefined,
    ready:async()=>undefined,
  },{scan:async()=>({clean:true}),ready:async()=>undefined});
  queryMock.mockReset();
  queryMock.mockImplementation(async(rawSql:string,values:unknown[]=[])=>{
    const sql=String(rawSql);
    const text=sql.replace(/\s+/g,' ');
    if(text.includes('FROM sessions'))return result([user]);
    if(text.includes('pg_advisory_xact_lock'))return result([]);
    if(text.includes('WITH authorized AS'))return result([{stats:JSON.stringify(stats()),filter_options:JSON.stringify(filterOptions())}]);
    if(text.includes('SELECT d.id::text AS id'))return result(documents.map(row=>({id:row.id})));
    if(text.includes('SELECT count(*)::integer AS total FROM dms_documents d WHERE'))return result([{total:documentTotal}]);
    if(text.includes("json_agg(json_build_object('lifecycle_state'")){
      const open=documentSourceOpen[Math.min(documentSourceChecks,documentSourceOpen.length-1)]??false;
      documentSourceChecks+=1;
      return result(open?[{...document,approval_status:'draft',versions:[]}]:[{...document,versions:availableVersions}]);
    }
    if(text.includes('/* dms:documents-select */')){
      return result(visibleDocuments.map(row=>({...row,versions:availableVersions,
        site_name:'Objekt Nord',responsible_employee_name:'Ada'})));
    }
    if(text.includes('FROM audit_events a')){
      return result(auditLimitRows.slice(0,Number(values[2])||auditLimitRows.length));
    }
    if(text.includes('FROM dms_documents')&&text.includes('FOR UPDATE'))return result([documentAtLock??document]);
    if(text.includes('SELECT * FROM dms_documents WHERE tenant_id=$1 AND id=$2'))return result(values[1]===documentId?[document]:[]);
    if(text.includes('UPDATE dms_documents'))return applyDocumentUpdate(text,values);
    if(text.includes('FROM dms_retention_policies p WHERE')&&text.includes('bool_or')
      &&!text.includes('FROM dms_documents')&&!text.includes('FROM dms_versions')){
      return result([policyHold(true)]);
    }
    if(text.includes('FROM dms_retention_policies p WHERE p.tenant_id=$1 AND p.enabled=true'))return result(policyRows);
    if(text.includes('FROM dms_versions v JOIN dms_documents d')&&text.includes('dms_retention_policies')){
      const holds=policyHold(text.includes('bool_or'));
      return result([{
        version_id:versionId,document_id:documentId,retention_until:null,object_key:'tenant/doc/version',
        start_basis:'version_created',retention_days:3650,retention_planned_end:'2020-01-01T00:00:00Z',
        legal_hold:false,deletion_hold:false,
        policy_legal_hold:holds.legal_hold,policy_deletion_hold:holds.deletion_hold,
      }]);
    }
    if(text.includes('SELECT DISTINCT employee_id FROM employee_object_assignments')){
      return result((Array.isArray(values[1])?values[1]:[]).map(id=>({employee_id:id})));
    }
    if(text.includes('SELECT id FROM employees WHERE tenant_id=$1 AND user_id=$2'))return result([{id:employeeId}]);
    if(text.includes('SELECT id FROM employees')){
      const ids=Array.isArray(values[1])?values[1]:[values[1]];
      return result(ids.filter(Boolean).map(id=>({id})));
    }
    if(text.includes('SELECT id FROM sites WHERE tenant_id=$1 AND id=$2'))return result([{id:values[1]}]);
    if(text.includes('SELECT count(*)::integer total FROM operations_measures m')){
      return result([{total:tasks.filter(row=>visibleTask(row,sql)).length}]);
    }
    if(text.includes('FROM operations_measures m')){
      return result(tasks.filter(row=>visibleTask(row,sql)).map(row=>({...row,
        document_title:document.title,site_name:'Objekt Nord',assigned_employee_name:'Ada',affected_employee_names:[]})));
    }
    if(text.includes('source_key LIKE')){
      const prefix=String(values[1]??'').replace(/%$/,'');
      return result(tasks.filter(row=>String(row.source_key??'').startsWith(prefix)));
    }
    if(text.includes('SELECT * FROM operations_measures WHERE tenant_id=$1 AND source_key=$2')){
      return result(tasks.filter(row=>row.source_key===values[1]));
    }
    if(text.includes('SELECT * FROM operations_measures WHERE tenant_id=$1 AND id=$2')){
      return result(tasks.filter(row=>row.id===values[1]));
    }
    if(text.includes('INSERT INTO operations_measures')){
      const row:Row={
        id:String(values[0]),tenant_id:tenant,title:String(values[2]),description:values[3]??null,
        priority:String(values[4]),status:'open',assigned_employee_id:values[5]??null,site_id:values[6]??null,
        due_at:values[7]??null,source_type:String(values[8]),source_id:String(values[9]),
        source_key:String(values[10]),document_id:String(values[11]),affected_employee_ids:values[12]??null,
        created_at:'2026-01-01T00:00:00Z',updated_at:'2026-01-01T00:00:00Z',
      };
      tasks.push(row);
      return result([row]);
    }
    if(text.includes('INSERT INTO operations_measure_history'))return result([],1);
    if(text.includes('UPDATE operations_measures SET'))return result([{...measure,status:'done'}]);
    if(text.includes('FROM nfc_devices n WHERE')){
      return result(nfcSourceOpen?[{id:nfcId,status:'lost'}]:[]);
    }
    if(text.includes('FROM dms_documents d LEFT JOIN LATERAL')){
      const holds=policyHold(text.includes('bool_or'));
      return result([{...archiveRow,policy_legal_hold:holds.legal_hold,policy_deletion_hold:holds.deletion_hold}]);
    }
    if(text.includes('FROM dms_versions v WHERE v.tenant_id=$1 AND v.document_id=$2'))return result(availableVersions);
    if(text.includes('SELECT id FROM dms_versions WHERE tenant_id=$1 AND id=$2 AND document_id=$3'))return result([{id:versionId}]);
    if(text.includes('UPDATE dms_reminder_state')){
      if(text.includes("event_type='dms.escalation.raised'"))reminderAcknowledged=true;
      return result([],1);
    }
    if(text.includes('FROM dms_reminder_state s LEFT JOIN LATERAL')){
      const correct=sql.includes('EXISTS (SELECT 1 FROM notification_deliveries')
        &&sql.includes('d.sent_at delivered_at')&&sql.includes('max(x.attempts)');
      return result(correct?[{...reminderRow,delivery_status:'delivered',
        delivered_at:'2026-03-02T10:00:00Z',attempts:3,last_error:null,
        acknowledged_at:reminderAcknowledged?'2026-03-02T10:30:00Z':reminderRow.acknowledged_at,
      }]:[reminderRow]);
    }
    if(text.includes('FROM dms_reminder_state'))return result([{total:1}]);
    if(text.includes('SELECT * FROM dms_deletion_requests WHERE tenant_id=$1 AND id=$2'))return result(deletionRequests);
    if(text.includes('UPDATE dms_deletion_requests SET status'))return result([{...deletionRequests[0],status:values[2]}]);
    if(text.includes('SELECT * FROM dms_deletion_requests WHERE tenant_id=$1 AND document_id=$2')){
      return result(deletionRequests.filter(row=>row.document_id===values[1]&&row.version_id===null));
    }
    if(text.includes('INSERT INTO dms_deletion_requests')){
      if(deletionRequests.some(row=>row.version_id===null&&row.document_id===values[1]))return result([],0);
      const row:Row={id:String(values[0]??requestId),tenant_id:tenant,document_id:values[1],
        version_id:values[2]??null,reason:String(values[3]),requested_by:values[4],status:'proposed',
        reviewed_by:null,reviewed_at:null,legal_hold:false,created_at:'2026-01-01T00:00:00Z'};
      deletionRequests.push(row);
      return result([row]);
    }
    if(text.includes('INSERT INTO audit_events'))return result([],1);
    return result([]);
  });
});

describe('Stage-2-Härtung: Berichte und Archiv',()=>{
  it('M3: Aktivitätsberichte verwenden nur gefilterte Dokumente und melden die echte Zeilenzahl',async()=>{
    const response=await auth(request(app).get('/api/v1/dms/reports/activity/export').query({
      format:'csv',site_id:site,quality:'vollstaendig',from:'2026-01-01',to:'2026-12-31',
    }));
    expect(response.status).toBe(200);
    const auditQuery=queryMock.mock.calls.find(([sql])=>String(sql).replace(/\s+/g,' ').includes('FROM audit_events a'));
    expect(auditQuery?.[1]?.[1]).toEqual([documentId]);
    expect(response.headers['x-report-row-count']).toBe('1');
    expect(response.headers['x-report-total']).toBe('1');
    expect(response.headers['x-report-truncated']).toBe('false');
    const audit=auditEvents().find(event=>event.event==='dms.report.exported');
    expect(audit?.details).toEqual(expect.objectContaining({total:1,truncated:false,count:1}));
  });

  it('M4: Archivfilter und Anzeige verwenden denselben Ablaufausdruck',async()=>{
    const response=await auth(request(app).get('/api/v1/dms/archive/query').query({status:'abgelaufen'}));
    expect(response.status).toBe(200);
    const sql=normalizedSqlCalls().find(value=>value.includes('FROM dms_documents d LEFT JOIN LATERAL'))??'';
    const where=sql.slice(sql.indexOf(' WHERE '));
    expect(where).toContain('make_interval(days => p.retention_days)');
    expect(where).not.toContain('latest.retention_until<=now()');
    expect(sql.match(/make_interval\(days => p\.retention_days\)/g)?.length??0).toBeGreaterThanOrEqual(2);
  });

  it('M5: Archivklassifikation nutzt die tatsächliche Fassungslage',async()=>{
    const ok=await auth(request(app).get('/api/v1/dms/archive/query').query({status:'all'}));
    expect(ok.body.rows[0]).toEqual(expect.objectContaining({id:documentId,document_status:'gueltig'}));
    availableVersions=[];
    archiveRow={...archiveRow,latest_lifecycle_state:null};
    const missing=await auth(request(app).get('/api/v1/dms/archive/query').query({status:'all'}));
    expect(missing.body.rows[0].document_status).toBe('nicht_freigegeben');
    const sql=normalizedSqlCalls().find(value=>value.includes('FROM dms_documents d LEFT JOIN LATERAL'))??'';
    expect(sql).toContain('latest.lifecycle_state latest_lifecycle_state');
  });

  it('N1: eine allgemeine Richtliniensperre wird nicht von einer neueren Typspezifischen verdeckt',async()=>{
    policyRows=[
      {document_type:'Konzept',legal_hold:false,deletion_hold:false,updated_at:'2026-02-01T00:00:00Z'},
      {document_type:null,legal_hold:true,deletion_hold:false,updated_at:'2026-01-01T00:00:00Z'},
    ];
    const response=await auth(request(app).get('/api/v1/dms/archive/query').query({status:'all'}));
    expect(response.status).toBe(200);
    expect(response.body.rows[0].legal_hold).toBe(true);
    const sql=normalizedSqlCalls().find(value=>value.includes('FROM dms_documents d LEFT JOIN LATERAL'))??'';
    expect(sql).toContain('bool_or(p.legal_hold)');
  });

  it('N3: der Aktivitätsexport meldet bei genau 5000 Zeilen keine Kürzung',async()=>{
    auditLimitRows=Array.from({length:5000},(_,index)=>({
      id:`00000000-0000-4000-8000-${String(index+1).padStart(12,'0')}`,
      event_type:'dms.document.approved',entity_id:documentId,details:{},actor_email:'admin@example.invalid',
      created_at:'2026-01-02T00:00:00Z',
    }));
    const exact=await auth(request(app).get('/api/v1/dms/reports/activity/export').query({format:'csv',from:'2026-01-01',to:'2026-12-31'}));
    expect(exact.status).toBe(200);
    expect(exact.headers['x-report-row-count']).toBe('5000');
    expect(exact.headers['x-report-truncated']).toBe('false');
    auditLimitRows=[...auditLimitRows,{...auditLimitRows[0],id:'00000000-0000-4000-8000-000000001388'}];
    const over=await auth(request(app).get('/api/v1/dms/reports/activity/export').query({format:'csv',from:'2026-01-01',to:'2026-12-31'}));
    expect(over.headers['x-report-row-count']).toBe('5000');
    expect(over.headers['x-report-truncated']).toBe('true');
  });
});

describe('Stage-2-Härtung: Aufgaben und Sperren',()=>{
  it('M9: unterschiedliche Aufgabenpayloads erzeugen keine idempotente Wiedergabe',async()=>{
    tasks=[];
    const mutationId='00000000-0000-4000-8000-0000000000a1';
    const first=await auth(request(app).post('/api/v1/dms/tasks').send({
      title:'Frist prüfen',document_id:documentId,source_type:'quality',priority:'high',
      due_at:'2027-01-01T00:00:00Z',client_mutation_id:mutationId,
    }));
    expect(first.status).toBe(201);
    const replay=await auth(request(app).post('/api/v1/dms/tasks').send({
      title:'Frist prüfen',document_id:documentId,source_type:'quality',priority:'high',
      due_at:'2027-01-01T00:00:00Z',client_mutation_id:mutationId,
    }));
    expect(replay.status).toBe(200);
    const changed=await auth(request(app).post('/api/v1/dms/tasks').send({
      title:'Andere Aufgabe',document_id:documentId,source_type:'quality',priority:'low',
      due_at:'2028-01-01T00:00:00Z',client_mutation_id:mutationId,
    }));
    expect([400,409]).toContain(changed.status);
    expect(tasks).toHaveLength(1);
    const distinct=await auth(request(app).post('/api/v1/dms/tasks').send({
      title:'Andere Aufgabe ohne Mutations-ID',document_id:documentId,source_type:'quality',priority:'low',
    }));
    expect(distinct.status).toBe(201);
    expect(tasks).toHaveLength(2);
    expect(new Set(tasks.map(row=>row.source_key)).size).toBe(2);
  });

  it('M10: Abschluss prüft DMS-Quellen mit FOR UPDATE erneut und normalisiert nfc',async()=>{
    documentSourceOpen=[false,true];
    const race=await auth(request(app).patch(`/api/v1/dms/tasks/${taskId}`).send({
      status:'done',completion_comment:'Frist geprüft',
    }));
    expect(race.status).toBe(409);
    const calls=sqlCalls();
    const lock=calls.findIndex(sql=>sql.includes('FROM operations_measures')&&sql.includes('FOR UPDATE'));
    expect(lock).toBeGreaterThanOrEqual(0);
    const sourceMarker="json_agg(json_build_object('lifecycle_state'";
    expect(calls.slice(lock+1).some(sql=>sql.includes(sourceMarker))).toBe(true);

    nfcSourceOpen=true;
    tasks=[{...measure,id:'00000000-0000-4000-8000-0000000000e3',source_type:'nfc',source_id:nfcId,document_id:documentId}];
    const nfc=await auth(request(app).patch('/api/v1/dms/tasks/00000000-0000-4000-8000-0000000000e3').send({
      status:'done',completion_comment:'Gerät geprüft',
    }));
    expect(nfc.status).toBe(409);
    expect(sqlCalls().some(sql=>sql.includes('FROM nfc_devices n WHERE'))).toBe(true);
  });

  it('M11: Rechtssperren liefern die klassifizierte Fassungslage des Dokuments',async()=>{
    const response=await auth(request(app).patch(`/api/v1/dms/documents/${documentId}/holds`).send({
      legal_hold:true,deletion_hold:false,reason:'Rechtsstreit',
    }));
    expect(response.status).toBe(200);
    expect(response.body.has_available_version).toBe(true);
    expect(response.body.computed_status).toBe('gueltig');
    expect(normalizedSqlCalls().some(sql=>sql.includes('FROM dms_versions v WHERE v.tenant_id=$1 AND v.document_id=$2'))).toBe(true);
  });

  it('M13: Eskalationsbestätigung setzt acknowledged_at der Eskalationserinnerung',async()=>{
    document.escalation_status='escalated';
    const response=await auth(request(app).post(`/api/v1/dms/documents/${documentId}/escalation/acknowledge`).send({
      reason:'Frist geprüft',next_action:'Nachweis einholen',
    }));
    expect(response.status).toBe(200);
    const update=normalizedSqlCalls().find(sql=>sql.includes('UPDATE dms_reminder_state'))??'';
    expect(update).toContain("event_type='dms.escalation.raised'");
    expect(update).not.toContain("kind='escalation'");
    expect(update).toContain('acknowledged_at=now()');
    expect(update).toContain('next_action=');
    const history=await auth(request(app).get('/api/v1/dms/reminders/history').query({document_id:documentId}));
    expect(history.body.rows[0].acknowledged_at).not.toBeNull();
  });

  it('M16: Löschvorschläge ohne Version sind idempotent und auditieren nur die Neuanlage',async()=>{
    const first=await auth(request(app).post('/api/v1/dms/deletion-requests').send({
      document_id:documentId,reason:'Frist abgelaufen',
    }));
    expect(first.status).toBe(201);
    expect(auditEvents().filter(event=>event.event==='dms.deletion.proposed')).toHaveLength(1);
    expect(sqlCalls().some(sql=>sql.includes('INSERT INTO dms_deletion_requests')&&sql.includes('ON CONFLICT DO NOTHING'))).toBe(true);
    const replay=await auth(request(app).post('/api/v1/dms/deletion-requests').send({
      document_id:documentId,reason:'Frist abgelaufen',
    }));
    expect(replay.status).toBe(200);
    expect(replay.body.id).toBe(first.body.id);
    expect(auditEvents().filter(event=>event.event==='dms.deletion.proposed')).toHaveLength(1);
  });

  it('M16: Migration 074 ergänzt einen teilweisen Unique-Index ohne Datenverlust',()=>{
    const sql=readFileSync('migrations/074_dms_referential_hardening.sql','utf8');
    expect(sql).toMatch(/CREATE UNIQUE INDEX[^\n]*dms_deletion_requests[^\n]*\(tenant_id,document_id\)/);
    expect(sql).toContain("version_id IS NULL AND status='pending'");
    expect(sql).toContain('HAVING count(*)>1');
    expect(sql).not.toMatch(/DELETE FROM dms_deletion_requests/i);
  });

  it('N2: eine zwischen Prüfung und Commit gesetzte Rechtssperre verhindert die Archivierung',async()=>{
    documentAtLock={...document,legal_hold:true};
    const response=await auth(request(app).post(`/api/v1/dms/documents/${documentId}/archive-stage2`).send({reason:'Test'}));
    expect(response.status).toBe(409);
    expect(sqlCalls().some(sql=>sql.includes('FROM dms_documents')&&sql.includes('FOR UPDATE'))).toBe(true);
    expect(sqlCalls().some(sql=>sql.includes('UPDATE dms_documents'))).toBe(false);
  });

  it('N2: eine zwischen Prüfung und Commit gesetzte Rechtssperre verhindert die Löschfreigabe',async()=>{
    deletionRequests=[{id:requestId,tenant_id:tenant,document_id:documentId,version_id:null,
      reason:'Frist',requested_by:userId,status:'proposed',reviewed_by:null,reviewed_at:null,
      legal_hold:false,created_at:'2026-01-01T00:00:00Z'}];
    documentAtLock={...document,deletion_hold:true};
    const response=await auth(request(app).post(`/api/v1/dms/deletion-requests/${requestId}/decision`).send({decision:'approved',reason:'Test'}));
    expect(response.status).toBe(409);
    expect(sqlCalls().some(sql=>sql.includes('FROM dms_documents')&&sql.includes('FOR UPDATE'))).toBe(true);
    expect(auditEvents().some(event=>event.event==='dms.deletion.approved')).toBe(false);
  });

  it('N4: Aufgaben ohne Dokumentverknüpfung bleiben in der DMS-Abfrage sichtbar',async()=>{
    tasks=[{...measure,document_id:null,site_id:site}];
    const response=await auth(request(app).get('/api/v1/dms/tasks/query').query({status:'open'}));
    expect(response.status).toBe(200);
    expect(response.body.rows).toHaveLength(1);
    expect(response.headers['x-total-count']).toBe('1');
    const sql=normalizedSqlCalls().find(value=>value.includes('FROM operations_measures m'))??'';
    expect(sql).toContain('d.id IS NULL');
  });

  it('N1: Richtliniensperren blockieren Löschvorschlag und -entscheidung auch bei mehreren Richtlinien',async()=>{
    policyRows=[
      {document_type:'Konzept',legal_hold:false,deletion_hold:false,updated_at:'2026-02-01T00:00:00Z'},
      {document_type:null,legal_hold:true,deletion_hold:false,updated_at:'2026-01-01T00:00:00Z'},
    ];
    const propose=await auth(request(app).post('/api/v1/dms/deletion-requests').send({document_id:documentId,reason:'Frist'}));
    expect(propose.status).toBe(409);
    deletionRequests=[{id:requestId,tenant_id:tenant,document_id:documentId,version_id:null,
      reason:'Frist',requested_by:userId,status:'proposed',reviewed_by:null,reviewed_at:null,
      legal_hold:false,created_at:'2026-01-01T00:00:00Z'}];
    const decide=await auth(request(app).post(`/api/v1/dms/deletion-requests/${requestId}/decision`).send({decision:'approved',reason:'Test'}));
    expect(decide.status).toBe(409);
  });

  it('N1: der Aufbewahrungslauf respektiert die Sperre jeder passenden Richtlinie',async()=>{
    policyRows=[
      {document_type:'Konzept',legal_hold:false,deletion_hold:false,updated_at:'2026-02-01T00:00:00Z'},
      {document_type:null,legal_hold:false,deletion_hold:true,updated_at:'2026-01-01T00:00:00Z'},
    ];
    const response=await auth(request(app).post('/api/v1/dms/retention/apply').send({}));
    expect(response.status).toBe(200);
    expect(response.body).toEqual({proposed:0,blocked:1,deleted:0});
    const sql=normalizedSqlCalls().find(value=>value.includes('FROM dms_versions v JOIN dms_documents d'))??'';
    expect(sql).toContain('bool_or(p.legal_hold)');
  });
});

describe('Stage-2-Härtung: Erinnerungshistorie',()=>{
  it('M7: zugestellte Erinnerungen gewinnen auch hinter einer späteren Fehlzustellung',async()=>{
    const response=await auth(request(app).get('/api/v1/dms/reminders/history').query({document_id:documentId}));
    expect(response.status).toBe(200);
    expect(response.body.rows[0]).toEqual(expect.objectContaining({
      delivery_status:'delivered',delivered_at:'2026-03-02T10:00:00Z',attempts:3,
    }));
    const sql=normalizedSqlCalls().find(value=>value.includes('FROM dms_reminder_state s LEFT JOIN LATERAL'))??'';
    expect(sql.indexOf("EXISTS (SELECT 1 FROM notification_deliveries")).toBeLessThan(sql.indexOf("WHEN d.status='sent'"));
    expect(sql).toContain('d.sent_at delivered_at');
    expect(sql).toContain('max(x.attempts)');
  });
});

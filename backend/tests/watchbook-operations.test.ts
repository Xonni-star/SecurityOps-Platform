import request from 'supertest';
import type {QueryResult} from 'pg';
import {beforeEach,describe,expect,it,jest} from '@jest/globals';

const poolQueryMock=jest.fn();
const transactionQueryMock=jest.fn();
const transactionEvents:string[]=[];
const tenantContexts:string[]=[];

jest.unstable_mockModule('../src/db/pool.js',()=>({
  query:poolQueryMock,
  withTransaction:async(work:(client:unknown)=>Promise<unknown>)=>{
    transactionEvents.push('BEGIN');
    try{
      const value=await work({query:transactionQueryMock});
      transactionEvents.push('COMMIT');
      return value;
    }catch(error){
      transactionEvents.push('ROLLBACK');
      throw error;
    }
  },
  withLoginContext:async(_value:string,work:()=>Promise<unknown>)=>work(),
  withSessionContext:async(_value:string,work:()=>Promise<unknown>)=>work(),
  withTenantContext:async(value:string,work:()=>Promise<unknown>)=>{
    tenantContexts.push(value);
    return work();
  },
}));

const {app}=await import('../src/app.js');
const {
  escalationReminderInterval,
  evaluateWatchbookTaskClose,
  nextEscalationLevel,
  processWatchbookReminders,
  watchbookHandoverOffers,
}=await import('../src/services/watchbook-operations.js');
const {runIdempotentMutation,canonicalPayloadHash}=await import('../src/services/offline-sync.js');
const {incidentFingerprint}=await import('../src/services/incident-access.js');

const tenant='00000000-0000-4000-8000-00000000000a';
const otherTenant='00000000-0000-4000-8000-00000000000b';
const userId='00000000-0000-4000-8000-000000000001';
const otherUserId='00000000-0000-4000-8000-000000000002';
const assigneeId='00000000-0000-4000-8000-000000000003';
const siteId='00000000-0000-4000-8000-0000000000aa';
const otherSite='00000000-0000-4000-8000-0000000000bb';
const entryId='00000000-0000-4000-8000-0000000000cc';
const otherEntryId='00000000-0000-4000-8000-0000000000c1';
const taskId='00000000-0000-4000-8000-0000000000dd';
const otherTaskId='00000000-0000-4000-8000-0000000000d1';
const incidentId='00000000-0000-4000-8000-0000000000ee';
const otherIncidentId='00000000-0000-4000-8000-0000000000e1';
const handoverId='00000000-0000-4000-8000-0000000000ef';
const sectionId='00000000-0000-4000-8000-0000000000f0';
const typeId='00000000-0000-4000-8000-0000000000f1';
const priorityId='00000000-0000-4000-8000-0000000000f2';
const mutationId='00000000-0000-4000-8000-0000000000f3';

const csrf={Cookie:['securityops_session=opaque','securityops_csrf=csrf-value'],'x-csrf-token':'csrf-value'};
const permissions=[
  'watchbook:read','watchbook:write','watchbook:correct','watchbook:link:read','watchbook:attach:write',
  'operations_measures:read','operations_measures:write','handover:read',
  'incidents:read','incidents:write','watchbook_categories:write','watchbook_priorities:write',
];
const baseUser={
  id:userId,tenantId:tenant,email:'admin@example.invalid',role:'admin',permissions,permission_grants:[],
  site_ids:[siteId],is_system_admin:false,session_id:'session-1',csrf_token:'csrf-value',
  expires_at:'2099-01-01',device_id:'device-1',
};
let activeUser:Record<string,unknown>=baseUser;

const result=(rows:unknown[])=>({rows,rowCount:rows.length}) as unknown as QueryResult;
type Handler={match:(sql:string)=>boolean;rows:(sql:string,values:unknown[])=>unknown[]};
let handlers:Handler[]=[];

function on(match:string,rows:unknown[]|((sql:string,values:unknown[])=>unknown[])){
  handlers.push({match:sql=>sql.includes(match),rows:typeof rows==='function'?rows:()=>rows});
}
function onFirst(match:string,rows:unknown[]|((sql:string,values:unknown[])=>unknown[])){
  handlers.unshift({match:sql=>sql.includes(match),rows:typeof rows==='function'?rows:()=>rows});
}
function dispatch(sql:string,values:unknown[]=[]){
  if(sql.includes('FROM sessions s JOIN users u'))return result([activeUser]);
  const handler=handlers.find(candidate=>candidate.match(sql));
  return result(handler?handler.rows(sql,values):[]);
}
function calls(match:string){
  return [...poolQueryMock.mock.calls,...transactionQueryMock.mock.calls].filter(([sql])=>String(sql).includes(match));
}
function poolCalls(match:string){
  return poolQueryMock.mock.calls.filter(([sql])=>String(sql).includes(match));
}
function txCalls(match:string){
  return transactionQueryMock.mock.calls.filter(([sql])=>String(sql).includes(match));
}
function audits(event:string){
  return calls('INSERT INTO audit_events')
    .filter(call=>String(call[0]).includes(`'${event}'`)||(call[1] as unknown[])?.[2]===event)
    .map(call=>{
      const values=(call[1] as unknown[])??[];
      return (values[5]??values[3]) as Record<string,unknown>;
    });
}
function valuesOf(call:unknown[]|undefined){return (call?.[1] as unknown[])??[];}
function entryRow(overrides:Record<string,unknown>={}){
  return {id:entryId,tenant_id:tenant,site_id:siteId,created_by:userId,last_authored_by:userId,...overrides};
}
function measureRow(overrides:Record<string,unknown>={}){
  return {
    id:taskId,title:'Tor sichern',description:null,status:'open',priority:'high',assigned_user_id:assigneeId,
    site_id:siteId,due_at:null,source_type:'watchbook',source_id:entryId,entry_id:entryId,exception_reason:null,escalation_level:0,
    ...overrides,
  };
}
function reauthRow(overrides:Record<string,unknown>={}){
  return {
    role:activeUser.role??'admin',is_system_admin:activeUser.is_system_admin??false,
    permission_grants:activeUser.permission_grants??[],permissions:activeUser.permissions??[],
    site_ids:activeUser.site_ids??[siteId],...overrides,
  };
}
function useSiteGrants(code:string,scope:'site'|'own'|'tenant'='site',siteIds:string[]=[siteId]){
  activeUser={...baseUser,permissions:[],permission_grants:[{code,scope}],site_ids:siteIds};
}

beforeEach(()=>{
  poolQueryMock.mockReset();
  transactionQueryMock.mockReset();
  transactionEvents.length=0;
  tenantContexts.length=0;
  handlers=[];
  activeUser=baseUser;
  poolQueryMock.mockImplementation(async(sql:string,values:unknown[]=[])=>dispatch(String(sql),values));
  transactionQueryMock.mockImplementation(async(sql:string,values:unknown[]=[])=>dispatch(String(sql),values));
  on('LEFT JOIN LATERAL (SELECT authored_by FROM watchbook_revisions r0',()=>[entryRow()]);
  on('FROM users u WHERE u.tenant_id=$1 AND u.id=$2 FOR UPDATE OF u',()=>[reauthRow()]);
  on('INSERT INTO sync_receipts',[{id:'receipt-1'}]);
  on('INSERT INTO notifications',[]);
  on('INSERT INTO notification_deliveries',[]);
});

function taskRows(sql:string,values:unknown[]){
  const rows=[
    {id:taskId,title:'Tor sichern',site_id:siteId,created_by:userId,entry_id:entryId},
    {id:otherTaskId,title:'Fremdes Tor',site_id:null,created_by:otherUserId,entry_id:otherEntryId},
  ];
  if(sql.includes('FALSE'))return [];
  if(sql.includes('e.created_by=$2'))return rows.filter(row=>row.created_by===values[1]);
  if(sql.includes('e.site_id=ANY($2::uuid[])'))return rows.filter(row=>Array.isArray(values[1])&&values[1].includes(row.site_id));
  return rows;
}

describe('Wachbuch P3: reine Domänenlogik',()=>{
  it('erlaubt den Abschluss nur bei geschlossener Quelle oder begründeter Ausnahme',()=>{
    expect(evaluateWatchbookTaskClose({source_status:'closed',exception_reason:null})).toEqual({
      allowed:true,exceptionRequired:false,reason:null,
    });
    expect(evaluateWatchbookTaskClose({source_status:'open',exception_reason:null})).toEqual({
      allowed:false,exceptionRequired:true,reason:'exception_reason_required',
    });
    expect(evaluateWatchbookTaskClose({source_status:undefined,exception_reason:'   '})).toEqual({
      allowed:false,exceptionRequired:true,reason:'exception_reason_required',
    });
    expect(evaluateWatchbookTaskClose({source_status:null,exception_reason:'neun Zei'})).toMatchObject({
      allowed:false,reason:'exception_reason_required',
    });
    expect(evaluateWatchbookTaskClose({source_status:'open',exception_reason:'genau zehn'})).toEqual({
      allowed:true,exceptionRequired:true,reason:'source_open',
    });
    expect(evaluateWatchbookTaskClose({source_status:'open',exception_reason:'   ausreichend lang   '})).toEqual({
      allowed:true,exceptionRequired:true,reason:'source_open',
    });
  });

  it('verwendet die Eskalationsintervalle 24h/12h/4h/1h ohne level*60 Minuten',()=>{
    expect(escalationReminderInterval(-1)).toBe(24*60*60*1000);
    expect(escalationReminderInterval(0)).toBe(24*60*60*1000);
    expect(escalationReminderInterval(1)).toBe(12*60*60*1000);
    expect(escalationReminderInterval(2)).toBe(4*60*60*1000);
    expect(escalationReminderInterval(3)).toBe(60*60*1000);
    expect(escalationReminderInterval(4)).toBe(60*60*1000);
  });

  it('eskaliert ab der dritten Erinnerung eine Stufe und bleibt bei Stufe 3',()=>{
    expect([0,1,2].map(count=>nextEscalationLevel(1,count))).toEqual([1,1,1]);
    expect(nextEscalationLevel(1,3)).toBe(2);
    expect(nextEscalationLevel(2,5)).toBe(3);
    expect(nextEscalationLevel(3,6)).toBe(3);
  });

  it('bietet nur tatsächlich offene Maßnahmen und Vorfälle für Übergaben an',()=>{
    const items=[
      {id:'m1',status:'open'},{id:'m2',status:'in_progress'},{id:'m3',status:'done'},
      {id:'i1',status:'cancelled'},{id:'i2',status:'on_site'},{id:'i3',status:'completed'},
    ];
    expect(watchbookHandoverOffers(items)).toEqual(['m1','m2','i2']);
  });
});

describe('Idempotenz-Reason-Codes',()=>{
  interface Receipt{action:string;payload_hash:string;status:'completed'|'processing';response:unknown}
  function clientFor(inserted:boolean,receipt?:Receipt){
    const statements:Array<{sql:string;values:unknown[]}>=[];
    const query=async(sql:string,values:unknown[]=[])=>{
      statements.push({sql,values});
      if(sql.includes('INSERT INTO sync_receipts'))return result(inserted?[{id:'receipt-1'}]:[]);
      if(sql.includes('SELECT action,payload_hash,status,response FROM sync_receipts'))return result(receipt?[receipt]:[]);
      return result([]);
    };
    return {client:{query} as never,statements};
  }
  const input={tenantId:tenant,userId,mutationId,action:'watchbook.task.status' as const,payload:{status:'in_progress'}};

  it('führt eine neue Mutation aus und speichert die Antwort',async()=>{
    const {client,statements}=clientFor(true);
    const response=await runIdempotentMutation(client,input,async()=>({ok:true}));
    expect(response).toEqual({response:{ok:true},replayed:false});
    const completion=statements.find(statement=>statement.sql.includes("UPDATE sync_receipts SET status='completed'"));
    expect(completion?.values[3]).toBe(JSON.stringify({ok:true}));
  });

  it.each([
    ['SYNC_ACTION_MISMATCH',{action:'watchbook.incident',payload_hash:canonicalPayloadHash(input.payload),status:'completed',response:null}],
    ['SYNC_HASH_MISMATCH',{action:'watchbook.task.status',payload_hash:'wrong-hash',status:'completed',response:null}],
    ['SYNC_IN_PROGRESS',{action:'watchbook.task.status',payload_hash:canonicalPayloadHash(input.payload),status:'processing',response:null}],
  ] as const)('meldet %s bei wiederholter Mutation',async(code,receipt)=>{
    const {client}=clientFor(false,receipt);
    await expect(runIdempotentMutation(client,input,async()=>({ok:true}))).rejects.toMatchObject({reason_code:code,status:409});
  });

  it('gibt eine abgeschlossene Mutation ohne erneute Ausführung zurück',async()=>{
    const applied=jest.fn(async()=>({ok:true}));
    const {client}=clientFor(false,{
      action:'watchbook.task.status',payload_hash:canonicalPayloadHash(input.payload),status:'completed',response:{ok:true},
    });
    await expect(runIdempotentMutation(client,input,applied)).resolves.toEqual({response:{ok:true},replayed:true});
    expect(applied).not.toHaveBeenCalled();
  });
});

describe('processWatchbookReminders',()=>{
  const now=new Date('2026-11-30T00:00:00.000Z');
  const task={id:taskId,title:'Tor sichern',due_at:'2026-11-29T10:00:00.000Z',next_reminder_at:'2026-11-29T12:34:00.000Z',reminder_count:2,escalation_level:1};
  const incident={id:incidentId,description:'Vorfall',due_at:'2026-11-29T23:00:00.000Z',next_reminder_at:null,reminder_count:0,escalation_level:2};

  beforeEach(()=>{
    on('SELECT id FROM tenants ORDER BY id',[{id:tenant}]);
    on('FOR UPDATE SKIP LOCKED',(sql,values)=>{
      if(sql.includes('FROM operations_measures m'))return values[0]===tenant?[task]:[];
      return values[0]===tenant?[incident]:[];
    });
    on('SELECT 1 FROM notification_deliveries',[]);
    on("FROM notifications WHERE tenant_id=$1 AND event_type=$2",[]);
  });

  it('verwendet für Sperren, Dedup und Updates ausschließlich den Transaktions-Client',async()=>{
    await expect(processWatchbookReminders(now)).resolves.toEqual({notified:2});
    expect(new Set(tenantContexts)).toEqual(new Set([tenant]));
    expect(transactionEvents).toContain('COMMIT');
    expect(txCalls('FOR UPDATE SKIP LOCKED')).toHaveLength(2);
    expect(txCalls('SELECT 1 FROM notification_deliveries')).toHaveLength(2);
    expect(poolCalls('UPDATE operations_measures')).toHaveLength(0);
    expect(poolCalls('FOR UPDATE SKIP LOCKED')).toHaveLength(0);

    const bucket='202611291234';
    const keys=valuesOf(poolCalls('INSERT INTO notification_deliveries')[0])[1];
    expect(keys).toBe(`watchbook.task.reminder:${tenant}:${taskId}:${bucket}`);
    expect(valuesOf(txCalls('UPDATE operations_measures SET reminder_count')[0] as unknown[])).toEqual([
      tenant,taskId,0,'2026-11-30T04:00:00.000Z',2,
    ]);
    const incidentBucket='202611292300';
    expect(valuesOf(poolCalls('INSERT INTO notification_deliveries')[1] as unknown[])[1])
      .toBe(`watchbook.incident.reminder:${tenant}:${incidentId}:${incidentBucket}`);
    expect(valuesOf(txCalls('UPDATE incidents SET reminder_count')[0] as unknown[])).toEqual([
      tenant,incidentId,1,'2026-11-30T04:00:00.000Z',2,
    ]);
  });

  it('unterdrückt Erinnerungen mit vorhandenem Delivery-Event-Key',async()=>{
    onFirst('SELECT 1 FROM notification_deliveries',[{1:1}]);
    await expect(processWatchbookReminders(now)).resolves.toEqual({notified:0});
    expect(poolCalls('INSERT INTO notification_deliveries')).toHaveLength(0);
    expect(calls("FROM notifications WHERE tenant_id=$1 AND event_type=$2")).toHaveLength(0);
    expect(txCalls('UPDATE operations_measures SET reminder_count')).toHaveLength(1);
  });

  it('verwendet Bucket-Fallback in der Benachrichtigungshistorie',async()=>{
    onFirst("FROM notifications WHERE tenant_id=$1 AND event_type=$2",[{1:1}]);
    await expect(processWatchbookReminders(now)).resolves.toEqual({notified:0});
    const notificationCall=calls("FROM notifications WHERE tenant_id=$1 AND event_type=$2")[0];
    expect(valuesOf(notificationCall)[4]).toBe('%202611291234%');
    expect(valuesOf(notificationCall)[3]).toBe(taskId);
  });

  it('behandelt eine zukünftige next_reminder_at trotz überfälligem due_at nicht als fällig',async()=>{
    onFirst('FOR UPDATE SKIP LOCKED',(sql)=>{
      if(sql.includes('FROM operations_measures m'))return [{...task,next_reminder_at:'2026-12-01T00:00:00.000Z'}];
      return [];
    });
    await expect(processWatchbookReminders(now)).resolves.toEqual({notified:0});
    expect(txCalls('UPDATE operations_measures SET reminder_count')).toHaveLength(0);
  });

  it('verarbeitet jeden Mandanten in einer eigenen Transaktion',async()=>{
    onFirst('SELECT id FROM tenants ORDER BY id',[{id:tenant},{id:otherTenant}]);
    await processWatchbookReminders(now);
    expect(new Set(tenantContexts)).toEqual(new Set([tenant,otherTenant]));
    expect(transactionEvents.filter(event=>event==='BEGIN')).toHaveLength(2);
    expect(transactionEvents.filter(event=>event==='COMMIT')).toHaveLength(2);
    expect(valuesOf(txCalls('UPDATE operations_measures SET reminder_count')[0] as unknown[])[0]).toBe(tenant);
  });
});

describe('Wachbuch P3: Routenauth und Task-PATCH',()=>{
  beforeEach(()=>{
    on('SELECT m.*,e.id entry_id,e.site_id',()=>[measureRow()]);
    on('UPDATE operations_measures SET',()=>[measureRow()]);
  });

  it('filtert Aufgaben nach Scope, Paginiert und sortiert nach Priorität',async()=>{
    on('SELECT COUNT(*)::int total FROM operations_measures m',(sql,values)=>[{total:taskRows(sql,values).length}]);
    on('SELECT m.id,m.title,m.description,m.status,m.priority,m.due_at',taskRows);
    const response=await request(app)
      .get('/api/v1/watchbook/tasks?page=2&pageSize=1&sort=priority&dir=desc&status=open&overdue=true&escalated=true&q=Tor')
      .set(csrf);
    expect(response.status).toBe(200);
    expect(response.headers['x-total-count']).toBe('2');
    expect(response.headers['x-page-count']).toBe('2');
    expect(response.headers['x-page']).toBe('2');
    expect(response.headers['x-page-size']).toBe('1');
    const sql=String(calls('SELECT m.id,m.title,m.description')[0]?.[0]);
    expect(sql).toContain('ORDER BY CASE m.priority');
    expect(sql).toContain('m.due_at<now()');
    expect(sql).toContain('m.escalation_level>0');
    expect(sql).toContain('ILIKE');
    expect(sql).toContain('JOIN LATERAL (SELECT r0.subject FROM watchbook_revisions r0');
    expect(sql).toContain('r.subject entry_subject');
    expect(sql).toMatch(/LIMIT \$\d+ OFFSET \$\d+/);
  });

  it.each([
    ['own',[{code:'watchbook:read',scope:'own'}],[taskId]],
    ['site',[{code:'watchbook:read',scope:'site'}],[taskId]],
    ['tenant',[{code:'watchbook:read',scope:'tenant'}],[taskId,otherTaskId]],
    ['site-ohne-objekt',[{code:'watchbook:read',scope:'site'}],[]],
  ] as const)('zeigt im Scope %s nur zulässige Aufgaben',async(_label,grants,expected)=>{
    useSiteGrants('watchbook:read',_label==='site-ohne-objekt'?'site':grants[0].scope as 'own'|'site'|'tenant',
      _label==='site-ohne-objekt'?[]:[siteId]);
    on('SELECT COUNT(*)::int total FROM operations_measures m',(sql,values)=>[{total:taskRows(sql,values).length}]);
    on('SELECT m.id,m.title,m.description,m.status,m.priority,m.due_at',taskRows);
    const response=await request(app).get('/api/v1/watchbook/tasks').set(csrf);
    expect(response.status).toBe(200);
    expect(response.body.map((row:{id:string})=>row.id)).toEqual(expected);
    const sql=String(calls('SELECT m.id,m.title,m.description')[0]?.[0]);
    if(_label==='own')expect(sql).toContain('e.created_by=$2');
    if(_label==='site')expect(sql).toContain('e.site_id=ANY($2::uuid[])');
    if(_label==='site-ohne-objekt')expect(sql).toContain('FALSE');
    if(_label==='tenant')expect(sql).not.toContain('e.created_by=');
  });

  it('speichert Ausnahmen bei offenem Quelleintrag und auditiert ohne Klartext',async()=>{
    const reason='Ausnahme wegen laufender Nachprüfung';
    onFirst('SELECT user_id,action FROM sync_receipts',[]);
    on('SELECT m.*,e.id entry_id,e.site_id',()=>[measureRow()]);
    on('SELECT status FROM watchbook_revisions',[{status:'open'}]);
    onFirst('UPDATE operations_measures SET',[{...measureRow(),status:'done',exception_reason:reason}]);
    const response=await request(app).patch(`/api/v1/watchbook/tasks/${taskId}`).set(csrf)
      .set('Idempotency-Key',mutationId).send({status:'done',exception_reason:reason});
    expect(response.status).toBe(200);
    expect(response.body.exception_reason).toBe(reason);
    const update=valuesOf(calls('UPDATE operations_measures SET')[0]);
    expect(update[0]).toBe(tenant);
    expect(update[1]).toBe(taskId);
    expect(update[7]).toBe('done');
    expect(update[10]).toBe(userId);
    expect(update[12]).toBe(reason);
    const audit=audits('watchbook.task.changed')[0] as Record<string,unknown>;
    expect(audit).toMatchObject({result:'success',entry_id:entryId,site_id:siteId,from:'open',to:'done',exception:true,mutation_id:mutationId});
    expect(JSON.stringify(audit)).not.toContain('Nachprüfung');
    expect(transactionEvents).toContain('COMMIT');
  });

  it('lehnt den Abschluss ohne ausreichende Ausnahme mit 409 ab',async()=>{
    onFirst('SELECT user_id,action FROM sync_receipts',[]);
    on('SELECT m.*,e.id entry_id,e.site_id',()=>[measureRow()]);
    on('SELECT status FROM watchbook_revisions',[{status:'open'}]);
    const response=await request(app).patch(`/api/v1/watchbook/tasks/${taskId}`).set(csrf)
      .set('Idempotency-Key',mutationId).send({status:'done'});
    expect(response.status).toBe(409);
    expect(response.body.reason_code).toBe('WATCHBOOK_SOURCE_OPEN');
    expect(calls('UPDATE operations_measures SET')).toHaveLength(0);
    expect(transactionEvents).toContain('ROLLBACK');
  });

  it('validiert Ausnahmebegründungen und Statuswechsel',async()=>{
    const short=await request(app).patch(`/api/v1/watchbook/tasks/${taskId}`).set(csrf)
      .set('Idempotency-Key',mutationId).send({status:'done',exception_reason:'zu kurz'});
    expect(short.status).toBe(400);
    const invalid=await request(app).patch(`/api/v1/watchbook/tasks/${taskId}`).set(csrf)
      .set('Idempotency-Key',mutationId).send({status:'archived'});
    expect(invalid.status).toBe(400);
    expect(calls('UPDATE operations_measures SET')).toHaveLength(0);
  });

  it('erlaubt Abschluss ohne Ausnahme, wenn die Quelle geschlossen ist',async()=>{
    onFirst('SELECT user_id,action FROM sync_receipts',[]);
    on('SELECT m.*,e.id entry_id,e.site_id',()=>[measureRow()]);
    on('SELECT status FROM watchbook_revisions',[{status:'closed'}]);
    onFirst('UPDATE operations_measures SET',[measureRow({status:'done'})]);
    const response=await request(app).patch(`/api/v1/watchbook/tasks/${taskId}`).set(csrf)
      .set('Idempotency-Key',mutationId).send({status:'done'});
    expect(response.status).toBe(200);
    const audit=audits('watchbook.task.changed')[0] as Record<string,unknown>;
    expect(audit.exception).toBe(false);
  });

  it('validiert die Zuweisung gegen den Objektscope',async()=>{
    useSiteGrants('watchbook:write','site',[siteId]);
    onFirst('SELECT user_id,action FROM sync_receipts',[]);
    on('SELECT m.*,e.id entry_id,e.site_id',()=>[measureRow()]);
    onFirst('FROM users u WHERE u.tenant_id=$1 AND u.id=$2 FOR UPDATE OF u',()=>[reauthRow({
      permission_grants:[{code:'watchbook:write',scope:'site'}],permissions:[],site_ids:[siteId],
    })]);
    on('SELECT 1 FROM user_sites',[]);
    const response=await request(app).patch(`/api/v1/watchbook/tasks/${taskId}`).set(csrf)
      .set('Idempotency-Key',mutationId).send({assigned_user_id:otherUserId});
    expect(response.status).toBe(403);
    expect(response.body.reason_code).toBe('WATCHBOOK_FORBIDDEN');
    expect(calls('UPDATE operations_measures SET')).toHaveLength(0);
    expect(audits('watchbook.access.denied')[0]).toMatchObject({action:'measure',reason:'assignee_scope_denied',site_id:siteId});
    expect(transactionEvents).toContain('ROLLBACK');
  });

  it('benachrichtigt den Bearbeiter nach Statuswechsel',async()=>{
    onFirst('SELECT user_id,action FROM sync_receipts',[]);
    on('SELECT m.*,e.id entry_id,e.site_id',()=>[measureRow()]);
    onFirst('UPDATE operations_measures SET',[measureRow({status:'in_progress'})]);
    const response=await request(app).patch(`/api/v1/watchbook/tasks/${taskId}`).set(csrf)
      .set('Idempotency-Key',mutationId).send({status:'in_progress'});
    expect(response.status).toBe(200);
    const delivery=valuesOf(poolCalls('INSERT INTO notification_deliveries')[0]);
    expect(delivery[0]).toBe(tenant);
    expect(delivery[1]).toBe(`watchbook.task:${mutationId}`);
    expect(delivery[4]).toBe('watchbook.task.assigned');
    expect(String(delivery[3])).toContain('in_progress');
  });

  it('verhindert Sync-Replays durch einen anderen Benutzer',async()=>{
    onFirst('SELECT user_id,action FROM sync_receipts',[{user_id:otherUserId,action:'watchbook.task.status'}]);
    const response=await request(app).patch(`/api/v1/watchbook/tasks/${taskId}`).set(csrf)
      .set('Idempotency-Key',mutationId).send({status:'in_progress'});
    expect(response.status).toBe(403);
    expect(response.body.reason_code).toBe('SYNC_RECEIPT_OWNER_MISMATCH');
    expect(audits('watchbook.sync.conflict')[0]).toMatchObject({
      result:'denied',action:'task:write',reason:'SYNC_RECEIPT_OWNER_MISMATCH',mutation_id:mutationId,
    });
    expect(calls('UPDATE operations_measures SET')).toHaveLength(0);
  });

  it.each([
    ['SYNC_ACTION_MISMATCH',{action:'watchbook.incident',payload_hash:'any',status:'completed',response:null}],
    ['SYNC_HASH_MISMATCH',{action:'watchbook.task.status',payload_hash:'wrong',status:'completed',response:null}],
    ['SYNC_IN_PROGRESS',{action:'watchbook.task.status',payload_hash:'wrong',status:'processing',response:null}],
  ] as const)('auditiert %s bei der Task-Mutation',async(code,receipt)=>{
    const body={status:'in_progress'};
    onFirst('SELECT user_id,action FROM sync_receipts',[]);
    onFirst('INSERT INTO sync_receipts',[]);
    on('SELECT action,payload_hash,status,response FROM sync_receipts',()=>[{
      ...receipt,
      payload_hash:code==='SYNC_HASH_MISMATCH'?receipt.payload_hash:canonicalPayloadHash(body),
      status:code==='SYNC_IN_PROGRESS'?'processing':receipt.status,
    }]);
    const response=await request(app).patch(`/api/v1/watchbook/tasks/${taskId}`).set(csrf)
      .set('Idempotency-Key',mutationId).send(body);
    expect(response.status).toBe(409);
    expect(response.body.reason_code).toBe(code);
    expect(audits('watchbook.sync.conflict')[0]).toMatchObject({reason:code,mutation_id:mutationId});
    expect(poolCalls('INSERT INTO notification_deliveries')).toHaveLength(0);
  });

  it('gibt replays ohne erneute Ausführung zurück',async()=>{
    const body={status:'in_progress'};
    const row=measureRow({status:'in_progress'});
    onFirst('SELECT user_id,action FROM sync_receipts',[]);
    onFirst('INSERT INTO sync_receipts',[]);
    on('SELECT action,payload_hash,status,response FROM sync_receipts',[{
      action:'watchbook.task.status',payload_hash:canonicalPayloadHash(body),status:'completed',response:{row},
    }]);
    const response=await request(app).patch(`/api/v1/watchbook/tasks/${taskId}`).set(csrf)
      .set('Idempotency-Key',mutationId).send(body);
    expect(response.status).toBe(200);
    expect(response.body.id).toBe(taskId);
    // Der Idempotenz-Claim steht vor der Zustandsänderung: der Replay liefert
    // nur die gespeicherte Antwort und schreibt weder UPDATE, Historie noch Audit.
    expect(calls('UPDATE operations_measures SET')).toHaveLength(0);
    expect(calls('INSERT INTO operations_measure_history')).toHaveLength(0);
    expect(poolCalls('INSERT INTO notification_deliveries')).toHaveLength(0);
  });

  it('autorisiert Replays gegen den frischen Berechtigungsstand',async()=>{
    const body={status:'in_progress'};
    onFirst('SELECT user_id,action FROM sync_receipts',[]);
    onFirst('FROM users u WHERE u.tenant_id=$1 AND u.id=$2 FOR UPDATE OF u',()=>[reauthRow({
      role:'viewer',permission_grants:[],permissions:['watchbook:read'],site_ids:[siteId],
    })]);
    onFirst('INSERT INTO sync_receipts',[]);
    on('SELECT action,payload_hash,status,response FROM sync_receipts',[{
      action:'watchbook.task.status',payload_hash:canonicalPayloadHash(body),status:'completed',response:{row:measureRow()},
    }]);
    const response=await request(app).patch(`/api/v1/watchbook/tasks/${taskId}`).set(csrf)
      .set('Idempotency-Key',mutationId).send(body);
    expect(response.status).toBe(403);
    expect(response.body.reason_code).toBe('WATCHBOOK_FORBIDDEN');
    expect(audits('watchbook.access.denied')[0]).toMatchObject({reason:'reauthorization_denied',mutation_id:mutationId});
    expect(calls('UPDATE operations_measures SET')).toHaveLength(0);
    expect(transactionEvents).toContain('ROLLBACK');
  });

  it('gibt die Maßnahmenhistorie mit scoped Zugriff zurück',async()=>{
    on('SELECT m.id,e.id entry_id FROM operations_measures m',[{id:taskId,entry_id:entryId}]);
    on('SELECT h.*,u.email actor_email FROM operations_measure_history h',[
      {id:'h1',event_type:'status_changed',from_status:'open',to_status:'in_progress'},
    ]);
    const response=await request(app).get(`/api/v1/watchbook/tasks/${taskId}/history`).set(csrf);
    expect(response.status).toBe(200);
    expect(response.body[0]).toMatchObject({event_type:'status_changed',to_status:'in_progress'});
    expect(String(calls('SELECT h.*,u.email actor_email')[0]?.[0])).toContain('ORDER BY h.created_at,h.id');
  });
});

describe('Wachbuch P3: Eskalation',()=>{
  beforeEach(()=>{
    onFirst('SELECT user_id,action FROM sync_receipts',[]);
    on('SELECT m.*,e.id entry_id,e.site_id',()=>[measureRow()]);
    on('UPDATE operations_measures SET escalation_level',[measureRow()]);
  });

  it.each([1,2,3] as const)('eskaliert auf Stufe %s mit dem richtigen Intervall',async(level)=>{
    const nowSpy=jest.spyOn(Date,'now').mockReturnValue(new Date('2026-11-30T00:00:00.000Z').getTime());
    try{
      const body={level,reason:'Eskalation nach mehreren Erinnerungen',client_mutation_id:mutationId};
      const response=await request(app).post(`/api/v1/watchbook/tasks/${taskId}/escalate`).set(csrf).send(body);
      expect(response.status).toBe(200);
      const update=valuesOf(calls('UPDATE operations_measures SET escalation_level')[0]);
      expect(update[2]).toBe(level);
      expect(update[3]).toBe(new Date(Date.now()+escalationReminderInterval(level)).toISOString());
      expect(update[4]).toBe(userId);
      expect(valuesOf(calls('INSERT INTO operations_measure_history')[0])[2]).toBe('escalated');
      const audit=audits('watchbook.task.escalated')[0] as Record<string,unknown>;
      expect(audit).toMatchObject({level,reason_provided:true,mutation_id:mutationId});
      expect(JSON.stringify(audit)).not.toContain('Eskalation nach');
      const delivery=valuesOf(poolCalls('INSERT INTO notification_deliveries')[0]);
      expect(delivery[1]).toBe(`watchbook.escalation:${mutationId}`);
      expect(String(delivery[2])).toContain(`Stufe ${level}`);
    }finally{nowSpy.mockRestore();}
  });

  it('verzichtet bei notify=false auf die Benachrichtigung',async()=>{
    const response=await request(app).post(`/api/v1/watchbook/tasks/${taskId}/escalate`).set(csrf).send({
      level:2,reason:'Eskalation ohne Benachrichtigung',client_mutation_id:mutationId,notify:false,
    });
    expect(response.status).toBe(200);
    expect(poolCalls('INSERT INTO notification_deliveries')).toHaveLength(0);
  });

  it('lehnt eine Eskalation ohne Begründung ab',async()=>{
    const response=await request(app).post(`/api/v1/watchbook/tasks/${taskId}/escalate`).set(csrf).send({
      level:4,reason:'kurz',client_mutation_id:mutationId,
    });
    expect(response.status).toBe(400);
    expect(calls('UPDATE operations_measures SET escalation_level')).toHaveLength(0);
  });
});

describe('Wachbuch P3: Vorfälle',()=>{
  it('liefert echte Vorfall-Optionen aus der Datenbank',async()=>{
    on('SELECT id,code,name FROM incident_types',[
      {id:typeId,code:'security',name:'Sicherheitsvorfall'},
    ]);
    on('SELECT id,code,name,rank FROM alarm_priorities',[
      {id:priorityId,code:'high',name:'Hoch',rank:2},
    ]);
    const response=await request(app).get('/api/v1/watchbook/incident-options').set(csrf);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      types:[{id:typeId,code:'security',name:'Sicherheitsvorfall'}],
      priorities:[{id:priorityId,code:'high',name:'Hoch',rank:2}],
    });
  });

  it.each([
    ['site',[{code:'incidents:read',scope:'site'}],[incidentId]],
    ['tenant',[{code:'incidents:read',scope:'tenant'}],[incidentId,otherIncidentId]],
    ['site-ohne-objekt',[{code:'incidents:read',scope:'site'}],[]],
  ] as const)('filtert Vorfälle im Scope %s inklusive Pagination',async(label,grants,expected)=>{
    useSiteGrants('incidents:read',label==='site-ohne-objekt'?'site':grants[0].scope as 'own'|'site'|'tenant',
      label==='site-ohne-objekt'?[]:[siteId]);
    on('SELECT COUNT(DISTINCT i.id)::int total FROM incidents i',[{total:expected.length}]);
    on('SELECT DISTINCT i.id,i.incident_number,i.description,i.status,i.source,i.source_key',[
      {id:incidentId,site_id:siteId,owner:userId},
      {id:otherIncidentId,site_id:otherSite,owner:otherUserId},
    ]);
    const response=await request(app)
      .get(`/api/v1/watchbook/incidents?entry_id=${entryId}&status=on_site&escalated=true&sort=due&dir=asc&page=1&pageSize=1`)
      .set(csrf);
    expect(response.status).toBe(200);
    expect(response.headers['x-total-count']).toBe(String(expected.length));
    expect(response.headers['x-page-size']).toBe('1');
    const sql=String(calls('SELECT DISTINCT i.id,i.incident_number')[0]?.[0]);
    expect(sql).toMatch(/l\.entry_id=\$\d+/);
    expect(sql).toMatch(/i\.status=\$\d+/);
    expect(sql).toContain('i.escalation_level>0');
    expect(sql).toContain('ORDER BY i.due_at ASC');
    if(label==='site')expect(sql).toContain('i.site_id=ANY($2::uuid[])');
    if(label==='site-ohne-objekt')expect(sql).toContain('FALSE');
    if(label==='tenant')expect(sql).not.toContain('e.created_by=');
  });

  it('verweigert den Vorfall-Listenzugriff mit reinem own-Scope',async()=>{
    useSiteGrants('incidents:read','own',[siteId]);
    const response=await request(app).get('/api/v1/watchbook/incidents').set(csrf);
    expect(response.status).toBe(403);
    expect(audits('watchbook.access.denied')[0]).toMatchObject({action:'incident:read',reason:'permission_denied'});
  });

  it('verknüpft einen Vorfall über eine idempotente Mutation',async()=>{
    onFirst('SELECT user_id,action FROM sync_receipts',[]);
    on('SELECT id,site_id,created_by FROM incidents',[{id:incidentId,site_id:siteId,created_by:userId}]);
    on('INSERT INTO watchbook_incident_links',[{id:'link-1',entry_id:entryId,incident_id:incidentId}]);
    const response=await request(app).post(`/api/v1/watchbook/entries/${entryId}/incidents`).set(csrf).send({
      incident_id:incidentId,category:'caused',note:'Aus der Kontrolle',client_mutation_id:mutationId,
    });
    expect(response.status).toBe(201);
    const link=valuesOf(calls('INSERT INTO watchbook_incident_links')[0]);
    expect(link[1]).toBe(entryId);
    expect(link[2]).toBe(incidentId);
    expect(link[3]).toBe(userId);
    expect(link[4]).toBe('caused');
    const audit=audits('watchbook.incident.linked')[0] as Record<string,unknown>;
    expect(audit).toMatchObject({incident_id:incidentId,site_id:siteId,category:'caused',mutation_id:mutationId});
  });

  it('lehnt die Verknüpfung eines fremden Vorfalls ab',async()=>{
    useSiteGrants('incidents:write','site',[siteId]);
    onFirst('SELECT user_id,action FROM sync_receipts',[]);
    on('FROM users u WHERE u.tenant_id=$1 AND u.id=$2 FOR UPDATE OF u',()=>[reauthRow({
      permission_grants:[{code:'incidents:write',scope:'site'}],permissions:[],site_ids:[siteId],
    })]);
    on('SELECT id,site_id,created_by FROM incidents',[{id:incidentId,site_id:otherSite,created_by:otherUserId}]);
    const response=await request(app).post(`/api/v1/watchbook/entries/${entryId}/incidents`).set(csrf).send({
      incident_id:incidentId,client_mutation_id:mutationId,
    });
    expect(response.status).toBe(403);
    expect(response.body.reason_code).toBe('WATCHBOOK_FORBIDDEN');
    expect(calls('INSERT INTO watchbook_incident_links')).toHaveLength(0);
    expect(audits('watchbook.access.denied')[0]).toMatchObject({reason:'linked_resource_scope_denied',action:'incident:write'});
  });

  it('prüft die verknüpfte Ressource gegen den frischen Berechtigungsstand',async()=>{
    // Der Request-Snapshot besitzt noch incidents:write, die Transaktion liest
    // jedoch einen widerrufenen Grant. Die Prüfung darf nicht den Snapshot nutzen.
    onFirst('SELECT user_id,action FROM sync_receipts',[]);
    onFirst('FROM users u WHERE u.tenant_id=$1 AND u.id=$2 FOR UPDATE OF u',()=>[reauthRow({
      permission_grants:[],permissions:['watchbook:read'],site_ids:[siteId],
    })]);
    on('SELECT id,site_id,created_by FROM incidents',[{id:incidentId,site_id:siteId,created_by:userId}]);
    const response=await request(app).post(`/api/v1/watchbook/entries/${entryId}/incidents`).set(csrf).send({
      incident_id:incidentId,client_mutation_id:mutationId,
    });
    expect(response.status).toBe(403);
    expect(response.body.reason_code).toBe('WATCHBOOK_FORBIDDEN');
    expect(calls('INSERT INTO watchbook_incident_links')).toHaveLength(0);
  });

  it('erzeugt einen Vorfall aus dem Eintrag mit source_key inklusive Mutations-ID',async()=>{
    onFirst('SELECT user_id,action FROM sync_receipts',[]);
    on('SELECT * FROM incidents WHERE tenant_id=$1 AND source_key=$2',[]);
    on('SELECT id FROM incident_types WHERE tenant_id=$1 AND code=$2 AND active=true',[{id:typeId}]);
    on('SELECT * FROM alarm_priorities WHERE tenant_id=$1 AND id=$2',[{id:priorityId}]);
    on('SELECT * FROM sites WHERE tenant_id=$1 AND id=$2',[{id:siteId,customer_id:null}]);
    on('INSERT INTO incidents(',[{id:incidentId,incident_number:'INC-1',description:'Neuer Vorfall'}]);
    on('INSERT INTO watchbook_incident_links',[{id:'link-1'}]);
    const response=await request(app).post('/api/v1/watchbook/incidents').set(csrf).send({
      entry_id:entryId,incident_type_code:'security',priority_id:priorityId,description:'Neuer Vorfall',
      site_id:siteId,client_mutation_id:mutationId,
    });
    expect(response.status).toBe(201);
    const insert=valuesOf(calls('INSERT INTO incidents(')[0]);
    expect(insert[8]).toBe('watchbook');
    expect(insert[9]).toBe(`watchbook:${entryId}:${mutationId}`);
    const linkCall=calls('INSERT INTO watchbook_incident_links')[0];
    const link=valuesOf(linkCall);
    expect(link[3]).toBe(userId);
    expect(String(linkCall[0])).toContain("'caused','Aus Wachbucheintrag erstellt'");
    const audit=audits('watchbook.incident.created')[0] as Record<string,unknown>;
    expect(audit).toMatchObject({incident_id:incidentId,site_id:siteId,mutation_id:mutationId});
  });

  it('erkennt ein Replay anhand des source_key ohne zweiten Vorfall',async()=>{
    const body={entry_id:entryId,incident_type_code:'security',priority_id:priorityId,description:'Neuer Vorfall',site_id:siteId,client_mutation_id:mutationId};
    const fingerprint=incidentFingerprint({
      incident_type_code:body.incident_type_code,priority_id:body.priority_id,description:body.description,
      customer_id:null,site_id:body.site_id,employee_id:null,alarm_id:null,source:'watchbook',
    });
    onFirst('SELECT user_id,action FROM sync_receipts',[]);
    on('SELECT * FROM incidents WHERE tenant_id=$1 AND source_key=$2',[{
      id:incidentId,incident_number:'INC-1',description:body.description,request_fingerprint:fingerprint,
    }]);
    const response=await request(app).post('/api/v1/watchbook/incidents').set(csrf).send(body);
    expect(response.status).toBe(200);
    expect(response.body.id).toBe(incidentId);
    expect(calls('INSERT INTO incidents(')).toHaveLength(0);
  });

  it('gibt einen abgeschlossenen Sync-Replay ohne zweite Verknüpfung zurück',async()=>{
    const body={incident_id:incidentId,client_mutation_id:mutationId};
    onFirst('SELECT user_id,action FROM sync_receipts',[]);
    on('SELECT id,site_id,created_by FROM incidents',[{id:incidentId,site_id:siteId,created_by:userId}]);
    onFirst('INSERT INTO sync_receipts',[]);
    on('SELECT action,payload_hash,status,response FROM sync_receipts',[{
      action:'watchbook.incident',payload_hash:canonicalPayloadHash(body),status:'completed',response:{id:'link-1'},
    }]);
    const response=await request(app).post(`/api/v1/watchbook/entries/${entryId}/incidents`).set(csrf).send(body);
    expect(response.status).toBe(200);
    expect(response.body.id).toBe('link-1');
    expect(calls('INSERT INTO watchbook_incident_links')).toHaveLength(0);
  });

  it('listet die Verknüpfungen eines Eintrags',async()=>{
    on('FROM watchbook_incident_links l',[{
      id:'link-1',incident_id:incidentId,incident_number:'INC-1',category:'caused',linked_by_email:'admin@example.invalid',
    }]);
    const response=await request(app).get(`/api/v1/watchbook/entries/${entryId}/incidents`).set(csrf);
    expect(response.status).toBe(200);
    expect(response.body[0]).toMatchObject({incident_id:incidentId,category:'caused'});
  });
});

describe('Wachbuch P3: Schichtübergaben',()=>{
  function handoverRows(sql:string,values:unknown[]){
    const rows=[
      {id:'link-1',entry_id:entryId,handover_id:handoverId,status:'open',site_id:siteId,created_by:userId},
      {id:'link-2',entry_id:otherEntryId,handover_id:handoverId,status:'confirmed',site_id:otherSite,created_by:otherUserId},
    ];
    if(sql.includes('FALSE'))return [];
    const statusIndex=Number(sql.match(/h\.status=\$(\d+)/)?.[1]??0);
    if(statusIndex>0)return rows.filter(row=>row.status===values[statusIndex-1]);
    if(sql.includes('h.site_id=ANY($2::uuid[])'))return rows.filter(row=>Array.isArray(values[1])&&values[1].includes(row.site_id));
    if(sql.includes('e.created_by=$2'))return rows.filter(row=>row.created_by===values[1]);
    return rows;
  }

  it('listet Übergaben mit Statusfilter, Site-Scope und Pagination',async()=>{
    useSiteGrants('watchbook:link:read','site',[siteId]);
    on('SELECT COUNT(DISTINCT wl.id)::int total FROM watchbook_handover_links wl',(sql,values)=>[{total:handoverRows(sql,values).length}]);
    on('SELECT DISTINCT wl.id,wl.entry_id,wl.handover_id',handoverRows);
    const response=await request(app).get('/api/v1/watchbook/handovers?status=open&page=1&pageSize=1').set(csrf);
    expect(response.status).toBe(200);
    expect(response.headers['x-total-count']).toBe('1');
    expect(response.headers['x-page-count']).toBe('1');
    expect(response.body).toHaveLength(1);
    const sql=String(calls('SELECT DISTINCT wl.id,wl.entry_id,wl.handover_id')[0]?.[0]);
    expect(sql).toMatch(/h\.status=\$\d+/);
    expect(sql).toContain('h.site_id=ANY($2::uuid[])');
    expect(sql).toContain("ws.state IN ('draft','answered')");
  });

  it('zeigt im own-Scope nur eigene Einträge und ohne Objektzuordnung nichts',async()=>{
    useSiteGrants('watchbook:link:read','site',[]);
    on('SELECT COUNT(DISTINCT wl.id)::int total FROM watchbook_handover_links wl',(sql,values)=>[{total:handoverRows(sql,values).length}]);
    on('SELECT DISTINCT wl.id,wl.entry_id,wl.handover_id',handoverRows);
    const none=await request(app).get('/api/v1/watchbook/handovers').set(csrf);
    expect(none.status).toBe(200);
    expect(none.body).toEqual([]);
    useSiteGrants('watchbook:link:read','own',[siteId]);
    const own=await request(app).get('/api/v1/watchbook/handovers').set(csrf);
    expect(own.status).toBe(200);
    expect(own.body.map((row:{id:string})=>row.id)).toEqual(['link-1']);
    expect(String(calls('SELECT DISTINCT wl.id,wl.entry_id,wl.handover_id')[1]?.[0])).toContain('e.created_by=$2');
  });

  it('gibt Abschnitte einer Übergabe und eines Eintrags zurück',async()=>{
    on('SELECT id,site_id,created_by,status,title FROM handover_records',[{
      id:handoverId,site_id:siteId,created_by:userId,status:'open',title:'Frühschicht',
    }]);
    on('SELECT s.*,u.email confirmed_by_email FROM watchbook_handover_sections s',[
      {id:sectionId,section_code:'situation',revision_no:1,state:'draft'},
    ]);
    on('SELECT DISTINCT s.* FROM watchbook_handover_sections s',[
      {id:sectionId,section_code:'situation',revision_no:1,state:'draft'},
    ]);
    const byHandover=await request(app).get(`/api/v1/watchbook/handovers/${handoverId}/sections`).set(csrf);
    expect(byHandover.status).toBe(200);
    expect(byHandover.body[0]).toMatchObject({section_code:'situation',revision_no:1});
    const byEntry=await request(app).get(`/api/v1/watchbook/entries/${entryId}/handover-sections`).set(csrf);
    expect(byEntry.status).toBe(200);
    expect(byEntry.body[0].id).toBe(sectionId);
  });

  it('schreibt eine neue Revision mit offenen Angeboten und benachrichtigt bei Rückfragen',async()=>{
    onFirst('SELECT user_id,action FROM sync_receipts',[]);
    on('SELECT id,site_id,created_by,status,title FROM handover_records',[{
      id:handoverId,site_id:siteId,created_by:userId,status:'open',title:'Frühschicht',
    }]);
    on('SELECT id,status FROM operations_measures WHERE tenant_id=$1 AND id=ANY',[{id:taskId,status:'in_progress'}]);
    on('SELECT id,status FROM incidents WHERE tenant_id=$1 AND id=ANY',[{id:incidentId,status:'on_site'}]);
    on('SELECT COALESCE(MAX(revision_no),0)+1 next FROM watchbook_handover_sections',[{next:2}]);
    on('INSERT INTO watchbook_handover_sections',[{id:sectionId,revision_no:2,state:'answered'}]);
    const response=await request(app).post(`/api/v1/watchbook/entries/${entryId}/handover-sections`).set(csrf).send({
      handover_id:handoverId,section_code:'questions',state:'answered',content:{},
      offered_measure_ids:[taskId],offered_incident_ids:[incidentId],
      question:'Wer übernimmt die Nachverfolgung?',client_mutation_id:mutationId,
    });
    expect(response.status).toBe(201);
    const insert=valuesOf(calls('INSERT INTO watchbook_handover_sections')[0]);
    expect(insert[2]).toBe(entryId);
    expect(insert[4]).toBe(2);
    expect(insert[5]).toBe('answered');
    expect(insert[7]).toEqual([taskId]);
    expect(insert[8]).toEqual([incidentId]);
    expect(calls('UPDATE watchbook_handover_sections')).toHaveLength(0);
    expect(calls('DELETE FROM watchbook_handover_sections')).toHaveLength(0);
    const delivery=valuesOf(poolCalls('INSERT INTO notification_deliveries')[0]);
    expect(delivery[1]).toBe(`watchbook.handover:${mutationId}`);
    expect(delivery[4]).toBe('watchbook.handover.question');
    expect(audits('watchbook.handover.section')[0]).toMatchObject({revision_no:2,state:'answered',mutation_id:mutationId});
  });

  it('benachrichtigt auch Ausnahmen und speichert die Begründung',async()=>{
    onFirst('SELECT user_id,action FROM sync_receipts',[]);
    on('SELECT id,site_id,created_by,status,title FROM handover_records',[{
      id:handoverId,site_id:siteId,created_by:userId,status:'open',title:'Frühschicht',
    }]);
    on('SELECT COALESCE(MAX(revision_no),0)+1 next FROM watchbook_handover_sections',[{next:1}]);
    on('INSERT INTO watchbook_handover_sections',[{id:sectionId,revision_no:1,state:'exception'}]);
    const reason='Ausnahme bei der Übergabe dokumentiert';
    const response=await request(app).post(`/api/v1/watchbook/entries/${entryId}/handover-sections`).set(csrf).send({
      handover_id:handoverId,section_code:'exceptions',state:'exception',exception_reason:reason,client_mutation_id:mutationId,
    });
    expect(response.status).toBe(201);
    expect(valuesOf(calls('INSERT INTO watchbook_handover_sections')[0])[11]).toBe(reason);
    const delivery=valuesOf(poolCalls('INSERT INTO notification_deliveries')[0]);
    expect(delivery[1]).toBe(`watchbook.handover:${mutationId}`);
    expect(String(delivery[3])).toBe(reason);
  });

  it('weist abgeschlossene Angebote mit WATCHBOOK_HANDOVER_OFFER_INVALID zurück',async()=>{
    onFirst('SELECT user_id,action FROM sync_receipts',[]);
    on('SELECT id,site_id,created_by,status,title FROM handover_records',[{
      id:handoverId,site_id:siteId,created_by:userId,status:'open',title:'Frühschicht',
    }]);
    on('SELECT id,status FROM operations_measures WHERE tenant_id=$1 AND id=ANY',[{id:taskId,status:'done'}]);
    on('SELECT id,status FROM incidents WHERE tenant_id=$1 AND id=ANY',[{id:incidentId,status:'completed'}]);
    const response=await request(app).post(`/api/v1/watchbook/entries/${entryId}/handover-sections`).set(csrf).send({
      handover_id:handoverId,section_code:'measures',offered_measure_ids:[taskId],offered_incident_ids:[incidentId],
      client_mutation_id:mutationId,
    });
    expect(response.status).toBe(400);
    expect(response.body.reason_code).toBe('WATCHBOOK_HANDOVER_OFFER_INVALID');
    expect(calls('INSERT INTO watchbook_handover_sections')).toHaveLength(0);
  });

  it('bestätigt Abschnitte append-only durch eine neue Revision',async()=>{
    onFirst('SELECT user_id,action FROM sync_receipts',[]);
    on('SELECT * FROM watchbook_handover_sections WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[{
      id:sectionId,handover_id:handoverId,entry_id:entryId,section_code:'open_points',revision_no:2,
      state:'answered',content:{a:1},offered_measure_ids:[taskId],offered_incident_ids:[incidentId],
      question:'Offen?',answer:null,exception_reason:null,
    }]);
    on('SELECT id,site_id,created_by,status,title FROM handover_records',[{
      id:handoverId,site_id:siteId,created_by:userId,status:'open',title:'Frühschicht',
    }]);
    on('SELECT site_id,created_by FROM watchbook_entries WHERE tenant_id=$1 AND id=$2',[{site_id:siteId,created_by:userId}]);
    on('INSERT INTO watchbook_handover_sections',[{id:'section-3',revision_no:3,state:'confirmed'}]);
    const response=await request(app).post(`/api/v1/watchbook/handover-sections/${sectionId}/confirm`).set(csrf).send({
      state:'confirmed',client_mutation_id:mutationId,
    });
    expect(response.status).toBe(201);
    const insert=valuesOf(calls('INSERT INTO watchbook_handover_sections')[0]);
    expect(insert[4]).toBe(3);
    expect(insert[5]).toBe('confirmed');
    expect(insert[12]).toBe(userId);
    expect(insert[13]).toBeTruthy();
    expect(calls('UPDATE watchbook_handover_sections')).toHaveLength(0);
    expect(calls('DELETE FROM watchbook_handover_sections')).toHaveLength(0);
    expect(audits('watchbook.handover.confirmed')[0]).toMatchObject({revision_no:3,state:'confirmed',mutation_id:mutationId});
  });

  it('lehnt fremde Übergaben ab',async()=>{
    activeUser={
      ...baseUser,permissions:[],site_ids:[siteId],
      permission_grants:[{code:'watchbook:link:read',scope:'site'},{code:'watchbook:write',scope:'site'}],
    };
    on('SELECT id,site_id,created_by,status,title FROM handover_records',[{
      id:handoverId,site_id:otherSite,created_by:otherUserId,status:'open',title:'Frühschicht',
    }]);
    const response=await request(app).get(`/api/v1/watchbook/handovers/${handoverId}/sections`).set(csrf);
    expect(response.status).toBe(403);
    expect(response.body.reason_code).toBe('WATCHBOOK_FORBIDDEN');
    expect(audits('watchbook.access.denied')[0]).toMatchObject({reason:'linked_resource_scope_denied',action:'handover:read'});
  });
});

describe('Wachbuch P3: Fristen und Reports',()=>{
  it('sortiert Fristen nach echten Datumswerten knapp nach Mitternacht',async()=>{
    const late=new Date('2026-11-29T23:00:00.000Z');
    const early=new Date('2026-11-30T00:00:00.000Z');
    on('FROM operations_measures m JOIN watchbook_entries e',[
      {type:'measure',id:taskId,title:'Spät',due_at:early,escalation_level:1,reminder_count:1},
    ]);
    on('FROM incidents i LEFT JOIN sites s',[
      {type:'incident',id:incidentId,title:'Früh',due_at:late,escalation_level:0,reminder_count:0},
    ]);
    const response=await request(app).get('/api/v1/watchbook/due?limit=10').set(csrf);
    expect(response.status).toBe(200);
    expect(response.body.items).toHaveLength(2);
    expect(response.body.items[0]).toMatchObject({id:incidentId,title:'Früh'});
    expect(response.body.items[1]).toMatchObject({id:taskId,title:'Spät'});
    expect(String(response.body.items[0].due_at)).toBe(late.toISOString());
  });

  it('filtert Fristen nach Überfälligkeit und Eskalation',async()=>{
    on('FROM operations_measures m JOIN watchbook_entries e',[]);
    on('FROM incidents i LEFT JOIN sites s',[]);
    const response=await request(app).get('/api/v1/watchbook/due?overdue=true&escalated=true').set(csrf);
    expect(response.status).toBe(200);
    expect(String(calls('FROM operations_measures m JOIN watchbook_entries e')[0]?.[0])).toContain('m.due_at<now()');
    expect(String(calls('FROM incidents i LEFT JOIN sites s')[0]?.[0])).toContain('i.escalation_level>0');
  });

  it('liefert im Report echte Zahlen statt Demo-Werte',async()=>{
    on('COUNT(*) FILTER (WHERE r.status',[{total:7,open_entries:3,critical_entries:1,corrected_entries:2}]);
    on('COUNT(*) FILTER (WHERE m.status',[{total:5,open:2,overdue:1,escalated:1,exceptions:1}]);
    on('COUNT(DISTINCT i.id)::int total,',[{total:4,open:2,escalated:1}]);
    on('COUNT(DISTINCT wl.id)::int total,',[{total:3,open:1,open_questions:2,exceptions:1}]);
    on('SELECT s.name site_name,COUNT(*)::int entries',[{site_name:'Objekt Nord',entries:2}]);
    const response=await request(app).get('/api/v1/watchbook/reports').set(csrf);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      entries:{total:7,open_entries:3,critical_entries:1,corrected_entries:2},
      tasks:{total:5,open:2,overdue:1,escalated:1,exceptions:1},
      incidents:{total:4,open:2,escalated:1},
      handovers:{total:3,open:1,open_questions:2,exceptions:1},
      by_site:[{site_name:'Objekt Nord',entries:2}],
    });
    expect(String(calls('COUNT(*) FILTER (WHERE m.status')[0]?.[0])).toContain('FILTER');
  });
});

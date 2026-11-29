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

const tenant='00000000-0000-4000-8000-00000000000a';
const userId='00000000-0000-4000-8000-000000000001';
const siteId='00000000-0000-4000-8000-0000000000aa';
const otherSite='00000000-0000-4000-8000-0000000000bb';
const entryId='00000000-0000-4000-8000-0000000000cc';
const handoverId='00000000-0000-4000-8000-0000000000dd';
const documentId='00000000-0000-4000-8000-0000000000ee';

const csrf={Cookie:['securityops_session=opaque','securityops_csrf=csrf-value'],'x-csrf-token':'csrf-value'};
const permissions=[
  'watchbook:read','watchbook:write','watchbook:correct','watchbook:attach:write','watchbook:link:read',
  'operations_measures:read','operations_measures:write','handover:read','sites:read','account_security:manage',
  'watchbook_categories:write','watchbook_priorities:write',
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
function calls(match:string){
  return queryMock.mock.calls.filter(([sql])=>String(sql).includes(match));
}
function audits(event:string){
  return calls('INSERT INTO audit_events').map(call=>(call[1] as unknown[])??[]).filter(values=>values[2]===event);
}

beforeEach(()=>{
  queryMock.mockReset();
  handlers=[];
  activeUser=baseUser;
  queryMock.mockImplementation(async(sql:string,values:unknown[]=[])=>{
    if(String(sql).includes('FROM sessions'))return result([activeUser]);
    const handler=handlers.find(candidate=>candidate.match(String(sql)));
    return result(handler?handler.rows(String(sql),values):[]);
  });
  on('JOIN LATERAL (SELECT authored_by FROM watchbook_revisions r0',[{site_id:siteId,created_by:userId,authored_by:userId}]);
});

describe('Wachbuch-Routen: Kennzahlen, Export und Verknüpfungen',()=>{
  it('liefert echte Kennzahlen als JSON statt einer leeren Antwort',async()=>{
    on('COUNT(*)::int AS total_entries',[{
      total_entries:12,entries_today:2,entries_week:5,open_entries:4,critical_entries:1,high_entries:3,
      corrected_entries:2,entries_without_hash:0,last_change:'2026-11-29T10:00:00.000Z',open_actions:6,
      pending_handovers:1,integrity_last_check:'2026-11-29T09:00:00.000Z',
    }]);
    const response=await request(app).get('/api/v1/watchbook/summary').set(csrf);
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({total_entries:12,open_actions:6,pending_handovers:1,entries_without_hash:0});
  });

  it('exportiert gefilterte Einträge als CSV und auditiert den Export',async()=>{
    on('correction.reason correction_reason',[{
      created_at:'2026-11-29T10:00:00.000Z',site_name:'Objekt Nord',category_name:'Kontrolle',
      priority_name:'Kritisch',status:'open',subject:'Tor defekt',content:'Scharnier gebrochen',
      author_email:'guard@example.invalid',revision_no:2,correction_reason:'Falsche Objektzuordnung',
    }]);
    const response=await request(app).get('/api/v1/watchbook/export?format=csv&report=critical&site_id='+siteId).set(csrf);
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('text/csv');
    expect(response.headers['content-disposition']).toContain('wachbuch-critical');
    expect(response.text).toContain('Tor defekt');
    expect(response.text).toContain('Falsche Objektzuordnung');
    expect(audits('watchbook.report.exported')[0]?.[5]).toMatchObject({report:'critical',format:'csv',count:1});
  });

  it('auditiert Integritätsprüfungen mit UUID-konformer Entitätsreferenz',async()=>{
    const response=await request(app).get('/api/v1/watchbook/integrity').set(csrf);
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({valid:true,checked_entries:0,checked_revisions:0});
    const audit=audits('watchbook.integrity.checked')[0];
    expect(audit?.[4]===null||/^[0-9a-f-]{36}$/i.test(String(audit?.[4]))).toBe(true);
    expect(audit?.[5]).toMatchObject({valid:true,invalid_count:0});
  });

  it('legt Maßnahmen ausschließlich als Watchbuch-Quelle an',async()=>{
    on('SELECT site_id FROM watchbook_entries',[{site_id:siteId}]);
    on('INSERT INTO operations_measures',[{
      id:'measure-1',tenant_id:tenant,title:'Tor sichern',source_type:'watchbook',source_id:entryId,status:'open',
    }]);
    const response=await request(app).post('/api/v1/watchbook/measures').set(csrf).send({entry_id:entryId,title:'Tor sichern'});
    expect(response.status).toBe(201);
    expect(response.body.source_type).toBe('watchbook');
    const insert=calls('INSERT INTO operations_measures')[0];
    expect(String(insert?.[0])).toContain("'watchbook'");
    expect((insert?.[1] as unknown[])?.[9]).toBe(entryId);
    expect(audits('watchbook.measure.created')).toHaveLength(1);
  });

  it('verweigert eine Übergabe-Verknüpfung außerhalb des Objektscopes',async()=>{
    activeUser={
      ...baseUser,permissions:[],site_ids:[siteId],
      permission_grants:[{code:'watchbook:write',scope:'site'}],
    };
    on('SELECT id,site_id,created_by FROM handover_records',[{id:handoverId,site_id:otherSite,created_by:userId}]);
    const response=await request(app).post(`/api/v1/watchbook/entries/${entryId}/handover-links`).set(csrf).send({handover_id:handoverId});
    expect(response.status).toBe(403);
    expect(calls('INSERT INTO watchbook_handover_links')).toHaveLength(0);
  });

  it('zeigt im Objektscope nur zugeordnete Bearbeiter an',async()=>{
    activeUser={
      ...baseUser,permissions:[],site_ids:[siteId],
      permission_grants:[{code:'watchbook:read',scope:'site'}],
    };
    on('JOIN user_sites us ON us.tenant_id=u.tenant_id',[{id:userId,email:'lead@example.invalid'}]);
    const response=await request(app).get('/api/v1/watchbook/users').set(csrf);
    expect(response.status).toBe(200);
    expect(response.body).toEqual([{id:userId,email:'lead@example.invalid'}]);
  });

  it('erlaubt Objektzuordnungen nur für die Objektleitungsrolle',async()=>{
    on('SELECT role FROM users WHERE tenant_id=$1 AND id=$2',[{role:'operator'}]);
    const response=await request(app).put(`/api/v1/auth/accounts/${userId}/sites`).set(csrf).send({site_ids:[siteId]});
    expect(response.status).toBe(400);
    expect(response.body.error).toContain('Objektleitungsrolle');
    expect(calls('DELETE FROM user_sites')).toHaveLength(0);
  });

  it('listet DMS-Anhänge nur für berechtigte Einträge',async()=>{
    on('FROM watchbook_documents wd',[{id:'link-1',document_id:documentId,category:'attachment',note:null,created_at:'2026-11-29T10:00:00.000Z',linked_by_email:'guard@example.invalid'}]);
    const response=await request(app).get(`/api/v1/watchbook/entries/${entryId}/documents`).set(csrf);
    expect(response.status).toBe(200);
    expect(response.body[0]).toMatchObject({document_id:documentId,category:'attachment'});
  });
});

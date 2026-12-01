import request from 'supertest';
import type {QueryResult} from 'pg';
import {beforeEach,describe,expect,it,jest} from '@jest/globals';
import {computeRevisionIntegrity,hashChain} from '../src/services/watchbook-integrity.js';

const queryMock=jest.fn();
const transactionEvents:string[]=[];
jest.unstable_mockModule('../src/db/pool.js',()=>({
  query:queryMock,
  withTransaction:async(work:(client:unknown)=>Promise<unknown>)=>{
    transactionEvents.push('BEGIN');
    try{
      const result=await work({query:queryMock});
      transactionEvents.push('COMMIT');
      return result;
    }catch(error){
      transactionEvents.push('ROLLBACK');
      throw error;
    }
  },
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
const categoryId='00000000-0000-4000-8000-0000000000ef';
const priorityId='00000000-0000-4000-8000-0000000000f0';
const mutationId='00000000-0000-4000-8000-0000000000f1';

const csrf={Cookie:['securityops_session=opaque','securityops_csrf=csrf-value'],'x-csrf-token':'csrf-value'};
const permissions=[
  'watchbook:read','watchbook:integrity:read','watchbook:write','watchbook:correct','watchbook:attach:write','watchbook:link:read',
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
function onFirst(match:string,rows:unknown[]|((sql:string,values:unknown[])=>unknown[])){
  handlers.unshift({match:sql=>sql.includes(match),rows:typeof rows==='function'?rows:()=>rows});
}
function calls(match:string){
  return queryMock.mock.calls.filter(([sql])=>String(sql).includes(match));
}
function audits(event:string){
  return calls('INSERT INTO audit_events').map(call=>(call[1] as unknown[])??[]).filter(values=>values[2]===event);
}

beforeEach(()=>{
  queryMock.mockReset();
  transactionEvents.length=0;
  handlers=[];
  activeUser=baseUser;
  queryMock.mockImplementation(async(sql:string,values:unknown[]=[])=>{
    if(String(sql).includes('FROM sessions s JOIN users u'))return result([activeUser]);
    const handler=handlers.find(candidate=>candidate.match(String(sql)));
    return result(handler?handler.rows(String(sql),values):[]);
  });
  on('JOIN LATERAL (SELECT authored_by FROM watchbook_revisions r0',[{site_id:siteId,created_by:userId,authored_by:userId}]);
  on('FROM users u WHERE u.tenant_id=$1 AND u.id=$2 FOR UPDATE OF u',()=>[{
    role:activeUser.role,is_system_admin:activeUser.is_system_admin,
    permission_grants:activeUser.permission_grants??[],
    permissions:activeUser.permissions??[],
    site_ids:activeUser.site_ids??[],
  }]);
});

describe('Wachbuch-Routen: Kennzahlen, Export und Verknüpfungen',()=>{
  it('liefert echte Kennzahlen als JSON statt einer leeren Antwort',async()=>{
    on('COUNT(*)::int AS total_entries',[{
      total_entries:12,entries_today:2,entries_week:5,open_entries:4,closed_entries:8,critical_entries:1,high_entries:3,
      unprocessed_entries:3,corrected_entries:2,entries_without_hash:0,last_change:'2026-11-29T10:00:00.000Z',open_actions:6,
      pending_handovers:1,integrity_last_check:'2026-11-29T09:00:00.000Z',
    }]);
    const response=await request(app).get('/api/v1/watchbook/summary').set(csrf);
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({total_entries:12,closed_entries:8,unprocessed_entries:3,open_actions:6,pending_handovers:1,entries_without_hash:0});
  });

  it('exportiert gefilterte Einträge als CSV und auditiert den Export',async()=>{
    on('correction.corrected_at corrected_at',[{
      created_at:'2026-11-29T10:00:00.000Z',site_name:'Objekt Nord',category_name:'Kontrolle',
      priority_name:'Kritisch',status:'open',subject:'Tor defekt',content:'Scharnier gebrochen',
      author_email:'guard@example.invalid',revision_no:2,corrected_at:'2026-11-29T11:00:00.000Z',
    }]);
    const response=await request(app).get('/api/v1/watchbook/export?format=csv&report=critical&site_id='+siteId).set(csrf);
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('text/csv');
    expect(response.headers['content-disposition']).toContain('wachbuch-critical');
    expect(response.text).toContain('Tor defekt');
    expect(response.text).toContain('korrigiert');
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

  it('verlangt die dedizierte Integritätsberechtigung und auditiert die Verweigerung',async()=>{
    activeUser={...baseUser,permissions:permissions.filter(permission=>permission!=='watchbook:integrity:read')};
    const response=await request(app).get('/api/v1/watchbook/integrity').set(csrf);
    expect(response.status).toBe(403);
    expect(audits('watchbook.access.denied')[0]?.[5]).toMatchObject({result:'denied',action:'integrity',reason:'permission_denied'});
  });

  it('meldet fehlende Hashes als eindeutigen Integritätsstatus ohne Hashwerte auszugeben',async()=>{
    onFirst('SELECT id,created_at,site_id,created_by,created_session_id',[{
      id:entryId,created_at:'2026-11-29T10:00:00.000Z',site_id:siteId,created_by:userId,created_session_id:'session-1',
      previous_entry_hash:null,entry_content_hash:null,entry_hash:null,entry_hmac:null,
    }]);
    on('SELECT * FROM watchbook_revisions',[]);
    const response=await request(app).get(`/api/v1/watchbook/entries/${entryId}/integrity`).set(csrf);
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({valid:false,status_counts:{missing_hash:1}});
    expect(response.body.first_failure).toMatchObject({status:'missing_hash',reason:'missing_entry_hash'});
    expect(JSON.stringify(response.body)).not.toContain('revision_hash');
    expect(audits('watchbook.integrity.violation')).toHaveLength(1);
  });

  it('nennt die Revision der ersten Integritätsabweichung ohne Hashwerte auszugeben',async()=>{
    const entryCreatedAt='2026-11-29T10:00:00.000Z';
    const revisionCreatedAt='2026-11-29T10:01:00.000Z';
    const entryHash=hashChain({
      site_id:siteId,created_by:userId,created_session_id:'session-1',created_at:entryCreatedAt,
    },null);
    const canonicalPayload={
      subject:'Tor',reason:null,category_id:categoryId,priority_id:priorityId,
      content:'Tor geprüft',status:'open' as const,authored_by:userId,authored_session_id:'session-1',
    };
    const revisionIntegrity=computeRevisionIntegrity({
      tenant_id:tenant,entry_id:entryId,revision_id:'rev-3',revision_no:3,created_at:revisionCreatedAt,
      canonical_payload:canonicalPayload,previous_revision_hash:'tampered',
    },'sha256-v2');
    onFirst('SELECT id,created_at,site_id,created_by,created_session_id',[{
      id:entryId,created_at:entryCreatedAt,site_id:siteId,created_by:userId,created_session_id:'session-1',
      previous_entry_hash:null,entry_content_hash:entryHash.contentHash,entry_hash:entryHash.chainHash,entry_hmac:entryHash.integrityHmac,
    }]);
    on('SELECT * FROM watchbook_revisions',[{
      id:'rev-3',entry_id:entryId,revision_no:3,created_at:revisionCreatedAt,
      ...canonicalPayload,previous_revision_hash:'tampered',
      canonical_payload_hash:revisionIntegrity.canonicalPayloadHash,revision_hash:revisionIntegrity.revisionHash,
      integrity_hmac:revisionIntegrity.hmac,hmac_version:revisionIntegrity.hmacVersion,hash_algorithm_version:'sha256-v2',
    }]);
    const response=await request(app).get(`/api/v1/watchbook/entries/${entryId}/integrity`).set(csrf);
    expect(response.status).toBe(200);
    expect(response.body.first_failure).toMatchObject({
      kind:'revision',revision_no:3,status:'invalid',reason:'revision_no_gap',
    });
    expect(JSON.stringify(response.body)).not.toContain(revisionIntegrity.revisionHash);
  });

  it('gibt in Listen und Historien nur Hash-Präsenz, keine Hashwerte aus',async()=>{
    on('SELECT COUNT(*)::int AS total FROM watchbook_entries e',[{total:1}]);
    on('(r.revision_hash IS NOT NULL) AS hash_present',[{
      id:entryId,site_id:siteId,site_name:'Objekt Nord',created_by:userId,created_at:'2026-11-29T10:00:00.000Z',
      client_entry_id:null,revision_id:'rev-1',revision_no:1,subject:'Tor',content:'Geprüft',status:'open',
      hash_present:true,category_id:categoryId,category_code:'patrol',category_name:'Kontrolle',
      priority_id:priorityId,priority_code:'low',priority_name:'Niedrig',priority_rank:4,
      author_email:'guard@example.invalid',correction_reason:null,corrected_at:null,
    }]);
    const list=await request(app).get('/api/v1/watchbook/entries').set(csrf);
    expect(list.status).toBe(200);
    expect(list.body[0]).toMatchObject({hash_present:true});
    const listSql=String(calls('(r.revision_hash IS NOT NULL) AS hash_present')[0]?.[0]);
    expect(listSql).toContain('(r.revision_hash IS NOT NULL) AS hash_present');
    expect(listSql).not.toMatch(/[,]\s*r\.(revision_hash|chain_hash|previous_hash|content_hash)/);
    expect(JSON.stringify(list.body)).not.toMatch(/revision_hash|chain_hash|previous_hash/);

    onFirst('FROM watchbook_revisions r JOIN watchbook_categories',[{
      id:'rev-1',entry_id:entryId,revision_no:1,subject:'Tor',content:'Geprüft',status:'open',revision_reason:null,
      created_at:'2026-11-29T10:00:00.000Z',hash_present:true,hash_algorithm_version:'sha256-v2',hmac_version:'hmac-sha256-v2',
      category_code:'patrol',category_name:'Kontrolle',priority_code:'low',priority_name:'Niedrig',author_email:'guard@example.invalid',
    }]);
    const history=await request(app).get(`/api/v1/watchbook/entries/${entryId}/history`).set(csrf);
    expect(history.status).toBe(200);
    expect(history.body[0]).toMatchObject({hash_present:true,hash_algorithm_version:'sha256-v2'});
    const historySql=String(calls('FROM watchbook_revisions r JOIN watchbook_categories')[0]?.[0]);
    expect(historySql).toContain('(r.revision_hash IS NOT NULL) AS hash_present');
    expect(historySql).not.toMatch(/[,]\s*r\.(revision_hash|chain_hash|previous_hash|content_hash|canonical_payload_hash|previous_revision_hash)/);
    expect(JSON.stringify(history.body)).not.toMatch(/secret-chain|secret-revision|secret-previous|revision_hash|chain_hash|previous_hash/);
  });

  it('verweigert Maßnahmen-Zuweisungen außerhalb der Objektzuordnung des Bearbeiters',async()=>{
    activeUser={...baseUser,permissions:[],site_ids:[siteId],permission_grants:[{code:'watchbook:write',scope:'site'}]};
    on('SELECT 1 FROM user_sites',[]);
    const response=await request(app).post('/api/v1/watchbook/measures').set(csrf)
      .send({entry_id:entryId,title:'Tor sichern',assigned_user_id:userId});
    expect(response.status).toBe(403);
    expect(calls('INSERT INTO operations_measures')).toHaveLength(0);
    expect(audits('watchbook.access.denied')[0]?.[5]).toMatchObject({action:'measure',reason:'assignee_scope_denied',site_id:siteId});
  });

  it('auditiert auch verweigerte Zugriffe auf Wachbuch-Stammdaten',async()=>{
    activeUser={...baseUser,permissions:permissions.filter(permission=>permission!=='watchbook:read')};
    const response=await request(app).get('/api/v1/watchbook/categories').set(csrf);
    expect(response.status).toBe(403);
    expect(audits('watchbook.access.denied')[0]?.[5]).toMatchObject({result:'denied',action:'read',reason:'permission_denied',permission:'watchbook:read'});
  });

  it('speichert Korrekturen atomic mit sperrender Autorisierung und vollständigem Audit',async()=>{
    onFirst('FOR UPDATE OF e',[{id:entryId,tenant_id:tenant,site_id:siteId,created_by:userId,last_authored_by:userId,revision_no:1}]);
    on('ORDER BY r.revision_no DESC LIMIT 1 FOR SHARE',[{
      id:'rev-1',revision_no:1,category_id:categoryId,priority_id:priorityId,subject:'Alt',content:'Alter Text',status:'open',
      chain_hash:'chain-1',revision_hash:'hash-1',
    }]);
    on('SELECT id FROM watchbook_priorities',[{id:priorityId}]);
    on('INSERT INTO watchbook_revisions',[{id:'rev-2',revision_no:2,content:'Neuer Text',status:'closed'}]);
    const response=await request(app).post(`/api/v1/watchbook/entries/${entryId}/corrections`).set(csrf)
      .send({reason:'Tatsache korrigiert',content:'Neuer Text',status:'closed',expected_revision_no:1});
    expect(response.status).toBe(201);
    expect(String(calls('FOR UPDATE OF e')[0]?.[0])).toContain('FOR UPDATE OF e');
    expect(transactionEvents).toContain('COMMIT');
    expect(transactionEvents).not.toContain('ROLLBACK');
    expect(audits('watchbook.entry.corrected')[0]?.[5]).toMatchObject({
      result:'success',action:'correct',entry_id:entryId,site_id:siteId,
      from_status:'open',to_status:'closed',revision_no:2,
    });
  });

  it('liefert bei Versionskonflikten 409, rollt die Transaktion zurück und auditiert die Ablehnung',async()=>{
    onFirst('FOR UPDATE OF e',[{id:entryId,tenant_id:tenant,site_id:siteId,created_by:userId,last_authored_by:userId,revision_no:2}]);
    on('ORDER BY r.revision_no DESC LIMIT 1 FOR SHARE',[{
      id:'rev-2',revision_no:2,category_id:categoryId,priority_id:priorityId,subject:'Alt',content:'Alter Text',status:'open',
      chain_hash:'chain-2',revision_hash:'hash-2',
    }]);
    on('SELECT id FROM watchbook_priorities',[{id:priorityId}]);
    const response=await request(app).post(`/api/v1/watchbook/entries/${entryId}/corrections`).set(csrf)
      .send({reason:'Korrektur',content:'Neuer Text',expected_revision_no:1});
    expect(response.status).toBe(409);
    expect(response.body.reason_code).toBe('WATCHBOOK_REVISION_CONFLICT');
    expect(calls('INSERT INTO watchbook_revisions')).toHaveLength(0);
    expect(transactionEvents).toContain('ROLLBACK');
    expect(transactionEvents).not.toContain('COMMIT');
    expect(audits('watchbook.correction.rejected')[0]?.[5]).toMatchObject({result:'denied',action:'correct',reason:'WATCHBOOK_REVISION_CONFLICT'});
  });

  it('verhindert Replays eines Sync-Eintrags durch einen anderen Benutzer',async()=>{
    on('SELECT user_id,action FROM sync_receipts',[{user_id:'another-user',action:'watchbook.entry'}]);
    const response=await request(app).post('/api/v1/watchbook/entries').set(csrf).send({
      site_id:siteId,category_id:categoryId,priority_code:'medium',subject:'Offline',content:'Offline-Eintrag',client_entry_id:mutationId,
    });
    expect(response.status).toBe(403);
    expect(calls('INSERT INTO watchbook_entries')).toHaveLength(0);
    expect(audits('watchbook.sync.conflict')[0]?.[5]).toMatchObject({result:'denied',reason:'SYNC_RECEIPT_OWNER_MISMATCH'});
  });

  it('auditiert Sync-Payload-Konflikte mit ReasonCode',async()=>{
    on('SELECT user_id,action FROM sync_receipts',[{user_id:userId,action:'watchbook.entry'}]);
    on('INSERT INTO sync_receipts',[]);
    on('SELECT action,payload_hash,status,response FROM sync_receipts',[{
      action:'watchbook.entry',payload_hash:'different-hash',status:'completed',response:{},
    }]);
    const response=await request(app).post('/api/v1/watchbook/entries').set(csrf).send({
      site_id:siteId,category_id:categoryId,priority_code:'medium',subject:'Offline',content:'Offline-Eintrag',client_entry_id:mutationId,
    });
    expect(response.status).toBe(409);
    expect(response.body.reason_code).toBe('SYNC_HASH_MISMATCH');
    expect(audits('watchbook.sync.conflict')[0]?.[5]).toMatchObject({result:'denied',action:'create',reason:'SYNC_HASH_MISMATCH',mutation_id:mutationId});
  });

  it('autorisiert Sync-Replays in der Transaktion gegen den aktuellen Berechtigungsstand',async()=>{
    onFirst('FROM users u WHERE u.tenant_id=$1 AND u.id=$2 FOR UPDATE OF u',()=>[{
      role:'admin',is_system_admin:false,permission_grants:[],permissions:[],site_ids:[siteId],
    }]);
    const response=await request(app).post('/api/v1/watchbook/entries').set(csrf).send({
      site_id:siteId,category_id:categoryId,priority_code:'medium',subject:'Offline',content:'Offline-Eintrag',client_entry_id:mutationId,
    });
    expect(response.status).toBe(403);
    expect(response.body.reason_code).toBe('WATCHBOOK_FORBIDDEN');
    expect(calls('INSERT INTO watchbook_entries')).toHaveLength(0);
    expect(transactionEvents).toContain('ROLLBACK');
    expect(audits('watchbook.access.denied')[0]?.[5]).toMatchObject({reason:'reauthorization_denied',mutation_id:mutationId});
  });

  it('auditiert keine Korrektur-Ablehnung bei fachlichen 403- oder 404-Fehlern',async()=>{
    onFirst('FOR UPDATE OF e',[]);
    const response=await request(app).post(`/api/v1/watchbook/entries/${entryId}/corrections`).set(csrf)
      .send({reason:'Korrektur',content:'Neuer Text'});
    expect(response.status).toBe(404);
    expect(audits('watchbook.correction.rejected')).toHaveLength(0);
  });
});

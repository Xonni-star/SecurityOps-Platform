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
const site='00000000-0000-4000-8000-0000000000aa';
const otherSite='00000000-0000-4000-8000-0000000000ab';
const documentId='00000000-0000-4000-8000-0000000000b1';
const otherDocumentId='00000000-0000-4000-8000-0000000000b2';
const versionId='00000000-0000-4000-8000-0000000000c1';
const csrf=['securityops_session=opaque','securityops_csrf=csrf-value'];
const result=(rows:unknown[],rowCount=rows.length)=>({rows,rowCount}) as unknown as QueryResult;

const baseUser={
  id:'00000000-0000-4000-8000-000000000002',tenantId:tenant,email:'pruefer@example.invalid',role:'admin',
  permissions:['dms:read','dms:write','sites:read'],permission_grants:[],site_ids:[site],
  is_system_admin:false,session_id:'00000000-0000-4000-8000-0000000000ac',csrf_token:'csrf-value',
  expires_at:'2099-01-01',device_id:'00000000-0000-4000-8000-0000000000ee',
};

const makeRow=(overrides:Record<string,unknown>={})=>({
  id:documentId,tenant_id:tenant,site_id:site,title:'Sicherheitskonzept',description:null,
  document_status:'active',approval_status:'approved',document_number:'DMS-1',document_type:'Konzept',
  customer_id:null,employee_id:null,responsible_employee_id:null,
  valid_from:null,valid_until:'2027-12-05',review_on:'2020-01-01',reviewed_at:null,
  created_at:'2026-01-01T00:00:00Z',updated_at:'2026-01-02T00:00:00Z',
  created_by:'00000000-0000-4000-8000-000000000001',created_by_email:'autor@example.invalid',
  submitted_at:'2026-01-02T00:00:00Z',submitted_by:'00000000-0000-4000-8000-000000000001',
  submitted_by_email:'autor@example.invalid',approved_by:null,approved_at:null,approved_version_id:null,
  site_name:'Objekt Nord',customer_name:null,employee_name:null,responsible_employee_name:null,
  versions:[{id:versionId,version_no:1,lifecycle_state:'available',size_bytes:128,content_type:'application/pdf',original_filename:'konzept.pdf'}],
  current_version:{id:versionId,version_no:1,lifecycle_state:'available',original_filename:'konzept.pdf'},
  ...overrides,
});

let activeUser:Record<string,unknown>;
let rows:Record<string,unknown>[];

beforeEach(()=>{
  activeUser=baseUser;
  rows=[makeRow()];
  queryMock.mockReset();
  queryMock.mockImplementation(async(sql:string,values?:unknown[])=>{
    const text=String(sql);
    if(text.includes('FROM sessions'))return result([activeUser]);
    if(text.includes('FROM audit_events a LEFT JOIN users u')){
      const allowed=new Set((values?.[1] as string[]|undefined)??[]);
      return result([
        {id:'a1',event_type:'dms.document.approved',entity_type:'dms_document',entity_id:documentId,details:{document_id:documentId},created_at:'2026-01-03T00:00:00Z',actor_email:baseUser.email},
        {id:'a2',event_type:'dms.document.approved',entity_type:'dms_document',entity_id:otherDocumentId,details:{document_id:otherDocumentId},created_at:'2026-01-03T00:00:00Z',actor_email:baseUser.email},
      ].filter(event=>allowed.has(String(event.entity_id))));
    }
    if(text.includes('FROM dms_documents d LEFT JOIN dms_versions')){
      if(text.includes('d.id=$'))return result(rows.filter(row=>row.id===values?.[values.length-1]));
      // First call is the unfiltered base; second call applies user filters.
      const isBase=!text.includes('d.title ILIKE')&&!text.includes('d.review_on')&&!text.includes('d.approval_status=$');
      return result(isBase?rows:rows.filter(row=>{
        if(text.includes("d.site_id = ANY($2::uuid[])")&&row.site_id!==site)return false;
        return true;
      }));
    }
    if(text.includes('FROM dms_documents WHERE'))return result(rows);
    if(text.includes('INSERT INTO audit_events'))return result([],1);
    return result([]);
  });
});

describe('DMS review metadata – Filter, Kennzahlen und direkte Akte',()=>{
  it('filtert Prüfstatus serverseitig und hält die Kennzahlen aus dem Gesamtbestand',async()=>{
    rows=[makeRow(),makeRow({id:otherDocumentId,title:'Anderes Dokument',review_on:'2099-01-01'})];
    const response=await request(app).get('/api/v1/dms/documents/query').query({review_status:'overdue'}).set('Cookie',csrf);
    expect(response.status).toBe(200);
    expect(response.body.filters).toEqual(expect.objectContaining({review_status:'overdue'}));
    expect(response.body.total).toBe(1);
    expect(response.body.rows).toEqual([expect.objectContaining({id:documentId,review_state:'overdue'})]);
    // Die Kennzahl bleibt aus dem autorisierten Gesamtbestand, nicht aus der gefilterten Seite.
    expect(response.body.stats).toEqual(expect.objectContaining({total:2,review_overdue:1}));
  });

  it('lehnt unbekannte Prüffilter ab',async()=>{
    const response=await request(app).get('/api/v1/dms/documents/query').query({review_status:'unknown'}).set('Cookie',csrf);
    expect(response.status).toBe(400);
  });

  it('lädt eine Dokumentenakte direkt anhand der ID unabhängig von der Listenreihenfolge',async()=>{
    // Das gewünschte Dokument steht nicht an erster Stelle der autorisierten Basis.
    rows=[makeRow({id:otherDocumentId,title:'Anderes Dokument',site_id:otherSite}),makeRow()];
    const response=await request(app).get(`/api/v1/dms/documents/${documentId}`).set('Cookie',csrf);
    expect(response.status).toBe(200);
    expect(response.body).toEqual(expect.objectContaining({
      id:documentId,title:'Sicherheitskonzept',submitted_by_email:'autor@example.invalid',
    }));
    expect(response.body.versions[0]).toEqual(expect.objectContaining({original_filename:'konzept.pdf'}));
  });

  it('gibt für fremde oder gelöschte Dokumente 404 zurück',async()=>{
    rows=[];
    const missing=await request(app).get(`/api/v1/dms/documents/${documentId}`).set('Cookie',csrf);
    expect(missing.status).toBe(404);
    const invalid=await request(app).get('/api/v1/dms/documents/not-a-uuid').set('Cookie',csrf);
    expect(invalid.status).toBe(400);
  });

  it('schränkt den Aktivitätenfeed auf autorisierte Dokumente ein',async()=>{
    const response=await request(app).get('/api/v1/dms/overview').set('Cookie',csrf);
    expect(response.status).toBe(200);
    expect(response.body.activities).toEqual([expect.objectContaining({entity_id:documentId})]);
  });
});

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
const versionId='00000000-0000-4000-8000-0000000000c1';
const customer='00000000-0000-4000-8000-0000000000c1';
const employee='00000000-0000-4000-8000-0000000000d1';
const location='00000000-0000-4000-8000-0000000000e1';
const device='00000000-0000-4000-8000-0000000000e2';
const nfc='00000000-0000-4000-8000-0000000000e3';
const csrf=['securityops_session=opaque','securityops_csrf=csrf-value'];
const result=(rows:unknown[],rowCount=rows.length)=>({rows,rowCount}) as unknown as QueryResult;
const baseUser={
  id:'00000000-0000-4000-8000-000000000002',tenantId:tenant,email:'pruefer@example.invalid',role:'admin',
  permissions:['dms:read','dms:write','sites:read'],permission_grants:[],site_ids:[site],
  is_system_admin:false,session_id:'00000000-0000-4000-8000-0000000000ac',csrf_token:'csrf-value',
  expires_at:'2099-01-01',device_id:'00000000-0000-4000-8000-0000000000ee',
};
const documentRow={
  id:documentId,tenant_id:tenant,site_id:site,title:'Sicherheitskonzept',description:null,
  document_status:'active',approval_status:'approved',approved_by:baseUser.id,
  approved_at:'2026-01-03T00:00:00Z',approved_version_id:versionId,reviewed_at:'2026-01-03T00:00:00Z',
  document_number:'DMS-1',document_type:'Konzept',customer_id:null,customer_document_category:null,
  employee_id:null,employee_document_category:null,responsible_employee_id:null,
  location_id:null,device_id:null,nfc_device_id:null,valid_from:'2026-01-01',valid_until:'2027-01-01',review_on:'2026-07-01',
  created_at:'2026-01-01T00:00:00Z',updated_at:'2026-01-02T00:00:00Z',
  site_name:'Objekt Nord',customer_name:null,employee_name:null,responsible_employee_name:null,
  current_version:{id:versionId,version_no:1,lifecycle_state:'available',original_filename:'konzept.pdf',sha256:'abc',retention_until:null},
  versions:[{id:versionId,version_no:1,lifecycle_state:'available'}],scan_status:'available',computed_status:'gueltig',status_label:'Gültig',
};
let currentDocument:Record<string,unknown>;
let activeUser:Record<string,unknown>;
let lookups:Record<string,unknown[]>;

beforeEach(()=>{
  currentDocument={...documentRow};activeUser={...baseUser};lookups={};
  queryMock.mockReset();
  queryMock.mockImplementation(async(sql:string)=>{
    const text=String(sql);
    if(text.includes('FROM sessions'))return result([activeUser]);
    if(text.includes('pg_advisory_xact_lock'))return result([]);
    if(text.includes('FROM dms_documents d LEFT JOIN dms_versions'))return result([currentDocument]);
    if(text.includes('SELECT * FROM dms_documents WHERE'))return result([currentDocument]);
    if(text.includes('UPDATE dms_documents')){
      const reset=text.includes("approval_status='pending_approval'");
      return result([{
        ...currentDocument,
        ...(reset?{approval_status:'pending_approval',approved_by:null,approved_at:null,approved_version_id:null,reviewed_at:null}:{}),
      }]);
    }
    if(text.includes('INSERT INTO audit_events'))return result([],1);
    const match=Object.keys(lookups).find(key=>text.includes(key));
    if(match)return result(lookups[match]);
    return result([]);
  });
});

function patch(body:Record<string,unknown>){
  return request(app).patch(`/api/v1/dms/documents/${documentId}`).set('Cookie',csrf).set('x-csrf-token','csrf-value').send(body);
}
function audits(){
  return queryMock.mock.calls.filter(([sql])=>String(sql).includes('INSERT INTO audit_events'));
}

describe('DMS-Metadaten-PATCH',()=>{
  it('entzieht die Freigabe transaktional und auditiert Vorher/Nachher bei fachlicher Änderung',async()=>{
    const response=await patch({valid_until:'2028-01-01'});
    expect(response.status).toBe(200);
    expect(response.body).toEqual(expect.objectContaining({approval_status:'pending_approval',approved_version_id:null,computed_status:expect.any(String)}));
    const update=queryMock.mock.calls.find(([sql])=>String(sql).includes('UPDATE dms_documents'));
    expect(String(update?.[0])).toContain("approved_version_id=NULL");
    expect(String(update?.[0])).toContain("approval_status='pending_approval'");
    const updated=audits().find(([,values])=>values?.[2]==='dms.document.updated');
    expect(updated?.[1]?.[5]).toMatchObject({
      changed_fields:['valid_until'],changes:{valid_until:{before:'2027-01-01',after:'2028-01-01'}},approval_reset:true,
    });
    expect(audits().some(([,values])=>values?.[2]==='dms.document.approval_invalidated')).toBe(true);
  });

  it('lässt eine Freigabe bei einem No-Op unangetastet',async()=>{
    const response=await patch({title:'Sicherheitskonzept'});
    expect(response.status).toBe(200);
    const update=queryMock.mock.calls.find(([sql])=>String(sql).includes('UPDATE dms_documents'));
    expect(String(update?.[0])).not.toContain('approval_status=');
    expect(audits().some(([,values])=>values?.[2]==='dms.document.approval_invalidated')).toBe(false);
    const updated=audits().find(([,values])=>values?.[2]==='dms.document.updated');
    expect(updated?.[1]?.[5]).toMatchObject({changed_fields:[],changes:{},approval_reset:false});
  });

  it('weist unzulässige Paarungen mit 400 statt einem Datenbankfehler zurück',async()=>{
    const categoryOnly=await patch({customer_document_category:'service'});
    expect(categoryOnly.status).toBe(400);
    expect(categoryOnly.body.error).toContain('Kundenkategorie');
    currentDocument={...documentRow,device_id:device};
    const both=await patch({nfc_device_id:nfc});
    expect(both.status).toBe(400);
    const badReview=await patch({review_on:'2025-01-01'});
    expect(badReview.status).toBe(400);
    expect(queryMock.mock.calls.some(([sql])=>String(sql).includes('UPDATE dms_documents'))).toBe(false);
  });

  it('schützt den alten Objektbereich vor site-scoped Zugriffen',async()=>{
    activeUser={...baseUser,permission_grants:[{code:'dms:read',scope:'site'},{code:'dms:write',scope:'site'}],site_ids:[otherSite]};
    const response=await patch({title:'Neuer Titel'});
    expect(response.status).toBe(403);
    expect(queryMock.mock.calls.some(([sql])=>String(sql).includes('UPDATE dms_documents'))).toBe(false);
  });

  it('revalidiert vorhandene Zuordnungen beim Objektwechsel',async()=>{
    currentDocument={...documentRow,location_id:location};
    lookups={'FROM sites':[{id:otherSite}]};
    const response=await patch({site_id:otherSite});
    expect(response.status).toBe(400);
    expect(response.body.error).toContain('Objektbereich');
  });

  it('prüft die Kunden-Objekt-Beziehung im Zielzustand',async()=>{
    activeUser={...baseUser,permissions:[...baseUser.permissions,'customer_documents:read','customer_documents:write']};
    lookups={'FROM customers':[{id:customer}],'FROM sites':[{id:site}]};
    const response=await patch({customer_id:customer,customer_document_category:'service'});
    expect(response.status).toBe(400);
    expect(response.body.error).toContain('Kunden gehören');
    expect(queryMock.mock.calls.some(([sql])=>String(sql).includes('relationship_status=\'active\''))).toBe(true);
  });
});

describe('DMS-Export und erweiterte Suche',()=>{
  it('exportiert CSV mit Überschrift, aktivem Filter und entschärften Formelzellen',async()=>{
    currentDocument={...documentRow,title:'=SUM(1+1)'};
    const response=await request(app).get('/api/v1/dms/documents/export').query({format:'csv',site_id:site}).set('Cookie',csrf);
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('text/csv');
    expect(response.headers['content-disposition']).toContain('dms-bericht-');
    expect(response.headers['x-report-row-count']).toBe('1');
    expect(response.text.startsWith('\uFEFFDMS-Bericht')).toBe(true);
    expect(response.text).toContain('Aktive Filter:');
    expect(response.text).toContain(`site_id=${site}`);
    expect(response.text).toContain('\'=SUM(1+1)');
    expect(audits().some(([,values])=>values?.[2]==='dms.report.exported')).toBe(true);
  });

  it('liefert PDF und XLSX über die vorhandenen Export-Helfer',async()=>{
    const pdf=await request(app).get('/api/v1/dms/documents/export').query({format:'pdf'}).set('Cookie',csrf);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect(pdf.body.subarray(0,4).toString()).toBe('%PDF');
    const xlsx=await request(app).get('/api/v1/dms/documents/export').query({format:'xlsx'}).set('Cookie',csrf).responseType('blob');
    expect(xlsx.status).toBe(200);
    expect(xlsx.headers['content-type']).toContain('spreadsheetml');
    expect(Buffer.from(xlsx.body).subarray(0,2).toString()).toBe('PK');
  });

  it('weist unbekannte Exportformate zurück',async()=>{
    const response=await request(app).get('/api/v1/dms/documents/export').query({format:'exe'}).set('Cookie',csrf);
    expect(response.status).toBe(400);
    expect(queryMock.mock.calls.some(([sql])=>String(sql).includes('FROM dms_documents d LEFT JOIN'))).toBe(false);
  });

  it('sucht auch über Bereiche, Geräte, NFC und Kategorien',async()=>{
    const response=await request(app).get('/api/v1/dms/documents/query').query({q:'Bereich'}).set('Cookie',csrf);
    expect(response.status).toBe(200);
    const calls=queryMock.mock.calls.filter(([sql])=>String(sql).includes('FROM dms_documents d LEFT JOIN'));
    const call=calls[calls.length-1];
    expect(String(call?.[0])).toContain('object_locations l');
    expect(String(call?.[0])).toContain('devices dev');
    expect(String(call?.[0])).toContain('nfc_devices n');
    expect(String(call?.[0])).toContain('employee_document_category');
  });

  it('bietet alle Fristenkategorien und Filteroptionen serverseitig an',async()=>{
    currentDocument={...documentRow,location_id:location,device_id:device,employee_id:employee,
      location_name:'Lager',device_name:'Schaltschrank',nfc_device_id:nfc,nfc_device_name:'NFC-1',
      employee_document_category:'qualification'};
    const response=await request(app).get('/api/v1/dms/documents/query').query({deadline:'today'}).set('Cookie',csrf);
    expect(response.status).toBe(200);
    expect(response.body.stats).toEqual(expect.objectContaining({
      frist_not_yet_valid:expect.any(Number),frist_unlimited:expect.any(Number),frist_no_validity:expect.any(Number),
      review_pending:expect.any(Number),responsibility_missing:expect.any(Number),
    }));
    expect(response.body.filter_options).toEqual(expect.objectContaining({
      locations:[{id:location,name:'Lager'}],devices:[{id:device,name:'Schaltschrank'}],
      nfc_devices:[{id:nfc,name:'NFC-1'}],employee_categories:['qualification'],customer_categories:expect.any(Array),
    }));
  });
});

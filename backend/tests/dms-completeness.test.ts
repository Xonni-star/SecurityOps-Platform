import request from 'supertest';
import type {QueryResult} from 'pg';
import {beforeEach,describe,expect,it,jest} from '@jest/globals';

const queryMock=jest.fn();
const withTransactionMock=jest.fn(async(work:(client:unknown)=>Promise<unknown>)=>work({query:queryMock}));
const queueNotificationEventMock=jest.fn(async(..._args:unknown[])=>{});
const recordAuditMock=jest.fn(async(..._args:unknown[])=>{});
const putObjectMock=jest.fn(async()=>{});
const scanFileMock=jest.fn(async()=>({clean:true,signature:'scan-1'}));

jest.unstable_mockModule('../src/db/pool.js',()=>({
  query:queryMock,withTransaction:withTransactionMock,withTenantContext:async(_v:string,w:()=>Promise<unknown>)=>w(),
  withLoginContext:async(_v:string,w:()=>Promise<unknown>)=>w(),
  withSessionContext:async(_v:string,w:()=>Promise<unknown>)=>w(),
}));
jest.unstable_mockModule('../src/services/audit.js',()=>({recordAudit:recordAuditMock}));
jest.unstable_mockModule('../src/services/dms-providers.js',()=>({
  createDmsAdapters:jest.fn(()=>({
    storage:{put:putObjectMock},
    scanner:{scan:scanFileMock},
  })),
  configuredDmsBackupContract:jest.fn(()=>({})),
  sha256:jest.fn(async()=>'a'.repeat(64)),
}));

const {app}=await import('../src/app.js');
const tenant='00000000-0000-0000-0000-000000000010';
const documentId='00000000-0000-4000-8000-0000000000d1';
const siteId='00000000-0000-4000-8000-0000000000a1';
const employeeId='00000000-0000-4000-8000-0000000000e1';
const customerId='00000000-0000-4000-8000-0000000000c1';
const deviceId='00000000-0000-4000-8000-0000000000d1';
const result=(rows:unknown[])=>({rows,rowCount:rows.length}) as unknown as QueryResult;
const permissionSet=['dms:read','dms:write','dms:approve','employees:read','customers:read','customer_documents:read','customer_documents:write'];
const csrf=['securityops_session=opaque','securityops_csrf=csrf-value'];

let session:Record<string,unknown>;
let stored:Record<string,unknown>;
function sessionQuery(sql:string,values:unknown[]=[]):QueryResult|undefined{
  if(sql.includes('FROM sessions'))return result([session]);
  if(sql.includes('SELECT * FROM dms_documents WHERE'))return result([stored]);
  if(sql.includes('UPDATE dms_documents')){
    const reset=sql.includes("approval_status='pending_approval'");
    return result([{
      ...stored,
      ...(reset?{
        approval_status:'pending_approval',approved_by:null,approved_at:null,
        approved_version_id:null,reviewed_at:null,approval_feedback:null,rejection_reason:null,
      }:{}),
      ...Object.fromEntries(Array.from(sql.split(' WHERE ')[0].matchAll(/(\w+)=\$(\d+)/g)).map(match=>[
        match[1],values[Number(match[2])-1],
      ])),
    }]);
  }
  if(sql.includes('FROM sites WHERE tenant_id'))return result([{id:values[1],status:'active'}]);
  if(sql.includes('FROM customers WHERE tenant_id'))return result([{id:values[1]}]);
  if(sql.includes('FROM object_locations'))return result([{id:values[2]}]);
  if(sql.includes('FROM employees WHERE tenant_id'))return result([{id:values[1]}]);
  if(sql.includes('FROM devices WHERE tenant_id'))return result([{id:values[1],site_id:stored.site_id}]);
  if(sql.includes('FROM nfc_devices'))return result([{id:values[1],site_id:stored.site_id,control_point_site_id:null}]);
  if(sql.includes('FROM customer_sites'))return result([{site_id:values[2]}]);
  return undefined;
}
beforeEach(async()=>{
  queryMock.mockReset();queryMock.mockImplementation(async(sql:string,values:unknown[]=[])=>sessionQuery(String(sql),values)??result([]));
  withTransactionMock.mockClear();queueNotificationEventMock.mockClear();recordAuditMock.mockClear();
  stored={
    id:documentId,tenant_id:tenant,title:'Sicherheitskonzept',description:null,document_number:'D-1',document_type:'konzept',
    site_id:siteId,location_id:null,customer_id:null,employee_id:null,customer_document_category:null,
    employee_document_category:null,responsible_employee_id:null,device_id:null,nfc_device_id:null,
    valid_from:null,valid_until:null,review_on:null,approval_status:'draft',document_status:'active',
    document_kind:'upload',approval_requested_at:null,approved_by:null,approved_at:null,rejection_reason:null,
    current_version_id:null,created_at:'2026-11-01T10:00:00Z',updated_at:'2026-11-01T10:00:00Z',
    approved_version_id:null,latest_available_version_id:null,latest_available_version_no:null,
    latest_available_filename:null,latest_available_sha256:null,latest_available_size_bytes:null,
    latest_available_content_type:null,latest_available_scan_status:null,latest_available_scanned_at:null,
    latest_available_lifecycle_state:null,latest_available_retention_until:null,latest_available_created_at:null,
    rejected_version_no:null,rejected_version_filename:null,rejected_version_reason:null,
    site_name:'Objekt A',customer_name:null,responsible_employee_name:null,employee_name:null,
  };
  session={
    id:'00000000-0000-0000-0000-000000000002',tenantId:tenant,email:'test@example.invalid',role:'admin',
    permissions:permissionSet,permission_grants:[],site_ids:[],is_system_admin:false,
    session_id:'00000000-0000-4000-8000-0000000000ac',csrf_token:'csrf-value',expires_at:'2099-01-01',
  };
});

async function patch(body:Record<string,unknown>){
  return request(app).patch(`/api/v1/dms/documents/${documentId}`).set('Cookie',csrf).set('x-csrf-token','csrf-value').send(body);
}

describe('Vollständige DMS-Metadaten und fachliche Zuordnungen',()=>{
  it('akzeptiert alle relevanten Zielzustandsfelder und auditiert Vorher/Nachher',async()=>{
    stored.customer_id=customerId;
    stored.customer_document_category='security_plan';
    const response=await patch({
      title:'Sicherheitskonzept 2026',description:'Aktualisierte Fassung',document_number:'D-2',document_type:'handbuch',
      site_id:siteId,location_id:'00000000-0000-4000-8000-0000000000b1',customer_id:customerId,
      customer_document_category:'contract',responsible_employee_id:employeeId,device_id:deviceId,
      valid_from:'2026-01-01',valid_until:'2026-12-31',review_on:'2026-06-01',
    });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      title:'Sicherheitskonzept 2026',document_number:'D-2',document_type:'handbuch',
      customer_id:customerId,customer_document_category:'contract',
      responsible_employee_id:employeeId,device_id:deviceId,
      valid_from:'2026-01-01',valid_until:'2026-12-31',review_on:'2026-06-01',
    });
    const audit=recordAuditMock.mock.calls.find(call=>call[2]==='dms.document.updated');
    expect(audit?.[5]).toMatchObject({changes:expect.objectContaining({
      title:{before:'Sicherheitskonzept',after:'Sicherheitskonzept 2026'},
      document_number:{before:'D-1',after:'D-2'},
    })});
  });

  it('lehnt unzulässige Kombinationen mit verständlichen Feldfehlern ab',async()=>{
    const response=await patch({customer_document_category:'contract',valid_from:'2026-12-01',valid_until:'2026-01-01'});
    expect(response.status).toBe(400);
    expect(response.body.error).toBeTruthy();
    expect(response.body.fields).toEqual(expect.objectContaining({
      customer_id:expect.any(String),customer_document_category:expect.any(String),
    }));
  });

  it('meldet einen ungültigen Gültigkeitszeitraum am Datumfeld',async()=>{
    stored.customer_id=null;stored.customer_document_category=null;
    const response=await patch({valid_from:'2026-12-01',valid_until:'2026-01-01'});
    expect(response.status).toBe(400);
    expect(response.body.fields).toEqual(expect.objectContaining({valid_until:expect.any(String)}));
  });

  it('setzt eine Freigabe bei fachlich relevanter Änderung zurück und lässt No-Ops unangetastet',async()=>{
    stored.approval_status='approved';
    stored.approved_by='00000000-0000-0000-0000-000000000003';
    stored.approved_at='2026-11-02T10:00:00Z';
    const response=await patch({document_number:'D-2'});
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({approval_status:'pending_approval',approved_by:null,approved_at:null});
    expect(recordAuditMock.mock.calls.some(call=>call[2]==='dms.document.approval_invalidated')).toBe(true);

    queryMock.mockClear();recordAuditMock.mockClear();
    stored.approval_status='approved';
    stored.document_number='D-2';
    const noop=await patch({document_number:'D-2'});
    expect(noop.status).toBe(200);
    expect(noop.body.approval_status).toBe('approved');
    expect(recordAuditMock.mock.calls.some(call=>call[2]==='dms.document.approval_invalidated')).toBe(false);
  });

  it('verhindert die Bearbeitung eines gelöschten Dokuments',async()=>{
    stored.document_status='deleted';
    const response=await patch({title:'Neuer Titel'});
    expect(response.status).toBe(409);
  });
});

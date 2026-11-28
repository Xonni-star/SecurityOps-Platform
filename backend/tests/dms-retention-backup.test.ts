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
const tenant='00000000-0000-4000-8000-00000000000a';
const csrf=['securityops_session=opaque','securityops_csrf=csrf-value'];
const result=(rows:unknown[],rowCount=rows.length)=>({rows,rowCount}) as unknown as QueryResult;
const admin={
  id:'00000000-0000-4000-8000-000000000002',tenantId:tenant,email:'admin@example.invalid',role:'admin',
  permissions:['dms:read','dms:write','dms:delete','dms:backup:read'],permission_grants:[],site_ids:[],
  is_system_admin:false,session_id:'00000000-0000-4000-8000-0000000000ac',
  csrf_token:'csrf-value',expires_at:'2099-01-01',device_id:'00000000-0000-4000-8000-0000000000ee',
};
const viewer={...admin,permissions:['dms:read'],role:'viewer',id:'00000000-0000-4000-8000-000000000003'};
let activeUser:Record<string,unknown>;
let backupRow:Record<string,unknown>|null;
let versionRows:Record<string,unknown>[];
const deletedKeys:string[]=[];

beforeEach(()=>{
  activeUser=admin;
  backupRow={provider:'minio',contract_version:'dms-blob-backup-v1',status:'healthy',last_backup_at:'2026-01-01T00:00:00Z',last_restore_test_at:'2026-01-02T00:00:00Z',details:{}};
  versionRows=[];
  deletedKeys.length=0;
  configureDmsAdapters({
    put:async()=>undefined,
    get:async()=>({content:Buffer.from('x')}),
    delete:async(key:string)=>{deletedKeys.push(key);},
    ready:async()=>undefined,
  },{scan:async()=>({clean:true}),ready:async()=>undefined});
  queryMock.mockReset();
  queryMock.mockImplementation(async(sql:string)=>{
    const text=String(sql);
    if(text.includes('FROM sessions'))return result([activeUser]);
    if(text.includes('FROM dms_versions v JOIN dms_documents'))return result(versionRows);
    if(text.includes('FROM dms_blob_backup_status'))return result(backupRow?[backupRow]:[]);
    if(text.includes('INSERT INTO dms_deletion_requests'))return result([],1);
    if(text.includes('INSERT INTO audit_events'))return result([],1);
    return result([]);
  });
});

describe('DMS-Aufbewahrung und Backup-Status',()=>{
  it('schlägt nur fällige verfügbare Versionen vor, ohne Blob oder Fassung zu löschen',async()=>{
    versionRows=[
      {version_id:'00000000-0000-4000-8000-0000000000c1',document_id:'00000000-0000-4000-8000-0000000000b1',
        object_key:'dms/due',retention_until:'2020-01-01T00:00:00Z',legal_hold:false,deletion_hold:false},
    ];
    const response=await request(app).post('/api/v1/dms/retention/apply').set('Cookie',csrf).set('x-csrf-token','csrf-value').send({});
    expect(response.status).toBe(200);
    expect(response.body).toEqual({proposed:1,blocked:0,deleted:0});
    expect(deletedKeys).toEqual([]);
    expect(queryMock.mock.calls.some(([sql])=>String(sql).includes('UPDATE dms_versions'))).toBe(false);
    const proposal=queryMock.mock.calls.find(([sql])=>String(sql).includes('INSERT INTO dms_deletion_requests'));
    expect(proposal?.[1]).toEqual([tenant,versionRows[0].document_id,versionRows[0].version_id,'Aufbewahrungsfrist abgelaufen',admin.id]);
    expect(String(proposal?.[0])).toContain('ON CONFLICT(tenant_id,version_id) WHERE version_id IS NOT NULL DO NOTHING');
    const audit=queryMock.mock.calls.find(([sql])=>String(sql).includes('INSERT INTO audit_events'));
    expect(audit?.[1]?.[2]).toBe('dms.retention.proposed');
    expect(audit?.[1]?.[5]).toEqual({proposed:1,blocked:0,deleted:0});
  });

  it('blockiert fällige Versionen mit Rechtssperre und lässt nicht fällige unangetastet',async()=>{
    versionRows=[
      {id:'00000000-0000-4000-8000-0000000000c2',document_id:'00000000-0000-4000-8000-0000000000b1',
        object_key:'dms/hold',retention_until:'2020-01-01T00:00:00Z',legal_hold:true,deletion_hold:false},
    ];
    const blocked=await request(app).post('/api/v1/dms/retention/apply').set('Cookie',csrf).set('x-csrf-token','csrf-value').send({});
    expect(blocked.status).toBe(200);
    expect(blocked.body).toEqual({proposed:0,blocked:1,deleted:0});
    expect(queryMock.mock.calls.some(([sql])=>String(sql).includes('INSERT INTO dms_deletion_requests'))).toBe(false);
    queryMock.mockClear();
    versionRows=[
      {id:'00000000-0000-4000-8000-0000000000c3',document_id:'00000000-0000-4000-8000-0000000000b1',
        object_key:'dms/keep',retention_until:'2099-01-01T00:00:00Z',legal_hold:false,deletion_hold:false},
    ];
    const keep=await request(app).post('/api/v1/dms/retention/apply').set('Cookie',csrf).set('x-csrf-token','csrf-value').send({});
    expect(keep.status).toBe(200);
    expect(keep.body).toEqual({proposed:0,blocked:0,deleted:0});
    expect(deletedKeys).toEqual([]);
    expect(queryMock.mock.calls.some(([sql])=>String(sql).includes('INSERT INTO dms_deletion_requests'))).toBe(false);
    expect(queryMock.mock.calls.some(([sql])=>String(sql).includes('UPDATE dms_versions'))).toBe(false);
  });

  it('berücksichtigt auch generische Richtlinien-Sperren im Aufbewahrungslauf',async()=>{
    versionRows=[
      {version_id:'00000000-0000-4000-8000-0000000000c4',document_id:'00000000-0000-4000-8000-0000000000b1',
        object_key:'dms/policy-hold',retention_until:'2020-01-01T00:00:00Z',legal_hold:false,deletion_hold:false,
        policy_legal_hold:false,policy_deletion_hold:true},
    ];
    const response=await request(app).post('/api/v1/dms/retention/apply').set('Cookie',csrf).set('x-csrf-token','csrf-value').send({});
    expect(response.status).toBe(200);
    expect(response.body).toEqual({proposed:0,blocked:1,deleted:0});
    const sql=queryMock.mock.calls.find(([statement])=>String(statement).includes('FROM dms_versions v JOIN dms_documents'))?.[0];
    expect(String(sql)).toContain('p.document_type IS NULL');
    expect(queryMock.mock.calls.some(([statement])=>String(statement).includes('INSERT INTO dms_deletion_requests'))).toBe(false);
  });

  it('meldet den mandantenspezifischen Backup-Vertrag ohne Datenbankbackup-Versprechen',async()=>{
    const response=await request(app).get('/api/v1/dms/backup/status').set('Cookie',csrf);
    expect(response.status).toBe(200);
    expect(response.body).toEqual(expect.objectContaining({
      provider:'minio',contract_version:'dms-blob-backup-v1',status:'healthy',database_backup_independent:true,
    }));
    const call=queryMock.mock.calls.find(([sql])=>String(sql).includes('FROM dms_blob_backup_status'));
    expect(call?.[1]).toEqual([tenant]);
  });

  it('liefert den konfigurierten Vertrag auch ohne hinterlegten Status',async()=>{
    backupRow=null;
    const response=await request(app).get('/api/v1/dms/backup/status').set('Cookie',csrf);
    expect(response.status).toBe(200);
    expect(response.body).toEqual(expect.objectContaining({contractVersion:'dms-blob-backup-v1',databaseBackupIndependent:true}));
  });

  it('verweigert Aufbewahrungslauf und Backup-Status ohne die passenden Rechte',async()=>{
    activeUser=viewer;
    const retention=await request(app).post('/api/v1/dms/retention/apply').set('Cookie',csrf).set('x-csrf-token','csrf-value').send({});
    expect(retention.status).toBe(403);
    const backup=await request(app).get('/api/v1/dms/backup/status').set('Cookie',csrf);
    expect(backup.status).toBe(403);
    expect(deletedKeys).toEqual([]);
    expect(queryMock.mock.calls.some(([sql])=>String(sql).includes('FROM dms_versions v JOIN dms_documents'))).toBe(false);
    expect(queryMock.mock.calls.some(([sql])=>String(sql).includes('FROM dms_blob_backup_status'))).toBe(false);
  });
});

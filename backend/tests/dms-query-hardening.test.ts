import request from 'supertest';
import type {QueryResult} from 'pg';
import {beforeEach,describe,expect,it,jest} from '@jest/globals';

// Kleine, deterministische Grenzen für die DMS-spezifischen Rate-Limits. Der
// globale API-Grenzwert bleibt unangetastet; die Werte werden direkt nach dem
// Laden der App wiederhergestellt.
const previousMutationLimit=process.env.DMS_MUTATION_RATE_LIMIT_MAX;
const previousExportLimit=process.env.DMS_EXPORT_RATE_LIMIT_MAX;
process.env.DMS_MUTATION_RATE_LIMIT_MAX='5';
process.env.DMS_EXPORT_RATE_LIMIT_MAX='3';

const queryMock=jest.fn();
jest.unstable_mockModule('../src/db/pool.js',()=>({
  query:queryMock,
  withTransaction:async(work:(client:unknown)=>Promise<unknown>)=>work({query:queryMock}),
  withLoginContext:async(_value:string,work:()=>Promise<unknown>)=>work(),
  withSessionContext:async(_value:string,work:()=>Promise<unknown>)=>work(),
  withTenantContext:async(_value:string,work:()=>Promise<unknown>)=>work(),
}));

const {app}=await import('../src/app.js');
const dmsModule=await import('../src/routes/dms.js');
const {configureDmsAdapters}=dmsModule;
const {sha256}=await import('../src/services/dms-providers.js');
if(previousMutationLimit===undefined)delete process.env.DMS_MUTATION_RATE_LIMIT_MAX;else process.env.DMS_MUTATION_RATE_LIMIT_MAX=previousMutationLimit;
if(previousExportLimit===undefined)delete process.env.DMS_EXPORT_RATE_LIMIT_MAX;else process.env.DMS_EXPORT_RATE_LIMIT_MAX=previousExportLimit;

const tenant='00000000-0000-4000-8000-00000000000a';
const site='00000000-0000-4000-8000-0000000000aa';
const documentId='00000000-0000-4000-8000-0000000000b1';
const versionId='00000000-0000-4000-8000-0000000000c1';
const otherUser='00000000-0000-4000-8000-0000000000d1';
const cookies=['securityops_session=opaque','securityops_csrf=csrf-value'];
const result=(rows:unknown[],rowCount=rows.length)=>({rows,rowCount}) as unknown as QueryResult;
const blob=Buffer.from('SecurityOps Testdokument');

const baseUser={
  id:'00000000-0000-4000-8000-000000000001',tenantId:tenant,email:'pruefer@example.invalid',role:'admin',
  permissions:['dms:read','dms:write','dms:delete'],permission_grants:[],site_ids:[site],
  is_system_admin:false,session_id:'00000000-0000-4000-8000-0000000000ac',csrf_token:'csrf-value',
  expires_at:'2099-01-01',device_id:'00000000-0000-4000-8000-0000000000ee',
};
const documentRow={
  id:documentId,tenant_id:tenant,site_id:site,title:'Sicherheitskonzept',description:null,
  document_status:'active',approval_status:'approved',created_by:otherUser,submitted_by:otherUser,
  valid_from:'2025-01-01',valid_until:'2027-01-01',review_on:'2027-01-01',
  reviewed_at:'2026-01-01T00:00:00Z',next_action:null,
  created_at:'2026-01-01T00:00:00Z',updated_at:'2026-01-02T00:00:00Z',
  site_name:'Objekt Nord',customer_id:null,customer_name:null,employee_id:null,employee_name:null,
  responsible_employee_id:null,responsible_employee_name:null,location_id:null,location_name:null,
  device_id:null,device_name:null,nfc_device_id:null,nfc_device_name:null,
  current_version:{id:versionId,version_no:3,lifecycle_state:'available',original_filename:'konzept.pdf',sha256:'abc',retention_until:null},
  versions:[{id:versionId,version_no:3,lifecycle_state:'available'}],scan_status:'available',
};
const retentionRow={
  version_id:versionId,document_id:documentId,
  retention_until:'2030-01-01T00:00:00Z',retention_planned_end:'2026-01-01T00:00:00Z',
  legal_hold:false,deletion_hold:false,policy_legal_hold:false,policy_deletion_hold:false,
};
let activeUser:Record<string,unknown>;
let currentDocument:Record<string,unknown>;
let downloadRow:Record<string,unknown>;

const storage={
  put:jest.fn(async()=>{}),
  get:jest.fn(async()=>({content:blob,contentType:'application/pdf'})),
  delete:jest.fn(async()=>{}),
  ready:jest.fn(async()=>{}),
};
const scanner={scan:jest.fn(async()=>({clean:true})),ready:jest.fn(async()=>{})};

function userId(number:number){
  return `00000000-0000-4000-8000-${String(number).padStart(12,'0')}`;
}
function login(id:number|string=1){
  activeUser={...baseUser,id:typeof id==='number'?userId(id):id};
  return cookies;
}
function get(path:string,id:number|string){
  return request(app).get(path).set('Cookie',login(id));
}
function mutate(method:'post'|'patch',path:string,body:Record<string,unknown>,id:number|string){
  login(id);
  return request(app)[method](path).set('Cookie',cookies).set('x-csrf-token','csrf-value').send(body);
}
function selectCalls(){
  return queryMock.mock.calls.filter(([sql])=>String(sql).includes('/* dms:documents-select */'));
}
function lastSelect(){
  return selectCalls()[selectCalls().length-1];
}
function sqlOf(call:unknown){
  return String((call as unknown[])?.[0]??'');
}
function valuesOf(call:unknown){
  return ((call as unknown[])?.[1]??[]) as unknown[];
}

beforeEach(()=>{
  queryMock.mockReset();
  storage.put.mockReset().mockImplementation(async()=>{});
  storage.get.mockReset().mockImplementation(async()=>({content:blob,contentType:'application/pdf'}));
  storage.delete.mockReset().mockImplementation(async()=>{});
  storage.ready.mockReset().mockImplementation(async()=>{});
  scanner.scan.mockReset().mockImplementation(async()=>({clean:true}));
  scanner.ready.mockReset().mockImplementation(async()=>{});
  configureDmsAdapters(storage,scanner);
  activeUser={...baseUser};
  currentDocument={...documentRow};
  downloadRow={
    ...documentRow,
    id:versionId,title:'Anderer Titel',version_no:3,content_type:'application/pdf',
    original_filename:'Prüfplan 2026.PDF',object_key:`${tenant}/${documentId}/${versionId}`,
    size_bytes:blob.byteLength,sha256:sha256(blob),lifecycle_state:'available',
  };
  queryMock.mockImplementation(async(sql:string,values:unknown[]=[])=>{
    const text=String(sql).replace(/\s+/g,' ');
    if(text.includes('FROM sessions'))return result([activeUser]);
    if(text.includes('pg_advisory_xact_lock'))return result([]);
    if(text.includes('WITH authorized AS'))return result([{stats:JSON.stringify({}),filter_options:JSON.stringify({})}]);
    if(text.includes('SELECT count(*)::integer AS total FROM dms_documents d WHERE'))return result([{total:1}]);
    if(text.includes('/* dms:documents-select */'))return result([currentDocument]);
    if(text.includes('v.retention_until')&&text.includes('dms_retention_policies')){
      // Die Datenbank liefert nur policy-fällige Zeilen, wenn die Abfrage den
      // richtlinienbasierten Endtermin tatsächlich berücksichtigt.
      return result(text.includes('p.start_basis')&&text.includes('retention_planned_end')?[retentionRow]:[]);
    }
    if(text.includes('INSERT INTO dms_deletion_requests'))return result([],1);
    if(text.includes('UPDATE dms_documents')){
      const patch:Record<string,unknown>={};
      for(const match of text.matchAll(/\b([a-z_]+)=\$(\d+)/g))patch[match[1]]=values[Number(match[2])-1];
      const approval=text.includes("approval_status='rejected'")?'rejected'
        :text.includes("approval_status='pending_approval'")?'pending_approval'
        :text.includes("approval_status='approved'")?'approved':currentDocument.approval_status;
      const versions=text.includes('FROM dms_versions v')
        ? [{id:versionId,version_no:3,lifecycle_state:'available'}]
        : undefined;
      return result([{...currentDocument,...patch,approval_status:approval,...(versions?{versions}:{})}]);
    }
    if(text.includes('SELECT * FROM dms_documents WHERE tenant_id=$1 AND id=$2'))return result([currentDocument]);
    if(text.includes('FROM dms_documents d JOIN dms_versions v'))return result([downloadRow]);
    if(text.includes('INSERT INTO audit_events'))return result([],1);
    if(text.includes('FROM dms_versions'))return result([{id:versionId,version_no:3,lifecycle_state:'available'}]);
    return result([]);
  });
});

describe('DMS-Abfrage-Härtung',()=>{
  it('M1: created_from/to nutzt echte Europe/Berlin-Kalendertage im Winter',async()=>{
    const response=await get('/api/v1/dms/documents/query?created_from=2026-01-15&created_to=2026-01-20',11);
    expect(response.status).toBe(200);
    const sql=sqlOf(lastSelect());
    const values=valuesOf(lastSelect());
    expect(sql).toMatch(/\(d\.created_at AT TIME ZONE 'Europe\/Berlin'\)::date >= \$\d+::date/);
    expect(sql).toMatch(/\(d\.created_at AT TIME ZONE 'Europe\/Berlin'\)::date < \$\d+::date \+ 1/);
    expect(values).toEqual(expect.arrayContaining(['2026-01-15','2026-01-20']));
    expect(values.some(value=>String(value).includes('+02:00'))).toBe(false);
  });

  it('M1: created_from/to nutzt echte Europe/Berlin-Kalendertage im Sommer',async()=>{
    const response=await get('/api/v1/dms/documents/query?created_from=2026-07-15&created_to=2026-07-20',12);
    expect(response.status).toBe(200);
    const sql=sqlOf(lastSelect());
    const values=valuesOf(lastSelect());
    expect(sql).toMatch(/\(d\.created_at AT TIME ZONE 'Europe\/Berlin'\)::date >= \$\d+::date/);
    expect(sql).toMatch(/\(d\.created_at AT TIME ZONE 'Europe\/Berlin'\)::date < \$\d+::date \+ 1/);
    expect(values).toEqual(expect.arrayContaining(['2026-07-15','2026-07-20']));
    expect(values.some(value=>String(value).includes('+02:00'))).toBe(false);
  });

  it('M2: Prüfstatus-Vergleiche nutzen über die DST-Grenze hinweg Berliner Kalendertage',async()=>{
    currentDocument={...currentDocument,review_on:'2026-03-30',reviewed_at:'2026-03-29T23:30:00Z'};
    const response=await get('/api/v1/dms/documents/query?review_status=overdue&deadline=overdue',13);
    expect(response.status).toBe(200);
    // 2026-03-29T23:30Z ist in Berlin bereits der 30.03. und damit geprüft.
    expect(response.body.rows).toHaveLength(0);
    const allSql=queryMock.mock.calls.map(([sql])=>String(sql));
    expect(allSql.some(sql=>sql.includes("(d.reviewed_at AT TIME ZONE 'Europe/Berlin')::date < d.review_on"))).toBe(true);
    expect(allSql.some(sql=>sql.includes('d.reviewed_at<d.review_on'))).toBe(false);
    const aggregate=allSql.find(sql=>sql.includes('computed_review'))??'';
    expect(aggregate).toContain("(a.reviewed_at AT TIME ZONE 'Europe/Berlin')::date<a.review_on");
    expect(aggregate).not.toContain('a.reviewed_at<a.review_on');

    await get('/api/v1/dms/documents/query?review_status=none',14);
    const after=queryMock.mock.calls.map(([sql])=>String(sql));
    expect(after.some(sql=>sql.includes("d.reviewed_at>=d.review_on"))).toBe(false);
    expect(after.some(sql=>sql.includes("(d.reviewed_at AT TIME ZONE 'Europe/Berlin')::date >= d.review_on"))).toBe(true);
  });

  it('M3: der Basis-Export erzwingt LIMIT 5000 in der SQL statt nachträglichem Slice',async()=>{
    const response=await get('/api/v1/dms/documents/export?format=csv',15);
    expect(response.status).toBe(200);
    const sql=sqlOf(lastSelect());
    const values=valuesOf(lastSelect());
    expect(sql).toContain('LIMIT 5000');
    expect(values).toContain(5000);
    expect(response.headers['x-report-row-count']).toBe('1');
  });

  it('P2: Filteroptionen bleiben ohne frische Tabellenstatistiken mastergetrieben',async()=>{
    const response=await get('/api/v1/dms/documents/query?page=1&page_size=25',16);
    expect(response.status).toBe(200);
    const aggregate=queryMock.mock.calls.map(sqlOf).find(sql=>sql.includes('WITH authorized AS'))??'';
    // Vor der Härtung startete jede Option bei dms_documents und jointe die
    // Stammdaten. Bei reltuples=-1 erzeugte der Planner daraus Nested Loops
    // über alle Dokumente (rund 190 s bei 50.000 Akten). Jetzt wird zuerst die
    // Fremdschlüsselmenge reduziert und erst danach der Stammdatensatz geholt.
    expect(aggregate).not.toMatch(/FROM dms_documents d\s+JOIN sites s/);
    expect(aggregate).not.toMatch(/FROM dms_documents d\s+JOIN customers c/);
    expect(aggregate).not.toMatch(/FROM dms_documents d\s+JOIN employees e/);
    expect(aggregate).not.toMatch(/WHERE s\.name IS NOT NULL AND EXISTS/);
    expect(aggregate).toMatch(/SELECT DISTINCT d\.site_id AS id FROM dms_documents d/);
    expect(aggregate).toMatch(/SELECT DISTINCT d\.customer_id AS id FROM dms_documents d/);
    expect(aggregate).toMatch(/SELECT DISTINCT d\.employee_id AS id FROM dms_documents d/);
    expect(aggregate).toMatch(/JOIN sites s ON s\.tenant_id=\$1 AND s\.id=ids\.id/);
    // Die Fassungszustände werden einmal pro Akte materialisiert, statt eine
    // DISTINCT-ON-Menge pro Dokument neu zu erzeugen (1,25 Mrd. Join-Vergleiche).
    expect(aggregate).toContain('counted AS MATERIALIZED');
    expect(aggregate).toMatch(/\(SELECT v\.lifecycle_state FROM dms_versions v/);
    expect(aggregate).not.toContain('LEFT JOIN latest l');
  });

  it.each([
    ['deadline-PATCH',()=>mutate('patch','/api/v1/dms/documents/'+documentId+'/deadline',{valid_until:'2028-01-01',reason:'Test'},16)],
    ['request-review',()=>mutate('post','/api/v1/dms/documents/'+documentId+'/request-review',{},17)],
    ['return-for-revision',()=>mutate('post','/api/v1/dms/documents/'+documentId+'/return-for-revision',{reason:'Test'},18)],
  ])('M11: %s meldet eine vorhandene verfügbare Version',async(_label,run)=>{
    // Die UPDATE-Antwort muss die Versionen selbst liefern; ein vorab geladenes
    // Objekt darf den Fehler nicht kaschieren.
    currentDocument={...currentDocument,approval_status:_label==='request-review'?'draft':'approved',versions:undefined};
    const response=await run();
    expect(response.status).toBe(200);
    expect(response.body.has_available_version).toBe(true);
    expect(response.body.versions).toEqual([expect.objectContaining({lifecycle_state:'available'})]);
  });

  it('M12: der Aufbewahrungslauf berücksichtigt den policy-basierten Endtermin',async()=>{
    const response=await mutate('post','/api/v1/dms/retention/apply',{},19);
    expect(response.status).toBe(200);
    expect(response.body).toEqual(expect.objectContaining({proposed:1,blocked:0,deleted:0}));
    const retentionSql=queryMock.mock.calls.map(([sql])=>String(sql)).find(sql=>sql.includes('v.retention_until')&&sql.includes('dms_retention_policies'))??'';
    expect(retentionSql).toContain('p.start_basis');
    expect(retentionSql).toContain('retention_planned_end');
  });

  it('M15: der Download benutzt den Originaldateinamen mit Versionssuffix',async()=>{
    const response=await get(`/api/v1/dms/documents/${documentId}/versions/${versionId}/download`,20);
    expect(response.status).toBe(200);
    expect(response.headers['content-disposition']).toContain('filename="Pruefplan_2026-v3.pdf"');
    expect(response.headers['content-disposition']).not.toContain('Anderer_Titel');
  });

  it('M15: die Vorschau ergänzt bei fehlender Endung die zum MIME-Typ passende',async()=>{
    downloadRow={...downloadRow,version_no:2,content_type:'text/plain',original_filename:'protokoll'};
    const response=await get(`/api/v1/dms/documents/${documentId}/versions/${versionId}/preview`,21);
    expect(response.status).toBe(200);
    expect(response.headers['content-disposition']).toContain('filename="protokoll-v2.txt"');
  });

  it('M15: exportiert eine stabile Hilfsfunktion für Dateinamen',()=>{
    const helper=(dmsModule as unknown as {dmsDownloadFilename?:(original:string|null,title:string,version:number,contentType:string)=>string}).dmsDownloadFilename;
    expect(typeof helper).toBe('function');
    expect(helper?.('Prüfplan 2026.PDF','Anderer Titel',3,'application/pdf')).toBe('Pruefplan_2026-v3.pdf');
    expect(helper?.(null,'Sicherheitskonzept',2,'image/png')).toBe('Sicherheitskonzept-v2.png');
    expect(helper?.('../../etc/passwd','Titel',1,'text/plain')).toBe('passwd-v1.txt');
  });

  it('begrenzt DMS-Mutationen pro Benutzer, ohne die globale API-Grenze zu erhöhen',async()=>{
    const statuses:number[]=[];
    for(let index=0;index<6;index++){
      statuses.push((await mutate('patch',`/api/v1/dms/documents/${documentId}`,{title:`Titel ${index}`},30)).status);
    }
    expect(statuses).toEqual([200,200,200,200,200,429]);
  });

  it('begrenzt DMS-Exporte pro Benutzer',async()=>{
    const statuses:number[]=[];
    for(let index=0;index<4;index++){
      statuses.push((await get('/api/v1/dms/documents/export?format=csv',31)).status);
    }
    expect(statuses).toEqual([200,200,200,429]);
  });

  it('N6: review_status=due zählt und liefert nur fällige/überfällige Prüfungen',async()=>{
    const response=await get('/api/v1/dms/documents/query?review_status=due',32);
    expect(response.status).toBe(200);
    const sqls=queryMock.mock.calls.map(([sql])=>String(sql).replace(/\s+/g,' '));
    const count=sqls.find(sql=>sql.includes('SELECT count(*)::integer AS total FROM dms_documents d WHERE'))??'';
    const select=sqls.find(sql=>sql.includes('/* dms:documents-select */'))??'';
    expect(count).not.toContain("approval_status='pending_approval'");
    expect(select).not.toContain("approval_status='pending_approval'");
  });

  it('N5: Filterwerte können keine CSV-Formel in eine neue Zeile schmuggeln',async()=>{
    const injection='harmlos\n=1+1;=cmd|\'/c calc\'!A1';
    const response=await get(`/api/v1/dms/documents/export?format=csv&q=${encodeURIComponent(injection)}`,33);
    expect(response.status).toBe(200);
    expect(response.text).toContain('Aktive Filter:');
    expect(response.text).not.toMatch(/\r?\n=1\+1/);
    expect(response.text).not.toContain('\n=1+1');
  });
});

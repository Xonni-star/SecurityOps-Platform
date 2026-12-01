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
const {checkCustomerReportIntegrity,customerReportFingerprint,
  customerReportSnapshotFingerprint}=await import('../src/services/customer-report-domain.js');
const {extractPdfText}=await import('./helpers/pdf-text.js');

const tenant='00000000-0000-4000-8000-00000000000a';
const customer='00000000-0000-4000-8000-0000000000bb';
const site='00000000-0000-4000-8000-0000000000cc';
const author='00000000-0000-4000-8000-000000000001';
const approver='00000000-0000-4000-8000-000000000002';
const releaseId='00000000-0000-4000-8000-0000000000f1';
const otherCustomer='00000000-0000-4000-8000-0000000000b1';
const otherSite='00000000-0000-4000-8000-0000000000c1';
const secondCustomer='00000000-0000-4000-8000-0000000000b2';
const secondSite='00000000-0000-4000-8000-0000000000c2';
const portalUser='00000000-0000-4000-8000-0000000000a1';
const sessionId='00000000-0000-4000-8000-0000000000dd';
const deviceId='00000000-0000-4000-8000-0000000000ee';
const result=(rows:unknown[],rowCount=rows.length)=>({rows,rowCount}) as unknown as QueryResult;
const csrf=['securityops_session=opaque','securityops_csrf=csrf-value'];
const filters={
  from:'2026-11-01',to:'2026-11-28',customer_id:customer,site_id:site,
  q:'Tor',sort:'occurred_at',order:'desc' as const,
};
const safeRow={
  id:'row-1',occurred_at:'2026-11-05T10:00:00.000Z',site_id:site,site_name:'Nordgebäude',
  category:'Einsatz',label:'Tor 1',status:'Abgeschlossen',metric:1,
};
const fingerprint=customerReportFingerprint('incidents',filters,[safeRow]);
const fullPermissions=[
  'customer_reports:read','customer_reports:write','customer_reports:approve',
  'customer_reports:export','customer_portal:read',
];
const user=(overrides:Record<string,unknown>={})=>({
  id:approver,tenantId:tenant,email:'reporting-e2e@example.invalid',role:'admin',
  permissions:fullPermissions,permission_grants:[],site_ids:[site],is_system_admin:false,
  session_id:sessionId,csrf_token:'csrf-value',expires_at:'2099-01-01',device_id:deviceId,
  ...overrides,
});
const release=(overrides:Record<string,unknown>={})=>({
  id:releaseId,tenant_id:tenant,customer_id:customer,title:'Nachweisbericht November',
  kind:'incidents',status:'draft',filters,allowed_site_ids:[site],rows:[safeRow],row_count:1,
  fingerprint,created_by:author,created_at:'2026-11-28T09:00:00.000Z',
  previewed_at:'2026-11-28T09:00:00.000Z',approved_by:null,approved_at:null,
  customer_name:'Nordlicht GmbH',rejected_reason:null,revoked_reason:null,
  ...overrides,
});

let activeUser:Record<string,unknown>;
let activeRelease:Record<string,unknown>;
let dataRows:Record<string,unknown>[];
let total:number;
let portalAccess:unknown[]|null;
let portalLinks:{customer_id:string;site_id:string}[];
let portalReleases:Record<string,unknown>[]|null;
let customerRows:{id:string;name:string}[];
let integrityRuns:Record<string,unknown>[];
let integrityChecks:Record<string,unknown>[];
let linkedSites:string[];

beforeEach(()=>{
  activeUser=user();
  activeRelease=release();
  dataRows=[safeRow];
  total=1;
  portalAccess=null;
  portalLinks=[{customer_id:customer,site_id:site}];
  portalReleases=null;
  customerRows=[{id:customer,name:'Nordlicht GmbH'}];
  integrityRuns=[];
  integrityChecks=[];
  linkedSites=[site];
  queryMock.mockReset();
  queryMock.mockImplementation(async(sql:string,values?:unknown[])=>{
    if(sql.includes('FROM sessions'))return result([activeUser]);
    if(sql.includes('SELECT id FROM customers WHERE'))return result([{id:customer}]);
    if(sql.includes('SELECT cs.customer_id,cs.site_id FROM customer_sites'))return result(portalLinks);
    if(sql.includes('FROM customer_sites')){
      const requestedCustomer=values?.[1] as string|undefined;
      const linked=portalLinks.filter(link=>link.customer_id===requestedCustomer).map(link=>({site_id:link.site_id}));
      return result(linked.length?linked:linkedSites.map(site_id=>({site_id})));
    }
    if(sql.includes('FROM customer_portal_access pa')){
      const access=portalAccess??[{customer_id:customer,allowed_site_ids:[site]}];
      const requested=values?.[2] as string|null|undefined;
      return result(requested?access.filter(item=>item.customer_id===requested):access);
    }
    if(sql.includes('SELECT id,name FROM customers WHERE tenant_id=$1 AND id=ANY'))
      return result(customerRows);
    if(sql.includes('pg_advisory_xact_lock'))return result([]);
    if(sql.includes("UPDATE customer_report_integrity_runs SET status='failed',finished_at=now()")){
      if(sql.includes("interval '10 minutes'")){
        const staleIds=new Set(integrityRuns.filter(run=>run.status==='running').map(run=>String(run.id)));
        integrityRuns=integrityRuns.filter(run=>!staleIds.has(String(run.id)));
        return result([...staleIds].map(id=>({id})));
      }
      return result([]);
    }
    if(sql.includes('SELECT c.id,c.release_id,c.status'))
      return result(integrityChecks.map(check=>({...check,id:check.check_id})));
    if(sql.includes('SELECT id FROM customer_report_integrity_runs'))
      return result(integrityRuns.filter(run=>run.status==='running'));
    if(sql.includes('SELECT * FROM customer_report_integrity_runs'))return result(integrityRuns);
    if(sql.includes('FROM customer_report_integrity_checks'))return result(integrityChecks);
    if(sql.includes('INSERT INTO customer_report_integrity_runs'))return result([{
      id:'00000000-0000-4000-8000-0000000000b3',status:'running',total,unchecked:total,
      started_at:'2026-11-28T11:00:00.000Z',
    }]);
    if(sql.includes('INSERT INTO customer_report_integrity_checks'))return result([]);
    if(sql.includes('COALESCE(MAX(version)'))return result([{version:1}]);
    if(sql.includes('FROM customer_report_status_history'))return result([{
      version:1,from_status:null,to_status:'draft',actor_id:author,reason:null,note:null,
      fingerprint,snapshot_at:'2026-11-28T09:00:00.000Z',created_at:'2026-11-28T09:00:00.000Z',
    }]);
    if(sql.includes('SELECT r.*,c.name AS customer_name FROM customer_report_releases r')){
      if(sql.includes("r.status IN ('approved','sent')")){
        if(portalReleases){
          const customerIds=values?.[1] as string[]|null|undefined;
          return result(customerIds
            ?portalReleases.filter(item=>customerIds.includes(String(item.customer_id)))
            :portalReleases);
        }
        if(activeRelease.status!=='approved')return result([]);
      }
      return result([activeRelease]);
    }
    if(sql.includes('SELECT id,rows FROM customer_report_releases WHERE')){
      const customerIds=values?.[2] as string[]|null|undefined;
      const candidates=portalReleases??[activeRelease];
      const found=candidates.find(item=>item.status==='approved'
        &&(!customerIds||customerIds.includes(String(item.customer_id))));
      return result(found?[{id:found.id,rows:found.rows}]:[]);
    }
    if(sql.includes('INSERT INTO customer_report_releases'))return result([
      {id:releaseId,status:'draft',created_at:'2026-11-28T09:00:00.000Z'},
    ]);
    if(sql.includes('count(DISTINCT r.customer_id)'))return result([{
      total:1,draft:0,in_review:0,approved:1,rejected:0,revoked:0,open_cases:0,
      notable:0,row_total:1,customer_count:1,
    }]);
    if(sql.includes('GROUP BY r.status'))return result([{key:activeRelease.status,value:1}]);
    if(sql.includes('GROUP BY r.kind'))return result([{key:activeRelease.kind,value:1}]);
    if(sql.includes('SELECT count(*)::int AS total'))return result([{total}]);
    if(sql.includes('WITH basis AS'))return result(dataRows);
    if(sql.includes('UPDATE customer_report_releases')){
      if(sql.includes("status='approved',reviewed_at"))return result([{id:releaseId,status:'approved'}]);
      if(sql.includes("status='revoked',revoked_at"))return result([{id:releaseId,status:'revoked'}]);
      if(sql.includes("status='rejected',reviewed_at"))return result([{id:releaseId,status:'rejected'}]);
      if(sql.includes("status='in_review',submitted_at"))return result([{id:releaseId,status:'in_review'}]);
    }
    return result([]);
  });
});

describe('Kundenberichtswesen – API',()=>{
  it('listet die Nachweisarten mit deutscher Beschreibung und Berliner Zeitzone',async()=>{
    const response=await request(app).get('/api/v1/customer-reports/kinds')
      .set('Cookie','securityops_session=opaque');
    expect(response.status).toBe(200);
    expect(response.body.timezone).toBe('Europe/Berlin');
    expect(response.body.kinds.map((kind:{slug:string})=>kind.slug)).toEqual([
      'control-walks','watchbook','alarms','incidents','measures','handovers','combined',
    ]);
    expect(response.body.kinds[0].label).toBe('Kontrollgänge');
  });

  it('filtert, sortiert und seitet Vorschauen serverseitig und gibt nur sichere Felder zurück',async()=>{
    const response=await request(app).get('/api/v1/customer-reports/preview/incidents')
      .query({...filters,page:2,page_size:2})
      .set('Cookie','securityops_session=opaque');
    expect(response.status).toBe(200);
    expect(response.body.rows).toEqual([expect.objectContaining({
      id:'row-1',category:'Einsatz',label:'Tor 1',status:'Abgeschlossen',metric:1,
    })]);
    expect(Object.keys(response.body.rows[0]).sort()).toEqual([
      'category','id','label','metric','occurred_at','site_id','site_name','status',
    ]);
    expect(response.body.filter).toEqual(expect.objectContaining({
      page:2,page_size:2,total:1,page_count:1,timezone:'Europe/Berlin',
      customer_id:customer,site_id:site,
    }));
    const listing=queryMock.mock.calls.find(([sql])=>String(sql).includes('SELECT basis.* FROM basis'));
    const sql=String(listing?.[0]);
    expect(sql).toContain('ORDER BY basis.occurred_at DESC');
    expect(sql).toContain('LIMIT $7 OFFSET $8');
    expect(sql).toContain("basis.label ILIKE $6 ESCAPE '\\'");
    const count=queryMock.mock.calls.find(([sql])=>String(sql).includes('SELECT count(*)::int AS total'));
    expect(count).toBeDefined();
    const links=queryMock.mock.calls.find(([sql])=>String(sql).includes('FROM customer_sites'));
    expect(String(links?.[0])).toContain('cs.starts_on <= $3::date');
    expect(String(links?.[0])).toContain('cs.ends_on >= $3::date');
    const customerCall=queryMock.mock.calls.find(([sql])=>String(sql).includes('SELECT id FROM customers WHERE'));
    expect(String(customerCall?.[0])).toContain('started_on <= $3::date');
    expect(String(customerCall?.[0])).toContain('ended_on >= $3::date');
  });

  it('verweigert eine Vorschau ohne Leseberechtigung',async()=>{
    activeUser=user({permissions:['customer_portal:read']});
    const response=await request(app).get('/api/v1/customer-reports/preview/incidents')
      .set('Cookie','securityops_session=opaque');
    expect(response.status).toBe(403);
    expect(queryMock.mock.calls.some(([sql])=>String(sql).includes('WITH basis AS'))).toBe(false);
  });

  it('speichert einen Entwurf mit Snapshot, Fingerprint und Audit, aber ohne Freigabe',async()=>{
    const response=await request(app).post('/api/v1/customer-reports/releases')
      .set('Cookie',csrf).set('x-csrf-token','csrf-value')
      .send({title:'Nachweisbericht November',kind:'incidents',customer_id:customer,filters});
    expect(response.status).toBe(201);
    expect(response.body).toEqual(expect.objectContaining({
      id:releaseId,status:'draft',row_count:1,fingerprint_version:2,
    }));
    expect(String(response.body.fingerprint)).toHaveLength(64);
    const insert=queryMock.mock.calls.find(([sql])=>String(sql).includes('INSERT INTO customer_report_releases'));
    expect(String(insert?.[0])).toContain("VALUES($1,$2,$3,$4,'draft'");
    expect(JSON.parse(String(insert?.[1]?.[6]))).toEqual([safeRow]);
    expect(insert?.[1]?.[5]).toEqual([site]);
    expect(checkCustomerReportIntegrity({
      kind:'incidents',filters:JSON.parse(String(insert?.[1]?.[4])),
      rows:JSON.parse(String(insert?.[1]?.[6])),row_count:Number(insert?.[1]?.[7]),
      fingerprint:String(insert?.[1]?.[8]),fingerprint_version:2,
      allowed_site_ids:insert?.[1]?.[5] as string[],
      snapshot_at:String(insert?.[1]?.[11]),data_version:String(insert?.[1]?.[12]),
      comparison:JSON.parse(String(insert?.[1]?.[13])),
    })).toEqual(expect.objectContaining({valid:true}));
    expect(queryMock.mock.calls.some(([sql])=>String(sql).includes('INSERT INTO customer_report_status_history'))).toBe(true);
    const audit=queryMock.mock.calls.find(([sql])=>String(sql).includes('INSERT INTO audit_events'));
    expect(audit?.[1]?.[2]).toBe('customer_report.created');
  });

  it('verlangt für die Einreichung eine unveränderte Datenbasis',async()=>{
    dataRows=[{...safeRow,status:'Offen'}];
    const response=await request(app).post(`/api/v1/customer-reports/releases/${releaseId}/submit`)
      .set('Cookie',csrf).set('x-csrf-token','csrf-value').send({});
    expect(response.status).toBe(409);
    expect(queryMock.mock.calls.some(([sql])=>String(sql).includes("status='in_review'"))).toBe(false);
  });

  it('reiht einen geprüften Entwurf mit nachvollziehbarer Datenbasis zur Freigabe ein',async()=>{
    activeRelease=release({status:'draft'});
    const response=await request(app).post(`/api/v1/customer-reports/releases/${releaseId}/submit`)
      .set('Cookie',csrf).set('x-csrf-token','csrf-value').send({});
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('in_review');
    const audit=queryMock.mock.calls.find(([sql])=>String(sql).includes('INSERT INTO audit_events'));
    expect(audit?.[1]?.[2]).toBe('customer_report.submitted');
  });

  it('gibt einen Bericht nur durch eine andere Person mit aktueller Datenbasis frei',async()=>{
    activeRelease=release({status:'in_review'});
    const approved=await request(app).post(`/api/v1/customer-reports/releases/${releaseId}/approve`)
      .set('Cookie',csrf).set('x-csrf-token','csrf-value').send({});
    expect(approved.status).toBe(200);
    expect(approved.body.status).toBe('approved');
    const update=queryMock.mock.calls.find(([sql])=>String(sql).includes("status='approved',reviewed_at"));
    expect(update?.[1]).toEqual([tenant,releaseId,approver,null,'in_review']);
    const audit=queryMock.mock.calls.find(([sql])=>String(sql).includes('INSERT INTO audit_events'));
    expect(audit?.[1]?.[2]).toBe('customer_report.approved');

    queryMock.mockClear();
    activeUser=user({id:author});
    const selfApproval=await request(app).post(`/api/v1/customer-reports/releases/${releaseId}/approve`)
      .set('Cookie',csrf).set('x-csrf-token','csrf-value').send({});
    expect(selfApproval.status).toBe(403);
    expect(queryMock.mock.calls.some(([sql])=>String(sql).includes("status='approved',reviewed_at"))).toBe(false);
  });

  it('verhindert die Freigabe ohne gespeicherte Nachweiszeilen',async()=>{
    activeRelease=release({status:'in_review',row_count:2});
    const response=await request(app).post(`/api/v1/customer-reports/releases/${releaseId}/approve`)
      .set('Cookie',csrf).set('x-csrf-token','csrf-value').send({});
    expect(response.status).toBe(409);
    expect(queryMock.mock.calls.some(([sql])=>String(sql).includes("status='approved',reviewed_at"))).toBe(false);
  });

  it('liefert im Kundenportal ausschließlich freigegebene Schnappschüsse ohne Exportfreigabe',async()=>{
    activeUser=user({permissions:['customer_portal:read']});
    activeRelease=release({status:'approved',approved_by:approver,approved_at:'2026-11-28T10:00:00.000Z'});
    const list=await request(app).get(`/api/v1/customer-portal/releases?customer_id=${customer}`)
      .set('Cookie','securityops_session=opaque');
    expect(list.status).toBe(200);
    expect(list.body.read_only).toBe(true);
    expect(list.body.export_allowed).toBe(false);
    expect(list.body.releases[0]).toEqual(expect.objectContaining({id:releaseId,status:'approved'}));
    expect(queryMock.mock.calls.some(([sql])=>/FROM (alarms a|incidents i|patrol_scans ps|watchbook_entries e)/.test(String(sql)))).toBe(false);

    const detail=await request(app).get(`/api/v1/customer-portal/releases/${releaseId}`)
      .set('Cookie','securityops_session=opaque');
    expect(detail.status).toBe(200);
    expect(detail.body.rows).toEqual([safeRow]);
    expect(detail.body.export_allowed).toBe(false);
    const audit=queryMock.mock.calls.find(([sql])=>String(sql).includes('INSERT INTO audit_events'));
    expect(audit?.[1]?.[2]).toBe('customer.portal.released_viewed');

    activeRelease=release({status:'draft'});
    const hidden=await request(app).get(`/api/v1/customer-portal/releases/${releaseId}`)
      .set('Cookie','securityops_session=opaque');
    expect(hidden.status).toBe(404);
  });

  it('exportiert ausschließlich freigegebene Berichte als CSV, PDF und XLSX mit Audit',async()=>{
    activeRelease=release({status:'approved',approved_by:approver,approved_at:'2026-11-28T10:00:00.000Z'});
    const csv=await request(app).get(`/api/v1/customer-reports/releases/${releaseId}/export?format=csv`)
      .set('Cookie','securityops_session=opaque');
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.headers['x-report-row-count']).toBe('1');
    expect(csv.headers['x-report-truncated']).toBe('false');
    expect(csv.text.startsWith('\uFEFF')).toBe(true);
    expect(csv.text).toContain('"Referenz";"Zeitpunkt (Europe/Berlin)";"Objekt"');

    const pdf=await request(app).get(`/api/v1/customer-reports/releases/${releaseId}/export?format=pdf`)
      .set('Cookie','securityops_session=opaque');
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');

    const xlsx=await request(app).get(`/api/v1/customer-reports/releases/${releaseId}/export?format=xlsx`)
      .set('Cookie','securityops_session=opaque');
    expect(xlsx.status).toBe(200);
    expect(xlsx.headers['content-type']).toContain('spreadsheetml');
    expect(Number(xlsx.headers['content-length'])).toBeGreaterThan(100);

    const audits=queryMock.mock.calls.filter(([sql])=>String(sql).includes('INSERT INTO audit_events'));
    expect(audits.map(([,values])=>values?.[2])).toEqual(expect.arrayContaining([
      'customer_report.exported','customer_report.exported','customer_report.exported',
    ]));

    activeRelease=release({status:'draft'});
    const blocked=await request(app).get(`/api/v1/customer-reports/releases/${releaseId}/export`)
      .set('Cookie','securityops_session=opaque');
    expect(blocked.status).toBe(409);
  });

  it('widerruft eine Freigabe mit Begründung und entfernt sie aus dem Portal',async()=>{
    activeRelease=release({status:'approved',approved_by:approver,approved_at:'2026-11-28T10:00:00.000Z'});
    const response=await request(app).post(`/api/v1/customer-reports/releases/${releaseId}/revoke`)
      .set('Cookie',csrf).set('x-csrf-token','csrf-value').send({reason:'Falscher Zeitraum'});
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('revoked');
    const update=queryMock.mock.calls.find(([sql])=>String(sql).includes("status='revoked'"));
    expect(update?.[1]?.[2]).toBe('Falscher Zeitraum');
    const audit=queryMock.mock.calls.find(([sql])=>String(sql).includes('INSERT INTO audit_events'));
    expect(audit?.[1]?.[2]).toBe('customer_report.revoked');
  });

  it('gewährt dem Kundenportal keine Exportberechtigung',async()=>{
    activeUser=user({permissions:['customer_portal:read']});
    const response=await request(app).get(`/api/v1/customer-reports/releases/${releaseId}/export`)
      .set('Cookie','securityops_session=opaque');
    expect(response.status).toBe(403);
  });

  it('weist manipulierte und fremde Kunden-IDs im Portal serverseitig zurück',async()=>{
    activeUser=user({permissions:['customer_portal:read']});
    activeRelease=release({status:'approved',approved_by:approver,approved_at:'2026-11-28T10:00:00.000Z'});
    const invalid=await request(app).get('/api/v1/customer-portal/releases?customer_id=kein-uuid')
      .set('Cookie','securityops_session=opaque');
    expect(invalid.status).toBe(400);
    const foreign=await request(app).get(`/api/v1/customer-portal/releases?customer_id=${otherCustomer}`)
      .set('Cookie','securityops_session=opaque');
    expect(foreign.status).toBe(403);
  });

  it('verweigert externen Benutzern fremde Berichte, fremde Objekte und widerrufene Berichte',async()=>{
    activeUser=user({role:'customer_portal_user',permissions:['customer_portal:read']});
    const approved={status:'approved',approved_by:approver,approved_at:'2026-11-28T10:00:00.000Z'};
    activeRelease=release({...approved,customer_id:otherCustomer});
    const foreign=await request(app).get(`/api/v1/customer-portal/releases/${releaseId}`)
      .set('Cookie','securityops_session=opaque');
    expect(foreign.status).toBe(403);

    activeRelease=release(approved);
    portalAccess=[{customer_id:customer,allowed_site_ids:[otherSite]}];
    const foreignSite=await request(app).get(`/api/v1/customer-portal/releases/${releaseId}`)
      .set('Cookie','securityops_session=opaque');
    expect(foreignSite.status).toBe(403);

    portalAccess=null;
    activeRelease=release({status:'revoked',approved_by:approver,approved_at:'2026-11-28T10:00:00.000Z'});
    const revoked=await request(app).get(`/api/v1/customer-portal/releases/${releaseId}`)
      .set('Cookie','securityops_session=opaque');
    expect(revoked.status).toBe(404);
  });

  it('sperrt fehlende oder deaktivierte Kundenportalkonten',async()=>{
    activeUser=user({role:'customer_portal_user',permissions:['customer_portal:read']});
    activeRelease=release({status:'approved',approved_by:approver,approved_at:'2026-11-28T10:00:00.000Z'});
    portalAccess=[];
    const missing=await request(app).get('/api/v1/customer-portal/releases')
      .set('Cookie','securityops_session=opaque');
    expect(missing.status).toBe(403);

    const withoutPermission=user({role:'viewer',permissions:[]});
    activeUser=withoutPermission;
    const denied=await request(app).get('/api/v1/customer-portal/releases')
      .set('Cookie','securityops_session=opaque');
    expect(denied.status).toBe(403);
  });

  it('verhindert den Export bei verletzter Snapshot-Integrität',async()=>{
    activeRelease=release({status:'approved',approved_by:approver,approved_at:'2026-11-28T10:00:00.000Z',
      fingerprint:'a'.repeat(64)});
    const response=await request(app).get(`/api/v1/customer-reports/releases/${releaseId}/export?format=csv`)
      .set('Cookie','securityops_session=opaque');
    expect(response.status).toBe(409);
    expect(response.body.error).toContain('Integrität');
  });

  it('stellt Freigabehistorie mit Versionen und Statuswechseln bereit',async()=>{
    const response=await request(app).get(`/api/v1/customer-reports/releases/${releaseId}/history`)
      .set('Cookie','securityops_session=opaque');
    expect(response.status).toBe(200);
    expect(response.body.history[0]).toEqual(expect.objectContaining({
      version:1,to_status:'draft',from_status:null,
    }));
  });

  it('protokolliert Statuswechsel mit vorherigem und neuem Status im Audit',async()=>{
    const response=await request(app).post(`/api/v1/customer-reports/releases/${releaseId}/submit`)
      .set('Cookie',csrf).set('x-csrf-token','csrf-value').send({});
    expect(response.status).toBe(200);
    const audit=queryMock.mock.calls.find(([sql,values])=>String(sql).includes('INSERT INTO audit_events')
      &&values?.[2]==='customer_report.submitted');
    expect(audit?.[1]?.[5]).toEqual(expect.objectContaining({
      from_status:'draft',to_status:'in_review',version:2,
      customer_id:customer,site_ids:[site],
    }));
  });

  it('berechnet Management-Kennzahlen und Vergleichswerte aus echten Fachdaten',async()=>{
    const response=await request(app).get('/api/v1/customer-reports/preview/incidents')
      .query(filters).set('Cookie','securityops_session=opaque');
    expect(response.status).toBe(200);
    expect(response.body.summary).toEqual(expect.objectContaining({
      total:1,closed:1,open:0,completeness_percent:100,
    }));
    expect(response.body.comparison).toEqual(expect.objectContaining({
      available:true,previous_total:1,current_total:1,change_percent:0,direction:'unchanged',
    }));
  });

  it('liefert eine professionelle PDF-Struktur mit Deckblatt, Kennzahlen und Nachweistabelle',async()=>{
    activeRelease=release({status:'approved',approved_by:approver,approved_at:'2026-11-28T10:00:00.000Z'});
    const response=await request(app).get(`/api/v1/customer-reports/releases/${releaseId}/export?format=pdf`)
      .set('Cookie','securityops_session=opaque').responseType('blob');
    expect(response.status).toBe(200);
    const bytes=Buffer.from(response.body);
    expect(bytes.subarray(0,5).toString()).toBe('%PDF-');
    const pdf=await extractPdfText(bytes);
    expect(pdf.text).toContain('KUNDENBERICHT');
    expect(pdf.text).toContain('Management-Zusammenfassung');
    expect(pdf.text).toContain('Statusverteilung');
    expect(pdf.text).toContain('Nachweise und Vorfälle');
    expect(pdf.text).not.toContain('SHA-256');
    expect(pdf.text).not.toContain(fingerprint);
    expect(pdf.text).toContain('Datenfeld-Vollständigkeit');
    expect(pdf.text).toContain('Uhr');
    expect(pdf.pageCount).toBeGreaterThanOrEqual(3);
    expect(pdf.pages.every((page,index)=>page.includes(`Seite ${index+1} von ${pdf.pageCount}`))).toBe(true);
    const xrefOffset=Number(bytes.toString('latin1').match(/startxref\s+(\d+)/)?.[1]);
    expect(bytes.subarray(xrefOffset,xrefOffset+4).toString()).toBe('xref');
  });

  it('hält den vollständigen Titel im Kopf eines per Route exportierten PDFs',async()=>{
    const title='Sicherheitsnachweis über Kontrollgänge und Einsatzereignisse mit erweiterter Dokumentation der Prüfergebnisse inklusive Sonderzeichen ÄÖÜ ß € für Q4';
    activeRelease=release({title,status:'approved',approved_by:approver,
      approved_at:'2026-11-28T10:00:00.000Z'});
    const response=await request(app).get(`/api/v1/customer-reports/releases/${releaseId}/export?format=pdf`)
      .set('Cookie','securityops_session=opaque').responseType('blob');
    expect(response.status).toBe(200);
    const pdf=await extractPdfText(Buffer.from(response.body));
    const header=pdf.segments.filter(segment=>segment.y>770&&segment.font.includes('DejaVuSans-Bold')
      &&segment.size<=9&&!/^Seite \d+ von \d+$/.test(segment.text));
    expect(header.some(segment=>segment.text.includes('ÄÖÜ ß €'))).toBe(true);
    expect(pdf.pages[0]).toContain('ÄÖÜ ß €');
    const pageNumberX=Math.min(...pdf.segments.filter(segment=>/^Seite \d+ von \d+$/.test(segment.text))
      .map(segment=>segment.x));
    expect(Math.max(...header.map(segment=>segment.x+segment.width))).toBeLessThan(pageNumberX);
    for(let page=1;page<=pdf.pageCount;page++)
      expect(header.some(segment=>segment.page===page)).toBe(true);
  });

  it('schreibt Management-Kennzahlen und Fingerprint in den XLSX-Export',async()=>{
    activeRelease=release({status:'approved',approved_by:approver,approved_at:'2026-11-28T10:00:00.000Z'});
    const response=await request(app).get(`/api/v1/customer-reports/releases/${releaseId}/export?format=xlsx`)
      .set('Cookie','securityops_session=opaque').responseType('blob');
    expect(response.status).toBe(200);
    const content=Buffer.from(response.body).toString('utf8');
    expect(content).toContain('Kundenbericht');
    expect(content).toContain('Nachweise');
    expect(content).toContain(fingerprint);
    expect(content).toContain('Datenfeld-Vollständigkeit');
    expect(content).toContain('Abgeschlossene Nachweise');
    expect(content).toContain('Nicht abgeschlossene Nachweise');
    expect(content).toContain('05.11.2026, 11:00 Uhr');
    expect(content).toContain('<pane ySplit="12" topLeftCell="A13"');
    expect(content).toContain('<autoFilter ref="A12:G13"');
    expect(content).not.toContain('<f>');
  });

  it('stellt eine Managementübersicht mit Integrität und Aktualität der Snapshots bereit',async()=>{
    activeRelease=release({status:'approved',approved_by:approver,approved_at:'2026-11-28T10:00:00.000Z'});
    const response=await request(app).get('/api/v1/customer-reports/management/overview')
      .set('Cookie','securityops_session=opaque');
    expect(response.status).toBe(200);
    expect(response.body).toEqual(expect.objectContaining({
      total:1,row_total:1,customer_count:1,pending_review:0,integrity_issues:null,
    }));
    expect(response.body.recent[0]).toEqual(expect.objectContaining({
      id:releaseId,integrity_valid:true,data_basis_current:true,
    }));
  });

  it('verwaltet Kundenportalzuordnungen nur mit Kontensicherheitsrecht und auditiert Änderungen',async()=>{
    activeUser=user({permissions:['account_security:manage']});
    const portalUser='00000000-0000-4000-8000-0000000000a1';
    queryMock.mockImplementation(async(sql:string,_values?:unknown[])=>{
      if(sql.includes('FROM sessions'))return result([activeUser]);
      if(sql.includes("role='customer_portal_user'"))return result([{id:portalUser}]);
      if(sql.includes("customer_status='active'"))return result([{id:customer}]);
      if(sql.includes('FROM customer_sites'))return result([{site_id:site}]);
      if(sql.includes('INSERT INTO customer_portal_access'))return result([{
        id:releaseId,user_id:portalUser,customer_id:customer,status:'active',allowed_site_ids:[site],
      }]);
      if(sql.includes('INSERT INTO audit_events'))return result([]);
      return result([]);
    });
    const granted=await request(app).put('/api/v1/customer-portal/access')
      .set('Cookie',csrf).set('x-csrf-token','csrf-value')
      .send({user_id:portalUser,customer_id:customer,site_ids:[site]});
    expect(granted.status).toBe(200);
    expect(granted.body.status).toBe('active');
    expect(granted.body.allowed_site_ids).toEqual([site]);
    const audit=queryMock.mock.calls.find(([sql])=>String(sql).includes('INSERT INTO audit_events'));
    expect(audit?.[1]?.[2]).toBe('customer_portal.access_granted');

    const foreign=await request(app).put('/api/v1/customer-portal/access')
      .set('Cookie',csrf).set('x-csrf-token','csrf-value')
      .send({user_id:portalUser,customer_id:customer,site_ids:[otherSite]});
    expect(foreign.status).toBe(400);

    activeUser=user({permissions:['customer_portal:read']});
    const denied=await request(app).put('/api/v1/customer-portal/access')
      .set('Cookie',csrf).set('x-csrf-token','csrf-value')
      .send({user_id:portalUser,customer_id:customer,site_ids:[site]});
    expect(denied.status).toBe(403);
  });

  it('verweigert Portalzugriff und Zuordnungen für zeitlich inaktive Kunden',async()=>{
    activeUser=user({permissions:['account_security:manage','customer_portal:read']});
    queryMock.mockImplementation(async(sql:string)=>{
      if(sql.includes('FROM sessions'))return result([activeUser]);
      if(sql.includes("role='customer_portal_user'"))return result([{id:portalUser}]);
      if(sql.includes("customer_status='active'"))return result([]);
      if(sql.includes('FROM customer_sites'))return result([{site_id:site}]);
      if(sql.includes('FROM customer_portal_access pa'))return result([]);
      return result([]);
    });
    const assignment=await request(app).put('/api/v1/customer-portal/access')
      .set('Cookie',csrf).set('x-csrf-token','csrf-value')
      .send({user_id:portalUser,customer_id:customer,site_ids:[site]});
    expect(assignment.status).toBe(404);
    activeUser=user({role:'customer_portal_user',permissions:['customer_portal:read'],
      site_ids:[site]});
    const portal=await request(app).get('/api/v1/customer-portal/releases')
      .set('Cookie','securityops_session=opaque');
    expect(portal.status).toBe(403);
  });

  it('liest Portalzuordnungen nur mit Kontensicherheitsrecht',async()=>{
    queryMock.mockImplementation(async(sql:string,_values?:unknown[])=>{
      if(sql.includes('FROM sessions'))return result([activeUser]);
      if(sql.includes('SELECT count(*)::int AS total'))return result([{total:1}]);
      if(sql.includes('FROM customer_portal_access pa'))return result([{
        id:releaseId,user_id:portalUser,customer_id:customer,status:'active',
        allowed_site_ids:[site],email:'portal@example.invalid',customer_name:'Nordlicht GmbH',
      }]);
      return result([]);
    });
    activeUser=user({permissions:['account_security:manage']});
    const allowed=await request(app).get('/api/v1/customer-portal/access')
      .set('Cookie','securityops_session=opaque');
    expect(allowed.status).toBe(200);
    expect(allowed.body).toEqual(expect.objectContaining({total:1,page:1,limit:25,pages:1}));
    expect(allowed.body.access[0]).toEqual(expect.objectContaining({
      user_id:portalUser,customer_id:customer,allowed_site_ids:[site],
    }));

    activeUser=user({permissions:['customer_portal:read']});
    const denied=await request(app).get('/api/v1/customer-portal/access')
      .set('Cookie','securityops_session=opaque');
    expect(denied.status).toBe(403);
  });

  it('paginiert Portalzuordnungen serverseitig mit Suche, Status und Mandantengrenze',async()=>{
    activeUser=user({permissions:['account_security:manage']});
    const calls:{sql:string;values:unknown[]}[]=[];
    queryMock.mockImplementation(async(sql:string,values:unknown[]=[])=>{
      if(sql.includes('FROM sessions'))return result([activeUser]);
      if(sql.includes('SELECT count(*)::int AS total')){
        calls.push({sql,values});
        return result([{total:42}]);
      }
      if(sql.includes('FROM customer_portal_access pa')){
        calls.push({sql,values});
        return result([{
          id:releaseId,user_id:portalUser,customer_id:customer,status:'active',
          allowed_site_ids:[site],email:'portal@example.invalid',customer_name:'Nordlicht GmbH',
        }]);
      }
      return result([]);
    });
    const response=await request(app)
      .get('/api/v1/customer-portal/access?page=2&limit=25&search=portal%25_%5C&status=active')
      .set('Cookie','securityops_session=opaque');
    expect(response.status).toBe(200);
    expect(response.body).toEqual(expect.objectContaining({
      total:42,page:2,limit:25,pages:2,page_count:2,search:'portal%_\\',status:'active',
    }));
    const dataCall=calls.find(call=>call.sql.includes('ORDER BY pa.updated_at DESC'))!;
    expect(dataCall.sql).toContain('ILIKE $2 ESCAPE');
    expect(dataCall.sql).toContain('pa.customer_id::text=$3');
    expect(dataCall.sql).toContain('pa.tenant_id=$1');
    expect(dataCall.sql).toContain('LIMIT $5 OFFSET $6');
    expect(dataCall.values[0]).toBe(tenant);
    expect(dataCall.values[1]).toBe('%portal\\%\\_\\\\%');
    expect(dataCall.values[2]).toBe('portal%_\\');
    expect(dataCall.values[3]).toBe('active');
    expect(dataCall.values.slice(4)).toEqual([25,25]);
    expect(calls.every(call=>call.values[0]===tenant)).toBe(true);

    const invalid=await request(app).get('/api/v1/customer-portal/access?status=deleted')
      .set('Cookie','securityops_session=opaque');
    expect(invalid.status).toBe(400);
  });

  it('lädt alle aktiven Portalkunden und behandelt customer_id nur als Filter',async()=>{
    const secondFilters={...filters,customer_id:secondCustomer,site_id:secondSite};
    const secondRow={...safeRow,id:'row-2',site_id:secondSite,site_name:'Südgebäude',label:'Tor 2'};
    const fingerprintFor=(kind:string,rowFilters:Record<string,unknown>,row:Record<string,unknown>,siteId:string)=>
      customerReportSnapshotFingerprint(kind,rowFilters as never,[row as never],{
        snapshotAt:'2026-11-28T09:00:00.000Z',dataVersion:row.occurred_at as string,
        allowedSiteIds:[siteId],exportVersion:2,comparison:null,
      });
    const approved={status:'approved',approved_by:approver,approved_at:'2026-11-28T10:00:00.000Z',
      snapshot_at:'2026-11-28T09:00:00.000Z',data_version:safeRow.occurred_at,
      fingerprint_version:2,export_version:2,comparison:null};
    const first=release({...approved,id:releaseId,fingerprint:fingerprintFor('incidents',filters,safeRow,site)});
    const second=release({...approved,id:'00000000-0000-4000-8000-0000000000f2',
      customer_id:secondCustomer,customer_name:'Südlicht GmbH',filters:secondFilters,
      allowed_site_ids:[secondSite],rows:[secondRow],row_count:1,
      fingerprint:fingerprintFor('incidents',secondFilters,secondRow,secondSite)});
    activeUser=user({id:portalUser,role:'customer_portal_user',permissions:['customer_portal:read']});
    portalAccess=[
      {customer_id:customer,allowed_site_ids:[site]},
      {customer_id:secondCustomer,allowed_site_ids:[secondSite]},
    ];
    portalLinks=[
      {customer_id:customer,site_id:site},{customer_id:secondCustomer,site_id:secondSite},
    ];
    customerRows=[{id:customer,name:'Nordlicht GmbH'},{id:secondCustomer,name:'Südlicht GmbH'}];
    portalReleases=[first,second];

    const customers=await request(app).get('/api/v1/customer-portal/customers')
      .set('Cookie','securityops_session=opaque');
    expect(customers.status).toBe(200);
    expect(customers.body.internal).toBe(false);
    expect(customers.body.customers).toEqual([
      expect.objectContaining({id:customer,name:'Nordlicht GmbH',site_ids:[site]}),
      expect.objectContaining({id:secondCustomer,name:'Südlicht GmbH',site_ids:[secondSite]}),
    ]);

    const all=await request(app).get('/api/v1/customer-portal/releases')
      .set('Cookie','securityops_session=opaque');
    expect(all.status).toBe(200);
    expect(all.body.releases.map((item:{id:string})=>item.id)).toEqual([releaseId,
      '00000000-0000-4000-8000-0000000000f2']);
    expect(all.body.releases.every((item:Record<string,unknown>)=>!('fingerprint' in item)&&!('integrity_status' in item))).toBe(true);

    const filtered=await request(app).get(`/api/v1/customer-portal/releases?customer_id=${secondCustomer}`)
      .set('Cookie','securityops_session=opaque');
    expect(filtered.status).toBe(200);
    expect(filtered.body.releases).toHaveLength(1);
    expect(filtered.body.releases[0].customer_id).toBe(secondCustomer);

    // Der ältere Portalpfad muss denselben Mehrkundenzugang berücksichtigen.
    const legacy=await request(app).get(`/api/v1/customer-portal/incidents?customer_id=${secondCustomer}`)
      .set('Cookie','securityops_session=opaque');
    expect(legacy.status).toBe(200);
    expect(legacy.body.rows).toEqual([expect.objectContaining({id:'row-2'})]);
    const legacyForeign=await request(app).get(`/api/v1/customer-portal/incidents?customer_id=${otherCustomer}`)
      .set('Cookie','securityops_session=opaque');
    expect(legacyForeign.status).toBe(403);

    const foreign=await request(app).get(`/api/v1/customer-portal/releases?customer_id=${otherCustomer}`)
      .set('Cookie','securityops_session=opaque');
    expect(foreign.status).toBe(403);
  });

  it('blendet Portallösungen bei entkoppelten Objekten vollständig aus',async()=>{
    activeUser=user({id:portalUser,role:'customer_portal_user',permissions:['customer_portal:read']});
    activeRelease=release({status:'approved',approved_by:approver,approved_at:'2026-11-28T10:00:00.000Z'});
    portalLinks=[];
    portalReleases=[activeRelease];
    const list=await request(app).get('/api/v1/customer-portal/releases')
      .set('Cookie','securityops_session=opaque');
    expect(list.status).toBe(200);
    expect(list.body.releases).toEqual([]);

    linkedSites=[];
    const detail=await request(app).get(`/api/v1/customer-portal/releases/${releaseId}`)
      .set('Cookie','securityops_session=opaque');
    expect(detail.status).toBe(403);
    expect(queryMock.mock.calls.some(([sql])=>String(sql).includes('INSERT INTO audit_events'))).toBe(false);
  });

  it('verhindert einen stillschweigend gekürzten Snapshot jenseits von 5.000 Zeilen',async()=>{
    total=5001;
    dataRows=Array.from({length:5001},(_,index)=>({...safeRow,id:`row-${index}`}));
    const response=await request(app).post('/api/v1/customer-reports/releases')
      .set('Cookie',csrf).set('x-csrf-token','csrf-value')
      .send({title:'Nachweisbericht November',kind:'incidents',customer_id:customer,filters});
    expect(response.status).toBe(409);
    expect(response.body.error).toContain('5001');
    expect(queryMock.mock.calls.some(([sql])=>String(sql).includes('INSERT INTO customer_report_releases'))).toBe(false);
  });

  it('startet und listet die auditierte Integritätsprüfung mit Fortschritt',async()=>{
    activeRelease=release({status:'approved',approved_by:approver,approved_at:'2026-11-28T10:00:00.000Z'});
    integrityChecks=[{...activeRelease,release_id:releaseId,check_id:'check-1',status:'pending'}];
    const started=await request(app).post('/api/v1/customer-reports/management/integrity/check?wait=false')
      .set('Cookie',csrf).set('x-csrf-token','csrf-value').send({});
    expect(started.status).toBe(202);
    expect(started.body.run).toEqual(expect.objectContaining({status:'running',total:1,unchecked:1}));
    const lock=queryMock.mock.calls.find(([sql])=>String(sql).includes('pg_advisory_xact_lock'));
    expect(lock).toBeDefined();
    const audit=queryMock.mock.calls.find(([sql,values])=>String(sql).includes('INSERT INTO audit_events')
      &&values?.[2]==='customer_report.integrity_started');
    expect(audit).toBeDefined();

    integrityRuns=[{
      id:'00000000-0000-4000-8000-0000000000b3',status:'running',total:1,checked:0,unchecked:1,
      failed:0,outdated:0,created_by:null,started_at:'2026-11-28T11:00:00.000Z',
      last_success_at:null,
    }];
    const progress=await request(app).get('/api/v1/customer-reports/management/integrity?page=2&page_size=5')
      .set('Cookie','securityops_session=opaque');
    expect(progress.status).toBe(200);
    expect(progress.body).toEqual(expect.objectContaining({page:2,page_size:5,total:1}));
    expect(progress.body.run).toEqual(expect.objectContaining({status:'running',checked:0,unchecked:1}));
    expect(progress.body.items).toEqual([expect.objectContaining({id:'check-1',release_id:releaseId})]);

    const invalidPage=await request(app).get('/api/v1/customer-reports/management/integrity?page=abc&page_size=xyz')
      .set('Cookie','securityops_session=opaque');
    expect(invalidPage.status).toBe(200);
    expect(invalidPage.body).toEqual(expect.objectContaining({page:1,page_size:25}));

    const overview=await request(app).get('/api/v1/customer-reports/management/overview')
      .set('Cookie','securityops_session=opaque');
    expect(overview.status).toBe(200);
    expect(overview.body.integrity).toEqual(expect.objectContaining({
      status:'running',checked:0,unchecked:1,complete:false,
      run_id:'00000000-0000-4000-8000-0000000000b3',
    }));
    expect(overview.body.completeness_label).toBe('Datenfeld-Vollständigkeit = Anteil der Datensätze, bei denen alle definierten Pflichtfelder vorhanden sind.');
    expect(overview.body.metric_definitions.offene_berichtsprozesse).toContain('Entwurf');
    expect(overview.body.metric_definitions.nicht_abgeschlossene_nachweise).toContain('Status');
    expect(overview.body.metric_definitions.abgeschlossene_nachweise).toContain('abgeschlossenen Statuswerten');
    expect(overview.body.metric_definitions.veraltet).toContain('SHA-256');
  });

  it('verarbeitet einen Integritätslauf synchron und meldet Fortschritt konsistent',async()=>{
    activeRelease=release({status:'approved',approved_by:approver,approved_at:'2026-11-28T10:00:00.000Z'});
    integrityChecks=[{...activeRelease,release_id:releaseId,check_id:'check-1',status:'pending'}];
    const completed=await request(app).post('/api/v1/customer-reports/management/integrity/check')
      .set('Cookie',csrf).set('x-csrf-token','csrf-value').send({});
    expect(completed.status).toBe(200);
    expect(completed.body.run).toEqual(expect.objectContaining({
      status:'completed',total:1,checked:1,unchecked:0,failed:0,outdated:0,
    }));
    const audits=queryMock.mock.calls.filter(([sql,values])=>String(sql).includes('INSERT INTO audit_events')
      &&['customer_report.integrity_started','customer_report.integrity_completed'].includes(String(values?.[2])));
    expect(audits.map(([,values])=>values?.[2])).toEqual(expect.arrayContaining([
      'customer_report.integrity_started','customer_report.integrity_completed',
    ]));
  });

  it('setzt einen abgebrochenen Integritätslauf zurück',async()=>{
    integrityRuns=[{id:'old-run',status:'running',created_by:null,
      started_at:'2026-11-28T08:00:00.000Z'}];
    const started=await request(app).post('/api/v1/customer-reports/management/integrity/check?wait=false')
      .set('Cookie',csrf).set('x-csrf-token','csrf-value').send({});
    expect(started.status).toBe(202);
    expect(integrityRuns).toEqual([]);
    const staleAudit=queryMock.mock.calls.find(([sql,values])=>String(sql).includes('INSERT INTO audit_events')
      &&values?.[2]==='customer_report.integrity_stale');
    expect(staleAudit).toBeDefined();
  });

  it('schränkt Integritätsläufe für eingeschränkte Rollen auf eigene Läufe ein',async()=>{
    activeUser=user({id:author,permissions:[],
      permission_grants:[{code:'customer_reports:read',scope:'site'}]});
    const started=await request(app).post('/api/v1/customer-reports/management/integrity/check?wait=false')
      .set('Cookie',csrf).set('x-csrf-token','csrf-value').send({});
    expect(started.status).toBe(202);
    const insert=queryMock.mock.calls.find(([sql])=>String(sql).includes('INSERT INTO customer_report_integrity_runs'));
    expect(insert?.[1]?.[1]).toBe(author);
    const running=queryMock.mock.calls.find(([sql])=>String(sql).includes('SELECT id FROM customer_report_integrity_runs'));
    expect(running?.[1]?.[1]).toBe(author);
  });
});

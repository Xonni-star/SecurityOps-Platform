import request from 'supertest';
import type {QueryResult} from 'pg';
import {beforeEach,describe,expect,it,jest} from '@jest/globals';
import {extractPdfText} from './helpers/pdf-text.js';

const queryMock=jest.fn();
const listWorkTimes=jest.fn(async()=>[{externalId:'shift-1',employeeEmail:'worker@example.com',startedAt:'2026-11-19T08:00:00Z',endedAt:'2026-11-19T16:00:00Z',minutes:480}]);
jest.unstable_mockModule('../src/db/pool.js',()=>({query:queryMock,withTransaction:async (work:(client:unknown)=>Promise<unknown>)=>work({query:queryMock}),withLoginContext:async (_value:string,work:()=>Promise<unknown>)=>work(),withSessionContext:async (_value:string,work:()=>Promise<unknown>)=>work(),withTenantContext:async (_value:string,work:()=>Promise<unknown>)=>work()}));
jest.unstable_mockModule('../src/services/timescan.js',()=>({createTimeScanAdapter:jest.fn(()=>({listWorkTimes}))}));
const {app}=await import('../src/app.js');
const {REPORTING_MODULE_SCOPES,REPORTING_MODULE_PERMISSIONS}=await import('../src/services/reporting-domain.js');
const result=(rows:unknown[],rowCount=rows.length)=>({rows,rowCount} as unknown as QueryResult);
const domainReads=['scheduling:read','qualifications:read','dms:read','keys:read','handover:read','devices:read','incidents:read','alarms:read','patrols:read','customers:read','timescan:read','operations_measures:read','employees:read','sites:read'];
const user={id:'00000000-0000-0000-0000-000000000001',tenantId:'00000000-0000-0000-0000-000000000010',email:'admin@example.com',role:'admin',permissions:['reports:read','timescan:read','timescan:write','audit:read','privacy:write','backup:read','backup:manage','providers:read','settings:read','settings:write',...domainReads]};
const session={...user,session_id:'session-1',csrf_token:'csrf-value',expires_at:'2099-01-01'};
const csrf={Cookie:['securityops_session=session-1','securityops_csrf=csrf-value'],'x-csrf-token':'csrf-value'};

beforeEach(()=>{queryMock.mockReset();process.env.TIMESCAN_TEST_SECRET='secret';});

describe('phase 5 reporting',()=>{
  it('returns filtered statistics',async()=>{
    queryMock.mockImplementation(async(sql:string)=>{
      if(sql.includes('FROM sessions'))return result([session]);
      if(sql.includes('FROM alarms'))return result([{total:2,resolved:1,open:1}]);
      if(sql.includes('FROM incidents'))return result([{total:1,completed:1}]);
      if(sql.includes('FROM patrol_scans'))return result([{total:3,deviations:1}]);
      if(sql.includes('FROM work_time_entries'))return result([{minutes:480,entries:1}]);
      return result([]);
    });
    const response=await request(app).get('/api/v1/reports/statistics?from=2026-11-01&to=2026-11-30').set('Cookie',csrf.Cookie);
    expect(response.status).toBe(200);expect(response.body.alarms.open).toBe(1);
    const qualificationCall=queryMock.mock.calls.find(([sql])=>String(sql).includes('FROM employee_qualifications q'));
    expect(qualificationCall?.[0]).toContain("(now() AT TIME ZONE 'Europe/Berlin')::date");
    expect(qualificationCall?.[0]).toContain('c.id=q.catalog_id OR (q.catalog_id IS NULL AND c.code=q.code)');
    expect(qualificationCall?.[0]).toContain("d.document_status='active'");
    expect(qualificationCall?.[0]).toContain('dv.lifecycle_state=\'available\'');
    expect(qualificationCall?.[0]).toContain('evidence_problems');
    const workCall=queryMock.mock.calls.find(([sql])=>String(sql).includes('FROM work_time_entries'));
    expect(workCall?.[0]).toContain("ea.starts_on<=($3::timestamptz AT TIME ZONE 'Europe/Berlin')::date");
    expect(workCall?.[0]).toContain("ea.ends_on>=($2::timestamptz AT TIME ZONE 'Europe/Berlin')::date");
  });

  it('exports a tenant-scoped employee report',async()=>{
    queryMock.mockImplementation(async(sql:string)=>{
      if(sql.includes('FROM sessions'))return result([session]);
      if(sql.includes('FROM employees'))return result([{id:'employee-1',name:'Worker'}]);
      return result([]);
    });
    const response=await request(app).get('/api/v1/reports/employees?format=csv').set('Cookie',csrf.Cookie);
    expect(response.status).toBe(200);expect(response.text).toContain('employee-1');
  });

  it('rejects malformed report filter UUIDs with 400',async()=>{
    queryMock.mockImplementation(async(sql:string)=>{
      if(sql.includes('FROM sessions'))return result([session]);
      return result([]);
    });
    const response=await request(app).get('/api/v1/reports/patrols?site_id=not-a-uuid').set('Cookie',csrf.Cookie);
    expect(response.status).toBe(400);expect(response.body.error).toBe('Ungültiger Berichtsfilter');
  });

  it('emits a loadable PDF with extractable text',async()=>{
    queryMock.mockImplementation(async(sql:string)=>{
      if(sql.includes('FROM sessions'))return result([session]);
      if(sql.includes('FROM alarms'))return result([{id:'alarm-1',status:'open',description:'Test (alarm)'}]);
      return result([]);
    });
    const response=await request(app)
      .get('/api/v1/reports/alarms?format=pdf')
      .set('Cookie',csrf.Cookie)
      .buffer(true)
      .parse((res,callback)=>{
        const chunks:Buffer[]=[];
        res.on('data',chunk=>chunks.push(Buffer.from(chunk)));
        res.on('end',()=>callback(null,Buffer.concat(chunks)));
      });
    expect(response.status).toBe(200);
    const bytes=Buffer.isBuffer(response.body)?response.body:Buffer.from(response.body);
    expect(bytes.subarray(0,5).toString()).toBe('%PDF-');
    const extracted=await extractPdfText(bytes);
    expect(extracted.pageCount).toBeGreaterThan(0);
    expect(extracted.text).toContain('Test (alarm)');
  });

  it('liefert Statistik-Sektionen nur mit dem jeweiligen Fachrecht',async()=>{
    const limited={...session,permissions:['reports:read','alarms:read']};
    queryMock.mockImplementation(async(sql:string)=>{
      if(sql.includes('FROM sessions'))return result([limited]);
      if(sql.includes('FROM alarms'))return result([{total:2,resolved:1,open:1}]);
      return result([]);
    });
    const response=await request(app).get('/api/v1/reports/statistics?from=2026-11-01&to=2026-11-30').set('Cookie',csrf.Cookie);
    expect(response.status).toBe(200);
    expect(response.body.alarms).toMatchObject({total:2,open:1});
    expect(response.body.incidents).toBeNull();
    expect(response.body.qualifications).toBeNull();
    expect(queryMock.mock.calls.some(([sql])=>String(sql).includes('FROM incidents'))).toBe(false);
  });

  it('verlangt für Legacy-Exporte das Fachrecht und weist fremde Objekt-IDs ab',async()=>{
    const limited={...session,permissions:['reports:read']};
    queryMock.mockImplementation(async(sql:string)=>sql.includes('FROM sessions')?result([limited]):result([]));
    const denied=await request(app).get('/api/v1/reports/alarms?format=csv').set('Cookie',csrf.Cookie);
    expect(denied.status).toBe(403);

    const siteId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const otherSite='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const siteUser={...session,site_ids:[siteId],permission_grants:[
      {code:'reports:read',scope:'tenant'},{code:'alarms:read',scope:'site'}],permissions:[]};
    queryMock.mockImplementation(async(sql:string)=>sql.includes('FROM sessions')?result([siteUser]):result([]));
    const foreign=await request(app).get(`/api/v1/reports/alarms?site_id=${otherSite}`).set('Cookie',csrf.Cookie);
    expect(foreign.status).toBe(403);
    const scoped=await request(app).get(`/api/v1/reports/alarms?site_id=${siteId}`).set('Cookie',csrf.Cookie);
    expect(scoped.status).toBe(200);
    const alarmsCall=queryMock.mock.calls.find(([sql])=>String(sql).includes('FROM alarms a'));
    expect((alarmsCall?.[1] as unknown[]|undefined)?.[5]).toEqual([siteId]);
  });

  it('begrenzt Legacy-Mitarbeiterzugriffe auf im Berichtszeitraum gültige Zuordnungen',async()=>{
    const siteId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const employeeId='00000000-0000-4000-8000-000000000009';
    const siteUser={...session,site_ids:[siteId],permission_grants:[
      {code:'reports:read',scope:'tenant'},{code:'employees:read',scope:'site'}],permissions:[]};
    queryMock.mockImplementation(async(sql:string)=>sql.includes('FROM sessions')?result([siteUser]):result([]));
    const response=await request(app)
      .get(`/api/v1/reports/employees?from=2026-11-01&to=2026-11-30&employee_id=${employeeId}`)
      .set('Cookie',csrf.Cookie);
    expect(response.status).toBe(403);
    const assignmentCall=queryMock.mock.calls.find(([sql])=>String(sql).includes('FROM employee_object_assignments'));
    expect(String(assignmentCall?.[0])).toContain("starts_on<=($5::timestamptz AT TIME ZONE 'Europe/Berlin')::date");
    expect(String(assignmentCall?.[0])).toContain("ends_on>=($4::timestamptz AT TIME ZONE 'Europe/Berlin')::date");
  });
});

describe('reporting center',()=>{
  const sessionQuery=(sql:string)=>sql.includes('FROM sessions')?result([session]):null;
  const reportingRow={id:'doc-1',label:'Prüfungsdokument',status:'approved',occurred_at:'2026-11-20T10:00:00Z',
    site_id:null,customer_id:null,employee_id:null,site_name:null,customer_name:null,employee_name:null,
    details:{Dokumentart:'Prüfprotokoll'},metric:12.5,metric_label:'KiB',total:1};

  it('lists all thirteen live modules with the single Berlin timezone',async()=>{
    queryMock.mockImplementation(async(sql:string)=>sessionQuery(sql)??result([]));
    const response=await request(app).get('/api/v1/reports/center/modules').set('Cookie',csrf.Cookie);
    expect(response.status).toBe(200);
    expect(response.body.timezone).toBe('Europe/Berlin');
    expect(response.body.modules).toHaveLength(13);
    expect(response.body.modules.map((module:{key:string})=>module.key)).toEqual(['A','B','C','D','E','F','G','H','I','J','K','L','M']);
    for(const module of response.body.modules as {slug:string;permission:string;allowed_scopes:string[];own_scope:boolean}[]){
      expect(module.permission).toBe(REPORTING_MODULE_PERMISSIONS[module.slug as keyof typeof REPORTING_MODULE_PERMISSIONS]);
      expect(module.allowed_scopes).toEqual(REPORTING_MODULE_SCOPES[module.slug as keyof typeof REPORTING_MODULE_SCOPES]);
      expect(module.own_scope).toBe(false);
    }
    const matrix=response.body.modules.filter((module:{slug:string})=>['customers','worktime','audit'].includes(module.slug));
    expect(matrix).toHaveLength(3);
    expect(matrix.every((module:{allowed_scopes:string[]})=>module.allowed_scopes.every(scope=>scope!=='site'))).toBe(true);
  });

  it('derives the overview from real module queries with Berlin day bounds',async()=>{
    queryMock.mockImplementation(async(sql:string)=>sessionQuery(sql)??result([{total:7}]));
    const response=await request(app).get('/api/v1/reports/center/overview?from=2026-11-01&to=2026-11-30').set('Cookie',csrf.Cookie);
    expect(response.status).toBe(200);
    expect(response.body.filters).toMatchObject({from:'2026-11-01',to:'2026-11-30',page:1,page_size:25});
    expect(response.body.modules).toHaveLength(13);
    expect(response.body.modules.every((module:{total:number})=>module.total===7)).toBe(true);
    expect(queryMock.mock.calls.some(([sql])=>String(sql).includes("AT TIME ZONE 'Europe/Berlin'"))).toBe(true);
  });

  it('returns filtered, sorted and paginated module rows',async()=>{
    queryMock.mockImplementation(async(sql:string)=>sessionQuery(sql)??result([reportingRow]));
    const response=await request(app).get('/api/v1/reports/center/modules/documents?q=Prüfung&sort=label&order=asc&page=2&page_size=10').set('Cookie',csrf.Cookie);
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({total:1,page:2,page_size:10});
    expect(response.body.rows[0].label).toBe('Prüfungsdokument');
    const call=queryMock.mock.calls.find(([sql])=>String(sql).includes('WITH normalized'));
    expect(String(call?.[0])).toContain("ORDER BY f.label asc, f.id ASC");
    expect(String(call?.[0])).toContain('LIMIT $8::integer OFFSET $9::integer');
  });

  it('exports CSV, PDF and XLSX and audits every export',async()=>{
    for(const format of ['csv','pdf','xlsx']){
      queryMock.mockReset();
      queryMock.mockImplementation(async(sql:string)=>{
        if(sql.includes('FROM sessions'))return result([session]);
        if(sql.includes('INSERT INTO audit_events'))return result([{id:'audit-1'}]);
        return result([reportingRow]);
      });
      const response=await request(app)
        .get(`/api/v1/reports/center/export?module=documents&format=${format}&from=2026-11-01&to=2026-11-30`)
        .set('Cookie',csrf.Cookie)
        .buffer(true)
        .parse((res,callback)=>{
          const chunks:Buffer[]=[];
          res.on('data',chunk=>chunks.push(Buffer.from(chunk)));
          res.on('end',()=>callback(null,Buffer.concat(chunks)));
        });
      expect(response.status).toBe(200);
      expect(response.headers['x-report-row-count']).toBe('1');
      expect(response.headers['x-report-truncated']).toBe('false');
      expect(response.headers['content-disposition']).toContain('reporting-documents-2026-11-01-bis-2026-11-30');
      const body=Buffer.isBuffer(response.body)?response.body.toString('utf8'):String(response.body);
      if(format==='csv'){
        expect(response.headers['content-type']).toContain('text/csv');
        expect(body.startsWith('\uFEFF')).toBe(true);
        expect(body).toContain('Prüfungsdokument');
      }else if(format==='pdf'){
        const bytes=Buffer.isBuffer(response.body)?response.body:Buffer.from(response.body);
        expect(bytes.subarray(0,5).toString()).toBe('%PDF-');
        expect((await extractPdfText(bytes)).text).toContain('Prüfungsdokument');
      }else{
        expect(response.headers['content-type']).toContain('spreadsheetml.sheet');
        expect(body.startsWith('PK')).toBe(true);
      }
      const auditCall=queryMock.mock.calls.find(([sql])=>String(sql).includes('INSERT INTO audit_events'));
      expect(auditCall?.[1]).toEqual(expect.arrayContaining(['reporting.center.exported']));
    }
  });

  it('schützt Kundendokumente im Reporting-Zentrum durch customer_documents:read',async()=>{
    const unauthorized=(sql:string)=>sql.includes('FROM sessions')?result([session]):result([reportingRow]);
    queryMock.mockImplementation(async(sql:string)=>unauthorized(String(sql)));
    await request(app).get('/api/v1/reports/center/modules/documents').set('Cookie',csrf.Cookie);
    const hidden=queryMock.mock.calls.find(([sql])=>String(sql).includes('WITH normalized'));
    expect(String(hidden?.[0])).toContain('AND n.customer_id IS NULL');
    expect(String(hidden?.[0])).toContain('d.customer_id');

    queryMock.mockReset();
    const authorized={...session,permissions:[...session.permissions,'customer_documents:read']};
    queryMock.mockImplementation(async(sql:string)=>sql.includes('FROM sessions')?result([authorized]):result([reportingRow]));
    await request(app).get('/api/v1/reports/center/modules/documents').set('Cookie',csrf.Cookie);
    const visible=queryMock.mock.calls.find(([sql])=>String(sql).includes('WITH normalized'));
    expect(String(visible?.[0])).not.toContain('AND n.customer_id IS NULL');
  });

  it('blendet fachlich geschützte Module ohne Modulberechtigung aus',async()=>{
    const limited={...session,permissions:['reports:read',...domainReads]};
    queryMock.mockImplementation(async(sql:string)=>sql.includes('FROM sessions')?result([limited]):result([{total:1}]));
    const response=await request(app).get('/api/v1/reports/center/modules').set('Cookie',csrf.Cookie);
    expect(response.status).toBe(200);
    expect(response.body.modules.map((module:{key:string})=>module.key)).not.toContain('M');
    expect(response.body.modules).toHaveLength(12);
    const denied=await request(app).get('/api/v1/reports/center/modules/audit').set('Cookie',csrf.Cookie);
    expect(denied.status).toBe(403);
  });

  it('leitet den Objekt-Scope aus dem jeweiligen Fachrecht ab',async()=>{
    const siteId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const siteUser={...session,site_ids:[siteId],
      permission_grants:[{code:'reports:read',scope:'tenant'},
        ...domainReads.map(code=>({code,scope:'site' as const}))],
      permissions:[]};
    queryMock.mockImplementation(async(sql:string)=>sql.includes('FROM sessions')?result([siteUser]):result([reportingRow]));
    await request(app).get('/api/v1/reports/center/modules/schedule').set('Cookie',csrf.Cookie);
    const call=queryMock.mock.calls.find(([sql])=>String(sql).includes('WITH normalized'));
    expect(String(call?.[0])).toContain('$10::uuid[] IS NULL OR n.site_id=ANY($10::uuid[])');
    expect((call?.[1] as unknown[]|undefined)?.[9]).toEqual([siteId]);
  });

  it('verweigert Site-Scope dort, wo das Fachmodul ihn ebenfalls nicht erlaubt',async()=>{
    const siteId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const siteUser={...session,site_ids:[siteId],permission_grants:[
      {code:'reports:read',scope:'tenant'},
      ...domainReads.map(code=>({code,scope:'site' as const})),
      {code:'audit:read',scope:'site'},{code:'customers:read',scope:'site'},{code:'timescan:read',scope:'site'},
    ],permissions:[]};
    queryMock.mockImplementation(async(sql:string)=>sql.includes('FROM sessions')?result([siteUser]):result([{total:1}]));
    const response=await request(app).get('/api/v1/reports/center/modules').set('Cookie',csrf.Cookie);
    const slugs=(response.body.modules as {slug:string}[]).map(module=>module.slug);
    expect(response.status).toBe(200);
    expect(slugs).not.toContain('audit');
    expect(slugs).not.toContain('customers');
    expect(slugs).not.toContain('worktime');
    expect(slugs).toContain('schedule');
    for(const slug of ['audit','customers','worktime']){
      const denied=await request(app).get(`/api/v1/reports/center/modules/${slug}`).set('Cookie',csrf.Cookie);
      expect(denied.status).toBe(403);
    }
  });

  it('weist own-Scope im Zentrum und in jedem Modul sicher zurück',async()=>{
    const ownUser={...session,site_ids:[],permission_grants:[
      {code:'reports:read',scope:'own'},...domainReads.map(code=>({code,scope:'own' as const})),
      {code:'audit:read',scope:'own'},
    ],permissions:[]};
    queryMock.mockImplementation(async(sql:string)=>sql.includes('FROM sessions')?result([ownUser]):result([]));
    const overview=await request(app).get('/api/v1/reports/center/overview').set('Cookie',csrf.Cookie);
    expect(overview.status).toBe(403);
    expect(queryMock.mock.calls.some(([sql])=>String(sql).includes('WITH normalized'))).toBe(false);

    queryMock.mockReset();
    const tenantReports={...ownUser,permission_grants:[
      {code:'reports:read',scope:'tenant'},...domainReads.map(code=>({code,scope:'own' as const})),
    ]};
    queryMock.mockImplementation(async(sql:string)=>sql.includes('FROM sessions')?result([tenantReports]):result([{total:1}]));
    const modules=await request(app).get('/api/v1/reports/center/modules').set('Cookie',csrf.Cookie);
    expect(modules.status).toBe(200);
    expect(modules.body.modules).toHaveLength(0);
    const denied=await request(app).get('/api/v1/reports/center/modules/schedule').set('Cookie',csrf.Cookie);
    expect(denied.status).toBe(403);
  });

  it('übernimmt Rechteänderungen ohne Re-Login aus der Datenbank',async()=>{
    let grants:unknown[]=[{code:'reports:read',scope:'tenant'},{code:'dms:read',scope:'tenant'}];
    queryMock.mockImplementation(async(sql:string)=>{
      if(sql.includes('FROM sessions'))return result([{...session,permission_grants:grants,permissions:[]}]);
      return result([reportingRow]);
    });
    const allowed=await request(app).get('/api/v1/reports/center/modules/documents').set('Cookie',csrf.Cookie);
    expect(allowed.status).toBe(200);
    grants=[{code:'reports:read',scope:'tenant'},{code:'dms:read',scope:'own'}];
    const denied=await request(app).get('/api/v1/reports/center/modules/documents').set('Cookie',csrf.Cookie);
    expect(denied.status).toBe(403);
    grants=[{code:'reports:read',scope:'tenant'},{code:'dms:read',scope:'tenant'}];
    const restored=await request(app).get('/api/v1/reports/center/modules/documents').set('Cookie',csrf.Cookie);
    expect(restored.status).toBe(200);
  });

  it('liefert das definierte Management-Dashboard mit Vergleichszeitraum',async()=>{
    queryMock.mockImplementation(async(sql:string)=>{
      if(sql.includes('FROM sessions'))return result([session]);
      if(sql.includes('SUM(kennzahl_summe)'))return result([{
        total:10,metric_sum:480,metric_soon:2,assignments:8,staffed:8,
        statuses:{unbesetzt:2,besetzt:8,approved:10,open:3,gueltig:10,done:4},
      }]);
      return result([]);
    });
    const response=await request(app)
      .get('/api/v1/reports/center/dashboard?from=2026-11-01&to=2026-11-30')
      .set('Cookie',csrf.Cookie);
    expect(response.status).toBe(200);
    expect(response.body.kpis).toHaveLength(27);
    expect(response.body.comparison).toMatchObject({from:'2026-10-02',to:'2026-10-31',label:'Vorperiode'});
    expect(response.body.kpis[0]).toMatchObject({definition:expect.any(String),module:'schedule',drilldown:expect.stringContaining('/reports/center/modules/schedule')});
  });

  it('liefert Module-Verteilungen mit Fachdefinitionen',async()=>{
    queryMock.mockImplementation(async(sql:string)=>{
      if(sql.includes('FROM sessions'))return result([session]);
      if(sql.includes('GROUP BY'))return result([{label:'approved',value:3}]);
      return result([]);
    });
    const response=await request(app)
      .get('/api/v1/reports/center/analytics?module=documents&from=2026-11-01&to=2026-11-30')
      .set('Cookie',csrf.Cookie);
    expect(response.status).toBe(200);
    expect(response.body.charts.map((chart:{id:string})=>chart.id)).toEqual(['status','day','week','site','category']);
    expect(response.body.charts.every((chart:{definition:string})=>chart.definition.length>10)).toBe(true);
  });

  it('begrenzt Exporte auf 5000 Zeilen und weist die Kürzung im Dateiinhalt und im Audit aus',async()=>{
    queryMock.mockImplementation(async(sql:string)=>{
      if(sql.includes('FROM sessions'))return result([session]);
      if(sql.includes('SELECT COUNT(*)::integer AS total'))return result([{total:5001}]);
      if(sql.includes('INSERT INTO audit_events'))return result([{id:'audit-1'}]);
      return result(Array.from({length:5000},()=>({...reportingRow})));
    });
    const response=await request(app)
      .get('/api/v1/reports/center/export?module=documents&format=csv&from=2026-11-01&to=2026-11-30&status=approved')
      .set('Cookie',csrf.Cookie);
    expect(response.status).toBe(200);
    expect(response.headers['x-report-row-count']).toBe('5000');
    expect(response.headers['x-report-truncated']).toBe('true');
    expect(response.text).toContain('Hinweis: Ausgabe gekürzt – 5000 von 5001 Datensätzen.');
    const auditCall=queryMock.mock.calls.find(([sql,values])=>
      String(sql).includes('INSERT INTO audit_events')&&String(values).includes('reporting.center.exported'));
    const details=(auditCall?.[1] as unknown[]|undefined)?.[5];
    expect(details).toMatchObject({status:'approved',truncated:true,count:5000,total:5001});
  });

  it('benennt periodenpflichtige Exporte trotz Stichtagswunsch korrekt',async()=>{
    queryMock.mockImplementation(async(sql:string)=>{
      if(sql.includes('FROM sessions'))return result([session]);
      if(sql.includes('SELECT COUNT(*)::integer AS total'))return result([{total:1}]);
      if(sql.includes('INSERT INTO audit_events'))return result([{id:'audit-1'}]);
      return result([reportingRow]);
    });
    const response=await request(app)
      .get('/api/v1/reports/center/export?module=documents&format=csv&from=2026-11-01&to=2026-11-30&view=stichtag&as_of=2026-11-30')
      .set('Cookie',csrf.Cookie);
    expect(response.status).toBe(200);
    expect(response.headers['content-disposition']).toContain('reporting-documents-2026-11-01-bis-2026-11-30.csv');
    const auditCall=queryMock.mock.calls.find(([sql,values])=>
      String(sql).includes('INSERT INTO audit_events')&&String(values).includes('reporting.center.exported'));
    expect((auditCall?.[1] as unknown[]|undefined)?.[5]).toMatchObject({view:'zeitraum',as_of:'2026-11-30'});
  });

  it('rejects unknown modules, formats, dates and site UUIDs',async()=>{
    queryMock.mockImplementation(async(sql:string)=>sessionQuery(sql)??result([]));
    const paths=[
      '/api/v1/reports/center/modules/unknown',
      '/api/v1/reports/center/export?module=documents&format=docx',
      '/api/v1/reports/center/overview?from=2026-13-01',
      '/api/v1/reports/center/modules/documents?site_id=not-a-uuid',
    ];
    for(const path of paths){
      const response=await request(app).get(path).set('Cookie',csrf.Cookie);
      expect(response.status).toBe(400);
    }
  });

  it('behandelt fremde Fach-IDs als Filter im eigenen Mandanten, nicht als Scope',async()=>{
    const foreign='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    queryMock.mockImplementation(async(sql:string)=>sessionQuery(sql)??result([reportingRow]));
    for(const path of [
      `/api/v1/reports/center/modules/documents?site_id=${foreign}`,
      `/api/v1/reports/center/modules/documents?customer_id=${foreign}`,
      `/api/v1/reports/center/modules/documents?employee_id=${foreign}`,
      `/api/v1/reports/center/analytics?module=documents&site_id=${foreign}`,
      `/api/v1/reports/center/export?module=documents&format=csv&site_id=${foreign}`,
    ]){
      const response=await request(app).get(path).set('Cookie',csrf.Cookie);
      expect(response.status).toBeLessThan(400);
    }
    const calls=queryMock.mock.calls.filter(([sql])=>String(sql).includes('n.site_id=ANY($10::uuid[])'));
    expect(calls.length).toBeGreaterThan(0);
    for(const [,values] of calls){
      expect((values as unknown[])[0]).toBe(session.tenantId);
      expect((values as unknown[])[9]).toBeNull();
    }
  });

  it('weist Stichtags-Kennzahlen mit vollständiger Transparenz und Drilldown aus',async()=>{
    queryMock.mockImplementation(async(sql:string)=>{
      if(sql.includes('FROM sessions'))return result([session]);
      if(sql.includes("'2026-11-30'::date")&&sql.includes('FROM employee_qualifications')){
        return result([{total:20,metric_soon:3,statuses:{gueltig:12,bald_faellig:3}}]);
      }
      return result([{total:0,metric_sum:0,statuses:{}}]);
    });
    const response=await request(app)
      .get('/api/v1/reports/center/dashboard?from=2026-11-01&to=2026-11-30&as_of=2026-11-30&status=approved')
      .set('Cookie',csrf.Cookie);
    expect(response.status).toBe(200);
    const kpi=response.body.kpis.find((entry:{id:string})=>entry.id==='qualifikationen_30_tage');
    expect(kpi).toMatchObject({basis:'stichtag',soon_days:30,value:3,unit:'Nachweise'});
    expect(kpi.definition).toContain('30 Tage');
    expect(kpi.calculation).toContain('Stichtag 2026-11-30');
    expect(kpi.reference).toContain('Stichtag 2026-11-30');
    expect(kpi.data_scope).toContain('employee_qualifications');
    expect(kpi.permission_note).toContain('qualifications:read');
    const params=new URLSearchParams(kpi.drilldown.split('?')[1]);
    expect(params.get('view')).toBe('stichtag');
    expect(params.get('as_of')).toBe('2026-11-30');
    expect(params.get('status')).toBe('approved');
    expect(params.get('status_zusatz')).toBe('bald faellig');
    expect(response.body.stichtag_comparison).toMatchObject({as_of:'2026-10-31',label:'Stichtag am Ende der Vorperiode'});
  });

  it('beschränkt Stichtagsansichten auf Module mit echter Bestandsabfrage',async()=>{
    queryMock.mockImplementation(async(sql:string)=>sessionQuery(sql)??result([]));
    const snapshot=await request(app)
      .get('/api/v1/reports/center/modules/keys?view=stichtag&as_of=2026-11-30')
      .set('Cookie',csrf.Cookie);
    expect(snapshot.status).toBe(200);
    expect(snapshot.body.filters.view).toBe('stichtag');
    const call=queryMock.mock.calls.find(([sql])=>String(sql).includes('WITH normalized'));
    expect(String(call?.[0])).toContain("'2026-11-30'::date");

    queryMock.mockReset();
    queryMock.mockImplementation(async(sql:string)=>sessionQuery(sql)??result([]));
    const period=await request(app)
      .get('/api/v1/reports/center/modules/documents?view=stichtag&as_of=2026-11-30')
      .set('Cookie',csrf.Cookie);
    expect(period.status).toBe(200);
    expect(period.body.filters.view).toBe('zeitraum');
  });

  it('enthält alle Drilldown-Hinweise der Diagramme',async()=>{
    queryMock.mockImplementation(async(sql:string)=>{
      if(sql.includes('FROM sessions'))return result([session]);
      if(sql.includes('GROUP BY'))return result([{label:'approved',value:2,site_id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'}]);
      return result([]);
    });
    const response=await request(app)
      .get('/api/v1/reports/center/analytics?module=documents&from=2026-11-01&to=2026-11-30')
      .set('Cookie',csrf.Cookie);
    expect(response.status).toBe(200);
    const hints=response.body.charts.map((chart:{id:string;data:{drilldown_filter:Record<string,unknown>}[]})=>[chart.id,chart.data[0]?.drilldown_filter]);
    expect(Object.fromEntries(hints)).toEqual(expect.objectContaining({
      status:{status:'approved'},day:{from:'approved',to:'approved'},
      site:{site_id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'},category:{kategorie:'approved'},
    }));
  });
});

describe('phase 5 TimeScan and privacy',()=>{
  it('reports provider status without treating unconfigured providers as verified',async()=>{
    queryMock.mockImplementation(async(sql:string)=>{
      if(sql.includes('FROM sessions'))return result([session]);
      return result([]);
    });
    const response=await request(app).get('/api/v1/admin/provider-status').set('Cookie',csrf.Cookie);
    expect(response.status).toBe(200);
    expect(response.body.providers).toEqual(expect.arrayContaining([
      expect.objectContaining({provider:'smtp',status:'not_configured'}),
      expect.objectContaining({provider:'sms',status:'not_configured'}),
      expect.objectContaining({provider:'timescan',status:'not_configured'}),
    ]));
    expect(response.body.providers.some((provider:{status:string})=>provider.status==='verified')).toBe(false);
  });

  it('syncs work time idempotently through the adapter',async()=>{
    queryMock.mockImplementation(async(sql:string)=>{
      if(sql.includes('FROM sessions'))return result([session]);
      if(sql.includes('FROM timescan_connections'))return result([{id:'connection-1',base_url:'https://timescan.test',account_ref:'acct',secret_ref:'TIMESCAN_TEST_SECRET',enabled:true}]);
      if(sql.includes('INSERT INTO timescan_sync_runs'))return result([{id:'run-1'}]);
      if(sql.includes('FROM employees'))return result([{id:'employee-1'}]);
      if(sql.includes('INSERT INTO work_time_entries'))return result([{id:'entry-1'}]);
      return result([]);
    });
    const response=await request(app).post('/api/v1/timescan/sync?from=2026-11-01&to=2026-11-30').set(csrf);
    expect(response.status).toBe(200);expect(response.body.imported_count).toBe(1);expect(listWorkTimes).toHaveBeenCalled();
  });

  it('exports a data subject record with permission protection',async()=>{
    queryMock.mockImplementation(async(sql:string)=>{
      if(sql.includes('FROM sessions'))return result([session]);
      if(sql.includes('SELECT id,email,role'))return result([{id:user.id,email:user.email,role:user.role}]);
      return result([]);
    });
    const response=await request(app).post('/api/v1/privacy/export').set(csrf).send({user_id:user.id});
    expect(response.status).toBe(200);expect(response.body.user.email).toBe(user.email);
  });

  it('requires an audit reason for backup settings changes',async()=>{
    queryMock.mockImplementation(async(sql:string)=>{
      if(sql.includes('FROM sessions'))return result([session]);
      return result([]);
    });
    const response=await request(app).put('/api/v1/settings/backups').set(csrf).send({enabled:true,schedule_kind:'daily',schedule_time:'02:00',schedule_timezone:'UTC'});
    expect(response.status).toBe(400);
  });

  it('does not expose provider secret storage',async()=>{
    queryMock.mockImplementation(async(sql:string)=>{
      if(sql.includes('FROM sessions'))return result([session]);
      if(sql.includes('FROM provider_settings'))return result([{provider:'smtp',config:{host:'smtp.example'},secret_ref:'SMTP_SECRET',encrypted_secret:'PLAINTEXT-MUST-NOT-LEAK',enabled:true}]);
      return result([]);
    });
    const response=await request(app).get('/api/v1/settings/providers').set('Cookie',csrf.Cookie);
    expect(response.status).toBe(200);
    expect(JSON.stringify(response.body)).not.toContain('PLAINTEXT-MUST-NOT-LEAK');
    expect(response.body.providers[0].secret_ref).toBe('SMTP_SECRET');
  });

  it('rejects unencrypted FTP target types',async()=>{
    queryMock.mockImplementation(async(sql:string)=>{
      if(sql.includes('FROM sessions'))return result([session]);
      return result([]);
    });
    const response=await request(app).post('/api/v1/backups/targets').set(csrf).send({name:'legacy',target_kind:'ftp',config:{host:'example'},secret_ref:'FTP_SECRET',reason:'Remove insecure target'});
    expect(response.status).toBe(400);
  });
});

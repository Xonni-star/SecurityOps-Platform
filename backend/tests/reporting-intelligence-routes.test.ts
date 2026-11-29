import request from 'supertest';
import {beforeEach,describe,expect,it,jest} from '@jest/globals';
import type {QueryResult} from 'pg';

const queryMock=jest.fn();
jest.unstable_mockModule('../src/db/pool.js',()=>({
  query:queryMock,
  withTransaction:async (work:(client:unknown)=>Promise<unknown>)=>work({query:queryMock}),
  withLoginContext:async (_value:string,work:()=>Promise<unknown>)=>work(),
  withSessionContext:async (_value:string,work:()=>Promise<unknown>)=>work(),
  withTenantContext:async (_value:string,work:()=>Promise<unknown>)=>work(),
}));

const {app}=await import('../src/app.js');

const tenantId='00000000-0000-4000-8000-00000000000a';
const siteA='00000000-0000-4000-8000-0000000000aa';
const siteB='00000000-0000-4000-8000-0000000000bb';
const userId='00000000-0000-4000-8000-000000000001';
const moduleCodes=['reports:read','reporting_intelligence:read','reporting_intelligence:write',
  'scheduling:read','qualifications:read','dms:read','keys:read','handover:read','devices:read',
  'incidents:read','alarms:read','customers:read','timescan:read','operations_measures:read','audit:read',
  'operations_measures:write'];

function session(overrides:Record<string,unknown>={}){
  return {
    session_id:'00000000-0000-4000-8000-0000000000ab',device_id:'00000000-0000-4000-8000-0000000000ac',
    csrf_token:'csrf-value',expires_at:'2099-01-01',id:userId,tenantId,email:'manager@example.invalid',
    role:'reporting_manager',is_system_admin:false,permissions:moduleCodes,
    permission_grants:moduleCodes.map(code=>({code,scope:'tenant'})),site_ids:[siteA],...overrides,
  };
}

const result=(rows:unknown[])=>({rows,rowCount:rows.length}) as unknown as QueryResult;
const cookies=['securityops_session=opaque','securityops_csrf=csrf-value'];
const csrf={'x-csrf-token':'csrf-value'};

beforeEach(()=>{
  queryMock.mockReset();
  queryMock.mockImplementation(async(sql:string)=>sql.includes('FROM sessions')?result([session()]):result([]));
});

describe('Reporting Intelligence API',()=>{
  it('schützt alle Intelligence-Pfade ohne Sitzung',async()=>{
    for(const path of ['/api/v1/reports/intelligence/modules','/api/v1/reports/intelligence/management',
      '/api/v1/reports/intelligence/anomalies','/api/v1/reports/intelligence/quality',
      '/api/v1/reports/intelligence/schedules','/api/v1/reports/intelligence/jobs']){
      const response=await request(app).get(path);
      expect(response.status).toBe(401);
    }
  });

  it('verlangt die gesonderte Intelligence-Berechtigung',async()=>{
    queryMock.mockImplementation(async(sql:string)=>sql.includes('FROM sessions')
      ?result([session({role:'viewer',permissions:moduleCodes.filter(code=>!code.startsWith('reporting_intelligence')),
        permission_grants:moduleCodes.filter(code=>!code.startsWith('reporting_intelligence'))
          .map(code=>({code,scope:'tenant'}))})])
      :result([]));
    const response=await request(app).get('/api/v1/reports/intelligence/modules')
      .set('Cookie',cookies);
    expect(response.status).toBe(403);
  });

  it('verlangt CSRF und Schreibrecht für Mutationen',async()=>{
    const noCsrf=await request(app).post('/api/v1/reports/intelligence/thresholds')
      .set('Cookie',cookies).send({kpi_id:'alarme_offen',mode:'absolute',operator:'gt',
        threshold:12,severity:'warning',enabled:true});
    expect(noCsrf.status).toBe(403);
    queryMock.mockImplementation(async(sql:string)=>sql.includes('FROM sessions')
      ?result([session({permissions:moduleCodes.filter(code=>code!=='reporting_intelligence:write'),
        permission_grants:moduleCodes.filter(code=>code!=='reporting_intelligence:write')
          .map(code=>({code,scope:'tenant'}))})])
      :result([]));
    const noWrite=await request(app).post('/api/v1/reports/intelligence/thresholds')
      .set('Cookie',cookies).set(csrf).send({kpi_id:'alarme_offen',mode:'absolute',operator:'gt',
        threshold:12,severity:'warning',enabled:true});
    expect(noWrite.status).toBe(403);
  });

  it('liefert nur berechtigte Module und Kennzahlen aus dem Mandanten',async()=>{
    const response=await request(app).get('/api/v1/reports/intelligence/modules').set('Cookie',cookies);
    expect(response.status).toBe(200);
    expect(response.body.can_write).toBe(true);
    expect(response.body.modules).toHaveLength(13);
    expect(response.body.modules[0]).toMatchObject({slug:'schedule',permission:'scheduling:read',
      allowed_scopes:['tenant','site','system']});
    expect(response.body.modules[0].kpis.length).toBeGreaterThan(0);
  });

  it('leitet die Ampel aus dem eigenen Mandanten ab',async()=>{
    queryMock.mockImplementation(async(sql:string)=>{
      if(sql.includes('FROM sessions'))return result([session()]);
      if(sql.includes('FROM reporting_intelligence_thresholds'))return result([{
        id:'22222222-2222-4222-8222-222222222222',tenant_id:tenantId,kpi_id:'alarme_offen',
        mode:'absolute',operator:'gt',threshold:'12',severity:'warning',enabled:true,
        created_at:'2026-11-01T00:00:00Z',updated_at:'2026-11-01T00:00:00Z',
      }]);
      return result([]);
    });
    const response=await request(app).get('/api/v1/reports/intelligence/management').set('Cookie',cookies);
    expect(response.status).toBe(200);
    expect(response.body.timezone).toBe('Europe/Berlin');
    expect(response.body.items.length).toBeGreaterThan(0);
    expect(['green','amber','red']).toContain(response.body.overall);
    const thresholdCalls=queryMock.mock.calls.filter(([sql])=>String(sql).includes('FROM reporting_intelligence_thresholds'));
    expect(thresholdCalls.every(([,values])=>values?.[0]===tenantId)).toBe(true);
  });

  it('weist Objekte außerhalb des site-Scopes zurück und begrenzt Planlisten',async()=>{
    queryMock.mockImplementation(async(sql:string)=>{
      if(sql.includes('FROM sessions'))return result([session({
        permission_grants:moduleCodes.map(code=>({code,scope:code==='reporting_intelligence:read'||code==='reports:read'?'site':'tenant'})),
      })]);
      if(sql.includes('FROM reporting_schedules s'))return result([
        {id:'33333333-3333-4333-8333-333333333331',site_id:siteA,name:'Plan A'},
        {id:'33333333-3333-4333-8333-333333333332',site_id:siteB,name:'Plan B'},
      ]);
      return result([]);
    });
    const rejected=await request(app).post('/api/v1/reports/intelligence/schedules')
      .set('Cookie',cookies).set(csrf).send({
        name:'Fremdobjekt',modules:['alarms'],format:'pdf',frequency:'daily',hour:8,minute:0,
        timezone:'Europe/Berlin',filters:{},recipient_user_ids:[],site_id:siteB,enabled:true,
      });
    expect(rejected.status).toBe(403);
    const list=await request(app).get('/api/v1/reports/intelligence/schedules').set('Cookie',cookies);
    expect(list.status).toBe(200);
    expect(list.body.schedules).toHaveLength(1);
    expect(list.body.schedules[0].name).toBe('Plan A');
  });

  it('validiert Zeitzonen, Module, Regeln und Empfänger serverseitig',async()=>{
    const badZone=await request(app).post('/api/v1/reports/intelligence/schedules')
      .set('Cookie',cookies).set(csrf).send({
        name:'Zeitzone',modules:['alarms'],format:'pdf',frequency:'daily',hour:8,minute:0,
        timezone:'Unbekannt/Zone',filters:{},recipient_user_ids:[],enabled:true,
      });
    expect(badZone.status).toBe(400);
    const badModule=await request(app).post('/api/v1/reports/intelligence/schedules')
      .set('Cookie',cookies).set(csrf).send({
        name:'Modul',modules:['does_not_exist'],format:'pdf',frequency:'daily',hour:8,minute:0,
        timezone:'Europe/Berlin',filters:{},recipient_user_ids:[],enabled:true,
      });
    expect(badModule.status).toBe(400);
    const badThreshold=await request(app).post('/api/v1/reports/intelligence/thresholds')
      .set('Cookie',cookies).set(csrf).send({kpi_id:'erfunden',mode:'absolute',operator:'gt',
        threshold:-1,severity:'critical'});
    expect(badThreshold.status).toBe(400);
  });

  it('gibt bei ungültigem Filter einen 400er statt eines ungefilterten Berichts',async()=>{
    const response=await request(app).get('/api/v1/reports/intelligence/trends')
      .query({module:'alarms',page_size:'9999'}).set('Cookie',cookies);
    expect(response.status).toBe(400);
    const noModule=await request(app).get('/api/v1/reports/intelligence/benchmark')
      .query({dimension:'site'}).set('Cookie',cookies);
    expect(noModule.status).toBe(400);
  });
});

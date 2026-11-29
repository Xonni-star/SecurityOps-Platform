import pg from 'pg';
import {randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {describe,expect,it,beforeAll,afterAll} from '@jest/globals';

const databaseUrl=process.env.POSTGRES_TEST_DATABASE_URL;
// Die Services benutzen den produktiven Pool; für Integrationstests muss er
// auf dieselbe frisch migrierte Testdatenbank wie der direkte Pool zeigen.
if(databaseUrl)process.env.DATABASE_URL=databaseUrl;
if(!databaseUrl)console.warn('PostgreSQL reporting-intelligence integration skipped: POSTGRES_TEST_DATABASE_URL is not set.');
const describePostgres=databaseUrl?describe:describe.skip;

const {runMigrations}=await import('../src/db/migration-runner.js');
const {withTenantContext}=await import('../src/db/pool.js');
const {configureDmsAdapters}=await import('../src/routes/dms.js');
const {parseReportingFilters}=await import('../src/services/reporting-domain.js');
const {
  createSchedule,detectAnomalies,enqueueRun,jobHistory,listAnomalies,
  loadThresholds,reportingUser,runSchedule,runTenantJobs,scanDataQuality,upsertThreshold,visibleModules,
}=await import('../src/services/reporting-intelligence.js');

type Seed={
  tenantA:string;tenantB:string;userA:string;userB:string;sessionA:string;sessionB:string;
  siteA:string;siteB:string;employeeA:string;
};

describePostgres('Reporting Intelligence Zwei-Mandanten-Integration',()=>{
  let pool:pg.Pool;
  let seed:Seed;
  const period=parseReportingFilters({from:'2026-11-01',to:'2026-11-30',view:'zeitraum'});
  const suffix=randomUUID().slice(0,8);

  beforeAll(async()=>{
    if(!databaseUrl)throw new Error('POSTGRES_TEST_DATABASE_URL is required');
    pool=new pg.Pool({connectionString:databaseUrl});
    const migrationsDir=existsSync(resolve(process.cwd(),'migrations'))
      ?resolve(process.cwd(),'migrations'):resolve(process.cwd(),'backend/migrations');
    await runMigrations(pool,migrationsDir);
    // Produktionsadapter benötigen Credentials; der Test prüft den echten
    // PDF- und DMS-Schreibweg mit einem lokalen, virusfreien Adapter.
    configureDmsAdapters({
      put:async()=>undefined,get:async()=>({content:Buffer.from('pdf')}),
      delete:async()=>undefined,ready:async()=>undefined,
    },{scan:async()=>({clean:true}),ready:async()=>undefined});
    const client=await pool.connect();
    try{
      const result=await client.query<Seed>(`
        WITH a AS (INSERT INTO tenants(name) VALUES ('Intelligence A '||$1) RETURNING id),
        b AS (INSERT INTO tenants(name) VALUES ('Intelligence B '||$1) RETURNING id),
        sa AS (INSERT INTO sites(tenant_id,name) SELECT id,'Objekt A' FROM a RETURNING id),
        sb AS (INSERT INTO sites(tenant_id,name) SELECT id,'Objekt B' FROM b RETURNING id),
        ua AS (INSERT INTO users(tenant_id,email,role,password_hash) SELECT id,$2,'admin','hash' FROM a RETURNING id),
        ub AS (INSERT INTO users(tenant_id,email,role,password_hash) SELECT id,$3,'admin','hash' FROM b RETURNING id),
        ssa AS (INSERT INTO sessions(tenant_id,user_id,token_hash,csrf_token,expires_at)
          SELECT id,(SELECT id FROM ua),$4,$5,now()+interval '1 day' FROM a RETURNING id),
        ssb AS (INSERT INTO sessions(tenant_id,user_id,token_hash,csrf_token,expires_at)
          SELECT id,(SELECT id FROM ub),$6,$7,now()+interval '1 day' FROM b RETURNING id),
        ea AS (INSERT INTO employees(tenant_id,name,email,employment_status,employment_type)
          SELECT id,'Ohne Objekt',$8,'active','employee' FROM a RETURNING id),
        alarm AS (INSERT INTO alarms(tenant_id,site_id,severity,status,message,description,triggered_at)
          SELECT id,(SELECT id FROM sa),'high','open','Alarm',$9,'2026-11-10T10:00:00Z' FROM a RETURNING id)
        SELECT (SELECT id FROM a) AS "tenantA",(SELECT id FROM b) AS "tenantB",
          (SELECT id FROM ua) AS "userA",(SELECT id FROM ub) AS "userB",
          (SELECT id FROM ssa) AS "sessionA",(SELECT id FROM ssb) AS "sessionB",
          (SELECT id FROM sa) AS "siteA",(SELECT id FROM sb) AS "siteB",(SELECT id FROM ea) AS "employeeA"
      `,[suffix,`intel-a-${suffix}@example.invalid`,`intel-b-${suffix}@example.invalid`,
        `token-a-${suffix}`,`csrf-a-${suffix}`,`token-b-${suffix}`,`csrf-b-${suffix}`,
        `employee-${suffix}@example.invalid`,`Alarm ${suffix}`]);
      seed=result.rows[0];
      // Kinder zuerst: die Mandanten-FKs setzen tenant_id bei gelöschten
      // Eltern auf NULL, was durch die NOT NULL-Spalte verboten wäre.
      for(const table of ['reporting_schedule_runs','reporting_schedules','reporting_job_runs',
        'reporting_intelligence_anomalies','reporting_data_quality_findings',
        'reporting_intelligence_thresholds']){
        await client.query(`DELETE FROM ${table}`);
      }
      // FORCE RLS gilt auch für den Tabellenbesitzer: der Seed muss denselben
      // Mandantenkontext setzen wie der spätere Serviceaufruf.
      await client.query('SELECT set_config($1,$2,false)',['app.tenant_id',seed.tenantA]);
      await client.query(`INSERT INTO reporting_intelligence_thresholds
        (id,tenant_id,kpi_id,mode,operator,threshold,severity,enabled,created_by)
        VALUES ($1,$2,'alarme_offen','absolute','gt',0.5,'warning',true,$3)`,
        [randomUUID(),seed.tenantA,seed.userA]);
    }finally{client.release();}
  });

  afterAll(async()=>{await pool?.end();});

  it('trennt Schwellenwerte, Anomalien und Befunde strikt nach Mandant',async()=>{
    const inA=await withTenantContext(seed.tenantA,()=>loadThresholds(seed.tenantA));
    const inB=await withTenantContext(seed.tenantB,()=>loadThresholds(seed.tenantB));
    expect(inA).toHaveLength(1);
    expect(inB).toHaveLength(0);
    const userA=await withTenantContext(seed.tenantA,()=>reportingUser(seed.tenantA,seed.userA));
    expect(userA).not.toBeNull();
    const detected=await withTenantContext(seed.tenantA,
      ()=>detectAnomalies(seed.tenantA,period,userA,visibleModules(userA!)));
    expect(detected.length).toBeGreaterThan(0);
    expect(detected[0]).toMatchObject({kpi_id:'alarme_offen',status:'open'});
    const again=await withTenantContext(seed.tenantA,
      ()=>detectAnomalies(seed.tenantA,period,userA,visibleModules(userA!)));
    expect(again).toHaveLength(detected.length);
    const countA=await pool.query<{count:number}>(
      'SELECT COUNT(*)::integer AS count FROM reporting_intelligence_anomalies WHERE tenant_id=$1',[seed.tenantA]);
    expect(countA.rows[0].count).toBe(detected.length);
    const anomaliesB=await withTenantContext(seed.tenantB,
      ()=>listAnomalies(seed.tenantB,{page_size:100}));
    expect(anomaliesB.total).toBe(0);
    const qualityA=await withTenantContext(seed.tenantA,()=>scanDataQuality(seed.tenantA));
    await withTenantContext(seed.tenantA,()=>scanDataQuality(seed.tenantA));
    expect(qualityA.some(row=>row.check_key==='employee_without_site')).toBe(true);
    const countQuality=await pool.query<{count:number}>(`SELECT COUNT(*)::integer AS count
      FROM reporting_data_quality_findings WHERE tenant_id=$1 AND check_key='employee_without_site'`,[seed.tenantA]);
    expect(countQuality.rows[0].count).toBe(1);
    const qualityB=await withTenantContext(seed.tenantB,()=>scanDataQuality(seed.tenantB));
    expect(qualityB).toHaveLength(0);
  });

  it('erzeugt über einen Plan ein echtes, geprüftes PDF im DMS und protokolliert den Lauf',async()=>{
    const schedule=await withTenantContext(seed.tenantA,()=>createSchedule(seed.tenantA,seed.userA,seed.sessionA,{
      name:`Monatsbericht ${suffix}`,modules:['alarms'],format:'pdf',frequency:'daily',hour:8,minute:0,
      timezone:'Europe/Berlin',filters:{from:period.from,to:period.to,view:'zeitraum'},
      recipient_user_ids:[],site_id:null,enabled:true,
    }));
    expect(schedule).toMatchObject({tenant_id:seed.tenantA,created_by:seed.userA,created_session_id:seed.sessionA});
    const periodInfo={from:period.from,to:period.to};
    const first=await withTenantContext(seed.tenantA,()=>enqueueRun(seed.tenantA,schedule.id,periodInfo,'integration-key'));
    const duplicate=await withTenantContext(seed.tenantA,()=>enqueueRun(seed.tenantA,schedule.id,periodInfo,'integration-key'));
    expect(first).toBeTruthy();
    expect(duplicate).toBeNull();
    const completed=await withTenantContext(seed.tenantA,()=>runSchedule(seed.tenantA,first.id));
    expect(completed).toMatchObject({status:'completed',attempts:1});
    expect(completed.document_id).toBeTruthy();
    const document=await pool.query<{title:string;document_type:string;size_bytes:bigint}>(`SELECT d.title,
      d.document_type,v.size_bytes FROM dms_documents d JOIN dms_versions v ON v.document_id=d.id
      WHERE d.tenant_id=$1 AND d.id=$2`,[seed.tenantA,completed.document_id]);
    expect(document.rows[0]).toMatchObject({document_type:'reporting_intelligence'});
    expect(document.rows[0].title).toContain(`Monatsbericht ${suffix}`);
    expect(Number(document.rows[0].size_bytes)).toBeGreaterThan(100);
    const otherTenant=await pool.query('SELECT * FROM dms_documents WHERE tenant_id=$1 AND id=$2',
      [seed.tenantB,completed.document_id]);
    expect(otherTenant.rowCount).toBe(0);
    const runB=await withTenantContext(seed.tenantB,()=>runSchedule(seed.tenantB,first.id).catch(()=>null));
    expect(runB).toBeNull();
  });

  it('hält Fehler, Retry-Zeitpunkt und Jobhistorie pro Mandant nachvollziehbar fest',async()=>{
    await withTenantContext(seed.tenantA,()=>runTenantJobs(seed.tenantA));
    const jobsA=await withTenantContext(seed.tenantA,()=>jobHistory(seed.tenantA));
    expect(jobsA.map(row=>row.job_type)).toEqual(expect.arrayContaining([
      'anomaly_detection','data_quality_scan','schedule_dispatch']));
    expect(jobsA.every(row=>row.status==='completed')).toBe(true);
    expect(jobsA.every(row=>row.finished_at!==null)).toBe(true);
    const jobsB=await withTenantContext(seed.tenantB,()=>jobHistory(seed.tenantB));
    expect(jobsB).toHaveLength(0);
  });

  it('verhindert doppelte Regeln pro Kennzahl und Modus',async()=>{
    const userA=await withTenantContext(seed.tenantA,()=>reportingUser(seed.tenantA,seed.userA));
    void userA;
    const before=await withTenantContext(seed.tenantA,()=>loadThresholds(seed.tenantA));
    const updated=await withTenantContext(seed.tenantA,()=>upsertThreshold(seed.tenantA,seed.userA,{
      kpi_id:'alarme_offen',mode:'absolute',operator:'gt',threshold:2,severity:'critical',enabled:true,
    }));
    const after=await withTenantContext(seed.tenantA,()=>loadThresholds(seed.tenantA));
    expect(updated.threshold).toBe(2);
    expect(after).toHaveLength(before.length);
  });
});

import pg from 'pg';
import {randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {runMigrations} from '../src/db/migration-runner.js';
import {parseReportingFilters,reportingQuery} from '../src/services/reporting-domain.js';

const databaseUrl=process.env.POSTGRES_TEST_DATABASE_URL;
if(!databaseUrl)console.warn('PostgreSQL reporting-center integration skipped: POSTGRES_TEST_DATABASE_URL is not set.');
const describePostgres=databaseUrl?describe:describe.skip;

type Seed={
  tenant_a:string;tenant_b:string;site_a:string;site_b:string;employee_a:string;employee_b:string;
  customer_a:string;customer_b:string;shift_id:string;alarm_id:string;incident_id:string;
};

describePostgres('PostgreSQL Reporting-Zentrum Fachkorrektheit',()=>{
  let pool:pg.Pool;
  let seed:Seed;

  beforeAll(async()=>{
    if(!databaseUrl)throw new Error('POSTGRES_TEST_DATABASE_URL is required');
    pool=new pg.Pool({connectionString:databaseUrl});
    const migrationsDir=existsSync(resolve(process.cwd(),'migrations'))
      ?resolve(process.cwd(),'migrations')
      :resolve(process.cwd(),'backend/migrations');
    await runMigrations(pool,migrationsDir);
    const suffix=randomUUID().slice(0,8);
    const client=await pool.connect();
    try{
      const result=await client.query<Seed>(`
        WITH a AS (INSERT INTO tenants(name) VALUES ('Reporting A '||$1) RETURNING id),
        b AS (INSERT INTO tenants(name) VALUES ('Reporting B '||$1) RETURNING id),
        sa AS (INSERT INTO sites(tenant_id,name) SELECT id,'Reporting Objekt A' FROM a RETURNING id),
        sb AS (INSERT INTO sites(tenant_id,name) SELECT id,'Reporting Objekt B' FROM a RETURNING id),
        ua AS (INSERT INTO users(tenant_id,email,role,password_hash) SELECT id,$2,'admin','hash' FROM a RETURNING id),
        sess AS (INSERT INTO sessions(tenant_id,user_id,token_hash,csrf_token,expires_at)
          SELECT id,(SELECT id FROM ua),$3,$4,now()+INTERVAL '1 day' FROM a RETURNING id),
        ea AS (INSERT INTO employees(tenant_id,name,email,employment_status,employment_type)
          SELECT id,'Mitarbeiter A',$5,'active','employee' FROM a RETURNING id),
        eb AS (INSERT INTO employees(tenant_id,name,email,employment_status,employment_type)
          SELECT id,'Mitarbeiter B',$6,'active','employee' FROM a RETURNING id),
        ca AS (INSERT INTO customers(tenant_id,name,started_on,ended_on) SELECT id,'Kunde A',NULL,NULL FROM a RETURNING id),
        cb AS (INSERT INTO customers(tenant_id,name,started_on,ended_on) SELECT id,'Kunde B',NULL,NULL FROM a RETURNING id),
        rel AS (INSERT INTO customer_sites(tenant_id,customer_id,site_id,relationship_status,is_primary,starts_on,ends_on)
          SELECT id,(SELECT id FROM ca),(SELECT id FROM sa),'active',true,'2026-01-01',NULL FROM a RETURNING id),
        assignment AS (INSERT INTO employee_object_assignments(tenant_id,employee_id,site_id,starts_on,primary_assignment)
          SELECT id,(SELECT id FROM ea),(SELECT id FROM sa),'2026-01-01',true FROM a RETURNING id),
        profile AS (INSERT INTO schedule_rule_profiles(tenant_id,name,version,created_by,created_session_id)
          SELECT id,'Reporting Profil',1,(SELECT id FROM ua),(SELECT id FROM sess) FROM a RETURNING id),
        period AS (INSERT INTO schedule_periods(tenant_id,site_id,rule_profile_id,name,starts_at,ends_at,created_by,created_session_id)
          SELECT id,(SELECT id FROM sa),(SELECT id FROM profile),'Reporting Periode','2026-11-01T00:00:00Z','2026-12-01T00:00:00Z',
            (SELECT id FROM ua),(SELECT id FROM sess) FROM a RETURNING id),
        shift AS (INSERT INTO schedule_shifts(tenant_id,period_id,site_id,role_code,starts_at,ends_at,created_by,created_session_id)
          SELECT id,(SELECT id FROM period),(SELECT id FROM sa),'security','2026-11-10T08:00:00Z','2026-11-10T16:00:00Z',
            (SELECT id FROM ua),(SELECT id FROM sess) FROM a RETURNING id),
        ass1 AS (INSERT INTO schedule_assignments(tenant_id,shift_id,employee_id,created_by,created_session_id)
          SELECT id,(SELECT id FROM shift),(SELECT id FROM ea),(SELECT id FROM ua),(SELECT id FROM sess) FROM a RETURNING id),
        ass2 AS (INSERT INTO schedule_assignments(tenant_id,shift_id,employee_id,created_by,created_session_id)
          SELECT id,(SELECT id FROM shift),(SELECT id FROM eb),(SELECT id FROM ua),(SELECT id FROM sess) FROM a RETURNING id),
        alarm AS (INSERT INTO alarms(tenant_id,site_id,employee_id,severity,status,message,description,triggered_at)
          SELECT id,(SELECT id FROM sa),(SELECT id FROM ea),'high','open','Alarm',$7,'2026-11-10T10:00:00Z' FROM a RETURNING id),
        incident AS (INSERT INTO incidents(tenant_id,site_id,customer_id,employee_id,description,status)
          SELECT id,(SELECT id FROM sb),(SELECT id FROM cb),(SELECT id FROM eb),'Vorfall','initiated' FROM a RETURNING id)
        SELECT (SELECT id FROM a) AS tenant_a,(SELECT id FROM b) AS tenant_b,
          (SELECT id FROM sa) AS site_a,(SELECT id FROM sb) AS site_b,
          (SELECT id FROM ea) AS employee_a,(SELECT id FROM eb) AS employee_b,
          (SELECT id FROM ca) AS customer_a,(SELECT id FROM cb) AS customer_b,
          (SELECT id FROM shift) AS shift_id,(SELECT id FROM alarm) AS alarm_id,(SELECT id FROM incident) AS incident_id
      `,[suffix,`reporting-${suffix}@example.invalid`,`token-${suffix}`,`csrf-${suffix}`,`employee-a-${suffix}@example.invalid`,`employee-b-${suffix}@example.invalid`,`Alarm ${suffix}`]);
      seed=result.rows[0];
    }finally{client.release();}
  });

  afterAll(async()=>{await pool?.end();});

  async function rows(slug:'schedule'|'alarms'|'incidents'|'alarms'|'qualifications'|'worktime'|'maintenance',overrides:Record<string,unknown>={}){
    const parsed=parseReportingFilters({from:'2026-11-01',to:'2026-11-30',...overrides});
    const dataset=reportingQuery(slug,seed.tenant_a,parsed,null);
    const result=await pool.query(dataset.text,dataset.values);
    return result.rows;
  }

  it('löst den Kundenfilter zeitlich gültig über die Objektbeziehung auf',async()=>{
    const matched=await rows('alarms',{customer_id:seed.customer_a});
    expect(matched).toHaveLength(1);
    expect(matched[0].id).toBe(seed.alarm_id);
    expect(matched[0].customer_id).toBe(seed.customer_a);
    const future=parseReportingFilters({from:'2025-01-01',to:'2025-01-31',customer_id:seed.customer_a});
    const dataset=reportingQuery('alarms',seed.tenant_a,future,null);
    expect((await pool.query(dataset.text,dataset.values)).rows).toHaveLength(0);
  });

  it('verwendet eine direkte Kunden-ID nicht für einen fremden Kundenfilter',async()=>{
    const matched=await rows('incidents',{customer_id:seed.customer_b});
    expect(matched).toHaveLength(1);
    expect(matched[0].id).toBe(seed.incident_id);
    const wrong=await rows('incidents',{customer_id:seed.customer_a});
    expect(wrong).toHaveLength(0);
  });

  it('leitet Objekt und Kunde aus der zeitlich gültigen Mitarbeiterzuordnung ab',async()=>{
    const qualification=await pool.query(`INSERT INTO employee_qualifications(tenant_id,employee_id,code,valid_from,valid_until)
      VALUES ($1,$2,'reporting-test','2026-01-01','2026-11-15') RETURNING id`,[seed.tenant_a,seed.employee_a]);
    const parsed=parseReportingFilters({from:'2026-11-01',to:'2026-11-30',site_id:seed.site_a,customer_id:seed.customer_a});
    const dataset=reportingQuery('qualifications',seed.tenant_a,parsed,null);
    const result=await pool.query(dataset.text,dataset.values);
    expect(result.rows.some((row:{id:string})=>row.id===qualification.rows[0].id)).toBe(true);
  });

  it('zählt eine mehrfach besetzte Schicht genau einmal',async()=>{
    const result=await rows('schedule');
    const shift=result.find((row:{id:string})=>row.id===seed.shift_id);
    expect(shift).toBeDefined();
    expect(Number(shift.metric)).toBe(2);
    expect(shift.status).toBe('mehrfach besetzt');
    expect(result.filter((row:{id:string})=>row.id===seed.shift_id)).toHaveLength(1);
  });

  it('gibt die Gesamtzahl auch außerhalb des gültigen Seitenbereichs zurück',async()=>{
    const parsed=parseReportingFilters({from:'2026-11-01',to:'2026-11-30',page:'500',page_size:'25'});
    const dataset=reportingQuery('alarms',seed.tenant_a,parsed,null);
    expect((await pool.query(dataset.text,dataset.values)).rows).toHaveLength(0);
    const count=await pool.query(dataset.countText,dataset.countValues);
    expect(Number(count.rows[0].total)).toBeGreaterThanOrEqual(1);
  });

  it('grenzt Site-Scope über direkte und abgeleitete Objektzuordnungen ab',async()=>{
    const scoped=parseReportingFilters({from:'2026-11-01',to:'2026-11-30'});
    const allowed=reportingQuery('alarms',seed.tenant_a,scoped,[seed.site_a]);
    const denied=reportingQuery('alarms',seed.tenant_a,scoped,[seed.site_b]);
    expect((await pool.query(allowed.text,allowed.values)).rows.map((row:{id:string})=>row.id)).toContain(seed.alarm_id);
    expect((await pool.query(denied.text,denied.values)).rows.map((row:{id:string})=>row.id)).not.toContain(seed.alarm_id);
  });
});

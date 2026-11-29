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
  const facts:Record<string,string>={};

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
      const user=await client.query<{id:string}>('SELECT id FROM users WHERE tenant_id=$1 LIMIT 1',[seed.tenant_a]);
      const userId=user.rows[0].id;
      const catalog=await client.query<{id:string}>(`INSERT INTO qualification_catalog
        (tenant_id,code,name,active,required_document_type) VALUES ($1,$2,$3,true,'Nachweis') RETURNING id`,
        [seed.tenant_a,`reporting-nachweis-${suffix}`,'Reporting Nachweisqualifikation']);
      facts.catalogId=catalog.rows[0].id;
      const qualificationCodes=[
        ['plus30','2026-12-30',null,null],
        ['plus14','2026-12-14',null,null],
        ['morgen','2026-12-01',null,null],
        ['heute','2026-11-30',null,null],
        ['gestern','2026-11-29',null,null],
        ['minus90','2026-09-01',null,null],
        ['ohneDatum',null,null,null],
        ['widerrufen','2026-12-20','revoked',null],
        ['nochNichtGueltig','2026-12-20','valid','2026-12-01'],
        ['nachweisFehlt','2026-12-10','valid','2026-01-01'],
      ] as const;
      for(const [name,validUntil,status,validFrom] of qualificationCodes){
        const inserted=await client.query<{id:string}>(`INSERT INTO employee_qualifications
          (tenant_id,employee_id,code,valid_from,valid_until,status,catalog_id)
          VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,[
          seed.tenant_a,seed.employee_a,`reporting-${name}-${suffix}`,validFrom??'2026-01-01',
          validUntil,status??'valid',name==='nachweisFehlt'?facts.catalogId:null,
        ]);
        facts[name]=inserted.rows[0].id;
      }
      for(const [name,validUntil] of [
        ['plus30','2026-12-30'],['plus14','2026-12-14'],['morgen','2026-12-01'],
        ['heute','2026-11-30'],['gestern','2026-11-29'],['minus90','2026-09-01'],['ohneDatum',null],
      ] as const){
        const inserted=await client.query<{id:string}>(`INSERT INTO dms_documents
          (tenant_id,title,created_by,created_session_id,valid_from,valid_until)
          VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,[
          seed.tenant_a,`Frist ${name} ${suffix}`,userId,
          (await client.query<{id:string}>('SELECT id FROM sessions WHERE tenant_id=$1 LIMIT 1',[seed.tenant_a])).rows[0].id,
          '2026-01-01',validUntil,
        ]);
        facts[`frist-${name}`]=inserted.rows[0].id;
      }
      const sessionId=(await client.query<{id:string}>('SELECT id FROM sessions WHERE tenant_id=$1 LIMIT 1',[seed.tenant_a])).rows[0].id;
      const keySpecs=[
        ['ueberfaelligBerlin','issued','2026-11-30T22:30:00Z',null,null],
        ['faelligNaechsterTag','issued','2026-11-30T23:30:00Z',null,null],
        ['ohneHalter','issued',null,null,null],
        ['mitHalter','issued',null,seed.employee_a,null],
        ['defektRueckabe','available',null,null,null],
        ['defektInventur','available',null,null,null],
        ['defektUeberschrieben','available',null,null,null],
        ['defektLeereInventur','available',null,null,null],
        ['vermisstMeldung','available',null,null,null],
        ['vermisstInventur','available',null,null,null],
        ['blockiert','blocked',null,null,null],
        ['deaktiviert','deactivated',null,null,null],
        ['verfuegbar','available',null,null,seed.employee_a],
      ] as const;
      for(const [name,status,dueAt,holderEmployeeId,responsibleEmployeeId] of keySpecs){
        const inserted=await client.query<{id:string}>(`INSERT INTO keys
          (tenant_id,site_id,key_code,label,status,due_at,holder_employee_id,responsible_employee_id,created_by,created_session_id)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,[
          seed.tenant_a,seed.site_a,`reporting-${name}-${suffix}`,`reporting-${name}-${suffix}`,
          status,dueAt,holderEmployeeId,responsibleEmployeeId,userId,sessionId,
        ]);
        facts[`key-${name}`]=inserted.rows[0].id;
      }
      for(const [name,condition,createdAt] of [
        ['defektRueckabe','nonfunctional','2026-11-10T10:00:00Z'],
        ['defektInventur','good','2026-11-10T10:00:00Z'],
        ['defektUeberschrieben','good','2026-11-20T10:00:00Z'],
        ['defektLeereInventur','nonfunctional','2026-11-10T10:00:00Z'],
      ] as const){
        await client.query(`INSERT INTO key_receipts(tenant_id,key_id,kind,condition,actor_user_id,created_at)
          VALUES ($1,$2,'return',$3,$4,$5)`,[seed.tenant_a,facts[`key-${name}`],condition,userId,createdAt]);
      }
      await client.query(`INSERT INTO key_loss_reports(tenant_id,key_id,lost_at,reported_at,reporter_name,created_by)
        VALUES ($1,$2,'2026-11-20T10:00:00Z','2026-11-20T11:00:00Z','Pruefer',$3)`,
        [seed.tenant_a,facts['key-vermisstMeldung'],userId]);
      const oldCheck=await client.query<{id:string}>(`INSERT INTO key_inventory_checks(tenant_id,site_id,checked_at,checker_name,created_by)
        VALUES ($1,$2,'2026-11-10T10:00:00Z','Pruefer',$3) RETURNING id`,[seed.tenant_a,seed.site_a,userId]);
      await client.query(`INSERT INTO key_inventory_check_items
        (tenant_id,check_id,key_id,expected_present,found,actual_condition)
        VALUES ($1,$2,$3,true,true,'nonfunctional')`,[seed.tenant_a,oldCheck.rows[0].id,facts['key-defektUeberschrieben']]);
      const currentCheck=await client.query<{id:string}>(`INSERT INTO key_inventory_checks(tenant_id,site_id,checked_at,checker_name,created_by)
        VALUES ($1,$2,'2026-11-20T10:00:00Z','Pruefer',$3) RETURNING id`,[seed.tenant_a,seed.site_a,userId]);
      for(const [name,expected,found,condition] of [
        ['defektInventur',true,true,'nonfunctional'],
        ['vermisstInventur',true,false,null],
        ['defektLeereInventur',true,true,null],
      ] as const){
        await client.query(`INSERT INTO key_inventory_check_items
          (tenant_id,check_id,key_id,expected_present,found,actual_condition)
          VALUES ($1,$2,$3,$4,$5,$6)`,[seed.tenant_a,currentCheck.rows[0].id,facts[`key-${name}`],expected,found,condition]);
      }
    }finally{client.release();}
  });

  afterAll(async()=>{await pool?.end();});

  async function rows(slug:'schedule'|'alarms'|'incidents'|'alarms'|'qualifications'|'worktime'|'maintenance',overrides:Record<string,unknown>={}){
    const parsed=parseReportingFilters({from:'2026-11-01',to:'2026-11-30',...overrides});
    const dataset=reportingQuery(slug,seed.tenant_a,parsed,null);
    const result=await pool.query(dataset.text,dataset.values);
    return result.rows;
  }

  async function stichtag(slug:'qualifications'|'retention'|'keys',asOf:string,period:Record<string,string>={},extra:Record<string,unknown>={}){
    const parsed=parseReportingFilters({...extra,from:period.from??'2020-01-01',to:period.to??'2020-01-31',
      view:'stichtag',as_of:asOf,page_size:'500'});
    const dataset=reportingQuery(slug,seed.tenant_a,parsed,null);
    return (await pool.query(dataset.text,dataset.values)).rows;
  }

  function byId(result:unknown[],id:string):Record<string,any>|undefined{
    return result.find(row=>(row as Record<string,unknown>).id===id) as Record<string,any>|undefined;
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

  it('bewertet Qualifikationsfristen am Stichtag unabhängig vom Berichtszeitraum',async()=>{
    const current=await stichtag('qualifications','2026-11-30');
    const historical=await stichtag('qualifications','2026-11-30',{from:'2019-01-01',to:'2019-01-31'});
    const expected:Record<string,string>={
      plus30:'bald faellig',plus14:'bald faellig',morgen:'bald faellig',heute:'bald faellig',
      gestern:'abgelaufen',minus90:'abgelaufen',ohneDatum:'ungueltig',
      widerrufen:'widerrufen',nochNichtGueltig:'noch_nicht_gueltig',nachweisFehlt:'nachweis_fehlt',
    };
    for(const [name,status] of Object.entries(expected)){
      expect(byId(current,facts[name])?.status).toBe(status);
      expect(byId(historical,facts[name])?.status).toBe(status);
    }
    expect(byId(current,facts.plus30)?.metric).toBe(30);
    expect(byId(current,facts.plus14)?.metric).toBe(14);
    expect(byId(current,facts.morgen)?.metric).toBe(1);
    expect(byId(current,facts.heute)?.metric).toBe(0);
    for(const name of ['gestern','minus90','ohneDatum','widerrufen','nochNichtGueltig','nachweisFehlt']){
      expect(byId(current,facts[name])?.metric).toBeNull();
    }
    const periodOnly=parseReportingFilters({from:'2020-01-01',to:'2020-01-31'});
    const dataset=reportingQuery('qualifications',seed.tenant_a,periodOnly,null);
    const seededIds=new Set(Object.values(facts));
    expect((await pool.query(dataset.text,dataset.values)).rows.filter(row=>seededIds.has(row.id))).toHaveLength(0);
  });

  it('lässt Tages- und Wochen-Drilldowns die Stichtagsbewertung unberührt',async()=>{
    const current=await stichtag('qualifications','2026-11-30',{}, {tag:'2020-01-15',woche:'2020-I03'});
    expect(byId(current,facts.plus30)?.status).toBe('bald faellig');
    expect(byId(current,facts.gestern)?.status).toBe('abgelaufen');
    expect(byId(current,facts.ohneDatum)?.status).toBe('ungueltig');
    expect(byId(current,facts.plus30)?.metric).toBe(30);
  });

  it('bewertet Dokumentenfristen mit derselben 30-Tage-Schwelle',async()=>{
    const current=await stichtag('retention','2026-11-30');
    expect(byId(current,facts['frist-plus30'])?.status).toBe('bald faellig');
    expect(byId(current,facts['frist-plus14'])?.status).toBe('bald faellig');
    expect(byId(current,facts['frist-morgen'])?.status).toBe('bald faellig');
    expect(byId(current,facts['frist-heute'])?.status).toBe('bald faellig');
    expect(byId(current,facts['frist-gestern'])?.status).toBe('ueberfaellig');
    expect(byId(current,facts['frist-minus90'])?.status).toBe('ueberfaellig');
    expect(byId(current,facts['frist-ohneDatum'])).toBeUndefined();
  });

  it('bildet den echten Schlüsselbestand mit Zustand, Halter und Verlust ab',async()=>{
    const current=await stichtag('keys','2026-11-30');
    const status=(name:string)=>byId(current,facts[`key-${name}`])?.status;
    const flag=(name:string,key:string)=>byId(current,facts[`key-${name}`])?.[key];
    expect(status('ueberfaelligBerlin')).toBe('overdue');
    expect(status('faelligNaechsterTag')).toBe('issued');
    expect(status('ohneHalter')).toBe('issued');
    expect(flag('ohneHalter','flag_ohne_halter')).toBe(true);
    expect(flag('mitHalter','flag_ohne_halter')).toBe(false);
    expect(byId(current,facts['key-mitHalter'])?.employee_id).toBe(seed.employee_a);
    expect(flag('defektRueckabe','flag_defekt')).toBe(true);
    expect(flag('defektInventur','flag_defekt')).toBe(true);
    expect(flag('defektUeberschrieben','flag_defekt')).toBe(false);
    expect(flag('defektLeereInventur','flag_defekt')).toBe(false);
    expect(flag('verfuegbar','flag_defekt')).toBe(false);
    expect(flag('vermisstMeldung','flag_vermisst')).toBe(true);
    expect(flag('vermisstInventur','flag_vermisst')).toBe(true);
    expect(flag('verfuegbar','flag_vermisst')).toBe(false);
    expect(status('blockiert')).toBe('blocked');
    expect(status('deaktiviert')).toBe('deactivated');
    expect(status('verfuegbar')).toBe('available');
    expect(byId(current,facts['key-verfuegbar'])?.employee_ids).toContain(seed.employee_a);
  });
});

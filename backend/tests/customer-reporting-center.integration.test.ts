import pg from 'pg';
import {randomUUID} from 'node:crypto';
import {beforeAll,afterAll,describe,expect,it} from '@jest/globals';

const databaseUrl=process.env.POSTGRES_TEST_DATABASE_URL;
if(!databaseUrl)console.warn('PostgreSQL P5 reporting center integration skipped: POSTGRES_TEST_DATABASE_URL is not set.');
if(databaseUrl&&!process.env.DATABASE_URL)process.env.DATABASE_URL=databaseUrl;
const describePostgres=databaseUrl?describe:describe.skip;

/**
 * Reale Datenbankprüfung der P5-Migration 083/084: Mandantentrennung der
 * neuen Tabellen, Idempotenz, Freigabepflicht für Auto-Versand, gültige
 * Statuswerte und getrennte Rechte.
 */
describePostgres('Reporting Center P5 – Datenbankgarantien',()=>{
  let client:pg.Client;
  let tenantA:string;
  let tenantB:string;
  let userA:string;
  let customerA:string;
  let siteA:string;
  let templateA:string;
  let scheduleA:string;
  let releaseA:string;
  const roleName=`p5_report_center_${randomUUID().replaceAll('-','')}`;

  const asTenant=async(tenantId:string)=>{
    await client.query('SELECT set_config($1,$2,false)',['app.tenant_id',tenantId]);
  };

  beforeAll(async()=>{
    client=new pg.Client({connectionString:databaseUrl});
    await client.connect();
    const seed=await client.query<{a:string;b:string}>(
      `WITH a AS (INSERT INTO tenants(name) VALUES ('P5 Reporting A') RETURNING id),
       b AS (INSERT INTO tenants(name) VALUES ('P5 Reporting B') RETURNING id)
       SELECT a.id AS a,b.id AS b FROM a,b`);
    tenantA=seed.rows[0].a;
    tenantB=seed.rows[0].b;
    await asTenant(tenantA);
    const seeded=await client.query<{user_id:string;customer_id:string;site_id:string}>(
      `WITH u AS (INSERT INTO users(tenant_id,email,password_hash,role)
         VALUES ($1,$2,'integration-hash','reporting_manager') RETURNING id),
       c AS (INSERT INTO customers(tenant_id,name,customer_status)
         VALUES ($1,'P5 Kunde','active') RETURNING id),
       s AS (INSERT INTO sites(tenant_id,name) VALUES ($1,'P5 Objekt') RETURNING id)
       SELECT u.id AS user_id,c.id AS customer_id,s.id AS site_id FROM u,c,s`,
      [tenantA,`p5-reporting-${randomUUID()}@example.invalid`]);
    ({user_id:userA,customer_id:customerA,site_id:siteA}=seeded.rows[0]);
    await client.query(`CREATE ROLE ${roleName} NOLOGIN NOSUPERUSER NOBYPASSRLS`);
    await client.query(`GRANT USAGE ON SCHEMA public TO ${roleName}`);
    await client.query(`GRANT SELECT,INSERT,UPDATE,DELETE ON
      customer_report_templates,customer_report_schedules,customer_report_schedule_runs,
      customer_report_deliveries,customer_report_releases,customer_report_status_history,
      customers,users,tenants,sites,permissions,role_permissions TO ${roleName}`);
    await client.query(`SET ROLE ${roleName}`);
  });

  afterAll(async()=>{
    if(!client)return;
    try{
      await client.query('RESET ROLE');
      await client.query('DELETE FROM tenants WHERE id IN ($1,$2)',[tenantA,tenantB]);
      await client.query(`DROP OWNED BY ${roleName}`);
      await client.query(`DROP ROLE IF EXISTS ${roleName}`);
    }finally{
      await client.end();
    }
  });

  it('legt Vorlagen mit Mandanten-RLS an und schirmt sie ab',async()=>{
    await asTenant(tenantA);
    templateA=(await client.query<{id:string}>(
      `INSERT INTO customer_report_templates(tenant_id,customer_id,name,report_type,created_by,sections)
       VALUES($1,$2,'Monatsbericht Nord','monthly',$3,'["summary","site"]'::jsonb) RETURNING id`,
      [tenantA,customerA,userA])).rows[0].id;
    expect((await client.query('SELECT id FROM customer_report_templates')).rows).toHaveLength(1);
    await asTenant(tenantB);
    expect((await client.query('SELECT id FROM customer_report_templates')).rows).toHaveLength(0);
    await expect(client.query(
      `INSERT INTO customer_report_templates(tenant_id,customer_id,name,report_type,created_by)
       VALUES($1,$2,'Fremd','daily',$3)`,[tenantB,customerA,userA]))
      .rejects.toMatchObject({code:'23503'});
  });

  it('verhindert doppelte aktive Vorlagennamen und doppelte Standards',async()=>{
    await asTenant(tenantA);
    await expect(client.query(
      `INSERT INTO customer_report_templates(tenant_id,customer_id,name,report_type,created_by)
       VALUES($1,$2,'monatsbericht nord','weekly',$3)`,[tenantA,customerA,userA]))
      .rejects.toMatchObject({code:'23505'});
    await client.query(`UPDATE customer_report_templates SET is_default=true WHERE tenant_id=$1 AND id=$2`,
      [tenantA,templateA]);
    await expect(client.query(
      `INSERT INTO customer_report_templates(tenant_id,customer_id,name,report_type,is_default,created_by)
       VALUES($1,$2,'Zweiter Standard','monthly',true,$3)`,[tenantA,customerA,userA]))
      .rejects.toMatchObject({code:'23505'});
  });

  it('erzwingt die Freigabepflicht für automatischen Versand',async()=>{
    await asTenant(tenantA);
    await expect(client.query(
      `INSERT INTO customer_report_schedules
        (tenant_id,name,customer_id,report_type,title_template,frequency,hour,minute,
         requires_approval,auto_send,created_by)
       VALUES($1,'Auto ohne Freigabe',$2,'monthly','Monat {zeitraum}','monthly',8,0,false,true,$3)`,
      [tenantA,customerA,userA])).rejects.toMatchObject({code:'23514'});
  });

  it('nutzt den korrigierten Standard-Zeitraum und akzeptiert gültige Zeitpläne',async()=>{
    await asTenant(tenantA);
    const created=await client.query<{id:string;period_mode:string;auto_send:boolean}>(
      `INSERT INTO customer_report_schedules
        (tenant_id,name,customer_id,site_id,report_type,template_id,title_template,frequency,hour,minute,
         requires_approval,auto_send,delivery_channel,created_by,next_run_at)
       VALUES($1,'Monatsbericht automatisch',$2,$3,'monthly',$4,'Monat {zeitraum}','monthly',8,0,
         true,true,'portal',$5,now()) RETURNING id,period_mode,auto_send`,
      [tenantA,customerA,siteA,templateA,userA]);
    scheduleA=created.rows[0].id;
    expect(created.rows[0].period_mode).toBe('previous_day');
    expect(created.rows[0].auto_send).toBe(true);
  });

  it('hält Läufe über den Idempotenzschlüssel eindeutig',async()=>{
    await asTenant(tenantA);
    await client.query(
      `INSERT INTO customer_report_schedule_runs(tenant_id,schedule_id,idempotency_key,period_from,period_to)
       VALUES($1,$2,$3,'2026-11-01','2026-11-30')`,[tenantA,scheduleA,`${scheduleA}:2026-11-01:2026-11-30`]);
    await expect(client.query(
      `INSERT INTO customer_report_schedule_runs(tenant_id,schedule_id,idempotency_key,period_from,period_to)
       VALUES($1,$2,$3,'2026-11-01','2026-11-30')`,[tenantA,scheduleA,`${scheduleA}:2026-11-01:2026-11-30`]))
      .rejects.toMatchObject({code:'23505'});
  });

  it('akzeptiert sent/archived als Berichts- und Historienstatus',async()=>{
    await asTenant(tenantA);
    releaseA=(await client.query<{id:string}>(
      `INSERT INTO customer_report_releases(tenant_id,customer_id,title,kind,status,report_type,
         filters,allowed_site_ids,rows,row_count,fingerprint,fingerprint_version,export_version,
         snapshot_at,data_version,created_by,previewed_at,report_number,version_no)
       VALUES($1,$2,'Archivbericht','combined','sent','daily','{"from":"2026-11-01","to":"2026-11-30"}',
         $3::uuid[],'[]'::jsonb,0,$4,2,2,now(),'2026-11-30',$5,now(),'KB-20261130-A-001',1)
       RETURNING id`,[tenantA,customerA,[siteA],'c'.repeat(64),userA])).rows[0].id;
    await client.query(`UPDATE customer_report_releases SET status='archived',archived_at=now()
      WHERE tenant_id=$1 AND id=$2`,[tenantA,releaseA]);
    await client.query(
      `INSERT INTO customer_report_status_history(tenant_id,release_id,version,to_status,actor_id,fingerprint)
       VALUES($1,$2,1,'sent',$3,$4)`,[tenantA,releaseA,userA,'c'.repeat(64)]);
    expect((await client.query('SELECT status FROM customer_report_releases WHERE id=$1',[releaseA])).rows[0].status)
      .toBe('archived');
  });

  it('prüft Kanal und Status der Versandhistorie',async()=>{
    await asTenant(tenantA);
    const delivery=await client.query<{id:string;status:string}>(
      `INSERT INTO customer_report_deliveries(tenant_id,release_id,channel,recipient,status,requested_by)
       VALUES($1,$2,'portal',null,'sent',$3) RETURNING id,status`,[tenantA,releaseA,userA]);
    expect(delivery.rows[0].status).toBe('sent');
    await expect(client.query(
      `INSERT INTO customer_report_deliveries(tenant_id,release_id,channel,status)
       VALUES($1,$2,'fax','sent')`,[tenantA,releaseA]))
      .rejects.toMatchObject({code:'23514'});
  });

  it('vergibt die neuen P5-Rechte getrennt von Operator und Viewer',async()=>{
    await asTenant(tenantA);
    const admin=await client.query<{key:string}>(
      `SELECT p.key FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id
       WHERE rp.role='admin' AND p.key LIKE 'customer_reports:%' ORDER BY p.key`);
    expect(admin.rows.map(row=>row.key)).toEqual(expect.arrayContaining([
      'customer_reports:templates','customer_reports:send','customer_reports:archive',
      'customer_reports:automate','customer_reports:delivery',
    ]));
    for(const role of ['operator','viewer']){
      const rows=await client.query<{key:string}>(
        `SELECT p.key FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id
         WHERE rp.role=$1 AND p.key IN ('customer_reports:send','customer_reports:archive',
           'customer_reports:automate','customer_reports:delivery','customer_reports:templates')`,[role]);
      expect(rows.rows).toHaveLength(0);
    }
  });
});

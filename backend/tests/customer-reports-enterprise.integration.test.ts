import pg from 'pg';
import {randomUUID} from 'node:crypto';
import {beforeAll,afterAll,describe,expect,it} from '@jest/globals';

const databaseUrl=process.env.POSTGRES_TEST_DATABASE_URL;
if(!databaseUrl)console.warn('PostgreSQL customer report integration skipped: POSTGRES_TEST_DATABASE_URL is not set.');
if(databaseUrl&&!process.env.DATABASE_URL)process.env.DATABASE_URL=databaseUrl;
const describePostgres=databaseUrl?describe:describe.skip;

/**
 * Reale Datenbankprüfung der neuen Kundenberichte-Garantien: RLS auf allen
 * neuen Tabellen, Vier-Augen-Constraint, transaktionaler Rollback und
 * zeitliche Gültigkeit der Kundenidentität.
 */
describePostgres('Kundenberichte Enterprise – Datenbankintegrität',()=>{
  let client:pg.Client;
  let tenantA:string;
  let tenantB:string;
  let userA:string;
  let customerA:string;
  let siteA:string;
  let releaseA:string;
  const roleName=`customer_rls_${randomUUID().replaceAll('-','')}`;

  const asTenant=async(tenantId:string)=>{
    await client.query('SELECT set_config($1,$2,false)',['app.tenant_id',tenantId]);
  };
  const insertRelease=async(status='draft',approvedBy:string|null=null)=>{
    const fingerprint='b'.repeat(64);
    const result=await client.query<{id:string}>(
      `INSERT INTO customer_report_releases(tenant_id,customer_id,title,kind,status,filters,
        allowed_site_ids,rows,row_count,fingerprint,fingerprint_version,export_version,
        snapshot_at,data_version,created_by,approved_by,previewed_at)
       VALUES($1,$2,'Integritätsbericht','incidents',$3,'{"from":"2026-11-01","to":"2026-11-28"}',
        $4::uuid[],'[]'::jsonb,0,$5,2,2,now(),'2026-11-28',$6,$7,now()) RETURNING id`,
      [tenantA,customerA,status,[siteA],fingerprint,userA,approvedBy]);
    return result.rows[0].id;
  };

  beforeAll(async()=>{
    client=new pg.Client({connectionString:databaseUrl});
    await client.connect();
    const seed=await client.query<{a:string;b:string}>(
      `WITH a AS (INSERT INTO tenants(name) VALUES ('Kundenberichte A') RETURNING id),
       b AS (INSERT INTO tenants(name) VALUES ('Kundenberichte B') RETURNING id)
       SELECT a.id AS a,b.id AS b FROM a,b`);
    tenantA=seed.rows[0].a;
    tenantB=seed.rows[0].b;
    await asTenant(tenantA);
    const seeded=await client.query<{user_id:string;customer_id:string;site_id:string}>(
      `WITH u AS (INSERT INTO users(tenant_id,email,password_hash,role)
         VALUES ($1,$2,'integrations-test-hash','admin') RETURNING id),
       c AS (INSERT INTO customers(tenant_id,name,customer_status)
         VALUES ($1,'Integrationskunde','active') RETURNING id),
       s AS (INSERT INTO sites(tenant_id,name) VALUES ($1,'Integrationsobjekt') RETURNING id),
       cs AS (INSERT INTO customer_sites(tenant_id,customer_id,site_id)
         SELECT $1,c.id,s.id FROM c,s)
       SELECT u.id AS user_id,c.id AS customer_id,s.id AS site_id FROM u,c,s`,
      [tenantA,`crm-enterprise-${randomUUID()}@example.invalid`]);
    ({user_id:userA,customer_id:customerA,site_id:siteA}=seeded.rows[0]);
    releaseA=await insertRelease();
    await client.query(`CREATE ROLE ${roleName} NOLOGIN NOSUPERUSER NOBYPASSRLS`);
    await client.query(`GRANT USAGE ON SCHEMA public TO ${roleName}`);
    await client.query(`GRANT SELECT,INSERT,UPDATE,DELETE ON customer_report_releases,
      customer_report_status_history,customer_portal_access,customers,audit_events TO ${roleName}`);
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

  it('schirmt Freigaben, Historie und Portalzuordnung pro Mandant ab',async()=>{
    await asTenant(tenantA);
    await client.query(
      `INSERT INTO customer_report_status_history(tenant_id,release_id,version,to_status,actor_id,fingerprint)
       VALUES($1,$2,1,'draft',$3,$4)`,
      [tenantA,releaseA,userA,'b'.repeat(64)]);
    await client.query(
      `INSERT INTO customer_portal_access(tenant_id,user_id,customer_id,allowed_site_ids)
       VALUES($1,$2,$3,$4::uuid[])`,[tenantA,userA,customerA,[siteA]]);
    await asTenant(tenantB);
    expect((await client.query('SELECT id FROM customer_report_releases')).rows).toHaveLength(0);
    expect((await client.query('SELECT id FROM customer_report_status_history')).rows).toHaveLength(0);
    expect((await client.query('SELECT id FROM customer_portal_access')).rows).toHaveLength(0);
    await expect(client.query(
      `INSERT INTO customer_portal_access(tenant_id,user_id,customer_id)
       VALUES($1,$2,$3)`,[tenantB,userA,customerA])).rejects.toMatchObject({code:'23503'});
  });

  it('verhindert die Selbstfreigabe auch auf Datenbankebene',async()=>{
    await asTenant(tenantA);
    await expect(insertRelease('approved',userA)).rejects.toMatchObject({code:'23514'});
  });

  it('verhindert doppelte Revisionsversionen pro Freigabe',async()=>{
    await asTenant(tenantA);
    await expect(client.query(
      `INSERT INTO customer_report_status_history(tenant_id,release_id,version,to_status,actor_id,fingerprint)
       VALUES($1,$2,1,'draft',$3,$4)`,
      [tenantA,releaseA,userA,'b'.repeat(64)])).rejects.toMatchObject({code:'23505'});
  });

  it('setzt Statusupdate, Historie und Audit gemeinsam zurück',async()=>{
    await asTenant(tenantA);
    const before=(await client.query('SELECT status FROM customer_report_releases WHERE id=$1',[releaseA])).rows[0].status;
    await client.query('BEGIN');
    await client.query(
      `UPDATE customer_report_releases SET status='in_review',submitted_at=now() WHERE tenant_id=$1 AND id=$2`,
      [tenantA,releaseA]);
    await client.query(
      `INSERT INTO customer_report_status_history(tenant_id,release_id,version,from_status,to_status,actor_id,fingerprint)
       VALUES($1,$2,99,'draft','in_review',$3,$4)`,[tenantA,releaseA,userA,'b'.repeat(64)]);
    await client.query(
      `INSERT INTO audit_events(tenant_id,actor_user_id,event_type,entity_type,entity_id,details)
       VALUES($1,$2,'customer_report.submitted','customer_report',$3,'{}'::jsonb)`,
      [tenantA,userA,releaseA]);
    await client.query('ROLLBACK');
    const after=(await client.query('SELECT status FROM customer_report_releases WHERE id=$1',[releaseA])).rows[0].status;
    expect(after).toBe(before);
    expect((await client.query(
      'SELECT id FROM customer_report_status_history WHERE release_id=$1 AND version=99',[releaseA])).rows).toHaveLength(0);
    expect((await client.query(
      `SELECT id FROM audit_events WHERE entity_id=$1 AND event_type='customer_report.submitted'`,[releaseA])).rows).toHaveLength(0);
  });

  it('spricht ein deaktiviertes Kundenkonto für das Portal ab',async()=>{
    await asTenant(tenantA);
    const active=(await client.query(
      `SELECT pa.id FROM customer_portal_access pa JOIN customers c
        ON c.tenant_id=pa.tenant_id AND c.id=pa.customer_id
       WHERE pa.tenant_id=$1 AND pa.user_id=$2 AND pa.status='active' AND c.customer_status='active'`,
      [tenantA,userA])).rows;
    expect(active).toHaveLength(1);
    await client.query("UPDATE customers SET customer_status='terminated' WHERE tenant_id=$1 AND id=$2",[tenantA,customerA]);
    const blocked=(await client.query(
      `SELECT pa.id FROM customer_portal_access pa JOIN customers c
        ON c.tenant_id=pa.tenant_id AND c.id=pa.customer_id
       WHERE pa.tenant_id=$1 AND pa.user_id=$2 AND pa.status='active' AND c.customer_status='active'`,
      [tenantA,userA])).rows;
    expect(blocked).toHaveLength(0);
    await client.query("UPDATE customers SET customer_status='active' WHERE tenant_id=$1 AND id=$2",[tenantA,customerA]);
  });
});

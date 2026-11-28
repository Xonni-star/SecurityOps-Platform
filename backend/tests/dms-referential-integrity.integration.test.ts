import pg from 'pg';
import {createHash,randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {runMigrations} from '../src/db/migration-runner.js';

const databaseUrl=process.env.POSTGRES_TEST_DATABASE_URL;
if(!databaseUrl)console.warn('PostgreSQL DMS referential integrity integration skipped: POSTGRES_TEST_DATABASE_URL is not set.');
const describePostgres=databaseUrl?describe:describe.skip;
const sessionToken=`dms-fk-${randomUUID()}`;
const csrfToken=`dms-fk-csrf-${randomUUID()}`;

type Seed={
  tenant_a:string;tenant_b:string;user_a:string;actor_user:string;session_a:string;site_a:string;
  employee_responsible:string;employee_deputy:string;employee_other:string;employee_policy:string;
  customer:string;location:string;
  doc_employee:string;doc_task:string;doc_version:string;version:string;
  doc_qualification:string;doc_customer:string;doc_site:string;doc_policy:string;doc_history:string;
  measure:string;qualification:string;policy:string;
};

describePostgres('PostgreSQL DMS referential integrity on linked master data deletion',()=>{
  const testName=`securityops_dms_fk_${randomUUID().replaceAll('-','')}`;
  let pool:pg.Pool;
  let seed:Seed;

  beforeAll(async()=>{
    if(!databaseUrl)throw new Error('POSTGRES_TEST_DATABASE_URL is required');
    pool=new pg.Pool({connectionString:databaseUrl});
    const migrationsDir=existsSync(resolve(process.cwd(),'migrations'))
      ?resolve(process.cwd(),'migrations')
      :resolve(process.cwd(),'backend/migrations');
    await runMigrations(pool,migrationsDir);
    const admin=await pool.connect();
    try{
      const result=await admin.query<Seed>(`
        WITH a AS (INSERT INTO tenants(name) VALUES ('DMS FK A') RETURNING id),
        b AS (INSERT INTO tenants(name) VALUES ('DMS FK B') RETURNING id),
        s AS (INSERT INTO sites(tenant_id,name) SELECT id,'DMS FK Site' FROM a RETURNING id),
        ua AS (INSERT INTO users(tenant_id,email,role,password_hash) SELECT id,$1,'admin','hash' FROM a RETURNING id),
        actor AS (INSERT INTO users(tenant_id,email,role,password_hash) SELECT id,$2,'operator','hash' FROM a RETURNING id),
        ub AS (INSERT INTO users(tenant_id,email,role,password_hash) SELECT id,$3,'admin','hash' FROM b RETURNING id),
        d AS (INSERT INTO devices(tenant_id,site_id,name,device_kind) SELECT id,(SELECT id FROM s),'DMS FK Device','authenticated' FROM a RETURNING id),
        sa AS (INSERT INTO sessions(tenant_id,user_id,device_id,token_hash,csrf_token,expires_at)
          SELECT id,(SELECT id FROM ua),(SELECT id FROM d),$4,$5,now()+INTERVAL '1 day' FROM a RETURNING id),
        er AS (INSERT INTO employees(tenant_id,name,email,employment_status,employment_type)
          SELECT id,'Responsible',$6,'active','employee' FROM a RETURNING id),
        ed AS (INSERT INTO employees(tenant_id,name,email,employment_status,employment_type)
          SELECT id,'Deputy',$7,'active','employee' FROM a RETURNING id),
        eo AS (INSERT INTO employees(tenant_id,name,email,employment_status,employment_type)
          SELECT id,'Other',$8,'active','employee' FROM a RETURNING id),
        ep AS (INSERT INTO employees(tenant_id,name,email,employment_status,employment_type)
          SELECT id,'Policy owner',$9,'active','employee' FROM a RETURNING id),
        cu AS (INSERT INTO customers(tenant_id,name) SELECT id,'DMS FK Customer' FROM a RETURNING id),
        loc AS (INSERT INTO object_locations(tenant_id,site_id,name,location_type)
          SELECT id,(SELECT id FROM s),'DMS FK Location','area' FROM a RETURNING id),
        de AS (INSERT INTO dms_documents(tenant_id,site_id,title,created_by,created_session_id,responsible_employee_id,deputy_employee_id,employee_id,location_id)
          SELECT id,(SELECT id FROM s),'Employee linked',(SELECT id FROM ua),(SELECT id FROM sa),
            (SELECT id FROM er),(SELECT id FROM ed),(SELECT id FROM eo),(SELECT id FROM loc) FROM a RETURNING id),
        dt AS (INSERT INTO dms_documents(tenant_id,title,created_by,created_session_id)
          SELECT id,'Task linked',(SELECT id FROM ua),(SELECT id FROM sa) FROM a RETURNING id),
        dv AS (INSERT INTO dms_documents(tenant_id,title,created_by,created_session_id)
          SELECT id,'Version linked',(SELECT id FROM ua),(SELECT id FROM sa) FROM a RETURNING id),
        vv AS (INSERT INTO dms_versions(tenant_id,document_id,version_no,object_key,size_bytes,content_type,sha256,uploaded_by,uploaded_session_id,original_filename)
          SELECT id,(SELECT id FROM dv),1,$10||'/'||(SELECT id FROM dv),4,'text/plain',$11,(SELECT id FROM ua),(SELECT id FROM sa),'version.txt' FROM a RETURNING id),
        dq AS (INSERT INTO dms_documents(tenant_id,title,created_by,created_session_id)
          SELECT id,'Qualification linked',(SELECT id FROM ua),(SELECT id FROM sa) FROM a RETURNING id),
        dc AS (INSERT INTO dms_documents(tenant_id,title,created_by,created_session_id,customer_id,customer_document_category)
          SELECT id,'Customer linked',(SELECT id FROM ua),(SELECT id FROM sa),(SELECT id FROM cu),'contract' FROM a RETURNING id),
        ds AS (INSERT INTO dms_documents(tenant_id,title,created_by,created_session_id,site_id,location_id)
          SELECT id,'Site linked',(SELECT id FROM ua),(SELECT id FROM sa),(SELECT id FROM s),(SELECT id FROM loc) FROM a RETURNING id),
        dp AS (INSERT INTO dms_documents(tenant_id,title,created_by,created_session_id,document_type)
          SELECT id,'Policy linked',(SELECT id FROM ua),(SELECT id FROM sa),'service' FROM a RETURNING id),
        dh AS (INSERT INTO dms_documents(tenant_id,title,created_by,created_session_id)
          SELECT id,'History linked',(SELECT id FROM ua),(SELECT id FROM sa) FROM a RETURNING id),
        rp AS (INSERT INTO dms_retention_policies(tenant_id,name,retention_days,applies_to,created_by,document_type,responsible_employee_id)
          SELECT id,'Service policy',365,'dms',(SELECT id FROM ua),'service',(SELECT id FROM ep) FROM a RETURNING id),
        om AS (INSERT INTO operations_measures(id,tenant_id,title,module,status,document_id,created_by)
          VALUES (gen_random_uuid(),(SELECT id FROM a),'DMS FK task','dokument','open',(SELECT id FROM dt),(SELECT id FROM ua)) RETURNING id),
        eq AS (INSERT INTO employee_qualifications(tenant_id,employee_id,code,document_id)
          SELECT id,(SELECT id FROM eo),'DMS FK qualification',(SELECT id FROM dq) FROM a RETURNING id),
        dl AS (INSERT INTO dms_deadline_history(tenant_id,document_id,field,old_due_date,new_due_date,actor_user_id,reason)
          SELECT id,(SELECT id FROM dh),'review_on',CURRENT_DATE,CURRENT_DATE+7,(SELECT id FROM actor),'Framing test' FROM a RETURNING id)
        SELECT a.id tenant_a,b.id tenant_b,(SELECT id FROM ua) user_a,(SELECT id FROM actor) actor_user,
          (SELECT id FROM sa) session_a,(SELECT id FROM s) site_a,
          (SELECT id FROM er) employee_responsible,(SELECT id FROM ed) employee_deputy,
          (SELECT id FROM eo) employee_other,(SELECT id FROM ep) employee_policy,
          (SELECT id FROM cu) customer,(SELECT id FROM loc) location,
          (SELECT id FROM de) doc_employee,(SELECT id FROM dt) doc_task,
          (SELECT id FROM dv) doc_version,(SELECT id FROM vv) version,
          (SELECT id FROM dq) doc_qualification,(SELECT id FROM dc) doc_customer,
          (SELECT id FROM ds) doc_site,(SELECT id FROM dp) doc_policy,(SELECT id FROM dh) doc_history,
          (SELECT id FROM om) measure,(SELECT id FROM eq) qualification,(SELECT id FROM rp) policy
        FROM a,b
      `,[
        `${testName}-a@example.invalid`,`${testName}-actor@example.invalid`,`${testName}-b@example.invalid`,
        createHash('sha256').update(sessionToken).digest('hex'),csrfToken,
        `${testName}-responsible@example.invalid`,`${testName}-deputy@example.invalid`,
        `${testName}-other@example.invalid`,`${testName}-policy@example.invalid`,
        testName,createHash('sha256').update(`${testName}-blob`).digest('hex'),
      ]);
      seed=result.rows[0];
      await admin.query(
        'UPDATE dms_documents SET approval_status=$1,approved_version_id=$2 WHERE tenant_id=$3 AND id=$4',
        ['approved',seed.version,seed.tenant_a,seed.doc_version],
      );
    }finally{
      admin.release();
    }
  },60_000);

  afterAll(async()=>{
    if(!pool)return;
    const admin=await pool.connect();
    try{
      if(seed?.tenant_a&&seed.tenant_b)await admin.query('DELETE FROM tenants WHERE id IN ($1,$2)',[seed.tenant_a,seed.tenant_b]);
    }catch(error){
      console.warn('DMS FK cleanup:',(error as Error).message);
    }finally{
      admin.release();
      await pool.end();
    }
  },60_000);

  async function tenantClient(){
    const client=await pool.connect();
    await client.query(`SELECT set_config('app.tenant_id',$1,false)`,[seed.tenant_a]);
    return client;
  }

  it('löst verantwortlichen und stellvertretenden Mitarbeiter, ohne das Mandat zu verlieren',async()=>{
    const client=await tenantClient();
    try{
      await client.query('DELETE FROM employees WHERE tenant_id=$1 AND id=$2',[seed.tenant_a,seed.employee_responsible]);
      await client.query('DELETE FROM employees WHERE tenant_id=$1 AND id=$2',[seed.tenant_a,seed.employee_deputy]);
      const row=(await client.query<{
        tenant_id:string;responsible_employee_id:string|null;deputy_employee_id:string|null;
      }>('SELECT tenant_id,responsible_employee_id,deputy_employee_id FROM dms_documents WHERE id=$1',[seed.doc_employee])).rows[0];
      expect(row.tenant_id).toBe(seed.tenant_a);
      expect(row.responsible_employee_id).toBeNull();
      expect(row.deputy_employee_id).toBeNull();
    }finally{
      client.release();
    }
  },60_000);

  it('verhindert mandantenübergreifende Stellvertretungen',async()=>{
    const client=await tenantClient();
    try{
      const foreign=(await client.query<{id:string}>(
        'INSERT INTO employees(tenant_id,name,email,employment_status,employment_type) VALUES ($1,$2,$3,$4,$5) RETURNING id',
        [seed.tenant_b,'Foreign deputy',`${testName}-foreign-deputy@example.invalid`,'active','employee'],
      )).rows[0];
      await expect(client.query(
        'UPDATE dms_documents SET deputy_employee_id=$1 WHERE tenant_id=$2 AND id=$3',
        [foreign.id,seed.tenant_a,seed.doc_employee],
      )).rejects.toMatchObject({code:'23503'});
    }finally{
      client.release();
    }
  },60_000);

  it('löscht ein Dokument mit offener Aufgabe, ohne die Aufgabe zu vernichten',async()=>{
    const client=await tenantClient();
    try{
      await client.query('DELETE FROM dms_documents WHERE tenant_id=$1 AND id=$2',[seed.tenant_a,seed.doc_task]);
      const task=(await client.query<{tenant_id:string;document_id:string|null;status:string}>(
        'SELECT tenant_id,document_id,status FROM operations_measures WHERE id=$1',[seed.measure],
      )).rows[0];
      expect(task.tenant_id).toBe(seed.tenant_a);
      expect(task.document_id).toBeNull();
      expect(task.status).toBe('open');
    }finally{
      client.release();
    }
  },60_000);

  it('löst die freigegebene Fassung und löscht Dokumente mit Fassungshistorie kontrolliert',async()=>{
    const client=await tenantClient();
    try{
      await client.query('DELETE FROM dms_versions WHERE tenant_id=$1 AND id=$2',[seed.tenant_a,seed.version]);
      const doc=(await client.query<{tenant_id:string;approved_version_id:string|null}>(
        'SELECT tenant_id,approved_version_id FROM dms_documents WHERE id=$1',[seed.doc_version],
      )).rows[0];
      expect(doc.tenant_id).toBe(seed.tenant_a);
      expect(doc.approved_version_id).toBeNull();
      await expect(client.query(
        'DELETE FROM dms_documents WHERE tenant_id=$1 AND id=$2',[seed.tenant_a,seed.doc_version],
      )).resolves.toMatchObject({rowCount:1});
      expect((await client.query('SELECT id FROM dms_versions WHERE tenant_id=$1 AND document_id=$2',[seed.tenant_a,seed.doc_version])).rows).toEqual([]);
    }finally{
      client.release();
    }
  },60_000);

  it('löst Qualifikationsnachweise beim Dokumentenlöschen, ohne den Nachweis zu entfernen',async()=>{
    const client=await tenantClient();
    try{
      await client.query('DELETE FROM dms_documents WHERE tenant_id=$1 AND id=$2',[seed.tenant_a,seed.doc_qualification]);
      const row=(await client.query<{tenant_id:string;document_id:string|null}>(
        'SELECT tenant_id,document_id FROM employee_qualifications WHERE id=$1',[seed.qualification],
      )).rows[0];
      expect(row.tenant_id).toBe(seed.tenant_a);
      expect(row.document_id).toBeNull();
    }finally{
      client.release();
    }
  },60_000);

  it('löst eine verwendete Aufbewahrungsrichtlinie nicht stillschweigend auf',async()=>{
    const client=await tenantClient();
    try{
      await client.query('DELETE FROM employees WHERE tenant_id=$1 AND id=$2',[seed.tenant_a,seed.employee_policy]);
      const policy=(await client.query<{tenant_id:string;responsible_employee_id:string|null}>(
        'SELECT tenant_id,responsible_employee_id FROM dms_retention_policies WHERE id=$1',[seed.policy],
      )).rows[0];
      expect(policy.tenant_id).toBe(seed.tenant_a);
      expect(policy.responsible_employee_id).toBeNull();
      await expect(client.query(
        'DELETE FROM dms_retention_policies WHERE tenant_id=$1 AND id=$2',[seed.tenant_a,seed.policy],
      )).rejects.toMatchObject({message:/Aufbewahrungsrichtlinie/});
      expect((await client.query('SELECT id FROM dms_retention_policies WHERE id=$1',[seed.policy])).rowCount).toBe(1);
    }finally{
      client.release();
    }
  },60_000);

  it('löst einen Kunden samt Dokumenten-Kategorie konsistent',async()=>{
    const client=await tenantClient();
    try{
      await client.query('DELETE FROM customers WHERE tenant_id=$1 AND id=$2',[seed.tenant_a,seed.customer]);
      const doc=(await client.query<{tenant_id:string;customer_id:string|null;customer_document_category:string|null}>(
        'SELECT tenant_id,customer_id,customer_document_category FROM dms_documents WHERE id=$1',[seed.doc_customer],
      )).rows[0];
      expect(doc.tenant_id).toBe(seed.tenant_a);
      expect(doc.customer_id).toBeNull();
      expect(doc.customer_document_category).toBeNull();
    }finally{
      client.release();
    }
  },60_000);

  it('löst Objekt und Standort, ohne die Dokumentenakte zu löschen',async()=>{
    const client=await tenantClient();
    try{
      await client.query('DELETE FROM object_locations WHERE tenant_id=$1 AND id=$2',[seed.tenant_a,seed.location]);
      await client.query('DELETE FROM sites WHERE tenant_id=$1 AND id=$2',[seed.tenant_a,seed.site_a]);
      const doc=(await client.query<{tenant_id:string;site_id:string|null;location_id:string|null}>(
        'SELECT tenant_id,site_id,location_id FROM dms_documents WHERE id=$1',[seed.doc_site],
      )).rows[0];
      expect(doc.tenant_id).toBe(seed.tenant_a);
      expect(doc.site_id).toBeNull();
      expect(doc.location_id).toBeNull();
    }finally{
      client.release();
    }
  },60_000);

  it('löst Historienakteure, ohne Fristenhistorie oder Mandant zu verlieren',async()=>{
    const client=await tenantClient();
    try{
      await client.query('DELETE FROM users WHERE tenant_id=$1 AND id=$2',[seed.tenant_a,seed.actor_user]);
      const row=(await client.query<{tenant_id:string;actor_user_id:string|null}>(
        'SELECT tenant_id,actor_user_id FROM dms_deadline_history WHERE id=(SELECT id FROM dms_deadline_history WHERE document_id=$1 LIMIT 1)',
        [seed.doc_history],
      )).rows[0];
      expect(row.tenant_id).toBe(seed.tenant_a);
      expect(row.actor_user_id).toBeNull();
    }finally{
      client.release();
    }
  },60_000);

  it('belässt keine Zeile mit manipuliertem Mandanten in den geprüften DMS-Tabellen',async()=>{
    const client=await tenantClient();
    try{
      const tables=['dms_documents','dms_versions','dms_deadline_history','dms_retention_policies','dms_reminder_state','operations_measures','employee_qualifications','dms_deletion_requests'];
      for(const table of tables){
        const found=(await client.query<{count:string}>(`SELECT count(*)::text count FROM ${table} WHERE tenant_id IS NULL`)).rows[0];
        expect(found.count).toBe('0');
      }
    }finally{
      client.release();
    }
  },60_000);
});

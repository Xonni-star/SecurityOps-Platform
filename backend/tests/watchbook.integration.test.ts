import pg from 'pg';
import {randomUUID} from 'node:crypto';

const databaseUrl=process.env.POSTGRES_TEST_DATABASE_URL;
if(!databaseUrl)console.warn('PostgreSQL watchbook integration skipped: POSTGRES_TEST_DATABASE_URL is not set.');
const describePostgres=databaseUrl?describe:describe.skip;

describePostgres('PostgreSQL watchbook guarantees',()=>{
  const suffix=randomUUID().replaceAll('-','');
  const roleName=`securityops_watchbook_${suffix}`;
  let client:pg.Client;
  let tenantA:string;
  let tenantB:string;
  let entryA:string;
  let revisionA:string;
  let categoryA:string;
  let priorityA:string;
  let userA:string;
  let sessionA:string;

  beforeAll(async()=>{
    if(!databaseUrl)throw new Error('POSTGRES_TEST_DATABASE_URL is required');
    client=new pg.Client({connectionString:databaseUrl});
    await client.connect();
    const seed=await client.query<{tenant_a:string;tenant_b:string;category_a:string;priority_a:string;user_a:string;session_a:string;entry_a:string;revision_a:string}>(`
      WITH a AS (INSERT INTO tenants(name) VALUES ($1) RETURNING id),
      b AS (INSERT INTO tenants(name) VALUES ($2) RETURNING id),
      ca AS (INSERT INTO watchbook_categories(tenant_id,code,name) SELECT id,'security','Security' FROM a RETURNING id),
      pa AS (INSERT INTO watchbook_priorities(tenant_id,code,name,rank,color) SELECT id,'high','Hoch',2,'#ff0000' FROM a RETURNING id),
      ua AS (INSERT INTO users(tenant_id,email,password_hash,role) SELECT id,$3,'not-used','operator' FROM a RETURNING id,tenant_id),
      sa AS (INSERT INTO sessions(tenant_id,user_id,token_hash,csrf_token,expires_at) SELECT tenant_id,id,$4,'csrf',now()+interval '1 hour' FROM ua RETURNING id,tenant_id,user_id),
      ea AS (INSERT INTO watchbook_entries(tenant_id,created_by,created_session_id) SELECT tenant_id,user_id,id FROM sa RETURNING id,tenant_id),
      ra AS (INSERT INTO watchbook_revisions(tenant_id,entry_id,revision_no,category_id,priority_id,content,authored_by,authored_session_id) SELECT ea.tenant_id,ea.id,1,ca.id,pa.id,'Initial',ua.id,sa.id FROM ea JOIN ca ON true JOIN pa ON true JOIN ua ON true JOIN sa ON true RETURNING id,tenant_id)
      SELECT a.id tenant_a,b.id tenant_b,ca.id category_a,pa.id priority_a,ua.id user_a,sa.id session_a,ea.id entry_a,ra.id revision_a FROM a,b,ca,pa,ua,sa,ea,ra
    `,[`watchbook-a-${suffix}`,`watchbook-b-${suffix}`,`${suffix}@example.invalid`,`${suffix}-token`]);
    ({tenant_a:tenantA,tenant_b:tenantB,category_a:categoryA,priority_a:priorityA,user_a:userA,session_a:sessionA,entry_a:entryA,revision_a:revisionA}=seed.rows[0]);
    await client.query(`CREATE ROLE ${roleName} NOLOGIN NOSUPERUSER NOBYPASSRLS`);
    await client.query(`GRANT USAGE ON SCHEMA public TO ${roleName}`);
    await client.query(`GRANT SELECT,INSERT,UPDATE,DELETE ON tenants,users,sessions,watchbook_categories,watchbook_priorities,watchbook_entries,watchbook_revisions TO ${roleName}`);
    await client.query(`SET ROLE ${roleName}`);
  });

  afterAll(async()=>{
    if(!client)return;
    try{
      await client.query('RESET ROLE');
      await client.query('TRUNCATE TABLE watchbook_revisions CASCADE');
      await client.query('DELETE FROM tenants WHERE id IN ($1,$2)',[tenantA,tenantB]);
      await client.query(`DROP OWNED BY ${roleName}`);
      await client.query(`DROP ROLE IF EXISTS ${roleName}`);
    }finally{
      await client.end();
    }
  });

  it('isolates tenant rows and rejects revision update/delete',async()=>{
    await client.query(`SELECT set_config('app.tenant_id',$1,false)`,[tenantA]);
    expect((await client.query('SELECT id FROM watchbook_entries')).rows).toHaveLength(1);
    await client.query(`SELECT set_config('app.tenant_id',$1,false)`,[tenantB]);
    expect((await client.query('SELECT id FROM watchbook_entries')).rows).toHaveLength(0);
    await client.query(`SELECT set_config('app.tenant_id',$1,false)`,[tenantA]);
    await expect(client.query('UPDATE watchbook_revisions SET content=$1 WHERE id=$2',['changed',revisionA])).rejects.toMatchObject({code:'55006'});
    await expect(client.query('DELETE FROM watchbook_revisions WHERE id=$1',[revisionA])).rejects.toMatchObject({code:'55006'});
  });
  it('binds correction to a session author and preserves prior revision',async()=>{
    const correction=(await client.query(`INSERT INTO watchbook_revisions(tenant_id,entry_id,revision_no,category_id,priority_id,content,correction_of_revision_id,authored_by,authored_session_id)
      VALUES($1,$2,2,$3,$4,'Corrected',$5,$6,$7) RETURNING id,authored_by,authored_session_id`,[tenantA,entryA,categoryA,priorityA,revisionA,userA,sessionA])).rows[0];
    expect(correction.authored_by).toBe(userA);
    expect(correction.authored_session_id).toBe(sessionA);
    expect((await client.query('SELECT content FROM watchbook_revisions WHERE id=$1',[revisionA])).rows[0].content).toBe('Initial');
  });
});

describePostgres('Migration 078 watchbook professionalization',()=>{
  let client:pg.Client;
  const suffix=randomUUID().replaceAll('-','');

  beforeAll(async()=>{
    client=new pg.Client({connectionString:databaseUrl});
    await client.connect();
  });
  afterAll(async()=>{await client?.end();});

  it('adds nullable revision fields, forced RLS link tables and site-scoped role grants',async()=>{
    const columns=(await client.query<{column_name:string}>("SELECT column_name FROM information_schema.columns WHERE table_name='watchbook_revisions'")).rows.map(row=>row.column_name);
    expect(columns).toEqual(expect.arrayContaining(['subject','revision_reason','hash_algorithm_version','hmac_version']));
    const tables=(await client.query<{relname:string;relrowsecurity:boolean;relforcerowsecurity:boolean}>("SELECT relname,relrowsecurity,relforcerowsecurity FROM pg_class WHERE relname IN ('watchbook_documents','watchbook_handover_links')")).rows;
    expect(tables).toHaveLength(2);
    expect(tables.every(row=>row.relrowsecurity&&row.relforcerowsecurity)).toBe(true);
    const tenant=(await client.query<{id:string}>('INSERT INTO tenants(name) VALUES($1) RETURNING id',[`watchbook-078-${suffix}`])).rows[0].id;
    try{
      const user=(await client.query<{id:string}>("INSERT INTO users(tenant_id,email,password_hash,role) VALUES($1,$2,'unused','watchbook_object_lead') RETURNING id",[tenant,`watchbook-078-${suffix}@example.invalid`])).rows[0].id;
      const grants=(await client.query<{key:string;scope:string}>(`SELECT p.key,rp.scope FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id WHERE rp.role='watchbook_object_lead'`)).rows;
      expect(grants.map(row=>`${row.key}:${row.scope}`)).toEqual(expect.arrayContaining([
        'watchbook:read:site','watchbook:write:site','watchbook:correct:site','watchbook:attach:write:site',
        'watchbook:link:read:site','operations_measures:write:site','handover:read:site','sites:read:site',
      ]));
      expect(grants.every(row=>row.scope==='site')).toBe(true);
      await client.query('DELETE FROM users WHERE id=$1',[user]);
    }finally{
      await client.query('TRUNCATE TABLE watchbook_revisions CASCADE');
      await client.query('DELETE FROM tenants WHERE id=$1',[tenant]);
    }
  });
});

describePostgres('Migration 079 watchbook security hardening',()=>{
  let client:pg.Client;
  const suffix=randomUUID().replaceAll('-','');

  beforeAll(async()=>{
    client=new pg.Client({connectionString:databaseUrl});
    await client.connect();
  });
  afterAll(async()=>{await client?.end();});

  it('adds the dedicated integrity permission with role scopes and keeps revision numbers unique',async()=>{
    const permission=(await client.query<{id:string}>(`SELECT id FROM permissions WHERE key='watchbook:integrity:read'`)).rows[0];
    expect(permission).toBeDefined();
    const scopes=(await client.query<{role:string;scope:string}>(`SELECT role,scope FROM role_permissions WHERE permission_id=$1 ORDER BY role`,[permission.id])).rows;
    expect(scopes).toEqual(expect.arrayContaining([
      {role:'admin',scope:'tenant'},
      {role:'operator',scope:'tenant'},
      {role:'superadmin',scope:'system'},
      {role:'watchbook_object_lead',scope:'site'},
    ]));
    expect(scopes.some(row=>row.role==='viewer')).toBe(false);

    const indexes=(await client.query<{indexdef:string}>(`SELECT indexdef FROM pg_indexes WHERE tablename='watchbook_revisions'`)).rows.map(row=>row.indexdef);
    expect(indexes.some(definition=>definition.includes('UNIQUE')&&definition.includes('tenant_id')&&definition.includes('entry_id')&&definition.includes('revision_no'))).toBe(true);

    const tenant=(await client.query<{id:string}>('INSERT INTO tenants(name) VALUES($1) RETURNING id',[`watchbook-079-${suffix}`])).rows[0].id;
    try{
      const user=(await client.query<{id:string}>("INSERT INTO users(tenant_id,email,password_hash,role) VALUES($1,$2,'unused','operator') RETURNING id",[tenant,`watchbook-079-${suffix}@example.invalid`])).rows[0].id;
      const session=(await client.query(`INSERT INTO sessions(tenant_id,user_id,token_hash,csrf_token,expires_at) VALUES($1,$2,$3,$4,now()+interval '1 hour') RETURNING id`,[tenant,user,`${suffix}-079-token`,`${suffix}-079-csrf`])).rows[0].id;
      const entry=(await client.query(`INSERT INTO watchbook_entries(tenant_id,created_by,created_session_id) VALUES($1,$2,$3) RETURNING id`,[tenant,user,session])).rows[0].id;
      const category=(await client.query(`INSERT INTO watchbook_categories(tenant_id,code,name) VALUES($1,'security','Security') RETURNING id`,[tenant])).rows[0].id;
      const priority=(await client.query(`INSERT INTO watchbook_priorities(tenant_id,code,name,rank,color) VALUES($1,'high','Hoch',2,'#ff0000') RETURNING id`,[tenant])).rows[0].id;
      await client.query(`INSERT INTO watchbook_revisions(tenant_id,entry_id,revision_no,category_id,priority_id,content,authored_by,authored_session_id) VALUES($1,$2,1,$3,$4,'Initial',$5,$6)`,[tenant,entry,category,priority,user,session]);
      await expect(client.query(`INSERT INTO watchbook_revisions(tenant_id,entry_id,revision_no,category_id,priority_id,content,authored_by,authored_session_id) VALUES($1,$2,1,$3,$4,'Duplicate',$5,$6)`,[tenant,entry,category,priority,user,session])).rejects.toMatchObject({code:'23505'});
    }finally{
      await client.query('TRUNCATE TABLE watchbook_revisions CASCADE');
      await client.query('DELETE FROM tenants WHERE id=$1',[tenant]);
    }
  });
});

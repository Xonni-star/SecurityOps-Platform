import {afterAll,beforeAll,describe,expect,it} from '@jest/globals';
import {randomUUID} from 'node:crypto';
import pg from 'pg';

const databaseUrl=process.env.POSTGRES_TEST_DATABASE_URL;
if(!databaseUrl)console.warn('PostgreSQL watchbook operations integration skipped: POSTGRES_TEST_DATABASE_URL is not set.');
const describePostgres=databaseUrl?describe:describe.skip;

const hash='a'.repeat(64);

describePostgres('Migration 080 watchbook operative workspace',()=>{
  const suffix=randomUUID().replaceAll('-','');
  const roleName=`securityops_watchbook_p3_${suffix}`;
  let admin:pg.Client;
  let rls:pg.Client;
  let tenantA:string;
  let tenantB:string;
  let userA:string;
  let entryA:string;
  let entryB:string;
  let incidentA:string;
  let incidentB:string;
  let handoverA:string;
  let sectionA:string;
  let confirmerSection:string;
  let linkUser:string;
  let approver:string;
  let confirmer:string;
  const tenants:string[]=[];

  beforeAll(async()=>{
    if(!databaseUrl)throw new Error('POSTGRES_TEST_DATABASE_URL is required');
    admin=new pg.Client({connectionString:databaseUrl});
    await admin.connect();

    async function seed(label:string){
      const tenant=(await admin.query<{id:string}>('INSERT INTO tenants(name) VALUES($1) RETURNING id',[`watchbook-p3-${label}-${suffix}`])).rows[0].id;
      tenants.push(tenant);
      const user=(await admin.query<{id:string}>('INSERT INTO users(tenant_id,email,password_hash,role) VALUES($1,$2,$3,$4) RETURNING id',[tenant,`${label}-${suffix}@example.invalid`,'unused','operator'])).rows[0].id;
      const session=(await admin.query<{id:string}>("INSERT INTO sessions(tenant_id,user_id,token_hash,csrf_token,expires_at) VALUES($1,$2,$3,$4,now()+interval '1 hour') RETURNING id",[tenant,user,`${label}-${suffix}-token`,'csrf'])).rows[0].id;
      const site=(await admin.query<{id:string}>('INSERT INTO sites(tenant_id,name) VALUES($1,$2) RETURNING id',[tenant,`Site ${label}`])).rows[0].id;
      const entry=(await admin.query<{id:string}>('INSERT INTO watchbook_entries(tenant_id,site_id,created_by,created_session_id) VALUES($1,$2,$3,$4) RETURNING id',[tenant,site,user,session])).rows[0].id;
      const incident=(await admin.query<{id:string}>('INSERT INTO incidents(tenant_id,site_id,description,created_by) VALUES($1,$2,$3,$4) RETURNING id',[tenant,site,`Incident ${label}`,user])).rows[0].id;
      await admin.query('INSERT INTO operations_measures(id,tenant_id,title,module,priority,site_id,source_type,source_id,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[randomUUID(),tenant,`Measure ${label}`,'watchbook','high',site,'watchbook',entry,user]);
      const handover=(await admin.query<{id:string}>('INSERT INTO handover_records(tenant_id,site_id,title,created_by,created_session_id) VALUES($1,$2,$3,$4,$5) RETURNING id',[tenant,site,`Handover ${label}`,user,session])).rows[0].id;
      await admin.query("INSERT INTO watchbook_incident_links(tenant_id,entry_id,incident_id,linked_by,category,note) VALUES($1,$2,$3,$4,'caused',$5)",[tenant,entry,incident,user,`Note ${label}`]);
      await admin.query("INSERT INTO watchbook_handover_sections(tenant_id,handover_id,entry_id,section_code,state,created_by,confirmed_by,confirmed_at) VALUES($1,$2,$3,'situation','confirmed',$4,$4,now())",[tenant,handover,entry,user]);
      return {tenant,user,entry,incident,handover};
    }

    const a=await seed('a');
    const b=await seed('b');
    tenantA=a.tenant;
    tenantB=b.tenant;
    userA=a.user;
    entryA=a.entry;
    entryB=b.entry;
    incidentA=a.incident;
    incidentB=b.incident;
    handoverA=a.handover;
    const section=(await admin.query<{id:string}>('SELECT id FROM watchbook_handover_sections WHERE tenant_id=$1 ORDER BY created_at LIMIT 1',[tenantA])).rows[0];
    sectionA=section.id;

    async function extraUser(label:string){
      return (await admin.query<{id:string}>('INSERT INTO users(tenant_id,email,password_hash,role) VALUES($1,$2,$3,$4) RETURNING id',[tenantA,`${label}-${suffix}@example.invalid`,'unused','operator'])).rows[0].id;
    }
    linkUser=await extraUser('link');
    approver=await extraUser('approver');
    confirmer=await extraUser('confirmer');
    confirmerSection=(await admin.query<{id:string}>("INSERT INTO watchbook_handover_sections(tenant_id,handover_id,entry_id,section_code,state,created_by,confirmed_by,confirmed_at) VALUES($1,$2,$3,'decisions','confirmed',$4,$5,now()) RETURNING id",[tenantA,handoverA,entryA,userA,confirmer])).rows[0].id;

    await admin.query(`CREATE ROLE ${roleName} NOLOGIN NOSUPERUSER NOBYPASSRLS`);
    await admin.query(`GRANT USAGE ON SCHEMA public TO ${roleName}`);
    await admin.query(`GRANT SELECT,INSERT,UPDATE,DELETE ON tenants,users,sessions,sites,watchbook_entries,incidents,operations_measures,handover_records,watchbook_incident_links,watchbook_handover_sections,sync_receipts TO ${roleName}`);
    rls=new pg.Client({connectionString:databaseUrl});
    await rls.connect();
    await rls.query(`SET ROLE ${roleName}`);
  });

  afterAll(async()=>{
    try{
      if(rls){
        await rls.query('RESET ROLE').catch(()=>undefined);
        await rls.end();
      }
    }finally{
      if(admin){
        try{
          await admin.query('RESET ROLE').catch(()=>undefined);
          await admin.query('SET session_replication_role = replica');
          for(const tenant of tenants)await admin.query('DELETE FROM tenants WHERE id=$1',[tenant]);
          await admin.query('RESET session_replication_role');
          await admin.query(`DROP OWNED BY ${roleName}`).catch(()=>undefined);
          await admin.query(`DROP ROLE IF EXISTS ${roleName}`).catch(()=>undefined);
        }finally{
          await admin.end();
        }
      }
    }
  });

  it('records migration 080 and adds all operative columns',async()=>{
    const migration=(await admin.query<{migration_id:string}>('SELECT migration_id FROM securityops_migrations WHERE version=80')).rows[0];
    expect(migration.migration_id).toBe('080_watchbook_operative_workspace.sql');
    const columns=(await admin.query<{table_name:string;column_name:string}>(`SELECT table_name,column_name FROM information_schema.columns
      WHERE table_schema='public' AND table_name IN ('operations_measures','incidents')
        AND column_name IN ('escalation_level','escalated_at','reminder_count','next_reminder_at','exception_reason','exception_approved_by','exception_approved_at')`)).rows;
    expect(columns).toHaveLength(14);
    expect(new Set(columns.map(row=>`${row.table_name}.${row.column_name}`))).toEqual(new Set([
      ...['operations_measures','incidents'].flatMap(table=>[
        `${table}.escalation_level`,`${table}.escalated_at`,`${table}.reminder_count`,`${table}.next_reminder_at`,
        `${table}.exception_reason`,`${table}.exception_approved_by`,`${table}.exception_approved_at`,
      ]),
    ]));
  });

  it('enables forced RLS with tenant_isolation policies on both new tables',async()=>{
    const tables=(await admin.query<{relname:string;relrowsecurity:boolean;relforcerowsecurity:boolean}>(`SELECT relname,relrowsecurity,relforcerowsecurity FROM pg_class
      WHERE relname IN ('watchbook_incident_links','watchbook_handover_sections') ORDER BY relname`)).rows;
    expect(tables).toHaveLength(2);
    expect(tables.every(row=>row.relrowsecurity&&row.relforcerowsecurity)).toBe(true);
    const policies=(await admin.query<{tablename:string;policyname:string;using_expression:string;with_check_expression:string}>(`SELECT c.relname tablename,p.polname policyname,
        pg_get_expr(p.polqual,p.polrelid) using_expression,pg_get_expr(p.polwithcheck,p.polrelid) with_check_expression
      FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid
      WHERE p.polrelid IN ('public.watchbook_incident_links'::regclass,'public.watchbook_handover_sections'::regclass)
      ORDER BY c.relname`)).rows;
    expect(policies).toHaveLength(2);
    for(const policy of policies){
      expect(policy.policyname).toBe('tenant_isolation');
      expect(policy.using_expression).toContain("current_setting('app.tenant_id'");
      expect(policy.with_check_expression).toContain("current_setting('app.tenant_id'");
    }
  });

  it('installs the append-only trigger on handover sections',async()=>{
    const triggers=(await admin.query<{tgname:string;definition:string}>(`SELECT tgname,pg_get_triggerdef(oid) definition FROM pg_trigger
      WHERE tgrelid='public.watchbook_handover_sections'::regclass AND NOT tgisinternal`)).rows;
    expect(triggers).toHaveLength(1);
    expect(triggers[0].tgname).toBe('watchbook_handover_sections_immutable');
    expect(triggers[0].definition).toMatch(/BEFORE (UPDATE OR DELETE|DELETE OR UPDATE)/);
    expect(triggers[0].definition).toContain('prevent_watchbook_handover_section_mutation()');
  });

  it('creates composite foreign keys with the expected ON DELETE actions',async()=>{
    const linkFks=(await admin.query<{conname:string;confdeltype:string;definition:string}>(`SELECT conname,confdeltype,pg_get_constraintdef(oid) definition
      FROM pg_constraint WHERE conrelid='public.watchbook_incident_links'::regclass AND contype='f' ORDER BY conname`)).rows;
    expect(linkFks.map(row=>row.conname)).toEqual(expect.arrayContaining([
      'watchbook_incident_links_tenant_entry_fk','watchbook_incident_links_tenant_incident_fk','watchbook_incident_links_tenant_linked_by_fk',
    ]));
    expect(linkFks.find(row=>row.conname==='watchbook_incident_links_tenant_linked_by_fk')).toMatchObject({confdeltype:'n'});
    expect(linkFks.find(row=>row.conname==='watchbook_incident_links_tenant_linked_by_fk')?.definition).toContain('SET NULL (linked_by)');
    expect(linkFks.filter(row=>row.conname!=='watchbook_incident_links_tenant_linked_by_fk').every(row=>row.confdeltype==='c')).toBe(true);

    const sectionFks=(await admin.query<{conname:string;confdeltype:string;definition:string}>(`SELECT conname,confdeltype,pg_get_constraintdef(oid) definition
      FROM pg_constraint WHERE conrelid='public.watchbook_handover_sections'::regclass AND contype='f' ORDER BY conname`)).rows;
    expect(sectionFks.map(row=>row.conname)).toEqual(expect.arrayContaining([
      'watchbook_handover_sections_tenant_handover_fk','watchbook_handover_sections_tenant_entry_fk',
      'watchbook_handover_sections_tenant_confirmed_by_fk','watchbook_handover_sections_tenant_created_by_fk',
    ]));
    expect(sectionFks.find(row=>row.conname==='watchbook_handover_sections_tenant_entry_fk')?.definition).toContain('SET NULL (entry_id)');
    expect(sectionFks.filter(row=>row.conname.includes('_by_fk')).every(row=>row.confdeltype==='n')).toBe(true);
  });

  it('rejects cross-tenant composite keys and accepts matching ones',async()=>{
    await expect(admin.query('INSERT INTO watchbook_incident_links(tenant_id,entry_id,incident_id) VALUES($1,$2,$3)',[tenantA,entryB,incidentA])).rejects.toMatchObject({code:'23503'});
    await expect(admin.query('INSERT INTO watchbook_incident_links(tenant_id,entry_id,incident_id) VALUES($1,$2,$3)',[tenantA,entryA,incidentB])).rejects.toMatchObject({code:'23503'});
    await expect(admin.query("INSERT INTO watchbook_handover_sections(tenant_id,handover_id,entry_id,section_code) VALUES($1,$2,$3,'measures')",[tenantA,handoverA,entryB])).rejects.toMatchObject({code:'23503'});
    const inserted=(await admin.query<{id:string}>("INSERT INTO watchbook_handover_sections(tenant_id,handover_id,entry_id,section_code) VALUES($1,$2,$3,'measures') RETURNING id",[tenantA,handoverA,entryA])).rows[0];
    expect(inserted.id).toBeDefined();
  });

  it('nullifies linked_by and exception approvers on user deletion',async()=>{
    await admin.query('UPDATE watchbook_incident_links SET linked_by=$2 WHERE tenant_id=$1 AND linked_by<>$2',[tenantA,linkUser]);
    await admin.query('DELETE FROM users WHERE id=$1',[linkUser]);
    expect((await admin.query<{linked_by:string|null}>('SELECT linked_by FROM watchbook_incident_links WHERE tenant_id=$1 AND linked_by IS NULL LIMIT 1',[tenantA])).rows).toHaveLength(1);

    await admin.query('UPDATE operations_measures SET exception_reason=$3,exception_approved_by=$2 WHERE tenant_id=$1 AND id=(SELECT id FROM operations_measures WHERE tenant_id=$1 ORDER BY created_at LIMIT 1)',[tenantA,approver,'Ausnahme ausreichend begruendet']);
    await admin.query('UPDATE incidents SET exception_reason=$3,exception_approved_by=$2 WHERE tenant_id=$1 AND id=(SELECT id FROM incidents WHERE tenant_id=$1 ORDER BY created_at LIMIT 1)',[tenantA,approver,'Ausnahme ausreichend begruendet']);
    await admin.query('DELETE FROM users WHERE id=$1',[approver]);
    expect((await admin.query<{exception_approved_by:string|null}>('SELECT exception_approved_by FROM operations_measures WHERE tenant_id=$1 AND exception_approved_by IS NULL LIMIT 1',[tenantA])).rows).toHaveLength(1);
    expect((await admin.query<{exception_approved_by:string|null}>('SELECT exception_approved_by FROM incidents WHERE tenant_id=$1 AND exception_approved_by IS NULL LIMIT 1',[tenantA])).rows).toHaveLength(1);
  });

  it('keeps append-only handover history immutable and allows only FK reference cleanup on user deletion',async()=>{
    await expect(admin.query('UPDATE watchbook_handover_sections SET answer=$2 WHERE id=$1',[sectionA,'changed'])).rejects.toMatchObject({code:'55006'});
    await expect(admin.query('DELETE FROM watchbook_handover_sections WHERE id=$1',[sectionA])).rejects.toMatchObject({code:'55006'});
    await admin.query('DELETE FROM users WHERE id=$1',[confirmer]);
    const cleaned=(await admin.query<{confirmed_by:string|null;confirmed_at:string|null;answer:string|null}>('SELECT confirmed_by,confirmed_at,answer FROM watchbook_handover_sections WHERE id=$1',[confirmerSection])).rows[0];
    expect(cleaned.confirmed_by).toBeNull();
    expect(cleaned.confirmed_at).toBeNull();
    expect(cleaned.answer).toBeNull();
  });

  it('enforces category, state, text and escalation CHECK constraints',async()=>{
    await expect(admin.query("INSERT INTO watchbook_incident_links(tenant_id,entry_id,incident_id,category) VALUES($1,$2,$3,'invalid')",[tenantA,entryA,incidentA])).rejects.toMatchObject({code:'23514'});
    await expect(admin.query('INSERT INTO watchbook_incident_links(tenant_id,entry_id,incident_id,note) VALUES($1,$2,$3,$4)',[tenantA,entryA,incidentA,'x'.repeat(2001)])).rejects.toMatchObject({code:'23514'});
    await expect(admin.query("INSERT INTO watchbook_handover_sections(tenant_id,handover_id,section_code) VALUES($1,$2,'invalid')",[tenantA,handoverA])).rejects.toMatchObject({code:'23514'});
    await expect(admin.query("INSERT INTO watchbook_handover_sections(tenant_id,handover_id,section_code,state) VALUES($1,$2,'questions','invalid')",[tenantA,handoverA])).rejects.toMatchObject({code:'23514'});
    await expect(admin.query("INSERT INTO watchbook_handover_sections(tenant_id,handover_id,section_code,exception_reason) VALUES($1,$2,'exceptions','short')",[tenantA,handoverA])).rejects.toMatchObject({code:'23514'});
    await expect(admin.query("INSERT INTO watchbook_handover_sections(tenant_id,handover_id,section_code,state,confirmed_by) VALUES($1,$2,'situation','confirmed',$3)",[tenantA,handoverA,userA])).rejects.toMatchObject({code:'23514'});
    await expect(admin.query('UPDATE operations_measures SET escalation_level=4 WHERE tenant_id=$1',[tenantA])).rejects.toMatchObject({code:'23514'});
    await expect(admin.query('UPDATE incidents SET escalation_level=4 WHERE tenant_id=$1',[tenantA])).rejects.toMatchObject({code:'23514'});
    await expect(admin.query("UPDATE incidents SET exception_reason='short' WHERE tenant_id=$1",[tenantA])).rejects.toMatchObject({code:'23514'});
  });

  it('allows the new sync receipt actions and rejects unknown actions or hashes',async()=>{
    for(const action of ['watchbook.task','watchbook.task.status','watchbook.incident','watchbook.handover.section','watchbook.escalation']){
      const row=(await admin.query<{action:string}>('INSERT INTO sync_receipts(tenant_id,user_id,mutation_id,action,payload_hash,status) VALUES($1,$2,$3,$4,$5,$6) RETURNING action',[tenantA,userA,randomUUID(),action,hash,'processing'])).rows[0];
      expect(row.action).toBe(action);
    }
    await expect(admin.query('INSERT INTO sync_receipts(tenant_id,user_id,mutation_id,action,payload_hash,status) VALUES($1,$2,$3,$4,$5,$6)',[tenantA,userA,randomUUID(),'watchbook.unknown',hash,'processing'])).rejects.toMatchObject({code:'23514'});
    await expect(admin.query('INSERT INTO sync_receipts(tenant_id,user_id,mutation_id,action,payload_hash,status) VALUES($1,$2,$3,$4,$5,$6)',[tenantA,userA,randomUUID(),'watchbook.task','not-a-hash','processing'])).rejects.toMatchObject({code:'23514'});
  });

  it('isolates both tables through RLS for a NOSUPERUSER NOBYPASSRLS role',async()=>{
    const role=(await admin.query<{rolsuper:boolean;rolbypassrls:boolean}>('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=$1',[roleName])).rows[0];
    expect(role).toEqual({rolsuper:false,rolbypassrls:false});

    await rls.query('SELECT set_config($1,$2,false)',['app.tenant_id',tenantA]);
    expect((await rls.query('SELECT id FROM watchbook_incident_links')).rows).toHaveLength(1);
    expect((await rls.query('SELECT id FROM watchbook_handover_sections')).rows).toHaveLength(3);
    await rls.query('SELECT set_config($1,$2,false)',['app.tenant_id',tenantB]);
    expect((await rls.query('SELECT id FROM watchbook_incident_links')).rows).toHaveLength(1);
    expect((await rls.query('SELECT id FROM watchbook_handover_sections')).rows).toHaveLength(1);

    await rls.query('SELECT set_config($1,$2,false)',['app.tenant_id',tenantA]);
    await expect(rls.query('INSERT INTO watchbook_incident_links(tenant_id,entry_id,incident_id) VALUES($1,$2,$3)',[tenantB,entryB,incidentB])).rejects.toMatchObject({code:'42501'});
    await expect(rls.query('INSERT INTO watchbook_handover_sections(tenant_id,handover_id) VALUES($1,$2)',[tenantB,handoverA])).rejects.toMatchObject({code:'42501'});
  });
});

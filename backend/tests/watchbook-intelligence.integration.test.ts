import pg from 'pg';
import {randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {afterAll,beforeAll,describe,expect,it} from '@jest/globals';

const databaseUrl=process.env.POSTGRES_TEST_DATABASE_URL;
if(databaseUrl)process.env.DATABASE_URL=databaseUrl;
if(!databaseUrl)console.warn('PostgreSQL watchbook-intelligence integration skipped: POSTGRES_TEST_DATABASE_URL is not set.');
const describePostgres=databaseUrl?describe:describe.skip;

const {runMigrations}=await import('../src/db/migration-runner.js');
const {withTenantContext}=await import('../src/db/pool.js');
const {csvCell}=await import('../src/services/reporting-domain.js');
const {
  buildReportSnapshot,getEscalationMonitor,getOverview,
  snapshotToCsv,snapshotToPdfLines,
}=await import('../src/services/watchbook-intelligence.js');
const {pdfReportLines}=await import('../src/services/pdf.js');
const {extractPdfText}=await import('./helpers/pdf-text.js');

type Seed={
  tenantA:string;tenantB:string;userA:string;userB:string;siteA:string;siteB:string;
  templateA:string;templateB:string;templateDelete:string;
  runA:string;runB:string;runDelete:string;runOwner:string;
};

describePostgres('Migration 081 Watchbook Intelligence – echte PostgreSQL-Integration',()=>{
  const suffix=randomUUID().replaceAll('-','').slice(0,12);
  const roleName=`securityops_wbi_p4_${suffix}`;
  const tenants:string[]=[];
  const filter={
    preset:'custom',from:'2026-11-24',to:'2026-11-30',compare:'false',
    granularity:'day',page:1,pageSize:25,
  } as never;
  let admin:pg.Client;
  let rls:pg.Client;
  let seed:Seed;

  const scope=(actions:string[],tenantId=seed.tenantA,siteId=seed.siteA)=>({
    tenantId,userId:seed.userA,siteIds:[siteId],scope:'tenant',actions,
  }) as never;

  async function makeTenant(label:string){
    const tenant=(await admin.query<{id:string}>(
      'INSERT INTO tenants(name) VALUES($1) RETURNING id',[`wbi-${label}-${suffix}`])).rows[0].id;
    tenants.push(tenant);
    const user=(await admin.query<{id:string}>(
      'INSERT INTO users(tenant_id,email,password_hash,role) VALUES($1,$2,$3,$4) RETURNING id',
      [tenant,`wbi-${label}-${suffix}@example.invalid`,'unused','operator'])).rows[0].id;
    const site=(await admin.query<{id:string}>(
      'INSERT INTO sites(tenant_id,name) VALUES($1,$2) RETURNING id',[tenant,`Objekt ${label}`])).rows[0].id;
    return {tenant,user,site};
  }

  beforeAll(async()=>{
    if(!databaseUrl)throw new Error('POSTGRES_TEST_DATABASE_URL is required');
    const migrationsPool=new pg.Pool({connectionString:databaseUrl});
    try{
      const migrationsDir=existsSync(resolve(process.cwd(),'migrations'))
        ?resolve(process.cwd(),'migrations'):resolve(process.cwd(),'backend/migrations');
      await runMigrations(migrationsPool,migrationsDir);
    }finally{await migrationsPool.end();}

    admin=new pg.Client({connectionString:databaseUrl});
    await admin.connect();
    const a=await makeTenant('a');
    const b=await makeTenant('b');
    const runOwner=(await admin.query<{id:string}>(
      'INSERT INTO users(tenant_id,email,password_hash,role) VALUES($1,$2,$3,$4) RETURNING id',
      [a.tenant,`wbi-owner-${suffix}@example.invalid`,'unused','operator'])).rows[0].id;

    const template=async(tenant:string,user:string,name:string)=>(await admin.query<{id:string}>(
      "INSERT INTO watchbook_report_templates(tenant_id,created_by,name,report_type,sections,filters,options) VALUES($1,$2,$3,'day','[\"summary\"]'::jsonb,'{}'::jsonb,'{}'::jsonb) RETURNING id",
      [tenant,user,name])).rows[0].id;
    const run=async(tenant:string,templateId:string|null,user:string,title:string,snapshot:unknown)=>(await admin.query<{id:string}>(
      "INSERT INTO watchbook_report_runs(tenant_id,template_id,report_type,created_by,title,filters,snapshot,status,file_name) VALUES($1,$2,'day',$3,$4,'{}'::jsonb,$5::jsonb,'ready','watchbook-day.pdf') RETURNING id",
      [tenant,templateId,user,title,JSON.stringify(snapshot)])).rows[0].id;

    const formulaSnapshot={
      report_type:'day',scope:'tenant',generated_at:'2026-11-30T09:00:00Z',
      period:{from:'2026-11-24',to:'2026-11-30'},
      overview:{kpis:{evil:{current:'=1+1'}},security:{status:'Datenlage unvollständig'},
        sources:{complete:false},integrity:{available:false}},
      anomalies:{items:[{title:'Technischer Defekt',rule:'Mindestens zwei Vorfälle gleicher Kategorie.'}]},
    };
    seed={
      tenantA:a.tenant,tenantB:b.tenant,userA:a.user,userB:b.user,siteA:a.site,siteB:b.site,
      templateA:await template(a.tenant,a.user,`A–Vorlage ${suffix}`),
      templateB:await template(b.tenant,b.user,`B–Vorlage ${suffix}`),
      templateDelete:await template(a.tenant,a.user,`Löschvorlage ${suffix}`),
      runA:await run(a.tenant,null,a.user,'Sicherheitslage – Nord',formulaSnapshot),
      runB:await run(b.tenant,null,b.user,'Sicherheitslage – Süd',formulaSnapshot),
      runDelete:await run(a.tenant,null,a.user,'Löschbericht',formulaSnapshot),
      runOwner,
    };
    seed.runDelete=(await admin.query<{id:string}>(`UPDATE watchbook_report_runs SET template_id=$2
      WHERE tenant_id=$1 AND id=$3 RETURNING id`,
      [seed.tenantA,seed.templateDelete,seed.runDelete])).rows[0].id;

    await admin.query(`CREATE ROLE ${roleName} NOLOGIN NOSUPERUSER NOBYPASSRLS`);
    await admin.query(`GRANT USAGE ON SCHEMA public TO ${roleName}`);
    await admin.query(`GRANT SELECT ON tenants,users,sites TO ${roleName}`);
    await admin.query(`GRANT SELECT,INSERT,UPDATE,DELETE ON watchbook_report_templates,watchbook_report_runs TO ${roleName}`);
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
      if(admin){
        await admin.query('SET session_replication_role = replica');
        for(const tenant of tenants)await admin.query('DELETE FROM tenants WHERE id=$1',[tenant]);
        await admin.query('RESET session_replication_role');
        await admin.query(`DROP OWNED BY ${roleName}`).catch(()=>undefined);
        await admin.query(`DROP ROLE IF EXISTS ${roleName}`).catch(()=>undefined);
        await admin.end();
      }
    }catch(error){
      console.error('watchbook-intelligence integration cleanup failed',error);
    }
  });

  it('vermerkt Migration 081 und erzwingt RLS mit tenant_isolation auf beiden Tabellen',async()=>{
    const migration=(await admin.query<{migration_id:string}>(
      'SELECT migration_id FROM securityops_migrations WHERE version=81')).rows[0];
    expect(migration.migration_id).toBe('081_watchbook_intelligence.sql');
    const tables=(await admin.query<{relname:string;relrowsecurity:boolean;relforcerowsecurity:boolean}>(`SELECT relname,relrowsecurity,relforcerowsecurity
      FROM pg_class WHERE relname IN ('watchbook_report_templates','watchbook_report_runs') ORDER BY relname`)).rows;
    expect(tables).toHaveLength(2);
    expect(tables.every(row=>row.relrowsecurity&&row.relforcerowsecurity)).toBe(true);
    const policies=(await admin.query<{tablename:string;policyname:string;using_expression:string;with_check_expression:string}>(`SELECT c.relname tablename,p.polname policyname,
        pg_get_expr(p.polqual,p.polrelid) using_expression,pg_get_expr(p.polwithcheck,p.polrelid) with_check_expression
      FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid
      WHERE p.polrelid IN ('public.watchbook_report_templates'::regclass,'public.watchbook_report_runs'::regclass)
      ORDER BY c.relname`)).rows;
    expect(policies).toHaveLength(2);
    for(const policy of policies){
      expect(policy.policyname).toBe('tenant_isolation');
      expect(policy.using_expression).toContain("current_setting('app.tenant_id'");
      expect(policy.with_check_expression).toContain("current_setting('app.tenant_id'");
    }
  });

  it('gibt der Objektleitung nur site-scoped Leserechte für die Auswertungen',async()=>{
    const grants=(await admin.query<{key:string;scope:string}>(`SELECT p.key,rp.scope FROM role_permissions rp
      JOIN permissions p ON p.id=rp.permission_id
      WHERE rp.role='watchbook_object_lead' AND p.key=ANY($1::text[]) ORDER BY p.key`,
      [['incidents:read','operations_measures:read','employees:read','reporting_intelligence:read','reports:read']])).rows;
    expect(grants.map(row=>row.key).sort()).toEqual([
      'employees:read','incidents:read','operations_measures:read','reporting_intelligence:read','reports:read',
    ]);
    expect(grants.every(row=>row.scope==='site')).toBe(true);
  });

  it('prüft zusammengesetzte FKs über Mandantengrenzen hinweg',async()=>{
    const constraints=(await admin.query<{conname:string;definition:string}>(`SELECT conname,pg_get_constraintdef(oid) definition
      FROM pg_constraint WHERE contype='f' AND conrelid IN
        ('public.watchbook_report_templates'::regclass,'public.watchbook_report_runs'::regclass)
      ORDER BY conname`)).rows;
    expect(constraints.map(row=>row.conname)).toEqual(expect.arrayContaining([
      'watchbook_report_templates_tenant_created_by_fk',
      'watchbook_report_runs_tenant_template_fk',
      'watchbook_report_runs_tenant_created_by_fk',
    ]));
    expect(constraints.find(row=>row.conname==='watchbook_report_runs_tenant_template_fk')?.definition)
      .toContain('SET NULL (template_id)');
    expect(constraints.find(row=>row.conname==='watchbook_report_runs_tenant_created_by_fk')?.definition)
      .toContain('SET NULL (created_by)');
    await expect(admin.query(`INSERT INTO watchbook_report_templates(tenant_id,created_by,name,report_type)
      VALUES($1,$2,$3,'day')`,[seed.tenantA,seed.userB,`Fremder Ersteller ${suffix}`])).rejects.toMatchObject({code:'23503'});
    await expect(admin.query(`INSERT INTO watchbook_report_runs(tenant_id,template_id,report_type,created_by,title)
      VALUES($1,$2,'day',$3,$4)`,[seed.tenantA,seed.templateB,seed.userA,`Fremde Vorlage ${suffix}`]))
      .rejects.toMatchObject({code:'23503'});
    await expect(admin.query(`INSERT INTO watchbook_report_runs(tenant_id,report_type,created_by,title)
      VALUES($1,'day',$2,$3)`,[seed.tenantA,seed.userB,`Fremder Ersteller ${suffix}`]))
      .rejects.toMatchObject({code:'23503'});
    await admin.query('DELETE FROM watchbook_report_templates WHERE id=$1',[seed.templateDelete]);
    const after=(await admin.query<{template_id:string|null}>(
      'SELECT template_id FROM watchbook_report_runs WHERE id=$1',[seed.runDelete])).rows[0];
    expect(after.template_id).toBeNull();
  });

  it('zeigt einer Nicht-Superuser-Rolle ausschließlich Zeilen des gesetzten Mandanten',async()=>{
    await rls.query('SELECT set_config($1,$2,false)',['app.tenant_id',seed.tenantA]);
    const templatesA=(await rls.query<{id:string;tenant_id:string}>('SELECT id,tenant_id FROM watchbook_report_templates')).rows;
    expect(templatesA.map(row=>row.id)).toContain(seed.templateA);
    expect(templatesA.map(row=>row.id)).not.toContain(seed.templateB);
    expect(templatesA.every(row=>row.tenant_id===seed.tenantA)).toBe(true);
    await expect(rls.query(`INSERT INTO watchbook_report_templates(tenant_id,created_by,name,report_type)
      VALUES($1,$2,$3,'day')`,[seed.tenantB,seed.userB,`RLS A nach B ${suffix}`]))
      .rejects.toMatchObject({code:'42501'});
    const runsA=(await rls.query<{id:string}>('SELECT id FROM watchbook_report_runs')).rows;
    expect(runsA.map(row=>row.id)).toContain(seed.runA);
    expect(runsA.map(row=>row.id)).not.toContain(seed.runB);

    await rls.query('SELECT set_config($1,$2,false)',['app.tenant_id',seed.tenantB]);
    const runsB=(await rls.query<{id:string}>('SELECT id FROM watchbook_report_runs')).rows;
    expect(runsB.map(row=>row.id)).toEqual([seed.runB]);
    const templatesB=(await rls.query<{id:string}>('SELECT id FROM watchbook_report_templates')).rows;
    expect(templatesB.map(row=>row.id)).toEqual([seed.templateB]);
    await rls.query('SELECT set_config($1,$2,false)',['app.tenant_id','']);
    const withoutContext=(await rls.query('SELECT id FROM watchbook_report_templates')).rows;
    expect(withoutContext).toHaveLength(0);
    await rls.query('SELECT set_config($1,$2,false)',['app.tenant_id',seed.tenantA]);
  });

  it('weist fehlende und leere Datenquellen nicht als erfolgreiche Sicherheitslage aus',async()=>{
    const restricted=await withTenantContext(seed.tenantA,
      ()=>getOverview(scope(['read']),filter));
    expect(restricted.sources).toMatchObject({entries:true,incidents:false,measures:false,
      handovers:false,integrity:false,complete:false});
    expect(restricted.security.status).toBe('Datenlage unvollständig');
    expect(restricted.kpis.incidents.available).toBe(false);
    expect(restricted.incidents.total).toBe(0);

    const empty=await withTenantContext(seed.tenantA,
      ()=>getOverview(scope(['read','incident:read','task:read','handover:read','integrity']),filter));
    expect(empty.sources.complete).toBe(true);
    expect(empty.sources.last_data_at).toBeNull();
    expect(empty.sources.stale).toBe(true);
    expect(empty.security.status).toBe('Datenlage unvollständig');
    expect(empty.security.reasons.join(' ')).toContain('Nicht alle Datenquellen');

    const deadlines=await withTenantContext(seed.tenantA,
      ()=>getEscalationMonitor(scope(['read','task:read','incident:read']),filter));
    expect(deadlines.items).toEqual([]);
    expect(deadlines.totals).toEqual({total:0,escalated:0,overdue:0,due_today:0,due_soon:0,unanswered:0});
    const snapshot=await withTenantContext(seed.tenantA,
      ()=>buildReportSnapshot(scope(['read']),filter,'management'));
    expect(snapshot.overview.security.status).toBe('Datenlage unvollständig');
  });

  it('exportiert einen gespeicherten Snapshot als BOM-CSV und UTF-8-PDF ohne Formeln',async()=>{
    const row=(await admin.query<{title:string;snapshot:Record<string,unknown>}>(
      'SELECT title,snapshot FROM watchbook_report_runs WHERE tenant_id=$1 AND id=$2',
      [seed.tenantA,seed.runA])).rows[0];
    expect(row.title).toBe('Sicherheitslage – Nord');
    const csv=snapshotToCsv(row.snapshot);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('\r\n');
    expect(csv).toContain('"evil";"\'=1+1"');
    expect(csv).toContain('"Sicherheitslage";"Datenlage unvollständig"');
    expect(csvCell('@SUM(A1)')).toBe('"\'@SUM(A1)"');

    const lines=snapshotToPdfLines(row.title,row.snapshot);
    expect(lines).toContain('Datenquellen vollständig: nein');
    const pdf=await pdfReportLines(lines);
    expect(pdf.subarray(0,4).toString()).toBe('%PDF');
    const extracted=await extractPdfText(pdf);
    expect(extracted.pageCount).toBeGreaterThan(0);
    expect(extracted.text).toContain('Sicherheitslage – Nord');
    expect(extracted.text).toContain('Datenlage unvollständig');
    expect(extracted.text).toContain('Technischer Defekt');
  });

  it('erlaubt das SET NULL des Berichtserstellers nach Migration 082',async()=>{
    // Der FK setzt created_by bei gelöschten Benutzern auf NULL; Migration 082
    // hat die Spalte dafür nullable gemacht. Ohne Ersteller bleibt der Bericht
    // in site-/own-Scopes gesperrt.
    const ownerRun=(await admin.query<{id:string}>(`INSERT INTO watchbook_report_runs
      (tenant_id,report_type,created_by,title) VALUES($1,'day',$2,$3) RETURNING id`,
      [seed.tenantA,seed.runOwner,`Owner–Bericht ${suffix}`])).rows[0].id;
    await expect(admin.query('DELETE FROM users WHERE id=$1',[seed.runOwner])).resolves.toMatchObject({rowCount:1});
    const run=(await admin.query<{created_by:string|null}>(
      'SELECT created_by FROM watchbook_report_runs WHERE id=$1',[ownerRun])).rows[0];
    expect(run.created_by).toBeNull();
  });
});

import pg from 'pg';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {afterAll,beforeAll,describe,expect,it} from '@jest/globals';

const migrationPath=join(process.cwd(),'migrations','077_customer_report_integrity_queue.sql');
const databaseUrl=process.env.POSTGRES_TEST_DATABASE_URL;
if(!databaseUrl)console.warn('PostgreSQL customer report migration integration skipped: POSTGRES_TEST_DATABASE_URL is not set.');
if(databaseUrl&&!process.env.DATABASE_URL)process.env.DATABASE_URL=databaseUrl;
const describePostgres=databaseUrl?describe:describe.skip;
/** Kommentierte Rollback-Hinweise zählen nicht als ausführbare Schemaänderung. */
const executable=(sql:string)=>sql.split('\n').filter(line=>!line.trimStart().startsWith('--')).join('\n');

describe('Kundenbericht-Integritätsmigration',()=>{
  it('legt die Prüfwarteschlange additiv ohne Datenänderung an',async()=>{
    const sql=await readFile(migrationPath,'utf8');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS customer_report_integrity_runs');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS customer_report_integrity_checks');
    expect(sql).toContain('FOREIGN KEY (tenant_id, created_by) REFERENCES users(tenant_id, id) ON DELETE RESTRICT');
    expect(sql).toContain('FOREIGN KEY (tenant_id, run_id) REFERENCES customer_report_integrity_runs');
    expect(sql).toContain('FOREIGN KEY (tenant_id, release_id) REFERENCES customer_report_releases');
    expect(sql).toContain('--   DROP TABLE IF EXISTS customer_report_integrity_checks;');
    expect(sql).toContain('--   DROP TABLE IF EXISTS customer_report_integrity_runs;');
    expect(executable(sql)).not.toMatch(/DROP TABLE|DROP COLUMN|TRUNCATE|DELETE FROM|UPDATE /i);
  });

  it('sichert Mandantentrennung und indiziert Queue sowie Scope',async()=>{
    const sql=await readFile(migrationPath,'utf8');
    expect(sql).toContain('customer_report_integrity_runs_tenant_started_idx');
    expect(sql).toContain('customer_report_integrity_runs_scope_idx');
    expect(sql).toContain('customer_report_integrity_checks_queue_idx');
    expect(sql).toContain('customer_report_integrity_checks_release_idx');
    for(const table of ['customer_report_integrity_runs','customer_report_integrity_checks']){
      expect(sql).toContain(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`);
      expect(sql).toContain(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`);
      expect(sql).toContain(`CREATE POLICY tenant_isolation ON ${table}`);
      expect(sql).toContain('tenant_id = NULLIF(current_setting(\'app.tenant_id\', true), \'\')::uuid');
    }
  });
});

describePostgres('angewandte Kundenbericht-Integritätsmigration',()=>{
  let client:pg.Client;

  beforeAll(async()=>{
    client=new pg.Client({connectionString:databaseUrl!});
    await client.connect();
  });

  afterAll(async()=>{
    await client?.end();
  });

  it('verifiziert RLS, composite FKs und Indizes im Katalog',async()=>{
    const tables=await client.query<{relname:string;relrowsecurity:boolean;relforcerowsecurity:boolean}>(
      `SELECT relname,relrowsecurity,relforcerowsecurity FROM pg_class
       WHERE relname=ANY($1::text[]) ORDER BY relname`,
      [['customer_report_integrity_runs','customer_report_integrity_checks']]);
    expect(tables.rows).toHaveLength(2);
    expect(tables.rows.every(row=>row.relrowsecurity&&row.relforcerowsecurity)).toBe(true);
    const policies=await client.query<{tablename:string;policyname:string}>(
      `SELECT tablename,policyname FROM pg_policies WHERE tablename=ANY($1::text[])`,
      [['customer_report_integrity_runs','customer_report_integrity_checks']]);
    expect(policies.rows).toHaveLength(2);
    expect(policies.rows.every(row=>row.policyname==='tenant_isolation')).toBe(true);
    const indexes=await client.query<{indexname:string}>(
      `SELECT indexname FROM pg_indexes WHERE tablename=ANY($1::text[])`,
      [['customer_report_integrity_runs','customer_report_integrity_checks']]);
    const names=indexes.rows.map(row=>row.indexname);
    for(const index of ['customer_report_integrity_runs_scope_idx','customer_report_integrity_runs_tenant_started_idx',
      'customer_report_integrity_checks_queue_idx','customer_report_integrity_checks_release_idx'])
      expect(names).toContain(index);
    const foreignKeys=await client.query<{parent:string;child:string;action:string}>(
      `SELECT parent.relname AS parent,child.relname AS child,c.confdeltype AS action
       FROM pg_constraint c
       JOIN pg_class child ON child.oid=c.conrelid
       JOIN pg_class parent ON parent.oid=c.confrelid
       WHERE c.contype='f' AND child.relname=ANY($1::text[])
         AND c.conkey[1]=(SELECT attnum FROM pg_attribute WHERE attrelid=child.oid AND attname='tenant_id')`,
      [['customer_report_integrity_runs','customer_report_integrity_checks']]);
    expect(foreignKeys.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({parent:'users',child:'customer_report_integrity_runs',action:'r'}),
      expect.objectContaining({parent:'customer_report_releases',child:'customer_report_integrity_checks'}),
      expect.objectContaining({parent:'customer_report_integrity_runs',child:'customer_report_integrity_checks'}),
    ]));
  });
});

import {randomUUID} from 'node:crypto';
import {expect,test} from '@playwright/test';
import {
  adminEmail,adminPassword,apiBase,createIsolatedSite,decommissionSite,email,fixture,hasPath,
  loginApi,loginUi,openApiPaths,password,readJson,type Session,
} from './helpers/operative-e2e';

/**
 * Wachbuch: echte API-Schreibzugriffe im isolierten Fixture-Tenant und eine
 * Browserabnahme der professionellen Oberfläche. Es werden keine Demo-Daten
 * oder UI-Mocks verwendet; der Eintrag bleibt als revisionssicherer Beleg.
 */
test.skip(process.env.E2E_FIXTURE!=='isolated',
  'Nur gegen den isolierten Fixture-Tenant ausführen (E2E_FIXTURE=isolated).');
test.skip(!email||!password,'Set E2E_EMAIL and E2E_PASSWORD to run the watchbook E2E tests.');

const runId=`${Date.now().toString(36)}${randomUUID().slice(0,6)}`;
const subject=`E2E Wachbuch ${runId}`;
let admin:Session;
let siteId='';
let entryId='';
let measureId='';

test.beforeAll(async({request,playwright})=>{
  const ready=await request.get(`${apiBase}/ready`);
  expect(ready.ok(),`Backend ${apiBase}/ready nicht bereit: HTTP ${ready.status()}`).toBeTruthy();
  const paths=await openApiPaths(request);
  const documented=hasPath(paths,'/watchbook/summary','get')
    &&hasPath(paths,'/watchbook/export','get')
    &&hasPath(paths,'/watchbook/measures','post')
    &&hasPath(paths,'/watchbook/entries/{id}/documents','post')
    &&hasPath(paths,'/watchbook/entries/{id}/handover-links','post');
  test.skip(!documented,'SKIP: neue Wachbuch-Endpunkte fehlen in /api/openapi.json');
  admin=await loginApi(playwright,adminEmail,adminPassword,'playwright-watchbook-admin');
  expect(admin.tenantId,`Admin-Mandant entspricht nicht dem Fixture-Tenant: ${admin.tenantId}`).toBe(fixture.tenantId);
  siteId=await createIsolatedSite(admin,'Watchbuch',runId);
  const categories=await readJson(await admin.context.get('/api/v1/watchbook/categories',{headers:admin.headers}),'Wachbuchkategorien');
  let categoryId=String(categories[0]?.id??'');
  if(!categoryId){
    const category=await readJson(await admin.context.post('/api/v1/watchbook/categories',{
      headers:admin.headers,data:{code:`e2e_wb_${runId.toLowerCase()}`,name:`E2E Kategorie ${runId}`},
    }),'Wachbuchkategorie anlegen');
    categoryId=String(category.id);
  }
  const priorities=await readJson(await admin.context.get('/api/v1/watchbook/priorities',{headers:admin.headers}),'Wachbuchprioritäten');
  if(!priorities.some((priority:Record<string,unknown>)=>priority.code==='high')){
    const priority=await admin.context.post('/api/v1/watchbook/priorities',{
      headers:admin.headers,data:{code:'high',name:'Hoch',rank:2,color:'#dc2626'},
    });
    expect([201,409]).toContain(priority.status(),`Priorität anlegen: HTTP ${priority.status()}`);
  }
  const created=await readJson(await admin.context.post('/api/v1/watchbook/entries',{
    headers:admin.headers,
    data:{
      site_id:siteId,category_id:categoryId,priority_code:'high',
      subject,content:`Revisionssicherer E2E-Beleg ${runId}`,client_entry_id:randomUUID(),
    },
  }),'Wachbucheintrag anlegen');
  entryId=String(created.entry?.id??created.id);
  expect(entryId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
});

test.afterAll(async()=>{
  if(admin){
    if(measureId){
      const cancelled=await admin.context.patch(`/api/v1/watchbook/measures/${measureId}`,{
        headers:admin.headers,data:{status:'cancelled',completion_comment:`E2E-Cleanup ${runId}`},
      });
      if(![200,404].includes(cancelled.status()))console.warn(`Cleanup Maßnahme ${measureId}: HTTP ${cancelled.status()}`);
    }
    if(siteId)await decommissionSite(admin,siteId,`Watchbuch ${runId}`);
  }
  await admin?.context.dispose();
});

test('Kennzahlen, Filter und Export nutzen den echten Eintragsbestand',async()=>{
  const summary=await readJson(await admin.context.get('/api/v1/watchbook/summary',{headers:admin.headers}),'Wachbuch-Kennzahlen');
  expect(Number(summary.total_entries)).toBeGreaterThan(0);
  expect(Number(summary.entries_today)).toBeGreaterThan(0);
  const list=await admin.context.get(`/api/v1/watchbook/entries?q=${encodeURIComponent(subject)}&pageSize=25`,{headers:admin.headers});
  const rows=await readJson(list,'Gefilterte Wachbucheinträge');
  expect(rows.map((row:Record<string,unknown>)=>row.id)).toContain(entryId);
  expect(Number(list.headers()['x-total-count'])).toBeGreaterThanOrEqual(1);
  const csv=await admin.context.get(`/api/v1/watchbook/export?format=csv&report=history&q=${encodeURIComponent(subject)}`,{headers:admin.headers});
  expect(csv.status()).toBe(200);
  expect(await csv.text()).toContain(subject);
  const integrity=await readJson(await admin.context.get('/api/v1/watchbook/integrity',{headers:admin.headers}),'Integritätsprüfung');
  expect(integrity.valid).toBe(true);
  expect(Number(integrity.checked_entries)).toBeGreaterThan(0);
});

test('Maßnahmen werden als Watchbuch-Quelle mit Historie angelegt',async()=>{
  const created=await readJson(await admin.context.post('/api/v1/watchbook/measures',{
    headers:admin.headers,data:{entry_id:entryId,title:`E2E Maßnahme ${runId}`,priority:'high',status:'open'},
  }),'Maßnahme anlegen');
  measureId=String(created.id);
  expect(created.source_type).toBe('watchbook');
  const changed=await readJson(await admin.context.patch(`/api/v1/watchbook/measures/${measureId}`,{
    headers:admin.headers,data:{status:'in_progress'},
  }),'Maßnahme aktualisieren');
  expect(changed.status).toBe('in_progress');
  const history=await readJson(await admin.context.get(`/api/v1/watchbook/measures/${measureId}/history`,{headers:admin.headers}),'Maßnahmenhistorie');
  expect(history.map((row:Record<string,unknown>)=>row.event_type)).toEqual(expect.arrayContaining(['created','status_changed']));
});

test('Die Oberfläche zeigt echte Einträge und die Verknüpfungsdialoge',async({page})=>{
  await loginUi(page,email,password);
  await page.goto('/watchbook');
  await expect(page.getByRole('heading',{name:'Digitales Wachbuch'})).toBeVisible();
  await page.getByLabel('Freitext').fill(subject);
  const row=page.getByRole('row').filter({hasText:subject});
  await expect(row).toBeVisible();
  await row.getByRole('button',{name:'Details'}).click();
  await expect(page.getByRole('heading',{name:'Maßnahmen'})).toBeVisible();
  await expect(page.getByText('Anhänge aus dem DMS')).toBeVisible();
  await expect(page.getByRole('heading',{name:'Schichtübergaben'})).toBeVisible();
});

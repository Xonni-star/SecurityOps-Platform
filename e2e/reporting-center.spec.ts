import {expect,test} from '@playwright/test';
import {
  adminEmail,adminPassword,foreignEmail,foreignPassword,loginApi,loginUi,permissionList,readJson,viewerEmail,
} from './helpers/operative-e2e';

const email=process.env.E2E_EMAIL;
const password=process.env.E2E_PASSWORD;

function requireFixtureCredentials(){
  if(!email||!password)throw new Error('OPEN: E2E_EMAIL and E2E_PASSWORD are required');
  return {email,password};
}

async function login(page:import('@playwright/test').Page){
  const credentials=requireFixtureCredentials();
  await loginUi(page,credentials.email,credentials.password);
}

function consoleErrors(page:import('@playwright/test').Page){
  const errors:string[]=[];
  page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
  page.on('pageerror',error=>errors.push(error.message));
  return errors;
}

test.describe('Reporting-Zentrum',()=>{
  test('zeigt den zentralen Filter, Live-Module und auditierte Exporte',async({page})=>{
    const errors=consoleErrors(page);
    await login(page);

    await page.goto('/reports');
    await expect(page.getByRole('heading',{name:'Reporting-Zentrum'})).toBeVisible();
    await expect(page.getByRole('heading',{name:'Management-Dashboard'})).toBeVisible();
    await expect(page.getByRole('heading',{name:'Zentraler Filter'})).toBeVisible();
    await expect(page.getByRole('heading',{name:'Verteilungen und Verläufe'})).toBeVisible();
    await expect(page.getByRole('heading',{name:'Module',exact:true})).toBeVisible();
    await expect(page.getByRole('heading',{name:'A Schicht- und Dienstplanung'})).toBeVisible();
    await expect(page.getByRole('heading',{name:'M Audit und Exporte'})).toBeVisible();
    await expect(page.getByRole('button',{name:'XLSX exportieren'})).toBeVisible();

    await page.locator('#reporting-filter').getByLabel('Von',{exact:true}).fill('2026-11-01');
    await page.locator('#reporting-filter').getByLabel('Bis',{exact:true}).fill('2026-11-30');
    await page.getByRole('button',{name:'Filter anwenden'}).click();
    await expect(page.locator('#reporting-dashboard').getByText(/Zeitraum: 2026-11-01 bis 2026-11-30/)).toBeVisible();
    await expect(page.locator('#reporting-filter').getByText(/Zeitraum: 2026-11-01 bis 2026-11-30/)).toBeVisible();

    for(const format of ['csv','pdf','xlsx']){
      const response=await page.request.get(`/api/v1/reports/center/export?module=documents&format=${format}&from=2026-11-01&to=2026-11-30`);
      expect(response.status()).toBe(200);
      expect(response.headers()['x-report-row-count']).toBeDefined();
      expect(response.headers()['x-report-truncated']).toBeDefined();
      expect(response.headers()['content-disposition']).toContain('reporting-documents-2026-11-01-bis-2026-11-30');
    }
    expect(errors).toEqual([]);
  });

  test('öffnet KPIs und Verteilungen als gefilterte Drilldowns',async({page})=>{
    const errors=consoleErrors(page);
    await login(page);
    await page.goto('/reports?modul=documents&von=2026-11-01&bis=2026-11-30');
    const kpi=page.locator('.ops-kpi-button').first();
    await expect(kpi).toBeVisible();
    await expect(kpi).toContainText('Vorperiode');
    const before=page.url();
    await kpi.click();
    await expect(page).toHaveURL(/modul=/);
    await expect(page.locator('#reporting-detail')).toBeVisible();
    await expect(page.locator('#reporting-detail h3')).toBeFocused();
    await page.goBack();
    await expect(page).toHaveURL(before);
    const chartButton=page.locator('.ops-chart-row').first();
    if(await chartButton.count()){
      await chartButton.click();
      await expect(page).toHaveURL(/status=/);
    }
    expect(errors).toEqual([]);
  });

  test('normalisiert Deep-Links, erlaubt unbekanntes Modul nicht als Datenquelle und bleibt paging-fähig',async({page})=>{
    const errors=consoleErrors(page);
    await login(page);
    await page.goto('/reports?module=documents&from=2026-11-01&to=2026-11-30&seite=0&groesse=7');
    await expect(page).toHaveURL(/modul=documents/);
    await expect(page).not.toHaveURL(/from=/);
    await expect(page).not.toHaveURL(/seite=0/);
    await expect(page.locator('#reporting-detail')).toBeVisible();

    await page.goto('/reports?modul=unknown-slug&von=2026-11-01');
    await expect(page).toHaveURL(/modul=[a-z]+/);
    await expect(page.locator('#reporting-detail')).toBeVisible();

    const overview=await readJson(await page.request.get('/api/v1/reports/center/overview?from=2026-11-01&to=2026-11-30'),'overview');
    const module=String((overview.modules as Record<string,unknown>[])[0]?.slug??'documents');
    const detail=await readJson(await page.request.get(`/api/v1/reports/center/modules/${module}?from=2026-11-01&to=2026-11-30`),'detail');
    await page.goto(`/reports?modul=${module}&von=2026-11-01&bis=2026-11-30`);
    const navigation=page.locator('#reporting-detail [aria-label="Seitennavigation"]');
    await expect(navigation).toBeVisible();
    if(Number(detail.page_count??0)>1){
      const request=page.waitForRequest(url=>new URL(url.url()).searchParams.get('page')==='2');
      await navigation.getByRole('button',{name:'Weiter'}).click();
      expect((await request).url()).toContain('page=2');
      await expect(page).toHaveURL(/seite=2/);
    }else{
      await expect(navigation.getByRole('button',{name:'Weiter'})).toBeDisabled();
    }
    await page.locator('#reporting-filter').getByLabel('Einträge je Seite').selectOption('50');
    await page.getByRole('button',{name:'Filter anwenden'}).click();
    await expect(page).toHaveURL(/groesse=50/);
    expect(errors).toEqual([]);
  });

  test('prüft echte Rollen und die 13 Module über dieselben Berechtigungswege',async({playwright})=>{
    const credentials=requireFixtureCredentials();
    const sessions=[
      await loginApi(playwright,credentials.email,credentials.password,'reporting-operator'),
      await loginApi(playwright,viewerEmail,credentials.password,'reporting-viewer'),
      await loginApi(playwright,adminEmail,adminPassword,'reporting-admin'),
    ];
    for(const session of sessions){
      expect(permissionList(session)).toContain('reports:read');
      const overview=await readJson(await session.context.get('/api/v1/reports/center/overview'),'overview');
      expect(overview.modules).toHaveLength(13);
      for(const module of overview.modules as Record<string,unknown>[]){
        const slug=String(module.slug);
        const response=await session.context.get(`/api/v1/reports/center/modules/${slug}`);
        expect(response.status(),slug).toBeLessThan(400);
        expect(module.own_scope).toBe(false);
        expect(Array.isArray(module.allowed_scopes)).toBe(true);
      }
      const exportResponse=await session.context.get('/api/v1/reports/center/export?module=documents&format=csv');
      expect(exportResponse.status()).toBe(200);
    }
  });

  test('verhindert mandantenübergreifende IDs und manipulierte Modul-Deeplinks',async({playwright})=>{
    const credentials=requireFixtureCredentials();
    const own=await loginApi(playwright,credentials.email,credentials.password,'reporting-own');
    const foreign=await loginApi(playwright,foreignEmail,foreignPassword,'reporting-foreign');
    expect(foreign.tenantId).not.toBe(own.tenantId);
    const sites=await readJson(await foreign.context.get('/api/v1/sites'),'foreign sites') as Record<string,unknown>[];
    const foreignSite=String(sites[0]?.id??'');
    test.skip(!foreignSite,'Der Fremdmandant liefert kein Objekt für den Grenztest.');

    const scoped=await readJson(await own.context.get(
      `/api/v1/reports/center/modules/documents?site_id=${foreignSite}`),'foreign site filter');
    expect(Number(scoped.total??0)).toBe(0);
    const malformed=await own.context.get('/api/v1/reports/center/modules/documents?site_id=not-a-uuid');
    expect(malformed.status()).toBe(400);
    const unknownModule=await own.context.get('/api/v1/reports/center/modules/unknown-slug');
    expect(unknownModule.status()).toBe(400);
    const unknownExport=await own.context.get('/api/v1/reports/center/export?module=unknown-slug&format=csv');
    expect(unknownExport.status()).toBe(400);
  });

  const roles=[
    {label:'Administrator',email:adminEmail,password:adminPassword,slug:'admin'},
    {label:'Einsatzleiter (Operator-Proxy)',email:email!,password:password!,slug:'operator'},
    {label:'Standortverantwortlicher (Viewer-Proxy)',email:viewerEmail,password:password!,slug:'viewer'},
  ];
  for(const role of roles){
    for(const viewport of [{width:1440,height:900,label:'Desktop'},{width:768,height:1024,label:'Tablet'},{width:390,height:844,label:'Smartphone'}]){
      test(`bleibt für ${role.label} auf ${viewport.label} brechenfrei nutzbar`,async({page})=>{
        const errors=consoleErrors(page);
        await page.setViewportSize({width:viewport.width,height:viewport.height});
        await loginUi(page,role.email,role.password);
        await page.goto('/reports');
        for(const id of ['#reporting-dashboard','#reporting-filter','#reporting-analytics','#reporting-modules','#reporting-detail','#reporting-legacy-exports']){
          await expect(page.locator(id)).toBeVisible();
        }
        await expect(page.getByRole('button',{name:'XLSX exportieren'})).toBeVisible();
        expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
        await page.screenshot({
          path:`docs/QA/screenshots/reporting-center-${role.slug}-${viewport.label.toLowerCase()}.png`,
          fullPage:false,
        });
        expect(errors).toEqual([]);
      });
    }
  }
});

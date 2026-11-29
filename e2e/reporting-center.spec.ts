import {expect,test} from '@playwright/test';

const email=process.env.E2E_EMAIL;
const password=process.env.E2E_PASSWORD;

function requireFixtureCredentials(){
  if(!email||!password)throw new Error('OPEN: E2E_EMAIL and E2E_PASSWORD are required');
  return {email,password};
}

async function login(page:import('@playwright/test').Page){
  const credentials=requireFixtureCredentials();
  await page.goto('/login');
  await page.getByLabel('E-Mail-Adresse').fill(credentials.email);
  await page.getByLabel('Passwort').fill(credentials.password);
  await page.getByRole('button',{name:'Anmelden'}).click();
  await expect(page).toHaveURL('/');
}

test.describe('Reporting-Zentrum',()=>{
  test('zeigt den zentralen Filter, Live-Module und auditierte Exporte',async({page})=>{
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
    }
  });

  test('öffnet KPIs und Verteilungen als gefilterte Drilldowns',async({page})=>{
    await login(page);
    await page.goto('/reports?modul=documents&von=2026-11-01&bis=2026-11-30');
    const kpi=page.locator('.ops-kpi-button').first();
    await expect(kpi).toBeVisible();
    await expect(kpi).toContainText('Vorperiode');
    await kpi.click();
    await expect(page).toHaveURL(/modul=/);
    await expect(page.locator('#reporting-detail')).toBeVisible();
    const chartButton=page.locator('.ops-chart-row').first();
    if(await chartButton.count()){
      await chartButton.click();
      await expect(page).toHaveURL(/status=/);
    }
  });

  test('bleibt auf Tablet brechenfrei nutzbar',async({page})=>{
    await page.setViewportSize({width:768,height:1024});
    await login(page);
    await page.goto('/reports');
    await expect(page.getByRole('heading',{name:'Reporting-Zentrum'})).toBeVisible();
    await expect(page.getByRole('heading',{name:'Module',exact:true})).toBeVisible();
    await expect(page.getByRole('button',{name:'XLSX exportieren'})).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
    await page.screenshot({path:'docs/QA/screenshots/reporting-center-tablet.png',fullPage:false});
  });

  test('bleibt auf Smartphones brechenfrei nutzbar',async({page})=>{
    await page.setViewportSize({width:390,height:844});
    await login(page);
    await page.goto('/reports');
    await expect(page.getByRole('heading',{name:'Reporting-Zentrum'})).toBeVisible();
    await expect(page.locator('.ops-kpi-button').first()).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
    await page.screenshot({path:'docs/QA/screenshots/reporting-center-mobile.png',fullPage:false});
  });
});

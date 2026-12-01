import {randomUUID} from 'node:crypto';
import {expect,test,type Page} from '@playwright/test';
import {
  adminEmail,adminPassword,berlinDate,foreignEmail,foreignPassword,loginApi,permissionList,
  readJson,type Session,viewerEmail,
} from './helpers/operative-e2e';

/**
 * 14 E2E-Szenarien für P15. Alle Erwartungen stammen aus echten API-Antworten
 * oder echtem DOM; es gibt keine Test-Fixtures mit erfundenen Kennzahlen.
 */
const runId=randomUUID().slice(0,8);
const managerEmail=`reporting-intelligence-${runId}@example.invalid`;
const managerPassword=`Intelligence-${runId}-2026!`;
const uiPassword=process.env.E2E_PASSWORD??managerPassword;
const from=berlinDate(-29);
const to=berlinDate(0);
const filters={from,to,view:'zeitraum'};
const query=new URLSearchParams(filters).toString();

type Row=Record<string,any>;
let admin:Session;
let manager:Session;
let viewer:Session;
let foreign:Session;
let managerUserId='';
const scheduleIds:string[]=[];
const thresholdIds:string[]=[];

function consoleErrors(page:Page){
  const errors:string[]=[];
  page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
  page.on('pageerror',error=>errors.push(error.message));
  return errors;
}

/** Übernimmt die API-Sitzung in den Browser, ohne die UI erneut anzumelden.
 *  Damit bleibt der Login-Rate-Limit auch bei 14 Szenarien stabil. */
async function adoptSession(page:Page,session:Session):Promise<void>{
  const cookies=await session.context.cookies();
  await page.context().addCookies(cookies.map(cookie=>({
    name:cookie.name,value:cookie.value,domain:cookie.domain,path:cookie.path,
    expires:cookie.expires,httpOnly:cookie.httpOnly,secure:cookie.secure,
    sameSite:cookie.sameSite==='Strict'||cookie.sameSite==='None'?cookie.sameSite:'Lax',
  })));
  await page.addInitScript((user:Record<string,unknown>)=>{
    localStorage.setItem('securityops_authenticated','true');
    localStorage.setItem('securityops_user',JSON.stringify(user));
  },session.user as Record<string,unknown>);
}

async function createManager(session:Session):Promise<void>{
  const response=await session.context.post('/api/v1/auth/accounts',{
    headers:session.headers,
    data:{email:managerEmail,password:managerPassword,role:'reporting_manager'},
  });
  const body=await response.text();
  expect(response.status(),`Fachrolle anlegen: HTTP ${response.status()} ${body}`).toBe(201);
  managerUserId=String((JSON.parse(body) as Row).id??'');
  expect(managerUserId).toBeTruthy();
}

async function moduleSlug(session:Session):Promise<string>{
  const data=await readJson(await session.context.get('/api/v1/reports/intelligence/modules'),'Module');
  const slug=String(data.modules?.[0]?.slug??'');
  expect(slug).toBeTruthy();
  return slug;
}

async function firstKpi(session:Session){
  const data=await readJson(await session.context.get(`/api/v1/reports/intelligence/management?${query}`),'Ampel');
  const items=(data.items??[]) as Row[];
  expect(items.length).toBeGreaterThan(0);
  const breaching=items.find(item=>Number(item.value)>0.01)??items[0];
  const value=Number(breaching.value??0);
  return value>0.01
    ?{kpi_id:String(breaching.kpi_id),mode:'absolute',operator:'gt',threshold:0.01,severity:'warning',enabled:true}
    :{kpi_id:String(breaching.kpi_id),mode:'absolute',operator:'lt',threshold:1,severity:'warning',enabled:true};
}

async function createThreshold(session:Session){
  const body=await firstKpi(session);
  const response=await session.context.post('/api/v1/reports/intelligence/thresholds',{
    headers:session.headers,data:body,
  });
  const row=await readJson(response,'Schwellenwert');
  thresholdIds.push(String(row.id));
  return row;
}

async function createSchedule(session:Session,slug:string,label:string){
  const response=await session.context.post('/api/v1/reports/intelligence/schedules',{
    headers:session.headers,
    data:{
      name:`E2E Intelligence ${label} ${runId}`.slice(0,200),modules:[slug],format:'pdf',frequency:'daily',
      hour:8,minute:0,weekday:null,day_of_month:null,timezone:'Europe/Berlin',
      filters,recipient_user_ids:[managerUserId],site_id:null,enabled:true,
    },
  });
  const row=await readJson(response,'Berichtsplan');
  scheduleIds.push(String(row.id));
  return row;
}

async function runScheduleOnce(session:Session,scheduleId:string,key:string){
  const response=await session.context.post(`/api/v1/reports/intelligence/schedules/${scheduleId}/run`,{
    headers:session.headers,data:{idempotency_key:key},
  });
  return readJson(response,'Berichtlauf');
}

test.beforeAll(async({playwright})=>{
  admin=await loginApi(playwright,adminEmail,adminPassword,'intelligence-e2e-admin');
  await createManager(admin);
  manager=await loginApi(playwright,managerEmail,managerPassword,'intelligence-e2e-manager');
  viewer=await loginApi(playwright,viewerEmail,uiPassword,'intelligence-e2e-viewer');
  foreign=await loginApi(playwright,foreignEmail,foreignPassword,'intelligence-e2e-foreign');
});

test.afterAll(async()=>{
  for(const id of scheduleIds){
    const response=await manager.context.delete(`/api/v1/reports/intelligence/schedules/${id}`,
      {headers:manager.headers});
    if(response.status()!==204)console.warn(`Cleanup Berichtsplan ${id}: HTTP ${response.status()}`);
  }
  for(const id of thresholdIds){
    await manager.context.patch(`/api/v1/reports/intelligence/thresholds/${id}`,{
      headers:manager.headers,data:{enabled:false},
    });
  }
});

test.describe('Reporting Intelligence & Management Center',()=>{
  test('01: In-Page-Ansicht wechselt ohne Verlust von Filtern und Deep-Links',async({page})=>{
    const errors=consoleErrors(page);
    await adoptSession(page,manager);
    await page.goto(`/reports?${query}`);
    await expect(page.getByRole('heading',{name:'Reporting-Zentrum'})).toBeVisible();
    await expect(page.getByRole('heading',{name:'Management-Dashboard'})).toBeVisible();
    await expect(page).not.toHaveURL(/ansicht=intelligence/);
    const views=page.getByRole('navigation',{name:'Reporting-Ansichten'});
    await views.getByRole('button',{name:'Intelligence & Management',exact:true}).click();
    await expect(page).toHaveURL(/ansicht=intelligence/);
    await expect(page).toHaveURL(/von=2026-|bis=2026-/);
    await expect(page.getByRole('heading',{name:/Management-Ampel/})).toBeVisible();
    await views.getByRole('button',{name:'Reporting-Zentrum',exact:true}).click();
    await expect(page).not.toHaveURL(/ansicht=intelligence/);
    await expect(page.getByRole('heading',{name:'Zentraler Filter'})).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('02: Ampel und 27 KPIs entstehen aus echten Dashboardwerten',async({page})=>{
    const errors=consoleErrors(page);
    const data=await readJson(await manager.context.get(`/api/v1/reports/intelligence/management?${query}`),'Ampel');
    expect(['green','amber','red','keine_daten']).toContain(data.overall);
    expect(data.counts).toMatchObject({green:expect.any(Number),amber:expect.any(Number),red:expect.any(Number)});
    expect(data.items).toHaveLength(27);
    for(const item of data.items as Row[]){
      expect(item).toMatchObject({kpi_id:expect.any(String),value:expect.any(Number),
        previous_value:expect.any(Number),level:expect.stringMatching(/green|amber|red/),
        reasons:expect.any(Array),drilldown:expect.stringContaining('/api/v1/reports/center/')});
    }
    await adoptSession(page,manager);
    await page.goto(`/reports?ansicht=intelligence&${query}`);
    await expect(page.locator('#intelligence-ampel')).toBeVisible();
    await expect(page.locator('#intelligence-ampel .ops-kpi')).toHaveCount(4);
    expect(errors).toEqual([]);
  });

  test('03: Fachrolle konfiguriert Schwellenwerte validiert und auditiert',async()=>{
    expect(permissionList(manager)).toContain('reporting_intelligence:read');
    expect(permissionList(manager)).toContain('reporting_intelligence:write');
    const body=await firstKpi(manager);
    const invalid=await manager.context.post('/api/v1/reports/intelligence/thresholds',{
      headers:manager.headers,data:{...body,threshold:-1},
    });
    expect(invalid.status()).toBe(400);
    const created=await createThreshold(manager);
    expect(created).toMatchObject({kpi_id:body.kpi_id,mode:body.mode,operator:body.operator,enabled:true});
    const duplicate=await createThreshold(manager);
    expect(String(duplicate.id)).toBe(String(created.id));
    const disabled=await readJson(await manager.context.patch(
      `/api/v1/reports/intelligence/thresholds/${created.id}`,
      {headers:manager.headers,data:{enabled:false}}),'Schwellenwert deaktivieren');
    expect(disabled.enabled).toBe(false);
  });

  test('04: Anomalie-Erkennung ist idempotent und Statuswechsel revisionspflichtig',async()=>{
    await createThreshold(admin);
    const first=await readJson(await admin.context.post(
      `/api/v1/reports/intelligence/anomalies/detect?${query}`,
      {headers:admin.headers,data:{}}),'Erkennung');
    expect(first.detected).toBeGreaterThan(0);
    const second=await readJson(await admin.context.post(
      `/api/v1/reports/intelligence/anomalies/detect?${query}`,
      {headers:admin.headers,data:{}}),'Wiederholte Erkennung');
    expect(new Set((second.rows as Row[]).map(row=>row.source_key)).size).toBe(second.rows.length);
    const kpiId=String(first.rows[0].kpi_id);
    const list=await readJson(await admin.context.get(
      `/api/v1/reports/intelligence/anomalies?kpi_id=${kpiId}&page_size=100`),'Auffälligkeiten');
    const matching=(list.rows as Row[]).find(row=>String(row.kpi_id)===kpiId);
    expect(matching).toBeTruthy();
    const changed=await readJson(await admin.context.patch(
      `/api/v1/reports/intelligence/anomalies/${matching!.id}`,
      {headers:admin.headers,data:{status:'acknowledged',note:'E2E geprüft'}}),'Statuswechsel');
    expect(changed.status).toBe('acknowledged');
    expect(String(changed.details.status_note)).toBe('E2E geprüft');
  });

  test('05: Trends nutzen echte Tageswerte und weisen unzureichende Daten aus',async()=>{
    const slug=await moduleSlug(manager);
    const short=await readJson(await manager.context.get(
      `/api/v1/reports/intelligence/trends?module=${slug}&from=${to}&to=${to}`),'Kurzreihe');
    expect(short.analysis.data_points).toBeLessThan(7);
    expect(short.analysis.forecast).toEqual([]);
    expect(String(short.analysis.message)).toMatch(/mindestens sieben/);
    const full=await readJson(await manager.context.get(
      `/api/v1/reports/intelligence/trends?module=${slug}&${query}`),'Trend');
    expect(full.series).toBeInstanceOf(Array);
    expect(['steigend','fallend','stabil','unzureichend']).toContain(full.analysis.trend);
    if(full.analysis.data_points>=7){
      expect(full.analysis.forecast).toHaveLength(7);
      expect(full.analysis.forecast[0]).toMatchObject({label:expect.any(String),value:expect.any(Number),
        lower:expect.any(Number),upper:expect.any(Number)});
    }
  });

  test('06: Kunden- und Objektvergleich bleibt gefiltert und drilldown-fähig',async({page})=>{
    const slug=await moduleSlug(manager);
    for(const dimension of ['site','customer']){
      const data=await readJson(await manager.context.get(
        `/api/v1/reports/intelligence/benchmark?module=${slug}&dimension=${dimension}&${query}`),
      `Vergleich ${dimension}`);
      expect(data.dimension).toBe(dimension);
      expect(data.rows).toBeInstanceOf(Array);
      for(const row of data.rows as Row[]){
        expect(row.drilldown).toContain(`/api/v1/reports/center/modules/${slug}?`);
        expect(row.drilldown).toContain(dimension==='site'?'site_id=':'customer_id=');
        expect(row.rank).toBeGreaterThan(0);
      }
    }
    await adoptSession(page,manager);
    await page.goto(`/reports?ansicht=intelligence&modul=${slug}&${query}`);
    await expect(page.locator('#intelligence-benchmark')).toBeVisible();
    await page.getByLabel('Vergleichsdimension').selectOption('customer');
    const section=page.locator('#intelligence-benchmark');
    await expect(section).toContainText(/Gruppen/);
    if(await section.getByRole('table').count()){
      await expect(section.getByRole('table')).toHaveAttribute('aria-label','Vergleich nach Kunde');
    }else{
      await expect(section.getByText(/keine vergleichbaren Gruppen/)).toBeVisible();
    }
  });

  test('07: Berichtsplan speichert echten Filterkontext und geprüfte Empfänger',async()=>{
    const slug=await moduleSlug(manager);
    const schedule=await createSchedule(manager,slug,'plan');
    expect(schedule).toMatchObject({format:'pdf',frequency:'daily',modules:[slug],
      recipient_user_ids:[managerUserId],site_id:null,created_by:managerUserId});
    expect(String(schedule.filters.from)).toBe(from);
    expect(String(schedule.filters.to)).toBe(to);
    expect(schedule.created_session_id).toBeTruthy();
    const invalid=await manager.context.post('/api/v1/reports/intelligence/schedules',{
      headers:manager.headers,
      data:{name:'Ungültig',modules:[slug],format:'pdf',frequency:'weekly',hour:8,minute:0,
        weekday:null,day_of_month:null,timezone:'Europe/Berlin',filters},
    });
    expect(invalid.status()).toBe(400);
    const foreignRecipient=await manager.context.post('/api/v1/reports/intelligence/schedules',{
      headers:manager.headers,
      data:{name:'Fremder Empfänger',modules:[slug],format:'pdf',frequency:'daily',hour:8,minute:0,
        timezone:'Europe/Berlin',filters,recipient_user_ids:[randomUUID()]},
    });
    expect(foreignRecipient.status()).toBe(400);
  });

  test('08: Ein Planlauf erzeugt ohne Browser ein geprüftes PDF im DMS',async()=>{
    const slug=await moduleSlug(admin);
    const schedule=await createSchedule(admin,slug,'pdf');
    const key=randomUUID();
    const run=await runScheduleOnce(admin,String(schedule.id),key);
    expect(run.status).toBe('completed');
    expect(String(run.document_id)).toMatch(/^[0-9a-f-]{36}$/);
    expect(String(run.file_sha256)).toMatch(/^[0-9a-f]{64}$/);
    expect(Number(run.size_bytes)).toBeGreaterThan(100);
    const repeated=await runScheduleOnce(admin,String(schedule.id),key);
    expect(String(repeated.id)).toBe(String(run.id));
    expect(repeated.reused).toBe(true);
    const document=await readJson(await admin.context.get(`/api/v1/dms/documents/${run.document_id}`),
      'Generiertes Dokument');
    expect(document.document_type).toBe('reporting_intelligence');
    expect(String(document.title)).toContain('E2E Intelligence');
  });

  test('09: Läufe, Zeitpunkte, Fehlerprotokoll und Jobhistorie sind pro Mandant sichtbar',async()=>{
    const slug=await moduleSlug(admin);
    const schedule=await createSchedule(admin,slug,'history');
    const run=await runScheduleOnce(admin,String(schedule.id),randomUUID());
    const runs=await readJson(await admin.context.get(
      `/api/v1/reports/intelligence/schedules/${schedule.id}/runs?limit=100`),'Laufhistorie');
    const stored=(runs.runs as Row[]).find(row=>String(row.id)===String(run.id));
    expect(stored).toMatchObject({status:'completed',attempts:expect.any(Number),
      period_from:expect.any(String),period_to:expect.any(String),finished_at:expect.any(String)});
    expect(stored.error_message===null||typeof stored.error_message==='string').toBe(true);
    const jobs=await readJson(await admin.context.get('/api/v1/reports/intelligence/jobs?limit=100'),'Jobhistorie');
    expect(jobs.jobs).toBeInstanceOf(Array);
    for(const job of jobs.jobs as Row[]){
      expect(job).toMatchObject({id:expect.any(String),job_type:expect.stringMatching(
        /anomaly_detection|data_quality_scan|schedule_dispatch/),status:expect.any(String),
        attempts:expect.any(Number),started_at:expect.any(String)});
    }
  });

  test('10: Datenqualitätsprüfung erzeugt echte Befunde mit Statusverlauf',async()=>{
    const scan=await readJson(await admin.context.post('/api/v1/reports/intelligence/quality/scan',
      {headers:admin.headers,data:{}}),'Qualitätsprüfung');
    expect(scan.findings).toBeGreaterThanOrEqual(0);
    expect(scan.rows).toBeInstanceOf(Array);
    const list=await readJson(await admin.context.get('/api/v1/reports/intelligence/quality?page_size=100'),
      'Qualitätsbefunde');
    expect(list.rows).toBeInstanceOf(Array);
    const open=(list.rows as Row[]).find(row=>row.status==='open');
    if(open){
      const changed=await readJson(await admin.context.patch(
        `/api/v1/reports/intelligence/quality/${open.id}`,
        {headers:admin.headers,data:{status:'acknowledged'}}),'Befundstatus');
      expect(changed.status).toBe('acknowledged');
    }
  });

  test('11: Maßnahmen entstehen nur aus geprüften Quellen und bleiben verknüpft',async()=>{
    await createThreshold(admin);
    const detection=await readJson(await admin.context.post(
      `/api/v1/reports/intelligence/anomalies/detect?${query}`,
      {headers:admin.headers,data:{}}),'Erkennung');
    expect(detection.rows.length).toBeGreaterThan(0);
    const source=(detection.rows as Row[])[0];
    const created=await readJson(await admin.context.post('/api/v1/reports/intelligence/measures',{
      headers:admin.headers,
      data:{title:`E2E Maßnahme ${runId}`,module:'system',priority:'high',
        source_type:'reporting_anomaly',source_id:source.id},
    }),'Maßnahme');
    expect(created).toMatchObject({source_type:'reporting_anomaly',source_id:source.id,status:'open'});
    const foreignSource=await admin.context.post('/api/v1/reports/intelligence/measures',{
      headers:admin.headers,
      data:{title:'Unbekannte Quelle',module:'system',priority:'high',
        source_type:'reporting_anomaly',source_id:randomUUID()},
    });
    expect(foreignSource.status()).toBe(404);
    const measures=await readJson(await admin.context.get('/api/v1/reports/intelligence/measures?page_size=100'),
      'Maßnahmen');
    expect((measures.rows as Row[]).some(row=>String(row.id)===String(created.id))).toBe(true);
  });

  test('12: RLS und Fachrechte sperren Fremdmandanten, Schreibzugriff und CSRF',async({playwright})=>{
    expect(permissionList(viewer)).toContain('reporting_intelligence:read');
    expect(permissionList(viewer)).not.toContain('reporting_intelligence:write');
    const viewerWrite=await viewer.context.post('/api/v1/reports/intelligence/thresholds',{
      headers:viewer.headers,data:await firstKpi(manager),
    });
    expect(viewerWrite.status()).toBe(403);
    const noCsrf=await admin.context.post('/api/v1/reports/intelligence/quality/scan',{data:{}});
    expect(noCsrf.status()).toBe(403);
    const anonymousContext=await playwright.request.newContext({baseURL:'http://localhost:5173'});
    const anonymous=await anonymousContext.get('/api/v1/reports/intelligence/management');
    expect(anonymous.status()).toBe(401);
    await anonymousContext.dispose();

    const slug=await moduleSlug(admin);
    const schedule=await createSchedule(admin,slug,'isolation');
    const foreignSchedule=await foreign.context.get(
      `/api/v1/reports/intelligence/schedules/${schedule.id}/runs`,{headers:foreign.headers});
    expect(foreignSchedule.status()).toBe(404);
    const foreignSites=await readJson(await foreign.context.get('/api/v1/sites'),'Fremdobjekte');
    const foreignSite=String((foreignSites as Row[])[0]?.id??'');
    if(foreignSite){
      const scoped=await readJson(await admin.context.get(
        `/api/v1/reports/center/modules/${slug}?site_id=${foreignSite}&${query}`),'Fremdobjekt-Filter');
      expect(Number(scoped.total??0)).toBe(0);
      const badSchedule=await admin.context.post('/api/v1/reports/intelligence/schedules',{
        headers:admin.headers,
        data:{name:`Fremdobjekt ${runId}`,modules:[slug],format:'pdf',frequency:'daily',hour:8,minute:0,
          timezone:'Europe/Berlin',filters,site_id:foreignSite},
      });
      expect(badSchedule.status()).toBe(400);
    }
  });

  test('13: Legacy-Zentrum, Exporte und unbekannte Ansichten bleiben unverändert',async({page})=>{
    const overview=await readJson(await admin.context.get('/api/v1/reports/center/overview'),'Legacy-Übersicht');
    expect(overview.modules).toHaveLength(13);
    for(const format of ['csv','pdf','xlsx']){
      const response=await admin.context.get(
        `/api/v1/reports/center/export?module=documents&format=${format}&${query}`);
      expect(response.status()).toBe(200);
      expect(response.headers()['x-report-row-count']).toBeDefined();
    }
    await adoptSession(page,manager);
    await page.goto('/reports?ansicht=unbekannt');
    await expect(page.getByRole('heading',{name:'Management-Dashboard'})).toBeVisible();
    await expect(page).toHaveURL(/ansicht=unbekannt/);
    await expect(page.getByRole('heading',{name:/Management-Ampel/})).toHaveCount(0);
  });

  test('14: Intelligence-Ansicht ist auf Desktop, Tablet und Smartphone nutzbar',async({browser})=>{
    for(const viewport of [{width:1440,height:900,label:'desktop'},
      {width:768,height:1024,label:'tablet'},{width:390,height:844,label:'smartphone'}]){
      const context=await browser.newContext({viewport:{width:viewport.width,height:viewport.height}});
      const page=await context.newPage();
      const errors=consoleErrors(page);
      await adoptSession(page,manager);
      await page.goto(`/reports?ansicht=intelligence&${query}`);
      for(const id of ['#intelligence-controls','#intelligence-ampel','#intelligence-trends',
        '#intelligence-benchmark','#intelligence-thresholds','#intelligence-anomalies','#intelligence-quality',
        '#intelligence-measures','#intelligence-schedules','#intelligence-documents','#intelligence-jobs']){
        await expect(page.locator(id),`${id} auf ${viewport.label}`).toBeVisible();
      }
      await expect(page.getByRole('navigation',{name:'Reporting-Ansichten'})).toBeVisible();
      await expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
      await page.screenshot({path:`docs/QA/screenshots/reporting-intelligence-${viewport.label}.png`});
      expect(errors,`Konsolenfehler auf ${viewport.label}`).toEqual([]);
      await context.close();
    }
  });
});

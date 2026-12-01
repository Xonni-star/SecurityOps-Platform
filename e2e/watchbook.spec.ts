import {randomUUID} from 'node:crypto';
import {expect,test} from '@playwright/test';
import {
  adminEmail,adminPassword,apiBase,berlinDate,createIsolatedSite,decommissionSite,email,fixture,hasPath,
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
const auditAdminEmail=process.env.E2E_ADMIN_EMAIL??'reporting-audit-admin@example.invalid';
const auditAdminPassword=process.env.E2E_ADMIN_PASSWORD??'reporting-audit-2026-secure';
const viewerEmail='e2e-viewer@example.invalid';
let admin:Session;
let siteId='';
let entryId='';
let correctionSubject='';
let correctionEntryId='';
let measureId='';
let opsMeasureId='';
let operationsApiReady=false;
let operationsApiSkipReason='SKIP: operative Wachbuch-Endpunkte fehlen im Backend.';
let intelligenceSession:Session|undefined;
let intelligenceApiReady=false;
let intelligenceSkipReason='SKIP: Watchbook-Intelligence-Endpunkte sind nicht verfügbar.';

test.beforeAll(async({request,playwright})=>{
  const ready=await request.get(`${apiBase}/ready`);
  expect(ready.ok(),`Backend ${apiBase}/ready nicht bereit: HTTP ${ready.status()}`).toBeTruthy();
  const paths=await openApiPaths(request);
  const documented=hasPath(paths,'/watchbook/summary','get')
    &&hasPath(paths,'/watchbook/export','get')
    &&hasPath(paths,'/watchbook/measures','post')
    &&hasPath(paths,'/watchbook/entries/{id}','get')
    &&hasPath(paths,'/watchbook/entries/{id}/documents','post')
    &&hasPath(paths,'/watchbook/entries/{id}/handover-links','post');
  test.skip(!documented,'SKIP: neue Wachbuch-Endpunkte fehlen in /api/openapi.json');
  // Der operative Arbeitsbereich braucht zusätzlich die Endpunkte aus Migration 080.
  // Ein alter Container liefert zwar die Eintrags-UI, aber weder Navigation noch
  // diese Routen; dann sollen die neuen Browserchecks klar übersprungen werden.
  const missingOperations=[
    ['/watchbook/tasks','get'],['/watchbook/tasks/{id}/history','get'],
    ['/watchbook/tasks/{id}/escalate','post'],['/watchbook/incidents','get'],
    ['/watchbook/handovers','get'],['/watchbook/due','get'],['/watchbook/reports','get'],
  ].filter(([path,method])=>!hasPath(paths,path,method as 'get'|'post'))
    .map(([path])=>path);
  operationsApiReady=missingOperations.length===0;
  operationsApiSkipReason=`SKIP: operative Wachbuch-Endpunkte fehlen im Backend: ${missingOperations.join(', ')}`;
  // Intelligence ist nicht im OpenAPI-Katalog dokumentiert; die Verfügbarkeit
  // wird daher über echte, berechtigte Anfragen geprüft. Ein alter Container
  // liefert hier 404 und die neuen Browserchecks werden klar übersprungen.
  intelligenceSession=await loginApi(playwright,auditAdminEmail,auditAdminPassword,'playwright-watchbook-intelligence');
  const intelligenceProbes=await Promise.all([
    intelligenceSession.context.get('/api/v1/watchbook/intelligence/access',{headers:intelligenceSession.headers}),
    intelligenceSession.context.get('/api/v1/watchbook/intelligence/overview?preset=30d&granularity=day&compare=true',{headers:intelligenceSession.headers}),
    intelligenceSession.context.get('/api/v1/watchbook/intelligence/templates',{headers:intelligenceSession.headers}),
    intelligenceSession.context.get('/api/v1/watchbook/intelligence/reports',{headers:intelligenceSession.headers}),
  ]);
  const failedIntelligenceProbes=intelligenceProbes
    .map((response,index)=>({response,label:['access','overview','templates','reports'][index]}))
    .filter(({response})=>!response.ok())
    .map(async({response,label})=>`${label}: HTTP ${response.status()} ${(await response.text()).slice(0,160)}`);
  const probeDetails=await Promise.all(failedIntelligenceProbes);
  intelligenceApiReady=probeDetails.length===0;
  intelligenceSkipReason=`SKIP: Watchbook-Intelligence-API nicht verfügbar: ${probeDetails.join(' | ')}`;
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
  correctionSubject=`E2E Wachbuch Korrektur ${runId}`;
  const correctionCreated=await readJson(await admin.context.post('/api/v1/watchbook/entries',{
    headers:admin.headers,
    data:{
      site_id:siteId,category_id:categoryId,priority_code:'high',
      subject:correctionSubject,content:`Korrekturbeleg ${runId}`,client_entry_id:randomUUID(),
    },
  }),'Korrekturbeleg anlegen');
  correctionEntryId=String(correctionCreated.entry?.id??correctionCreated.id);
});

test.afterAll(async()=>{
  if(admin){
    if(measureId){
      const cancelled=await admin.context.patch(`/api/v1/watchbook/measures/${measureId}`,{
        headers:admin.headers,data:{status:'cancelled',completion_comment:`E2E-Cleanup ${runId}`},
      });
      if(![200,404].includes(cancelled.status()))console.warn(`Cleanup Maßnahme ${measureId}: HTTP ${cancelled.status()}`);
    }
    if(opsMeasureId){
      const cancelled=await admin.context.patch(`/api/v1/watchbook/measures/${opsMeasureId}`,{
        headers:admin.headers,data:{status:'cancelled',completion_comment:`E2E-Cleanup ${runId}`},
      });
      if(![200,404].includes(cancelled.status()))console.warn(`Cleanup Ops-Maßnahme ${opsMeasureId}: HTTP ${cancelled.status()}`);
    }
    if(siteId)await decommissionSite(admin,siteId,`Watchbuch ${runId}`);
  }
  await admin?.context.dispose();
  await intelligenceSession?.context.dispose();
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

test('Ansicht, Kennzahlenfilter und Sortierung bleiben im Browser nachvollziehbar',async({page})=>{
  await loginUi(page,email,password);
  await page.goto(`/watchbook?site=${siteId}&q=${encodeURIComponent(subject)}`);
  await expect(page.getByRole('heading',{name:'Digitales Wachbuch'})).toBeVisible();
  const row=page.getByRole('row').filter({hasText:subject});
  await expect(row).toBeVisible();
  await page.getByRole('tab',{name:'Ereignisverlauf'}).click();
  await expect(page.getByRole('tab',{name:'Ereignisverlauf'})).toHaveAttribute('aria-selected','true');
  await expect(page.getByText(subject,{exact:true})).toBeVisible();
  await expect(page).toHaveURL(/view=timeline/);
  // Die gewählte Darstellung bleibt auch ohne URL-Parameter innerhalb der Sitzung erhalten.
  await page.goto(`/watchbook?site=${siteId}&q=${encodeURIComponent(subject)}`);
  await expect(page.getByRole('tab',{name:'Ereignisverlauf'})).toHaveAttribute('aria-selected','true');
  await page.getByRole('tab',{name:'Tabelle'}).click();
  await expect(page.getByRole('table')).toBeVisible();
  await page.getByLabel('Sortierung').selectOption('updated');
  await expect(page).toHaveURL(/sort=updated/);
  await page.getByLabel('Seitengröße').selectOption('50');
  await expect(page).toHaveURL(/pageSize=50/);
  await page.getByRole('button',{name:/^Offene Einträge \d+ Klick filtert auf offen$/}).click();
  await expect(page.getByRole('button',{name:'Filter entfernen: Status: Offen'})).toBeVisible();
  await expect(page).toHaveURL(/status=open/);
  await page.getByLabel('Freitext').fill(subject);
  await expect(page.getByRole('row').filter({hasText:subject})).toBeVisible();
});

test('Korrektur im Browser erzeugt eine neue Revision mit sichtbarer Begründung',async({page})=>{
  await loginUi(page,adminEmail,adminPassword);
  await page.goto(`/watchbook?q=${encodeURIComponent(correctionSubject)}`);
  const row=page.getByRole('row').filter({hasText:correctionSubject});
  await expect(row).toBeVisible();
  await row.getByRole('button',{name:'Korrigieren'}).click();
  const dialog=page.getByRole('dialog',{name:'Wachbucheintrag korrigieren'});
  const reason=`E2E-Korrektur ${runId}`;
  const correctedSubject=`${correctionSubject} korrigiert`;
  await dialog.getByLabel('Begründung der Korrektur').fill(reason);
  await dialog.getByLabel('Betreff').fill(correctedSubject);
  await dialog.getByRole('button',{name:'Korrektur speichern'}).click();
  await expect(page.getByText(/Korrektur als Revision 2 vom/)).toBeVisible();
  const history=await readJson(await admin.context.get(`/api/v1/watchbook/entries/${correctionEntryId}/history`,{
    headers:admin.headers,
  }),'Revisionshistorie nach Korrektur');
  expect(history).toHaveLength(2);
  expect(String(history[1]?.revision_no)).toBe('2');
  expect(history[1]?.revision_reason).toBe(reason);
  expect(history[1]?.subject).toBe(correctedSubject);
  expect(history[0]?.subject).toBe(correctionSubject);
});

test('Navigation und Bereiche zeigen echte API-Antworten ohne Demo-Werte',async({page})=>{
  test.skip(!operationsApiReady,operationsApiSkipReason);
  await loginUi(page,auditAdminEmail,auditAdminPassword);
  await page.goto('/watchbook');
  await expect(page.getByRole('heading',{name:'Digitales Wachbuch'})).toBeVisible();
  const nav=page.getByRole('navigation',{name:'Wachbuchbereiche'});
  for(const label of ['Übersicht','Einträge','Maßnahmen','Vorfälle','Schichtübergaben','Meine Aufgaben','Auswertungen']){
    await expect(nav.getByRole('button',{name:label,exact:true}),`Navigation "${label}"`).toBeVisible();
  }
  const switchTo=async(label:string,heading:string,apiPath:string)=>{
    const response=page.waitForResponse(res=>res.url().includes(apiPath)&&res.request().method()==='GET',{timeout:15000});
    await nav.getByRole('button',{name:label,exact:true}).click();
    const result=await response;
    const body=await result.text();
    expect(result.status(),`${label}: ${apiPath} -> ${body}`).toBe(200);
    const parsed=JSON.parse(body);
    await expect(page.getByRole('heading',{name:heading,level:3})).toBeVisible();
    return parsed;
  };
  const due=await switchTo('Übersicht','Fristen und Eskalationen','/api/v1/watchbook/due?');
  expect(Array.isArray(due.items)).toBeTruthy();
  expect(JSON.stringify(due)).not.toMatch(/Demo|Beispiel/i);
  await nav.getByRole('button',{name:'Einträge',exact:true}).click();
  await expect(page.getByRole('table',{name:'Wachbucheinträge'})).toBeVisible();
  await switchTo('Maßnahmen','Maßnahmen','/api/v1/watchbook/tasks?');
  await switchTo('Meine Aufgaben','Meine Aufgaben','/api/v1/watchbook/tasks?');
  await switchTo('Vorfälle','Vorfälle','/api/v1/watchbook/incidents?');
  await switchTo('Schichtübergaben','Schichtübergaben','/api/v1/watchbook/handovers?');
  const report=await switchTo('Auswertungen','Auswertungen','/api/v1/watchbook/reports');
  expect(Number(report.entries.total)).toBeGreaterThanOrEqual(2);
  expect(JSON.stringify(report)).not.toMatch(/Demo|Beispiel/i);
});

test('Echter Statuswechsel im Browser erzeugt Erfolgsmeldung, Historie und Audit',async({page})=>{
  test.skip(!operationsApiReady,operationsApiSkipReason);
  const measureTitle=`E2E Ops Aufgabe ${runId}`;
  const created=await readJson(await admin.context.post('/api/v1/watchbook/measures',{
    headers:admin.headers,data:{entry_id:entryId,title:measureTitle,priority:'high',status:'open'},
  }),'Ops-Maßnahme anlegen');
  opsMeasureId=String(created.id);
  await loginUi(page,auditAdminEmail,auditAdminPassword);
  const tasksResponse=page.waitForResponse(res=>res.url().includes('/api/v1/watchbook/tasks?')&&res.request().method()==='GET',{timeout:15000});
  await page.goto('/watchbook?section=tasks');
  const tasksResult=await tasksResponse;
  expect(tasksResult.status(),`Maßnahmen laden: ${await tasksResult.text()}`).toBe(200);
  await expect(page.getByRole('heading',{name:'Maßnahmen',level:3})).toBeVisible();
  await page.getByLabel('Suche').fill(measureTitle);
  const status=page.getByLabel(`Status für ${measureTitle}`);
  await expect(status).toBeVisible();
  await status.selectOption('in_progress');
  await expect(page.getByText('Maßnahmenstatus wurde aktualisiert.')).toBeVisible();
  const history=await readJson(await admin.context.get(`/api/v1/watchbook/tasks/${opsMeasureId}/history`,{
    headers:admin.headers,
  }),'Maßnahmenhistorie nach Statuswechsel');
  expect(history.some((row:Record<string,unknown>)=>row.event_type==='status_changed'&&row.to_status==='in_progress')).toBe(true);
  const auditResponse=await admin.context.get('/api/v1/audit?limit=1000',{headers:admin.headers});
  if(auditResponse.ok()){
    const audit=await readJson(auditResponse,'Audit nach Statuswechsel');
    expect(audit.some((row:Record<string,unknown>)=>row.event_type==='watchbook.task.changed'&&String(row.entity_id)===opsMeasureId)).toBe(true);
  }else{
    console.warn(`Audit-Auslesen nicht freigegeben: HTTP ${auditResponse.status()}`);
  }
});

test('Deep-Links ?section=tasks und ?section=incidents öffnen die Bereiche mit echten Daten',async({page})=>{
  test.skip(!operationsApiReady,operationsApiSkipReason);
  await loginUi(page,auditAdminEmail,auditAdminPassword);
  const tasksResponse=page.waitForResponse(res=>res.url().includes('/api/v1/watchbook/tasks?')&&res.request().method()==='GET',{timeout:15000});
  await page.goto('/watchbook?section=tasks');
  const tasksResult=await tasksResponse;
  expect(tasksResult.status(),`Maßnahmen laden: ${await tasksResult.text()}`).toBe(200);
  await expect(page.getByRole('heading',{name:'Maßnahmen',level:3})).toBeVisible();
  await expect(page).toHaveURL(/section=tasks/);
  const incidentsResponse=page.waitForResponse(res=>res.url().includes('/api/v1/watchbook/incidents?')&&res.request().method()==='GET',{timeout:15000});
  await page.goto('/watchbook?section=incidents');
  const incidentsResult=await incidentsResponse;
  expect(incidentsResult.status(),`Vorfälle laden: ${await incidentsResult.text()}`).toBe(200);
  await expect(page.getByRole('heading',{name:'Vorfälle',level:3})).toBeVisible();
  await expect(page).toHaveURL(/section=incidents/);
});

test('Intelligence-Navigation und zehn Bereiche zeigen echte API-Antworten',async({page})=>{
  test.skip(!intelligenceApiReady,intelligenceSkipReason);
  await loginUi(page,auditAdminEmail,auditAdminPassword);
  await page.goto('/watchbook');
  const nav=page.getByRole('navigation',{name:'Wachbuchbereiche'});
  const intelligenceButton=nav.getByRole('button',{name:'Intelligence & Reporting',exact:true});
  await expect(intelligenceButton).toBeVisible();
  const accessResponse=page.waitForResponse(response=>
    response.url().includes('/api/v1/watchbook/intelligence/access')&&response.request().method()==='GET',{timeout:15000});
  const overviewResponse=page.waitForResponse(response=>
    response.url().includes('/api/v1/watchbook/intelligence/overview?')&&response.request().method()==='GET',{timeout:15000});
  await intelligenceButton.click();
  const [access,overview]=await Promise.all([accessResponse,overviewResponse]);
  expect(access.status(),`Intelligence-Zugriff: ${await access.text()}`).toBe(200);
  expect(overview.status(),`Management-Dashboard: ${await overview.text()}`).toBe(200);
  const tabs=page.getByRole('navigation',{name:'Bereiche von Intelligence & Reporting'});
  await expect(tabs.getByRole('button')).toHaveCount(10);
  for(const label of ['Management-Dashboard','Sicherheitslage','Vorfallanalyse','Maßnahmencontrolling',
    'Objektvergleich','Mitarbeiter-/Teamübersicht','Schichtübergabeanalyse','Fristen/Eskalationen',
    'Integritätsmonitoring','Berichte/Exporte']){
    await expect(tabs.getByRole('button',{name:label,exact:true}),`Area-Tab ${label}`).toBeEnabled();
  }
  await expect(page.getByRole('heading',{name:'Zentrale Kennzahlen',level:3})).toBeVisible();
  expect(JSON.stringify(await overview.json())).not.toMatch(/Demo|Beispiel/i);
});

test('Eingeschränkte Rollen sehen Intelligence, aber gesperrte Bereiche sind deaktiviert',async({page})=>{
  test.skip(!intelligenceApiReady,intelligenceSkipReason);
  await loginUi(page,viewerEmail,password);
  const accessResponse=page.waitForResponse(response=>
    response.url().includes('/api/v1/watchbook/intelligence/access')&&response.request().method()==='GET',{timeout:15000});
  await page.goto('/watchbook?section=intelligence');
  const access=await accessResponse;
  expect(access.status(),`Intelligence-Zugriff Viewer: ${await access.text()}`).toBe(200);
  const flags=(await access.json()).sections as Record<string,boolean>;
  expect(flags.management_dashboard).toBe(true);
  expect(flags.handover_analysis).toBe(false);
  expect(flags.integrity_monitoring).toBe(false);
  const nav=page.getByRole('navigation',{name:'Wachbuchbereiche'});
  await expect(nav.getByRole('button',{name:'Intelligence & Reporting',exact:true})).toBeVisible();
  await expect(page.getByRole('heading',{name:'Zentrale Kennzahlen',level:3})).toBeVisible();
  const tabs=page.getByRole('navigation',{name:'Bereiche von Intelligence & Reporting'});
  await expect(tabs.getByRole('button')).toHaveCount(10);
  await expect(tabs.getByRole('button',{name:'Management-Dashboard',exact:true})).toBeEnabled();
  await expect(tabs.getByRole('button',{name:'Objektvergleich',exact:true})).toBeEnabled();
  await expect(tabs.getByRole('button',{name:'Schichtübergabeanalyse',exact:true})).toBeDisabled();
  await expect(tabs.getByRole('button',{name:'Integritätsmonitoring',exact:true})).toBeDisabled();
});

test('Intelligence-Deep-Links behalten Filter; der Drilldown übernimmt den Zeitraum',async({page})=>{
  test.skip(!intelligenceApiReady,intelligenceSkipReason);
  const from=berlinDate(-7);
  const to=berlinDate(0);
  await loginUi(page,auditAdminEmail,auditAdminPassword);
  const sitesResponse=page.waitForResponse(response=>
    response.url().includes('/api/v1/watchbook/intelligence/sites?')&&response.request().method()==='GET',{timeout:15000});
  await page.goto(`/watchbook?section=intelligence&area=sites&intel_preset=custom&intel_from=${from}&intel_to=${to}`
    +`&intel_site=${siteId}&intel_category=incident&intel_priority=high&intel_status=open&intel_granularity=week&intel_compare=false`);
  const filtered=await sitesResponse;
  expect(filtered.status(),`Objektvergleich: ${await filtered.text()}`).toBe(200);
  const filterQuery=new URL(filtered.url()).searchParams;
  expect(filterQuery.get('preset')).toBe('custom');
  expect(filterQuery.get('from')).toBe(from);
  expect(filterQuery.get('to')).toBe(to);
  expect(filterQuery.get('site_id')).toBe(siteId);
  expect(filterQuery.get('category')).toBe('incident');
  expect(filterQuery.get('priority')).toBe('high');
  expect(filterQuery.get('status')).toBe('open');
  expect(filterQuery.get('granularity')).toBe('week');
  expect(filterQuery.get('compare')).toBe('false');
  await expect(page.getByRole('heading',{name:'Objektvergleich',level:3})).toBeVisible();
  await expect(page.getByText(/Aktiver Filterkontext:/)).toContainText(`from=${from}`);
  await expect(page).toHaveURL(/section=intelligence/);
  await expect(page).toHaveURL(/area=sites/);

  const overviewResponse=page.waitForResponse(response=>
    response.url().includes('/api/v1/watchbook/intelligence/overview?')&&response.request().method()==='GET',{timeout:15000});
  await page.getByRole('navigation',{name:'Bereiche von Intelligence & Reporting'})
    .getByRole('button',{name:'Management-Dashboard',exact:true}).click();
  await overviewResponse;
  await expect(page.getByRole('heading',{name:'Zentrale Kennzahlen',level:3})).toBeVisible();
  const drilldownResponse=page.waitForResponse(response=>
    response.url().includes('/api/v1/watchbook/incidents?')&&response.request().method()==='GET',{timeout:15000});
  await page.getByRole('button',{name:/^incidents\b/}).first().click();
  const drilled=await drilldownResponse;
  expect(drilled.status(),`Vorfälle nach Drilldown: ${await drilled.text()}`).toBe(200);
  const drillQuery=new URL(drilled.url()).searchParams;
  expect(drillQuery.get('from')).toBe(`${from}T00:00:00.000Z`);
  expect(drillQuery.get('to')).toBe(`${to}T23:59:59.999Z`);
  expect(drillQuery.get('site_id')).toBe(siteId);
  await expect(page.getByRole('heading',{name:'Vorfälle',level:3})).toBeVisible();
});

test('Berichtszentrum zeigt Vorlagen und Berichte mit echten PDF-/CSV-Exporten',async({page})=>{
  test.skip(!intelligenceApiReady,intelligenceSkipReason);
  expect(intelligenceSession,'Intelligence-Session für Exportprüfung').toBeTruthy();
  await loginUi(page,auditAdminEmail,auditAdminPassword);
  const templatesResponse=page.waitForResponse(response=>
    response.url().includes('/api/v1/watchbook/intelligence/templates')&&response.request().method()==='GET',{timeout:15000});
  const reportsResponse=page.waitForResponse(response=>
    response.url().includes('/api/v1/watchbook/intelligence/reports')&&response.request().method()==='GET',{timeout:15000});
  await page.goto('/watchbook?section=intelligence&area=reports');
  const [templates,reports]=await Promise.all([templatesResponse,reportsResponse]);
  expect(templates.status(),`Vorlagen: ${await templates.text()}`).toBe(200);
  expect(reports.status(),`Berichte: ${await reports.text()}`).toBe(200);
  await expect(page.getByRole('heading',{name:'Bericht erzeugen',level:3})).toBeVisible();

  const templateName=`E2E Vorlage ${runId}`;
  await page.getByLabel('Name').fill(templateName);
  const templateCreatedResponse=page.waitForResponse(response=>
    response.url().includes('/api/v1/watchbook/intelligence/templates')&&response.request().method()==='POST',{timeout:15000});
  const templateReloadResponse=page.waitForResponse(response=>
    response.url().includes('/api/v1/watchbook/intelligence/templates')&&response.request().method()==='GET',{timeout:15000});
  await page.getByRole('button',{name:'Vorlage speichern'}).click();
  const createdTemplate=await templateCreatedResponse;
  expect(createdTemplate.status(),`Vorlage speichern: ${await createdTemplate.text()}`).toBe(201);
  await templateReloadResponse;
  await expect(page.getByText(/Die Berichtsvorlage wurde zentral gespeichert/)).toBeVisible();
  const templateTable=page.getByRole('table',{name:'Berichtsvorlagen'});
  await expect(templateTable).toBeVisible();
  await expect(templateTable.getByText(templateName)).toBeVisible();

  const title=`E2E Intelligence Bericht ${runId}`;
  await page.getByLabel('Titel (optional)').fill(title);
  const createdResponse=page.waitForResponse(response=>
    response.url().includes('/api/v1/watchbook/intelligence/reports')&&response.request().method()==='POST',{timeout:15000});
  const reloadedResponse=page.waitForResponse(response=>
    response.url().includes('/api/v1/watchbook/intelligence/reports')&&response.request().method()==='GET',{timeout:15000});
  await page.getByRole('button',{name:'Bericht erzeugen'}).click();
  const created=await createdResponse;
  expect(created.status(),`Bericht erzeugen: ${await created.text()}`).toBe(201);
  await reloadedResponse;
  const reportId=String((await created.json()).id);
  await expect(page.getByText(/Der Bericht wurde aus dem berechtigten Datenbestand erzeugt/)).toBeVisible();
  await expect(page.getByRole('table',{name:'Erzeugte Berichte'})).toBeVisible();
  const row=page.getByRole('row').filter({hasText:title});
  await expect(row).toBeVisible();
  await expect(row.getByRole('link',{name:'PDF'})).toHaveAttribute('href',
    `/api/v1/watchbook/intelligence/reports/${reportId}/export?format=pdf`);
  await expect(row.getByRole('link',{name:'CSV'})).toHaveAttribute('href',
    `/api/v1/watchbook/intelligence/reports/${reportId}/export?format=csv`);
  for(const format of ['pdf','csv']){
    const exported=await intelligenceSession!.context.get(
      `/api/v1/watchbook/intelligence/reports/${reportId}/export?format=${format}`,
      {headers:intelligenceSession!.headers});
    expect(exported.status(),`Export ${format}: HTTP ${exported.status()}`).toBe(200);
  }
});

test('Ohne watchbook:read wird Intelligence in der Navigation nicht angeboten',async({page})=>{
  await loginUi(page,fixture.portalEmail,password);
  await page.goto('/watchbook');
  const nav=page.getByRole('navigation',{name:'Wachbuchbereiche'});
  await expect(nav.getByRole('button',{name:'Intelligence & Reporting',exact:true})).toHaveCount(0);
});

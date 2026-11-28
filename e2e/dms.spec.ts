import {randomUUID} from 'node:crypto';
import {expect,test} from '@playwright/test';
import {
  adminEmail,adminPassword,createIsolatedSite,decommissionSite,email,errorJson,
  expectStatus,loginApi,loginUi,password,readJson,viewerEmail,
  type Session,
} from './helpers/operative-e2e';

/**
 * E2E-Abdeckung des professionellen Dokumentenmanagements.
 *
 * Alle schreibenden Zugriffe laufen gegen ein eigens für diesen Lauf angelegtes
 * Isolationsobjekt. Es werden keine produktiven Dokumente verändert. Der
 * Operator lädt hoch und gibt zur Prüfung frei, der Administrator freigibt,
 * der Viewer darf nur lesen und herunterladen.
 */
test.skip(!email||!password,'Set E2E_EMAIL and E2E_PASSWORD to run the DMS E2E tests.');

type Row=Record<string,any>;

const runId=`${Date.now().toString(36)}${randomUUID().slice(0,6)}`;
const title=`E2E DMSFreigabe ${runId}`;
const cleanContent=`DMS-E2E-Testinhalt ${runId}\nKeine personenbezogenen Daten.\n`;
const base64=Buffer.from(cleanContent,'utf8').toString('base64');

let operator:Session;
let admin:Session;
let viewer:Session;
let siteId:string|undefined;
let documentId:string|undefined;
const mutationIds:string[]=[];

async function post(session:Session,path:string,data:unknown,expected:number):Promise<Row>{
  const response=await session.context.post(path,{headers:session.headers,data});
  return readJson(response,`POST ${path}`).then(body=>{
    expect(response.status(),`POST ${path}: ${JSON.stringify(body)}`).toBe(expected);
    return body;
  });
}

async function send(session:Session,path:string,data:unknown,expected:number):Promise<Row>{
  const response=await session.context.post(path,{headers:session.headers,data});
  if(expected>=400)return errorJson(response,expected,`POST ${path}`);
  return readJson(response,`POST ${path}`);
}

async function uploadBody(overrides:Row={}):Promise<Row>{
  const mutationId=randomUUID();mutationIds.push(mutationId);
  return {
    title,description:'Isolierter E2E-Test des Freigabeworkflows.',site_id:siteId,
    document_number:`E2E-DMS-${runId}`,document_type:'E2E-Test',
    content_type:'text/plain',file_name:'dms-e2e.txt',content_base64:base64,client_mutation_id:mutationId,
    ...overrides,
  };
}

async function queryDocuments(session:Session,query:Row):Promise<Row>{
  const params=new URLSearchParams();
  for(const [key,value] of Object.entries(query))params.set(key,String(value));
  const response=await session.context.get(`/api/v1/dms/documents/query?${params.toString()}`,{headers:session.headers});
  return readJson(response,'DMS-Abfrage');
}

test.beforeAll(async ({playwright})=>{
  operator=await loginApi(playwright,email,password,'dms-e2e-operator');
  admin=await loginApi(playwright,adminEmail,adminPassword,'dms-e2e-admin');
  viewer=await loginApi(playwright,viewerEmail,password,'dms-e2e-viewer');
  siteId=await createIsolatedSite(operator,'DMS',runId);
});

test.afterAll(async ()=>{
  if(documentId&&admin){
    const response=await admin.context.delete(`/api/v1/dms/documents/${documentId}`,{
      headers:admin.headers,data:{reason:`E2E ${runId} aufgeräumt`},
    });
    if(![200,404,409].includes(response.status()))console.warn(`Cleanup DMS-Dokument: HTTP ${response.status()}`);
  }
  if(siteId&&operator)await decommissionSite(operator,siteId,`DMS ${runId}`);
});

test('Dokumente zuverlässig hochladen, freigeben, versionieren und löschen',async ()=>{
  const initialBody=await uploadBody();
  const initial=await post(operator,'/api/v1/dms/documents',initialBody,201);
  documentId=String(initial.document.id);
  expect(initial.version.lifecycle_state).toBe('available');
  expect(initial.document.approval_status).toBe('draft');

  const replayBody=await uploadBody();
  // Die Wiederholung verwendet bewusst dieselbe Mutations-ID wie der erste Upload.
  replayBody.client_mutation_id=mutationIds[0];
  const replay=await post(operator,'/api/v1/dms/documents',replayBody,200);
  expect(replay.document.id).toBe(documentId);
  const listed=await queryDocuments(operator,{site_id:siteId,q:title});
  expect(listed.total).toBe(1);

  // Zielzustandsprüfung: eine unzulässige Kombination wird mit Feldfehlern
  // abgewiesen und bleibt ohne Wirkung auf die gespeicherte Akte.
  const berlinDay=(date:Date)=>new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Berlin',year:'numeric',month:'2-digit',day:'2-digit'}).format(date);
  const today=berlinDay(new Date());
  const reviewDate=berlinDay(new Date(Date.now()+7*86_400_000));
  const invalidPatch=await operator.context.patch(`/api/v1/dms/documents/${documentId}`,{
    headers:operator.headers,data:{valid_from:'2030-01-01',valid_until:'2029-01-01'},
  });
  const invalidBody=JSON.parse(await invalidPatch.text()) as Row;
  expect(invalidPatch.status()).toBe(400);
  expect(invalidBody.fields.valid_until).toBeTruthy();
  const validPatch=await operator.context.patch(`/api/v1/dms/documents/${documentId}`,{
    headers:operator.headers,data:{description:'Vollständig geprüfte E2E-Akte',valid_from:today,valid_until:today,review_on:reviewDate},
  });
  await expectStatus(validPatch,200,'Vollständige Metadaten speichern');
  const patchedBody=await readJson(validPatch,'Gespeicherte Metadaten');
  expect(patchedBody.description).toBe('Vollständig geprüfte E2E-Akte');
  expect(berlinDay(new Date(String(patchedBody.valid_until)))).toBe(today);

  const todayList=await queryDocuments(operator,{site_id:siteId,q:title,deadline:'today'});
  expect(todayList.total).toBe(1);
  expect(todayList.rows[0].id).toBe(documentId);
  expect(todayList.stats.frist_today).toBeGreaterThan(0);

  await send(operator,'/api/v1/dms/documents',{...replayBody,title:`${title} verändert`},409);

  const beforeApproval=await operator.context.get(
    `/api/v1/dms/documents/${documentId}/versions/${initial.version.id}/download`,{headers:operator.headers},
  );
  expect([403,409]).toContain(beforeApproval.status());

  await post(operator,`/api/v1/dms/documents/${documentId}/request-review`,{},200);
  // P0-Regression: Hochladende dürfen auch mit Admin-Recht nicht selbst freigeben.
  await send(operator,`/api/v1/dms/documents/${documentId}/approve`,{feedback:null},403);
  const approved=await post(admin,`/api/v1/dms/documents/${documentId}/approve`,{feedback:`E2E ${runId}`},200);
  expect(approved.approval_status).toBe('approved');
  expect(String(approved.approved_version_id)).toBe(String(initial.version.id));

  // P0-Regression: die Akte ist unabhängig von Liste und Pagination per ID ladbar.
  const direct=await operator.context.get(`/api/v1/dms/documents/${documentId}`,{headers:operator.headers});
  const directBody=await readJson(direct,'Direkte Dokumentenakte');
  expect(directBody.id).toBe(documentId);
  expect(String(directBody.approved_version_id)).toBe(String(initial.version.id));
  expect(directBody.submitted_at).toBeTruthy();
  expect(directBody.versions[0].original_filename).toBe('dms-e2e.txt');

  // P0-Regression: die Kennzahl „Prüfung fällig“ filtert tatsächlich, und die
  // Kennzahlen bleiben unabhängig von der aktuellen Tabellenauswahl. Das
  // Prüfdatum wurde vor der Freigabe gesetzt, damit die Freigabe erhalten bleibt.
  const all=await queryDocuments(operator,{site_id:siteId,q:title});
  const due=await queryDocuments(operator,{site_id:siteId,q:title,review_status:'due_soon'});
  expect(due.total).toBeGreaterThan(0);
  expect(due.rows.every((row:Row)=>row.review_state==='due_soon')).toBe(true);
  expect(due.stats.review_due).toBe(all.stats.review_due);
  expect(due.stats.total).toBe(all.stats.total);

  const download=await viewer.context.get(
    `/api/v1/dms/documents/${documentId}/versions/${initial.version.id}/download`,{headers:viewer.headers},
  );
  await expectStatus(download,200,'Viewer-Download nach Freigabe');
  expect(await download.text()).toBe(cleanContent);

  // Exporte nutzen exakt die aktiven Filter und werden revisionssicher auditiert.
  for(const format of ['csv','xlsx','pdf']){
    const params=new URLSearchParams({format,site_id:String(siteId),q:title});
    const exported=await operator.context.get(`/api/v1/dms/documents/export?${params.toString()}`,{headers:operator.headers});
    expect(exported.status(),`Export ${format}`).toBe(200);
    expect(Number(exported.headers()['x-report-row-count'])).toBeGreaterThanOrEqual(1);
    expect(Buffer.from(await exported.body()).byteLength).toBeGreaterThan(0);
  }

  const version=await post(operator,`/api/v1/dms/documents/${documentId}/versions`,{
    content_base64:base64,content_type:'text/plain',file_name:'dms-e2e-v2.txt',client_mutation_id:randomUUID(),
  },201);
  expect(version.version_no).toBe(2);
  expect(version.approval_invalidated).toBe(true);
  const afterVersion=await operator.context.get(`/api/v1/dms/documents/${documentId}`,{headers:operator.headers});
  const afterVersionBody=await readJson(afterVersion,'Akte nach neuer Fassung');
  expect(afterVersionBody.approved_version_id).toBeFalsy();
  expect(afterVersionBody.versions[0].original_filename).toBe('dms-e2e-v2.txt');
  const revoked=await viewer.context.get(
    `/api/v1/dms/documents/${documentId}/versions/${initial.version.id}/download`,{headers:viewer.headers},
  );
  expect([403,404,409]).toContain(revoked.status());

  const filtered=await queryDocuments(operator,{
    site_id:siteId,q:title,approval_status:'pending_approval',scan_status:'available',
    sort:'valid_until',order:'desc',page:1,page_size:10,
  });
  expect(filtered.total).toBe(1);
  expect(filtered.rows[0].id).toBe(documentId);
  expect(filtered.rows[0].approval_status).toBe('pending_approval');
  expect(filtered.stats.pending_approval).toBeGreaterThan(0);
  expect(filtered.filter_options.sites.some((site:Row)=>site.id===siteId)).toBe(true);

  const overview=await operator.context.get('/api/v1/dms/overview',{headers:operator.headers});
  const overviewBody=await readJson(overview,'DMS-Übersicht');
  expect(overviewBody.stats.pending_approval).toBeGreaterThan(0);
  expect(overviewBody.approvals.some((row:Row)=>row.id===documentId)).toBe(true);

  await post(operator,`/api/v1/dms/documents/${documentId}/archive`,{},200);
  await post(operator,`/api/v1/dms/documents/${documentId}/restore`,{},200);

  const history=await operator.context.get(`/api/v1/dms/documents/${documentId}/history`,{headers:operator.headers});
  const events=await readJson(history,'DMS-Historie');
  const eventTypes=events.map((row:Row)=>String(row.event_type));
  for(const event of [
    'dms.document.uploaded','dms.document.approved','dms.document.approval_invalidated',
    'dms.document.archived','dms.document.restored','dms.report.exported',
  ])expect(eventTypes).toContain(event);

  const deleted=await admin.context.delete(`/api/v1/dms/documents/${documentId}`,{
    headers:admin.headers,data:{reason:`E2E ${runId} Remove-Test`},
  });
  await expectStatus(deleted,200,'Dokument löschen');
  const afterDelete=await queryDocuments(operator,{site_id:siteId,q:title});
  expect(afterDelete.total).toBe(0);
  documentId=undefined;
});

test('DMS-Oberfläche zeigt Kennzahlen, Filter und Freigaben ohne Browserfehler',async ({page})=>{
  const errors:string[]=[];
  const uiTitle=`E2E DMS Oberfläche ${runId}`;
  let uiDocumentId:string|undefined;
  page.on('pageerror',error=>errors.push(error.message));
  page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
  try{
    // Die Oberfläche wird bewusst gegen ein eigenes Dokument geprüft. In einer
    // frischen Isolationsumgebung gibt es sonst keine Tabelle mit Zeilen.
    const created=await post(operator,'/api/v1/dms/documents',await uploadBody({
      title:uiTitle,document_number:`E2E-DMS-UI-${runId}`,
    }),201);
    uiDocumentId=String(created.document.id);
    await loginUi(page,email,password);
    await page.goto('/dms');
    await expect(page.getByRole('heading',{name:'Dokumentenmanagement'})).toBeVisible();
    await expect(page.getByRole('button',{name:'Nach Gesamt filtern'})).toBeVisible();
    await expect(page.getByRole('table',{name:'Gefilterte Dokumente'})).toBeVisible();
    await expect(page.getByRole('table',{name:'Gefilterte Dokumente'})).toContainText(uiTitle);
    await expect(page.getByRole('heading',{name:'Offene Freigaben'})).toBeVisible();
    await page.getByLabel('Freigabestatus').selectOption('approved');
    await page.getByRole('button',{name:'Filter anwenden'}).click();
    await expect(page.getByLabel('Freigabestatus')).toHaveValue('approved');
    // P0-Regression: Klick auf „Prüfung fällig“ setzt den echten Prüffilter,
    // und „Gesamt“ führt zurück zur ungefilterten Übersicht.
    await page.getByRole('button',{name:'Nach Prüfung fällig filtern'}).click();
    await expect(page.getByLabel('Prüfstatus')).toHaveValue('due');
    await expect(page.getByLabel('Freigabestatus')).toHaveValue('');
    await page.getByRole('button',{name:'Nach Gesamt filtern'}).click();
    await expect(page.getByLabel('Prüfstatus')).toHaveValue('');

    // Die Akte ist in Fachsektionen gegliedert und vollständig bearbeitbar.
    await page.getByRole('table',{name:'Gefilterte Dokumente'}).getByRole('button',{name:uiTitle}).click();
    const dialog=page.getByRole('dialog');
    await expect(dialog.getByText('Stammdaten').first()).toBeVisible();
    await expect(dialog.getByText('Zuordnungen').first()).toBeVisible();
    await expect(dialog.getByText('Dateiinformationen')).toBeVisible();
    await dialog.locator('input[type="date"]').nth(0).fill('2030-01-01');
    await dialog.locator('input[type="date"]').nth(1).fill('2029-01-01');
    await dialog.getByRole('button',{name:'Änderungen speichern'}).click();
    await expect(dialog.getByRole('alert').first()).toContainText('Gültig bis');
    // Die absichtlich ungültige Prüfung erzeugt genau einen erwarteten HTTP-400-
    // Konsoleneintrag. Alle weiteren Browserfehler bleiben fehlerhaft.
    const expectedValidationError='Failed to load resource: the server responded with a status of 400 (Bad Request)';
    const expectedIndex=errors.indexOf(expectedValidationError);
    if(expectedIndex>=0)errors.splice(expectedIndex,1);
    await dialog.locator('input[type="date"]').nth(0).fill('');
    await dialog.locator('input[type="date"]').nth(1).fill('');
    await dialog.locator('input').first().fill(`${uiTitle} bearbeitet`);
    await dialog.getByRole('button',{name:'Änderungen speichern'}).click();
    await expect(dialog.getByLabel('Titel')).toHaveValue(`${uiTitle} bearbeitet`);
    await dialog.getByRole('button',{name:'Dialog schließen'}).click();

    const downloadPromise=page.waitForEvent('download');
    await page.getByRole('button',{name:'CSV exportieren'}).click();
    const downloadFile=await downloadPromise;
    expect(downloadFile.suggestedFilename()).toContain('dms-bericht');
    expect(errors,`Browserfehler auf der DMS-Seite: ${errors.join(' | ')}`).toEqual([]);
  }finally{
    if(uiDocumentId&&admin){
      const cleanup=await admin.context.delete(`/api/v1/dms/documents/${uiDocumentId}`,{
        headers:admin.headers,data:{reason:`E2E ${runId} Oberfläche aufgeräumt`},
      });
      if(![200,404,409].includes(cleanup.status()))console.warn(`Cleanup DMS-UI-Dokument: HTTP ${cleanup.status()}`);
    }
  }
});

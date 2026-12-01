import {randomUUID} from 'node:crypto';
import {expect,test,type APIResponse} from '@playwright/test';
import {
  adminEmail,adminPassword,berlinDate,createIsolatedSite,decommissionSite,email,errorJson,
  expectStatus,expectStatusIn,fixture,foreignEmail,foreignPassword,loginApi,loginUi,
  password,permissionList,readJson,viewerEmail,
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
let foreign:Session;
let siteId:string|undefined;
let documentId:string|undefined;
const mutationIds:string[]=[];

// Ausbaustufe 2: eigene Objekte, damit die Tests unabhängig von der
// Stage-1-Akte und von fremden Beständen laufen.
const stage2DocumentIds:string[]=[];
const stage2SiteIds:string[]=[];
const stage2CustomerIds:string[]=[];
const stage2RunId=`${runId}-s2`;

const berlinDay=(value:Date=new Date())=>new Intl.DateTimeFormat('en-CA',{
  timeZone:'Europe/Berlin',year:'numeric',month:'2-digit',day:'2-digit',
}).format(value);

async function stage2Request(
  session:Session,
  method:'GET'|'POST'|'PATCH'|'PUT'|'DELETE',
  path:string,
  data?:unknown,
  headers:Record<string,string>=session.headers,
):Promise<APIResponse>{
  return session.context.fetch(path,{method,headers,data:data===undefined?undefined:data});
}

/** Liest echte Antworten, ohne Erfolgsmeldungen zu simulieren. */
async function stage2Json(
  session:Session,
  method:'GET'|'POST'|'PATCH'|'PUT'|'DELETE',
  path:string,
  data:unknown|undefined,
  expected:number,
  label:string,
):Promise<Row>{
  const response=await stage2Request(session,method,path,data);
  const text=await response.text();
  let body:Row;
  try{body=text?JSON.parse(text) as Row:{};}
  catch{body={raw:text};}
  expect(response.status(),`${label}: HTTP ${response.status()} ${text}`).toBe(expected);
  return body;
}

async function stage2Binary(session:Session,path:string,label:string):Promise<{response:APIResponse;body:Buffer}>{
  const response=await session.context.get(path,{headers:session.headers});
  const body=await response.body();
  expect(response.status(),`${label}: HTTP ${response.status()}, ${body.byteLength} Byte`).toBe(200);
  return {response,body};
}

async function stage2Upload(overrides:Row={}):Promise<{body:Row;requestBody:Row;id:string;versionId:string;mutationId:string}>{
  const requestBody=await uploadBody({
    title:`E2E DMS2 ${stage2RunId}`,document_number:`E2E-DMS2-${stage2RunId}`,...overrides,
  });
  const mutationId=String(requestBody.client_mutation_id);
  const created=await post(operator,'/api/v1/dms/documents',requestBody,201);
  const id=String(created.document.id);
  stage2DocumentIds.push(id);
  return {body:created,requestBody,id,versionId:String(created.version.id),mutationId};
}

function stage2Document(session:Session,id:string):Promise<Row>{
  return stage2Json(session,'GET',`/api/v1/dms/documents/${id}`,undefined,200,'Direkte Akte');
}

function stage2History(session:Session,id:string):Promise<Row[]>{
  return stage2Json(session,'GET',`/api/v1/dms/documents/${id}/history`,undefined,200,'DMS-Historie').then(
    body=>body as unknown as Row[],
  );
}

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

async function submitAndApprove(id:string,versionId:string):Promise<void>{
  await post(operator,`/api/v1/dms/documents/${id}/request-review`,{},200);
  const approved=await post(admin,`/api/v1/dms/documents/${id}/approve`,{
    feedback:`E2E ${stage2RunId} Vier-Augen-Freigabe`,
  },200);
  expect(String(approved.approved_version_id),'Freigabe muss die eingereichte Fassung binden.').toBe(versionId);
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
  foreign=await loginApi(playwright,foreignEmail,foreignPassword,'dms-e2e-foreign');
  expect(foreign.tenantId,`Fremdmandant muss sich vom E2E-Tenant unterscheiden.`).not.toBe(operator.tenantId);
  siteId=await createIsolatedSite(operator,'DMS',runId);
});

test.afterAll(async ()=>{
  if(documentId&&admin){
    const response=await admin.context.delete(`/api/v1/dms/documents/${documentId}`,{
      headers:admin.headers,data:{reason:`E2E ${runId} aufgeräumt`},
    });
    if(![200,404,409].includes(response.status()))console.warn(`Cleanup DMS-Dokument: HTTP ${response.status()}`);
  }
  for(const id of new Set(stage2DocumentIds)){
    // Koppelte Dokumente vor dem Kundenlöschen entkoppeln: die bestehende
    // Paar-Prüfung erlaubt kein customer_id=NULL bei gesetztem Kundentyp.
    const unlink=await stage2Request(admin,'PATCH',`/api/v1/dms/documents/${id}`,{
      customer_id:null,customer_document_category:null,reason:`E2E ${stage2RunId} Kundenverknüpfung gelöst`,
    });
    if(![200,404,409].includes(unlink.status()))console.warn(`Cleanup DMS2-Kundenverknüpfung ${id}: HTTP ${unlink.status()}`);
    const response=await admin.context.delete(`/api/v1/dms/documents/${id}`,{
      headers:admin.headers,data:{reason:`E2E ${stage2RunId} aufgeräumt`},
    });
    if(![200,404,409].includes(response.status()))console.warn(`Cleanup DMS2-Dokument ${id}: HTTP ${response.status()}`);
  }
  for(const id of new Set(stage2CustomerIds)){
    const response=await admin.context.delete(`/api/v1/customers/${id}`,{headers:admin.headers});
    if(![200,204,404,409].includes(response.status()))console.warn(`Cleanup DMS2-Kunde ${id}: HTTP ${response.status()}`);
  }
  for(const id of new Set(stage2SiteIds))await decommissionSite(operator,id,`DMS2 ${stage2RunId}`);
  if(siteId&&operator)await decommissionSite(operator,siteId,`DMS ${runId}`);
  for(const session of [operator,admin,viewer,foreign])await session?.context.dispose();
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
  const today=berlinDay();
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

test.describe('DMS-Ausbaustufe 2 – echte API-Abläufe',()=>{
  test('01 Upload: Ablage, Idempotenz und Fassungsintegrität',async()=>{
    const uploadTitle=`E2E DMS2 Upload ${stage2RunId}`;
    const created=await stage2Upload({title:uploadTitle,document_number:`E2E-DMS2-U-${stage2RunId}`});
    expect(created.body.version.lifecycle_state).toBe('available');
    expect(created.body.document.approval_status).toBe('draft');

    const replayBody={...created.requestBody};
    replayBody.client_mutation_id=created.mutationId;
    const replay=await post(operator,'/api/v1/dms/documents',replayBody,200);
    expect(replay.document.id).toBe(created.id);

    const list=await stage2Json(operator,'GET',
      `/api/v1/dms/documents?${new URLSearchParams({site_id:String(siteId),q:uploadTitle}).toString()}`,
      undefined,200,'Dokumentenliste nach Upload');
    expect((list as unknown as Row[]).filter(row=>String(row.title)===uploadTitle)).toHaveLength(1);

    const direct=await stage2Document(operator,created.id);
    expect(direct.id).toBe(created.id);
    expect(direct.versions[0].original_filename).toBe('dms-e2e.txt');
    expect(String(direct.versions[0].sha256)).toMatch(/^[a-f0-9]{64}$/);
  });

  test('02 Metadaten: Zielzustand, Feldfehler und Audit',async()=>{
    const {id}=await stage2Upload({title:`E2E DMS2 Metadaten ${stage2RunId}`});
    const invalid=await stage2Json(operator,'PATCH',`/api/v1/dms/documents/${id}`,
      {valid_from:berlinDate(2),valid_until:berlinDate(1)},400,'Ungültige Metadaten');
    expect(invalid.fields?.valid_until).toBeTruthy();

    const description=`Vollständig geprüfte E2E-Akte ${stage2RunId}`;
    const patched=await stage2Json(operator,'PATCH',`/api/v1/dms/documents/${id}`,{
      description,valid_from:berlinDate(-1),valid_until:berlinDate(30),review_on:berlinDate(7),
    },200,'Metadaten speichern');
    expect(patched.description).toBe(description);

    const direct=await stage2Document(operator,id);
    expect(berlinDay(new Date(String(direct.valid_until)))).toBe(berlinDate(30));
    expect(berlinDay(new Date(String(direct.review_on)))).toBe(berlinDate(7));
    const events=await stage2History(operator,id);
    expect(events.map(row=>String(row.event_type))).toContain('dms.document.updated');
  });

  test('03 Freigabe: Vier-Augen, Selbstfreigabe und Fassungszugriff',async()=>{
    const created=await stage2Upload({
      title:`E2E DMS2 Freigabe ${stage2RunId}`,
      valid_from:berlinDate(-1),valid_until:berlinDate(365),review_on:berlinDate(365),
    });
    // Vorschau und Download dürfen eine nicht freigegebene Fassung nicht ausliefern.
    for(const action of ['preview','download']){
      const blocked=await stage2Request(operator,'GET',
        `/api/v1/dms/documents/${created.id}/versions/${created.versionId}/${action}`);
      await expectStatusIn(blocked,[403,409],`${action} vor Freigabe`);
    }
    await post(operator,`/api/v1/dms/documents/${created.id}/request-review`,{},200);
    await send(operator,`/api/v1/dms/documents/${created.id}/approve`,{feedback:null},403);

    const approved=await post(admin,`/api/v1/dms/documents/${created.id}/approve`,{
      feedback:`E2E ${stage2RunId}`,
    },200);
    expect(approved.approval_status).toBe('approved');
    expect(String(approved.approved_version_id)).toBe(created.versionId);

    const download=await stage2Request(viewer,'GET',
      `/api/v1/dms/documents/${created.id}/versions/${created.versionId}/download`);
    await expectStatus(download,200,'Viewer-Download nach Freigabe');
    expect(await download.text()).toBe(cleanContent);
    const preview=await stage2Request(viewer,'GET',
      `/api/v1/dms/documents/${created.id}/versions/${created.versionId}/preview`);
    await expectStatus(preview,200,'Viewer-Vorschau nach Freigabe');
  });

  test('04 Frist: begründete Änderung und lückenlose Historie',async()=>{
    const created=await stage2Upload({
      title:`E2E DMS2 Frist ${stage2RunId}`,
      valid_from:berlinDate(-1),valid_until:berlinDate(1),review_on:berlinDate(7),
    });
    const withoutReason=await stage2Json(operator,'PATCH',
      `/api/v1/dms/documents/${created.id}/deadline`,{valid_until:berlinDate(9)},400,'Frist ohne Begründung');
    expect(withoutReason.error).toBeTruthy();

    const reason=`Frist verschoben ${stage2RunId}`;
    const changed=await stage2Json(operator,'PATCH',`/api/v1/dms/documents/${created.id}/deadline`,{
      valid_until:berlinDate(9),next_action:'Nachweis anfordern',processing_status:'in_progress',reason,
    },200,'Frist mit Begründung');
    expect(berlinDay(new Date(String(changed.valid_until)))).toBe(berlinDate(9));
    expect(changed.next_action).toBe('Nachweis anfordern');

    const history=await stage2Json(operator,'GET',
      `/api/v1/dms/deadlines/history?${new URLSearchParams({document_id:created.id,page:'1',page_size:'25'}).toString()}`,
      undefined,200,'Fristenhistorie');
    const rows=(history.rows??[]) as Row[];
    expect(rows.some(row=>row.field==='valid_until'&&row.reason===reason&&row.actor_email===email)).toBe(true);

    const query=await stage2Json(operator,'GET',
      `/api/v1/dms/deadlines/query?${new URLSearchParams({document_id:created.id,page:'1',page_size:'25'}).toString()}`,
      undefined,200,'Fristenabfrage');
    expect((query.rows as Row[]).some(row=>row.id===created.id)).toBe(true);
    expect(typeof query.total).toBe('number');
  });

  test('05 Aufgabe: Anlegen, Abschlusskommentar und Verlauf',async()=>{
    const created=await stage2Upload({
      title:`E2E DMS2 Aufgabe ${stage2RunId}`,
      valid_from:berlinDate(-1),valid_until:berlinDate(365),review_on:berlinDate(365),
    });
    await submitAndApprove(created.id,created.versionId);
    const taskBody={
      title:`Frist prüfen ${stage2RunId}`,description:'E2E-Maßnahme aus der Akte',
      document_id:created.id,source_type:'document',priority:'high',
      due_at:new Date(Date.now()+2*86_400_000).toISOString(),
    };
    const task=await stage2Json(operator,'POST','/api/v1/dms/tasks',taskBody,201,'Aufgabe anlegen');
    const replay=await stage2Json(operator,'POST','/api/v1/dms/tasks',taskBody,200,'Aufgaben-Wiederholung');
    expect(replay.id).toBe(task.id);

    const query=await stage2Json(operator,'GET',
      `/api/v1/dms/tasks/query?${new URLSearchParams({document_id:created.id,page:'1',page_size:'25'}).toString()}`,
      undefined,200,'Aufgabenabfrage');
    expect((query.rows as Row[]).some(row=>row.id===task.id&&row.status==='open')).toBe(true);

    const withoutComment=await stage2Json(operator,'PATCH',`/api/v1/dms/tasks/${task.id}`,
      {status:'done'},400,'Abschluss ohne Kommentar');
    expect(String(withoutComment.error)).toContain('Abschlusskommentar');

    const comment=`Erledigt ${stage2RunId}`;
    const done=await stage2Json(operator,'PATCH',`/api/v1/dms/tasks/${task.id}`,
      {status:'done',completion_comment:comment},200,'Aufgabe abschließen');
    expect(done.status).toBe('done');
    expect(done.completion_comment).toBe(comment);

    const history=await stage2Json(operator,'GET',`/api/v1/dms/tasks/${task.id}/history`,
      undefined,200,'Aufgabenverlauf');
    const events=history as unknown as Row[];
    expect(events.map(row=>String(row.event_type))).toEqual(expect.arrayContaining(['created','status_changed']));
    expect(events.some(row=>String(row.comment??'')===comment)).toBe(true);
  });

  test('06 Zuweisung: verantwortliche und betroffene Mitarbeitende',async()=>{
    const {id}=await stage2Upload({title:`E2E DMS2 Zuweisung ${stage2RunId}`});
    const employeeId=fixture.employeeId;
    // Die isolierte Akte liegt auf einem eigens angelegten Objekt; der Fixture-
    // Mitarbeiter muss dort real zugeordnet sein, damit die serverseitige
    // Zuordnungsprüfung greift (wie in der Zielumgebung).
    await stage2Json(operator,'POST',`/api/v1/employees/${employeeId}/object-assignments`,{
      site_id:String(siteId),assignment_type:'operational',starts_on:berlinDate(0),primary_assignment:false,
      reason:`E2E DMS2 Zuweisung ${stage2RunId}`,
    },201,'Mitarbeiter am Isolationsobjekt zugeordnet');
    const task=await stage2Json(operator,'POST','/api/v1/dms/tasks',{
      title:`Zuordnung prüfen ${stage2RunId}`,document_id:id,source_type:'quality',
      assigned_employee_id:employeeId,affected_employee_ids:[employeeId],
    },201,'Zugewiesene Aufgabe');

    const assigned=await stage2Json(operator,'GET',
      `/api/v1/dms/tasks/query?${new URLSearchParams({assigned:employeeId,page:'1',page_size:'25'}).toString()}`,
      undefined,200,'Aufgaben nach Zuweisung');
    expect((assigned.rows as Row[]).some(row=>row.id===task.id)).toBe(true);

    const invalid=await stage2Json(operator,'PATCH',`/api/v1/dms/tasks/${task.id}`,
      {assigned_employee_id:randomUUID()},400,'Unbekannte Zuweisung');
    expect(invalid.error).toBeTruthy();

    const cleared=await stage2Json(operator,'PATCH',`/api/v1/dms/tasks/${task.id}`,
      {assigned_employee_id:null},200,'Zuweisung aufheben');
    expect(cleared.assigned_employee_id).toBeFalsy();
    const after=await stage2Json(operator,'GET',
      `/api/v1/dms/tasks/query?${new URLSearchParams({assigned:employeeId,page:'1',page_size:'25'}).toString()}`,
      undefined,200,'Aufgaben nach Aufhebung');
    expect((after.rows as Row[]).some(row=>row.id===task.id)).toBe(false);
  });

  test('07 Erinnerung: echte Fälligkeit und autorisierter Verlauf',async()=>{
    const {id}=await stage2Upload({
      title:`E2E DMS2 Erinnerung ${stage2RunId}`,
      valid_from:berlinDate(-10),valid_until:berlinDate(0),review_on:berlinDate(0),
      responsible_employee_id:fixture.employeeId,
    });
    const due=await stage2Document(operator,id);
    expect(due.days_until_expiry).toBe(0);
    expect(['due_soon','overdue']).toContain(due.review_state);

    const history=await stage2Json(operator,'GET',
      `/api/v1/dms/reminders/history?${new URLSearchParams({document_id:id,page:'1',page_size:'25'}).toString()}`,
      undefined,200,'Erinnerungsverlauf');
    expect(typeof history.total).toBe('number');
    expect(Array.isArray(history.rows)).toBe(true);
    for(const row of (history.rows??[]) as Row[]){
      expect(String(row.event_type)).toMatch(/^dms\./);
      expect(Number(row.stage)).toBeGreaterThanOrEqual(0);
    }
    await stage2Json(operator,'GET',
      `/api/v1/dms/reminders/history?${new URLSearchParams({document_id:randomUUID()}).toString()}`,
      undefined,404,'Erinnerungen einer fremden Akte');
  });

  test('08 Eskalation: Bestätigung, Lösung und Audit',async()=>{
    const {id}=await stage2Upload({title:`E2E DMS2 Eskalation ${stage2RunId}`});
    const invalid=await stage2Json(operator,'POST',`/api/v1/dms/documents/${id}/escalation/acknowledge`,
      {reason:'   '},400,'Eskalation ohne Grund');
    expect(invalid.error).toBeTruthy();

    const acknowledged=await stage2Json(operator,'POST',`/api/v1/dms/documents/${id}/escalation/acknowledge`,{
      reason:`Eskalation geprüft ${stage2RunId}`,next_action:'Nachweis anfordern',next_review_on:berlinDate(7),
    },200,'Eskalation bestätigen');
    expect(acknowledged.escalation_status).toBe('acknowledged');
    expect(acknowledged.escalation_label).toBe('Bestätigt');

    const resolved=await stage2Json(operator,'POST',`/api/v1/dms/documents/${id}/escalation/acknowledge`,{
      reason:'Maßnahme abgeschlossen',resolved:true,
    },200,'Eskalation lösen');
    expect(resolved.escalation_status).toBe('resolved');
    expect((await stage2Document(operator,id)).escalation_status).toBe('resolved');

    const events=(await stage2History(operator,id)).map(row=>String(row.event_type));
    expect(events).toContain('dms.escalation.acknowledged');
    expect(events).toContain('dms.escalation.resolved');
  });

  test('09 Bericht: Übersicht und qualitätsbasierte Abfrage',async()=>{
    const overview=await stage2Json(operator,'GET','/api/v1/dms/reports/overview',undefined,200,'Berichtsübersicht');
    expect((overview.kinds as Row[]).map(row=>row.kind)).toEqual(['inventory','deadlines','quality','activity']);
    expect(overview.timezone).toBe('Europe/Berlin');
    expect(overview.max_rows).toBe(5000);
    expect(typeof overview.stats.total).toBe('number');

    const quality=await stage2Json(operator,'GET','/api/v1/dms/quality/query?page=1&page_size=25',
      undefined,200,'Qualitätsabfrage');
    for(const row of (quality.rows??[]) as Row[]){
      expect(row.quality_status).toBeTruthy();
      expect(row.quality_label).toBeTruthy();
      expect(row.issue_summary).toBeTruthy();
    }
    const filtered=await stage2Json(operator,'GET',
      '/api/v1/dms/quality/query?quality=handlungsbedarf&page=1&page_size=25',
      undefined,200,'Qualitätsfilter');
    expect(((filtered.rows??[]) as Row[]).every(row=>row.quality_status==='handlungsbedarf')).toBe(true);
  });

  test('10 Export: echte Dateien aller Berichtsarten und Formate',async()=>{
    const exportSiteId=await createIsolatedSite(operator,'DMS2Export',`${stage2RunId}-export`);
    stage2SiteIds.push(exportSiteId);
    const created=await stage2Upload({
      title:`E2E DMS2 Bericht ${stage2RunId}`,site_id:exportSiteId,
      valid_from:berlinDate(-1),valid_until:berlinDate(365),review_on:berlinDate(365),
    });
    await submitAndApprove(created.id,created.versionId);

    for(const kind of ['inventory','deadlines','quality','activity']){
      for(const format of ['csv','xlsx','pdf']){
        const params=new URLSearchParams({format,site_id:exportSiteId});
        const {response,body}=await stage2Binary(operator,
          `/api/v1/dms/reports/${kind}/export?${params.toString()}`,`Export ${kind}/${format}`);
        expect(Number(response.headers()['x-report-row-count'])).toBeGreaterThanOrEqual(1);
        expect(Number(response.headers()['x-report-total'])).toBeGreaterThanOrEqual(1);
        expect(body.byteLength).toBeGreaterThan(0);
        if(format==='csv'){
          const text=body.toString('utf8');
          // Aktivitätsberichte enthalten Audit-Vorfälle, keine Dokumenttitel.
          if(kind==='activity')expect(text).toContain(created.id);
          else expect(text).toContain(`E2E DMS2 Bericht ${stage2RunId}`);
        }
        if(format==='xlsx')expect(body.subarray(0,2).toString()).toBe('PK');
        if(format==='pdf')expect(body.subarray(0,4).toString()).toBe('%PDF');
      }
    }
    const events=(await stage2History(operator,created.id)).map(row=>String(row.event_type));
    expect(events).toContain('dms.report.exported');
  });

  test('11 Archivierung: Richtlinie, Löschvorschlag und Vier-Augen-Entscheid',async()=>{
    const documentType=`E2E2-${stage2RunId}`;
    const {id}=await stage2Upload({title:`E2E DMS2 Archiv ${stage2RunId}`,document_type:documentType});
    const policyName=`E2E2 Aufbewahrung ${stage2RunId}`;
    await stage2Json(operator,'PUT','/api/v1/dms/retention/policies',{
      name:policyName,retention_days:30,document_type:documentType,
      start_basis:'version_created',legal_hold:false,deletion_hold:false,enabled:true,
    },200,'Aufbewahrungsrichtlinie');
    const policies=await stage2Json(operator,'GET','/api/v1/dms/retention/policies',undefined,200,'Richtlinien');
    expect(((policies.rows??[]) as Row[]).some(row=>row.name===policyName)).toBe(true);

    const proposal=await stage2Json(operator,'POST','/api/v1/dms/deletion-requests',{
      document_id:id,reason:`Aufbewahrungsfrist ${stage2RunId}`,
    },201,'Löschvorschlag');
    expect(proposal.status).toBe('proposed');
    const decision=await stage2Json(admin,'POST',`/api/v1/dms/deletion-requests/${proposal.id}/decision`,{
      decision:'approved',reason:'E2E Vier-Augen-Entscheid',
    },200,'Löschvorschlag entschieden');
    expect(decision.status).toBe('approved');

    const archived=await stage2Json(operator,'POST',`/api/v1/dms/documents/${id}/archive-stage2`,
      {reason:`E2E Archivierung ${stage2RunId}`},200,'Archivierung');
    expect(archived.approval_status).toBe('archived');
    expect(archived.archived_at).toBeTruthy();
    await stage2Json(operator,'POST',`/api/v1/dms/documents/${id}/archive-stage2`,
      {reason:'Wiederholung'},409,'Doppelte Archivierung');

    const archiveQuery=await stage2Json(operator,'GET',
      '/api/v1/dms/archive/query?status=archiviert&page=1&page_size=25',undefined,200,'Archivabfrage');
    expect(((archiveQuery.rows??[]) as Row[]).some(row=>row.id===id)).toBe(true);
  });

  test('12 Wiederherstellung: Archivzustand und Fassungsrechte',async()=>{
    const {id}=await stage2Upload({title:`E2E DMS2 Restore ${stage2RunId}`});
    await stage2Json(operator,'POST',`/api/v1/dms/documents/${id}/archive-stage2`,
      {reason:`E2E Archivierung ${stage2RunId}`},200,'Archivierung');
    const restored=await stage2Json(operator,'POST',`/api/v1/dms/documents/${id}/restore-stage2`,
      {reason:`E2E Wiederherstellung ${stage2RunId}`},200,'Wiederherstellung');
    expect(restored.approval_status).toBe('draft');
    expect(restored.archived_at).toBeFalsy();
    await stage2Json(operator,'POST',`/api/v1/dms/documents/${id}/restore-stage2`,
      {reason:'Wiederholung'},409,'Doppelte Wiederherstellung');

    const direct=await stage2Document(operator,id);
    expect(direct.approval_status).toBe('draft');
    expect(direct.archived_at).toBeFalsy();
    const events=(await stage2History(operator,id)).map(row=>String(row.event_type));
    expect(events).toContain('dms.document.archived');
    expect(events).toContain('dms.document.restored');
  });

  test('13 Rollen: Lesen, Schreiben, Sperren und Mandantengrenze',async()=>{
    const {id}=await stage2Upload({title:`E2E DMS2 Rollen ${stage2RunId}`});
    const readable=await stage2Json(viewer,'GET','/api/v1/dms/tasks/query?page=1&page_size=25',
      undefined,200,'Viewer liest Aufgaben');
    expect(Array.isArray(readable.rows)).toBe(true);
    expect(permissionList(viewer)).not.toContain('dms:write');

    await stage2Json(viewer,'POST','/api/v1/dms/tasks',
      {title:`Viewer Aufgabe ${stage2RunId}`,document_id:id},403,'Viewer legt keine Aufgabe an');
    await stage2Json(viewer,'PATCH',`/api/v1/dms/documents/${id}/deadline`,
      {valid_until:berlinDate(9),reason:`Viewer ${stage2RunId}`},403,'Viewer ändert keine Frist');
    await stage2Json(viewer,'POST',`/api/v1/dms/documents/${id}/archive-stage2`,
      {reason:`Viewer ${stage2RunId}`},403,'Viewer archiviert nicht');

    await stage2Json(operator,'PATCH',`/api/v1/dms/documents/${id}/holds`,
      {legal_hold:true,deletion_hold:false,reason:`Operator ${stage2RunId}`},403,'Operator ohne dms:delete');
    const held=await stage2Json(admin,'PATCH',`/api/v1/dms/documents/${id}/holds`,
      {legal_hold:true,deletion_hold:false,reason:`Admin ${stage2RunId}`},200,'Admin setzt Rechtssperre');
    expect(held.legal_hold).toBe(true);
    await stage2Json(admin,'POST','/api/v1/dms/deletion-requests',
      {document_id:id,reason:`Trotz Sperre ${stage2RunId}`},409,'Sperre blockiert Löschvorschlag');

    await expectStatusIn(await stage2Request(foreign,'GET',`/api/v1/dms/documents/${id}`),
      [403,404],'Fremdmandant liest Akte nicht');
    await expectStatusIn(await stage2Request(foreign,'PATCH',`/api/v1/dms/documents/${id}/deadline`,
      {valid_until:berlinDate(9),reason:`Fremdmandant ${stage2RunId}`}),
    [403,404],'Fremdmandant ändert Akte nicht');
  });

  test('14 Negative Fälle: fehlende CSRF und unberechtigte Kundendaten',async()=>{
    const {id}=await stage2Upload({title:`E2E DMS2 Negativ ${stage2RunId}`});
    await errorJson(await stage2Request(operator,'POST','/api/v1/dms/tasks',
      {title:`Ohne CSRF ${stage2RunId}`,document_id:id},{}),403,'Aufgabe ohne CSRF');
    await errorJson(await stage2Request(operator,'PATCH',`/api/v1/dms/documents/${id}/deadline`,
      {valid_until:berlinDate(9),reason:`Ohne CSRF ${stage2RunId}`},{}),403,'Frist ohne CSRF');

    const customer=await stage2Json(operator,'POST','/api/v1/customers',{
      name:`E2E DMS2 Kunde ${stage2RunId}`,customer_status:'active',
    },201,'Kunde für Kundendokument');
    stage2CustomerIds.push(String(customer.id));
    await stage2Json(operator,'POST',`/api/v1/customers/${customer.id}/sites`,{
      site_id:String(siteId),relationship_type:'operational',is_primary:false,
    },201,'Kunde mit E2E-Objekt verknüpft');
    const customerTitle=`E2E DMS2 Kundendokument ${stage2RunId}`;
    const customerDoc=await stage2Upload({
      title:customerTitle,customer_id:String(customer.id),customer_document_category:'contract',
    });
    const ownRead=await stage2Document(operator,customerDoc.id);
    expect(ownRead.customer_id).toBe(String(customer.id));

    await stage2Json(viewer,'PATCH',`/api/v1/dms/documents/${customerDoc.id}/deadline`,
      {valid_until:berlinDate(9),reason:`Kundendaten ${stage2RunId}`},403,'Viewer ändert Kundendaten nicht');
    const viewerUpload=await uploadBody({
      title:`Viewer Kundendokument ${stage2RunId}`,customer_id:String(customer.id),
      customer_document_category:'contract',
    });
    await stage2Json(viewer,'POST','/api/v1/dms/documents',viewerUpload,403,'Viewer lädt Kundendaten nicht hoch');
    await expectStatusIn(await stage2Request(foreign,'GET',`/api/v1/dms/documents/${customerDoc.id}`),
      [403,404],'Fremdmandant liest Kundendaten nicht');
  });

  test('15 Stage-2-Arbeitsbereiche: echte Browser-Navigation',async ({page})=>{
    await loginUi(page,email,password);
    await page.goto('/dms?bereich=fristen');
    await expect(page.getByTestId('dms2-fristen-root')).toBeVisible();
    await expect(page.getByTestId('dms2-tab-fristen')).toHaveAttribute('aria-current','page');

    for(const [tab,root] of [
      ['aufgaben','dms2-aufgaben-root'],['berichte','dms2-berichte-root'],
      ['qualitaet','dms2-qualitaet-root'],['archiv','dms2-archiv-root'],
    ]){
      await page.getByTestId(`dms2-tab-${tab}`).click();
      await expect(page.getByTestId(root)).toBeVisible();
      await expect(page.getByTestId(`dms2-tab-${tab}`)).toHaveAttribute('aria-current','page');
    }

    await page.getByTestId('dms2-tab-dokumente').click();
    await expect(page.getByRole('heading',{name:'Dokumentenmanagement'})).toBeVisible();
  });
});

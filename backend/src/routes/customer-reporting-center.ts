/**
 * P5-Routen für das integrierte Kundenberichts- und Reporting-Center.
 *
 * Die Routen sind additiv und werden vor den bestehenden `/customer-reports/:kind`
 * Exporten montiert. Jede Route prüft Mandant, Kunde, Objekt und das getrennte
 * Recht serverseitig. Kunden-PDFs und Portalantworten enthalten ausschließlich
 * die in `customer-reporting-center.ts` definierte Allowlist.
 */
import {Router,Request} from 'express';
import {z} from 'zod';
import {randomUUID} from 'node:crypto';
import {query,withTenantContext,withTransaction} from '../db/pool.js';
import {requireAuth,requireCsrf,requirePermission} from '../middleware/auth.js';
import {recordAudit} from '../services/audit.js';
import {logger} from '../middleware/errors.js';
import {sendEmail} from '../services/notifications.js';
import {
  effectivePermissionScope,normalizePermissionGrants,type PermissionScope,
} from '../types/authorization.js';
import {
  CUSTOMER_REPORT_EXPORT_VERSION,CUSTOMER_REPORT_SNAPSHOT_VERSION,MAX_CUSTOMER_REPORT_ROWS,
  checkCustomerReportIntegrity,customerReportComparison,customerReportDataVersion,
  customerReportDayRange,customerReportKindLabel,
  customerReportRows,customerReportSnapshotFingerprint,customerReportSummary,
  type CustomerReportComparison,type CustomerReportFilters,type CustomerReportKind,type CustomerReportRow,
} from '../services/customer-report-domain.js';
import {
  CUSTOMER_REPORT_SECTION_KEYS,CUSTOMER_REPORT_SECTION_LABELS,CUSTOMER_REPORT_TYPES,
  customerReportDashboard,customerReportIdempotencyKey,customerReportNumber,customerReportPeriod,
  customerReportTemplateSnapshot,
  customerReportType,customerReportTypeLabel,defaultCustomerReportTemplate,isCustomerReportType,
  nextCustomerReportRun,normalizeCustomerReportTemplate,recordCustomerReportDelivery,
  type CustomerReportPeriodMode,
  type CustomerReportTypeSlug,
} from '../services/customer-reporting-center.js';
import {pdfCustomerReport} from '../services/pdf.js';
import {dmsScanner,dmsStorage} from './dms.js';
import {sha256} from '../services/dms-providers.js';

const uuid=z.string().uuid();
const scopes:PermissionScope[]=['tenant','site','system'];
const day=/^\d{4}-\d{2}-\d{2}$/;
type Row=Record<string,unknown>;
type ReleaseRow=Row&{
  id:string;tenant_id:string;customer_id:string;title:string;kind:string;report_type:string;
  status:string;filters:CustomerReportFilters|string;allowed_site_ids:string[]|string;
  rows:CustomerReportRow[]|string;row_count:number;fingerprint:string;
  fingerprint_version?:number;export_version?:number;snapshot_at?:string|null;
  data_version?:string|null;comparison?:CustomerReportComparison|string|null;
  documentation_profile:string;created_by:string;created_at:string;previewed_at?:string;
  approved_by?:string|null;approved_at?:string|null;rejected_reason?:string|null;
  revoked_reason?:string|null;revoked_at?:string|null;customer_name?:string;
  report_number?:string|null;version_no?:number;series_id?:string|null;supersedes_id?:string|null;
  template_id?:string|null;template_version?:number|null;template_snapshot?:unknown;
  settings?:unknown;archived_at?:string|null;sent_at?:string|null;document_id?:string|null;
};

function fail(message:string,status:number):never{
  throw Object.assign(new Error(message),{status});
}
function parseJson<T>(value:unknown,fallback:T):T{
  if(value===null||value===undefined)return fallback;
  if(typeof value==='string'){
    try{return JSON.parse(value) as T;}catch{return fallback;}
  }
  return value as T;
}
function parseSites(value:ReleaseRow['allowed_site_ids']|string[]|null|undefined):string[]{
  if(Array.isArray(value))return value.map(String);
  if(typeof value==='string'){const parsed=parseJson<unknown>(value,[]);return Array.isArray(parsed)?parsed.map(String):[];}
  return [];
}
function parseRows(value:ReleaseRow['rows']):CustomerReportRow[]{
  const parsed=parseJson<unknown>(value,[]);
  return Array.isArray(parsed)?parsed as CustomerReportRow[]:[];
}
function parseFilters(value:ReleaseRow['filters']):CustomerReportFilters{
  return parseJson<CustomerReportFilters>(value,{});
}
function parseComparison(value:ReleaseRow['comparison']):CustomerReportComparison|null{
  return parseJson<CustomerReportComparison|null>(value,null);
}
function userScope(req:Request,permission:string){
  const user=req.user!;
  const grants=normalizePermissionGrants(user.permissionGrants,user.permissions);
  const scope=effectivePermissionScope(grants,permission,{role:user.role,isSystemAdmin:user.isSystemAdmin===true});
  if(!scope)throw fail('Unzureichende Berechtigungen',403);
  return scope;
}
function siteScope(req:Request,permission:string):string[]|null{
  return userScope(req,permission)==='site'?(req.user!.siteIds??[]):null;
}

async function customerSiteIds(tenantId:string,customerId:string,dayValue:string){
  const customer=(await query<{id:string}>(
    `SELECT id FROM customers WHERE tenant_id=$1 AND id=$2
       AND (started_on IS NULL OR started_on <= $3::date)
       AND (ended_on IS NULL OR ended_on >= $3::date)`,[tenantId,customerId,dayValue])).rows[0];
  if(!customer)throw fail('Kunde nicht gefunden',404);
  const links=(await query<{site_id:string}>(
    `SELECT cs.site_id FROM customer_sites cs
     WHERE cs.tenant_id=$1 AND cs.customer_id=$2 AND cs.relationship_status='active'
       AND (cs.starts_on IS NULL OR cs.starts_on <= $3::date)
       AND (cs.ends_on IS NULL OR cs.ends_on >= $3::date)`,[tenantId,customerId,dayValue])).rows;
  return links.map(link=>link.site_id);
}
async function scopedCustomerSites(req:Request,customerId:string,dayValue:string,permission:string,siteId?:string|null){
  const linked=await customerSiteIds(req.user!.tenantId,customerId,dayValue);
  const scope=userScope(req,permission);
  const allowed=scope==='site'?linked.filter(id=>(req.user!.siteIds??[]).includes(id)):linked;
  if(siteId){
    if(!linked.includes(siteId))throw fail('Objekt ist dem Kunden nicht zugeordnet',409);
    if(scope==='site'&&!(req.user!.siteIds??[]).includes(siteId))throw fail('Kein Zugriff auf Objekt',403);
    return [siteId];
  }
  if(!allowed.length)throw fail('Kein Zugriff auf Kundenobjekte',403);
  return allowed;
}
async function resolveTemplate(tenantId:string,customerId:string,reportType:string,templateId:string|null){
  if(templateId){
    const result=await query(`SELECT * FROM customer_report_templates WHERE tenant_id=$1 AND id=$2`,
      [tenantId,templateId]);
    const template=result.rows[0];
    if(!template)throw fail('Vorlage nicht gefunden',404);
    if(String(template.status)!=='active')throw fail('Archivierte Vorlagen können nicht verwendet werden',409);
    if(String(template.report_type)!==reportType)throw fail('Vorlage passt nicht zum Berichtstyp',409);
    if(template.customer_id&&String(template.customer_id)!==customerId)
      throw fail('Vorlage gehört einem anderen Kunden',403);
    return template;
  }
  const result=await query(
    `SELECT * FROM customer_report_templates WHERE tenant_id=$1 AND status='active' AND report_type=$2
       AND (customer_id=$3 OR customer_id IS NULL)
     ORDER BY is_default DESC,customer_id NULLS LAST,updated_at DESC LIMIT 1`,
    [tenantId,reportType,customerId]);
  return result.rows[0]??null;
}
function templateSnapshotOrDefault(template:Record<string,unknown>|null,reportType:string){
  if(template)return customerReportTemplateSnapshot(template);
  const config=defaultCustomerReportTemplate(reportType);
  return {id:null,name:null,version:1,report_type:reportType,branding:config.branding,sections:config.sections};
}
function templateConfigFromSnapshot(snapshot:Record<string,unknown>|null){
  return normalizeCustomerReportTemplate({branding:snapshot?.branding,sections:snapshot?.sections});
}
async function releaseFor(req:Request,id:string,permission:string){
  const scope=userScope(req,permission);
  const result=await query<ReleaseRow>(
    `SELECT r.*,c.name AS customer_name FROM customer_report_releases r
     JOIN customers c ON c.tenant_id=r.tenant_id AND c.id=r.customer_id
     WHERE r.tenant_id=$1 AND r.id=$2`,[req.user!.tenantId,id]);
  const release=result.rows[0];
  if(!release)throw fail('Kundenbericht nicht gefunden',404);
  const sites=parseSites(release.allowed_site_ids);
  if(scope==='site'&&!sites.some(site=>(req.user!.siteIds??[]).includes(site)))
    throw fail('Kein Zugriff auf diesen Bericht',403);
  return release;
}
function publicRelease(release:ReleaseRow){
  const filters=parseFilters(release.filters);
  const range=customerReportDayRange(filters);
  return {
    id:release.id,title:release.title,kind:release.kind,kind_label:customerReportKindLabel(release.kind),
    report_type:release.report_type,report_type_label:customerReportTypeLabel(release.report_type),
    status:release.status,customer_id:release.customer_id,customer_name:release.customer_name??null,
    report_number:release.report_number??null,version_no:Number(release.version_no??1),
    row_count:Number(release.row_count),fingerprint:release.fingerprint,
    fingerprint_version:Number(release.fingerprint_version??1),
    export_version:Number(release.export_version??CUSTOMER_REPORT_EXPORT_VERSION),
    snapshot_at:release.snapshot_at??null,data_version:release.data_version??null,
    comparison:parseComparison(release.comparison),
    integrity_status:checkCustomerReportIntegrity(release).valid?'gueltig':'abweichung',
    integrity_valid:checkCustomerReportIntegrity(release).valid,
    from:filters.from??range.fromDay,to:filters.to??range.toDay,
    site_id:filters.site_id??null,documentation_profile:release.documentation_profile??'DIN 77200 – Dokumentationsprofil, keine Zertifizierung',
    created_by:release.created_by,created_at:release.created_at,previewed_at:release.previewed_at,
    approved_by:release.approved_by??null,approved_at:release.approved_at??null,
    rejected_reason:release.rejected_reason??null,revoked_reason:release.revoked_reason??null,
    revoked_at:release.revoked_at??null,sent_at:release.sent_at??null,archived_at:release.archived_at??null,
    document_id:release.document_id??null,filters,
  };
}


type CreateReleaseInput={
  tenantId:string;userId:string;customerId:string;title:string;reportType:CustomerReportTypeSlug;
  siteId?:string|null;from?:string;to?:string;q?:string;templateId?:string|null;
  settings?:Record<string,unknown>;seriesId?:string|null;supersedesId?:string|null;
  versionNo?:number;allowedSiteIds:string[];
};
async function createRelease(input:CreateReleaseInput){
  const definition=customerReportType(input.reportType);
  const kind:CustomerReportKind=(definition.source_kind==='combined'?'combined':definition.source_kind) as CustomerReportKind;
  const filters:CustomerReportFilters={
    customer_id:input.customerId,from:input.from,to:input.to,site_id:input.siteId??undefined,q:input.q,
    sort:'occurred_at',order:'desc',page:1,page_size:MAX_CUSTOMER_REPORT_ROWS,
  };
  const result=await customerReportRows(input.tenantId,kind,filters,input.allowedSiteIds);
  if(result.total>MAX_CUSTOMER_REPORT_ROWS)
    throw fail(`Der Bericht umfasst ${result.total} Datensätze und überschreitet die Snapshot-Grenze von ${MAX_CUSTOMER_REPORT_ROWS}.`,409);
  const snapshotAt=new Date().toISOString();
  const dataVersion=customerReportDataVersion(result.rows);
  const comparison=await customerReportComparison(input.tenantId,kind,filters,result.total,input.allowedSiteIds);
  const fingerprint=customerReportSnapshotFingerprint(kind,filters,result.rows,{
    snapshotAt,dataVersion,allowedSiteIds:input.allowedSiteIds,exportVersion:CUSTOMER_REPORT_EXPORT_VERSION,comparison,
  });
  const template=await resolveTemplate(input.tenantId,input.customerId,input.reportType,input.templateId??null);
  const config=templateSnapshotOrDefault(template,input.reportType);
  const seriesId=input.seriesId??randomUUID();
  const versionNo=input.versionNo??1;
  const reportNumber=customerReportNumber(input.reportType,versionNo);
  const created=await withTransaction(async client=>{
    const inserted=(await client.query(
      `INSERT INTO customer_report_releases
        (tenant_id,customer_id,title,kind,status,filters,allowed_site_ids,rows,row_count,fingerprint,
         fingerprint_version,export_version,snapshot_at,data_version,comparison,created_by,previewed_at,
         report_type,template_id,template_version,template_snapshot,report_number,version_no,series_id,
         supersedes_id,settings)
       VALUES($1,$2,$3,$4,'draft',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,now(),$16,$17,$18,$19,$20,$21,$22,$23,$24)
       RETURNING id,created_at,status`,
      [input.tenantId,input.customerId,input.title,kind,JSON.stringify(filters),input.allowedSiteIds,
        JSON.stringify(result.rows),result.rows.length,fingerprint,CUSTOMER_REPORT_SNAPSHOT_VERSION,
        CUSTOMER_REPORT_EXPORT_VERSION,snapshotAt,dataVersion,JSON.stringify(comparison),input.userId,
        input.reportType,config.id||null,config.version,JSON.stringify(config),reportNumber,versionNo,
        seriesId,input.supersedesId??null,JSON.stringify(input.settings??{})])).rows[0] as {id:string;status:string;created_at:string};
    await client.query(
      `INSERT INTO customer_report_status_history
        (tenant_id,release_id,version,from_status,to_status,actor_id,fingerprint,snapshot_at)
       VALUES($1,$2,1,NULL,'draft',$3,$4,$5)`,
      [input.tenantId,inserted.id,input.userId,fingerprint,snapshotAt]);
    await recordAudit(input.tenantId,input.userId,'customer_report.created','customer_report',inserted.id,{
      kind,report_type:input.reportType,customer_id:input.customerId,site_ids:input.allowedSiteIds,
      from:filters.from??null,to:filters.to??null,row_count:result.rows.length,version:versionNo,
      template_id:config.id||null,template_version:config.version,series_id:seriesId,
    },client);
    return inserted;
  });
  return {id:created.id,status:created.status,created_at:created.created_at,row_count:result.rows.length,
    report_number:reportNumber,version_no:versionNo,series_id:seriesId,fingerprint,
    template_id:config.id||null,template_version:config.version,rows:result.rows,summary:customerReportSummary(result.rows)};
}

async function pdfForRelease(release:ReleaseRow){  const filters=parseFilters(release.filters);
  const rows=parseRows(release.rows);
  const summary=customerReportSummary(rows);
  const template=parseJson<Record<string,unknown>|null>(release.template_snapshot,null);
  const config=templateConfigFromSnapshot(template);
  return pdfCustomerReport({
    title:release.title,kind_label:customerReportKindLabel(release.kind),
    report_type:release.report_type,report_type_label:customerReportTypeLabel(release.report_type),
    customer_name:release.customer_name??null,from:filters.from??customerReportDayRange(filters).fromDay,
    to:filters.to??customerReportDayRange(filters).toDay,rows,summary,
    comparison:parseComparison(release.comparison),fingerprint:release.fingerprint,
    report_number:release.report_number??null,release_status:release.status,
    report_version:Number(release.version_no??release.fingerprint_version??1),
    snapshot_at:release.snapshot_at??null,
    export_version:Number(release.export_version??CUSTOMER_REPORT_EXPORT_VERSION),
    documentation_profile:release.documentation_profile??null,
    template:{name:template?.name?String(template.name):null,version:Number(template?.version??release.template_version??1),
      branding:config.branding,sections:config.sections},
  });
}

/**
 * Legt das Kunden-PDF im vorhandenen DMS ab. Es entsteht keine zweite
 * Dateiverwaltung; gespeichert werden ausschließlich freigegebene Snapshots.
 * Ein fehlender Scan oder Speicherfehler blockiert die Freigabe nicht, wird
 * aber protokolliert und kann beim Versand erneut versucht werden.
 */
export async function archiveCustomerReportToDms(input:{
  tenantId:string;releaseId:string;userId:string;sessionId:string;
}){
  const release=(await query<ReleaseRow>(
    `SELECT r.*,c.name AS customer_name FROM customer_report_releases r
     JOIN customers c ON c.tenant_id=r.tenant_id AND c.id=r.customer_id
     WHERE r.tenant_id=$1 AND r.id=$2`,[input.tenantId,input.releaseId])).rows[0];
  if(!release)return {stored:false,reason:'not_found' as const};
  if(release.document_id)return {stored:true,document_id:String(release.document_id),reused:true};
  const content=await pdfForRelease(release);
  const documentId=randomUUID();const versionId=randomUUID();
  const objectKey=`${input.tenantId}/${documentId}/${versionId}`;
  try{
    await dmsStorage.put(objectKey,content,'application/pdf');
    const scan=await dmsScanner.scan(content);
    if(!scan.clean)throw new Error('Virenscan hat das PDF abgelehnt');
    const digest=sha256(content);
    const filters=parseFilters(release.filters);
    await withTransaction(async client=>{
      await client.query(
        `INSERT INTO dms_documents
          (id,tenant_id,title,description,document_number,document_type,approval_status,
           approved_by,approved_at,created_by,created_session_id)
         VALUES($1,$2,$3,$4,$5,'customer_report','approved',$6,now(),$6,$7)`,
        [documentId,input.tenantId,`${release.title} (${release.report_number??release.id})`.slice(0,240),
          `Kundenbericht ${release.report_type??'daily'} · ${filters.from??''} bis ${filters.to??''}`.slice(0,500),
          release.report_number??null,input.userId,input.sessionId]);
      await client.query(
        `INSERT INTO dms_versions
          (id,tenant_id,document_id,version_no,object_key,size_bytes,content_type,original_filename,
           sha256,lifecycle_state,uploaded_by,uploaded_session_id,scanned_at)
         VALUES($1,$2,$3,1,$4,$5,'application/pdf',$6,$7,'available',$8,$9,now())`,
        [versionId,input.tenantId,documentId,objectKey,content.byteLength,
          `kundenbericht-${release.report_number??release.id}.pdf`,digest,input.userId,input.sessionId]);
      await client.query(
        `UPDATE dms_documents SET approved_version_id=$3 WHERE tenant_id=$1 AND id=$2`,
        [input.tenantId,documentId,versionId]);
      await client.query(
        `UPDATE customer_report_releases SET document_id=$3,updated_at=now() WHERE tenant_id=$1 AND id=$2`,
        [input.tenantId,release.id,documentId]);
    });
    return {stored:true,document_id:documentId,version_id:versionId,size_bytes:content.byteLength};
  }catch(error){
    await dmsStorage.delete(objectKey).catch(()=>undefined);
    logger.error({error,releaseId:release.id},'Customer report DMS archive failed');
    return {stored:false,reason:'dms_error' as const};
  }
}
async function auditDelivery(req:Request,release:ReleaseRow,delivery:Row,channel:string,recipient:string|null){
  await recordAudit(req.user!.tenantId,req.user!.id,'customer_report.sent','customer_report',release.id,{
    channel,recipient,delivery_id:delivery.id,status:delivery.status,
    version:Number(release.version_no??1),report_type:release.report_type,
  });
}

/* ------------------------------------------------------------------------- */
/* Router                                                                     */
/* ------------------------------------------------------------------------- */
export const customerReportCenterP5Router=Router();
customerReportCenterP5Router.use((req,res,next)=>/^\/(customer-reports|customer-portal)/.test(req.path)
  ?requireAuth(req,res,()=>['POST','PATCH','PUT','DELETE'].includes(req.method)?requireCsrf(req,res,next):next())
  :next());

customerReportCenterP5Router.get('/customer-reports/types',
  requirePermission('customer_reports:read',{allowedScopes:scopes}),
  (_req,res)=>res.json({timezone:'Europe/Berlin',types:CUSTOMER_REPORT_TYPES,sections:
    CUSTOMER_REPORT_SECTION_KEYS.map(key=>({key,label:CUSTOMER_REPORT_SECTION_LABELS[key]}))}));

customerReportCenterP5Router.get('/customer-reports/dashboard',
  requirePermission('customer_reports:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const siteScopeIds=siteScope(req,'customer_reports:read');
    const dashboard=await customerReportDashboard(req.user!.tenantId,siteScopeIds);
    const recent=await query(
      `SELECT r.*,c.name AS customer_name FROM customer_report_releases r
       JOIN customers c ON c.tenant_id=r.tenant_id AND c.id=r.customer_id
       WHERE r.tenant_id=$1 AND ($2::uuid[] IS NULL OR r.allowed_site_ids && $2::uuid[])
       ORDER BY r.updated_at DESC LIMIT 8`,[req.user!.tenantId,siteScopeIds]);
    const templates=await query<{total:number}>(
      `SELECT COUNT(*)::int AS total FROM customer_report_templates
       WHERE tenant_id=$1 AND status='active'`,[req.user!.tenantId]);
    res.json({...dashboard,recent:(recent.rows as ReleaseRow[]).map(publicRelease),
      templates_active:Number(templates.rows[0]?.total??0),
      metric_definitions:{
        entwurf:'Angelegte Berichte im Status Entwurf.',
        in_pruefung:'Zur Freigabe eingereichte Berichte.',
        freigegeben:'Freigegebene, noch nicht versendete Berichte.',
        versendet:'Über einen vorhandenen Kanal bereitgestellte Berichte.',
        fehlgeschlagen:'Fehlgeschlagene Zustellungen der letzten 30 Tage.',
        geplant:'Aktive automatisierte Berichtspläne.',
        ueberfaellig:'Aktive Pläne, deren nächster Lauf überschritten ist.',
      }});
  }catch(error){next(error);}
});

/* ----------------------------- Vorlagen ---------------------------------- */
const templateBody=z.object({
  name:z.string().trim().min(3).max(160),
  customer_id:uuid.nullable().optional(),
  report_type:z.string().refine(isCustomerReportType,'Unbekannter Berichtstyp'),
  branding:z.record(z.string(),z.unknown()).optional(),
  sections:z.array(z.string()).optional(),
  is_default:z.boolean().optional(),
}).strict();
const templatePatch=templateBody.partial().strict();

customerReportCenterP5Router.get('/customer-reports/templates',
  requirePermission('customer_reports:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const params=new URLSearchParams(req.query as Record<string,string>);
    const page=Math.max(1,Number(params.get('page')??1));
    const pageSize=Math.min(100,Math.max(1,Number(params.get('page_size')??25)));
    const values:unknown[]=[req.user!.tenantId];
    const clauses=['tenant_id=$1'];
    const add=(value:unknown,clause:(p:string)=>string)=>{values.push(value);clauses.push(clause(`$${values.length}`));};
    if(params.get('status'))add(params.get('status'),p=>`status=${p}`);
    if(params.get('report_type'))add(params.get('report_type'),p=>`report_type=${p}`);
    if(params.get('customer_id'))add(params.get('customer_id'),p=>`(customer_id=${p}::uuid OR customer_id IS NULL)`);
    if(params.get('q'))add(`%${String(params.get('q')).trim()}%`,p=>`name ILIKE ${p}`);
    const where=clauses.join(' AND ');
    const [rows,total]=await Promise.all([
      query(`SELECT * FROM customer_report_templates WHERE ${where} ORDER BY is_default DESC,updated_at DESC LIMIT $${values.length+1} OFFSET $${values.length+2}`,
        [...values,pageSize,(page-1)*pageSize]),
      query<{total:number}>(`SELECT COUNT(*)::int AS total FROM customer_report_templates WHERE ${where}`,values),
    ]);
    const count=Number(total.rows[0]?.total??0);
    res.json({templates:rows.rows.map(row=>({
      ...row,config:normalizeCustomerReportTemplate({branding:row.branding,sections:row.sections}),
    })),total:count,page,page_size:pageSize,page_count:Math.max(1,Math.ceil(count/pageSize))});
  }catch(error){next(error);}
});

customerReportCenterP5Router.post('/customer-reports/templates',
  requirePermission('customer_reports:templates',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=templateBody.parse(req.body);
    if(body.customer_id)await scopedCustomerSites(req,body.customer_id,customerReportDayRange({}).toDay,'customer_reports:templates');
    const config=normalizeCustomerReportTemplate({branding:body.branding,sections:body.sections});
    const created=await withTransaction(async client=>{
      if(body.is_default){
        await client.query(`UPDATE customer_report_templates SET is_default=false,updated_at=now()
          WHERE tenant_id=$1 AND report_type=$2 AND customer_id IS NOT DISTINCT FROM $3 AND is_default=true`,
          [req.user!.tenantId,body.report_type,body.customer_id??null]);
      }
      return (await client.query(
        `INSERT INTO customer_report_templates
          (tenant_id,customer_id,name,report_type,version,is_default,branding,sections,created_by,updated_by)
         VALUES($1,$2,$3,$4,1,$5,$6::jsonb,$7::jsonb,$8,$8) RETURNING *`,
        [req.user!.tenantId,body.customer_id??null,body.name,body.report_type,body.is_default===true,
          JSON.stringify(config.branding),JSON.stringify(config.sections),req.user!.id])).rows[0];
    });
    await recordAudit(req.user!.tenantId,req.user!.id,'customer_report.template_created',
      'customer_report_template',String(created.id),{report_type:body.report_type,customer_id:body.customer_id??null});
    res.status(201).json({...created,config});
  }catch(error){next(error);}
});

customerReportCenterP5Router.get('/customer-reports/templates/:id',
  requirePermission('customer_reports:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(`SELECT * FROM customer_report_templates WHERE tenant_id=$1 AND id=$2`,
      [req.user!.tenantId,String(req.params.id)]);
    const template=result.rows[0];
    if(!template)throw fail('Vorlage nicht gefunden',404);
    res.json({...template,config:normalizeCustomerReportTemplate({branding:template.branding,sections:template.sections})});
  }catch(error){next(error);}
});

customerReportCenterP5Router.patch('/customer-reports/templates/:id',
  requirePermission('customer_reports:templates',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=templatePatch.parse(req.body);
    const current=(await query(`SELECT * FROM customer_report_templates WHERE tenant_id=$1 AND id=$2`,
      [req.user!.tenantId,String(req.params.id)])).rows[0];
    if(!current)throw fail('Vorlage nicht gefunden',404);
    if(current.status==='archived')throw fail('Archivierte Vorlagen können nicht geändert werden',409);
    const reportType=body.report_type??String(current.report_type);
    const customerId=body.customer_id===undefined?current.customer_id:body.customer_id;
    if(customerId)await scopedCustomerSites(req,customerId,customerReportDayRange({}).toDay,'customer_reports:templates');
    const config=normalizeCustomerReportTemplate({
      branding:body.branding??current.branding,sections:body.sections??current.sections,
    });
    const updated=await withTransaction(async client=>{
      if(body.is_default){
        await client.query(`UPDATE customer_report_templates SET is_default=false,updated_at=now()
          WHERE tenant_id=$1 AND report_type=$2 AND customer_id IS NOT DISTINCT FROM $3 AND is_default=true AND id<>$4`,
          [req.user!.tenantId,reportType,customerId??null,String(req.params.id)]);
      }
      return (await client.query(
        `UPDATE customer_report_templates SET name=COALESCE($3,name),customer_id=$4,report_type=$5,
          version=version+1,is_default=COALESCE($6,is_default),branding=$7::jsonb,sections=$8::jsonb,
          updated_by=$9,updated_at=now()
         WHERE tenant_id=$1 AND id=$2 RETURNING *`,
        [req.user!.tenantId,String(req.params.id),body.name??null,customerId??null,reportType,
          body.is_default??null,JSON.stringify(config.branding),JSON.stringify(config.sections),
          req.user!.id])).rows[0];
    });
    await recordAudit(req.user!.tenantId,req.user!.id,'customer_report.template_updated',
      'customer_report_template',String(req.params.id),{report_type:reportType,version:Number(updated.version)});
    res.json({...updated,config});
  }catch(error){next(error);}
});

customerReportCenterP5Router.post('/customer-reports/templates/:id/duplicate',
  requirePermission('customer_reports:templates',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const current=(await query(`SELECT * FROM customer_report_templates WHERE tenant_id=$1 AND id=$2`,
      [req.user!.tenantId,String(req.params.id)])).rows[0];
    if(!current)throw fail('Vorlage nicht gefunden',404);
    const name=`${String(current.name).slice(0,140)} (Kopie)`;
    const created=(await query(
      `INSERT INTO customer_report_templates
        (tenant_id,customer_id,name,report_type,version,is_default,branding,sections,created_by,updated_by)
       VALUES($1,$2,$3,$4,1,false,$5::jsonb,$6::jsonb,$7,$7) RETURNING *`,
      [req.user!.tenantId,current.customer_id,name,current.report_type,JSON.stringify(current.branding),
        JSON.stringify(current.sections),req.user!.id])).rows[0];
    await recordAudit(req.user!.tenantId,req.user!.id,'customer_report.template_duplicated',
      'customer_report_template',String(created.id),{source_id:String(current.id)});
    res.status(201).json({...created,config:normalizeCustomerReportTemplate({branding:created.branding,sections:created.sections})});
  }catch(error){next(error);}
});

customerReportCenterP5Router.post('/customer-reports/templates/:id/archive',
  requirePermission('customer_reports:templates',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const updated=(await query(
      `UPDATE customer_report_templates SET status='archived',is_default=false,version=version+1,
        updated_by=$3,updated_at=now()
       WHERE tenant_id=$1 AND id=$2 AND status='active' RETURNING id,status,version`,
      [req.user!.tenantId,String(req.params.id),req.user!.id])).rows[0];
    if(!updated)throw fail('Vorlage nicht gefunden oder bereits archiviert',404);
    await recordAudit(req.user!.tenantId,req.user!.id,'customer_report.template_archived',
      'customer_report_template',String(req.params.id),{version:Number(updated.version)});
    res.json(updated);
  }catch(error){next(error);}
});

customerReportCenterP5Router.post('/customer-reports/templates/:id/default',
  requirePermission('customer_reports:templates',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const updated=await withTransaction(async client=>{
      const current=(await client.query(`SELECT * FROM customer_report_templates WHERE tenant_id=$1 AND id=$2 AND status='active'`,
        [req.user!.tenantId,String(req.params.id)])).rows[0];
      if(!current)throw fail('Vorlage nicht gefunden',404);
      await client.query(`UPDATE customer_report_templates SET is_default=false,updated_at=now()
        WHERE tenant_id=$1 AND report_type=$2 AND customer_id IS NOT DISTINCT FROM $3 AND is_default=true`,
        [req.user!.tenantId,current.report_type,current.customer_id]);
      return (await client.query(`UPDATE customer_report_templates SET is_default=true,version=version+1,
        updated_by=$3,updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING id,is_default,version`,
        [req.user!.tenantId,String(req.params.id),req.user!.id])).rows[0];
    });
    await recordAudit(req.user!.tenantId,req.user!.id,'customer_report.template_default',
      'customer_report_template',String(req.params.id),{version:Number(updated.version)});
    res.json(updated);
  }catch(error){next(error);}
});

customerReportCenterP5Router.post('/customer-reports/templates/:id/preview',
  requirePermission('customer_reports:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(`SELECT * FROM customer_report_templates WHERE tenant_id=$1 AND id=$2`,
      [req.user!.tenantId,String(req.params.id)]);
    const template=result.rows[0];
    if(!template)throw fail('Vorlage nicht gefunden',404);
    const config=normalizeCustomerReportTemplate({branding:template.branding,sections:template.sections});
    const type=String(template.report_type);
    const emptyRows:CustomerReportRow[]=[];
    const body=await pdfCustomerReport({
      title:`Vorlagenvorschau · ${template.name}`,kind_label:customerReportTypeLabel(type),
      report_type:type,report_type_label:customerReportTypeLabel(type),
      customer_name:req.user!.email??null,from:'–',to:'–',rows:emptyRows,
      summary:customerReportSummary(emptyRows),comparison:null,fingerprint:'',
      report_number:'VORSCHAU',release_status:'draft',report_version:1,
      documentation_profile:'Layoutvorschau ohne Berichtsdaten',
      template:{name:String(template.name),version:Number(template.version),branding:config.branding,sections:config.sections},
    });
    res.type('application/pdf').set('cache-control','no-store')
      .set('content-disposition','inline; filename="vorlagenvorschau.pdf"').send(body);
  }catch(error){next(error);}
});

/* --------------------------- Berichte / Generator ------------------------- */
const generateBody=z.object({
  title:z.string().trim().min(3).max(160),
  customer_id:uuid,
  report_type:z.string().refine(isCustomerReportType,'Unbekannter Berichtstyp'),
  site_id:uuid.nullable().optional(),
  from:z.string().regex(day).optional(),
  to:z.string().regex(day).optional(),
  q:z.string().trim().max(100).optional(),
  template_id:uuid.nullable().optional(),
  settings:z.record(z.string(),z.unknown()).optional(),
}).strict();

customerReportCenterP5Router.post('/customer-reports/releases/pdf-preview',
  requirePermission('customer_reports:write',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const request=generateBody.parse(req.body);
    const range=customerReportDayRange({from:request.from,to:request.to});
    if(request.from&&request.to&&request.from>request.to)throw fail('Ungültiger Zeitraum',400);
    const allowed=await scopedCustomerSites(req,request.customer_id,range.toDay,
      'customer_reports:write',request.site_id);
    const definition=customerReportType(request.report_type);
    const kind=(definition.source_kind==='combined'?'combined':definition.source_kind) as CustomerReportKind;
    const filters:CustomerReportFilters={
      customer_id:request.customer_id,from:request.from,to:request.to,
      site_id:request.site_id??undefined,q:request.q,sort:'occurred_at',order:'desc',
      page:1,page_size:MAX_CUSTOMER_REPORT_ROWS,
    };
    if(request.from&&request.from>range.toDay||request.to&&request.to>range.toDay)throw fail('Zeitraum liegt in der Zukunft',400);
    const result=await customerReportRows(req.user!.tenantId,kind,filters,allowed);
    if(result.total>MAX_CUSTOMER_REPORT_ROWS)
      throw fail(`Die Vorschau umfasst ${result.total} Datensätze und überschreitet die Grenze von ${MAX_CUSTOMER_REPORT_ROWS}.`,409);
    const customer=(await query<{name:string}>(
      `SELECT name FROM customers WHERE tenant_id=$1 AND id=$2`,
      [req.user!.tenantId,request.customer_id])).rows[0];
    const comparison=await customerReportComparison(req.user!.tenantId,kind,filters,result.total,allowed);
    const template=await resolveTemplate(req.user!.tenantId,request.customer_id,
      request.report_type,request.template_id??null);
    const config=templateSnapshotOrDefault(template,request.report_type);
    const days=customerReportDayRange(filters);
    const body=await pdfCustomerReport({
      title:request.title,kind_label:customerReportTypeLabel(request.report_type),
      report_type:request.report_type,report_type_label:customerReportTypeLabel(request.report_type),
      customer_name:customer?.name??null,from:filters.from??days.fromDay,to:filters.to??days.toDay,
      rows:result.rows,summary:customerReportSummary(result.rows),comparison,fingerprint:'',
      report_number:'VORSCHAU',release_status:'draft',report_version:1,
      snapshot_at:new Date().toISOString(),
      documentation_profile:'DIN 77200 – Dokumentationsprofil, keine Zertifizierung',
      template:{name:config.name,version:config.version,branding:config.branding,sections:config.sections},
    });
    res.type('application/pdf').set('cache-control','no-store')
      .set('content-disposition','inline; filename="berichtsvorschau.pdf"')
      .set('x-report-preview','true').send(body);
  }catch(error){next(error);}
});

customerReportCenterP5Router.post('/customer-reports/releases/generate',
  requirePermission('customer_reports:write',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=generateBody.parse(req.body);
    const range=customerReportDayRange({from:body.from,to:body.to});
    if(body.from&&body.to&&body.from>body.to)throw fail('Ungültiger Zeitraum',400);
    const allowed=await scopedCustomerSites(req,body.customer_id,range.toDay,'customer_reports:write',body.site_id);
    const created=await createRelease({
      tenantId:req.user!.tenantId,userId:req.user!.id,customerId:body.customer_id,title:body.title,
      reportType:body.report_type,siteId:body.site_id??null,from:body.from,to:body.to,q:body.q,
      templateId:body.template_id??null,settings:body.settings,allowedSiteIds:allowed,
    });
    res.status(201).json({id:created.id,status:created.status,row_count:created.row_count,
      report_number:created.report_number,version_no:created.version_no,series_id:created.series_id,
      template_id:created.template_id,template_version:created.template_version,
      summary:created.summary});
  }catch(error){next(error);}
});

customerReportCenterP5Router.get('/customer-reports/releases',
  requirePermission('customer_reports:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const params=new URLSearchParams(req.query as Record<string,string>);
    const page=Math.max(1,Number(params.get('page')??1));
    const pageSize=Math.min(100,Math.max(1,Number(params.get('page_size')??25)));
    const values:unknown[]=[req.user!.tenantId];
    const clauses=['r.tenant_id=$1'];
    const add=(value:unknown,clause:(p:string)=>string)=>{values.push(value);clauses.push(clause(`$${values.length}`));};
    if(params.get('status'))add(params.get('status'),p=>`r.status=${p}`);
    if(params.get('report_type'))add(params.get('report_type'),p=>`r.report_type=${p}`);
    if(params.get('customer_id'))add(params.get('customer_id'),p=>`r.customer_id=${p}::uuid`);
    if(params.get('site_id'))add(params.get('site_id'),p=>`r.allowed_site_ids @> ARRAY[${p}::uuid]`);
    if(params.get('from'))add(params.get('from'),p=>`(r.filters->>'from' IS NULL OR r.filters->>'from' >= ${p})`);
    if(params.get('to'))add(params.get('to'),p=>`(r.filters->>'to' IS NULL OR r.filters->>'to' <= ${p})`);
    if(params.get('q'))add(`%${String(params.get('q')).trim()}%`,p=>`(r.title ILIKE ${p} OR c.name ILIKE ${p} OR r.report_number ILIKE ${p})`);
    const scope=userScope(req,'customer_reports:read');
    if(scope==='site')add(req.user!.siteIds??[],p=>`r.allowed_site_ids && ${p}::uuid[]`);
    const where=clauses.join(' AND ');
    const sort=(()=>{
      const allowed:Record<string,string>={
        created_at:'r.created_at',updated_at:'r.updated_at',title:'r.title',status:'r.status',
        report_type:'r.report_type',row_count:'r.row_count',approved_at:'r.approved_at',
      };
      return allowed[params.get('sort')??'']??'r.updated_at';
    })();
    const order=params.get('order')==='asc'?'ASC':'DESC';
    const [rows,total]=await Promise.all([
      query(`SELECT r.*,c.name AS customer_name FROM customer_report_releases r
        JOIN customers c ON c.tenant_id=r.tenant_id AND c.id=r.customer_id
        WHERE ${where} ORDER BY ${sort} ${order},r.id DESC LIMIT $${values.length+1} OFFSET $${values.length+2}`,
        [...values,pageSize,(page-1)*pageSize]),
      query<{total:number}>(`SELECT COUNT(*)::int AS total FROM customer_report_releases r
        JOIN customers c ON c.tenant_id=r.tenant_id AND c.id=r.customer_id WHERE ${where}`,values),
    ]);
    const count=Number(total.rows[0]?.total??0);
    res.json({releases:(rows.rows as ReleaseRow[]).map(publicRelease),total:count,page,
      page_size:pageSize,page_count:Math.max(1,Math.ceil(count/pageSize)),
      timezone:'Europe/Berlin'});
  }catch(error){next(error);}
});

customerReportCenterP5Router.patch('/customer-reports/releases/:id',
  requirePermission('customer_reports:write',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({
      title:z.string().trim().min(3).max(160).optional(),
      template_id:uuid.nullable().optional(),
      settings:z.record(z.string(),z.unknown()).optional(),
    }).strict().parse(req.body);
    const release=await releaseFor(req,String(req.params.id),'customer_reports:write');
    if(release.status!=='draft'&&release.status!=='rejected')throw fail('Nur Entwürfe oder zurückgegebene Berichte sind bearbeitbar',409);
    let templateSnapshot=release.template_snapshot;
    let templateId=release.template_id??null;
    let templateVersion=release.template_version??null;
    if(body.template_id!==undefined){
      const template=await resolveTemplate(req.user!.tenantId,release.customer_id,release.report_type,body.template_id);
      const config=templateSnapshotOrDefault(template,release.report_type);
      templateSnapshot=config;templateId=config.id||null;templateVersion=config.version;
    }
    const updated=(await query(
      `UPDATE customer_report_releases SET title=COALESCE($3,title),template_id=$4,template_version=$5,
        template_snapshot=$6::jsonb,settings=COALESCE($7::jsonb,settings),updated_at=now()
       WHERE tenant_id=$1 AND id=$2 AND status IN ('draft','rejected') RETURNING id,title,status,template_id,template_version`,
      [req.user!.tenantId,String(req.params.id),body.title??null,templateId,templateVersion,
        JSON.stringify(templateSnapshot),body.settings?JSON.stringify(body.settings):null])).rows[0];
    if(!updated)throw fail('Bericht wurde zwischenzeitlich geändert',409);
    await recordAudit(req.user!.tenantId,req.user!.id,'customer_report.updated','customer_report',
      String(req.params.id),{template_id:templateId,template_version:templateVersion,fields:Object.keys(body)});
    res.json(updated);
  }catch(error){next(error);}
});

customerReportCenterP5Router.post('/customer-reports/releases/:id/new-version',
  requirePermission('customer_reports:write',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const release=await releaseFor(req,String(req.params.id),'customer_reports:write');
    if(!['approved','sent','archived','revoked'].includes(release.status))
      throw fail('Eine neue Version ist erst nach Freigabe, Versand oder Widerruf zulässig',409);
    const filters=parseFilters(release.filters);
    const rows=parseRows(release.rows);
    const allowed=parseSites(release.allowed_site_ids);
    const config=templateConfigFromSnapshot(parseJson(release.template_snapshot,null));
    const versionNo=Number(release.version_no??1)+1;
    const reportNumber=customerReportNumber(release.report_type,versionNo);
    const created=await withTransaction(async client=>{
      const inserted=(await client.query(
        `INSERT INTO customer_report_releases
          (tenant_id,customer_id,title,kind,status,filters,allowed_site_ids,rows,row_count,fingerprint,
           fingerprint_version,export_version,snapshot_at,data_version,comparison,created_by,previewed_at,
           report_type,template_id,template_version,template_snapshot,report_number,version_no,series_id,
           supersedes_id,settings)
         VALUES($1,$2,$3,$4,'draft',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,now(),$16,$17,$18,$19,$20,$21,$22,$23,$24)
         RETURNING id,created_at,status`,
        [req.user!.tenantId,release.customer_id,release.title,release.kind,JSON.stringify(filters),allowed,
          JSON.stringify(rows),rows.length,release.fingerprint,Number(release.fingerprint_version??1),
          Number(release.export_version??CUSTOMER_REPORT_EXPORT_VERSION),release.snapshot_at??null,
          release.data_version??null,JSON.stringify(parseComparison(release.comparison)),req.user!.id,
          release.report_type,release.template_id??null,release.template_version??null,
          JSON.stringify(parseJson(release.template_snapshot,{})),reportNumber,versionNo,
          release.series_id??release.id,release.id,JSON.stringify(parseJson(release.settings,{}))])).rows[0] as
          {id:string;status:string;created_at:string};
      await client.query(
        `INSERT INTO customer_report_status_history
          (tenant_id,release_id,version,from_status,to_status,actor_id,fingerprint,snapshot_at)
         VALUES($1,$2,1,NULL,'draft',$3,$4,$5)`,
        [req.user!.tenantId,inserted.id,req.user!.id,release.fingerprint,release.snapshot_at??null]);
      await recordAudit(req.user!.tenantId,req.user!.id,'customer_report.version_created','customer_report',
        inserted.id,{supersedes_id:release.id,version_no:versionNo,report_number:reportNumber},client);
      return inserted;
    });
    res.status(201).json({id:created.id,status:created.status,version_no:versionNo,
      report_number:reportNumber,supersedes_id:release.id,series_id:release.series_id??release.id,
      template_version:config.sections.length?release.template_version??null:null});
  }catch(error){next(error);}
});

customerReportCenterP5Router.post('/customer-reports/releases/:id/archive',
  requirePermission('customer_reports:archive',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const release=await releaseFor(req,String(req.params.id),'customer_reports:archive');
    if(release.status==='archived')return res.json({id:release.id,status:'archived',archived_at:release.archived_at});
    if(!['approved','sent','revoked','rejected'].includes(release.status))
      throw fail('Nur freigegebene, versendete, widerrufene oder zurückgegebene Berichte können archiviert werden',409);
    const updated=(await query(
      `UPDATE customer_report_releases SET status='archived',archived_at=now(),updated_at=now()
       WHERE tenant_id=$1 AND id=$2 AND status=$3 RETURNING id,status,archived_at`,
      [req.user!.tenantId,release.id,release.status])).rows[0];
    if(!updated)throw fail('Bericht wurde zwischenzeitlich geändert',409);
    await query(`INSERT INTO customer_report_status_history
      (tenant_id,release_id,version,from_status,to_status,actor_id,fingerprint,snapshot_at)
      VALUES($1,$2,(SELECT COALESCE(MAX(version),0)+1 FROM customer_report_status_history WHERE tenant_id=$1 AND release_id=$2),
        $3,'archived',$4,$5,$6)`,
      [req.user!.tenantId,release.id,release.status,req.user!.id,release.fingerprint,release.snapshot_at??null]);
    await recordAudit(req.user!.tenantId,req.user!.id,'customer_report.archived','customer_report',release.id,
      {from_status:release.status,version_no:Number(release.version_no??1)});
    res.json(updated);
  }catch(error){next(error);}
});

const sendBody=z.object({
  channel:z.enum(['portal','download','email','internal']),
  recipient:z.string().trim().email().max(320).optional(),
  note:z.string().trim().max(500).optional(),
}).strict();

customerReportCenterP5Router.post('/customer-reports/releases/:id/send',
  requirePermission('customer_reports:send',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=sendBody.parse(req.body??{});
    const release=await releaseFor(req,String(req.params.id),'customer_reports:send');
    if(release.status==='sent'){
      const existing=(await query(`SELECT * FROM customer_report_deliveries WHERE tenant_id=$1 AND release_id=$2
        ORDER BY created_at DESC LIMIT 1`,[req.user!.tenantId,release.id])).rows[0];
      return res.json({idempotent:true,release_status:'sent',delivery:existing??null});
    }
    if(release.status!=='approved')throw fail('Nur freigegebene Berichte dürfen versendet werden',409);
    const integrity=checkCustomerReportIntegrity(release);
    if(!integrity.valid)throw fail(`Snapshot-Integrität verletzt: ${integrity.reason}`,409);
    if(req.sessionDbId)await archiveCustomerReportToDms({tenantId:req.user!.tenantId,
      releaseId:release.id,userId:req.user!.id,sessionId:req.sessionDbId});
    if(body.channel==='email'&&!body.recipient)throw fail('Für den E-Mail-Versand ist eine vorhandene Empfängeradresse erforderlich',400);
    let delivery:Row;
    if(body.channel==='email'){
      try{
        await sendEmail(body.recipient!,`Kundenbericht: ${release.title}`,
          `Der freigegebene Bericht „${release.title}“ (${release.report_number??release.id}) steht für Sie im Kundenportal bereit.`);
        delivery=await recordCustomerReportDelivery({tenantId:req.user!.tenantId,releaseId:release.id,
          channel:'email',recipient:body.recipient,status:'sent',requestedBy:req.user!.id,
          metadata:{report_number:release.report_number??null,version_no:release.version_no??1}});
      }catch(error){
        const message=error instanceof Error?error.message:'E-Mail-Versand fehlgeschlagen';
        delivery=await recordCustomerReportDelivery({tenantId:req.user!.tenantId,releaseId:release.id,
          channel:'email',recipient:body.recipient,status:'failed',error:message,requestedBy:req.user!.id});
        await recordAudit(req.user!.tenantId,req.user!.id,'customer_report.send_failed','customer_report',
          release.id,{channel:'email',error:message.slice(0,500)});
        throw Object.assign(new Error(`E-Mail-Versand fehlgeschlagen: ${message}`),{status:502,delivery});
      }
    }else{
      delivery=await recordCustomerReportDelivery({tenantId:req.user!.tenantId,releaseId:release.id,
        channel:body.channel,status:'sent',requestedBy:req.user!.id,
        metadata:{report_number:release.report_number??null,version_no:release.version_no??1,note:body.note??null}});
    }
    await withTransaction(async client=>{
      await client.query(`UPDATE customer_report_releases SET status='sent',sent_at=now(),updated_at=now()
        WHERE tenant_id=$1 AND id=$2 AND status='approved'`,[req.user!.tenantId,release.id]);
      await client.query(`INSERT INTO customer_report_status_history
        (tenant_id,release_id,version,from_status,to_status,actor_id,fingerprint,snapshot_at)
        VALUES($1,$2,(SELECT COALESCE(MAX(version),0)+1 FROM customer_report_status_history WHERE tenant_id=$1 AND release_id=$2),
          'approved','sent',$3,$4,$5)`,
        [req.user!.tenantId,release.id,req.user!.id,release.fingerprint,release.snapshot_at??null]);
    });
    await auditDelivery(req,release,delivery,body.channel,body.recipient??null);
    res.json({release_status:'sent',delivery});
  }catch(error){next(error);}
});

customerReportCenterP5Router.get('/customer-reports/releases/:id/pdf',
  requirePermission('customer_reports:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const release=await releaseFor(req,String(req.params.id),'customer_reports:read');
    const preview=req.query.preview==='1'||req.query.preview==='true';
    if(!preview&&!['approved','sent','archived'].includes(release.status))
      throw fail('Nur freigegebene oder versendete Berichte dürfen als Kunden-PDF geladen werden',409);
    if(!preview){
      const exportScope=userScope(req,'customer_reports:export');
      if(exportScope==='site'&&!parseSites(release.allowed_site_ids).some(site=>(req.user!.siteIds??[]).includes(site)))
        throw fail('Kein Exportzugriff auf diesen Bericht',403);
      const integrity=checkCustomerReportIntegrity(release);
      if(!integrity.valid)throw fail(`Snapshot-Integrität verletzt: ${integrity.reason}`,409);
      await recordCustomerReportDelivery({tenantId:req.user!.tenantId,releaseId:release.id,channel:'download',
        status:'sent',requestedBy:req.user!.id,metadata:{report_number:release.report_number??null}});
    }
    const body=await pdfForRelease(release);
    const suffix=preview?'vorschau':'bericht';
    res.type('application/pdf').set('cache-control','no-store')
      .set('content-disposition',`attachment; filename="kundenbericht-${suffix}-${release.report_number??release.id}.pdf"`)
      .set('x-report-version',String(release.version_no??1))
      .set('x-report-preview',String(preview)).send(body);
  }catch(error){next(error);}
});

customerReportCenterP5Router.get('/customer-reports/releases/:id/deliveries',
  requirePermission('customer_reports:delivery',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const release=await releaseFor(req,String(req.params.id),'customer_reports:delivery');
    const result=await query(`SELECT id,channel,recipient,status,error_message,requested_by,metadata,created_at,sent_at
      FROM customer_report_deliveries WHERE tenant_id=$1 AND release_id=$2 ORDER BY created_at DESC LIMIT 200`,
      [req.user!.tenantId,release.id]);
    res.json({deliveries:result.rows});
  }catch(error){next(error);}
});

customerReportCenterP5Router.get('/customer-reports/deliveries',
  requirePermission('customer_reports:delivery',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const params=new URLSearchParams(req.query as Record<string,string>);
    const page=Math.max(1,Number(params.get('page')??1));
    const pageSize=Math.min(100,Math.max(1,Number(params.get('page_size')??25)));
    const values:unknown[]=[req.user!.tenantId];
    const clauses=['d.tenant_id=$1'];
    const add=(value:unknown,clause:(p:string)=>string)=>{values.push(value);clauses.push(clause(`$${values.length}`));};
    if(params.get('status'))add(params.get('status'),p=>`d.status=${p}`);
    if(params.get('channel'))add(params.get('channel'),p=>`d.channel=${p}`);
    if(params.get('customer_id'))add(params.get('customer_id'),p=>`r.customer_id=${p}::uuid`);
    const scope=userScope(req,'customer_reports:delivery');
    if(scope==='site')add(req.user!.siteIds??[],p=>`r.allowed_site_ids && ${p}::uuid[]`);
    const where=clauses.join(' AND ');
    const [rows,total]=await Promise.all([
      query(`SELECT d.id,d.release_id,d.channel,d.recipient,d.status,d.error_message,d.metadata,
          d.created_at,d.sent_at,r.title,r.report_number,r.customer_id,c.name AS customer_name
        FROM customer_report_deliveries d
        JOIN customer_report_releases r ON r.tenant_id=d.tenant_id AND r.id=d.release_id
        JOIN customers c ON c.tenant_id=r.tenant_id AND c.id=r.customer_id
        WHERE ${where} ORDER BY d.created_at DESC LIMIT $${values.length+1} OFFSET $${values.length+2}`,
        [...values,pageSize,(page-1)*pageSize]),
      query<{total:number}>(`SELECT COUNT(*)::int AS total FROM customer_report_deliveries d
        JOIN customer_report_releases r ON r.tenant_id=d.tenant_id AND r.id=d.release_id WHERE ${where}`,values),
    ]);
    const count=Number(total.rows[0]?.total??0);
    res.json({deliveries:rows.rows,total:count,page,page_size:pageSize,
      page_count:Math.max(1,Math.ceil(count/pageSize))});
  }catch(error){next(error);}
});

customerReportCenterP5Router.get('/customer-reports/archive',
  requirePermission('customer_reports:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const scope=userScope(req,'customer_reports:read');
    const params:unknown[]=[req.user!.tenantId];
    let clause='r.tenant_id=$1 AND r.status=\'archived\'';
    if(scope==='site'){params.push(req.user!.siteIds??[]);clause+=` AND r.allowed_site_ids && $2::uuid[]`;}
    const result=await query(`SELECT r.*,c.name AS customer_name FROM customer_report_releases r
      JOIN customers c ON c.tenant_id=r.tenant_id AND c.id=r.customer_id
      WHERE ${clause} ORDER BY r.archived_at DESC NULLS LAST LIMIT 200`,params);
    res.json({releases:(result.rows as ReleaseRow[]).map(publicRelease)});
  }catch(error){next(error);}
});

/* ------------------------------ Zeitpläne -------------------------------- */
const scheduleBody=z.object({
  name:z.string().trim().min(3).max(160),
  customer_id:uuid,
  site_id:uuid.nullable().optional(),
  report_type:z.string().refine(isCustomerReportType,'Unbekannter Berichtstyp'),
  template_id:uuid.nullable().optional(),
  title_template:z.string().trim().min(3).max(200),
  frequency:z.enum(['daily','weekly','monthly','individual']),
  hour:z.coerce.number().int().min(0).max(23),
  minute:z.coerce.number().int().min(0).max(59),
  weekday:z.coerce.number().int().min(1).max(7).nullable().optional(),
  day_of_month:z.coerce.number().int().min(1).max(28).nullable().optional(),
  timezone:z.string().trim().min(1).max(80).optional(),
  period_mode:z.enum(['previous_day','previous_week','previous_month','rolling_30d','current_period']).optional(),
  responsible_user_id:uuid.nullable().optional(),
  requires_approval:z.boolean().optional(),
  auto_send:z.boolean().optional(),
  delivery_channel:z.enum(['portal','download','email']).optional(),
  delivery_recipient:z.string().trim().email().max(320).nullable().optional(),
  enabled:z.boolean().optional(),
}).strict();

customerReportCenterP5Router.get('/customer-reports/schedules',
  requirePermission('customer_reports:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const scope=userScope(req,'customer_reports:read');
    const values:unknown[]=[req.user!.tenantId];
    let clause='s.tenant_id=$1';
    if(scope==='site'){values.push(req.user!.siteIds??[]);clause+=` AND (s.site_id IS NULL OR s.site_id=ANY($2::uuid[]))`;}
    const result=await query(`SELECT s.*,c.name AS customer_name,si.name AS site_name,
        (SELECT COUNT(*)::int FROM customer_report_schedule_runs r WHERE r.tenant_id=s.tenant_id AND r.schedule_id=s.id) AS run_count
      FROM customer_report_schedules s
      JOIN customers c ON c.tenant_id=s.tenant_id AND c.id=s.customer_id
      LEFT JOIN sites si ON si.tenant_id=s.tenant_id AND si.id=s.site_id
      WHERE ${clause} ORDER BY s.enabled DESC,s.next_run_at NULLS LAST,s.name`,values);
    res.json({schedules:result.rows});
  }catch(error){next(error);}
});

customerReportCenterP5Router.post('/customer-reports/schedules',
  requirePermission('customer_reports:automate',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=scheduleBody.parse(req.body);
    if(body.auto_send&&body.requires_approval===false)throw fail('Automatischer Versand setzt eine Freigabepflicht voraus',400);
    if(body.delivery_channel==='email'&&!body.delivery_recipient)throw fail('Für E-Mail ist eine vorhandene Empfängeradresse erforderlich',400);
    const allowed=await scopedCustomerSites(req,body.customer_id,customerReportDayRange({}).toDay,
      'customer_reports:automate',body.site_id);
    if(body.template_id){
      const template=await resolveTemplate(req.user!.tenantId,body.customer_id,body.report_type,body.template_id);
      if(!template)throw fail('Vorlage nicht gefunden',404);
    }
    const nextRun=nextCustomerReportRun({frequency:body.frequency,hour:body.hour,minute:body.minute,
      weekday:body.weekday,day_of_month:body.day_of_month,timezone:body.timezone});
    const created=(await query(
      `INSERT INTO customer_report_schedules
        (tenant_id,name,customer_id,site_id,report_type,template_id,title_template,frequency,hour,minute,
         weekday,day_of_month,timezone,period_mode,responsible_user_id,requires_approval,auto_send,
         delivery_channel,delivery_recipient,enabled,next_run_at,created_by)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)
       RETURNING *`,
      [req.user!.tenantId,body.name,body.customer_id,body.site_id??null,body.report_type,
        body.template_id??null,body.title_template,body.frequency,body.hour,body.minute,
        body.weekday??null,body.day_of_month??null,body.timezone??'Europe/Berlin',
        body.period_mode??'previous_day',body.responsible_user_id??null,
        body.requires_approval!==false,body.auto_send===true,body.delivery_channel??'portal',
        body.delivery_recipient??null,body.enabled!==false,nextRun.toISOString(),req.user!.id])).rows[0];
    await recordAudit(req.user!.tenantId,req.user!.id,'customer_report.schedule_created',
      'customer_report_schedule',String(created.id),{report_type:body.report_type,customer_id:body.customer_id,
        frequency:body.frequency,site_ids:allowed});
    res.status(201).json(created);
  }catch(error){next(error);}
});

customerReportCenterP5Router.patch('/customer-reports/schedules/:id',
  requirePermission('customer_reports:automate',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=scheduleBody.partial().extend({enabled:z.boolean().optional()}).strict().parse(req.body);
    const current=(await query(`SELECT * FROM customer_report_schedules WHERE tenant_id=$1 AND id=$2`,
      [req.user!.tenantId,String(req.params.id)])).rows[0];
    if(!current)throw fail('Zeitplan nicht gefunden',404);
    const customerId=body.customer_id??String(current.customer_id);
    const siteId=body.site_id===undefined?current.site_id:body.site_id;
    await scopedCustomerSites(req,customerId,customerReportDayRange({}).toDay,'customer_reports:automate',siteId??null);
    const timing={
      frequency:(body.frequency??current.frequency) as 'daily'|'weekly'|'monthly'|'individual',
      hour:Number(body.hour??current.hour),minute:Number(body.minute??current.minute),
      weekday:body.weekday??current.weekday,day_of_month:body.day_of_month??current.day_of_month,
      timezone:body.timezone??String(current.timezone),
    };
    const enabled=body.enabled??Boolean(current.enabled);
    const nextRun=enabled?nextCustomerReportRun(timing):null;
    const updated=(await query(
      `UPDATE customer_report_schedules SET name=COALESCE($3,name),customer_id=$4,site_id=$5,
        report_type=COALESCE($6,report_type),template_id=$7,title_template=COALESCE($8,title_template),
        frequency=$9,hour=$10,minute=$11,weekday=$12,day_of_month=$13,timezone=$14,
        period_mode=COALESCE($15,period_mode),responsible_user_id=$16,
        requires_approval=COALESCE($17,requires_approval),auto_send=COALESCE($18,auto_send),
        delivery_channel=COALESCE($19,delivery_channel),delivery_recipient=$20,enabled=$21,
        next_run_at=$22,updated_at=now()
       WHERE tenant_id=$1 AND id=$2 RETURNING *`,
      [req.user!.tenantId,String(req.params.id),body.name??null,customerId,siteId??null,
        body.report_type??null,body.template_id===undefined?current.template_id:body.template_id,
        body.title_template??null,timing.frequency,timing.hour,timing.minute,
        timing.weekday??null,timing.day_of_month??null,timing.timezone,body.period_mode??null,
        body.responsible_user_id===undefined?current.responsible_user_id:body.responsible_user_id,
        body.requires_approval??null,body.auto_send??null,body.delivery_channel??null,
        body.delivery_recipient===undefined?current.delivery_recipient:body.delivery_recipient,
        enabled,nextRun?.toISOString()??null])).rows[0];
    if(updated.auto_send&&updated.requires_approval===false)throw fail('Automatischer Versand setzt eine Freigabepflicht voraus',400);
    await recordAudit(req.user!.tenantId,req.user!.id,'customer_report.schedule_updated',
      'customer_report_schedule',String(req.params.id),{enabled,next_run_at:nextRun?.toISOString()??null});
    res.json(updated);
  }catch(error){next(error);}
});

customerReportCenterP5Router.delete('/customer-reports/schedules/:id',
  requirePermission('customer_reports:automate',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(`DELETE FROM customer_report_schedules WHERE tenant_id=$1 AND id=$2 RETURNING id`,
      [req.user!.tenantId,String(req.params.id)]);
    if(!result.rows[0])throw fail('Zeitplan nicht gefunden',404);
    await recordAudit(req.user!.tenantId,req.user!.id,'customer_report.schedule_deleted',
      'customer_report_schedule',String(req.params.id),{});
    res.json({id:String(req.params.id),deleted:true});
  }catch(error){next(error);}
});

customerReportCenterP5Router.get('/customer-reports/schedules/:id/runs',
  requirePermission('customer_reports:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(`SELECT * FROM customer_report_schedule_runs
      WHERE tenant_id=$1 AND schedule_id=$2 ORDER BY created_at DESC LIMIT 200`,
      [req.user!.tenantId,String(req.params.id)]);
    res.json({runs:result.rows});
  }catch(error){next(error);}
});

customerReportCenterP5Router.post('/customer-reports/schedules/:id/run',
  requirePermission('customer_reports:automate',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({from:z.string().regex(day).optional(),to:z.string().regex(day).optional()}).strict().parse(req.body??{});
    const run=await enqueueScheduleRun(req.user!.tenantId,String(req.params.id),body.from,body.to);
    const executed=await executeScheduleRun(req.user!.tenantId,String(run.id));
    res.status(202).json(executed);
  }catch(error){next(error);}
});

/* ----------------------- Automatisierung (Worker) ------------------------ */
type ScheduleRow=Row&{
  id:string;tenant_id:string;name:string;customer_id:string;site_id?:string|null;
  report_type:CustomerReportTypeSlug;template_id?:string|null;title_template:string;
  frequency:'daily'|'weekly'|'monthly'|'individual';hour:number;minute:number;weekday?:number|null;day_of_month?:number|null;
  timezone:string;period_mode:CustomerReportPeriodMode;responsible_user_id?:string|null;
  requires_approval:boolean;auto_send:boolean;delivery_channel:string;delivery_recipient?:string|null;
  enabled:boolean;created_by:string;
};

async function enqueueScheduleRun(tenantId:string,scheduleId:string,from?:string,to?:string){
  const schedule=(await query<ScheduleRow>(`SELECT * FROM customer_report_schedules
    WHERE tenant_id=$1 AND id=$2`,[tenantId,scheduleId])).rows[0];
  if(!schedule)throw fail('Zeitplan nicht gefunden',404);
  const period=from&&to?{from,to}:customerReportPeriod(schedule.period_mode,new Date(),schedule.timezone);
  const key=customerReportIdempotencyKey(schedule.id,period);
  const inserted=(await query(
    `INSERT INTO customer_report_schedule_runs
      (tenant_id,schedule_id,idempotency_key,status,period_from,period_to)
     VALUES($1,$2,$3,'queued',$4,$5)
     ON CONFLICT (tenant_id,idempotency_key) DO UPDATE SET
       status=CASE WHEN customer_report_schedule_runs.status='failed' THEN 'queued' ELSE customer_report_schedule_runs.status END,
       error_message=CASE WHEN customer_report_schedule_runs.status='failed' THEN NULL ELSE customer_report_schedule_runs.error_message END
     RETURNING *`,[tenantId,schedule.id,key,period.from,period.to])).rows[0];
  return inserted;
}

export async function executeScheduleRun(tenantId:string,runId:string){
  return withTenantContext(tenantId,async()=>{
    const run=(await query<Row>(`SELECT r.*,s.* FROM customer_report_schedule_runs r
      JOIN customer_report_schedules s ON s.tenant_id=r.tenant_id AND s.id=r.schedule_id
      WHERE r.tenant_id=$1 AND r.id=$2`,[tenantId,runId])).rows[0];
    if(!run)throw fail('Lauf nicht gefunden',404);
    const claimed=(await query<Row>(`UPDATE customer_report_schedule_runs
      SET status='running',attempts=attempts+1,started_at=now(),error_message=NULL
      WHERE tenant_id=$1 AND id=$2 AND status IN ('queued','failed') RETURNING *`,[tenantId,runId])).rows[0];
    if(!claimed)return {...run,idempotent:true};
    try{
      const schedule=run as unknown as ScheduleRow;
      const period={from:String(run.period_from).slice(0,10),to:String(run.period_to).slice(0,10)};
      const day=period.to;
      const linked=await customerSiteIds(tenantId,String(schedule.customer_id),day);
      const allowed=schedule.site_id?linked.filter(id=>id===schedule.site_id):linked;
      if(!allowed.length)throw new Error('Für diesen Kunden sind keine zugänglichen Objekte vorhanden');
      const title=String(schedule.title_template).replaceAll('{zeitraum}',`${period.from} bis ${period.to}`);
      const created=await createRelease({
        tenantId,userId:String(schedule.responsible_user_id??schedule.created_by),customerId:String(schedule.customer_id),
        title,reportType:schedule.report_type,siteId:schedule.site_id??null,from:period.from,to:period.to,
        templateId:schedule.template_id??null,allowedSiteIds:allowed,
        settings:{schedule_id:schedule.id,auto_send:schedule.auto_send,delivery_channel:schedule.delivery_channel},
      });
      await query(`UPDATE customer_report_schedule_runs SET status='completed',release_id=$3,finished_at=now()
        WHERE tenant_id=$1 AND id=$2`,[tenantId,runId,created.id]);
      await query(`UPDATE customer_report_schedules SET last_run_at=now(),last_status='completed',last_error=NULL,
        next_run_at=$3,updated_at=now() WHERE tenant_id=$1 AND id=$2`,
        [tenantId,schedule.id,nextCustomerReportRun(schedule).toISOString()]);
      return {id:runId,status:'completed',release_id:created.id,report_number:created.report_number};
    }catch(error){
      const message=error instanceof Error?error.message:String(error);
      const attempts=Number(claimed.attempts??1);
      const terminal=attempts>=Number(run.max_attempts??3);
      await query(`UPDATE customer_report_schedule_runs SET status=$3,error_message=$4,finished_at=$5,
        next_retry_at=$6 WHERE tenant_id=$1 AND id=$2`,
        [tenantId,runId,terminal?'failed':'queued',message.slice(0,500),terminal?new Date():null,
          terminal?null:new Date(Date.now()+Math.min(3600,2**attempts*30)*1000)]);
      await query(`UPDATE customer_report_schedules SET last_run_at=now(),last_status=$3,last_error=$4,updated_at=now()
        WHERE tenant_id=$1 AND id=$2`,[tenantId,String(run.schedule_id??''),terminal?'failed':'queued',message.slice(0,500)]);
      throw error;
    }
  });
}

/** Erzeugt fällige Entwürfe idempotent; Versand bleibt der Freigabe vorbehalten. */
export async function processDueCustomerReportSchedules(tenantId:string){
  return withTenantContext(tenantId,async()=>{
    const due=(await query<ScheduleRow>(`SELECT * FROM customer_report_schedules
      WHERE tenant_id=$1 AND enabled=true AND (next_run_at IS NULL OR next_run_at<=now())
      ORDER BY next_run_at NULLS FIRST LIMIT 50`,[tenantId])).rows;
    const runs:Row[]=[];
    for(const schedule of due){
      const period=customerReportPeriod(schedule.period_mode,new Date(),schedule.timezone);
      const key=customerReportIdempotencyKey(schedule.id,period);
      const run=(await query(
        `INSERT INTO customer_report_schedule_runs
          (tenant_id,schedule_id,idempotency_key,status,period_from,period_to)
         VALUES($1,$2,$3,'queued',$4,$5)
         ON CONFLICT (tenant_id,idempotency_key) DO NOTHING RETURNING *`,
        [tenantId,schedule.id,key,period.from,period.to])).rows[0];
      if(run){
        try{runs.push(await executeScheduleRun(tenantId,String(run.id)));}
        catch(error){logger.error({error,scheduleId:schedule.id},'Customer report schedule failed');}
      }
      await query(`UPDATE customer_report_schedules SET next_run_at=$3,updated_at=now()
        WHERE tenant_id=$1 AND id=$2`,[tenantId,schedule.id,nextCustomerReportRun(schedule).toISOString()]);
    }
    const retries=(await query<Row>(`SELECT id FROM customer_report_schedule_runs
      WHERE tenant_id=$1 AND status IN ('queued','failed') AND (next_retry_at IS NULL OR next_retry_at<=now())
      ORDER BY created_at LIMIT 25`,[tenantId])).rows;
    for(const retry of retries){
      try{runs.push(await executeScheduleRun(tenantId,String(retry.id)));}
      catch{/* Fehler stehen im Lauf; der nächste Tick versucht es erneut. */}
    }
    return runs;
  });
}

/** Nach manueller Freigabe: automatischer Versand nur bei aktivem Plan. */
export async function autoSendApprovedRelease(tenantId:string,releaseId:string,actorUserId:string){
  const release=(await query<ReleaseRow>(`SELECT r.*,c.name AS customer_name FROM customer_report_releases r
    JOIN customers c ON c.tenant_id=r.tenant_id AND c.id=r.customer_id
    WHERE r.tenant_id=$1 AND r.id=$2`,[tenantId,releaseId])).rows[0];
  if(!release||release.status!=='approved')return null;
  const settings=parseJson<Record<string,unknown>>(release.settings,{});
  if(settings.auto_send!==true||!settings.schedule_id)return null;
  const schedule=(await query<ScheduleRow>(`SELECT * FROM customer_report_schedules WHERE tenant_id=$1 AND id=$2`,
    [tenantId,String(settings.schedule_id)])).rows[0];
  if(!schedule?.enabled||!schedule.auto_send)return null;
  const channel=schedule.delivery_channel;
  if(channel==='email'&&!schedule.delivery_recipient){
    await recordCustomerReportDelivery({tenantId,releaseId,channel:'email',status:'failed',
      error:'Keine Empfängeradresse im Zeitplan hinterlegt',requestedBy:actorUserId});
    return null;
  }
  try{
    if(channel==='email')await sendEmail(schedule.delivery_recipient!,`Kundenbericht: ${release.title}`,
      `Der freigegebene Bericht „${release.title}“ (${release.report_number??release.id}) steht für Sie im Kundenportal bereit.`);
    const delivery=await recordCustomerReportDelivery({tenantId,releaseId,channel:channel as 'portal'|'download'|'email',
      recipient:schedule.delivery_recipient??null,status:'sent',requestedBy:actorUserId,
      metadata:{schedule_id:schedule.id,report_number:release.report_number??null}});
    await query(`UPDATE customer_report_releases SET status='sent',sent_at=now(),updated_at=now()
      WHERE tenant_id=$1 AND id=$2 AND status='approved'`,[tenantId,releaseId]);
    await query(`INSERT INTO customer_report_status_history
      (tenant_id,release_id,version,from_status,to_status,actor_id,fingerprint,snapshot_at)
      VALUES($1,$2,(SELECT COALESCE(MAX(version),0)+1 FROM customer_report_status_history WHERE tenant_id=$1 AND release_id=$2),
        'approved','sent',$3,$4,$5)`,
      [tenantId,releaseId,actorUserId,release.fingerprint,release.snapshot_at??null]);
    return delivery;
  }catch(error){
    await recordCustomerReportDelivery({tenantId,releaseId,channel:channel as 'portal'|'download'|'email',
      recipient:schedule.delivery_recipient??null,status:'failed',
      error:error instanceof Error?error.message:'Automatischer Versand fehlgeschlagen',requestedBy:actorUserId});
    logger.error({error,releaseId},'Customer report auto-send failed');
    return null;
  }
}

export function startCustomerReportWorker(intervalMs=Number(process.env.CUSTOMER_REPORT_WORKER_INTERVAL_MS??60000)){
  const interval=Number.isFinite(intervalMs)&&intervalMs>=10000?intervalMs:60000;
  let running=false;
  const tick=async()=>{
    if(running)return;
    running=true;
    try{
      const tenants=(await query<{id:string}>('SELECT id FROM tenants')).rows;
      for(const tenant of tenants){
        try{await processDueCustomerReportSchedules(tenant.id);}
        catch(error){logger.error({error,tenantId:tenant.id},'Customer report worker tenant failed');}
      }
    }finally{running=false;}
  };
  const timer=setInterval(()=>{void tick().catch(error=>logger.error({error},'Customer report worker failed'));},interval);
  timer.unref();
  void tick().catch(error=>logger.error({error},'Customer report worker failed'));
  return timer;
}

/**
 * Kundenberichtswesen: Entwurf, Prüfung, Freigabe und schreibgeschütztes
 * Kundenportal. Die Routen liegen vor den bestehenden `/:kind`-Routen, damit
 * bestehende Exporte unverändert erreichbar bleiben.
 *
 * Alle Statuswechsel laufen in einer Datenbanktransaktion: Zeilen Sperre,
 * Integritätsprüfung, Statusupdate, Revisionshistorie und Audit werden
 * gemeinsam committet oder gemeinsam zurückgerollt.
 */
import {Router,Request} from 'express';
import {z} from 'zod';
import {query,withTransaction} from '../db/pool.js';
import {requireAuth,requireCsrf,requirePermission} from '../middleware/auth.js';
import {recordAudit} from '../services/audit.js';
import {pdfCustomerReport} from '../services/pdf.js';
import {xlsxWorkbook} from '../services/xlsx.js';
import {canAccessResource,effectivePermissionScope,normalizePermissionGrants,type PermissionScope} from '../types/authorization.js';
import {
  CUSTOMER_REPORT_EXPORT_VERSION,CUSTOMER_REPORT_SNAPSHOT_VERSION,
  CUSTOMER_REPORT_KINDS,MAX_CUSTOMER_REPORT_ROWS,checkCustomerReportIntegrity,
  customerReportComparison,customerReportCsvLines,customerReportDataVersion,
  customerReportDayRange,customerReportFilterResponse,customerReportFingerprint,
  customerReportKindLabel,customerReportMetricLabel,customerReportRows,
  customerReportSnapshotFingerprint,customerReportSummary,
  isCustomerReportKind,
  type CustomerReportComparison,type CustomerReportFilters,type CustomerReportKind,type CustomerReportRow,
} from '../services/customer-report-domain.js';

const uuid=z.string().uuid();
const scopes:PermissionScope[]=['tenant','site','system'];
const internalPermissions=['customer_reports:read','customer_reports:write',
  'customer_reports:approve','customer_reports:export'];
const filterSchema=z.object({
  from:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  site_id:uuid.optional(),customer_id:uuid.optional(),q:z.string().trim().max(100).optional(),
  sort:z.string().trim().max(40).optional(),order:z.enum(['asc','desc']).optional(),
  page:z.coerce.number().int().min(1).max(1000).optional(),
  page_size:z.coerce.number().int().min(1).max(MAX_CUSTOMER_REPORT_ROWS).optional(),
});
const createSchema=z.object({
  title:z.string().trim().min(3).max(160),
  kind:z.string().refine(isCustomerReportKind,'Unbekannte Nachweisart'),
  customer_id:uuid,filters:filterSchema,
}).strict();
const reasonSchema=z.object({reason:z.string().trim().min(3).max(500)}).strict();
const approvalNoteSchema=z.object({note:z.string().trim().max(500).optional()}).strict();

type Row=Record<string,unknown>;
type ReleaseRow=Row&{
  id:string;tenant_id:string;customer_id:string;title:string;kind:string;status:string;
  filters:CustomerReportFilters|string;allowed_site_ids:string[]|string;rows:CustomerReportRow[]|string;
  row_count:number;fingerprint:string;fingerprint_version?:number;snapshot_at?:string|null;
  data_version?:string|null;comparison?:CustomerReportComparison|string|null;documentation_profile:string;
  created_by:string;created_at:string;previewed_at:string;
  approved_by:string|null;approved_at:string|null;rejected_reason?:string|null;
  revoked_reason?:string|null;revoked_at?:string|null;customer_name?:string;
};
type PortalIdentity={internal:boolean;customerId:string|null;siteIds:string[]};
type Client={query:(text:string,values?:unknown[])=>Promise<{rows:Row[]}>};
function fail(message:string,status:number):never{
  throw Object.assign(new Error(message),{status});
}

function userScope(req:Request,permission:string){
  const user=req.user!;
  const grants=normalizePermissionGrants(user.permissionGrants,user.permissions);
  const scope=effectivePermissionScope(grants,permission,{role:user.role,isSystemAdmin:user.isSystemAdmin===true});
  if(!scope)throw fail('Unzureichende Berechtigungen',403);
  return scope;
}
function isInternalStaff(req:Request):boolean{
  const user=req.user!;
  const grants=normalizePermissionGrants(user.permissionGrants,user.permissions);
  return internalPermissions.some(permission=>Boolean(effectivePermissionScope(grants,permission,
    {role:user.role,isSystemAdmin:user.isSystemAdmin===true})));
}
function parseSites(value:ReleaseRow['allowed_site_ids']|string[]|null|undefined):string[]{
  if(Array.isArray(value))return value.map(String);
  if(typeof value==='string'){try{const parsed=JSON.parse(value);return Array.isArray(parsed)?parsed.map(String):[];}catch{return [];}}
  return [];
}
function parseRows(value:ReleaseRow['rows']):CustomerReportRow[]{
  if(Array.isArray(value))return value as CustomerReportRow[];
  try{const parsed=JSON.parse(String(value));return Array.isArray(parsed)?parsed as CustomerReportRow[]:[];}catch{return [];}
}
function parseFilters(value:ReleaseRow['filters']):CustomerReportFilters{
  if(value&&typeof value==='object')return value as CustomerReportFilters;
  try{return JSON.parse(String(value)) as CustomerReportFilters;}catch{return {};}
}
function parseComparison(value:ReleaseRow['comparison']):CustomerReportComparison|null{
  if(value&&typeof value==='object')return value as CustomerReportComparison;
  if(typeof value==='string'){try{return JSON.parse(value) as CustomerReportComparison;}catch{return null;}}
  return null;
}
/**
 * Externe Kundenidentität ausschließlich aus der Datenbank. Ein übergebener
 * customer_id-Parameter ist niemals ein Berechtigungsnachweis.
 */
export async function portalIdentity(req:Request,expectedCustomerId?:string|null):Promise<PortalIdentity>{
  if(isInternalStaff(req))return {internal:true,customerId:null,siteIds:[]};
  // Ein Benutzer kann mehrere aktive Zuordnungen haben. Der gewünschte Kunde
  // wird nur als Filter auf bereits erteilte Zugriffe verwendet, niemals als
  // Berechtigungsnachweis. Ohne Filter gilt die zuletzt erteilte Zuordnung.
  const result=await query(
    `SELECT pa.customer_id,pa.allowed_site_ids FROM customer_portal_access pa
     JOIN customers c ON c.tenant_id=pa.tenant_id AND c.id=pa.customer_id
     WHERE pa.tenant_id=$1 AND pa.user_id=$2 AND pa.status='active' AND c.customer_status='active'
       AND ($3::uuid IS NULL OR pa.customer_id=$3)
     ORDER BY pa.created_at DESC,pa.id DESC LIMIT 1`,
    [req.user!.tenantId,req.user!.id,expectedCustomerId??null]);
  const access=result.rows[0] as {customer_id:string;allowed_site_ids:string[]|string}|undefined;
  if(!access)throw fail('Kein aktiver Kundenportalzugang vorhanden',403);
  return {internal:false,customerId:access.customer_id,siteIds:parseSites(access.allowed_site_ids)};
}
function requestedCustomer(req:Request):string|null{
  const value=req.query.customer_id;
  if(value===undefined)return null;
  if(typeof value!=='string'||!uuid.safeParse(value).success)throw fail('Ungültige Kunden-ID',400);
  return value;
}
async function customerSites(req:Request,customerId:string,siteId:string|undefined,permission:string,asOfDay:string){
  const scope=userScope(req,permission);
  if(siteId&&(req.user!.siteIds??[]).length&&!(req.user!.siteIds??[]).includes(siteId))throw fail('Kein Zugriff auf Objekt',403);
  if(!((await query(
    `SELECT id FROM customers WHERE tenant_id=$1 AND id=$2
       AND (started_on IS NULL OR started_on <= $3::date)
       AND (ended_on IS NULL OR ended_on >= $3::date)`,
    [req.user!.tenantId,customerId,asOfDay])).rows[0]))
    throw fail('Kunde nicht gefunden',404);
  const links=(await query(
    `SELECT cs.site_id FROM customer_sites cs
       WHERE cs.tenant_id=$1 AND cs.customer_id=$2 AND cs.relationship_status='active'
         AND (cs.starts_on IS NULL OR cs.starts_on <= $3::date)
         AND (cs.ends_on IS NULL OR cs.ends_on >= $3::date)`,
    [req.user!.tenantId,customerId,asOfDay])).rows as {site_id:string}[];
  let siteIds=links.map(link=>link.site_id);
  if(siteId){
    if(!siteIds.includes(siteId))throw fail('Objekt ist nicht mit diesem Kunden verknüpft',400);
    siteIds=[siteId];
  }
  if(scope==='site'){
    const permitted=new Set(req.user!.siteIds??[]);
    siteIds=siteIds.filter(id=>permitted.has(id));
    if(siteId&&!canAccessResource({userId:req.user!.id,tenantId:req.user!.tenantId,role:req.user!.role,
      isSystemAdmin:req.user!.isSystemAdmin===true,siteIds:req.user!.siteIds??[],
      grants:normalizePermissionGrants(req.user!.permissionGrants,req.user!.permissions)},scope,
      {tenantId:req.user!.tenantId,siteId}))throw fail('Kein Zugriff auf Objekt',403);
    if(!siteIds.length)throw fail('Keine zugänglichen Kundenstandorte',403);
  }
  return {scope,siteIds};
}
function assertReleaseScope(req:Request,release:ReleaseRow,scope:PermissionScope,portal=false,identity?:PortalIdentity){
  const sites=parseSites(release.allowed_site_ids);
  if(portal){
    if(release.status!=='approved')throw fail('Freigegebener Kundenbericht nicht gefunden',404);
    if(identity&&!identity.internal){
      if(release.customer_id!==identity.customerId)throw fail('Kein Zugriff auf diesen Kundenbericht',403);
      if(!sites.length||!sites.every(site=>identity.siteIds.includes(site)))
        throw fail('Kein Zugriff auf diesen Kundenbericht',403);
    }
    if(scope==='site'&&!sites.some(site=>(req.user!.siteIds??[]).includes(site)))
      throw fail('Kein Zugriff auf diesen Kundenbericht',403);
  }else if(scope==='site'){
    if(!sites.some(site=>(req.user!.siteIds??[]).includes(site)))
      throw fail('Kein Zugriff auf diesen Kundenbericht',403);
  }else if(scope==='own'&&release.created_by!==req.user!.id)
    throw fail('Kein Zugriff auf diesen Kundenbericht',403);
}
async function assertPortalLinks(req:Request,release:ReleaseRow){
  const asOfDay=customerReportDayRange(parseFilters(release.filters)).toDay;
  const links=(await query(
    `SELECT cs.site_id FROM customer_sites cs
       WHERE cs.tenant_id=$1 AND cs.customer_id=$2 AND cs.relationship_status='active'
         AND (cs.starts_on IS NULL OR cs.starts_on <= $3::date)
         AND (cs.ends_on IS NULL OR cs.ends_on >= $3::date)`,
    [req.user!.tenantId,release.customer_id,asOfDay])).rows as {site_id:string}[];
  const allowed=new Set(links.map(link=>link.site_id));
  if(!parseSites(release.allowed_site_ids).some(site=>allowed.has(site)))
    throw fail('Kein Zugriff auf diesen Kundenbericht',403);
}
async function releaseFor(req:Request,id:string,permission:string,portal=false,identity?:PortalIdentity){
  const scope=userScope(req,permission);
  const result=await query(
    `SELECT r.*,c.name AS customer_name FROM customer_report_releases r
     JOIN customers c ON c.tenant_id=r.tenant_id AND c.id=r.customer_id
     WHERE r.tenant_id=$1 AND r.id=$2`,[req.user!.tenantId,id]);
  const release=result.rows[0] as ReleaseRow|undefined;
  if(!release)throw fail('Kundenbericht nicht gefunden',404);
  if(portal){
    if(release.status!=='approved')throw fail('Freigegebener Kundenbericht nicht gefunden',404);
    // Die Kundenidentität wird aus dem authentifizierten Benutzer und der
    // Datenbankzuordnung ermittelt. Die Zuordnung wird anhand des bereits
    // geladenen Berichts ausgewählt, nicht anhand eines Client-Parameters.
    const resolved=identity??(isInternalStaff(req)
      ?undefined
      :await portalIdentity(req,release.customer_id));
    assertReleaseScope(req,release,scope,true,resolved);
    await assertPortalLinks(req,release);
  }else assertReleaseScope(req,release,scope,false,identity);
  return release;
}
async function lockedRelease(client:Client,req:Request,id:string):Promise<ReleaseRow>{
  const result=await client.query(
    `SELECT r.*,c.name AS customer_name FROM customer_report_releases r
     JOIN customers c ON c.tenant_id=r.tenant_id AND c.id=r.customer_id
     WHERE r.tenant_id=$1 AND r.id=$2 FOR UPDATE OF r`,[req.user!.tenantId,id]);
  const release=result.rows[0] as ReleaseRow|undefined;
  if(!release)throw fail('Kundenbericht nicht gefunden',404);
  return release;
}
function publicRelease(release:ReleaseRow){
  const filters=parseFilters(release.filters);
  const range=customerReportDayRange(filters);
  return {
    id:release.id,title:release.title,kind:release.kind,kind_label:customerReportKindLabel(release.kind),
    status:release.status,customer_id:release.customer_id,customer_name:release.customer_name??null,
    row_count:Number(release.row_count),fingerprint:release.fingerprint,
    fingerprint_version:Number(release.fingerprint_version??1),
    export_version:Number(release.export_version??CUSTOMER_REPORT_EXPORT_VERSION),
    snapshot_at:release.snapshot_at??null,data_version:release.data_version??null,
    comparison:parseComparison(release.comparison),
    integrity_status:checkCustomerReportIntegrity(release).valid?'gueltig':'abweichung',
    from:filters.from??range.fromDay,to:filters.to??range.toDay,
    site_id:filters.site_id??null,documentation_profile:'DIN 77200 – Dokumentationsprofil, keine Zertifizierung',
    created_by:release.created_by,created_at:release.created_at,previewed_at:release.previewed_at,
    submitted_at:release.submitted_at??null,submitted_by:release.submitted_by??null,
    reviewed_at:release.reviewed_at??null,reviewed_by:release.reviewed_by??null,
    approved_by:release.approved_by??null,approved_at:release.approved_at??null,
    approval_note:release.approval_note??null,review_note:release.review_note??null,
    rejected_reason:release.rejected_reason??null,revoked_reason:release.revoked_reason??null,
    revoked_at:release.revoked_at??null,filters,
  };
}
/** Kundenportal: ausschließlich freigegebene, kundenfähige Felder. */
function portalRelease(release:ReleaseRow){
  const base=publicRelease(release);
  return {
    id:base.id,title:base.title,kind:base.kind,kind_label:base.kind_label,
    status:base.status,customer_id:base.customer_id,customer_name:base.customer_name,
    from:base.from,to:base.to,row_count:base.row_count,fingerprint:base.fingerprint,
    version:base.fingerprint_version,approved_at:base.approved_at,revoked_at:base.revoked_at,
    documentation_profile:base.documentation_profile,
    read_only:true,export_allowed:false,
  };
}
function auditDetails(release:ReleaseRow,extra:Record<string,unknown>={}){
  const filters=parseFilters(release.filters);
  return {
    kind:release.kind,customer_id:release.customer_id,site_ids:parseSites(release.allowed_site_ids),
    from:filters.from??null,to:filters.to??null,comparison:parseComparison(release.comparison),
    version:Number(release.fingerprint_version??1),fingerprint:release.fingerprint,
    ...extra,
  };
}
async function nextHistoryVersion(client:Client,req:Request,releaseId:string):Promise<number>{
  const result=await client.query(
    'SELECT COALESCE(MAX(version),0)::int AS version FROM customer_report_status_history WHERE tenant_id=$1 AND release_id=$2',
    [req.user!.tenantId,releaseId]);
  return Number(result.rows[0]?.version??0)+1;
}
async function writeHistory(client:Client,req:Request,release:ReleaseRow,fromStatus:string|null,toStatus:string,
  version:number,reason?:string,note?:string){
  await client.query(
    `INSERT INTO customer_report_status_history(tenant_id,release_id,version,from_status,to_status,
      actor_id,reason,note,fingerprint,snapshot_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [req.user!.tenantId,release.id,version,fromStatus,toStatus,req.user!.id,
      reason??null,note??null,release.fingerprint,release.snapshot_at??null]);
}
async function snapshot(req:Request,release:ReleaseRow){
  const filters=parseFilters(release.filters);
  const kind=release.kind as CustomerReportKind;
  const result=await customerReportRows(req.user!.tenantId,kind,
    {...filters,sort:'occurred_at',order:'desc',page:1,page_size:MAX_CUSTOMER_REPORT_ROWS},
    parseSites(release.allowed_site_ids));
  const fingerprint=Number(release.fingerprint_version??1)===2
    ?customerReportSnapshotFingerprint(kind,filters,result.rows,{
      snapshotAt:release.snapshot_at??null,dataVersion:release.data_version??null,
      allowedSiteIds:parseSites(release.allowed_site_ids),
      exportVersion:Number(release.export_version??CUSTOMER_REPORT_EXPORT_VERSION),
      comparison:parseComparison(release.comparison),
    })
    :customerReportFingerprint(kind,filters,result.rows);
  return {...result,fingerprint};
}
async function assertCurrentDataBasis(req:Request,release:ReleaseRow){
  const current=await snapshot(req,release);
  if(current.fingerprint!==release.fingerprint||current.total>MAX_CUSTOMER_REPORT_ROWS)
    throw fail('Die Datenbasis hat sich seit dem Entwurf geändert. Bitte einen neuen Entwurf erstellen.',409);
  return current;
}
function exportRows(release:ReleaseRow,format:'csv'|'pdf'|'xlsx'){
  const filters=parseFilters(release.filters);
  const rows=parseRows(release.rows);
  const summary=customerReportSummary(rows);
  const comparison=parseComparison(release.comparison);
  if(format==='xlsx')return {format,body:xlsxWorkbook([
    ['Kundenbericht',release.title],
    ['Nachweisart',customerReportKindLabel(release.kind)],
    ['Zeitraum',`${filters.from??customerReportDayRange(filters).fromDay} bis ${filters.to??customerReportDayRange(filters).toDay}`],
    ['Nachweise',summary.total],
    ['Abgeschlossen',summary.closed],
    ['Offen',summary.open],
    ['Auffällig',summary.notable],
    ['Vollständigkeit',summary.completeness_percent===null?'–':`${summary.completeness_percent} %`],
    ['Vergleich',comparison?.available?`${comparison.previous_total} → ${comparison.current_total} (${comparison.change_percent} %)`:comparison?.note??'–'],
    ['SHA-256-Fingerprint',release.fingerprint],
    [],
    ['Referenz','Zeitpunkt (Europe/Berlin)','Objekt','Kategorie','Bezeichnung','Status','Kennzahl'],
    ...rows.map(row=>[row.id,row.occurred_at,row.site_name,row.category,row.label,row.status,row.metric]),
  ]),type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',ext:'xlsx'};
  if(format==='pdf')return {format,body:pdfCustomerReport({
    title:release.title,kind_label:customerReportKindLabel(release.kind),
    customer_name:release.customer_name??null,
    from:filters.from??customerReportDayRange(filters).fromDay,
    to:filters.to??customerReportDayRange(filters).toDay,
    rows,summary,comparison,fingerprint:release.fingerprint,
    snapshot_at:release.snapshot_at??null,
    export_version:Number(release.export_version??CUSTOMER_REPORT_EXPORT_VERSION),
    documentation_profile:release.documentation_profile??null,
  }),type:'application/pdf',ext:'pdf'};
  return {format:'csv',body:`\uFEFF${customerReportCsvLines(rows).join('\r\n')}\r\n`,
    type:'text/csv; charset=utf-8',ext:'csv'};
}

/** Statuswechsel mit Sperre, Revisionshistorie und Audit in einer Transaktion. */
async function transition(req:Request,id:string,permission:string,options:{
  expected:string[];
  setSql:string;
  setValues:unknown[];
  event:string;
  toStatus:string;
  reason?:string;
  note?:string;
  audit?:Record<string,unknown>;
  checkBasis?:boolean;
  rejectSelfApproval?:boolean;
}){
  const scope=userScope(req,permission);
  return withTransaction(async client=>{
    const release=await lockedRelease(client,req,id);
    assertReleaseScope(req,release,scope);
    if(!options.expected.includes(release.status))throw fail('Unzulässiger Statuswechsel',409);
    if(options.rejectSelfApproval&&release.created_by===req.user!.id)
      throw fail('Die eigene Freigabe ist nicht zulässig',403);
    const integrity=checkCustomerReportIntegrity(release);
    if(!integrity.valid)throw fail(`Snapshot-Integrität verletzt: ${integrity.reason}`,409);
    if(options.checkBasis)await assertCurrentDataBasis(req,release);
    const version=await nextHistoryVersion(client,req,release.id);
    const statusPlaceholders=options.expected
      .map((_,index)=>`$${3+options.setValues.length+index}`).join(',');
    const updated=(await client.query(
      `UPDATE customer_report_releases SET ${options.setSql},updated_at=now()
       WHERE tenant_id=$1 AND id=$2 AND status IN (${statusPlaceholders})
       RETURNING id,status`,
      [req.user!.tenantId,release.id,...options.setValues,...options.expected])).rows[0];
    if(!updated)throw fail('Der Bericht wurde zwischenzeitlich geändert',409);
    await writeHistory(client,req,release,release.status,options.toStatus,version,options.reason,options.note);
    await recordAudit(req.user!.tenantId,req.user!.id,options.event,'customer_report',release.id,
      auditDetails(release,{from_status:release.status,to_status:options.toStatus,version,
        reason:options.reason??null,note:options.note??null,...options.audit}),client);
    return updated as {id:string;status:string};
  });
}

export const customerReportCenterRouter=Router();
customerReportCenterRouter.use((req,res,next)=>/^\/(customer-reports|customer-portal)/.test(req.path)
  ?requireAuth(req,res,()=>['POST','PATCH','PUT','DELETE'].includes(req.method)?requireCsrf(req,res,next):next())
  :next());

customerReportCenterRouter.get('/customer-reports/kinds',
  requirePermission('customer_reports:read',{allowedScopes:scopes}),
  (_req,res)=>res.json({timezone:'Europe/Berlin',kinds:CUSTOMER_REPORT_KINDS}));

customerReportCenterRouter.get('/customer-reports/preview/:kind',
  requirePermission('customer_reports:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const kind=String(req.params.kind);
    if(!isCustomerReportKind(kind))throw fail('Unbekannte Nachweisart',400);
    const filters=filterSchema.parse(req.query) as CustomerReportFilters;
    const {siteIds}=filters.customer_id
      ?await customerSites(req,filters.customer_id,filters.site_id,'customer_reports:read',customerReportDayRange(filters).toDay)
      :{siteIds:filters.site_id?[filters.site_id]:undefined};
    if(filters.site_id&&(req.user!.siteIds??[]).length&&!(req.user!.siteIds??[]).includes(filters.site_id))
      throw fail('Kein Zugriff auf Objekt',403);
    const result=await customerReportRows(req.user!.tenantId,kind,filters,siteIds);
    const summary=customerReportSummary(result.rows);
    const comparison=await customerReportComparison(req.user!.tenantId,kind,filters,result.total,siteIds);
    res.json({kind,kind_label:customerReportKindLabel(kind),metric_label:customerReportMetricLabel(kind),
      rows:result.rows,summary,comparison,filter:customerReportFilterResponse(filters,customerReportDayRange(filters),
        result.page,result.page_size,result.total),documentation_profile:'DIN 77200'});
  }catch(error){next(error);}
});

customerReportCenterRouter.post('/customer-reports/releases',
  requirePermission('customer_reports:write',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=createSchema.parse(req.body);
    const kind=body.kind as CustomerReportKind;
    const {siteIds}=await customerSites(req,body.customer_id,body.filters.site_id,'customer_reports:write',customerReportDayRange(body.filters).toDay);
    if(!siteIds.length)throw fail('Für diesen Kunden sind keine zugänglichen Objekte vorhanden',403);
    const filters={...body.filters,customer_id:body.customer_id};
    const result=await customerReportRows(req.user!.tenantId,kind,
      {...filters,sort:'occurred_at',order:'desc',page:1,page_size:MAX_CUSTOMER_REPORT_ROWS},siteIds);
    const snapshotAt=new Date().toISOString();
    const dataVersion=customerReportDataVersion(result.rows);
    const comparison=await customerReportComparison(req.user!.tenantId,kind,filters,result.total,siteIds);
    const fingerprint=customerReportSnapshotFingerprint(kind,filters,result.rows,{
      snapshotAt,dataVersion,allowedSiteIds:siteIds,exportVersion:CUSTOMER_REPORT_EXPORT_VERSION,comparison,
    });
    const created=await withTransaction(async client=>{
      const inserted=(await client.query(
        `INSERT INTO customer_report_releases(tenant_id,customer_id,title,kind,status,filters,
         allowed_site_ids,rows,row_count,fingerprint,fingerprint_version,export_version,
         snapshot_at,data_version,comparison,created_by,previewed_at)
         VALUES($1,$2,$3,$4,'draft',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,now())
         RETURNING id,created_at,status`,
        [req.user!.tenantId,body.customer_id,body.title,kind,JSON.stringify(filters),siteIds,
          JSON.stringify(result.rows),result.rows.length,fingerprint,CUSTOMER_REPORT_SNAPSHOT_VERSION,
          CUSTOMER_REPORT_EXPORT_VERSION,snapshotAt,dataVersion,JSON.stringify(comparison),req.user!.id])).rows[0] as
        {id:string;status:string;created_at:string};
      const release={...inserted,kind,filters,allowed_site_ids:siteIds,rows:result.rows,
        row_count:result.rows.length,fingerprint,fingerprint_version:CUSTOMER_REPORT_SNAPSHOT_VERSION,
        snapshot_at:snapshotAt,data_version:dataVersion,comparison,customer_id:body.customer_id} as ReleaseRow;
      await writeHistory(client,req,release,null,'draft',1);
      await recordAudit(req.user!.tenantId,req.user!.id,'customer_report.created','customer_report',
        inserted.id,auditDetails(release,{title:body.title,row_count:result.rows.length,site_count:siteIds.length}),client);
      return inserted;
    });
    res.status(201).json({id:created.id,status:created.status,created_at:created.created_at,
      row_count:result.rows.length,fingerprint,fingerprint_version:CUSTOMER_REPORT_SNAPSHOT_VERSION,comparison});
  }catch(error){next(error);}
});

customerReportCenterRouter.get('/customer-reports/releases',
  requirePermission('customer_reports:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const scope=userScope(req,'customer_reports:read');
    const result=await query(
      `SELECT r.*,c.name AS customer_name FROM customer_report_releases r
       JOIN customers c ON c.tenant_id=r.tenant_id AND c.id=r.customer_id
       WHERE r.tenant_id=$1 ORDER BY r.updated_at DESC LIMIT 500`,[req.user!.tenantId]);
    const rows=(result.rows as ReleaseRow[]).filter(release=>scope!=='site'||
      parseSites(release.allowed_site_ids).some(site=>(req.user!.siteIds??[]).includes(site)));
    res.json({releases:rows.map(publicRelease)});
  }catch(error){next(error);}
});

customerReportCenterRouter.get('/customer-reports/releases/:id',
  requirePermission('customer_reports:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const release=await releaseFor(req,String(req.params.id),'customer_reports:read');
    const current=await snapshot(req,release);
    const rows=parseRows(release.rows);
    const comparison=parseComparison(release.comparison)??await customerReportComparison(
      req.user!.tenantId,release.kind as CustomerReportKind,
      parseFilters(release.filters),rows.length,parseSites(release.allowed_site_ids));
    res.json({...publicRelease(release),allowed_site_ids:parseSites(release.allowed_site_ids),
      rows,summary:customerReportSummary(rows),comparison,
      current_row_count:current.total,data_basis_current:current.fingerprint===release.fingerprint});
  }catch(error){next(error);}
});

customerReportCenterRouter.get('/customer-reports/releases/:id/history',
  requirePermission('customer_reports:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    await releaseFor(req,String(req.params.id),'customer_reports:read');
    const result=await query(
      `SELECT version,from_status,to_status,actor_id,reason,note,fingerprint,snapshot_at,created_at
       FROM customer_report_status_history WHERE tenant_id=$1 AND release_id=$2 ORDER BY version`,
      [req.user!.tenantId,String(req.params.id)]);
    res.json({history:result.rows});
  }catch(error){next(error);}
});

customerReportCenterRouter.post('/customer-reports/releases/:id/submit',
  requirePermission('customer_reports:write',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await transition(req,String(req.params.id),'customer_reports:write',{
      expected:['draft','rejected'],setSql:`status='in_review',submitted_at=now(),submitted_by=$3,
        reviewed_at=NULL,reviewed_by=NULL,rejected_reason=NULL`,setValues:[req.user!.id],
      event:'customer_report.submitted',toStatus:'in_review',checkBasis:true,
    });
    res.json(result);
  }catch(error){next(error);}
});

customerReportCenterRouter.post('/customer-reports/releases/:id/approve',
  requirePermission('customer_reports:approve',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=approvalNoteSchema.parse(req.body??{});
    const result=await transition(req,String(req.params.id),'customer_reports:approve',{
      expected:['in_review'],setSql:`status='approved',reviewed_at=now(),reviewed_by=$3,
        approved_at=now(),approved_by=$3,approval_note=$4`,
      setValues:[req.user!.id,body.note??null],
      event:'customer_report.approved',toStatus:'approved',note:body.note,
      checkBasis:true,rejectSelfApproval:true,
    });
    res.json(result);
  }catch(error){next(error);}
});

customerReportCenterRouter.post('/customer-reports/releases/:id/reject',
  requirePermission('customer_reports:approve',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const {reason}=reasonSchema.parse(req.body);
    const result=await transition(req,String(req.params.id),'customer_reports:approve',{
      expected:['in_review'],setSql:`status='rejected',reviewed_at=now(),reviewed_by=$3,rejected_reason=$4`,
      setValues:[req.user!.id,reason],event:'customer_report.rejected',toStatus:'rejected',reason,
    });
    res.json(result);
  }catch(error){next(error);}
});

customerReportCenterRouter.post('/customer-reports/releases/:id/revoke',
  requirePermission('customer_reports:approve',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const {reason}=reasonSchema.parse(req.body);
    const result=await transition(req,String(req.params.id),'customer_reports:approve',{
      expected:['approved'],setSql:`status='revoked',revoked_at=now(),revoked_reason=$3`,
      setValues:[reason],event:'customer_report.revoked',toStatus:'revoked',reason,
    });
    res.json(result);
  }catch(error){next(error);}
});

customerReportCenterRouter.get('/customer-reports/releases/:id/export',
  requirePermission('customer_reports:export',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const scope=userScope(req,'customer_reports:export');
    const format=req.query.format==='pdf'||req.query.format==='xlsx'?req.query.format:'csv';
    const {release,exportVersion}=await withTransaction(async client=>{
      const found=await lockedRelease(client,req,String(req.params.id));
      assertReleaseScope(req,found,scope);
      if(found.status!=='approved')throw fail('Nur freigegebene Berichte dürfen exportiert werden',409);
      const integrity=checkCustomerReportIntegrity(found);
      if(!integrity.valid)throw fail(`Snapshot-Integrität verletzt: ${integrity.reason}`,409);
      const version=Number(found.export_version??CUSTOMER_REPORT_EXPORT_VERSION);
      await recordAudit(req.user!.tenantId,req.user!.id,'customer_report.exported','customer_report',found.id,
        auditDetails(found,{format,version,export_version:version,integrity:'gueltig'}),client);
      return {release:found,exportVersion:version};
    });
    const {body,type,ext}=exportRows(release,format);
    const stamp=new Date().toISOString().slice(0,10);
    res.type(type)
      .set('content-disposition',`attachment; filename="kundenbericht-${stamp}.${ext}"`)
      .set('x-report-row-count',String(parseRows(release.rows).length))
      .set('x-report-truncated','false')
      .set('x-report-export-version',String(exportVersion))
      .send(body);
  }catch(error){next(error);}
});

customerReportCenterRouter.get('/customer-portal/releases',
  requirePermission('customer_portal:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const scope=userScope(req,'customer_portal:read');
    const requested=requestedCustomer(req);
    const identity=await portalIdentity(req,requested);
    if(!identity.internal){
      if(requested&&requested!==identity.customerId)throw fail('Kein Zugriff auf diesen Kunden',403);
    }
    const customerId=identity.internal?requested:identity.customerId;
    const result=await query(
      `SELECT r.*,c.name AS customer_name FROM customer_report_releases r
       JOIN customers c ON c.tenant_id=r.tenant_id AND c.id=r.customer_id
       WHERE r.tenant_id=$1 AND r.status='approved' AND ($2::uuid IS NULL OR r.customer_id=$2)
       ORDER BY r.approved_at DESC LIMIT 500`,[req.user!.tenantId,customerId]);
    const rows=(result.rows as ReleaseRow[]).filter(release=>{
      const sites=parseSites(release.allowed_site_ids);
      if(identity.internal){
        return scope!=='site'||sites.some(site=>(req.user!.siteIds??[]).includes(site));
      }
      return sites.length>0&&sites.every(site=>identity.siteIds.includes(site));
    });
    res.json({releases:rows.map(portalRelease),read_only:true,export_allowed:false,
      note:'Schreibgeschützte Ansicht freigegebener eigener Daten. Exporte sind hier nicht verfügbar.'});
  }catch(error){next(error);}
});

customerReportCenterRouter.get('/customer-portal/releases/:id',
  requirePermission('customer_portal:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const release=await releaseFor(req,String(req.params.id),'customer_portal:read',true);
    await recordAudit(req.user!.tenantId,req.user!.id,'customer.portal.released_viewed','customer_portal',
      release.id,{kind:release.kind,customer_id:release.customer_id,row_count:Number(release.row_count)});
    res.json({...portalRelease(release),rows:parseRows(release.rows),
      summary:customerReportSummary(parseRows(release.rows)),read_only:true,export_allowed:false});
  }catch(error){next(error);}
});

/** Management-Übersicht aus den vorhandenen Freigaben, ohne eigenen Store. */
customerReportCenterRouter.get('/customer-reports/management/overview',
  requirePermission('customer_reports:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const scope=userScope(req,'customer_reports:read');
    const result=await query(
      `SELECT r.*,c.name AS customer_name FROM customer_report_releases r
       JOIN customers c ON c.tenant_id=r.tenant_id AND c.id=r.customer_id
       WHERE r.tenant_id=$1 ORDER BY r.updated_at DESC LIMIT 500`,[req.user!.tenantId]);
    const releases=(result.rows as ReleaseRow[]).filter(release=>scope!=='site'||
      parseSites(release.allowed_site_ids).some(site=>(req.user!.siteIds??[]).includes(site)));
    const by_status=releases.reduce<Record<string,number>>((result,release)=>{
      result[release.status]=(result[release.status]??0)+1;return result;
    },{});
    const by_kind=releases.reduce<Record<string,number>>((result,release)=>{
      result[release.kind]=(result[release.kind]??0)+1;return result;
    },{});
    const checked=await Promise.all(releases.slice(0,100).map(async release=>{
      const integrity=checkCustomerReportIntegrity(release).valid;
      let current=true;
      try{current=(await snapshot(req,release)).fingerprint===release.fingerprint;}
      catch{current=false;}
      return {...publicRelease(release),integrity_valid:integrity,data_basis_current:current};
    }));
    res.json({
      total:releases.length,by_status,by_kind,
      row_total:releases.reduce((total,release)=>total+Number(release.row_count??0),0),
      customer_count:new Set(releases.map(release=>release.customer_id)).size,
      pending_review:by_status.in_review??0,
      integrity_issues:checked.filter(release=>!release.integrity_valid).length,
      outdated_snapshots:checked.filter(release=>!release.data_basis_current).length,
      recent:checked.slice(0,12),
      timezone:'Europe/Berlin',
    });
  }catch(error){next(error);}
});

const portalAccessSchema=z.object({
  user_id:uuid,customer_id:uuid,
  site_ids:z.array(uuid).max(100).min(1),
  status:z.enum(['active','disabled']).optional(),
}).strict();

async function validatePortalAccess(req:Request,body:z.infer<typeof portalAccessSchema>){
  const tenant=req.user!.tenantId;
  const asOfDay=customerReportDayRange({}).toDay;
  const user=(await query(
    `SELECT id FROM users WHERE tenant_id=$1 AND id=$2 AND role='customer_portal_user'`,
    [tenant,body.user_id])).rows[0];
  if(!user)throw fail('Portalbenutzer nicht gefunden',404);
  const customer=(await query(
    `SELECT id FROM customers WHERE tenant_id=$1 AND id=$2 AND customer_status='active'`,
    [tenant,body.customer_id])).rows[0];
  if(!customer)throw fail('Aktiver Kunde nicht gefunden',404);
  const links=(await query(
    `SELECT cs.site_id FROM customer_sites cs
      WHERE cs.tenant_id=$1 AND cs.customer_id=$2 AND cs.relationship_status='active'
        AND (cs.starts_on IS NULL OR cs.starts_on <= $3::date)
        AND (cs.ends_on IS NULL OR cs.ends_on >= $3::date)`,
    [tenant,body.customer_id,asOfDay])).rows as {site_id:string}[];
  const permitted=new Set(links.map(link=>link.site_id));
  if(!body.site_ids.every(site=>permitted.has(site)))
    throw fail('Mindestens ein Objekt ist nicht mit diesem Kunden verknüpft',400);
}

customerReportCenterRouter.get('/customer-portal/access',
  requirePermission('customer_reports:read',{allowedScopes:['tenant','system']}),async(req,res,next)=>{
  try{
    const result=await query(
      `SELECT pa.id,pa.user_id,pa.customer_id,pa.status,pa.allowed_site_ids,pa.created_at,pa.updated_at,
        u.email,c.name AS customer_name FROM customer_portal_access pa
       JOIN users u ON u.tenant_id=pa.tenant_id AND u.id=pa.user_id
       JOIN customers c ON c.tenant_id=pa.tenant_id AND c.id=pa.customer_id
       WHERE pa.tenant_id=$1 ORDER BY pa.updated_at DESC LIMIT 500`,[req.user!.tenantId]);
    res.json({access:result.rows.map(row=>({...row,allowed_site_ids:parseSites(row.allowed_site_ids as string[])}))});
  }catch(error){next(error);}
});

customerReportCenterRouter.put('/customer-portal/access',
  requirePermission('account_security:manage',{allowedScopes:['tenant','system']}),async(req,res,next)=>{
  try{
    const body=portalAccessSchema.parse(req.body);
    await validatePortalAccess(req,body);
    const status=body.status??'active';
    const result=await withTransaction(async client=>{
      const stored=(await client.query(
        `INSERT INTO customer_portal_access(tenant_id,user_id,customer_id,status,allowed_site_ids)
         VALUES($1,$2,$3,$4,$5::uuid[])
         ON CONFLICT (tenant_id,user_id,customer_id)
         DO UPDATE SET status=EXCLUDED.status,allowed_site_ids=EXCLUDED.allowed_site_ids,updated_at=now()
         RETURNING id,user_id,customer_id,status,allowed_site_ids,updated_at`,
       [req.user!.tenantId,body.user_id,body.customer_id,status,body.site_ids])).rows[0];
      await recordAudit(req.user!.tenantId,req.user!.id,'customer_portal.access_granted','customer_portal',
        String(stored.id),{user_id:body.user_id,customer_id:body.customer_id,status,site_ids:body.site_ids},client);
      return stored;
    });
    res.json({...result,allowed_site_ids:parseSites(result.allowed_site_ids as string[])});
  }catch(error){next(error);}
});

customerReportCenterRouter.patch('/customer-portal/access/:userId/:customerId',
  requirePermission('account_security:manage',{allowedScopes:['tenant','system']}),async(req,res,next)=>{
  try{
    const userId=String(req.params.userId);
    const customerId=String(req.params.customerId);
    if(!uuid.safeParse(userId).success||!uuid.safeParse(customerId).success)
      throw fail('Ungültige Portalzuordnung',400);
    const body=z.object({
      status:z.enum(['active','disabled']).optional(),
      site_ids:z.array(uuid).max(100).min(1).optional(),
    }).strict().parse(req.body??{});
    if(!body.status&&!body.site_ids)throw fail('Keine Änderung angegeben',400);
    let siteIds=body.site_ids;
    if(!siteIds){
      const existing=(await query(
        `SELECT allowed_site_ids FROM customer_portal_access
         WHERE tenant_id=$1 AND user_id=$2 AND customer_id=$3`,
       [req.user!.tenantId,userId,customerId])).rows[0];
      if(!existing)throw fail('Portalzuordnung nicht gefunden',404);
      siteIds=parseSites(existing.allowed_site_ids as string[]);
    }
    await validatePortalAccess(req,{user_id:userId,customer_id:customerId,
      site_ids:siteIds,status:body.status});
    const result=await withTransaction(async client=>{
      const stored=(await client.query(
        `UPDATE customer_portal_access SET status=COALESCE($4::text,status),
          allowed_site_ids=COALESCE($5::uuid[],allowed_site_ids),updated_at=now()
         WHERE tenant_id=$1 AND user_id=$2 AND customer_id=$3
         RETURNING id,user_id,customer_id,status,allowed_site_ids,updated_at`,
       [req.user!.tenantId,userId,customerId,body.status??null,
         body.site_ids??null])).rows[0] as Row|undefined;
      if(!stored)throw fail('Portalzuordnung nicht gefunden',404);
      await recordAudit(req.user!.tenantId,req.user!.id,'customer_portal.access_updated','customer_portal',
        String(stored.id),{user_id:userId,customer_id:customerId,
          status:stored.status,site_ids:parseSites(stored.allowed_site_ids as string[])},client);
      return stored;
    });
    res.json({...result,allowed_site_ids:parseSites(result.allowed_site_ids as string[])});
  }catch(error){next(error);}
});

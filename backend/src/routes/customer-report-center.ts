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
import {logger} from '../middleware/errors.js';
import {COMPLETENESS_LABEL,COMPLETENESS_NOTE,pdfCustomerReport} from '../services/pdf.js';
import {xlsxWorkbook} from '../services/xlsx.js';
import {canAccessResource,effectivePermissionScope,normalizePermissionGrants,type PermissionScope} from '../types/authorization.js';
import {autoSendApprovedRelease} from './customer-reporting-center.js';
import {archiveCustomerReportToDms} from './customer-reporting-center.js';
import {
  CUSTOMER_REPORT_EXPORT_VERSION,CUSTOMER_REPORT_SNAPSHOT_VERSION,
  CUSTOMER_REPORT_KINDS,MAX_CUSTOMER_REPORT_ROWS,checkCustomerReportIntegrity,
  customerReportComparison,customerReportCsvLines,customerReportDataVersion,
  customerReportBerlinDateTime,customerReportDayRange,customerReportFilterResponse,customerReportFingerprint,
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
function boundedInt(value:unknown,fallback:number,min:number,max:number){
  const parsed=Number(value);
  return Number.isFinite(parsed)?Math.max(min,Math.min(max,Math.floor(parsed))):fallback;
}
/**
 * Externe Kundenidentität ausschließlich aus der Datenbank. Ein übergebener
 * customer_id-Parameter ist niemals ein Berechtigungsnachweis.
 */
export async function portalIdentities(req:Request,expectedCustomerId?:string|null):Promise<PortalIdentity[]>{
  if(isInternalStaff(req))return [{internal:true,customerId:null,siteIds:[]}];
  // Der Parameter filtert ausschließlich bereits erteilte aktive Zuordnungen.
  // Alle Zuordnungen werden geladen, damit ein Portalbenutzer mit mehreren
  // Kunden nicht auf eine einzelne Zuordnung reduziert wird.
  const today=customerReportDayRange({}).toDay;
  const result=await query(
    `SELECT pa.customer_id,pa.allowed_site_ids FROM customer_portal_access pa
     JOIN customers c ON c.tenant_id=pa.tenant_id AND c.id=pa.customer_id
     WHERE pa.tenant_id=$1 AND pa.user_id=$2 AND pa.status='active' AND c.customer_status='active'
       AND (c.started_on IS NULL OR c.started_on <= $4::date)
       AND (c.ended_on IS NULL OR c.ended_on >= $4::date)
       AND ($3::uuid IS NULL OR pa.customer_id=$3)
     ORDER BY pa.created_at DESC,pa.id DESC`,
    [req.user!.tenantId,req.user!.id,expectedCustomerId??null,today]);
  if(!result.rows.length)throw fail('Kein aktiver Kundenportalzugang vorhanden',403);
  return result.rows.map(access=>({
    internal:false,customerId:String(access.customer_id),
    siteIds:parseSites(access.allowed_site_ids as string[]),
  }));
}
/** Sicht auf genau einen Kunden; für Detailaufrufe und bestehende Routen. */
export async function portalIdentity(req:Request,expectedCustomerId?:string|null):Promise<PortalIdentity>{
  const identities=await portalIdentities(req,expectedCustomerId);
  if(identities[0]?.internal)return identities[0];
  if(expectedCustomerId){
    const match=identities.find(identity=>identity.customerId===expectedCustomerId);
    if(!match)throw fail('Kein Zugriff auf diesen Kunden',403);
    return match;
  }
  return identities[0];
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
/**
 * Freigegebene Berichte bleiben nur zugänglich, wenn heute noch jedes
 * enthaltene Objekt aktiv mit dem Kunden des Berichts verknüpft ist und der
 * Portalbenutzer für genau dieses Objekt eine aktive Zuordnung besitzt.
 * Eine teilweise Entkopplung führt nicht zu einer Teilausgabe, sondern zur
 * sicheren Verweigerung des gesamten Berichts.
 */
async function assertPortalLinks(req:Request,release:ReleaseRow,identity?:PortalIdentity){
  const today=customerReportDayRange({}).toDay;
  // Auch interne Portalaufrufe dürfen keine freigegebenen Berichte eines in
  //zwischen inaktiven Kunden oder einer beendeten Kundenbeziehung ausliefern.
  const links=(await query(
    `SELECT cs.site_id FROM customer_sites cs
       JOIN customers c ON c.tenant_id=cs.tenant_id AND c.id=cs.customer_id
       WHERE cs.tenant_id=$1 AND cs.customer_id=$2 AND cs.relationship_status='active'
         AND c.customer_status='active'
         AND (c.started_on IS NULL OR c.started_on <= $3::date)
         AND (c.ended_on IS NULL OR c.ended_on >= $3::date)
         AND (cs.starts_on IS NULL OR cs.starts_on <= $3::date)
         AND (cs.ends_on IS NULL OR cs.ends_on >= $3::date)`,
    [req.user!.tenantId,release.customer_id,today])).rows as {site_id:string}[];
  const linked=new Set(links.map(link=>String(link.site_id)));
  const sites=parseSites(release.allowed_site_ids);
  if(!sites.length||!sites.every(site=>linked.has(site)))
    throw fail('Mindestens ein Objekt ist nicht mehr mit diesem Kunden verknüpft',403);
  if(identity&&!identity.internal){
    if(release.customer_id!==identity.customerId)
      throw fail('Kein Zugriff auf diesen Kundenbericht',403);
    if(!sites.every(site=>identity.siteIds.includes(site)))
      throw fail('Kein Zugriff auf diesen Kundenbericht',403);
  }
  const rows=parseRows(release.rows);
  if(rows.some(row=>!row.site_id||!sites.includes(row.site_id)||!linked.has(row.site_id)))
    throw fail('Mindestens ein Nachweis ist keinem autorisierten Objekt zugeordnet',403);
}
/** Massenhaft geprüfte aktuelle Kunden-/Objektverknüpfungen für die Portalliste. */
async function activePortalLinks(req:Request,customerIds:string[]):Promise<Map<string,Set<string>>>{
  const map=new Map<string,Set<string>>();
  if(!customerIds.length)return map;
  const today=customerReportDayRange({}).toDay;
  const result=await query(
    `SELECT cs.customer_id,cs.site_id FROM customer_sites cs
       JOIN customers c ON c.tenant_id=cs.tenant_id AND c.id=cs.customer_id
       WHERE cs.tenant_id=$1 AND cs.customer_id=ANY($2::uuid[])
         AND cs.relationship_status='active' AND c.customer_status='active'
         AND (c.started_on IS NULL OR c.started_on <= $3::date)
         AND (c.ended_on IS NULL OR c.ended_on >= $3::date)
         AND (cs.starts_on IS NULL OR cs.starts_on <= $3::date)
         AND (cs.ends_on IS NULL OR cs.ends_on >= $3::date)`,
    [req.user!.tenantId,customerIds,today]);
  for(const row of result.rows){
    const customerId=String(row.customer_id);
    if(!map.has(customerId))map.set(customerId,new Set());
    map.get(customerId)!.add(String(row.site_id));
  }
  return map;
}
/** Liste und Detailansicht verwenden dieselbe vollständige Linkprüfung. */
function hasValidPortalLinks(release:ReleaseRow,linked:Set<string>,identity?:PortalIdentity){
  const sites=parseSites(release.allowed_site_ids);
  if(!sites.length||!sites.every(site=>linked.has(site)))return false;
  if(identity&&!identity.internal){
    if(release.customer_id!==identity.customerId)return false;
    if(!sites.every(site=>identity.siteIds.includes(site)))return false;
  }
  return parseRows(release.rows).every(row=>row.site_id&&sites.includes(row.site_id)&&linked.has(row.site_id));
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
    // Die Kundenidentität wird aus dem authentifizierten Benutzer und allen
    // aktiven Datenbankzuordnungen ermittelt. Die Zuordnung zum Bericht
    // stammt aus dem bereits geladenen Datensatz, nie aus einem Client-Parameter.
    const identities=identity
      ?[identity]
      :(isInternalStaff(req)?undefined:await portalIdentities(req,release.customer_id));
    const resolved=identity??identities?.find(item=>item.customerId===release.customer_id)
      ??identities?.[0];
    assertReleaseScope(req,release,scope,true,resolved);
    await assertPortalLinks(req,release,resolved);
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
/** Kundenportal: ausschließlich freigegebene, kundenfähige Felder ohne technische Integritätsdetails. */
function portalRelease(release:ReleaseRow){
  const base=publicRelease(release);
  const summary=customerReportSummary(parseRows(release.rows));
  return {
    id:base.id,title:base.title,kind:base.kind,kind_label:base.kind_label,
    report_type:(release as Row).report_type??'daily',
    status:base.status,customer_id:base.customer_id,customer_name:base.customer_name,
    from:base.from,to:base.to,row_count:base.row_count,
    report_number:(release as Row).report_number??null,
    version:Number((release as Row).version_no??release.fingerprint_version??1),
    approved_at:base.approved_at,revoked_at:base.revoked_at,
    sent_at:(release as Row).sent_at??null,
    completeness_percent:summary.completeness_percent,completeness_note:summary.completeness_note,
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
/** Verhindert stillschweigend unvollständige Snapshots an der 5.000er-Grenze. */
function assertSnapshotWithinLimit(total:number){
  if(total>MAX_CUSTOMER_REPORT_ROWS)
    throw fail(`Der Bericht umfasst ${total} Datensätze und überschreitet die Snapshot-Grenze von ${MAX_CUSTOMER_REPORT_ROWS} Datensätzen. Bitte Zeitraum, Objekte oder Suche einschränken.`,409);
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
/** Für Prüfungsfortschritt und Managementübersicht: keine stillschweigende Kürzung. */
async function isCurrentDataBasis(req:Request,release:ReleaseRow){
  const current=await snapshot(req,release);
  return current.fingerprint===release.fingerprint&&current.total<=MAX_CUSTOMER_REPORT_ROWS;
}
async function exportRows(release:ReleaseRow,format:'csv'|'pdf'|'xlsx'){
  const filters=parseFilters(release.filters);
  const rows=parseRows(release.rows);
  const summary=customerReportSummary(rows);
  const comparison=parseComparison(release.comparison);
  if(format==='xlsx')return {format,body:xlsxWorkbook([
    ['Kundenbericht',release.title],
    ['Nachweisart',customerReportKindLabel(release.kind)],
    ['Zeitraum',`${filters.from??customerReportDayRange(filters).fromDay} bis ${filters.to??customerReportDayRange(filters).toDay}`],
    ['Nachweise',summary.total],
    ['Abgeschlossene Nachweise',summary.closed],
    ['Nicht abgeschlossene Nachweise',summary.open],
    ['Auffällige Nachweise',summary.notable],
    [COMPLETENESS_LABEL,summary.completeness_percent===null?'–':`${summary.completeness_percent} %`],
    [COMPLETENESS_LABEL+' – Erläuterung',COMPLETENESS_NOTE],
    ['Vergleich',comparison?.available?`${comparison.previous_total} → ${comparison.current_total} (${comparison.change_percent} %)`:comparison?.note??'–'],
    ['SHA-256-Fingerprint',release.fingerprint],
    ['Referenz','Zeitpunkt (Europe/Berlin)','Objekt','Kategorie','Bezeichnung','Status','Kennzahl'],
    ...rows.map(row=>[row.id,customerReportBerlinDateTime(row.occurred_at),row.site_name,
      row.category,row.label,row.status,row.metric]),
  ],{headerRow:12,columnWidths:[38,24,24,18,42,24,12],dateTimeColumns:[1]}),
    type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',ext:'xlsx'};
  if(format==='pdf')return {format,body:await pdfCustomerReport({
    title:release.title,kind_label:customerReportKindLabel(release.kind),
    customer_name:release.customer_name??null,
    from:filters.from??customerReportDayRange(filters).fromDay,
    to:filters.to??customerReportDayRange(filters).toDay,
    rows,summary,comparison,fingerprint:release.fingerprint,
    report_number:release.id,release_status:release.status,
    report_version:Number(release.fingerprint_version??1),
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

const REPORT_SCOPE_SQL=`r.tenant_id=$1 AND ($2::uuid[] IS NULL OR COALESCE(r.allowed_site_ids,'{}'::uuid[]) && $2::uuid[])
  AND ($3::uuid IS NULL OR r.created_by=$3)`;
function reportScope(req:Request){
  const scope=userScope(req,'customer_reports:read');
  return [req.user!.tenantId,scope==='site'?(req.user!.siteIds??[]):null,
    scope==='own'?req.user!.id:null] as [string,string[]|null,string|null];
}
/** Eingeschränkte Rollen sehen nur selbst ausgelöste Prüfläufe. */
function integrityRunScope(req:Request):[string,string|null]{
  const scope=userScope(req,'customer_reports:read');
  return [req.user!.tenantId,scope==='tenant'||scope==='system'?null:req.user!.id];
}
async function processIntegrityRun(req:Request,runId:string){
  const pending=(await query(
    `SELECT c.id AS check_id,r.* FROM customer_report_integrity_checks c
      JOIN customer_report_releases r ON r.tenant_id=c.tenant_id AND r.id=c.release_id
      WHERE c.tenant_id=$1 AND c.run_id=$2 AND c.status IN ('pending','running')
      ORDER BY c.created_at,c.id`,[req.user!.tenantId,runId])).rows as (ReleaseRow&{check_id:string})[];
  let checked=0;let failed=0;let outdated=0;
  for(const item of pending){
    await query(
      `UPDATE customer_report_integrity_checks SET status='running',started_at=now(),updated_at=now()
       WHERE tenant_id=$1 AND id=$2`,[req.user!.tenantId,item.check_id]);
    let valid=true;let reason:string|null=null;let current=true;
    try{
      const integrity=checkCustomerReportIntegrity(item);
      valid=integrity.valid;reason=integrity.reason??null;
      current=await isCurrentDataBasis(req,item);
    }catch(cause){valid=false;reason=(cause as Error).message;current=false;}
    if(!current&&!reason)reason='Veraltete oder nicht mehr reproduzierbare Datenbasis';
    await query(
      `UPDATE customer_report_integrity_checks SET status=$3::text,valid=$4::boolean,reason=$5::text,
        data_basis_current=$6::boolean,row_count=$7::integer,checked_at=now(),updated_at=now()
       WHERE tenant_id=$1 AND id=$2`,
      [req.user!.tenantId,item.check_id,valid?'done':'failed',valid,reason,current,Number(item.row_count??0)]);
    checked++;if(!valid||!current)failed++;if(!current)outdated++;
    await query(
      `UPDATE customer_report_integrity_runs SET checked=$3,unchecked=GREATEST(total-$3,0),
        failed=$4,outdated=$5 WHERE tenant_id=$1 AND id=$2`,
      [req.user!.tenantId,runId,checked,failed,outdated]);
    if(!valid||!current)await recordAudit(req.user!.tenantId,req.user!.id,
      'customer_report.integrity_failed','customer_report',item.id,
      {reason,valid,data_basis_current:current,run_id:runId});
  }
  await query(
    `UPDATE customer_report_integrity_runs SET status='completed',finished_at=now(),
       last_success_at=CASE WHEN $3=0 THEN now() ELSE last_success_at END
     WHERE tenant_id=$1 AND id=$2`,[req.user!.tenantId,runId,failed]);
  await recordAudit(req.user!.tenantId,req.user!.id,'customer_report.integrity_completed',
    'customer_report',runId,{checked,failed,outdated});
  return {status:'completed',checked,failed,outdated};
}
async function startIntegrityRun(req:Request,wait:boolean){
  const scope=userScope(req,'customer_reports:read');
  const values=[req.user!.tenantId,scope==='site'?(req.user!.siteIds??[]):null,
    scope==='own'?req.user!.id:null] as [string,string[]|null,string|null];
  const ownerId=scope==='tenant'||scope==='system'?null:req.user!.id;
  const totalResult=await query(
    `SELECT count(*)::int AS total FROM customer_report_releases r WHERE ${REPORT_SCOPE_SQL}`,values);
  const total=Number(totalResult.rows[0]?.total??0);
  // Ein abgebrochener Prozess darf keine dauerhafte Blockade erzeugen.
  const stale=(await query(
    `UPDATE customer_report_integrity_runs SET status='failed',finished_at=now()
      WHERE tenant_id=$1 AND status='running' AND ($2::uuid IS NULL OR created_by=$2)
        AND started_at < now() - interval '10 minutes'
      RETURNING id`,[req.user!.tenantId,ownerId])).rows;
  for(const item of stale)await recordAudit(req.user!.tenantId,req.user!.id,
    'customer_report.integrity_stale','customer_report',String(item.id),{reason:'Prüflauf abgebrochen'});
  const run=(await withTransaction(async client=>{
    // Die Sperre und die Sichtbarkeit des laufenden Laufs liegen in einer
    // Transaktion, damit parallele Anfragen keinen zweiten Lauf erzeugen.
    await client.query(
      `SELECT pg_advisory_xact_lock(hashtextextended($1 || ':customer-report-integrity:' || COALESCE($2::text,'all'),0))`,
      [req.user!.tenantId,ownerId]);
    const running=(await client.query(
      `SELECT id FROM customer_report_integrity_runs
        WHERE tenant_id=$1 AND status='running' AND ($2::uuid IS NULL OR created_by=$2)`,
      [req.user!.tenantId,ownerId])).rows[0];
    if(running)throw fail('Eine Integritätsprüfung läuft bereits',409);
    const inserted=(await client.query(
      `INSERT INTO customer_report_integrity_runs(tenant_id,created_by,status,total,unchecked)
       VALUES($1,$2,'running',$3,$3) RETURNING id,status,total,unchecked,started_at`,
      [req.user!.tenantId,ownerId,total])).rows[0] as Row;
    await client.query(
      `INSERT INTO customer_report_integrity_checks(tenant_id,run_id,release_id,status)
       SELECT $1,$4,r.id,'pending' FROM customer_report_releases r WHERE ${REPORT_SCOPE_SQL}`,
      [...values,String(inserted.id)]);
    await recordAudit(req.user!.tenantId,req.user!.id,'customer_report.integrity_started',
      'customer_report',String(inserted.id),{total},client);
    return inserted;
  })) as Row;
  if(wait){
    const processed=await processIntegrityRun(req,String(run.id));
    return {...run,...processed,unchecked:Math.max(0,Number(run.total??0)-Number(processed.checked??0))};
  }
  setImmediate(()=>{
    void processIntegrityRun(req,String(run.id)).catch(async cause=>{
      await query(
        `UPDATE customer_report_integrity_runs SET status='failed',finished_at=now()
         WHERE tenant_id=$1 AND id=$2`,[req.user!.tenantId,String(run.id)]);
      await recordAudit(req.user!.tenantId,req.user!.id,'customer_report.integrity_failed',
        'customer_report',String(run.id),{reason:(cause as Error).message});
    });
  });
  return run;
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
    assertSnapshotWithinLimit(result.total);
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
    // DMS-Ablage des freigegebenen Snapshots über die vorhandene DMS-Infrastruktur.
    if(req.sessionDbId)await archiveCustomerReportToDms({tenantId:req.user!.tenantId,
      releaseId:String(req.params.id),userId:req.user!.id,sessionId:req.sessionDbId});
    // Automatischer Versand ausschließlich nach dieser manuellen Freigabe.
    await autoSendApprovedRelease(req.user!.tenantId,String(req.params.id),req.user!.id)
      .catch(error=>logger.error({error,releaseId:String(req.params.id)},'Customer report auto-send failed'));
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
    const {body,type,ext}=await exportRows(release,format);
    const stamp=customerReportDayRange({}).toDay;
    res.type(type)
      .set('content-disposition',`attachment; filename="kundenbericht-${stamp}.${ext}"`)
      .set('x-report-row-count',String(parseRows(release.rows).length))
      .set('x-report-truncated','false')
      .set('x-report-export-version',String(exportVersion))
      .send(body);
  }catch(error){next(error);}
});

/** Kundenauswahl für Portalbenutzer mit mehreren aktiven Zuordnungen. */
customerReportCenterRouter.get('/customer-portal/customers',
  requirePermission('customer_portal:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const identities=await portalIdentities(req);
    if(identities.some(identity=>identity.internal)){
      res.json({customers:[],internal:true});return;
    }
    const ids=identities.map(identity=>identity.customerId!);
    const result=await query(
      `SELECT id,name FROM customers WHERE tenant_id=$1 AND id=ANY($2::uuid[]) ORDER BY name`,
      [req.user!.tenantId,ids]);
    res.json({internal:false,customers:result.rows.map(row=>({
      id:String(row.id),name:String(row.name??row.id),
      site_ids:identities.find(identity=>identity.customerId===row.id)?.siteIds??[],
    }))});
  }catch(error){next(error);}
});

customerReportCenterRouter.get('/customer-portal/releases',
  requirePermission('customer_portal:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const scope=userScope(req,'customer_portal:read');
    const requested=requestedCustomer(req);
    const identities=await portalIdentities(req,requested);
    const internal=identities.some(identity=>identity.internal);
    if(!internal&&requested&&!identities.some(identity=>identity.customerId===requested))
      throw fail('Kein Zugriff auf diesen Kunden',403);
    const customerIds=internal
      ?(requested?[requested]:null)
      :identities.map(identity=>identity.customerId!);
    const result=await query(
      `SELECT r.*,c.name AS customer_name FROM customer_report_releases r
       JOIN customers c ON c.tenant_id=r.tenant_id AND c.id=r.customer_id
       WHERE r.tenant_id=$1 AND r.status IN ('approved','sent') AND ($2::uuid[] IS NULL OR r.customer_id=ANY($2))
       ORDER BY r.approved_at DESC`,[req.user!.tenantId,customerIds]);
    const releases=result.rows as ReleaseRow[];
    // Auch interne Portalaufrufe und die Liste verwenden dieselbe vollständige
    // Prüfung wie die Detailansicht; sonst zeigt die Liste Berichte, deren
    // Detailaufruf anschließend mit 403 abgelehnt wird.
    const links=await activePortalLinks(req,Array.from(new Set(releases.map(release=>String(release.customer_id)))));
    const rows=releases.filter(release=>{
      const identity=internal?undefined:identities.find(item=>item.customerId===release.customer_id);
      if(!hasValidPortalLinks(release,links.get(release.customer_id)??new Set<string>(),identity))return false;
      return internal||scope!=='site'
        ||parseSites(release.allowed_site_ids).some(site=>(req.user!.siteIds??[]).includes(site));
    });
    res.json({releases:rows.map(portalRelease),read_only:true,export_allowed:false,
      customers:internal?[]:identities.map(identity=>identity.customerId),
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

/** Management-Übersicht: vollständige SQL-Aggregation statt 500er-Ausschnitt. */
customerReportCenterRouter.get('/customer-reports/management/overview',
  requirePermission('customer_reports:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const values=reportScope(req);
    const countsResult=await query(
      `SELECT count(*)::int AS total,
        count(*) FILTER (WHERE r.status='draft')::int AS draft,
        count(*) FILTER (WHERE r.status='in_review')::int AS in_review,
        count(*) FILTER (WHERE r.status='approved')::int AS approved,
        count(*) FILTER (WHERE r.status='rejected')::int AS rejected,
        count(*) FILTER (WHERE r.status='revoked')::int AS revoked,
        count(*) FILTER (WHERE r.status IN ('draft','in_review','rejected'))::int AS open_cases,
        count(*) FILTER (WHERE EXISTS (
          SELECT 1 FROM jsonb_array_elements(r.rows) AS evidence
          WHERE evidence->>'status' IN ('Verspätet','Ausgelassen','Reihenfolge abweichend','Offen','Eskaliert')
        ))::int AS notable,
        COALESCE(sum(jsonb_array_length(r.rows)),0)::int AS row_total,
        count(DISTINCT r.customer_id)::int AS customer_count
       FROM customer_report_releases r WHERE ${REPORT_SCOPE_SQL}`,values);
    const counts=(countsResult.rows[0]??{}) as Record<string,number>;
    const statusResult=await query(
      `SELECT r.status AS key,count(*)::int AS value FROM customer_report_releases r
       WHERE ${REPORT_SCOPE_SQL} GROUP BY r.status ORDER BY r.status`,values);
    const kindResult=await query(
      `SELECT r.kind AS key,count(*)::int AS value FROM customer_report_releases r
       WHERE ${REPORT_SCOPE_SQL} GROUP BY r.kind ORDER BY r.kind`,values);
    const tally=(rows:Row[])=>rows.reduce<Record<string,number>>((result,row)=>{
      result[String(row.key)]=Number(row.value??0);return result;
    },{});
    const by_status=tally(statusResult.rows);
    const by_kind=tally(kindResult.rows);
    const [tenantId,ownerId]=integrityRunScope(req);
    const runResult=await query(
      `SELECT * FROM customer_report_integrity_runs
       WHERE tenant_id=$1 AND ($2::uuid IS NULL OR created_by=$2)
       ORDER BY started_at DESC,id DESC LIMIT 1`,[tenantId,ownerId]);
    const run=runResult.rows[0] as Row|undefined;
    const integrityStatus=run?String(run.status):'not_started';
    const checked=Number(run?.checked??0);
    const total=Number(counts.total??0);
    const recentResult=await query(
      `SELECT r.*,c.name AS customer_name FROM customer_report_releases r
       JOIN customers c ON c.tenant_id=r.tenant_id AND c.id=r.customer_id
       WHERE ${REPORT_SCOPE_SQL} ORDER BY r.updated_at DESC LIMIT 12`,values);
    const recent=await Promise.all((recentResult.rows as ReleaseRow[]).map(async release=>{
      const integrity=checkCustomerReportIntegrity(release).valid;
      let current=true;
      try{current=await isCurrentDataBasis(req,release);}
      catch{current=false;}
      return {...publicRelease(release),integrity_valid:integrity,data_basis_current:current};
    }));
    res.json({
      total,by_status,by_kind,
      draft:Number(counts.draft??0),in_review:Number(counts.in_review??0),
      approved:Number(counts.approved??0),rejected:Number(counts.rejected??0),
      revoked:Number(counts.revoked??0),open_cases:Number(counts.open_cases??0),
      notable_snapshots:Number(counts.notable??0),
      row_total:Number(counts.row_total??0),customer_count:Number(counts.customer_count??0),
      pending_review:by_status.in_review??Number(counts.in_review??0),
      completeness_label:`${COMPLETENESS_LABEL} = ${COMPLETENESS_NOTE}`,
      metric_definitions:{
        'offene_berichtsprozesse':'Berichte im Status Entwurf, In Prüfung oder Zurückgegeben.',
        'nicht_abgeschlossene_nachweise':'Nachweise, deren Status nicht zu den abgeschlossenen Statuswerten zählt.',
        'abgeschlossene_nachweise':'Nachweise mit abgeschlossenen Statuswerten; unabhängig vom Freigabestatus des Berichts.',
        auffällig:'Berichte mit mindestens einem Nachweis mit auffälligem Status; ein Nachweis kann gleichzeitig abgeschlossen sein.',
        veraltet:'Gespeicherter SHA-256 ist gültig, die heutige Datenbasis weicht jedoch vom Snapshot ab.',
        integritätsfehler:'Gespeicherter SHA-256 passt nicht zum Snapshot, Zeilen sind unvollständig oder die Prüfung ist fehlgeschlagen.',
      },
      integrity:{
        status:integrityStatus,checked,unchecked:Math.max(0,total-checked),
        failed:Number(run?.failed??0),outdated:Number(run?.outdated??0),
        complete:integrityStatus==='completed'&&checked>=total,
        started_at:run?.started_at??null,checked_at:run?.finished_at??null,
        last_success_at:run?.last_success_at??null,run_id:run?.id??null,
      },
      integrity_issues:run?Number(run.failed??0):null,
      outdated_snapshots:run?Number(run.outdated??0):null,
      recent,
      timezone:'Europe/Berlin',
    });
  }catch(error){next(error);}
});

/** Prüfwarteschlange mit serverseitiger Pagination. */
customerReportCenterRouter.post('/customer-reports/management/integrity/check',
  requirePermission('customer_reports:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const wait=req.query.wait!=='false';
    const run=await startIntegrityRun(req,wait);
    res.status(wait?200:202).json({run});
  }catch(error){next(error);}
});

customerReportCenterRouter.get('/customer-reports/management/integrity',
  requirePermission('customer_reports:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const values=reportScope(req);
    const page=boundedInt(req.query.page,1,1,1000);
    const pageSize=boundedInt(req.query.page_size,25,1,100);
    const [tenantId,ownerId]=integrityRunScope(req);
    const runResult=await query(
      `SELECT * FROM customer_report_integrity_runs
       WHERE tenant_id=$1 AND ($2::uuid IS NULL OR created_by=$2)
       ORDER BY started_at DESC,id DESC LIMIT 1`,[tenantId,ownerId]);
    const run=runResult.rows[0] as Row|undefined;
    const items=run?await query(
      `SELECT c.id,c.release_id,c.status,c.valid,c.reason,c.data_basis_current,c.row_count,
        c.started_at,c.checked_at,r.title,cu.name AS customer_name
       FROM customer_report_integrity_checks c
       JOIN customer_report_releases r ON r.tenant_id=c.tenant_id AND r.id=c.release_id
       LEFT JOIN customers cu ON cu.tenant_id=r.tenant_id AND cu.id=r.customer_id
       WHERE c.tenant_id=$1 AND c.run_id=$2 AND ($3::uuid[] IS NULL OR COALESCE(r.allowed_site_ids,'{}'::uuid[]) && $3::uuid[])
       ORDER BY c.created_at,c.id LIMIT $4 OFFSET $5`,
      [req.user!.tenantId,String(run.id),values[1],pageSize,(page-1)*pageSize]):{rows:[]};
    res.json({
      run:run?{id:run.id,status:run.status,total:Number(run.total??0),checked:Number(run.checked??0),
        unchecked:Number(run.unchecked??0),failed:Number(run.failed??0),outdated:Number(run.outdated??0),
        started_at:run.started_at,finished_at:run.finished_at,last_success_at:run.last_success_at}:null,
      page,page_size:pageSize,total:Number(run?.total??0),items:items.rows,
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
    `SELECT id FROM customers WHERE tenant_id=$1 AND id=$2 AND customer_status='active'
       AND (started_on IS NULL OR started_on <= $3::date)
       AND (ended_on IS NULL OR ended_on >= $3::date)`,
    [tenant,body.customer_id,asOfDay])).rows[0];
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
  requirePermission('account_security:manage',{allowedScopes:['tenant','system']}),async(req,res,next)=>{
  try{
    const page=boundedInt(req.query.page,1,1,100000);
    const limit=boundedInt(req.query.limit,25,1,100);
    const rawSearch=typeof req.query.search==='string'?req.query.search.trim().slice(0,160):'';
    const statusParam=typeof req.query.status==='string'?req.query.status:'';
    if(statusParam&&statusParam!=='active'&&statusParam!=='disabled')
      throw fail('Ungültiger Statusfilter',400);
    const status=statusParam||null;
    const escaped=rawSearch.replaceAll('\\','\\\\').replaceAll('%','\\%').replaceAll('_','\\_');
    const pattern=rawSearch?`%${escaped}%`:null;
    const where=`pa.tenant_id=$1
      AND ($2::text IS NULL OR u.email ILIKE $2 ESCAPE '\\' OR c.name ILIKE $2 ESCAPE '\\'
        OR $3::text IS NULL OR pa.user_id::text=$3 OR pa.customer_id::text=$3)
      AND ($4::text IS NULL OR pa.status=$4)`;
    const values=[req.user!.tenantId,pattern,rawSearch||null,status];
    const [rowsResult,countResult]=await Promise.all([
      query(`SELECT pa.id,pa.user_id,pa.customer_id,pa.status,pa.allowed_site_ids,pa.created_at,pa.updated_at,
        u.email,c.name AS customer_name FROM customer_portal_access pa
       JOIN users u ON u.tenant_id=pa.tenant_id AND u.id=pa.user_id
       JOIN customers c ON c.tenant_id=pa.tenant_id AND c.id=pa.customer_id
       WHERE ${where} ORDER BY pa.updated_at DESC,pa.id DESC LIMIT $5 OFFSET $6`,
      [...values,limit,(page-1)*limit]),
      query(`SELECT count(*)::int AS total FROM customer_portal_access pa
       JOIN users u ON u.tenant_id=pa.tenant_id AND u.id=pa.user_id
       JOIN customers c ON c.tenant_id=pa.tenant_id AND c.id=pa.customer_id
       WHERE ${where}`,values),
    ]);
    const total=Number(countResult.rows[0]?.total??0);
    const pages=Math.max(1,Math.ceil(total/limit));
    res.json({
      access:rowsResult.rows.map(row=>({...row,allowed_site_ids:parseSites(row.allowed_site_ids as string[])})),
      total,page,limit,pages,page_count:pages,search:rawSearch,status,
    });
  }catch(error){next(error);}
});

customerReportCenterRouter.put('/customer-portal/access',
  requirePermission('account_security:manage',{allowedScopes:['tenant','system']}),async(req,res,next)=>{
  try{
    const body=portalAccessSchema.parse(req.body);
    await validatePortalAccess(req,body);
    const status=body.status??'active';
    const result=await withTransaction(async client=>{
      const previous=(await client.query(
        `SELECT status,allowed_site_ids FROM customer_portal_access
         WHERE tenant_id=$1 AND user_id=$2 AND customer_id=$3`,
       [req.user!.tenantId,body.user_id,body.customer_id])).rows[0] as Row|undefined;
      const stored=(await client.query(
        `INSERT INTO customer_portal_access(tenant_id,user_id,customer_id,status,allowed_site_ids)
         VALUES($1,$2,$3,$4,$5::uuid[])
         ON CONFLICT (tenant_id,user_id,customer_id)
         DO UPDATE SET status=EXCLUDED.status,allowed_site_ids=EXCLUDED.allowed_site_ids,updated_at=now()
         RETURNING id,user_id,customer_id,status,allowed_site_ids,updated_at`,
       [req.user!.tenantId,body.user_id,body.customer_id,status,body.site_ids])).rows[0];
      await recordAudit(req.user!.tenantId,req.user!.id,
        previous?'customer_portal.access_updated':'customer_portal.access_granted','customer_portal',
        String(stored.id),{user_id:body.user_id,customer_id:body.customer_id,status,site_ids:body.site_ids,
          previous_status:previous?.status??null,
          previous_site_ids:previous?parseSites(previous.allowed_site_ids as string[]):[]},client);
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
    const existing=(await query(
      `SELECT status,allowed_site_ids FROM customer_portal_access
       WHERE tenant_id=$1 AND user_id=$2 AND customer_id=$3`,
     [req.user!.tenantId,userId,customerId])).rows[0] as Row|undefined;
    if(!existing)throw fail('Portalzuordnung nicht gefunden',404);
    const siteIds=body.site_ids??parseSites(existing.allowed_site_ids as string[]);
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
      await recordAudit(req.user!.tenantId,req.user!.id,
        stored.status==='disabled'?'customer_portal.access_disabled':'customer_portal.access_updated',
        'customer_portal',String(stored.id),{user_id:userId,customer_id:customerId,
          status:stored.status,site_ids:parseSites(stored.allowed_site_ids as string[]),
          previous_status:existing.status,
          previous_site_ids:parseSites(existing.allowed_site_ids as string[])},client);
      return stored;
    });
    res.json({...result,allowed_site_ids:parseSites(result.allowed_site_ids as string[])});
  }catch(error){next(error);}
});

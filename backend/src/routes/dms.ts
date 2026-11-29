import {Router,Request,Response,NextFunction} from 'express';
import rateLimit from 'express-rate-limit';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {PoolClient} from 'pg';
import {query,withTransaction} from '../db/pool.js';
import {requireAuth,requireCsrf,requirePermission} from '../middleware/auth.js';
import {logger} from '../middleware/errors.js';
import {recordAudit} from '../services/audit.js';
import {BlobStorageAdapter,MalwareScannerAdapter,configuredDmsBackupContract,createDmsAdapters,sha256} from '../services/dms-providers.js';
import {canAccessResource,effectivePermissionScope,normalizePermissionGrants} from '../types/authorization.js';
import {runIdempotentMutation} from '../services/offline-sync.js';
import {env} from '../config/env.js';
import {canDownloadDmsVersion,nextDmsVersion,retentionDue,scanLifecycle,validateDmsUpload} from '../services/dms-domain.js';
import {classifyDocument,documentStatusCounts} from '../services/dms-document-status.js';
import {classifyDmsQuality,dmsQualityLabels,dmsQualityStatuses,dmsEscalationStatuses} from '../services/dms-stage2.js';
import {approvalRelevantChanges,dmsMetadataFieldErrors,validateDmsMetadataTarget} from '../services/dms-metadata.js';
import {csvCell,reportCsv,reportHeaders,type ReportingRow} from '../services/reporting-domain.js';
import {pdfReportLines} from '../services/pdf.js';
import {xlsxWorkbook} from '../services/xlsx.js';

const uuid=z.string().uuid();
const allowedTypes=new Set(env.DMS_ALLOWED_CONTENT_TYPES.split(',').map(value=>value.trim()).filter(Boolean));
const adapters=createDmsAdapters();
export let dmsStorage:BlobStorageAdapter=adapters.storage;
export let dmsScanner:MalwareScannerAdapter=adapters.scanner;
export function configureDmsAdapters(storage:BlobStorageAdapter,scanner:MalwareScannerAdapter){dmsStorage=storage;dmsScanner=scanner;}

export async function dmsReadiness(){
  try{
    await Promise.all([dmsStorage.ready?.(),dmsScanner.ready?.()]);
    return {status:'ready' as const};
  }catch(error){
    // Nur Fehlerklasse und Nachricht, niemals Zugangsdaten oder Bucket-Inhalte.
    logger.error({event:'dms.readiness.failed',message:error instanceof Error?error.message:String(error)},'DMS readiness check failed');
    throw Object.assign(new Error('DMS-Speicher oder Virenscanner ist nicht bereit'),{status:503,expose:true});
  }
}

function scanFailureDetails(error:unknown){
  return error instanceof Error?error.message:String(error);
}

function session(req:Request){if(!req.sessionDbId)throw Object.assign(new Error('Session-Identität fehlt.'),{status:401});return req.sessionDbId;}
export function customerDocumentPermission(req:Request,permission:'customer_documents:read'|'customer_documents:write'){
  const scope=effectivePermissionScope(normalizePermissionGrants(req.user!.permissionGrants,req.user!.permissions),permission,{role:req.user!.role,isSystemAdmin:req.user!.isSystemAdmin===true});
  return scope==='tenant'||scope==='system';
}
export function siteAccess(req:Request,siteId:string|null,permission='dms:read'){
  const user=req.user!;
  const scope=effectivePermissionScope(normalizePermissionGrants(user.permissionGrants,user.permissions),permission,{role:user.role,isSystemAdmin:user.isSystemAdmin===true});
  if(!scope||!canAccessResource({userId:user.id,tenantId:user.tenantId,role:user.role,isSystemAdmin:user.isSystemAdmin===true,siteIds:user.siteIds??[],grants:normalizePermissionGrants(user.permissionGrants,user.permissions)},scope,{tenantId:user.tenantId,siteId}))throw Object.assign(new Error('Unzureichende Berechtigungen für diesen Dokumentbereich'),{status:403});
}
function decodeContent(value:unknown){
  if(typeof value!=='string'||!/^[A-Za-z0-9+/]*={0,2}$/.test(value)||value.length%4!==0)throw Object.assign(new Error('content_base64 muss gültiges Base64 sein'),{status:400});
  const content=Buffer.from(value,'base64');
  if(!content.length)throw Object.assign(new Error('Dokumentinhalt darf nicht leer sein'),{status:400});
  return content;
}
const dmsDownloadExtensions:Record<string,string>={
  'application/pdf':'pdf','image/jpeg':'jpg','image/png':'png','image/webp':'webp','text/plain':'txt',
  'application/json':'json','application/zip':'zip','video/mp4':'mp4',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'xlsx',
};
function asciiFilenamePart(value:string|null|undefined){
  // Pfadanteile und Umlaute werden entfernt, damit der Header-Wert stabil und
  // für den Frontend-Parser eindeutig bleibt.
  return String(value??'').replace(/\\/g,'/').split('/').pop()??'';
}
/** Einzige Quelle für Content-Disposition-Namen: Originaldateiname vor Titel,
 *  `-vN` unmittelbar vor der Endung, MIME-Ergänzung nur wenn keine Endung
 *  vorhanden ist. Die Funktion ist exportiert, damit andere DMS-Stränge den
 *  genau gleichen Namen erzeugen. */
export function dmsDownloadFilename(originalFilename:string|null|undefined,title:string|null|undefined,versionNo:number,contentType:string|null|undefined){
  const mime=String(contentType??'').trim().toLowerCase().split(';')[0];
  const fallbackExtension=dmsDownloadExtensions[mime]??'bin';
  const source=asciiFilenamePart(originalFilename)||asciiFilenamePart(title)||'dokument';
  const normalized=source.replace(/ä/g,'ae').replace(/ö/g,'oe').replace(/ü/g,'ue')
    .replace(/Ä/g,'Ae').replace(/Ö/g,'Oe').replace(/Ü/g,'Ue').replace(/ß/g,'ss')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g,'')
    .replace(/[^a-zA-Z0-9._-]+/g,'_').replace(/^\.+/,'').replace(/_+/g,'_').replace(/[._-]+$/,'').slice(0,120)||'dokument';
  const match=normalized.match(/\.([a-zA-Z0-9]{1,10})$/);
  const base=match?normalized.slice(0,-match[0].length):normalized;
  const extension=match?match[1].toLowerCase():fallbackExtension;
  const version=Number.isSafeInteger(versionNo)&&versionNo>0?versionNo:1;
  return `${base||'dokument'}-v${version}.${extension}`;
}

function dmsConfiguredRateLimit(value:string|undefined,fallback:number){
  const parsed=Number(value);
  if(!Number.isSafeInteger(parsed)||parsed<=0)return fallback;
  // Eine DMS-spezifische Grenze darf niemals über die globale API-Grenze
  // hinausgehen; die globale Grenze selbst bleibt unverändert.
  return Math.min(parsed,Math.max(1,env.API_RATE_LIMIT_MAX));
}
export const dmsRateLimitConfig={
  windowMs:60_000,
  mutation: dmsConfiguredRateLimit(process.env.DMS_MUTATION_RATE_LIMIT_MAX,60),
  export: dmsConfiguredRateLimit(process.env.DMS_EXPORT_RATE_LIMIT_MAX,30),
};
const dmsRateLimitKey=(req:Request)=>`${req.user?.tenantId??'anonymous'}:${req.user?.id??req.ip??'unknown'}`;
const dmsMutationRateLimit=rateLimit({
  windowMs:dmsRateLimitConfig.windowMs,limit:dmsRateLimitConfig.mutation,
  standardHeaders:true,legacyHeaders:false,keyGenerator:dmsRateLimitKey,
  message:{error:'Zu viele DMS-Änderungen. Bitte kurz warten.'},
});
const dmsExportRateLimit=rateLimit({
  windowMs:dmsRateLimitConfig.windowMs,limit:dmsRateLimitConfig.export,
  standardHeaders:true,legacyHeaders:false,keyGenerator:dmsRateLimitKey,
  message:{error:'Zu viele DMS-Exporte. Bitte kurz warten.'},
});

// Download und Preview teilen sich exakt dieselben Zugriffs-, Freigabe- und
// Integritätsprüfungen. Ein Preview darf niemals eine ungeprüfte oder
// nicht freigegebene Version sichtbar machen.
async function loadDmsVersionForRead(req:Request,res:Response,documentId:string,versionId:string,action:'dms.document.downloaded'|'dms.document.previewed'){
  const row=(await query(`SELECT d.*,v.* FROM dms_documents d JOIN dms_versions v ON v.tenant_id=d.tenant_id AND v.document_id=d.id
    WHERE d.tenant_id=$1 AND d.id=$2 AND v.id=$3 AND d.document_status='active'
      AND ((d.approved_version_id IS NOT NULL AND v.id=d.approved_version_id)
        OR (d.approved_version_id IS NULL AND v.id=(
          SELECT sv.id FROM dms_versions sv WHERE sv.tenant_id=d.tenant_id AND sv.document_id=d.id
            AND sv.lifecycle_state='available' ORDER BY sv.version_no DESC LIMIT 1)))`,[req.user!.tenantId,documentId,versionId])).rows[0];
  if(!row){res.status(404).json({error:'Dokumentversion nicht gefunden'});return null;}
  // Freigabe ist dokumentweit verbindlich: eine gescannte, aber nicht
  // freigegebene Version darf auch mit dms:read nicht gelesen werden.
  if(row.approval_status!=='approved'){res.status(409).json({error:'Dokument ist nicht freigegeben',state:row.approval_status});return null;}
  if(row.customer_id&&!customerDocumentPermission(req,'customer_documents:read')){res.status(403).json({error:'Unzureichende Berechtigungen für Kundendokumente'});return null;}
  siteAccess(req,row.site_id??null);
  if(!canDownloadDmsVersion(row.document_status,row.lifecycle_state)){res.status(409).json({error:'Dokumentversion ist nicht verfügbar',state:row.lifecycle_state});return null;}
  const blob=await dmsStorage.get(row.object_key);
  if(blob.content.byteLength!==Number(row.size_bytes)||sha256(blob.content)!==row.sha256){res.status(502).json({error:'Integritätsprüfung des Blobs fehlgeschlagen'});return null;}
  // Erfolgreiche Zugriffe auf vertrauliche Fassungen sind revisionspflichtig.
  await recordAudit(req.user!.tenantId,req.user!.id,action,'dms_version',row.id,{
    document_id:row.document_id,version_no:row.version_no,sha256:row.sha256,
    customer_id:row.customer_id??null,site_id:row.site_id??null,
  }).catch(()=>undefined);
  return {row,blob};
}
function dmsVersionIds(req:Request){return z.object({documentId:uuid,versionId:uuid}).safeParse(req.params);}

/** Klassifizierbare Fassungen direkt aus derselben UPDATE-Abgabe laden, damit
 *  Antworten nach Statuswechsel nicht fälschlich `has_available_version=false`
 *  melden. Die Unterabfrage ist Bestandteil des RETURNING und damit atomar. */
function dmsVersionsReturningSql(){
  return `(SELECT COALESCE(json_agg(json_build_object(
    'id',v.id,'version_no',v.version_no,'lifecycle_state',v.lifecycle_state,
    'content_type',v.content_type,'original_filename',v.original_filename,
    'sha256',v.sha256,'retention_until',v.retention_until
  ) ORDER BY v.version_no DESC),'[]'::json) FROM dms_versions v
    WHERE v.tenant_id=$1 AND v.document_id=$2 AND v.lifecycle_state='available') AS versions`;
}

export const dmsApprovalStatuses=['draft','pending_approval','approved','rejected','archived'] as const;
const dmsScanStatuses=['quarantined','scanning','available','rejected','deleted','missing'] as const;
const dmsValidityFilters=['valid','expiring','expired','not_yet_valid','undefined'] as const;
const dmsSortFields=['created_at','updated_at','title','document_number','valid_until','review_on'] as const;
const dmsReviewFilters=['due','overdue','due_soon','pending','none'] as const;
export const dmsDeadlineFilters=['today','within_7d','within_30d','within_60d','overdue','expired','not_yet_valid','unlimited','no_validity','review_pending','no_responsible'] as const;
const booleanParam=z.enum(['true','false']).transform(value=>value==='true');
const dmsListQuery=z.object({
  q:z.string().trim().max(200).optional(),
  document_id:uuid.optional(),
  site_id:uuid.optional(),location_id:uuid.optional(),customer_id:uuid.optional(),employee_id:uuid.optional(),
  responsible_employee_id:uuid.optional(),device_id:uuid.optional(),nfc_device_id:uuid.optional(),
  employee_document_category:z.enum(['contract','qualification','training','instruction','personal','other']).optional(),
  customer_document_category:z.enum(['contract','service','insurance','security_plan','correspondence','other']).optional(),
  document_type:z.string().trim().max(160).optional(),document_number:z.string().trim().max(100).optional(),
  approval_status:z.enum(dmsApprovalStatuses).optional(),scan_status:z.enum(dmsScanStatuses).optional(),
  validity:z.enum(dmsValidityFilters).optional(),review_status:z.enum(dmsReviewFilters).optional(),
  deadline:z.enum(dmsDeadlineFilters).optional(),
  quality:z.enum(dmsQualityStatuses).optional(),escalation_status:z.enum(dmsEscalationStatuses).optional(),
  created_from:z.string().date().optional(),created_to:z.string().date().optional(),
  expiry_from:z.string().date().optional(),expiry_to:z.string().date().optional(),
  sort:z.enum(dmsSortFields).optional(),order:z.enum(['asc','desc']).optional(),
  page:z.coerce.number().int().min(1).max(100000).optional(),
  page_size:z.coerce.number().int().min(1).max(100).optional(),
  include_deleted:booleanParam.optional(),
}).strict();

export function hasTenantOrSystem(req:Request,permission:string){
  const scope=effectivePermissionScope(
    normalizePermissionGrants(req.user!.permissionGrants,req.user!.permissions),
    permission,{role:req.user!.role,isSystemAdmin:req.user!.isSystemAdmin===true},
  );
  return scope==='tenant'||scope==='system';
}

function matchesValidity(row:Record<string,unknown>,validity:(typeof dmsValidityFilters)[number]):boolean{
  const days=row.days_until_expiry;
  switch(validity){
    case 'valid':return row.computed_status==='gueltig';
    case 'expiring':return typeof days==='number'&&days>=0&&days<=30;
    case 'expired':return row.computed_status==='abgelaufen'||(typeof days==='number'&&days<0);
    case 'not_yet_valid':return row.computed_status==='noch_nicht_gueltig';
    case 'undefined':return days===null||days===undefined;
    default:return true;
  }
}

function matchesReview(row:Record<string,unknown>,review:(typeof dmsReviewFilters)[number]):boolean{
  const state=row.review_state;
  switch(review){
    case 'due':return state==='overdue'||state==='due_soon';
    case 'overdue':return state==='overdue';
    case 'due_soon':return state==='due_soon';
    case 'pending':return state==='pending';
    case 'none':return state==='none';
    default:return true;
  }
}

/** Fristenkategorien sind exakt definiert und decken sich mit den Kennzahlen. */
function matchesDeadline(row:Record<string,unknown>,deadline:(typeof dmsDeadlineFilters)[number]):boolean{
  const days=typeof row.days_until_expiry==='number'?row.days_until_expiry:null;
  switch(deadline){
    case 'today':return days===0;
    case 'within_7d':return days!==null&&days>=0&&days<=7;
    case 'within_30d':return days!==null&&days>=8&&days<=30;
    case 'within_60d':return days!==null&&days>=0&&days<=60;
    case 'overdue':return row.review_state==='overdue';
    case 'expired':return days!==null&&days<0;
    case 'not_yet_valid':return row.computed_status==='noch_nicht_gueltig';
    case 'unlimited':return row.valid_from!=null&&row.valid_until==null;
    case 'no_validity':return row.valid_from==null&&row.valid_until==null;
    case 'review_pending':return row.review_state==='pending';
    case 'no_responsible':return row.responsible_employee_id==null;
    default:return true;
  }
}

type DmsLoadOptions={paginate?:boolean;aggregates?:boolean;single?:boolean;ids?:boolean;limit?:number;rows?:boolean};
const dmsTodaySql="((now() AT TIME ZONE 'Europe/Berlin')::date)";

/** Dieselbe Qualitätsdomäne wie classifyDmsQuality, als SQL-Ausdruck. Der
 *  Ausdruck wird vor LIMIT angewendet, damit Trefferzahl und Tabelleninhalt
 *  nicht auseinanderlaufen können. */
function dmsQualitySql(alias='d'):string{
  const outstanding=`(${alias}.reviewed_at IS NULL OR (${alias}.reviewed_at AT TIME ZONE 'Europe/Berlin')::date<${alias}.review_on)`;
  const criticallyExpired=`(${alias}.valid_until-${dmsTodaySql})<0`;
  const overdue=`${alias}.review_on IS NOT NULL AND ${outstanding} AND ${alias}.review_on<${dmsTodaySql}`;
  const dueSoon=`${alias}.review_on IS NOT NULL AND ${outstanding} AND ${alias}.review_on>=${dmsTodaySql} AND ${alias}.review_on<=${dmsTodaySql}+30`;
  const missing=`${alias}.responsible_employee_id IS NULL OR ${alias}.document_type IS NULL OR btrim(${alias}.document_type)=''
    OR ${alias}.document_number IS NULL OR btrim(${alias}.document_number)=''
    OR ${alias}.valid_from IS NULL OR ${alias}.valid_until IS NULL OR ${alias}.review_on IS NULL`;
  return `(CASE
    WHEN NOT EXISTS (SELECT 1 FROM dms_versions qv WHERE qv.tenant_id=${alias}.tenant_id AND qv.document_id=${alias}.id AND qv.lifecycle_state='available') THEN 'kritisch'
    WHEN ${alias}.approval_status='approved' AND (${criticallyExpired} OR ${overdue}) THEN 'kritisch'
    WHEN ${alias}.document_status='deleted' OR ${alias}.approval_status IN ('rejected','archived','draft','pending_approval') THEN 'handlungsbedarf'
    WHEN ${alias}.valid_until IS NOT NULL AND ${alias}.valid_until>=${dmsTodaySql} AND ${alias}.valid_until<=${dmsTodaySql}+7 THEN 'handlungsbedarf'
    WHEN ${dueSoon} THEN 'handlungsbedarf'
    WHEN ${alias}.next_action IS NOT NULL AND btrim(${alias}.next_action)<>'' THEN 'handlungsbedarf'
    WHEN ${missing} THEN 'kleine_unvollstaendigkeit'
    ELSE 'vollstaendig' END)`;
}

/** Kennzahlen und Filteroptionen werden in einer einzigen SQL-Aggregation über
 *  den autorisierten Gesamtbestand erzeugt. Ein vollständiger Dokumenten-Load
 *  ist dafür nicht nötig. Die JavaScript-Funktion bleibt ausschließlich als
 *  Fallback für gemockte SQL-Tests erhalten. */
async function loadDmsAggregates(conditions:string[],bindings:unknown[],loadBase:()=>Promise<Array<Record<string,unknown>>>){
  // Filteroptionen werden direkt über dms_documents (Alias d) berechnet, damit
  // ORDER BY + LIMIT die bestehenden Indizes nutzen und die Auswahl bei großen
  // Beständen nicht alle 50.000 Dokumente sortieren muss.
  const directConditions=conditions.join(' AND ').replace(/\ba\./g,'d.');
  const row=(await query(`WITH authorized AS (
      SELECT * FROM dms_documents a WHERE ${conditions.join(' AND ')}
    ), counted AS MATERIALIZED (
      -- Die neuste Fassung wird pro Dokument über den Fassungsindex gelesen.
      -- Ein JOIN gegen eine DISTINCT-ON-Menge wurde bei reltuples=-1 als
      -- Nested Loop mit 50.000 Wiederholungen der inneren Menge geplant.
      SELECT a.*,(SELECT v.lifecycle_state FROM dms_versions v
        WHERE v.tenant_id=a.tenant_id AND v.document_id=a.id
        ORDER BY v.version_no DESC LIMIT 1) latest_state,
        (a.valid_until-${dmsTodaySql}) days_until,
        CASE
          WHEN a.approval_status='pending_approval' THEN 'pending'
          WHEN a.review_on IS NOT NULL AND (a.reviewed_at IS NULL OR (a.reviewed_at AT TIME ZONE 'Europe/Berlin')::date<a.review_on)
            AND a.review_on<${dmsTodaySql} THEN 'overdue'
          WHEN a.review_on IS NOT NULL AND (a.reviewed_at IS NULL OR (a.reviewed_at AT TIME ZONE 'Europe/Berlin')::date<a.review_on)
            AND a.review_on<=${dmsTodaySql}+30 THEN 'due_soon'
          ELSE 'none'
        END computed_review
      FROM authorized a
    )
    SELECT json_build_object(
      'total',count(*)::integer,
      'approved',count(*) FILTER (WHERE a.approval_status='approved')::integer,
      'draft',count(*) FILTER (WHERE a.approval_status='draft')::integer,
      'pending_approval',count(*) FILTER (WHERE a.approval_status='pending_approval')::integer,
      'returned',count(*) FILTER (WHERE a.approval_status='rejected')::integer,
      'archived',count(*) FILTER (WHERE a.approval_status='archived')::integer,
      'expired',count(*) FILTER (WHERE days_until<0)::integer,
      'expiring_30d',count(*) FILTER (WHERE days_until>=0 AND days_until<=30)::integer,
      'missing_file',count(*) FILTER (WHERE latest_state IS DISTINCT FROM 'available')::integer,
      'scan_pending',count(*) FILTER (WHERE latest_state='scanning')::integer,
      'scan_error',count(*) FILTER (WHERE latest_state='rejected')::integer,
      'quarantined',count(*) FILTER (WHERE latest_state='quarantined')::integer,
      'review_due',count(*) FILTER (WHERE computed_review IN ('overdue','due_soon'))::integer,
      'review_overdue',count(*) FILTER (WHERE computed_review='overdue')::integer,
      'frist_today',count(*) FILTER (WHERE days_until=0)::integer,
      'frist_7d',count(*) FILTER (WHERE days_until>=0 AND days_until<=7)::integer,
      'frist_30d',count(*) FILTER (WHERE days_until>=8 AND days_until<=30)::integer,
      'frist_60d',count(*) FILTER (WHERE days_until>=0 AND days_until<=60)::integer,
      'frist_overdue',count(*) FILTER (WHERE computed_review='overdue')::integer,
      'frist_expired',count(*) FILTER (WHERE days_until<0)::integer,
      'frist_not_yet_valid',count(*) FILTER (WHERE a.valid_from>${dmsTodaySql})::integer,
      'frist_unlimited',count(*) FILTER (WHERE a.valid_from IS NOT NULL AND a.valid_until IS NULL)::integer,
      'frist_no_validity',count(*) FILTER (WHERE a.valid_from IS NULL AND a.valid_until IS NULL)::integer,
      'review_pending',count(*) FILTER (WHERE computed_review='pending')::integer,
      'review_due_soon',count(*) FILTER (WHERE computed_review='due_soon')::integer,
      'review_none',count(*) FILTER (WHERE computed_review='none')::integer,
      'responsibility_missing',count(*) FILTER (WHERE a.responsible_employee_id IS NULL)::integer
    ) stats,
    json_build_object(
      -- Erst die autorisierten Dokumente auf ihre Fremdschlüssel reduzieren,
      -- dann die Stammdaten joinen. Ein direkter Join oder ein korreliertes
      -- EXISTS würde bei reltuples=-1 einen Nested Loop über 50.000 Dokumente
      -- pro Stammdatensatz erzeugen (rund 190 s im Kaltstart-Test).
      'sites',COALESCE((SELECT jsonb_agg(json_build_object('id',x.id,'name',x.name)::jsonb) FROM (
        SELECT s.id,s.name FROM (
          SELECT DISTINCT d.site_id AS id FROM dms_documents d
          WHERE ${directConditions} AND d.site_id IS NOT NULL
        ) ids JOIN sites s ON s.tenant_id=$1 AND s.id=ids.id
        WHERE s.name IS NOT NULL ORDER BY s.name LIMIT 200) x),'[]'::jsonb),
      'customers',COALESCE((SELECT jsonb_agg(json_build_object('id',x.id,'name',x.name)::jsonb) FROM (
        SELECT c.id,c.name FROM (
          SELECT DISTINCT d.customer_id AS id FROM dms_documents d
          WHERE ${directConditions} AND d.customer_id IS NOT NULL
        ) ids JOIN customers c ON c.tenant_id=$1 AND c.id=ids.id
        WHERE c.name IS NOT NULL ORDER BY c.name LIMIT 200) x),'[]'::jsonb),
      'employees',COALESCE((SELECT jsonb_agg(json_build_object('id',x.id,'name',x.name)::jsonb) FROM (
        SELECT e.id,e.name FROM (
          SELECT DISTINCT d.employee_id AS id FROM dms_documents d
          WHERE ${directConditions} AND d.employee_id IS NOT NULL
        ) ids JOIN employees e ON e.tenant_id=$1 AND e.id=ids.id
        WHERE e.name IS NOT NULL ORDER BY e.name LIMIT 200) x),'[]'::jsonb),
      'responsible_employees',COALESCE((SELECT jsonb_agg(json_build_object('id',x.id,'name',x.name)::jsonb) FROM (
        SELECT e.id,e.name FROM (
          SELECT DISTINCT d.responsible_employee_id AS id FROM dms_documents d
          WHERE ${directConditions} AND d.responsible_employee_id IS NOT NULL
        ) ids JOIN employees e ON e.tenant_id=$1 AND e.id=ids.id
        WHERE e.name IS NOT NULL ORDER BY e.name LIMIT 200) x),'[]'::jsonb),
      'locations',COALESCE((SELECT jsonb_agg(json_build_object('id',x.id,'name',x.name)::jsonb) FROM (
        SELECT l.id,l.name FROM (
          SELECT DISTINCT d.location_id AS id FROM dms_documents d
          WHERE ${directConditions} AND d.location_id IS NOT NULL
        ) ids JOIN object_locations l ON l.tenant_id=$1 AND l.id=ids.id
        WHERE l.name IS NOT NULL ORDER BY l.name LIMIT 200) x),'[]'::jsonb),
      'devices',COALESCE((SELECT jsonb_agg(json_build_object('id',x.id,'name',x.name)::jsonb) FROM (
        SELECT dev.id,dev.name FROM (
          SELECT DISTINCT d.device_id AS id FROM dms_documents d
          WHERE ${directConditions} AND d.device_id IS NOT NULL
        ) ids JOIN devices dev ON dev.tenant_id=$1 AND dev.id=ids.id
        WHERE dev.name IS NOT NULL ORDER BY dev.name LIMIT 200) x),'[]'::jsonb),
      'nfc_devices',COALESCE((SELECT jsonb_agg(json_build_object('id',x.id,'name',x.name)::jsonb) FROM (
        SELECT n.id,n.identifier AS name FROM (
          SELECT DISTINCT d.nfc_device_id AS id FROM dms_documents d
          WHERE ${directConditions} AND d.nfc_device_id IS NOT NULL
        ) ids JOIN nfc_devices n ON n.tenant_id=$1 AND n.id=ids.id
        WHERE n.identifier IS NOT NULL ORDER BY n.identifier LIMIT 200) x),'[]'::jsonb),
      'employee_categories',COALESCE((SELECT json_agg(x.employee_document_category) FROM (
        SELECT DISTINCT d.employee_document_category FROM dms_documents d
        WHERE ${directConditions} AND d.employee_document_category IS NOT NULL
        ORDER BY d.employee_document_category LIMIT 200) x),'[]'::json),
      'customer_categories',COALESCE((SELECT json_agg(x.customer_document_category) FROM (
        SELECT DISTINCT d.customer_document_category FROM dms_documents d
        WHERE ${directConditions} AND d.customer_document_category IS NOT NULL
        ORDER BY d.customer_document_category LIMIT 200) x),'[]'::json),
      'types',COALESCE((SELECT json_agg(x.document_type) FROM (
        SELECT DISTINCT d.document_type FROM dms_documents d
        WHERE ${directConditions} AND d.document_type IS NOT NULL
        ORDER BY d.document_type LIMIT 200) x),'[]'::json),
      'document_numbers',COALESCE((SELECT json_agg(x.document_number) FROM (
        SELECT DISTINCT d.document_number FROM dms_documents d
        WHERE ${directConditions} AND d.document_number IS NOT NULL
        ORDER BY d.document_number LIMIT 200) x),'[]'::json)
    ) filter_options
    FROM counted a`,bindings)).rows[0] as {stats?:string|Record<string,number>;filter_options?:string|Record<string,unknown>}|undefined;
  if(!row?.stats){const base=await loadBase();return {stats:dmsStats(base),filter_options:dmsFilterOptions(base),base,fromSql:false};}
  const parse=<T,>(value:unknown,fallback:T):T=>typeof value==='string'?JSON.parse(value) as T:(value as T)??fallback;
  return {
    stats:parse<Record<string,number>>(row.stats,{}),
    filter_options:parse<Record<string,unknown>>(row.filter_options,{}),
    base:[],fromSql:true,
  };
}

/** Einzige, autorisierte Dokumentabfrage für Liste, Kennzahlen, Freigaben und
 *  Exporte. Filter werden in SQL angewendet; die Seite wird mit LIMIT/OFFSET
 *  in der Datenbank begrenzt. JavaScript-Filter bleiben als zweite, synchrone
 *  Absicherung erhalten, damit keine Testsuite eine halb angewendete Filterung
 *  sehen kann. */
export async function loadDmsDocuments(req:Request,rawQuery:unknown,options:DmsLoadOptions={}){
  const parsed=dmsListQuery.safeParse(rawQuery);
  if(!parsed.success)throw Object.assign(new Error('Ungültige Dokumentfilter'),{status:400,expose:true});
  const filters=parsed.data;
  const user=req.user!;
  const scope=effectivePermissionScope(
    normalizePermissionGrants(user.permissionGrants,user.permissions),
    'dms:read',{role:user.role,isSystemAdmin:user.isSystemAdmin===true},
  );
  const baseValues:unknown[]=[user.tenantId];
  const baseWhere=['d.tenant_id=$1'];
  const baseParam=(value:unknown)=>{baseValues.push(value);return `$${baseValues.length}`;};
  if(scope==='site')baseWhere.push(`d.site_id = ANY(${baseParam(user.siteIds??[])}::uuid[])`);
  if(!customerDocumentPermission(req,'customer_documents:read'))baseWhere.push('d.customer_id IS NULL');
  if(!(filters.include_deleted===true&&hasTenantOrSystem(req,'dms:delete')))baseWhere.push("d.document_status='active'");

  const values=[...baseValues];
  const where=[...baseWhere];
  const param=(value:unknown)=>{values.push(value);return `$${values.length}`;};
  if(filters.document_id)where.push(`d.id=${param(filters.document_id)}`);
  for(const [key,column] of [
    ['site_id','site_id'],['location_id','location_id'],['customer_id','customer_id'],['employee_id','employee_id'],
    ['responsible_employee_id','responsible_employee_id'],['device_id','device_id'],['nfc_device_id','nfc_device_id'],
    ['employee_document_category','employee_document_category'],['customer_document_category','customer_document_category'],
  ] as const){
    const value=filters[key];
    if(value)where.push(`d.${column}=${param(value)}`);
  }
  if(filters.document_type)where.push(`d.document_type=${param(filters.document_type)}`);
  if(filters.document_number)where.push(`d.document_number=${param(filters.document_number)}`);
  if(filters.approval_status)where.push(`d.approval_status=${param(filters.approval_status)}`);
  if(filters.escalation_status)where.push(`d.escalation_status=${param(filters.escalation_status)}`);
  if(filters.quality)where.push(`${dmsQualitySql('d')}=${param(filters.quality)}`);
  if(filters.scan_status){
    if(filters.scan_status==='missing')where.push('NOT EXISTS (SELECT 1 FROM dms_versions sv WHERE sv.tenant_id=d.tenant_id AND sv.document_id=d.id)');
    else where.push(`(SELECT sv.lifecycle_state FROM dms_versions sv WHERE sv.tenant_id=d.tenant_id AND sv.document_id=d.id ORDER BY sv.version_no DESC LIMIT 1)=${param(filters.scan_status)}`);
  }
  // Kalendertage sind Berliner Tage: die feste +02:00-Verschiebung würde im
  // Winter boundaries um eine Stunde verrücken und Sommer/Winter vermischen.
  if(filters.created_from)where.push(`(d.created_at AT TIME ZONE 'Europe/Berlin')::date >= ${param(filters.created_from)}::date`);
  if(filters.created_to)where.push(`(d.created_at AT TIME ZONE 'Europe/Berlin')::date < ${param(filters.created_to)}::date + 1`);
  if(filters.expiry_from)where.push(`d.valid_until>=${param(filters.expiry_from)}`);
  if(filters.expiry_to)where.push(`d.valid_until<=${param(filters.expiry_to)}`);
  if(filters.validity){
    switch(filters.validity){
      case 'valid':where.push(`(d.valid_from IS NULL OR d.valid_from<=${dmsTodaySql}) AND (d.valid_until IS NULL OR d.valid_until>=${dmsTodaySql})`);break;
      case 'expiring':where.push(`d.valid_until>=${dmsTodaySql} AND d.valid_until<=${dmsTodaySql}+30`);break;
      case 'expired':where.push(`d.valid_until<${dmsTodaySql}`);break;
      case 'not_yet_valid':where.push(`d.valid_from>${dmsTodaySql}`);break;
      case 'undefined':where.push('d.valid_from IS NULL AND d.valid_until IS NULL');break;
    }
  }
  if(filters.review_status){
    const outstanding=`(d.reviewed_at IS NULL OR (d.reviewed_at AT TIME ZONE 'Europe/Berlin')::date < d.review_on)`;
    switch(filters.review_status){
      // "due" means overdue or due_soon (see matchesReview). Pending approvals
      // are a separate status and must not inflate the count or leave empty pages.
      case 'due':where.push(`(d.review_on IS NOT NULL AND ${outstanding} AND d.review_on<=${dmsTodaySql}+30)`);break;
      case 'overdue':where.push(`(d.review_on<${dmsTodaySql} AND ${outstanding})`);break;
      case 'due_soon':where.push(`(d.review_on>=${dmsTodaySql} AND d.review_on<=${dmsTodaySql}+30 AND ${outstanding})`);break;
      case 'pending':where.push("d.approval_status='pending_approval'");break;
      case 'none':where.push(`(d.approval_status<>'pending_approval' AND (d.review_on IS NULL OR (d.reviewed_at AT TIME ZONE 'Europe/Berlin')::date >= d.review_on))`);break;
    }
  }
  if(filters.deadline){
    switch(filters.deadline){
      case 'today':where.push(`d.valid_until=${dmsTodaySql}`);break;
      case 'within_7d':where.push(`d.valid_until>=${dmsTodaySql} AND d.valid_until<=${dmsTodaySql}+7`);break;
      case 'within_30d':where.push(`d.valid_until>=${dmsTodaySql}+8 AND d.valid_until<=${dmsTodaySql}+30`);break;
      case 'within_60d':where.push(`d.valid_until>=${dmsTodaySql} AND d.valid_until<=${dmsTodaySql}+60`);break;
      case 'overdue':where.push(`(d.review_on<${dmsTodaySql} AND (d.reviewed_at IS NULL OR (d.reviewed_at AT TIME ZONE 'Europe/Berlin')::date < d.review_on))`);break;
      case 'expired':where.push(`d.valid_until<${dmsTodaySql}`);break;
      case 'not_yet_valid':where.push(`d.valid_from>${dmsTodaySql}`);break;
      case 'unlimited':where.push('d.valid_from IS NOT NULL AND d.valid_until IS NULL');break;
      case 'no_validity':where.push('d.valid_from IS NULL AND d.valid_until IS NULL');break;
      case 'review_pending':where.push(`(d.approval_status='pending_approval' OR (d.review_on IS NOT NULL AND (d.reviewed_at IS NULL OR (d.reviewed_at AT TIME ZONE 'Europe/Berlin')::date < d.review_on)))`);break;
      case 'no_responsible':where.push('d.responsible_employee_id IS NULL');break;
    }
  }
  if(filters.q){
    const needle=`%${filters.q}%`;
    const p=param(needle);
    // Die Suche über Fassungen und Stammdaten wird als Menge von Treffer-IDs
    // berechnet. Korrelierte Unterabfragen pro Dokument würden bei 50.000
    // Akten 50.000 Index-/Seq-Scans erzeugen; die UNION nutzt dagegen die
    // vorhandenen Fremdschlüsselindizes und die Trigram-Indizes der Akte.
    const scoped=`$1 AND d.document_status='active'`;
    where.push(`d.id IN (
      SELECT d.id FROM dms_documents d WHERE d.tenant_id=${scoped}
        AND (d.title ILIKE ${p} OR COALESCE(d.document_number,'') ILIKE ${p}
          OR COALESCE(d.description,'') ILIKE ${p} OR COALESCE(d.document_type,'') ILIKE ${p}
          OR COALESCE(d.employee_document_category,'') ILIKE ${p}
          OR COALESCE(d.customer_document_category,'') ILIKE ${p})
      UNION SELECT d.id FROM dms_documents d
        JOIN dms_versions v ON v.tenant_id=d.tenant_id AND v.document_id=d.id
        WHERE d.tenant_id=${scoped}
          AND (v.content_type ILIKE ${p} OR COALESCE(v.original_filename,'') ILIKE ${p})
      UNION SELECT d.id FROM dms_documents d
        JOIN sites s ON s.tenant_id=d.tenant_id AND s.id=d.site_id
        WHERE d.tenant_id=${scoped} AND s.name ILIKE ${p}
      UNION SELECT d.id FROM dms_documents d
        JOIN customers c ON c.tenant_id=d.tenant_id AND c.id=d.customer_id
        WHERE d.tenant_id=${scoped} AND c.name ILIKE ${p}
      UNION SELECT d.id FROM dms_documents d
        JOIN employees e ON e.tenant_id=d.tenant_id AND e.id=d.employee_id
        WHERE d.tenant_id=${scoped} AND e.name ILIKE ${p}
      UNION SELECT d.id FROM dms_documents d
        JOIN employees e ON e.tenant_id=d.tenant_id AND e.id=d.responsible_employee_id
        WHERE d.tenant_id=${scoped} AND e.name ILIKE ${p}
      UNION SELECT d.id FROM dms_documents d
        JOIN object_locations l ON l.tenant_id=d.tenant_id AND l.id=d.location_id
        WHERE d.tenant_id=${scoped} AND l.name ILIKE ${p}
      UNION SELECT d.id FROM dms_documents d
        JOIN devices dev ON dev.tenant_id=d.tenant_id AND dev.id=d.device_id
        WHERE d.tenant_id=${scoped} AND dev.name ILIKE ${p}
      UNION SELECT d.id FROM dms_documents d
        JOIN nfc_devices n ON n.tenant_id=d.tenant_id AND n.id=d.nfc_device_id
        WHERE d.tenant_id=${scoped} AND n.identifier ILIKE ${p}
    )`);
  }

  const sortColumn={
    created_at:'d.created_at',updated_at:'d.updated_at',title:'d.title',
    document_number:'d.document_number',valid_until:'d.valid_until',review_on:'d.review_on',
  }[filters.sort??'created_at'];
  const direction=filters.order==='asc'?'ASC':'DESC';
  const page=filters.page??1;
  const pageSize=filters.page_size??25;
  const select=async(conditions:string[],bindings:unknown[],limit?:number,offset?:number):Promise<Array<Record<string,unknown>>>=>{
    const sqlBindings=[...bindings];
    let pagination='';
    let limitGuard='';
    if(limit!==undefined){
      const limitParam=`$${sqlBindings.length+1}`;
      const offsetParam=`$${sqlBindings.length+2}`;
      sqlBindings.push(limit,offset??0);
      // Der Export-Cap ist eine harte, geprüfte Konstante und steht deshalb
      // literal in der SQL. Der Parameter bleibt als Guard gebunden, damit die
      // Bindings für bestehende Aufrufer stabil bleiben.
      const literalLimit=Number.isSafeInteger(limit)&&limit>0&&limit<=100000?String(limit):null;
      const limitSql=literalLimit??limitParam;
      if(literalLimit)limitGuard=`${limitParam}::integer > 0 AND `;
      pagination=` LIMIT ${limitSql} OFFSET ${offsetParam}`;
    }
    // Fassungen werden als skalare Unterabfrage geladen. Damit bleibt eine
    // Akte genau eine Zeile und der sortierte Seitenindex kann ORDER BY ohne
    // GroupAggregate bedienen (messbar ab 10.000 Dokumenten). Bei Pagination
    // wird die Seite zuerst als ID-Menge begrenzt; die teuren Unterabfragen
    // laufen dann nur für die tatsächlich gelieferten Zeilen, nicht für alle
    // übersprungenen Datensätze eines tiefen OFFSET.
    const pageCte=limit!==undefined
      ? `WITH page AS MATERIALIZED (SELECT d.id FROM dms_documents d WHERE ${limitGuard}${conditions.join(' AND ')} ORDER BY ${sortColumn} ${direction} NULLS LAST, d.id DESC${pagination}) `
      : '';
    const fromSql=limit!==undefined?'FROM page p JOIN dms_documents d ON d.id=p.id':'FROM dms_documents d';
    const whereSql=limit!==undefined?'':`WHERE ${conditions.join(' AND ')}`;
    const rows=(await query(`/* dms:documents-select */ ${pageCte}SELECT d.*,
      COALESCE((SELECT json_agg(json_build_object(
        'id',v.id,'version_no',v.version_no,'size_bytes',v.size_bytes,'content_type',v.content_type,
        'sha256',v.sha256,'lifecycle_state',v.lifecycle_state,'rejection_reason',v.rejection_reason,
        'created_at',v.created_at,'scanned_at',v.scanned_at,'uploaded_by',v.uploaded_by,
        'original_filename',v.original_filename,
        'retention_until',v.retention_until,'deleted_at',v.deleted_at
      ) ORDER BY v.version_no DESC) FROM dms_versions v
        WHERE v.tenant_id=d.tenant_id AND v.document_id=d.id),'[]') versions,
      (SELECT s.name FROM sites s WHERE s.tenant_id=d.tenant_id AND s.id=d.site_id) site_name,
      (SELECT c.name FROM customers c WHERE c.tenant_id=d.tenant_id AND c.id=d.customer_id) customer_name,
      (SELECT e.name FROM employees e WHERE e.tenant_id=d.tenant_id AND e.id=d.employee_id) employee_name,
      (SELECT e.name FROM employees e WHERE e.tenant_id=d.tenant_id AND e.id=d.responsible_employee_id) responsible_employee_name,
      (SELECT dep.name FROM employees dep WHERE dep.tenant_id=d.tenant_id AND dep.id=d.deputy_employee_id) deputy_employee_name,
      (SELECT l.name FROM object_locations l WHERE l.tenant_id=d.tenant_id AND l.id=d.location_id) location_name,
      (SELECT dev.name FROM devices dev WHERE dev.tenant_id=d.tenant_id AND dev.id=d.device_id) device_name,
      (SELECT n.identifier FROM nfc_devices n WHERE n.tenant_id=d.tenant_id AND n.id=d.nfc_device_id) nfc_device_name,
      (SELECT appr.email FROM users appr WHERE appr.id=d.approved_by) approved_by_email,
      (SELECT sub.email FROM users sub WHERE sub.id=d.submitted_by) submitted_by_email,
      (SELECT ver.version_no FROM dms_versions ver WHERE ver.tenant_id=d.tenant_id AND ver.id=d.approved_version_id) approved_version_no,
      (SELECT e.email FROM users e WHERE e.id=d.created_by) created_by_email
      ${fromSql}
      ${whereSql}
      ORDER BY ${sortColumn} ${direction} NULLS LAST, d.id DESC`,sqlBindings)).rows;
    return rows.map((row:Record<string,unknown>)=>{
      const versions=(row.versions as Array<Record<string,unknown>>)??[];
      const classified=classifyDocument(row);
      const quality=classifyDmsQuality(row,classified);
      return {...row,...classified,current_version:versions[0]??null,scan_status:versions[0]?.lifecycle_state??'missing',
        quality_status:quality,quality_label:dmsQualityLabels[quality]};
    });
  };
  const effectiveLimit=options.limit??(options.paginate?pageSize:options.single?1:undefined);
  const effectiveOffset=options.paginate?(page-1)*pageSize:0;
  let base:Array<Record<string,unknown>>=[];
  const aggregates=options.aggregates
    ? await loadDmsAggregates(
      // Die Autorisierungsbedingungen sind für die Hauptabfrage mit Alias d
      // formuliert; die single-query Aggregation nutzt aus Performancegründen
      // Alias a. Es werden nur generierte Spaltennamen umgeschrieben, keine
      // Benutzerwerte (diese laufen ausschließlich über Parameter).
      baseWhere.map(condition=>condition.replace(/\bd\./g,'a.')),baseValues,
      async()=>select(baseWhere,baseValues))
    : null;
  if(aggregates)base=aggregates.base;
  else if(!options.single&&effectiveLimit===undefined)base=await select(baseWhere,baseValues);
  let total=0;
  if((options.paginate||options.limit!==undefined)&&!options.single){
    const counted=(await query(`SELECT count(*)::integer AS total FROM dms_documents d WHERE ${where.join(' AND ')}`,values)).rows[0] as {total?:number}|undefined;
    total=typeof counted?.total==='number'?counted.total:0;
  }
  const selected=await select(where,values,effectiveLimit,effectiveLimit!==undefined?effectiveOffset:undefined);
  const reviewed=filters.review_status?selected.filter(row=>matchesReview(row,filters.review_status!)):selected;
  const byValidity=filters.validity?reviewed.filter(row=>matchesValidity(row,filters.validity!)):reviewed;
  let filtered=filters.deadline?byValidity.filter(row=>matchesDeadline(row,filters.deadline!)):byValidity;
  // Zweite Absicherung für gemockte Abfragen: in der echten Datenbank wirken
  // diese Filter bereits in WHERE und damit vor LIMIT.
  if(filters.quality)filtered=filtered.filter(row=>row.quality_status===filters.quality);
  if(filters.escalation_status)filtered=filtered.filter(row=>row.escalation_status===filters.escalation_status);
  if(!total)total=filtered.length;
  let ids=base.map(row=>String(row.id));
  if(options.ids&&aggregates?.fromSql){
    ids=(await query<{id:string}>(`SELECT d.id::text AS id FROM dms_documents d WHERE ${baseWhere.join(' AND ')}`,baseValues)).rows
      .map(row=>String(row.id));
  }else if(options.ids&&ids.length===0&&base.length===0&&effectiveLimit!==undefined){
    ids=(await query<{id:string}>(`SELECT d.id::text AS id FROM dms_documents d WHERE ${baseWhere.join(' AND ')}`,baseValues)).rows
      .map(row=>String(row.id));
  }
  return {
    rows:filtered,filtered,base,total,page,page_size:pageSize,ids,
    pages:Math.max(1,Math.ceil(total/(effectiveLimit??pageSize))),filters,
    stats:aggregates?.stats??dmsStats(base),
    filter_options:aggregates?.filter_options??dmsFilterOptions(base),
  };
}

function dmsStats(rows:Array<Record<string,unknown>>){
  const counts=documentStatusCounts(rows);
  const by=(key:string,value:unknown)=>rows.filter(row=>row[key]===value).length;
  const days=(row:Record<string,unknown>)=>typeof row.days_until_expiry==='number'?row.days_until_expiry:null;
  return {
    total:rows.length,
    approved:by('approval_status','approved'),
    draft:by('approval_status','draft'),
    pending_approval:by('approval_status','pending_approval'),
    returned:by('approval_status','rejected'),
    archived:by('approval_status','archived'),
    expired:counts.abgelaufen,
    expiring_30d:rows.filter(row=>{const d=days(row);return d!==null&&d>=0&&d<=30;}).length,
    missing_file:rows.filter(row=>row.has_available_version!==true).length,
    scan_pending:rows.filter(row=>row.scan_status==='scanning').length,
    scan_error:rows.filter(row=>row.scan_status==='rejected').length,
    quarantined:rows.filter(row=>row.scan_status==='quarantined').length,
    review_due:rows.filter(row=>row.review_state==='overdue'||row.review_state==='due_soon').length,
    review_overdue:by('review_state','overdue'),
    // Fristenübersicht der Gültigkeit: exakt einBucket pro Dokument.
    frist_today:rows.filter(row=>days(row)===0).length,
    frist_7d:rows.filter(row=>{const d=days(row);return d!==null&&d>=0&&d<=7;}).length,
    frist_30d:rows.filter(row=>{const d=days(row);return d!==null&&d>=8&&d<=30;}).length,
    frist_overdue:by('review_state','overdue'),
    frist_expired:rows.filter(row=>{const d=days(row);return d!==null&&d<0;}).length,
    frist_not_yet_valid:rows.filter(row=>row.computed_status==='noch_nicht_gueltig').length,
    frist_unlimited:rows.filter(row=>row.valid_from!=null&&row.valid_until==null).length,
    frist_no_validity:rows.filter(row=>row.valid_from==null&&row.valid_until==null).length,
    review_pending:by('review_state','pending'),
    review_due_soon:by('review_state','due_soon'),
    review_none:by('review_state','none'),
    responsibility_missing:rows.filter(row=>row.responsible_employee_id==null).length,
  };
}

function dmsFilterOptions(rows:Array<Record<string,unknown>>){
  const unique=(key:string)=>Array.from(new Set(rows.map(row=>row[key]).filter((item):item is string=>typeof item==='string'&&item.length>0))).sort((a,b)=>a.localeCompare(b,'de-DE'));
  const named=(idKey:string,nameKey:string)=>{
    const seen=new Map<string,{id:string;name:string}>();
    for(const row of rows){
      const id=row[idKey];const name=row[nameKey];
      if(typeof id==='string'&&typeof name==='string'&&name.length>0&&!seen.has(id))seen.set(id,{id,name});
    }
    return Array.from(seen.values()).sort((a,b)=>a.name.localeCompare(b.name,'de-DE'));
  };
  return {
    sites:named('site_id','site_name'),customers:named('customer_id','customer_name'),
    employees:named('employee_id','employee_name'),responsible_employees:named('responsible_employee_id','responsible_employee_name'),
    locations:named('location_id','location_name'),devices:named('device_id','device_name'),
    nfc_devices:named('nfc_device_id','nfc_device_name'),
    employee_categories:unique('employee_document_category'),customer_categories:unique('customer_document_category'),
    types:unique('document_type'),document_numbers:unique('document_number'),
  };
}

export async function dmsDocumentForAction(req:Request,documentId:string,permission:'dms:read'|'dms:write'|'dms:delete'){
  const document=(await query('SELECT * FROM dms_documents WHERE tenant_id=$1 AND id=$2',[req.user!.tenantId,documentId])).rows[0];
  if(!document)throw Object.assign(new Error('Dokument nicht gefunden'),{status:404,expose:true});
  if(document.document_status!=='active')throw Object.assign(new Error('Dokument ist gelöscht'),{status:409,expose:true});
  siteAccess(req,document.site_id??null,permission==='dms:delete'?'dms:write':permission);
  if(document.customer_id&&!customerDocumentPermission(req,permission==='dms:read'?'customer_documents:read':'customer_documents:write')){
    throw Object.assign(new Error('Unzureichende Berechtigungen für Kundendokumente'),{status:403,expose:true});
  }
  return document;
}

export const dmsRouter=Router();
dmsRouter.use((req,res,next)=>/^\/dms/.test(req.path)?requireAuth(req,res,()=>['POST','PATCH','PUT','DELETE'].includes(req.method)?requireCsrf(req,res,next):next()):next());
// Gezielte DMS-Limits liegen nach Authentifizierung/CSRF und zählen pro
// Benutzer. Die globale API-Grenze wird davon nicht verändert.
dmsRouter.use((req,res,next)=>{
  if(/^\/dms/.test(req.path)&&['POST','PATCH','PUT','DELETE'].includes(req.method))return dmsMutationRateLimit(req,res,next);
  next();
});

dmsRouter.get('/dms/documents',requirePermission('dms:read',{allowedScopes:['tenant','site','system']}),async(req,res,next)=>{
  try{
    const result=await loadDmsDocuments(req,req.query);
    // Bestehende Aufrufer erhalten weiterhin ein Array; neue Filter und
    // abgeleitete Statusfelder sind additiv.
    res.json(result.rows);
  }catch(error){next(error);}
});

dmsRouter.get('/dms/documents/query',requirePermission('dms:read',{allowedScopes:['tenant','site','system']}),async(req,res,next)=>{
  try{
    const result=await loadDmsDocuments(req,req.query,{paginate:true,aggregates:true});
    res.json({
      rows:result.rows,total:result.total,page:result.page,pages:result.pages,page_size:result.page_size,
      // Kennzahlen und Filteroptionen bleiben unabhängig von der aktuellen
      // Tabellenauswahl: ein Klick darf die eigene Zahl nicht verändern.
      stats:result.stats,filter_options:result.filter_options,filters:result.filters,
    });
  }catch(error){next(error);}
});

/** Direkter, autorisierter Abruf einer Dokumentenakte – unabhängig von
 *  Pagination und aktiven Suchfiltern der Übersicht. */
dmsRouter.get('/dms/documents/export',dmsExportRateLimit,requirePermission('dms:read',{allowedScopes:['tenant','site','system']}),async(req,res,next)=>{
  try{
    const {format,...query}=req.query as Record<string,unknown>;
    const parsedFormat=z.enum(['csv','pdf','xlsx']).safeParse(format);
    if(!parsedFormat.success)throw Object.assign(new Error('Ungültiges Exportformat'),{status:400,expose:true});
    const exportLimit=5000;
    // Der Cap gehört in die Abfrage: ohne Limit würden alle Treffer in den
    // Speicher geladen und erst danach gekürzt.
    const result=await loadDmsDocuments(req,query,{limit:exportLimit});
    const rows:ReportingRow[]=result.filtered.map(row=>{
      const version=(row.current_version??null) as Record<string,unknown>|null;
      return {
        id:String(row.id),
        label:`${row.title}${row.document_number?` (${row.document_number})`:''}`,
        status:`${String(row.status_label??'')} · ${String(row.approval_status??'')}`.trim(),
        occurred_at:String(row.created_at),site_id:(row.site_id as string|null)??null,
        customer_id:(row.customer_id as string|null)??null,employee_id:(row.employee_id as string|null)??null,
        site_name:(row.site_name as string|null)??null,customer_name:(row.customer_name as string|null)??null,
        employee_name:(row.employee_name as string|null)??null,
        details:{
          Dokumentart:row.document_type??'—',Dokumentnummer:row.document_number??'—',
          Pruefstatus:row.review_state??'—',Scanstatus:row.scan_status??'—',
          Freigabe:row.approval_status??'—',Datei:version?.original_filename??'—',
          'SHA-256':version?.sha256??'—',GueltigBis:row.valid_until??'—',
          AufbewahrungBis:version?.retention_until??'—',Beschreibung:row.description??'—',
        },
        metric:typeof row.days_until_expiry==='number'?row.days_until_expiry:null,
        metric_label:'Tage bis Ablauf',
      };
    });
    const createdAt=new Intl.DateTimeFormat('de-DE',{timeZone:'Europe/Berlin',dateStyle:'short',timeStyle:'short'}).format(new Date());
    const filterText=Object.entries(result.filters).filter(([,value])=>value!==undefined&&value!=='').map(([key,value])=>`${key}=${value}`).join(' | ')||'keine';
    const title=`DMS-Bericht · Dokumentenbestand · ${createdAt} (Europe/Berlin)`;
    const truncated=result.total>rows.length;
    res.setHeader('cache-control','no-store');
    res.setHeader('x-report-row-count',String(rows.length));
    res.setHeader('x-report-total',String(result.total));
    res.setHeader('x-report-truncated',String(truncated));
    res.setHeader('content-disposition',`attachment; filename="dms-bericht-${new Date().toISOString().slice(0,10)}.${parsedFormat.data}"`);
    let body:Buffer|string;
    if(parsedFormat.data==='csv'){
      const csv=reportCsv(rows);
      // Titel und Filterzeile sind ebenfalls CSV-Zellen: benutzerkontrollierte
      // Filter dürfen weder Formeln noch Zeilenumbrüche einbringen.
      body=`\uFEFF${csvCell(title)}\r\n${csvCell(`Aktive Filter: ${filterText}`)}\r\n${csv.slice(1)}`;
      res.setHeader('content-type','text/csv; charset=utf-8');
    }else if(parsedFormat.data==='xlsx'){
      const table=[reportHeaders(rows),...rows.map(row=>[
        row.occurred_at,row.label,row.status,row.site_name??row.site_id??'',row.customer_name??row.customer_id??'',
        row.employee_name??row.employee_id??'',row.metric??'',row.metric_label??'',JSON.stringify(row.details),
      ])];
      body=xlsxWorkbook([[title],[`Aktive Filter: ${filterText}`],[`Datensätze: ${rows.length}${truncated?' (gekürzt)':''}`],[],...table]);
      res.setHeader('content-type','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    }else{
      const previewLimit=25;
      body=await pdfReportLines([
        title,`Aktive Filter: ${filterText}`,`Datensätze: ${rows.length} von ${result.total}${truncated?' (gekürzt)':''}`,'',
        ...rows.slice(0,previewLimit).flatMap((row,index)=>[
          `${index+1}. ${row.label} — ${row.status}`,
          `   Objekt: ${row.site_name??'—'} | Kunde: ${row.customer_name??'—'} | Mitarbeiter: ${row.employee_name??'—'}`,
          `   Prüfung: ${String(row.details.Pruefstatus)} | Ablauf in: ${row.metric??'—'} Tagen | Datei: ${String(row.details.Datei)}`,
        ]),
        ...(rows.length>previewLimit?[`Hinweis: PDF enthält die ersten ${previewLimit} Datensätze. Vollständige Daten stehen im CSV-/XLSX-Export.`]:[]),
      ]);
      res.setHeader('content-type','application/pdf');
    }
    await recordAudit(req.user!.tenantId,req.user!.id,'dms.report.exported','dms_document',rows[0]?.id??null,
      {
        format:parsedFormat.data,count:rows.length,total:result.total,truncated,filters:result.filters,
        document_id:rows[0]?.id??null,document_ids:rows.map(row=>row.id),
      });
    res.send(body);
  }catch(error){next(error);}
});

dmsRouter.get('/dms/documents/:documentId',requirePermission('dms:read',{allowedScopes:['tenant','site','system']}),async(req,res,next)=>{
  try{
    const documentId=uuid.parse(String(req.params.documentId));
    const result=await loadDmsDocuments(req,{document_id:documentId});
    const row=result.filtered[0];
    if(!row)return res.status(404).json({error:'Dokument nicht gefunden oder keine Berechtigung'});
    res.json(row);
  }catch(error){
    if(error instanceof z.ZodError)return res.status(400).json({error:'Ungültige Dokument-ID'});
    next(error);
  }
});

dmsRouter.get('/dms/overview',requirePermission('dms:read',{allowedScopes:['tenant','site','system']}),async(req,res,next)=>{
  try{
    const result=await loadDmsDocuments(req,req.query,{aggregates:true,ids:true});
    // Der Feed darf nur Ereignisse autorisierter Dokumente enthalten; sonst
    // würde eine site-scoped Rolle Details fremder Objekte sehen.
    const authorizedIds=result.ids;
    const activities=authorizedIds.length===0?[]:(await query(`SELECT a.id,a.event_type,a.created_at,a.details,a.entity_id,a.entity_type,
      u.email actor_email FROM audit_events a LEFT JOIN users u ON u.id=a.actor_user_id
      WHERE a.tenant_id=$1 AND a.event_type LIKE 'dms.%'
        AND (a.entity_id=ANY($2::uuid[]) OR a.details->>'document_id'=ANY($2::text[]))
      ORDER BY a.created_at DESC LIMIT 20`,[req.user!.tenantId,authorizedIds])).rows;
    const approvalRows=authorizedIds.length===0?[]:(await query(`SELECT d.*,
      (SELECT e.email FROM users e WHERE e.id=d.created_by) created_by_email,
      (SELECT s.name FROM sites s WHERE s.tenant_id=d.tenant_id AND s.id=d.site_id) site_name,
      (SELECT c.name FROM customers c WHERE c.tenant_id=d.tenant_id AND c.id=d.customer_id) customer_name,
      (SELECT u.email FROM users u WHERE u.id=d.submitted_by) submitted_by_email
      FROM dms_documents d WHERE d.tenant_id=$1 AND d.id=ANY($2::uuid[]) AND d.approval_status='pending_approval'
      ORDER BY d.submitted_at DESC NULLS LAST,d.created_at DESC`,[req.user!.tenantId,authorizedIds])).rows;
    res.json({
      stats:result.stats,
      filter_options:result.filter_options,
      // Freigaben kommen aus dem autorisierten Gesamtbestand, nicht aus der
      // gerade geladenen Tabellenseite.
      approvals:approvalRows.map((row:Record<string,unknown>)=>({
        id:row.id,title:row.title,document_number:row.document_number??null,document_type:row.document_type??null,
        created_by:row.created_by??null,created_by_email:row.created_by_email??null,site_name:row.site_name??null,
        customer_name:row.customer_name??null,created_at:row.created_at,
        submitted_at:row.submitted_at??row.updated_at??row.created_at,
        submitted_by_email:row.submitted_by_email??row.created_by_email??null,
        current_version:row.current_version??null,scan_status:row.scan_status??null,
      })),
      activities,
    });
  }catch(error){next(error);}
});

dmsRouter.post('/dms/documents',requirePermission('dms:write',{allowedScopes:['tenant','site','system']}),async(req,res,next)=>{
  try{
    const body=z.object({
      title:z.string().trim().min(1).max(240),
      description:z.string().max(4000).nullable().optional(),
      site_id:uuid.nullable().optional(),
      device_id:uuid.nullable().optional(),
      nfc_device_id:uuid.nullable().optional(),
      employee_id:uuid.nullable().optional(),
      customer_id:uuid.nullable().optional(),
      employee_document_category:z.enum(['contract','qualification','training','instruction','personal','other']).nullable().optional(),
      customer_document_category:z.enum(['contract','service','insurance','security_plan','correspondence','other']).nullable().optional(),
      document_number:z.string().trim().max(100).nullable().optional(),
      document_type:z.string().trim().max(160).nullable().optional(),
      responsible_employee_id:uuid.nullable().optional(),
      location_id:uuid.nullable().optional(),
      valid_from:z.string().date().nullable().optional(),
      valid_until:z.string().date().nullable().optional(),
      review_on:z.string().date().nullable().optional(),
      content_base64:z.string(),
      content_type:z.string().trim().min(1).max(160),
      file_name:z.string().trim().max(240).optional(),
      retention_until:z.string().datetime({offset:true}).nullable().optional(),
      client_mutation_id:uuid,
    }).strict().refine(value=>
      Boolean(value.customer_id)===Boolean(value.customer_document_category)
      && !(value.customer_id&&value.employee_id)
      && !(value.device_id&&value.nfc_device_id)
    ).refine(value=>!value.valid_from||!value.valid_until||value.valid_until>=value.valid_from).parse(req.body);
    let documentSiteId=body.site_id??null;
    if(body.device_id){
      const device=(await query('SELECT id,site_id FROM devices WHERE tenant_id=$1 AND id=$2 AND device_kind=\'operational\'',[req.user!.tenantId,body.device_id])).rows[0];
      if(!device)throw Object.assign(new Error('Gerät nicht gefunden'),{status:404});
      if(body.site_id&&device.site_id!==body.site_id)throw Object.assign(new Error('Objekt des Dokuments entspricht nicht dem Gerät'),{status:400});
      documentSiteId=device.site_id??null;
    }
    if(body.nfc_device_id){
      const device=(await query(`SELECT n.id,n.site_id,cp.site_id control_point_site_id FROM nfc_devices n
        LEFT JOIN control_points cp ON cp.tenant_id=n.tenant_id AND cp.id=n.control_point_id
        WHERE n.tenant_id=$1 AND n.id=$2`,[req.user!.tenantId,body.nfc_device_id])).rows[0];
      if(!device)throw Object.assign(new Error('NFC-Gerät nicht gefunden'),{status:404});
      const deviceSiteId=(device.site_id??device.control_point_site_id??null) as string|null;
      if(body.site_id&&deviceSiteId&&deviceSiteId!==body.site_id)throw Object.assign(new Error('Objekt des Dokuments entspricht nicht dem NFC-Gerät'),{status:400});
      documentSiteId=deviceSiteId??documentSiteId;
    }
    const validationError=validateDmsMetadataTarget({
      title:body.title,description:body.description,document_number:body.document_number,document_type:body.document_type,
      site_id:documentSiteId,customer_id:body.customer_id??null,customer_document_category:body.customer_document_category??null,
      employee_id:body.employee_id??null,employee_document_category:body.employee_document_category??null,
      responsible_employee_id:body.responsible_employee_id??null,location_id:body.location_id??null,
      device_id:body.device_id??null,nfc_device_id:body.nfc_device_id??null,
      valid_from:body.valid_from??null,valid_until:body.valid_until??null,review_on:body.review_on??null,
    });
    if(validationError)throw Object.assign(new Error(validationError),{status:400,expose:true});
    siteAccess(req,documentSiteId,'dms:write');
    if(body.customer_id){
      if(!customerDocumentPermission(req,'customer_documents:write'))throw Object.assign(new Error('Unzureichende Berechtigungen für Kundendokumente'),{status:403});
      const customer=(await query('SELECT id FROM customers WHERE tenant_id=$1 AND id=$2',[req.user!.tenantId,body.customer_id])).rows[0];
      if(!customer)throw Object.assign(new Error('Kunde nicht gefunden'),{status:404});
      if(documentSiteId&&!((await query(`SELECT site_id FROM customer_sites WHERE tenant_id=$1 AND customer_id=$2 AND site_id=$3
        AND relationship_status='active' AND (starts_on IS NULL OR starts_on<=CURRENT_DATE)
        AND (ends_on IS NULL OR ends_on>=CURRENT_DATE)`,[req.user!.tenantId,body.customer_id,documentSiteId])).rows[0]))throw Object.assign(new Error('Objekt des Dokuments muss zum aktiven Kunden gehören'),{status:400});
    }
    if(body.employee_id){
      const employee=(await query('SELECT id FROM employees WHERE tenant_id=$1 AND id=$2',[req.user!.tenantId,body.employee_id])).rows[0];
      if(!employee)throw Object.assign(new Error('Mitarbeiter nicht gefunden'),{status:404});
    }
    if(body.responsible_employee_id){
      const employee=(await query('SELECT id FROM employees WHERE tenant_id=$1 AND id=$2',[req.user!.tenantId,body.responsible_employee_id])).rows[0];
      if(!employee)throw Object.assign(new Error('Verantwortlicher Mitarbeiter nicht gefunden'),{status:404});
    }
    if(body.location_id){
      if(!documentSiteId)throw Object.assign(new Error('Für den Bereich ist ein Objekt erforderlich'),{status:400});
      const location=(await query('SELECT id FROM object_locations WHERE tenant_id=$1 AND site_id=$2 AND id=$3',[req.user!.tenantId,documentSiteId,body.location_id])).rows[0];
      if(!location)throw Object.assign(new Error('Objektbereich nicht gefunden'),{status:404});
    }
    const content=decodeContent(body.content_base64);
    const maxBytes=env.DMS_MAX_BYTES;
    validateDmsUpload(content,body.content_type,maxBytes,allowedTypes);
    const documentId=randomUUID();const versionId=randomUUID();const objectKey=`${req.user!.tenantId}/${documentId}/${versionId}`;
    await dmsStorage.put(objectKey,content,body.content_type);
    type UploadReceipt={document:Record<string,unknown>;version:Record<string,unknown>;state?:'rejected'|'scan_provider_error';error?:string|null;signature?:string|null};
    type ScanOutcome={state?:'rejected'|'scan_provider_error';error?:string;signature?:string|null;reason?:string};
    const receiptInput={tenantId:req.user!.tenantId,userId:req.user!.id,mutationId:body.client_mutation_id,action:'dms.document' as const,payload:req.body};
    // Der Scan wird vor dem Idempotenz-Commit durchgeführt. Damit können
    // Fachdaten, Audit und Empfangsbestätigung in einer einzigen Transaktion
    // committet oder gemeinsam zurückgerollt. Bei einem Auditfehler bleibt kein
    // erfolgreicher Receipt mit bereits gelöschtem Blob zurück.
    let scanOutcome:ScanOutcome={};
    try{
      const scan=await dmsScanner.scan(content);
      const lifecycle=scanLifecycle(scan);
      scanOutcome=lifecycle.state==='rejected'
        ? {state:'rejected',error:'Dokument durch Virenscan abgelehnt',signature:scan.signature??null,reason:lifecycle.rejectionReason}
        : {signature:scan.signature??null};
    }catch(error){
      const reason=scanFailureDetails(error);
      scanOutcome={state:'scan_provider_error',error:'Virenscan-Anbieter ist nicht erreichbar. Das Dokument wurde nicht freigegeben.',reason};
      logger.error({event:'dms.scan.provider_error',version_id:versionId,host:env.CLAMAV_HOST,port:env.CLAMAV_PORT,message:reason},'DMS malware scan provider failed');
    }
    try{
      const result=await withTransaction(client=>runIdempotentMutation<UploadReceipt>(client,receiptInput,async tx=>{
        const document=(await tx.query(`INSERT INTO dms_documents(id,tenant_id,site_id,employee_id,employee_document_category,customer_id,customer_document_category,title,description,document_number,document_type,responsible_employee_id,location_id,valid_from,valid_until,review_on,approval_status,created_by,created_session_id,device_id,nfc_device_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING *`,
          [documentId,req.user!.tenantId,documentSiteId,body.employee_id??null,body.employee_document_category??null,body.customer_id??null,body.customer_document_category??null,body.title,body.description??null,body.document_number??null,body.document_type??null,body.responsible_employee_id??null,body.location_id??null,body.valid_from??null,body.valid_until??null,body.review_on??null,'draft',req.user!.id,session(req),body.device_id??null,body.nfc_device_id??null])).rows[0];
        await tx.query(`INSERT INTO dms_versions(id,tenant_id,document_id,version_no,object_key,size_bytes,content_type,original_filename,sha256,lifecycle_state,uploaded_by,uploaded_session_id,uploaded_device_id,retention_until)
          VALUES($1,$2,$3,1,$4,$5,$6,$7,$8,'quarantined',$9,$10,(SELECT device_id FROM sessions WHERE id=$10),$11) RETURNING *`,
          [versionId,req.user!.tenantId,documentId,objectKey,content.byteLength,body.content_type,body.file_name??null,sha256(content),req.user!.id,session(req),body.retention_until??null]);
        let version:Record<string,unknown>;
        if(scanOutcome.state==='scan_provider_error'){
          version=(await tx.query(`UPDATE dms_versions SET lifecycle_state='rejected',rejection_reason=$3,scanned_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *`,[req.user!.tenantId,versionId,'scan_provider_error'])).rows[0];
          await recordAudit(req.user!.tenantId,req.user!.id,'dms.scan.provider_error','dms_version',versionId,
            {document_id:documentId,host:env.CLAMAV_HOST,port:env.CLAMAV_PORT,reason:scanOutcome.reason??null},tx);
        }else if(scanOutcome.state==='rejected'){
          version=(await tx.query(`UPDATE dms_versions SET lifecycle_state='rejected',rejection_reason=$3,scanned_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *`,[req.user!.tenantId,versionId,scanOutcome.reason??'malware'])).rows[0];
          await recordAudit(req.user!.tenantId,req.user!.id,'dms.scan.rejected','dms_version',versionId,
            {document_id:documentId,signature:scanOutcome.signature??null,sha256:sha256(content)},tx);
        }else{
          version=(await tx.query(`UPDATE dms_versions SET lifecycle_state='available',scanned_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *`,[req.user!.tenantId,versionId])).rows[0];
          await recordAudit(req.user!.tenantId,req.user!.id,'dms.document.uploaded','dms_document',documentId,
            {version_id:versionId,sha256:version.sha256,size_bytes:version.size_bytes,customer_id:body.customer_id??null},tx);
        }
        return {document,version,...(scanOutcome.state?{state:scanOutcome.state,error:scanOutcome.error??null,signature:scanOutcome.signature??null}:{})};
      }));
      if(result.replayed){
        await dmsStorage.delete(objectKey).catch(()=>undefined);
        if(result.response.state==='scan_provider_error')return res.status(502).json(result.response);
        if(result.response.state==='rejected')return res.status(422).json(result.response);
        return res.status(200).json(result.response);
      }
      if(scanOutcome.state==='rejected'){
        await dmsStorage.delete(objectKey);
        return res.status(422).json(result.response);
      }
      if(scanOutcome.state==='scan_provider_error')throw Object.assign(new Error(scanOutcome.error!),{status:502,expose:true});
      return res.status(201).json(result.response);
    }catch(error){await dmsStorage.delete(objectKey).catch(()=>undefined);throw error;}
  }catch(error){next(error);}
});

export const dmsDocumentPatchSchema=z.object({
  title:z.string().trim().min(1).max(240).optional(),
  description:z.string().max(4000).nullable().optional(),
  document_number:z.string().trim().max(100).nullable().optional(),
  document_type:z.string().trim().max(160).nullable().optional(),
  site_id:uuid.nullable().optional(),
  customer_id:uuid.nullable().optional(),
  employee_id:uuid.nullable().optional(),
  employee_document_category:z.enum(['contract','qualification','training','instruction','personal','other']).nullable().optional(),
  customer_document_category:z.enum(['contract','service','insurance','security_plan','correspondence','other']).nullable().optional(),
  responsible_employee_id:uuid.nullable().optional(),
  deputy_employee_id:uuid.nullable().optional(),
  location_id:uuid.nullable().optional(),
  device_id:uuid.nullable().optional(),
  nfc_device_id:uuid.nullable().optional(),
  valid_from:z.string().date().nullable().optional(),
  valid_until:z.string().date().nullable().optional(),
  review_on:z.string().date().nullable().optional(),
  next_review_on:z.string().date().nullable().optional(),
  next_action:z.string().trim().min(1).max(1000).nullable().optional(),
  reason:z.string().trim().max(1000).optional(),
}).strict();

export type DmsDocumentPatchOptions={
  auditEvent?:string;
  deadlineProcessingStatus?:'open'|'in_progress'|'done';
  auditDetails?:Record<string,unknown>;
  extraAssignments?:Array<{column:string;value:unknown}>;
  requireReason?:boolean;
  /** Folgeschreibungen (z. B. Erinnerungsstatus) in derselben Transaktion. */
  afterUpdate?:(tx:PoolClient,row:Record<string,unknown>,previous:Record<string,unknown>)=>Promise<void>;
};

/** Einzige Implementierung für Metadaten-, Fristen- und Eskalationsänderungen.
 *  Alle Aufrufer teilen sich Sperre, Validierung, Freigabe-Reset, Fristenhistorie
 *  und Audit. Stufe 2 ergänzt nur Ereignisname und Bearbeitungsstatus. */
export async function updateDmsDocument(req:Request,input:unknown,options:DmsDocumentPatchOptions={}){
  const parsed=dmsDocumentPatchSchema.safeParse(input);
  if(!parsed.success)throw Object.assign(new Error('Ungültige Dokumentmetadaten'),{status:400,expose:true});
  const body=parsed.data;
  const reject=(message:string,status=400,fields?:Record<string,string>):never=>{
    throw Object.assign(new Error(message),{status,expose:true,...(fields?{fields}:{})});
  };
  if(options.requireReason&&!body.reason)reject('Eine Begründung ist erforderlich');
  const documentId=uuid.parse(String(req.params.documentId));
  const day=(value:unknown):string|null=>value instanceof Date?value.toISOString().slice(0,10):typeof value==='string'?value.slice(0,10):null;
  const updated=await withTransaction(async tx=>{
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${req.user!.tenantId}:${documentId}`]);
    const found=(await tx.query('SELECT * FROM dms_documents WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[req.user!.tenantId,documentId])).rows[0];
    if(!found)reject('Dokument nicht gefunden',404);
    const document=found as Record<string,unknown>;
    if(document.document_status!=='active')reject('Gelöschte Dokumente können nicht bearbeitet werden',409);
    const value=<T,>(key:string,_fallback:T):T=>key in body?(body as Record<string,unknown>)[key] as T:document[key] as T;
    const target={
      title:value<string>('title',document.title as string),description:value<string|null>('description',null),
      document_number:value<string|null>('document_number',null),document_type:value<string|null>('document_type',null),
      site_id:value<string|null>('site_id',null),customer_id:value<string|null>('customer_id',null),
      customer_document_category:value<string|null>('customer_document_category',null),
      employee_id:value<string|null>('employee_id',null),employee_document_category:value<string|null>('employee_document_category',null),
      responsible_employee_id:value<string|null>('responsible_employee_id',null),
      deputy_employee_id:value<string|null>('deputy_employee_id',null),location_id:value<string|null>('location_id',null),
      device_id:value<string|null>('device_id',null),nfc_device_id:value<string|null>('nfc_device_id',null),
      valid_from:'valid_from' in body?day(body.valid_from):day(document.valid_from),
      valid_until:'valid_until' in body?day(body.valid_until):day(document.valid_until),
      review_on:'review_on' in body?day(body.review_on):day(document.review_on),
      next_review_on:'next_review_on' in body?day(body.next_review_on):day(document.next_review_on),
      next_action:value<string|null>('next_action',null),
    };
    const invalid=validateDmsMetadataTarget(target);
    if(invalid)reject(invalid,400,dmsMetadataFieldErrors(target));
    // Alte und neue Objektzuordnung müssen autorisiert sein: ein
    // site-scoped Benutzer darf ein fremdes Dokument nicht in sein Objekt
    // umhängen.
    siteAccess(req,(document.site_id as string|null)??null,'dms:write');
    siteAccess(req,target.site_id??null,'dms:write');
    if(document.customer_id&&!customerDocumentPermission(req,'customer_documents:write'))reject('Unzureichende Berechtigungen für Kundendokumente',403,{customer_id:'Für Kundendokumente ist die Berechtigung erforderlich'});
    if(target.customer_id&&!customerDocumentPermission(req,'customer_documents:write'))reject('Unzureichende Berechtigungen für Kundendokumente',403,{customer_id:'Für Kundendokumente ist die Berechtigung erforderlich'});
    if(target.site_id&&'site_id' in body){
      if(!(await tx.query('SELECT id FROM sites WHERE tenant_id=$1 AND id=$2',[req.user!.tenantId,target.site_id])).rows[0])reject('Objekt nicht gefunden',400,{site_id:'Das ausgewählte Objekt ist nicht verfügbar'});
    }
    if(target.customer_id){
      if(!(await tx.query('SELECT id FROM customers WHERE tenant_id=$1 AND id=$2',[req.user!.tenantId,target.customer_id])).rows[0])reject('Kunde nicht gefunden',400,{customer_id:'Der ausgewählte Kunde ist nicht verfügbar'});
      if(target.site_id&&!(await tx.query(`SELECT site_id FROM customer_sites WHERE tenant_id=$1 AND customer_id=$2 AND site_id=$3
        AND relationship_status='active' AND (starts_on IS NULL OR starts_on<=CURRENT_DATE)
        AND (ends_on IS NULL OR ends_on>=CURRENT_DATE)`,[req.user!.tenantId,target.customer_id,target.site_id])).rows[0])reject('Objekt des Dokuments muss zum Kunden gehören',400,{site_id:'Das Objekt ist dem Kunden nicht zugeordnet',customer_id:'Der Kunde ist dem Objekt nicht zugeordnet'});
    }
    if(target.employee_id){
      if(!(await tx.query('SELECT id FROM employees WHERE tenant_id=$1 AND id=$2',[req.user!.tenantId,target.employee_id])).rows[0])reject('Mitarbeiter nicht gefunden',400,{employee_id:'Der ausgewählte Mitarbeiter ist nicht verfügbar'});
    }
    if(target.responsible_employee_id){
      if(!(await tx.query('SELECT id FROM employees WHERE tenant_id=$1 AND id=$2',[req.user!.tenantId,target.responsible_employee_id])).rows[0])reject('Verantwortlicher Mitarbeiter nicht gefunden',400,{responsible_employee_id:'Der ausgewählte Verantwortliche ist nicht verfügbar'});
    }
    if(target.deputy_employee_id){
      if(!(await tx.query('SELECT id FROM employees WHERE tenant_id=$1 AND id=$2',[req.user!.tenantId,target.deputy_employee_id])).rows[0])reject('Stellvertreter nicht gefunden',400,{deputy_employee_id:'Der ausgewählte Stellvertreter ist nicht verfügbar'});
    }
    if(target.location_id){
      if(!target.site_id)reject('Für den Objektbereich ist ein Objekt erforderlich');
      if(!(await tx.query('SELECT id FROM object_locations WHERE tenant_id=$1 AND site_id=$2 AND id=$3',[req.user!.tenantId,target.site_id,target.location_id])).rows[0])reject('Objektbereich nicht gefunden',400,{location_id:'Der Objektbereich gehört nicht zum ausgewählten Objekt'});
    }
    if(target.device_id){
      const device=(await tx.query('SELECT id,site_id FROM devices WHERE tenant_id=$1 AND id=$2 AND device_kind=\'operational\'',[req.user!.tenantId,target.device_id])).rows[0] as {site_id:string|null}|undefined;
      if(!device)reject('Gerät nicht gefunden',400,{device_id:'Das ausgewählte Gerät ist nicht verfügbar'});
      const foundDevice=device as {site_id:string|null};
      if(target.site_id&&foundDevice.site_id!==target.site_id)reject('Gerät gehört zu einem anderen Objekt',400,{device_id:'Das Gerät gehört zu einem anderen Objekt'});
    }
    if(target.nfc_device_id){
      const device=(await tx.query(`SELECT n.id,n.site_id,cp.site_id control_point_site_id FROM nfc_devices n
        LEFT JOIN control_points cp ON cp.tenant_id=n.tenant_id AND cp.id=n.control_point_id
        WHERE n.tenant_id=$1 AND n.id=$2 AND n.archived_at IS NULL AND n.status='active'`,[req.user!.tenantId,target.nfc_device_id])).rows[0] as {site_id:string|null;control_point_site_id:string|null}|undefined;
      if(!device)reject('NFC-Gerät nicht gefunden oder nicht aktiv',400,{nfc_device_id:'Das NFC-Gerät ist nicht aktiv oder nicht verfügbar'});
      const foundNfc=device as {site_id:string|null;control_point_site_id:string|null};
      const deviceSiteId=foundNfc.site_id??foundNfc.control_point_site_id??null;
      if(target.site_id&&deviceSiteId&&deviceSiteId!==target.site_id)reject('NFC-Gerät gehört zu einem anderen Objekt',400,{nfc_device_id:'Das NFC-Gerät gehört zu einem anderen Objekt'});
    }
    const columns:Record<string,string>={title:'title',description:'description',document_number:'document_number',document_type:'document_type',site_id:'site_id',customer_id:'customer_id',employee_id:'employee_id',employee_document_category:'employee_document_category',customer_document_category:'customer_document_category',responsible_employee_id:'responsible_employee_id',deputy_employee_id:'deputy_employee_id',location_id:'location_id',device_id:'device_id',nfc_device_id:'nfc_device_id',valid_from:'valid_from',valid_until:'valid_until',review_on:'review_on',next_review_on:'next_review_on',next_action:'next_action'};
    const entries=Object.entries(body).filter(([key])=>key!=='reason') as Array<[keyof typeof columns,unknown]>;
    const changedEntries=entries.filter(([key,entry])=>document[key]!==entry);
    const extra=options.extraAssignments??[];
    if(!entries.length&&!extra.length)reject('Keine Änderung angegeben');
    const assignments=[
      ...entries.map(([key],index)=>`${columns[key]}=$${index+3}`),
      ...extra.map(({column},index)=>`${column}=$${entries.length+index+3}`),
    ].join(',');
    const relevant=approvalRelevantChanges(Object.fromEntries(changedEntries));
    const resetApproval=relevant.length>0&&document.approval_status==='approved';
    // Jede fachlich relevante Metadatenänderung entzieht die Freigabe
    // transaktional. Sonst bliebe eine freigegebene Fassung mit geänderten
    // Gültigkeits-, Zuordnungs- oder Identitätsdatendownloadbar.
    const resetSql=resetApproval?",approval_status='pending_approval',approved_by=NULL,approved_at=NULL,approved_version_id=NULL,reviewed_at=NULL,approval_feedback=NULL,rejection_reason=NULL":'';
    const row=(await tx.query(
      `UPDATE dms_documents SET ${assignments},updated_at=now()${resetSql}
       WHERE tenant_id=$1 AND id=$2 AND document_status='active' RETURNING *, ${dmsVersionsReturningSql()}`,
      [req.user!.tenantId,documentId,...entries.map(([,entry])=>entry),...extra.map(({value})=>value)],
    )).rows[0] as Record<string,unknown>;
    const changes=Object.fromEntries(changedEntries.map(([key,entry])=>[key,{before:document[key]??null,after:entry??null}]));
    const deadlineFields=new Set(['valid_until','review_on','next_review_on']);
    for(const [key,entry] of changedEntries){
      if(!deadlineFields.has(key))continue;
      await tx.query(`INSERT INTO dms_deadline_history(tenant_id,document_id,field,old_due_date,new_due_date,actor_user_id,reason,processing_status,next_action)
        VALUES($1,$2,$3,$4::date,$5::date,$6,$7,$8,$9)`,
        [req.user!.tenantId,documentId,key,document[key]??null,entry??null,req.user!.id,
          body.reason??'Metadatenänderung',options.deadlineProcessingStatus??'open',body.next_action??null]);
    }
    await recordAudit(req.user!.tenantId,req.user!.id,options.auditEvent??'dms.document.updated','dms_document',documentId,
      {changed_fields:changedEntries.map(([key])=>key),changes,approval_reset:resetApproval,...options.auditDetails},tx);
    if(resetApproval)await recordAudit(req.user!.tenantId,req.user!.id,'dms.document.approval_invalidated','dms_document',documentId,
      {reason:'metadata_changed',fields:relevant,previous_status:'approved',previous_approved_version_id:document.approved_version_id??null},tx);
    if(options.afterUpdate)await options.afterUpdate(tx,row,document);
    return row;
  });
  return {...updated,...classifyDocument(updated)};
}

dmsRouter.patch('/dms/documents/:documentId',requireCsrf,requirePermission('dms:write',{allowedScopes:['tenant','site','system']}),async(req,res,next)=>{
  try{res.json(await updateDmsDocument(req,req.body));}
  catch(error){next(error);}
});

/** DMS-Berichtsexport mit exakt denselben Filtern und Berechtigungen wie die
 *  Dokumentenliste. Es wird keine zweite Abfrage- oder Rechte logik aufgebaut. */
dmsRouter.post('/dms/documents/:documentId/request-review',requirePermission('dms:write',{allowedScopes:['tenant','site','system']}),async(req,res,next)=>{
  try{
    const documentId=uuid.parse(String(req.params.documentId));
    const document=(await query('SELECT * FROM dms_documents WHERE tenant_id=$1 AND id=$2',[req.user!.tenantId,documentId])).rows[0];
    if(!document)return res.status(404).json({error:'Dokument nicht gefunden'});
    siteAccess(req,document.site_id??null,'dms:write');
    if(document.customer_id&&!customerDocumentPermission(req,'customer_documents:write'))return res.status(403).json({error:'Unzureichende Berechtigungen für Kundendokumente'});
    if(document.document_status!=='active'||!['draft','rejected'].includes(document.approval_status))return res.status(409).json({error:'Dokument kann nicht zur Prüfung eingereicht werden'});
    const row=(await query(`UPDATE dms_documents SET approval_status='pending_approval',reviewed_at=NULL,approval_feedback=NULL,
      submitted_at=now(),submitted_by=$3,updated_at=now()
      WHERE tenant_id=$1 AND id=$2 AND document_status='active' AND approval_status IN ('draft','rejected') RETURNING *, ${dmsVersionsReturningSql()}`,[req.user!.tenantId,documentId,req.user!.id])).rows[0];
    if(!row)return res.status(409).json({error:'Dokument wurde zwischenzeitlich geändert'});
    await recordAudit(req.user!.tenantId,req.user!.id,'dms.document.review_requested','dms_document',documentId,{previous_status:document.approval_status});
    res.json({...row,...classifyDocument(row)});
  }catch(error){if(error instanceof z.ZodError)return res.status(400).json({error:'Ungültige Dokument-ID'});next(error);}
});

dmsRouter.post('/dms/documents/:documentId/approve',requirePermission('dms:write',{allowedScopes:['tenant','site','system']}),async(req,res,next)=>{
  try{
    const documentId=uuid.parse(String(req.params.documentId));
    const body=z.object({feedback:z.string().trim().max(2000).nullable().optional()}).strict().parse(req.body??{});
    const document=(await query('SELECT * FROM dms_documents WHERE tenant_id=$1 AND id=$2',[req.user!.tenantId,documentId])).rows[0];
    if(!document)return res.status(404).json({error:'Dokument nicht gefunden'});
    siteAccess(req,document.site_id??null,'dms:write');
    if(document.customer_id&&!customerDocumentPermission(req,'customer_documents:write'))return res.status(403).json({error:'Unzureichende Berechtigungen für Kundendokumente'});
    // Freigabe und Versions-Upload teilen sich dieselbe Sperre. Damit kann eine
    // parallele neue Version nicht unter dem alten Freigabestempel erscheinen.
    const approved=await withTransaction(async tx=>{
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${req.user!.tenantId}:${documentId}`]);
      const current=(await tx.query('SELECT * FROM dms_documents WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[req.user!.tenantId,documentId])).rows[0];
      if(!current)throw Object.assign(new Error('Dokument nicht gefunden'),{status:404,expose:true});
      // Die Rechteprüfung wird auf dem gesperten Datensatz wiederholt: eine
      // betweenzeitliche Standortänderung darf keine Freigabe ermöglichen.
      siteAccess(req,current.site_id??null,'dms:write');
      // Vier-Augen-Prinzip ohne Rollenausnahme: weder Hochladende noch die
      // Person, die zur Prüfung eingereicht hat, dürfen selbst freigeben.
      if(current.created_by===req.user!.id||current.submitted_by===req.user!.id)
        throw Object.assign(new Error('Prüfung: Hochladende und Einreichende dürfen eigene Dokumente nicht freigeben'),{status:403,expose:true});
      if(current.document_status!=='active'||!['draft','pending_approval','rejected'].includes(current.approval_status))throw Object.assign(new Error('Dokument befindet sich nicht in einem freigabefähigen Status'),{status:409,expose:true});
      const latest=(await tx.query(`SELECT * FROM dms_versions WHERE tenant_id=$1 AND document_id=$2 AND lifecycle_state='available' ORDER BY version_no DESC LIMIT 1`,[req.user!.tenantId,documentId])).rows[0];
      if(!latest||latest.lifecycle_state!=='available')throw Object.assign(new Error('Für die Freigabe ist keine freigegebene Dokumentversion verfügbar'),{status:409,expose:true});
      const row=(await tx.query(`UPDATE dms_documents SET approval_status='approved',approved_by=$3,approved_at=now(),reviewed_at=now(),
        rejection_reason=NULL,approval_feedback=$5,approved_version_id=$6,updated_at=now()
        WHERE tenant_id=$1 AND id=$2 AND approval_status<>'approved'
          AND NOT EXISTS (SELECT 1 FROM dms_versions v WHERE v.tenant_id=$1 AND v.document_id=$2 AND v.version_no>$4 AND v.lifecycle_state='available')
        RETURNING *`,[req.user!.tenantId,documentId,req.user!.id,latest.version_no,body.feedback??null,latest.id])).rows[0];
      if(!row)throw Object.assign(new Error('Dokument wurde zwischenzeitlich geändert'),{status:409,expose:true});
      return {row,latest,previous:current.approval_status};
    });
    await recordAudit(req.user!.tenantId,req.user!.id,'dms.document.approved','dms_document',documentId,{previous_status:approved.previous,feedback:body.feedback??null,version_no:approved.latest.version_no});
    const classifiable={...approved.row,versions:[approved.latest]};
    res.json({...classifiable,...classifyDocument(classifiable)});
  }catch(error){if(error instanceof z.ZodError)return res.status(400).json({error:'Ungültiger Freigabeantrag'});next(error);}
});

dmsRouter.post('/dms/documents/:documentId/return-for-revision',requirePermission('dms:write',{allowedScopes:['tenant','site','system']}),async(req,res,next)=>{
  try{
    const documentId=uuid.parse(String(req.params.documentId));
    const body=z.object({reason:z.string().trim().min(1).max(2000)}).strict().parse(req.body);
    const document=(await query('SELECT * FROM dms_documents WHERE tenant_id=$1 AND id=$2',[req.user!.tenantId,documentId])).rows[0];
    if(!document)return res.status(404).json({error:'Dokument nicht gefunden'});
    siteAccess(req,document.site_id??null,'dms:write');
    if(document.customer_id&&!customerDocumentPermission(req,'customer_documents:write'))return res.status(403).json({error:'Unzureichende Berechtigungen für Kundendokumente'});
    if(document.created_by===req.user!.id||document.submitted_by===req.user!.id)return res.status(403).json({error:'Hochladende und Einreichende dürfen nicht über eigene Dokumente entscheiden'});
    if(document.document_status!=='active'||!['pending_approval','approved'].includes(document.approval_status))return res.status(409).json({error:'Dokument kann nicht zur Überarbeitung zurückgegeben werden'});
    const row=await withTransaction(async tx=>{
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${req.user!.tenantId}:${documentId}`]);
      const locked=(await tx.query('SELECT * FROM dms_documents WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[req.user!.tenantId,documentId])).rows[0];
      if(!locked)throw Object.assign(new Error('Dokument nicht gefunden'),{status:404,expose:true});
      siteAccess(req,locked.site_id??null,'dms:write');
      if(locked.created_by===req.user!.id||locked.submitted_by===req.user!.id)
        throw Object.assign(new Error('Hochladende und Einreichende dürfen nicht über eigene Dokumente entscheiden'),{status:403,expose:true});
      const updated=(await tx.query(`UPDATE dms_documents SET approval_status='rejected',approval_feedback=$3,rejection_reason=$3,reviewed_at=now(),
        approved_by=NULL,approved_at=NULL,approved_version_id=NULL,updated_at=now()
        WHERE tenant_id=$1 AND id=$2 AND document_status='active' AND approval_status IN ('pending_approval','approved') RETURNING *, ${dmsVersionsReturningSql()}`,[req.user!.tenantId,documentId,body.reason])).rows[0];
      if(!updated)throw Object.assign(new Error('Dokument wurde zwischenzeitlich geändert'),{status:409,expose:true});
      await recordAudit(req.user!.tenantId,req.user!.id,'dms.document.returned_for_revision','dms_document',documentId,{previous_status:locked.approval_status,reason:body.reason},tx);
      return updated as Record<string,unknown>;
    });
    res.json({...row,...classifyDocument(row)});
  }catch(error){if(error instanceof z.ZodError)return res.status(400).json({error:'Ungültiger Überarbeitungsantrag'});next(error);}
});

dmsRouter.post('/dms/documents/:documentId/versions',requirePermission('dms:write',{allowedScopes:['tenant','site','system']}),async(req,res,next)=>{
  try{
    const documentId=uuid.parse(String(req.params.documentId));
    const document=(await query('SELECT * FROM dms_documents WHERE tenant_id=$1 AND id=$2',[req.user!.tenantId,documentId])).rows[0];
    if(!document)return res.status(404).json({error:'Dokument nicht gefunden'});
    if(document.document_status!=='active')return res.status(409).json({error:'Gelöschte Dokumente können keine neue Version erhalten'});
    if(document.customer_id&&!customerDocumentPermission(req,'customer_documents:write'))return res.status(403).json({error:'Unzureichende Berechtigungen für Kundendokumente'});
    siteAccess(req,document.site_id??null,'dms:write');
    const body=z.object({content_base64:z.string(),content_type:z.string().trim().min(1).max(160),file_name:z.string().trim().max(240).optional(),retention_until:z.string().datetime({offset:true}).nullable().optional(),client_mutation_id:uuid}).strict().parse(req.body);
    const content=decodeContent(body.content_base64);validateDmsUpload(content,body.content_type,env.DMS_MAX_BYTES,allowedTypes);
    const versionId=randomUUID();const objectKey=`${req.user!.tenantId}/${documentId}/${versionId}`;await dmsStorage.put(objectKey,content,body.content_type);
    type VersionReceipt=Record<string,unknown>&{state?:'rejected'|'scan_provider_error';error?:string|null;signature?:string|null};
    type ScanOutcome={state?:'rejected'|'scan_provider_error';error?:string;signature?:string|null;reason?:string};
    const receiptInput={tenantId:req.user!.tenantId,userId:req.user!.id,mutationId:body.client_mutation_id,action:'dms.document.version' as const,payload:req.body};
    // Wie beim Erstupload werden Scan und Audit vor den Idempotenz-Commit
    // gezogen; Version, Freigabeentzug, Audit und Receipt fallen gemeinsam.
    let scanOutcome:ScanOutcome={};
    try{
      const scan=await dmsScanner.scan(content);
      const lifecycle=scanLifecycle(scan);
      scanOutcome=lifecycle.state==='rejected'
        ? {state:'rejected',error:'Dokument durch Virenscan abgelehnt',signature:scan.signature??null,reason:lifecycle.rejectionReason}
        : {signature:scan.signature??null};
    }catch(error){
      const reason=scanFailureDetails(error);
      scanOutcome={state:'scan_provider_error',error:'Virenscan-Anbieter ist nicht erreichbar. Die neue Version wurde nicht freigegeben.',reason};
      logger.error({event:'dms.scan.provider_error',version_id:versionId,host:env.CLAMAV_HOST,port:env.CLAMAV_PORT,message:reason},'DMS malware scan provider failed');
    }
    try{
      const result=await withTransaction(client=>runIdempotentMutation<VersionReceipt>(client,receiptInput,async tx=>{
        await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${req.user!.tenantId}:${documentId}`]);
        const locked=(await tx.query('SELECT id,document_status,approval_status FROM dms_documents WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[req.user!.tenantId,documentId])).rows[0];
        if(!locked||locked.document_status!=='active')throw Object.assign(new Error('Dokument nicht verfügbar'),{status:409,expose:true});
        const current=(await tx.query<{current:number|null}>('SELECT MAX(version_no) AS current FROM dms_versions WHERE tenant_id=$1 AND document_id=$2',[req.user!.tenantId,documentId])).rows[0]?.current;
        await tx.query(`INSERT INTO dms_versions(id,tenant_id,document_id,version_no,object_key,size_bytes,content_type,original_filename,sha256,lifecycle_state,uploaded_by,uploaded_session_id,uploaded_device_id,retention_until)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'quarantined',$10,$11,(SELECT device_id FROM sessions WHERE id=$11),$12) RETURNING *`,
          [versionId,req.user!.tenantId,documentId,nextDmsVersion(current??undefined),objectKey,content.byteLength,body.content_type,body.file_name??null,sha256(content),req.user!.id,session(req),body.retention_until??null]);
        // Neue Inhalte dürfen nicht unter dem alten Freigabestempel veröffentlicht
        // werden: die Freigabe wird mit dem Anlegen der Version in derselben
        // Transaktion entzogen und muss erneut durch den Workflow erfolgen.
        const invalidated=(await tx.query(`UPDATE dms_documents
          SET approval_status='pending_approval',approved_by=NULL,approved_at=NULL,reviewed_at=NULL,
              approval_feedback=NULL,rejection_reason=NULL,approved_version_id=NULL,updated_at=now()
          WHERE tenant_id=$1 AND id=$2 AND approval_status='approved' RETURNING id`,
          [req.user!.tenantId,documentId])).rows[0];
        if(invalidated)await recordAudit(req.user!.tenantId,req.user!.id,'dms.document.approval_invalidated','dms_document',documentId,
          {reason:'new_version_uploaded',version_id:versionId},tx);
        let version:Record<string,unknown>;
        if(scanOutcome.state==='scan_provider_error'){
          version=(await tx.query(`UPDATE dms_versions SET lifecycle_state='rejected',rejection_reason=$3,scanned_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *`,[req.user!.tenantId,versionId,'scan_provider_error'])).rows[0];
          await recordAudit(req.user!.tenantId,req.user!.id,'dms.scan.provider_error','dms_version',versionId,
            {document_id:documentId,host:env.CLAMAV_HOST,port:env.CLAMAV_PORT,reason:scanOutcome.reason??null},tx);
        }else if(scanOutcome.state==='rejected'){
          version=(await tx.query(`UPDATE dms_versions SET lifecycle_state='rejected',rejection_reason=$3,scanned_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *`,[req.user!.tenantId,versionId,scanOutcome.reason??'malware'])).rows[0];
          await recordAudit(req.user!.tenantId,req.user!.id,'dms.scan.rejected','dms_version',versionId,
            {document_id:documentId,signature:scanOutcome.signature??null,sha256:sha256(content)},tx);
        }else{
          version=(await tx.query(`UPDATE dms_versions SET lifecycle_state='available',scanned_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *`,[req.user!.tenantId,versionId])).rows[0];
          await recordAudit(req.user!.tenantId,req.user!.id,'dms.version.uploaded','dms_version',versionId,{document_id:documentId,version_no:version.version_no},tx);
        }
        return {...version,approval_invalidated:Boolean(invalidated),...(scanOutcome.state?{state:scanOutcome.state,error:scanOutcome.error??null,signature:scanOutcome.signature??null}:{})};
      }));
      if(result.replayed){
        await dmsStorage.delete(objectKey).catch(()=>undefined);
        if(result.response.state==='scan_provider_error')return res.status(502).json(result.response);
        if(result.response.state==='rejected')return res.status(422).json(result.response);
        return res.status(200).json(result.response);
      }
      if(scanOutcome.state==='rejected'){
        await dmsStorage.delete(objectKey);
        return res.status(422).json(result.response);
      }
      if(scanOutcome.state==='scan_provider_error')throw Object.assign(new Error(scanOutcome.error!),{status:502,expose:true});
      return res.status(201).json(result.response);
    }catch(error){await dmsStorage.delete(objectKey).catch(()=>undefined);throw error;}
  }catch(error){if(error instanceof z.ZodError)return res.status(400).json({error:'Ungültiger Versions-Upload'});next(error);}
});

dmsRouter.get('/dms/documents/:documentId/history',requirePermission('dms:read',{allowedScopes:['tenant','site','system']}),async(req,res,next)=>{
  try{
    const documentId=uuid.parse(String(req.params.documentId));
    await dmsDocumentForAction(req,documentId,'dms:read');
    const rows=(await query(`SELECT a.id,a.event_type,a.entity_type,a.entity_id,a.details,a.created_at,
      u.email actor_email
      FROM audit_events a LEFT JOIN users u ON u.id=a.actor_user_id
      WHERE a.tenant_id=$1 AND a.event_type LIKE 'dms.%'
        AND (a.entity_id=$2 OR a.details->>'document_id'=$2::text)
      ORDER BY a.created_at DESC LIMIT 200`,[req.user!.tenantId,documentId])).rows;
    res.json(rows);
  }catch(error){if(error instanceof z.ZodError)return res.status(400).json({error:'Ungültige Dokument-ID'});next(error);}
});

export async function changeDocumentState(req:Request,res:Response,next:NextFunction,target:'archive'|'restore'|'delete'){
  try{
    const documentId=uuid.parse(String(req.params.documentId));
    const permission=target==='delete'?'dms:delete':'dms:write';
    const scope=effectivePermissionScope(
      normalizePermissionGrants(req.user!.permissionGrants,req.user!.permissions),
      permission,{role:req.user!.role,isSystemAdmin:req.user!.isSystemAdmin===true},
    );
    if(!scope||(target==='delete'&&!hasTenantOrSystem(req,permission)))throw Object.assign(new Error('Unzureichende Berechtigungen'),{status:403,expose:true});
    const current=await dmsDocumentForAction(req,documentId,permission);
    let reason:string|null=null;
    if(target==='delete')reason=z.object({reason:z.string().trim().min(1).max(1000)}).strict().parse(req.body??{}).reason;
    else if(req.body&&typeof req.body==='object'&&'reason' in req.body){
      reason=z.object({reason:z.string().trim().min(1).max(1000)}).strict().parse(req.body).reason;
    }
    // Rechtssperren blockieren jede statusändernde Archivierung, Wiederherstellung
    // und Löschung. Eine Wiederherstellung darf eine Sperre nicht still aufheben.
    // Richtlinien-Sperren sind dabei gleichwertig mit direkten Dokumentensperren.
    // Die erste Prüfung ist nur ein schneller Vorabcheck; die entscheidende
    // Prüfung läuft nach FOR UPDATE in derselben Transaktion wie der Update.
    if(current.legal_hold===true||current.deletion_hold===true)throw Object.assign(new Error('Für dieses Dokument besteht eine Rechtssperre'),{status:409,expose:true});
    const update=target==='archive'
      ? `approval_status='archived',archived_at=now(),approved_by=NULL,approved_at=NULL,reviewed_at=NULL,approval_feedback=NULL,approved_version_id=NULL`
      : target==='restore'
        ? `approval_status='draft',archived_at=NULL,approved_by=NULL,approved_at=NULL,reviewed_at=NULL,approval_feedback=NULL,rejection_reason=NULL,approved_version_id=NULL`
        : `document_status='deleted',deleted_at=now(),approval_status='draft',approved_by=NULL,approved_at=NULL,reviewed_at=NULL,approved_version_id=NULL`;
    const guard=target==='archive'?"approval_status<>'archived'":target==='restore'?"approval_status='archived'"
      :"document_status='active' AND NOT COALESCE(legal_hold,false) AND NOT COALESCE(deletion_hold,false)";
    const row=await withTransaction(async tx=>{
      const locked=(await tx.query('SELECT * FROM dms_documents WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
        [req.user!.tenantId,documentId])).rows[0] as Record<string,unknown>|undefined;
      if(!locked)throw Object.assign(new Error('Dokument befindet sich nicht im erwarteten Zustand'),{status:409,expose:true});
      if(locked.legal_hold===true||locked.deletion_hold===true)throw Object.assign(new Error('Für dieses Dokument besteht eine Rechtssperre'),{status:409,expose:true});
      //bool_or über alle passenden Richtlinien: eine neuere typspezifische
      //Richtlinie darf eine allgemeine Sperre nicht verdecken.
      const holds=(await tx.query(`SELECT bool_or(p.legal_hold) legal_hold,bool_or(p.deletion_hold) deletion_hold
        FROM dms_retention_policies p
        WHERE p.tenant_id=$1 AND p.enabled=true AND (p.document_type=$2 OR p.document_type IS NULL)`,
        [req.user!.tenantId,locked.document_type??null])).rows[0] as {legal_hold?:boolean;deletion_hold?:boolean}|undefined;
      if(holds?.legal_hold===true||holds?.deletion_hold===true)throw Object.assign(new Error('Für dieses Dokument besteht eine Richtlinien-Rechtssperre'),{status:409,expose:true});
      const updated=(await tx.query(`UPDATE dms_documents SET ${update},updated_at=now()
        WHERE tenant_id=$1 AND id=$2 AND ${guard} RETURNING *`,[req.user!.tenantId,documentId])).rows[0];
      if(!updated)throw Object.assign(new Error('Dokument befindet sich nicht im erwarteten Zustand'),{status:409,expose:true});
      const event=target==='archive'?'dms.document.archived':target==='restore'?'dms.document.restored':'dms.document.deleted';
      await recordAudit(req.user!.tenantId,req.user!.id,event,'dms_document',documentId,{reason},tx);
      return updated as Record<string,unknown>;
    });
    // Keine Blob-Löschung: die Wiederherstellung bleibt möglich und ein
    // Aufbewahrungslauf erzeugt nur einen auditierten Löschvorschlag.
    res.json({...row,...classifyDocument({...row,versions:[]})});
  }catch(error){
    if(error instanceof z.ZodError)return res.status(400).json({error:'Ungültiger Antrag'});
    next(error);
  }
}

dmsRouter.post('/dms/documents/:documentId/archive',requirePermission('dms:write',{allowedScopes:['tenant','site','system']}),(req,res,next)=>void changeDocumentState(req,res,next,'archive'));
dmsRouter.post('/dms/documents/:documentId/restore',requirePermission('dms:write',{allowedScopes:['tenant','site','system']}),(req,res,next)=>void changeDocumentState(req,res,next,'restore'));
dmsRouter.delete('/dms/documents/:documentId',requirePermission('dms:delete'),(req,res,next)=>void changeDocumentState(req,res,next,'delete'));

dmsRouter.get('/dms/documents/:documentId/versions/:versionId/download',requirePermission('dms:read',{allowedScopes:['tenant','site','system']}),async(req,res,next)=>{
  try{
    // "latest" ist bewusst kein gültiger Versionsbezeichner: nur die
    // explizit freigegebene, geprüfte Version darf gelesen werden.
    const ids=dmsVersionIds(req);
    if(!ids.success)return res.status(400).json({error:'Ungültige Dokument- oder Versions-ID'});
    const loaded=await loadDmsVersionForRead(req,res,ids.data.documentId,ids.data.versionId,'dms.document.downloaded');
    if(!loaded)return;
    const {row,blob}=loaded;
    res.setHeader('Content-Type',row.content_type);res.setHeader('Content-Length',String(blob.content.byteLength));res.setHeader('Content-Disposition',`attachment; filename="${dmsDownloadFilename(row.original_filename,row.title,row.version_no,row.content_type)}"`);
    return res.send(blob.content);
  }catch(error){next(error);}
});

dmsRouter.get('/dms/documents/:documentId/versions/:versionId/preview',requirePermission('dms:read',{allowedScopes:['tenant','site','system']}),async(req,res,next)=>{
  try{
    const ids=dmsVersionIds(req);
    if(!ids.success)return res.status(400).json({error:'Ungültige Dokument- oder Versions-ID'});
    const loaded=await loadDmsVersionForRead(req,res,ids.data.documentId,ids.data.versionId,'dms.document.previewed');
    if(!loaded)return;
    const {row,blob}=loaded;
    // Identische Prüfungen wie beim Download, nur mit inline-Disposition für
    // die Wiedergabe im Browser (u. a. Audio/Video). Kein latest-Alias.
    res.setHeader('Content-Type',row.content_type);res.setHeader('Content-Length',String(blob.content.byteLength));res.setHeader('Content-Disposition',`inline; filename="${dmsDownloadFilename(row.original_filename,row.title,row.version_no,row.content_type)}"`);
    return res.send(blob.content);
  }catch(error){next(error);}
});

/** Aufbewahrungslauf: erzeugt ausschließlich Löschvorschläge. Eine
 *  Produktivlöschung erfolgt niemals automatisch und benötigt einen separat
 *  auditierten Freigabeprozess. */
dmsRouter.post('/dms/retention/apply',requirePermission('dms:delete'),async(req,res,next)=>{
  try{
    const rows=(await query(`SELECT v.id version_id,v.document_id,v.retention_until,v.object_key,
      p.start_basis,p.retention_days,p.retention_planned_end,
      COALESCE(d.legal_hold,false) legal_hold,COALESCE(d.deletion_hold,false) deletion_hold,
      COALESCE(p.legal_hold,false) policy_legal_hold,COALESCE(p.deletion_hold,false) policy_deletion_hold
      FROM dms_versions v JOIN dms_documents d ON d.tenant_id=v.tenant_id AND d.id=v.document_id
      LEFT JOIN LATERAL (
        -- Sperren wirken aus allen passenden Richtlinien; der Ablauftermin
        -- bleibt bewusst bei der prioritären (typspezifischen) Richtlinie.
        SELECT bool_or(p.legal_hold) legal_hold,bool_or(p.deletion_hold) deletion_hold,
          (array_agg(p.start_basis ORDER BY (p.document_type IS NULL) ASC, p.updated_at DESC, p.name DESC))[1] start_basis,
          (array_agg(p.retention_days ORDER BY (p.document_type IS NULL) ASC, p.updated_at DESC, p.name DESC))[1] retention_days,
          (array_agg((CASE p.start_basis WHEN 'valid_until' THEN d.valid_until::timestamptz
             WHEN 'review_on' THEN d.review_on::timestamptz
             ELSE v.created_at END + make_interval(days => p.retention_days))
             ORDER BY (p.document_type IS NULL) ASC, p.updated_at DESC, p.name DESC))[1] retention_planned_end
        FROM dms_retention_policies p
        WHERE p.tenant_id=d.tenant_id AND p.enabled=true AND (p.document_type=d.document_type OR p.document_type IS NULL)
      ) p ON TRUE
      WHERE v.tenant_id=$1 AND v.lifecycle_state='available'
        AND (v.retention_until IS NOT NULL OR p.retention_planned_end IS NOT NULL)
        AND (v.retention_until<=now() OR p.retention_planned_end<=now())`,[req.user!.tenantId]))
      .rows.filter(row=>retentionDue(row.retention_until)||retentionDue(row.retention_planned_end));
    let proposed=0;let blocked=0;
    for(const row of rows){
      if(row.legal_hold===true||row.deletion_hold===true
        ||row.policy_legal_hold===true||row.policy_deletion_hold===true){blocked++;continue;}
      const result=await query(`INSERT INTO dms_deletion_requests(tenant_id,document_id,version_id,reason,requested_by,legal_hold)
        VALUES($1,$2,$3,$4,$5,false)
        ON CONFLICT(tenant_id,version_id) WHERE version_id IS NOT NULL DO NOTHING`,
        [req.user!.tenantId,row.document_id,row.version_id,'Aufbewahrungsfrist abgelaufen',req.user!.id]);
      proposed+=result.rowCount??0;
    }
    await recordAudit(req.user!.tenantId,req.user!.id,'dms.retention.proposed','dms_version',undefined,{proposed,blocked,deleted:0});
    res.json({proposed,blocked,deleted:0});
  }catch(error){next(error);}
});

dmsRouter.get('/dms/backup/status',requirePermission('dms:backup:read'),async(req,res,next)=>{
  try{
    const row=(await query('SELECT provider,contract_version,status,last_backup_at,last_restore_test_at,details FROM dms_blob_backup_status WHERE tenant_id=$1',[req.user!.tenantId])).rows[0];
    res.json(row?{...row,database_backup_independent:true}:configuredDmsBackupContract());
  }catch(error){next(error);}
});

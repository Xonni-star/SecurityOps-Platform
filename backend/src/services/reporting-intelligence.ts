import {randomUUID} from 'node:crypto';
import {query,withTenantContext} from '../db/pool.js';
import {tryAcquireWorkerLease,releaseWorkerLease} from './worker-lease.js';
import {pdfReportLines} from './pdf.js';
import {sha256} from './dms-providers.js';
import {dmsScanner,dmsStorage} from '../routes/dms.js';
import {
  REPORTING_MODULES,REPORTING_MODULE_PERMISSIONS,REPORTING_MODULE_SCOPES,
  parseReportingFilters,reportingFilterResponse,reportingQuery,reportingSiteScope,
  type ReportingFilters,type ReportingModuleSlug,
} from './reporting-domain.js';
import {DASHBOARD_KPIS,reportingDashboard,type DashboardKpi} from './reporting-dashboard.js';
import {REPORTING_TIMEZONE} from './reporting-config.js';
import {qualificationStatesCte} from './qualification-status-sql.js';
import {
  canAccessResource,canUsePermission,effectivePermissionScope,normalizePermissionGrants,
  type AuthorizationContext,
} from '../types/authorization.js';
import type {AuthUser} from '../types/models.js';

type Row=Record<string,unknown>;
type QueryRun=(text:string,values:unknown[])=>Promise<{rows:Row[]}>;
const number=(value:unknown)=>Number(value??0);
const text=(value:unknown)=>String(value??'');
const isoDay=(value:Date)=>value.toISOString().slice(0,10);

/** Die KPI-IDs sind der einzige zulässige Schlüssel für Intelligence-Regeln. */
export const INTELLIGENCE_KPI_IDS=DASHBOARD_KPIS.map(kpi=>kpi.id);
export const INTELLIGENCE_SEVERITIES=['info','warning','critical'] as const;
export type IntelligenceSeverity=typeof INTELLIGENCE_SEVERITIES[number];
export type ThresholdMode='absolute'|'change';
export type ThresholdOperator='gt'|'lt';

export interface Threshold {
  id:string; tenant_id:string; kpi_id:string; mode:ThresholdMode; operator:ThresholdOperator;
  threshold:number; severity:IntelligenceSeverity; enabled:boolean;
  created_at:string; updated_at:string;
}

export interface ThresholdEvaluation {
  kpi_id:string; label:string; mode:ThresholdMode; operator:ThresholdOperator;
  threshold:number; severity:IntelligenceSeverity; value:number; previous_value:number;
  delta_percent:number|null; breached:boolean; deviation:number; description:string;
}

export interface ManagementItem {
  kpi_id:string; label:string; value:number; previous_value:number; delta:number;
  delta_percent:number|null; bewertung:string; level:'green'|'amber'|'red';
  reasons:string[]; module:string; module_title:string; drilldown:string;
}

export interface ManagementAmpel {
  generated_at:string; timezone:string; filters:ReturnType<typeof reportingFilterResponse>;
  overall:'green'|'amber'|'red'|'keine_daten'; counts:{green:number;amber:number;red:number};
  items:ManagementItem[];
}

function zonedParts(value:Date,timeZone:string){
  const parts=new Intl.DateTimeFormat('en-CA',{
    timeZone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',
    second:'2-digit',hourCycle:'h23',
  }).formatToParts(value);
  const get=(type:string)=>Number(parts.find(part=>part.type===type)?.value??0);
  return {year:get('year'),month:get('month'),day:get('day'),hour:get('hour'),minute:get('minute')};
}

function localWallToUtc(year:number,month:number,day:number,hour:number,minute:number,timeZone:string){
  // Ziel ist die lokale Wandzeit, nicht der aktuelle Schätzwert: der Versatz
  // muss gegen die feste Wandzeit gerechnet werden, sonst wird die DST-Differenz
  // bei jeder Iteration erneut abgezogen.
  const wall=Date.UTC(year,month-1,day,hour,minute);
  let instant=wall;
  for(let attempt=0;attempt<2;attempt++){
    const local=zonedParts(new Date(instant),timeZone);
    const represented=Date.UTC(local.year,local.month-1,local.day,local.hour,local.minute);
    const diff=wall-represented;
    if(diff===0)break;
    instant+=diff;
  }
  return new Date(instant);
}

export function validateTimeZone(timeZone:string):boolean{
  try{new Intl.DateTimeFormat('en-CA',{timeZone});return true;}catch{return false;}
}

export interface ScheduleTiming {
  frequency?:unknown;
  timezone?:unknown;
  hour?:unknown;
  minute?:unknown;
  weekday?:unknown;
  day_of_month?:unknown;
}

/** Nächsten Planzeitpunkt strikt nach `after`; Sommer-/Winterzeit bleibt lokal stabil. */
export function nextScheduleRun(schedule:ScheduleTiming,after=new Date()):Date{
  const timeZone=text(schedule.timezone)||REPORTING_TIMEZONE;
  const hour=number(schedule.hour);const minute=number(schedule.minute);
  const frequency=text(schedule.frequency);
  const current=zonedParts(after,timeZone);
  const make=(year:number,month:number,day:number)=>localWallToUtc(year,month,day,hour,minute,timeZone);
  if(frequency==='monthly'){
    const wanted=Math.min(number(schedule.day_of_month)||1,28);
    for(let offset=0;offset<3;offset++){
      const base=new Date(Date.UTC(current.year,current.month-1+offset,1));
      const candidate=make(base.getUTCFullYear(),base.getUTCMonth()+1,wanted);
      if(candidate.valueOf()>after.valueOf())return candidate;
    }
  }
  if(frequency==='weekly'){
    const wanted=number(schedule.weekday)||1;
    const today=new Date(Date.UTC(current.year,current.month-1,current.day));
    for(let offset=0;offset<8;offset++){
      const day=new Date(today.valueOf()+offset*86400000);
      if((day.getUTCDay()||7)!==wanted)continue;
      const candidate=make(day.getUTCFullYear(),day.getUTCMonth()+1,day.getUTCDate());
      if(candidate.valueOf()>after.valueOf())return candidate;
    }
  }
  for(let offset=0;offset<3;offset++){
    const day=new Date(Date.UTC(current.year,current.month-1,current.day+offset));
    const candidate=make(day.getUTCFullYear(),day.getUTCMonth()+1,day.getUTCDate());
    if(candidate.valueOf()>after.valueOf())return candidate;
  }
  return new Date(after.valueOf()+86400000);
}

/** Berichtszeitraum des zuletzt abgeschlossenen Planungsintervalls. */
export function schedulePeriod(schedule:ScheduleTiming,now=new Date()):{from:string;to:string}{
  const parts=zonedParts(now,text(schedule.timezone)||REPORTING_TIMEZONE);
  const day=(value:Date)=>isoDay(value);
  if(text(schedule.frequency)==='monthly'){
    const first=new Date(Date.UTC(parts.year,parts.month-2,1));
    const last=new Date(Date.UTC(parts.year,parts.month-1,0));
    return {from:day(first),to:day(last)};
  }
  if(text(schedule.frequency)==='weekly'){
    const today=new Date(Date.UTC(parts.year,parts.month-1,parts.day));
    const jsWeekday=today.getUTCDay()||7;
    const thisMonday=new Date(today.valueOf()-(jsWeekday-1)*86400000);
    const previousMonday=new Date(thisMonday.valueOf()-7*86400000);
    return {from:day(previousMonday),to:day(new Date(previousMonday.valueOf()+6*86400000))};
  }
  const yesterday=new Date(Date.UTC(parts.year,parts.month-1,parts.day-1));
  return {from:day(yesterday),to:day(yesterday)};
}

function evaluationDescription(evaluation:Omit<ThresholdEvaluation,'description'>){
  const label=evaluation.label;
  const operator=evaluation.operator==='gt'?'größer oder gleich':'kleiner oder gleich';
  if(evaluation.mode==='absolute'){
    return `${label} liegt bei ${evaluation.value} und damit ${evaluation.operator==='gt'?'über':'unter'} dem festgelegten Grenzwert ${evaluation.threshold} (${operator}).`;
  }
  const change=evaluation.delta_percent??0;
  return `${label} hat sich gegenüber der Vorperiode um ${change.toFixed(1)} % verändert; die festgelegte Schwelle liegt bei ${evaluation.threshold} % (${operator}).`;
}

/** Reine Auswertung: registrierte Schwellenwerte gegen echte KPI-Werte. */
export function evaluateThresholds(
  kpis:readonly DashboardKpi[],
  thresholds:readonly Threshold[],
):ThresholdEvaluation[]{
  const byId=new Map(kpis.map(kpi=>[kpi.id,kpi]));
  return thresholds.filter(threshold=>threshold.enabled).flatMap(threshold=>{
    const kpi=byId.get(threshold.kpi_id);
    if(!kpi)return [];
    const deltaPercent=kpi.delta_percent===null?null:number(kpi.delta_percent);
    const compareValue=threshold.mode==='absolute'?number(kpi.value):Math.abs(deltaPercent??0);
    const direction=threshold.mode==='change'?(deltaPercent??0):number(kpi.value);
    const breached=threshold.operator==='gt'
      ?(threshold.mode==='absolute'?number(kpi.value)>threshold.threshold:(deltaPercent??0)>=threshold.threshold)
      :(threshold.mode==='absolute'?number(kpi.value)<threshold.threshold:(deltaPercent??0)<=-threshold.threshold);
    const deviation=threshold.mode==='absolute'
      ?number(kpi.value)-threshold.threshold
      :(deltaPercent??0)-(threshold.operator==='gt'?threshold.threshold:-threshold.threshold);
    const base={
      kpi_id:threshold.kpi_id,label:kpi.label,mode:threshold.mode,operator:threshold.operator,
      threshold:threshold.threshold,severity:threshold.severity,value:number(kpi.value),
      previous_value:number(kpi.previous_value),delta_percent:deltaPercent,
      breached,deviation:Math.round(deviation*100)/100,
      // `compareValue`/`direction` bleiben in der Fachbeschreibung explizit.
      description:'',
    };
    return [{...base,description:evaluationDescription(base),_compareValue:compareValue,_direction:direction}];
  }).map(({_compareValue:_ignored,_direction:_ignoredDirection,...evaluation})=>evaluation as ThresholdEvaluation);
}

/** Ampel aus Vorperiodenbewertung, aktiven Schwellenwerten und offenen Anomalien. */
export function buildManagementAmpel(
  dashboard:{generated_at?:string;filters:ReturnType<typeof reportingFilterResponse>;kpis:DashboardKpi[]},
  thresholds:readonly Threshold[],
  anomalies:readonly Row[],
):ManagementAmpel{
  const evaluations=evaluateThresholds(dashboard.kpis,thresholds);
  const breaches=new Map(evaluations.filter(entry=>entry.breached).map(entry=>[entry.kpi_id,entry]));
  const openAnomalies=new Map<string,Row[]>();
  for(const anomaly of anomalies){
    if(text(anomaly.status)!=='open')continue;
    const list=openAnomalies.get(text(anomaly.kpi_id))??[];
    list.push(anomaly);openAnomalies.set(text(anomaly.kpi_id),list);
  }
  const severityRank:Record<IntelligenceSeverity,number>={info:0,warning:1,critical:2};
  const levelRank={green:0,amber:1,red:2} as const;
  const items=dashboard.kpis.map(kpi=>{
    let level:ManagementItem['level']=kpi.bewertung==='verschlechterung'?'amber':'green';
    const reasons:string[]=[];
    if(kpi.bewertung==='verschlechterung')reasons.push(`Vorperiodenvergleich: ${kpi.label} ist um ${Math.abs(number(kpi.delta))} ${kpi.unit??''} schlechter geworden.`);
    const breach=breaches.get(kpi.id);
    if(breach){
      reasons.push(breach.description);
      level=levelRank[level]<levelRank[breach.severity==='critical'?'red':breach.severity==='warning'?'amber':'green']
        ?(breach.severity==='critical'?'red':breach.severity==='warning'?'amber':'green'):level;
    }
    const related=openAnomalies.get(kpi.id)??[];
    if(related.length){
      const worst=related.reduce<IntelligenceSeverity>((current,row)=>{
        const candidate=text(row.severity) as IntelligenceSeverity;
        return severityRank[candidate]>severityRank[current]?candidate:current;
      },'info');
      reasons.push(`${related.length} offene Anomalie(n), höchste Stufe ${worst}.`);
      if(worst==='critical')level='red';
      else if(level==='green')level='amber';
    }
    return {
      kpi_id:kpi.id,label:kpi.label,value:number(kpi.value),previous_value:number(kpi.previous_value),
      delta:number(kpi.delta),delta_percent:kpi.delta_percent,bewertung:kpi.bewertung,level,
      reasons,module:kpi.module,module_title:kpi.module_title,drilldown:kpi.drilldown,
    };
  });
  const counts={green:items.filter(item=>item.level==='green').length,
    amber:items.filter(item=>item.level==='amber').length,
    red:items.filter(item=>item.level==='red').length};
  const overall:ManagementAmpel['overall']=items.length===0?'keine_daten'
    :counts.red>0?'red':counts.amber>0?'amber':'green';
  return {generated_at:new Date().toISOString(),timezone:REPORTING_TIMEZONE,
    filters:dashboard.filters,overall,counts,items};
}

function toThreshold(row:Row):Threshold{
  return {id:text(row.id),tenant_id:text(row.tenant_id),kpi_id:text(row.kpi_id),
    mode:text(row.mode) as ThresholdMode,operator:text(row.operator) as ThresholdOperator,
    threshold:number(row.threshold),severity:text(row.severity) as IntelligenceSeverity,
    enabled:row.enabled===true,created_at:text(row.created_at),updated_at:text(row.updated_at)};
}

export async function loadThresholds(tenantId:string):Promise<Threshold[]>{
  const result=await query<Row>(`SELECT * FROM reporting_intelligence_thresholds
    WHERE tenant_id=$1 ORDER BY kpi_id,mode,operator`,[tenantId]);
  return result.rows.map(toThreshold);
}

export async function upsertThreshold(tenantId:string,userId:string,input:{
  kpi_id:string;mode:ThresholdMode;operator:ThresholdOperator;threshold:number;
  severity:IntelligenceSeverity;enabled:boolean;
}):Promise<Threshold>{
  const result=await query<Row>(`INSERT INTO reporting_intelligence_thresholds
      (id,tenant_id,kpi_id,mode,operator,threshold,severity,enabled,created_by,updated_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)
    ON CONFLICT (tenant_id,kpi_id,mode,operator) DO UPDATE SET
      threshold=EXCLUDED.threshold,severity=EXCLUDED.severity,enabled=EXCLUDED.enabled,
      updated_by=EXCLUDED.updated_by,updated_at=now()
    RETURNING *`,[randomUUID(),tenantId,input.kpi_id,input.mode,input.operator,input.threshold,
      input.severity,input.enabled,userId]);
  return toThreshold(result.rows[0]);
}

export async function setThresholdEnabled(tenantId:string,userId:string,id:string,enabled:boolean):Promise<Threshold|null>{
  const result=await query<Row>(`UPDATE reporting_intelligence_thresholds
    SET enabled=$3,updated_by=$4,updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *`,
    [tenantId,id,enabled,userId]);
  return result.rows[0]?toThreshold(result.rows[0]):null;
}

function authContextFromRow(row:Row):AuthUser{
  const grants=normalizePermissionGrants(row.permission_grants,row.permissions);
  return {
    id:text(row.id),tenantId:text(row.tenant_id),email:text(row.email),role:text(row.role),
    permissions:Array.isArray(row.permissions)?row.permissions.map(value=>text(value)):[],
    permissionGrants:grants,
    siteIds:Array.isArray(row.site_ids)?row.site_ids.map(value=>text(value)):[],
    isSystemAdmin:row.is_system_admin===true,
  };
}

export async function reportingUser(tenantId:string,userId:string):Promise<AuthUser|null>{
  const result=await query<Row>(`SELECT u.id,u.tenant_id,u.email,u.role,u.is_system_admin,
    COALESCE(array_agg(DISTINCT p.key) FILTER (WHERE p.key IS NOT NULL),'{}') AS permissions,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('code',p2.key,'scope',rp.scope))
      FROM role_permissions rp JOIN permissions p2 ON p2.id=rp.permission_id
      WHERE rp.role=u.role),'[]'::jsonb) AS permission_grants,
    COALESCE((SELECT array_agg(site_id) FROM user_sites
      WHERE tenant_id=u.tenant_id AND user_id=u.id),'{}') AS site_ids
    FROM users u LEFT JOIN role_permissions ur ON ur.role=u.role
    LEFT JOIN permissions p ON p.id=ur.permission_id
    WHERE u.tenant_id=$1 AND u.id=$2 GROUP BY u.id`,[tenantId,userId]);
  return result.rows[0]?authContextFromRow(result.rows[0]):null;
}

function authorizationContext(user:AuthUser):AuthorizationContext{
  return {userId:user.id,tenantId:user.tenantId,role:user.role,
    isSystemAdmin:user.isSystemAdmin===true,siteIds:user.siteIds??[],
    grants:user.permissionGrants??[]};
}

export function canReadModule(user:AuthUser,slug:ReportingModuleSlug):boolean{
  return canUsePermission(authorizationContext(user),REPORTING_MODULE_PERMISSIONS[slug],
    REPORTING_MODULE_SCOPES[slug]);
}

export function visibleModules(user:AuthUser,requested?:readonly string[]):ReportingModuleSlug[]{
  const allowed=REPORTING_MODULES.filter(module=>canReadModule(user,module.slug)).map(module=>module.slug);
  if(!requested)return allowed;
  const wanted=new Set(requested);
  return allowed.filter(slug=>wanted.has(slug));
}

export function customerDocumentsVisible(user:AuthUser):boolean{
  const grants=user.permissionGrants??[];
  const scope=effectivePermissionScope(grants,'customer_documents:read',
    {role:user.role,isSystemAdmin:user.isSystemAdmin===true});
  return (scope==='tenant'||scope==='system')&&canAccessResource(authorizationContext(user),scope,
    {tenantId:user.tenantId,siteId:null});
}

function siteScopeFor(user:AuthUser,slug:ReportingModuleSlug):string[]|null{
  return reportingSiteScope(user,REPORTING_MODULE_PERMISSIONS[slug]);
}

type DashboardSource={
  generated_at?:string;filters:ReturnType<typeof reportingFilterResponse>;kpis:DashboardKpi[];
};

async function dashboardFor(
  tenantId:string,filters:ReportingFilters,user:AuthUser|null,visible:readonly ReportingModuleSlug[],
  run:QueryRun,
):Promise<DashboardSource>{
  return reportingDashboard(filters,tenantId,
    slug=>user?siteScopeFor(user,slug):null,
    user?customerDocumentsVisible(user):false,
    run,visible);
}

/** Management-Ampel aus echten KPIs, Regeln und offenen Anomalien. */
export async function managementAmpel(
  tenantId:string,filters:ReportingFilters,user:AuthUser,visible:readonly ReportingModuleSlug[],
  run:QueryRun=query,
):Promise<ManagementAmpel>{
  const [dashboard,thresholds,anomalies]=await Promise.all([
    dashboardFor(tenantId,filters,user,visible,run),
    loadThresholds(tenantId),
    listAnomalies(tenantId,{status:'open',page_size:500,
      site_scope:reportingSiteScope(user,'reporting_intelligence:read')}),
  ]);
  return buildManagementAmpel(dashboard,thresholds,anomalies.rows);
}

/**
 * Hintergrundläufe handeln im Namen eines realen, berechtigten Benutzers des
 * Mandanten. Es gibt bewusst keinen Admin-Bypass: nur Module, die dieser
 * Benutzer fachlich lesen darf, fließen in Erkennung und Berichte ein.
 */
export async function reportingAutomationUser(tenantId:string):Promise<AuthUser|null>{
  const row=(await query<Row>(`SELECT u.id,u.tenant_id,u.email,u.role,u.is_system_admin,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('code',p.key,'scope',rp.scope))
        FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id
        WHERE rp.role=u.role),'[]'::jsonb) AS permission_grants,
      COALESCE((SELECT array_agg(site_id) FROM user_sites
        WHERE tenant_id=u.tenant_id AND user_id=u.id),'{}') AS site_ids
    FROM users u
    WHERE u.tenant_id=$1
      AND EXISTS (SELECT 1 FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id
        WHERE rp.role=u.role AND p.key='reporting_intelligence:read')
      AND EXISTS (SELECT 1 FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id
        WHERE rp.role=u.role AND p.key='reports:read')
    ORDER BY CASE u.role WHEN 'reporting_manager' THEN 0 WHEN 'admin' THEN 1
      WHEN 'superadmin' THEN 2 ELSE 3 END,u.email LIMIT 1`,[tenantId])).rows[0];
  return row?authContextFromRow({...row,permissions:[]}):null;
}

export async function detectAnomalies(
  tenantId:string,filters:ReportingFilters,user:AuthUser|null,visible:readonly ReportingModuleSlug[],
  run:QueryRun=query,
):Promise<Row[]>{
  const thresholds=await loadThresholds(tenantId);
  if(thresholds.length===0)return [];
  const dashboard=await dashboardFor(tenantId,filters,user,visible,run);
  const evaluations=evaluateThresholds(dashboard.kpis,thresholds).filter(entry=>entry.breached);
  const titleById=new Map(dashboard.kpis.map(kpi=>[kpi.id,kpi.label]));
  const detected:Row[]=[];
  for(const evaluation of evaluations){
    const threshold=thresholds.find(entry=>entry.kpi_id===evaluation.kpi_id&&entry.mode===evaluation.mode
      &&entry.operator===evaluation.operator);
    if(!threshold)continue;
    const kpi=dashboard.kpis.find(entry=>entry.id===evaluation.kpi_id);
    const sourceKey=`anomaly:${threshold.id}:${filters.from}:${filters.to}`;
    const result=await run(`INSERT INTO reporting_intelligence_anomalies
        (id,tenant_id,threshold_id,kpi_id,module,severity,title,description,value,previous_value,
         threshold,mode,operator,delta_percent,period_from,period_to,status,source_key,details)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'open',$17,$18::jsonb)
      ON CONFLICT (tenant_id,source_key) DO UPDATE SET
        value=EXCLUDED.value,previous_value=EXCLUDED.previous_value,threshold=EXCLUDED.threshold,
        delta_percent=EXCLUDED.delta_percent,severity=EXCLUDED.severity,
        description=EXCLUDED.description,last_detected_at=now(),
        status=CASE WHEN reporting_intelligence_anomalies.status='resolved' THEN 'open'
          ELSE reporting_intelligence_anomalies.status END,
        resolved_at=CASE WHEN reporting_intelligence_anomalies.status='resolved' THEN NULL
          ELSE reporting_intelligence_anomalies.resolved_at END
      RETURNING *`,[randomUUID(),tenantId,threshold.id,evaluation.kpi_id,kpi?.module??'system',
        evaluation.severity,`Auffälligkeit: ${titleById.get(evaluation.kpi_id)??evaluation.kpi_id}`,
        evaluation.description,evaluation.value,evaluation.previous_value,evaluation.threshold,
        evaluation.mode,evaluation.operator,evaluation.delta_percent,filters.from,filters.to,
        sourceKey,JSON.stringify({generated_at:new Date().toISOString(),filters:reportingFilterResponse(filters),
          evaluation})]);
    if(result.rows[0])detected.push(result.rows[0]);
  }
  return detected;
}

export async function listAnomalies(tenantId:string,options:{
  status?:string;severity?:string;kpi_id?:string;kpi_ids?:readonly string[];
  from_page?:number;page_size?:number;site_scope?:string[]|null;
}){
  const page=options.from_page??1;const pageSize=options.page_size??25;
  const clauses=['tenant_id=$1'];const values:unknown[]=[tenantId];
  const push=(value:string,clause:(parameter:string)=>string)=>{values.push(value);clauses.push(clause(`$${values.length}`));};
  if(options.status)push(options.status,parameter=>`status=${parameter}`);
  if(options.severity)push(options.severity,parameter=>`severity=${parameter}`);
  if(options.kpi_id)push(options.kpi_id,parameter=>`kpi_id=${parameter}`);
  if(options.kpi_ids){
    values.push([...options.kpi_ids]);
    clauses.push(`kpi_id=ANY($${values.length}::text[])`);
  }
  if(options.site_scope){
    values.push(options.site_scope);
    clauses.push(`(site_id IS NULL OR site_id=ANY($${values.length}::uuid[]))`);
  }
  const where=clauses.join(' AND ');
  const [rows,total]=await Promise.all([
    query<Row>(`SELECT * FROM reporting_intelligence_anomalies WHERE ${where}
      ORDER BY last_detected_at DESC,id DESC LIMIT $${values.length+1} OFFSET $${values.length+2}`,
      [...values,pageSize,(page-1)*pageSize]),
    query<Row>(`SELECT COUNT(*)::integer AS total FROM reporting_intelligence_anomalies WHERE ${where}`,values),
  ]);
  const totalCount=number(total.rows[0]?.total);
  return {rows:rows.rows,total:totalCount,page,page_size:pageSize,page_count:Math.max(1,Math.ceil(totalCount/pageSize))};
}

export async function updateAnomalyStatus(tenantId:string,userId:string,id:string,status:'acknowledged'|'resolved',note?:string){
  const result=await query<Row>(`UPDATE reporting_intelligence_anomalies SET status=$3,
    acknowledged_by=CASE WHEN $3='acknowledged' THEN $4 ELSE acknowledged_by END,
    resolved_at=CASE WHEN $3='resolved' THEN now() ELSE resolved_at END,
    details=details||$5::jsonb
    WHERE tenant_id=$1 AND id=$2 AND status<>'resolved' RETURNING *`,
    [tenantId,id,status,userId,JSON.stringify({status_note:note??null,status_changed_at:new Date().toISOString()})]);
  return result.rows[0]??null;
}

export interface TrendPoint {label:string;value:number}
export interface TrendResponse {
  module:ReportingModuleSlug;filters:ReturnType<typeof reportingFilterResponse>;
  series:TrendPoint[];analysis:{
    data_points:number;trend:'steigend'|'fallend'|'stabil'|'unzureichend';
    slope:number;intercept:number;r_squared:number|null;
    forecast:{label:string;value:number;lower:number;upper:number}[];
    message:string;
  };
}

/** Lineare Regression über echte Tageswerte; keine erfundenen Vergleichsreihen. */
export async function trendAnalysis(
  tenantId:string,slug:ReportingModuleSlug,filters:ReportingFilters,user:AuthUser|null,run:QueryRun=query,
):Promise<TrendResponse>{
  const dataset=reportingQuery(slug,tenantId,{...filters,view:'zeitraum',page:1},
    siteScopeForAuthorized(user,slug),undefined,user?customerDocumentsVisible(user):false);
  const result=await run(dataset.dayText,dataset.aggregateValues);
  const series=result.rows.map(row=>({label:text(row.label),value:number(row.value)}))
    .sort((a,b)=>a.label.localeCompare(b.label));
  const points=series.length;
  if(points<7){
    return {module:slug,filters:reportingFilterResponse(filters),series,analysis:{
      data_points:points,trend:'unzureichend',slope:0,intercept:0,r_squared:null,forecast:[],
      message:`Für eine Prognose werden mindestens sieben auswertbare Kalendertage benötigt; vorhanden: ${points}.`,
    }};
  }
  const xs=series.map((_point,index)=>index+1);
  const ys=series.map(point=>point.value);
  const meanX=xs.reduce((sum,value)=>sum+value,0)/points;
  const meanY=ys.reduce((sum,value)=>sum+value,0)/points;
  const denominator=xs.reduce((sum,value)=>sum+(value-meanX)**2,0);
  const slope=denominator===0?0:xs.reduce((sum,value,index)=>sum+(value-meanX)*(ys[index]-meanY),0)/denominator;
  const intercept=meanY-slope*meanX;
  const residuals=ys.map((value,index)=>value-(intercept+slope*xs[index]));
  const residualStd=Math.sqrt(residuals.reduce((sum,value)=>sum+value**2,0)/points);
  const totalVariance=ys.reduce((sum,value)=>sum+(value-meanY)**2,0);
  const rSquared=totalVariance===0?null:Math.max(0,1-residuals.reduce((sum,value)=>sum+value**2,0)/totalVariance);
  const trend:TrendResponse['analysis']['trend']=Math.abs(slope)<0.05?'stabil':slope>0?'steigend':'fallend';
  const last=series[series.length-1].label;
  const forecast=Array.from({length:7},(_unused,index)=>{
    const step=points+index+1;
    const value=Math.max(0,Math.round(intercept+slope*step));
    const margin=Math.round(1.96*residualStd*Math.sqrt(1+1/points+(step-meanX)**2/denominator));
    const date=new Date(`${last}T00:00:00.000Z`);
    date.setUTCDate(date.getUTCDate()+index+1);
    return {label:isoDay(date),value,lower:Math.max(0,value-margin),upper:value+margin};
  });
  return {module:slug,filters:reportingFilterResponse(filters),series,analysis:{
    data_points:points,trend,slope:Math.round(slope*1000)/1000,intercept:Math.round(intercept*1000)/1000,
    r_squared:rSquared===null?null:Math.round(rSquared*1000)/1000,forecast,
    message:`Prognose aus ${points} realen Kalendertagen (lineare Regression, 95%-Streuband). Die Werte sind statistische Erwartungen, keine zugesicherten Zukunftswerte.`,
  }};
}

function siteScopeForAuthorized(user:AuthUser|null,slug:ReportingModuleSlug):string[]|null{
  return user?siteScopeFor(user,slug):null;
}

export interface BenchmarkRow {
  key:string;label:string;value:number;share:number;average:number;median:number;
  rank:number;delta_percent:number|null;drilldown:string;
}

export async function benchmark(
  tenantId:string,slug:ReportingModuleSlug,dimension:'site'|'customer',filters:ReportingFilters,
  user:AuthUser|null,run:QueryRun=query,
){
  const dataset=reportingQuery(slug,tenantId,{...filters,view:'zeitraum',page:1},
    siteScopeForAuthorized(user,slug),undefined,user?customerDocumentsVisible(user):false);
  const groupedText=dimension==='site'?dataset.siteText:dataset.customerText;
  const result=await run(groupedText,dataset.aggregateValues);
  const raw=result.rows.map(row=>({key:text(row.key),label:text(row.label),value:number(row.value)}))
    .filter(row=>row.key&&row.key!=='null');
  const total=raw.reduce((sum,row)=>sum+row.value,0);
  const sorted=[...raw].sort((a,b)=>a.value-b.value);
  const median=sorted.length===0?0:sorted.length%2===1
    ?sorted[(sorted.length-1)/2].value
    :(sorted[sorted.length/2-1].value+sorted[sorted.length/2].value)/2;
  const average=raw.length===0?0:Math.round(total/raw.length*100)/100;
  const rows:BenchmarkRow[]=[...raw].sort((a,b)=>b.value-a.value||a.label.localeCompare(b.label))
    .map((row,index)=>{
      const params=new URLSearchParams();
      const response=reportingFilterResponse({...filters,view:'zeitraum'});
      for(const [key,value] of Object.entries(response)){
        if(value===null||value===undefined||value===''||value===false)continue;
        if(['page','page_size'].includes(key))continue;
        params.set(key,String(value));
      }
      params.set('module',slug);
      params.set(dimension==='site'?'site_id':'customer_id',row.key);
      return {...row,share:total?Math.round(row.value/total*1000)/10:0,
        average,median,rank:index+1,
        delta_percent:average?Math.round((row.value-average)/average*1000)/10:null,
        drilldown:`/api/v1/reports/center/modules/${slug}?${params.toString()}`};
    });
  return {module:slug,dimension,filters:reportingFilterResponse(filters),
    rows,summary:{total,groups:rows.length,average,median}};
}

interface CheckResult {
  check_key:string;entity_type:string;entity_id:string;severity:IntelligenceSeverity;
  title:string;description:string;site_id:string|null;details:Row;
}

async function collectQualityChecks(tenantId:string,run:QueryRun):Promise<CheckResult[]>{
  const checks:CheckResult[]=[];
  const push=(rows:Row[],check:Omit<CheckResult,'entity_id'|'site_id'|'details'>)=>{
    for(const row of rows)checks.push({...check,entity_id:text(row.id),
      site_id:row.site_id?text(row.site_id):null,
      details:{name:text(row.name??row.title??row.code??''),created_at:row.created_at??null}});
  };
  push((await run(`SELECT e.id,NULL::uuid AS site_id,e.name,e.created_at FROM employees e
    WHERE e.tenant_id=$1 AND e.employment_status IN ('active','probation')
      AND NOT EXISTS (SELECT 1 FROM employee_object_assignments ea
        WHERE ea.tenant_id=e.tenant_id AND ea.employee_id=e.id
          AND ea.starts_on<=(now() AT TIME ZONE 'Europe/Berlin')::date
          AND (ea.ends_on IS NULL OR ea.ends_on>=(now() AT TIME ZONE 'Europe/Berlin')::date))
    ORDER BY e.name LIMIT 200`,[tenantId])).rows,{
    check_key:'employee_without_site',entity_type:'employee',severity:'warning',
    title:'Aktive Person ohne gültige Objektzuordnung',
    description:'Die Person ist aktiv, besitzt aber keine im aktuellen Zeitraum gültige Objektzuordnung.',
  });
  push((await run(`${qualificationStatesCte('$1')}
    SELECT s.qualification_id AS id,s.code AS name,(SELECT ea.site_id FROM employee_object_assignments ea
      WHERE ea.tenant_id=$1 AND ea.employee_id=s.employee_id
        AND ea.starts_on<=(now() AT TIME ZONE 'Europe/Berlin')::date
        AND (ea.ends_on IS NULL OR ea.ends_on>=(now() AT TIME ZONE 'Europe/Berlin')::date)
      ORDER BY ea.primary_assignment DESC,ea.starts_on DESC LIMIT 1) AS site_id,NULL::timestamptz AS created_at
    FROM states s WHERE s.computed_status IN ('missing_evidence','awaiting_review','expired','revoked','invalid')
    ORDER BY s.qualification_id LIMIT 200`,[tenantId])).rows,{
    check_key:'qualification_state_problem',entity_type:'qualification',severity:'critical',
    title:'Qualifikationsnachweis unvollständig',
    description:'Die gemeinsame Qualifikationsstatusdomäne weist einen Nachweis-, Ablauf-, Widerrufs- oder Freigabefehler aus.',
  });
  push((await run(`SELECT d.id,d.site_id,d.title,d.created_at FROM dms_documents d
    WHERE d.tenant_id=$1 AND d.document_status='active' AND d.valid_until IS NULL
      AND d.review_on IS NULL AND d.next_review_on IS NULL
    ORDER BY d.created_at DESC LIMIT 200`,[tenantId])).rows,{
    check_key:'document_without_review',entity_type:'document',severity:'info',
    title:'Dokument ohne Gültigkeits- oder Prüffrist',
    description:'Für das aktive Dokument ist weder ein Gültigkeitsende noch eine Prüffrist hinterlegt.',
  });
  push((await run(`SELECT m.id,m.site_id,m.title,m.created_at FROM operations_measures m
    WHERE m.tenant_id=$1 AND m.status NOT IN ('done','cancelled') AND m.due_at<now()
    ORDER BY m.due_at ASC LIMIT 200`,[tenantId])).rows,{
    check_key:'measure_overdue',entity_type:'measure',severity:'warning',
    title:'Maßnahme überfällig',
    description:'Die Maßnahme ist noch offen, ihr Fälligkeitszeitpunkt liegt jedoch in der Vergangenheit.',
  });
  push((await run(`SELECT a.id,NULL::uuid AS site_id,a.description AS name,a.triggered_at AS created_at
    FROM alarms a WHERE a.tenant_id=$1 AND a.site_id IS NULL
      AND a.status IN ('open','acknowledged','escalated')
    ORDER BY a.triggered_at DESC LIMIT 200`,[tenantId])).rows,{
    check_key:'alarm_without_site',entity_type:'alarm',severity:'warning',
    title:'Offener Alarm ohne Objektbezug',
    description:'Ein offener Alarm besitzt kein Objekt und kann daher keinem Standort eindeutig zugeordnet werden.',
  });
  return checks;
}

export async function scanDataQuality(tenantId:string,run:QueryRun=query):Promise<Row[]>{
  const checks=await collectQualityChecks(tenantId,run);
  const upserted:Row[]=[];
  for(const check of checks){
    const sourceKey=`quality:${check.check_key}:${check.entity_type}:${check.entity_id}`;
    const result=await run(`INSERT INTO reporting_data_quality_findings
        (id,tenant_id,check_key,entity_type,entity_id,severity,title,description,status,source_key,site_id,details)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'open',$9,$10,$11::jsonb)
      ON CONFLICT (tenant_id,source_key) DO UPDATE SET
        severity=EXCLUDED.severity,title=EXCLUDED.title,description=EXCLUDED.description,
        site_id=EXCLUDED.site_id,details=EXCLUDED.details,last_detected_at=now(),
        status=CASE WHEN reporting_data_quality_findings.status='resolved' THEN 'open'
          ELSE reporting_data_quality_findings.status END,
        resolved_at=CASE WHEN reporting_data_quality_findings.status='resolved' THEN NULL
          ELSE reporting_data_quality_findings.resolved_at END
      RETURNING *`,[randomUUID(),tenantId,check.check_key,check.entity_type,check.entity_id,
        check.severity,check.title,check.description,sourceKey,check.site_id,JSON.stringify(check.details)]);
    if(result.rows[0])upserted.push(result.rows[0]);
  }
  return upserted;
}

export async function listQualityFindings(tenantId:string,options:{
  status?:string;severity?:string;check_key?:string;page?:number;page_size?:number;site_scope?:string[]|null;
}){
  const page=options.page??1;const pageSize=options.page_size??25;
  const clauses=['tenant_id=$1'];const values:unknown[]=[tenantId];
  const add=(value:string,clause:(parameter:string)=>string)=>{values.push(value);clauses.push(clause(`$${values.length}`));};
  if(options.status)add(options.status,parameter=>`status=${parameter}`);
  if(options.severity)add(options.severity,parameter=>`severity=${parameter}`);
  if(options.check_key)add(options.check_key,parameter=>`check_key=${parameter}`);
  if(options.site_scope){
    values.push(options.site_scope);
    clauses.push(`(site_id IS NULL OR site_id=ANY($${values.length}::uuid[]))`);
  }
  const where=clauses.join(' AND ');
  const [rows,total]=await Promise.all([
    query<Row>(`SELECT * FROM reporting_data_quality_findings WHERE ${where}
      ORDER BY last_detected_at DESC,id DESC LIMIT $${values.length+1} OFFSET $${values.length+2}`,
      [...values,pageSize,(page-1)*pageSize]),
    query<Row>(`SELECT COUNT(*)::integer AS total FROM reporting_data_quality_findings WHERE ${where}`,values),
  ]);
  const totalCount=number(total.rows[0]?.total);
  return {rows:rows.rows,total:totalCount,page,page_size:pageSize,
    page_count:Math.max(1,Math.ceil(totalCount/pageSize))};
}

export async function updateQualityStatus(tenantId:string,userId:string,id:string,
  status:'acknowledged'|'resolved',measureId?:string){
  const result=await query<Row>(`UPDATE reporting_data_quality_findings SET status=$3,
    measure_id=COALESCE($4::uuid,measure_id),resolved_by=CASE WHEN $3='resolved' THEN $5 ELSE resolved_by END,
    resolved_at=CASE WHEN $3='resolved' THEN now() ELSE resolved_at END
    WHERE tenant_id=$1 AND id=$2 AND status<>'resolved' RETURNING *`,
    [tenantId,id,status,measureId??null,userId]);
  return result.rows[0]??null;
}

export async function createMeasureFromSource(tenantId:string,userId:string,input:{
  title:string;description?:string;module:string;priority:string;due_at?:string|null;site_id?:string|null;
  source_type:'reporting_anomaly'|'reporting_quality';source_id:string;
}){
  const sourceKey=`${input.source_type}:${input.source_id}`;
  const table=input.source_type==='reporting_anomaly'?'reporting_intelligence_anomalies':'reporting_data_quality_findings';
  const source=(await query<Row>(`SELECT id,site_id,status FROM ${table} WHERE tenant_id=$1 AND id=$2`,
    [tenantId,input.source_id])).rows[0];
  if(!source)throw Object.assign(new Error('Quelle nicht gefunden'),{status:404});
  if(text(source.status)==='resolved')throw Object.assign(new Error('Aufgelöste Ursache kann keine neue Maßnahme auslösen'),{status:409});
  const result=await query<Row>(`INSERT INTO operations_measures
      (id,tenant_id,title,description,module,priority,status,site_id,due_at,source_type,source_id,source_key,created_by,updated_by)
    VALUES ($1,$2,$3,$4,$5,$6,'open',$7,$8,$9,$10,$11,$12,$12)
    ON CONFLICT (tenant_id,source_key) WHERE source_key IS NOT NULL DO UPDATE SET
      title=EXCLUDED.title,description=EXCLUDED.description,priority=EXCLUDED.priority,
      due_at=EXCLUDED.due_at,updated_by=EXCLUDED.updated_by,updated_at=now()
    RETURNING *`,[randomUUID(),tenantId,input.title,input.description??null,input.module,input.priority,
      input.site_id??source.site_id??null,input.due_at??null,input.source_type,input.source_id,
      sourceKey,userId]);
  return result.rows[0];
}

export async function listIntelligenceMeasures(tenantId:string,options:{
  status?:string;page?:number;page_size?:number;site_scope?:string[]|null;
}){
  const page=options.page??1;const pageSize=options.page_size??25;
  const clauses=["tenant_id=$1","source_type IN ('reporting_anomaly','reporting_quality')"];
  const values:unknown[]=[tenantId];
  if(options.status){values.push(options.status);clauses.push(`status=$${values.length}`);}
  if(options.site_scope){
    values.push(options.site_scope);
    clauses.push(`(site_id IS NULL OR site_id=ANY($${values.length}::uuid[]))`);
  }
  const where=clauses.join(' AND ');
  const [rows,total]=await Promise.all([
    query<Row>(`SELECT * FROM operations_measures WHERE ${where}
      ORDER BY created_at DESC,id DESC LIMIT $${values.length+1} OFFSET $${values.length+2}`,
      [...values,pageSize,(page-1)*pageSize]),
    query<Row>(`SELECT COUNT(*)::integer AS total FROM operations_measures WHERE ${where}`,values),
  ]);
  const totalCount=number(total.rows[0]?.total);
  return {rows:rows.rows,total:totalCount,page,page_size:pageSize,
    page_count:Math.max(1,Math.ceil(totalCount/pageSize))};
}

export interface ScheduleInput {
  name:string;modules:string[];format:'pdf'|'csv'|'xlsx';frequency:'daily'|'weekly'|'monthly';
  hour:number;minute:number;weekday?:number|null;day_of_month?:number|null;timezone:string;
  filters:Record<string,unknown>;recipient_user_ids:string[];site_id?:string|null;enabled:boolean;
}

function parseStoredFilters(value:unknown):ReportingFilters{
  return parseReportingFilters(value&&typeof value==='object'&&!Array.isArray(value)
    ?value as Record<string,unknown>:{});
}

export async function createSchedule(tenantId:string,userId:string,sessionId:string,input:ScheduleInput){
  const filters=parseStoredFilters(input.filters);
  const nextRunAt=input.enabled?nextScheduleRun({...input,frequency:input.frequency}):null;
  const result=await query<Row>(`INSERT INTO reporting_schedules
      (id,tenant_id,name,modules,format,frequency,hour,minute,weekday,day_of_month,timezone,filters,
       recipient_user_ids,site_id,enabled,next_run_at,created_by,created_session_id)
    VALUES ($1,$2,$3,$4::text[],$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::uuid[],$14,$15,$16,$17,$18)
    RETURNING *`,[randomUUID(),tenantId,input.name,input.modules,input.format,input.frequency,
      input.hour,input.minute,input.weekday??null,input.day_of_month??null,input.timezone,
      JSON.stringify(reportingFilterResponse(filters)),input.recipient_user_ids,input.site_id??null,
      input.enabled,nextRunAt?.toISOString()??null,userId,sessionId]);
  return result.rows[0];
}

export async function updateSchedule(tenantId:string,userId:string,id:string,input:ScheduleInput){
  const filters=parseStoredFilters(input.filters);
  const current=(await query<Row>('SELECT * FROM reporting_schedules WHERE tenant_id=$1 AND id=$2',
    [tenantId,id])).rows[0];
  if(!current)return null;
  const nextRunAt=input.enabled?nextScheduleRun({...input,frequency:input.frequency}):null;
  const result=await query<Row>(`UPDATE reporting_schedules SET name=$3,modules=$4::text[],format=$5,
    frequency=$6,hour=$7,minute=$8,weekday=$9,day_of_month=$10,timezone=$11,filters=$12::jsonb,
    recipient_user_ids=$13::uuid[],site_id=$14,enabled=$15,next_run_at=$16,updated_by=$17,updated_at=now()
    WHERE tenant_id=$1 AND id=$2 RETURNING *`,[tenantId,id,input.name,input.modules,input.format,
      input.frequency,input.hour,input.minute,input.weekday??null,input.day_of_month??null,
      input.timezone,JSON.stringify(reportingFilterResponse(filters)),input.recipient_user_ids,
      input.site_id??null,input.enabled,nextRunAt?.toISOString()??null,userId]);
  return result.rows[0]??null;
}

export async function deleteSchedule(tenantId:string,id:string):Promise<boolean>{
  const result=await query<Row>('DELETE FROM reporting_schedules WHERE tenant_id=$1 AND id=$2',[tenantId,id]);
  return (result.rowCount??0)>0;
}

export async function listSchedules(tenantId:string){
  const result=await query<Row>(`SELECT s.*,(SELECT COUNT(*)::integer FROM reporting_schedule_runs r
    WHERE r.tenant_id=s.tenant_id AND r.schedule_id=s.id) AS run_count
    FROM reporting_schedules s WHERE s.tenant_id=$1 ORDER BY s.name ASC`,[tenantId]);
  return result.rows;
}

export async function listScheduleRuns(tenantId:string,scheduleId?:string,limit=100){
  const result=await query<Row>(`SELECT * FROM reporting_schedule_runs
    WHERE tenant_id=$1 AND ($2::uuid IS NULL OR schedule_id=$2::uuid)
    ORDER BY created_at DESC LIMIT $3`,[tenantId,scheduleId??null,Math.min(Math.max(limit,1),500)]);
  return result.rows;
}

export async function enqueueRun(tenantId:string,scheduleId:string,period:{from:string;to:string},idempotencyKey:string){
  const result=await query<Row>(`INSERT INTO reporting_schedule_runs
      (id,tenant_id,schedule_id,idempotency_key,status,period_from,period_to,details)
    VALUES ($1,$2,$3,$4,'queued',$5,$6,$7::jsonb)
    ON CONFLICT (tenant_id,idempotency_key) DO NOTHING RETURNING *`,
    [randomUUID(),tenantId,scheduleId,idempotencyKey,period.from,period.to,
      JSON.stringify({created_at:new Date().toISOString()})]);
  if(result.rows[0])await query(`UPDATE reporting_schedules SET last_status='queued',updated_at=now()
    WHERE tenant_id=$1 AND id=$2`,[tenantId,scheduleId]);
  return result.rows[0]??null;
}

function barChart(lines:string[],title:string,series:{label:string;value:number}[]){
  const max=Math.max(1,...series.map(point=>point.value));
  lines.push(title,...(series.length?series.map(point=>{
    const width=Math.max(1,Math.round(point.value/max*40));
    return `${point.label.padEnd(12)} ${String(point.value).padStart(6)} | ${'#'.repeat(width)}`;
  }):['Keine Daten im gewählten Zeitraum.']),'');
}

function reportLines(input:{
  scheduleName:string;format:string;filters:ReturnType<typeof reportingFilterResponse>;
  dashboards:DashboardSource[];charts:{slug:string;title:string;series:TrendPoint[]}[];
  anomalies:Row[];measures:Row[];sources:string[];
}){
  const lines:string[]=[
    'Reporting Intelligence & Management Center',
    `Bericht: ${input.scheduleName}`,
    `Zeitraum: ${input.filters.from} bis ${input.filters.to} · Betrachtung: ${input.filters.view}`,
    `Stichtag: ${input.filters.as_of||'—'} · Zeitzone: ${REPORTING_TIMEZONE}`,
    '',
    'Zusammenfassung',
    `Ausgewertete Module: ${input.dashboards.length}`,
    `Kennzahlen: ${input.dashboards.reduce((sum,entry)=>sum+entry.kpis.length,0)}`,
    `Offene Auffälligkeiten im Bericht: ${input.anomalies.filter(row=>text(row.status)!=='resolved').length}`,
    `Offene Maßnahmen im Bericht: ${input.measures.filter(row=>!['done','cancelled'].includes(text(row.status))).length}`,
    '',
    'Kennzahlen',
  ];
  for(const dashboard of input.dashboards){
    for(const kpi of dashboard.kpis){
      lines.push(`${kpi.label}: ${kpi.value} ${kpi.unit??''} (Vorperiode ${kpi.previous_value}, ${kpi.bewertung})`);
      lines.push(`  Definition: ${kpi.definition}`);
    }
  }
  lines.push('');
  for(const chart of input.charts)barChart(lines,chart.title,chart.series);
  lines.push('Auffälligkeiten');
  lines.push(...(input.anomalies.length?input.anomalies.map(row=>
    `- ${text(row.title)} | ${text(row.severity)} | ${text(row.status)} | ${text(row.description)}`):['Keine erfassten Auffälligkeiten.']));
  lines.push('','Maßnahmen');
  lines.push(...(input.measures.length?input.measures.map(row=>
    `- ${text(row.title)} | ${text(row.priority)} | ${text(row.status)} | Fällig: ${text(row.due_at??'—')}`):['Keine offenen Maßnahmen.']));
  lines.push('','Quellen');
  lines.push(...input.sources.map(source=>`- ${source}`));
  lines.push('','Erzeugt aus den berechtigten Fachdaten des Mandanten. Keine Beispieldaten.');
  return lines;
}

async function storeGeneratedPdf(input:{
  tenantId:string;userId:string;sessionId:string;siteId:string|null;title:string;filename:string;content:Buffer;
}){
  const documentId=randomUUID();const versionId=randomUUID();
  const objectKey=`${input.tenantId}/${documentId}/${versionId}`;
  await dmsStorage.put(objectKey,input.content,'application/pdf');
  let lifecycle='available';let rejection='';
  try{
    const scan=await dmsScanner.scan(input.content);
    if(!scan.clean){lifecycle='rejected';rejection='malware';}
  }catch{
    lifecycle='rejected';rejection='scan_provider_error';
  }
  if(lifecycle==='rejected'){
    await dmsStorage.delete(objectKey).catch(()=>undefined);
    throw Object.assign(new Error(`Generierter Bericht wurde vom Virenscan abgelehnt (${rejection})`),{status:502});
  }
  const digest=sha256(input.content);
  await query(`INSERT INTO dms_documents
      (id,tenant_id,site_id,title,description,document_number,document_type,approval_status,
       approved_by,approved_at,created_by,created_session_id)
    VALUES ($1,$2,$3,$4,$5,$6,'reporting_intelligence','approved',$7,now(),$7,$8)`,
    [documentId,input.tenantId,input.siteId,input.title,
      'Automatisch aus berechtigten Reporting-Daten erzeugt',null,input.userId,input.sessionId]);
  await query(`INSERT INTO dms_versions
      (id,tenant_id,document_id,version_no,object_key,size_bytes,content_type,original_filename,
       sha256,lifecycle_state,uploaded_by,uploaded_session_id,scanned_at)
    VALUES ($1,$2,$3,1,$4,$5,'application/pdf',$6,$7,'available',$8,$9,now())`,
    [versionId,input.tenantId,documentId,objectKey,input.content.byteLength,input.filename,digest,
      input.userId,input.sessionId]);
  await query(`UPDATE dms_documents SET approved_version_id=$3 WHERE tenant_id=$1 AND id=$2`,
    [input.tenantId,documentId,versionId]);
  return {documentId,versionId,sha256:digest,sizeBytes:input.content.byteLength};
}

export async function runSchedule(tenantId:string,runId:string):Promise<Row>{
  return withTenantContext(tenantId,async()=>{
    const runRow=(await query<Row>(`SELECT r.*,s.name,s.modules,s.format,s.filters,s.site_id,
      s.created_by,s.created_session_id,s.recipient_user_ids
      FROM reporting_schedule_runs r JOIN reporting_schedules s
        ON s.tenant_id=r.tenant_id AND s.id=r.schedule_id
      WHERE r.tenant_id=$1 AND r.id=$2`,[tenantId,runId])).rows[0];
    if(!runRow)throw Object.assign(new Error('Berichtlauf nicht gefunden'),{status:404});
    const attempts=number(runRow.attempts)+1;
    const claimed=(await query<Row>(`UPDATE reporting_schedule_runs
      SET status='running',attempts=$3,started_at=now(),error_message=NULL
      WHERE tenant_id=$1 AND id=$2 AND status IN ('queued','failed')
        AND (next_retry_at IS NULL OR next_retry_at<=now()) RETURNING *`,
      [tenantId,runId,attempts])).rows[0];
    if(!claimed)throw Object.assign(new Error('Berichtlauf ist nicht ausführbar'),{status:409});
    try{
      const user=await reportingUser(tenantId,text(runRow.created_by));
      if(!user)throw new Error('Der Planungsersteller ist nicht mehr vorhanden');
      const requested=(Array.isArray(runRow.modules)?runRow.modules:[]).map(value=>text(value));
      const modules=visibleModules(user,requested);
      if(modules.length===0)throw new Error('Für den Plan sind keine berechtigten Module mehr vorhanden');
      const filters=parseStoredFilters(runRow.filters);
      const run:QueryRun=query;
      const dashboards=await Promise.all(modules.map(slug=>dashboardFor(tenantId,filters,user,[slug],run)));
      const charts=[] as {slug:string;title:string;series:TrendPoint[]}[];
      for(const slug of modules.slice(0,6)){
        const trend=await trendAnalysis(tenantId,slug,filters,user,run);
        charts.push({slug,title:`Verlauf: ${REPORTING_MODULES.find(module=>module.slug===slug)?.title??slug}`,
          series:trend.series.slice(-30)});
      }
      const anomalies=(await query<Row>(`SELECT * FROM reporting_intelligence_anomalies
        WHERE tenant_id=$1 AND (period_from<=$3 AND period_to>=$2)
        ORDER BY severity DESC,last_detected_at DESC LIMIT 50`,
        [tenantId,filters.from,filters.to])).rows;
      const siteScope=reportingSiteScope(user,'operations_measures:read');
      const measures=(await query<Row>(`SELECT * FROM operations_measures
        WHERE tenant_id=$1 AND source_type IN ('reporting_anomaly','reporting_quality')
          AND status NOT IN ('done','cancelled')
          AND ($2::uuid[] IS NULL OR site_id IS NULL OR site_id=ANY($2::uuid[]))
        ORDER BY due_at ASC NULLS LAST LIMIT 50`,[tenantId,siteScope])).rows;
      const sources=modules.map(slug=>{
        const module=REPORTING_MODULES.find(entry=>entry.slug===slug);
        return `${module?.title??slug}: ${module?.source??'unbekannt'} (${module?.time_field??'Stichtag'})`;
      });
      const lines=reportLines({scheduleName:text(runRow.name),format:text(runRow.format),
        filters:reportingFilterResponse(filters),dashboards,charts,anomalies,measures,sources});
      const content=await pdfReportLines(lines);
      const filename=`reporting-intel-${text(runRow.id).slice(0,8)}.pdf`;
      const stored=await storeGeneratedPdf({tenantId,userId:user.id,
        sessionId:text(runRow.created_session_id),siteId:runRow.site_id?text(runRow.site_id):null,
        title:`${text(runRow.name)} (${filters.from} bis ${filters.to})`,filename,content});
      const completed=(await query<Row>(`UPDATE reporting_schedule_runs SET status='completed',
        finished_at=now(),document_id=$3,file_sha256=$4,size_bytes=$5,
        details=details||$6::jsonb
        WHERE tenant_id=$1 AND id=$2 RETURNING *`,[tenantId,runId,stored.documentId,stored.sha256,
          stored.sizeBytes,JSON.stringify({generated_at:new Date().toISOString(),modules,charts:charts.length,
            recipients:runRow.recipient_user_ids??[]})])).rows[0];
      await query(`UPDATE reporting_schedules SET last_run_at=now(),last_status='completed',updated_at=now()
        WHERE tenant_id=$1 AND id=$2`,[tenantId,text(runRow.schedule_id)]);
      return completed;
    }catch(error){
      const message=error instanceof Error?error.message:String(error);
      const maxAttempts=number(runRow.max_attempts)||3;
      await query<Row>(`UPDATE reporting_schedule_runs SET status='failed',
        finished_at=now(),error_message=$3,
        next_retry_at=CASE WHEN $4<$5 THEN now()+($4::text||' minutes')::interval ELSE NULL END
        WHERE tenant_id=$1 AND id=$2`,
        [tenantId,runId,message,attempts,maxAttempts]);
      await query(`UPDATE reporting_schedules SET last_run_at=now(),last_status='failed',updated_at=now()
        WHERE tenant_id=$1 AND id=$2`,[tenantId,text(runRow.schedule_id)]);
      throw Object.assign(new Error(message),{status:502,expose:false});
    }
  });
}

export async function dispatchDueSchedules(tenantId:string):Promise<Row[]>{
  const now=new Date();
  const due=(await query<Row>(`SELECT s.* FROM reporting_schedules s
    WHERE s.tenant_id=$1 AND s.enabled=true
      AND (s.next_run_at IS NULL OR s.next_run_at<=now())
    ORDER BY s.next_run_at NULLS FIRST LIMIT 100`,[tenantId])).rows;
  const queued:Row[]=[];
  for(const schedule of due){
    const period=schedulePeriod(schedule,now);
    const key=`schedule:${text(schedule.id)}:${period.from}:${period.to}:${text(schedule.format)}`;
    const created=await enqueueRun(tenantId,text(schedule.id),period,key);
    await query(`UPDATE reporting_schedules SET next_run_at=$3 WHERE tenant_id=$1 AND id=$2`,
      [tenantId,schedule.id,nextScheduleRun(schedule,now).toISOString()]);
    if(created)queued.push(created);
  }
  return queued;
}

export async function jobHistory(tenantId:string,jobType?:string,limit=100){
  const result=await query<Row>(`SELECT * FROM reporting_job_runs
    WHERE tenant_id=$1 AND ($2::text IS NULL OR job_type=$2::text)
    ORDER BY started_at DESC LIMIT $3`,[tenantId,jobType??null,Math.min(Math.max(limit,1),500)]);
  return result.rows;
}

async function recordJob(tenantId:string,jobType:string,jobKey:string,work:()=>Promise<Row>){
  const result=await query<Row>(`INSERT INTO reporting_job_runs
      (id,tenant_id,job_type,job_key,status,details)
    VALUES ($1,$2,$3,$4,'running',$5::jsonb)
    ON CONFLICT (tenant_id,job_type,job_key) DO UPDATE SET
      attempts=reporting_job_runs.attempts+1,status='running',started_at=now(),
      finished_at=NULL,error_message=NULL
    RETURNING *`,[randomUUID(),tenantId,jobType,jobKey,
      JSON.stringify({started_at:new Date().toISOString()})]);
  const id=text(result.rows[0]?.id);
  try{
    const details=await work();
    await query(`UPDATE reporting_job_runs SET status='completed',finished_at=now(),details=$3::jsonb
      WHERE tenant_id=$1 AND id=$2`,[tenantId,id,JSON.stringify(details)]);
  }catch(error){
    await query(`UPDATE reporting_job_runs SET status='failed',finished_at=now(),error_message=$3
      WHERE tenant_id=$1 AND id=$2`,[tenantId,id,error instanceof Error?error.message:String(error)]);
    throw error;
  }
}

const DEFAULT_DAYS=30;

function defaultFilters():ReportingFilters{
  const to=new Date();const from=new Date(to.valueOf()-(DEFAULT_DAYS-1)*86400000);
  return parseReportingFilters({from:isoDay(from),to:isoDay(to),view:'zeitraum'});
}

export async function runTenantJobs(tenantId:string){
  return withTenantContext(tenantId,async()=>{
    const now=new Date();const day=zonedParts(now,REPORTING_TIMEZONE);
    const jobKey=`${day.year}-${String(day.month).padStart(2,'0')}-${String(day.day).padStart(2,'0')}`;
    const results:Row[]=[];
    await recordJob(tenantId,'anomaly_detection',jobKey,async()=>{
      const user=await reportingAutomationUser(tenantId);
      const filters=defaultFilters();
      if(!user)return {detected:0,reason:'Kein berechtigter Reporting-Benutzer im Mandanten',
        period:reportingFilterResponse(filters)};
      const detected=await detectAnomalies(tenantId,filters,user,visibleModules(user));
      return {detected:detected.length,period:reportingFilterResponse(filters)};
    });
    await recordJob(tenantId,'data_quality_scan',jobKey,async()=>{
      const findings=await scanDataQuality(tenantId);
      return {findings:findings.length};
    });
    await recordJob(tenantId,'schedule_dispatch',`${jobKey}T${String(day.hour).padStart(2,'0')}`,async()=>{
      const queued=await dispatchDueSchedules(tenantId);
      return {queued:queued.length};
    });
    const retryRows=(await query<Row>(`SELECT id FROM reporting_schedule_runs
      WHERE tenant_id=$1 AND status IN ('queued','failed')
        AND (next_retry_at IS NULL OR next_retry_at<=now())
      ORDER BY created_at ASC LIMIT 50`,[tenantId])).rows;
    for(const row of retryRows){
      try{results.push(await runSchedule(tenantId,text(row.id)));}
      catch{/* Fehler stehen im Lauf und in der Jobhistorie; nächster Tick retryt. */}
    }
    return results;
  });
}

export function startReportingIntelligenceWorker(intervalMs=Number(process.env.REPORTING_WORKER_INTERVAL_MS??60000)){
  const interval=Number.isFinite(intervalMs)&&intervalMs>=10000?intervalMs:60000;
  const holderId=randomUUID();
  let running=false;
  const tick=async()=>{
    if(running)return;
    const lease=await tryAcquireWorkerLease('reporting-intelligence',interval*2,holderId);
    if(!lease)return;
    running=true;
    try{
      const tenants=(await query<Row>('SELECT id FROM tenants')).rows;
      for(const tenant of tenants){
        try{await runTenantJobs(text(tenant.id));}
        catch(error){
          // Ein fehlerhafter Mandant darf die anderen Mandanten nicht blockieren.
          console.error('reporting-intelligence tenant job failed',text(tenant.id),error);
        }
      }
    }finally{
      running=false;
      await releaseWorkerLease('reporting-intelligence',holderId).catch(()=>undefined);
    }
  };
  const timer=setInterval(()=>{void tick().catch(error=>console.error('reporting-intelligence worker failed',error));},interval);
  timer.unref();
  void tick().catch(error=>console.error('reporting-intelligence worker failed',error));
  return timer;
}

/**
 * Wachbuch Intelligence (P4).
 *
 * Alle Kennzahlen werden serverseitig aus den bestehenden Fachobjekten
 * aggregiert. Es gibt keine Demo-Werte, keine zweite Statistikdatenbank und
 * keine Berechtigungsprüfung aus Request-Parametern: der Scope wird aus den
 * kanonischen Wachbuch-Helfern abgeleitet und in jeder Abfrage erneut als
 * SQL-Bedingung angewendet.
 */
import type {Request} from 'express';
import {z} from 'zod';
import {query} from '../db/pool.js';
import {csvCell} from './reporting-domain.js';
import {
  checkWatchbookIntegrity,
  type IntegrityEntryRow,
  type IntegrityRevisionRow,
} from './watchbook-integrity.js';
import {
  resolveWatchbookScope,
  type WatchbookAction,
} from './watchbook-access.js';

export const REPORT_TYPES=[
  'day','week','month','object','incident','actions',
  'handover','escalation','integrity','management',
] as const;
export const REPORT_SECTIONS=[
  'summary','kpis','incidents','actions','open_items',
  'overdue','handovers','anomalies','integrity','sites',
] as const;
export type ReportType=typeof REPORT_TYPES[number];
export type ReportSection=typeof REPORT_SECTIONS[number];

export const REPORT_TYPE_LABELS:Record<ReportType,string>={
  day:'Tagesbericht',week:'Wochenbericht',month:'Monatsbericht',object:'Objektbericht',
  incident:'Vorfallbericht',actions:'Maßnahmenbericht',handover:'Schichtübergabebericht',
  escalation:'Eskalationsbericht',integrity:'Integritätsbericht',management:'Managementbericht',
};

/** Nachvollziehbare, dokumentierte Schwellenwerte der Sicherheitslage. */
export const SECURITY_THRESHOLDS={
  acuteCriticalIncidents:3,
  acuteEscalatedItems:5,
  acuteIntegrityViolations:1,
  criticalCriticalIncidents:1,
  criticalOverdueItems:5,
  criticalUnconfirmedHandovers:3,
  elevatedOpenMeasures:5,
  elevatedOverdueItems:1,
  maxDataAgeHours:24,
} as const;

/** Maximale, serverseitig erzwungene Auswertungsspanne. */
export const MAX_RANGE_DAYS=366;

const dateString=z.string().regex(/^\d{4}-\d{2}-\d{2}$/,'Datum muss JJJJ-MM-TT sein');
export const intelligenceQuery=z.object({
  preset:z.enum(['7d','30d','90d','year','custom']).default('30d'),
  from:dateString.optional(),
  to:dateString.optional(),
  site_id:z.string().uuid().optional(),
  category:z.string().trim().max(80).optional(),
  priority:z.enum(['critical','high','medium','low']).optional(),
  status:z.string().trim().max(40).optional(),
  granularity:z.enum(['day','week','month','quarter','year','hour','weekday']).default('day'),
  compare:z.enum(['true','false']).default('true'),
  page:z.coerce.number().int().min(1).default(1),
  pageSize:z.coerce.number().int().min(1).max(200).default(25),
}).strict().superRefine((value,ctx)=>{
  if(value.preset==='custom'&&(!value.from||!value.to)){
    ctx.addIssue({code:z.ZodIssueCode.custom,message:'Für custom sind from und to erforderlich.'});
    return;
  }
  if(value.from&&value.to&&value.from>value.to){
    ctx.addIssue({code:z.ZodIssueCode.custom,message:'from darf nicht nach to liegen.'});
  }
  if(value.from&&value.to&&daysBetween(value.from,value.to)>MAX_RANGE_DAYS){
    ctx.addIssue({code:z.ZodIssueCode.custom,message:`Der Zeitraum darf höchstens ${MAX_RANGE_DAYS} Tage umfassen.`});
  }
});
export type IntelligenceFilter=z.infer<typeof intelligenceQuery>;

export const templateBody=z.object({
  name:z.string().trim().min(2).max(120),
  report_type:z.enum(REPORT_TYPES),
  sections:z.array(z.enum(REPORT_SECTIONS)).min(1).max(20),
  filters:z.record(z.string(),z.unknown()).default({}),
  options:z.record(z.string(),z.unknown()).default({}),
}).strict();
export const runBody=z.object({
  template_id:z.string().uuid().optional(),
  report_type:z.enum(REPORT_TYPES),
  title:z.string().trim().min(2).max(160).optional(),
  filters:z.record(z.string(),z.unknown()).default({}),
}).strict();

export function dayShift(date:string,days:number):string{
  const value=new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate()+days);
  return value.toISOString().slice(0,10);
}
export function daysBetween(from:string,to:string):number{
  return Math.round((Date.parse(`${to}T00:00:00Z`)-Date.parse(`${from}T00:00:00Z`))/86400000);
}
function berlinToday():string{
  return new Intl.DateTimeFormat('en-CA',{
    timeZone:'Europe/Berlin',year:'numeric',month:'2-digit',day:'2-digit',
  }).format(new Date());
}

export function resolvePeriod(filter:IntelligenceFilter):{
  from:string;to:string;previousFrom:string|null;previousTo:string|null;days:number;
}{
  const to=filter.to??berlinToday();
  let from=filter.from??to;
  if(filter.preset!=='custom'){
    const span=filter.preset==='7d'?7:filter.preset==='30d'?30:filter.preset==='90d'?90:365;
    from=dayShift(to,-(span-1));
  }
  const days=daysBetween(from,to)+1;
  const previousTo=filter.compare==='false'?null:dayShift(from,-1);
  const previousFrom=previousTo?dayShift(previousTo,-(days-1)):null;
  return {from,to,previousFrom,previousTo,days};
}

export type IntelligencePeriod=ReturnType<typeof resolvePeriod>;

const scopeRank:Record<'own'|'site'|'tenant'|'system',number>={own:1,site:2,tenant:3,system:4};

export interface IntelligenceScope{
  tenantId:string;
  userId:string;
  scope:'own'|'site'|'tenant'|'system';
  siteIds:string[];
  actions:WatchbookAction[];
}

/**
 * Der engste Scope aller benötigten Aktionen ist maßgeblich. Damit kann ein
 * Standortbenutzer keine mandantenweite Kennzahl aus einer anderen Domäne
 * erschließen, in der er zufällig einen weiteren Lesereintrag besitzt.
 */
export function resolveIntelligenceScope(req:Request,actions:WatchbookAction[]):IntelligenceScope{
  const contexts:ReturnType<typeof resolveWatchbookScope>[]=[];
  const granted:WatchbookAction[]=[];
  for(const action of actions){
    try{
      contexts.push(resolveWatchbookScope(req,action));
      granted.push(action);
    }catch(error){
      // Nicht gewährte Einzelquellen werden ausgeblendet, nicht als Null-Werte
      // ausgegeben. Die Route prüft zusätzlich die mindestens erforderliche
      // Aktion. Ein echter Authentifizierungsfehler bleibt ein Fehler.
      if((error as {status?:number})?.status!==403)throw error;
    }
  }
  if(contexts.length===0)throw Object.assign(new Error('Unzureichende Berechtigungen'),{status:403});
  const scope=contexts.map(context=>context.scope)
    .sort((a,b)=>scopeRank[a]-scopeRank[b])[0] as IntelligenceScope['scope'];
  return {
    tenantId:contexts[0].user.tenantId,
    userId:contexts[0].user.id,
    siteIds:contexts[0].user.siteIds??[],
    scope,
    actions:granted,
  };
}

export function sqlParams(initial:unknown[]=[]){
  const params=[...initial];
  const p=(value:unknown)=>{params.push(value);return `$${params.length}`;};
  return {params,p};
}

/**
 * Standortlose Datensätze sind für reine Standort-Scopes nie sichtbar; das
 * entspricht der P1/P3-Regel zu site_id=NULL. own bleibt auf den Ersteller
 * beziehungsweise zugewiesenen Mitarbeiter begrenzt.
 */
export function scopeCondition(
  p:(value:unknown)=>string,
  scope:IntelligenceScope,
  siteColumn:string,
  ownerColumn:string,
):string|null{
  if(scope.scope==='site'){
    if(scope.siteIds.length===0)return 'FALSE';
    return `${siteColumn}=ANY(${p(scope.siteIds)}::uuid[])`;
  }
  if(scope.scope==='own')return `${ownerColumn}=${p(scope.userId)}`;
  return null;
}

export function periodCondition(
  p:(value:unknown)=>string,
  column:string,
  period:Pick<IntelligencePeriod,'from'|'to'>,
):string{
  return `${column}>=${p(period.from)}::date AND ${column}<=${p(period.to)}::date`;
}

function withLeadingParam(sql:string,params:unknown[],leading:unknown){
  let shifted=sql;
  for(let index=params.length;index>=1;index-=1){
    shifted=shifted.replaceAll(`$${index}`,`$${index+1}`);
  }
  return {sql:shifted,params:[leading,...params]};
}

const ENTRY_FROM=`FROM public.watchbook_entries e
  JOIN LATERAL (SELECT * FROM public.watchbook_revisions r0
    WHERE r0.tenant_id=e.tenant_id AND r0.entry_id=e.id ORDER BY r0.revision_no DESC LIMIT 1) r ON true
  JOIN public.watchbook_categories c ON c.tenant_id=e.tenant_id AND c.id=r.category_id
  JOIN public.watchbook_priorities pr ON pr.tenant_id=e.tenant_id AND pr.id=r.priority_id
  LEFT JOIN public.sites s ON s.tenant_id=e.tenant_id AND s.id=e.site_id`;

const MEASURE_FROM=`FROM public.operations_measures m
  JOIN public.watchbook_entries e ON e.tenant_id=m.tenant_id AND e.id=m.source_id
  LEFT JOIN public.sites s ON s.tenant_id=e.tenant_id AND s.id=e.site_id
  LEFT JOIN users a ON a.tenant_id=m.tenant_id AND a.id=m.assigned_user_id`;

const INCIDENT_FROM=`FROM public.incidents i
  LEFT JOIN public.sites s ON s.tenant_id=i.tenant_id AND s.id=i.site_id
  LEFT JOIN public.incident_types t ON t.tenant_id=i.tenant_id AND t.id=i.incident_type_id
  LEFT JOIN alarm_priorities ap ON ap.tenant_id=i.tenant_id AND ap.id=i.priority_id`;

const HANDOVER_FROM=`FROM public.watchbook_handover_links wl
  JOIN public.handover_records h ON h.tenant_id=wl.tenant_id AND h.id=wl.handover_id
  JOIN public.watchbook_entries e ON e.tenant_id=wl.tenant_id AND e.id=wl.entry_id
  LEFT JOIN public.sites s ON s.tenant_id=e.tenant_id AND s.id=e.site_id
  LEFT JOIN public.watchbook_handover_sections ws ON ws.tenant_id=wl.tenant_id AND ws.handover_id=wl.handover_id`;

function filterConditions(
  p:(value:unknown)=>string,
  filter:IntelligenceFilter,
  columns:{site:string;category:string;priority:string;status:string},
):string[]{
  const conditions:string[]=[];
  if(filter.site_id)conditions.push(`${columns.site}=${p(filter.site_id)}`);
  if(filter.category)conditions.push(`${columns.category}=${p(filter.category)}`);
  if(filter.priority)conditions.push(`${columns.priority}=${p(filter.priority)}`);
  if(filter.status)conditions.push(`${columns.status}=${p(filter.status)}`);
  return conditions;
}

function whereEntry(
  scope:IntelligenceScope,filter:IntelligenceFilter,
  period:Pick<IntelligencePeriod,'from'|'to'>,
){const {params,p}=sqlParams();const conditions=[
  `e.tenant_id=${p(scope.tenantId)}`,
  periodCondition(p,"(e.created_at AT TIME ZONE 'Europe/Berlin')::date",period),
  ...filterConditions(p,filter,{site:'e.site_id',category:'c.code',priority:'pr.code',status:'r.status'}),
];const scoped=scopeCondition(p,scope,'e.site_id','e.created_by');if(scoped)conditions.push(scoped);
  return {where:conditions.join(' AND '),params};}

function whereMeasure(scope:IntelligenceScope,filter:IntelligenceFilter,period:Pick<IntelligencePeriod,'from'|'to'>){
  const {params,p}=sqlParams();const conditions=[
    `m.tenant_id=${p(scope.tenantId)}`,`m.source_type='watchbook'`,
    periodCondition(p,"(m.created_at AT TIME ZONE 'Europe/Berlin')::date",period),
    ...filterConditions(p,filter,{site:'e.site_id',category:'m.module',priority:'m.priority',status:'m.status'}),
  ];const scoped=scopeCondition(p,scope,'e.site_id','e.created_by');if(scoped)conditions.push(scoped);
  return {where:conditions.join(' AND '),params};}

function whereIncident(scope:IntelligenceScope,filter:IntelligenceFilter,period:Pick<IntelligencePeriod,'from'|'to'>){
  const {params,p}=sqlParams();const conditions=[
    `i.tenant_id=${p(scope.tenantId)}`,
    periodCondition(p,"(i.created_at AT TIME ZONE 'Europe/Berlin')::date",period),
    ...filterConditions(p,filter,{site:'i.site_id',category:'t.code',priority:'ap.code',status:'i.status'}),
  ];const scoped=scopeCondition(p,scope,'i.site_id','i.created_by');if(scoped)conditions.push(scoped);
  return {where:conditions.join(' AND '),params};}

async function entryStats(scope:IntelligenceScope,filter:IntelligenceFilter,period:Pick<IntelligencePeriod,'from'|'to'>){
  const {where,params}=whereEntry(scope,filter,period);
  const row=(await query(`SELECT COUNT(*)::int total,
    COUNT(*) FILTER (WHERE r.status='open')::int open,
    COUNT(*) FILTER (WHERE r.status='closed')::int closed,
    COUNT(*) FILTER (WHERE pr.code='critical')::int critical,
    COUNT(*) FILTER (WHERE r.revision_no>1)::int corrected,
    MAX(e.created_at) last_change
    ${ENTRY_FROM} WHERE ${where}`,params)).rows[0]??{};
  return {
    total:Number(row.total??0),open:Number(row.open??0),closed:Number(row.closed??0),
    critical:Number(row.critical??0),corrected:Number(row.corrected??0),
    last_change:row.last_change?new Date(row.last_change).toISOString():null,
  };
}

async function measureStats(scope:IntelligenceScope,filter:IntelligenceFilter,period:Pick<IntelligencePeriod,'from'|'to'>){
  const {where,params}=whereMeasure(scope,filter,period);
  const row=(await query(`SELECT COUNT(*)::int total,
    COUNT(*) FILTER (WHERE m.status IN ('open','in_progress','on_hold'))::int open,
    COUNT(*) FILTER (WHERE m.status='in_progress')::int in_progress,
    COUNT(*) FILTER (WHERE m.status='done')::int done,
    COUNT(*) FILTER (WHERE m.status='cancelled')::int cancelled,
    COUNT(*) FILTER (WHERE m.due_at<now() AND m.status NOT IN ('done','cancelled'))::int overdue,
    COUNT(*) FILTER (WHERE m.escalation_level>0 AND m.status NOT IN ('done','cancelled'))::int escalated,
    COUNT(*) FILTER (WHERE m.exception_approved_at IS NOT NULL)::int control_approved,
    MAX(m.created_at) last_change
    ${MEASURE_FROM} WHERE ${where}`,params)).rows[0]??{};
  return {
    total:Number(row.total??0),open:Number(row.open??0),in_progress:Number(row.in_progress??0),
    done:Number(row.done??0),cancelled:Number(row.cancelled??0),overdue:Number(row.overdue??0),
    escalated:Number(row.escalated??0),control_approved:Number(row.control_approved??0),
    last_change:row.last_change?new Date(row.last_change).toISOString():null,
  };
}

async function incidentStats(scope:IntelligenceScope,filter:IntelligenceFilter,period:Pick<IntelligencePeriod,'from'|'to'>){
  const {where,params}=whereIncident(scope,filter,period);
  const row=(await query(`SELECT COUNT(DISTINCT i.id)::int total,
    COUNT(DISTINCT i.id) FILTER (WHERE i.status NOT IN ('completed','cancelled'))::int open,
    COUNT(DISTINCT i.id) FILTER (WHERE i.status IN ('completed','cancelled'))::int closed,
    COUNT(DISTINCT i.id) FILTER (WHERE ap.code='critical')::int critical,
    COUNT(DISTINCT i.id) FILTER (WHERE i.escalation_level>0)::int escalated,
    COUNT(DISTINCT i.id) FILTER (WHERE i.due_at<now() AND i.status NOT IN ('completed','cancelled'))::int overdue,
    MAX(i.created_at) last_change
    ${INCIDENT_FROM} WHERE ${where}`,params)).rows[0]??{};
  return {
    total:Number(row.total??0),open:Number(row.open??0),closed:Number(row.closed??0),
    critical:Number(row.critical??0),escalated:Number(row.escalated??0),overdue:Number(row.overdue??0),
    last_change:row.last_change?new Date(row.last_change).toISOString():null,
  };
}

async function handoverStats(scope:IntelligenceScope,filter:IntelligenceFilter,period:Pick<IntelligencePeriod,'from'|'to'>){
  const {params,p}=sqlParams();const conditions=[
    `wl.tenant_id=${p(scope.tenantId)}`,
    periodCondition(p,"(h.created_at AT TIME ZONE 'Europe/Berlin')::date",period),
  ];
  if(filter.site_id)conditions.push(`e.site_id=${p(filter.site_id)}`);
  if(filter.status)conditions.push(`h.status=${p(filter.status)}`);
  const scoped=scopeCondition(p,scope,'e.site_id','e.created_by');if(scoped)conditions.push(scoped);
  const row=(await query(`SELECT COUNT(DISTINCT wl.id)::int total,
    COUNT(DISTINCT wl.id) FILTER (WHERE h.status='confirmed')::int confirmed,
    COUNT(DISTINCT wl.id) FILTER (WHERE h.status='open')::int open,
    COUNT(DISTINCT wl.id) FILTER (WHERE h.status='voided')::int voided,
    COUNT(DISTINCT ws.id) FILTER (WHERE ws.state IN ('draft','answered'))::int open_questions,
    COUNT(DISTINCT ws.id) FILTER (WHERE ws.state='exception')::int exceptions,
    COUNT(DISTINCT ws.id) FILTER (WHERE ws.state='confirmed')::int confirmed_sections,
    MAX(h.created_at) last_change
    ${HANDOVER_FROM} WHERE ${conditions.join(' AND ')}`,params)).rows[0]??{};
  return {
    total:Number(row.total??0),confirmed:Number(row.confirmed??0),open:Number(row.open??0),
    voided:Number(row.voided??0),open_questions:Number(row.open_questions??0),
    exceptions:Number(row.exceptions??0),confirmed_sections:Number(row.confirmed_sections??0),
    incomplete:Math.max(0,Number(row.total??0)-Number(row.confirmed??0)),
    last_change:row.last_change?new Date(row.last_change).toISOString():null,
  };
}

export function compareMetric(
  current:number,previous:number|null,
  direction:'higher_is_worse'|'lower_is_worse'|'neutral',
){
  const available=previous!==null;
  const delta=available?current-(previous as number):null;
  const percent=available&&(previous as number)>0
    ?Math.round(((delta as number)/(previous as number))*1000)/10:null;
  const movement=delta===null||delta===0?'flat':delta>0?'up':'down';
  let trend:'positive'|'negative'|'neutral'='neutral';
  if(direction!=='neutral'&&movement!=='flat'){
    const worse=direction==='higher_is_worse'?movement==='up':movement==='down';
    trend=worse?'negative':'positive';
  }
  return {current,previous,delta,percent,direction:movement,trend,available};
}

function comparisons(current:Record<string,number>,previous:Record<string,number>|null){
  if(!previous)return null;
  const map:Record<string,'higher_is_worse'|'lower_is_worse'|'neutral'>={
    entries:'neutral',open:'higher_is_worse',closed:'lower_is_worse',critical:'higher_is_worse',
    corrected:'neutral',total:'neutral',done:'lower_is_worse',overdue:'higher_is_worse',
    escalated:'higher_is_worse',
  };
  return Object.fromEntries(Object.keys(current).map(key=>[
    key,compareMetric(current[key]??0,previous[key]===undefined?null:previous[key],map[key]??'neutral'),
  ]));
}

function sourcesFor(actions:WatchbookAction[]){
  return {
    entries:actions.includes('read'),
    incidents:actions.includes('incident:read'),
    measures:actions.includes('task:read'),
    handovers:actions.includes('handover:read'),
    integrity:actions.includes('integrity'),
    complete:['read','incident:read','task:read','handover:read','integrity']
      .every(action=>actions.includes(action as WatchbookAction)),
  };
}

/** Nicht freigegebene Quellen dürfen keine Zählerstände aus anderen Quellen mischen. */
const EMPTY_ENTRY_STATS={total:0,open:0,closed:0,critical:0,corrected:0,last_change:null};
const EMPTY_MEASURE_STATS={total:0,open:0,in_progress:0,done:0,cancelled:0,overdue:0,
  escalated:0,control_approved:0,last_change:null};
const EMPTY_INCIDENT_STATS={total:0,open:0,closed:0,critical:0,escalated:0,overdue:0,last_change:null};
const EMPTY_HANDOVER_STATS={total:0,confirmed:0,open:0,voided:0,open_questions:0,
  exceptions:0,confirmed_sections:0,incomplete:0,last_change:null};

export function getSecurityStatus(input:{
  metrics:{criticalIncidents:number;overdueItems:number;escalatedItems:number;
    unconfirmedHandovers:number;openMeasures:number;integrityViolations:number};
  sources:ReturnType<typeof sourcesFor>;
  stale:boolean;
}){
  const {metrics}=input;
  const reasons:string[]=[];
  const thresholds=SECURITY_THRESHOLDS;
  const complete=input.sources.complete&&!input.stale;
  if(!complete){
    reasons.push('Nicht alle Datenquellen sind verfügbar oder aktuell genug.');
    return {status:'Datenlage unvollständig',reasons,thresholds,complete:false};
  }
  if(metrics.criticalIncidents>=thresholds.acuteCriticalIncidents
    ||metrics.escalatedItems>=thresholds.acuteEscalatedItems
    ||metrics.integrityViolations>=thresholds.acuteIntegrityViolations){
    reasons.push('Kritische Schwelle überschritten (kritische Vorfälle, Eskalationen oder Integritätsverletzungen).');
    return {status:'Akuter Handlungsbedarf',reasons,thresholds,complete:true};
  }
  if(metrics.criticalIncidents>=thresholds.criticalCriticalIncidents
    ||metrics.overdueItems>=thresholds.criticalOverdueItems
    ||metrics.unconfirmedHandovers>=thresholds.criticalUnconfirmedHandovers){
    reasons.push('Erhöhte Schwelle überschritten (kritische Vorfälle, überfällige Vorgänge oder offene Übergaben).');
    return {status:'Kritische Lage',reasons,thresholds,complete:true};
  }
  if(metrics.openMeasures>=thresholds.elevatedOpenMeasures||metrics.overdueItems>=thresholds.elevatedOverdueItems){
    reasons.push('Offene oder überfällige Maßnahmen vorhanden.');
    return {status:'Erhöhte Aufmerksamkeit',reasons,thresholds,complete:true};
  }
  reasons.push('Keine konfigurierten Schwellenwerte überschritten.');
  return {status:'Normal',reasons,thresholds,complete:true};
}

async function integritySnapshot(scope:IntelligenceScope,enabled=true){
  if(!enabled)return {
    valid:false,hashChainValid:false,authenticated:false,hmacAvailable:false,
    checked_entries:0,checked_revisions:0,
    status_counts:{valid:0,invalid:0,unverifiable:0,missing_hash:0,hmac_unavailable:0},
    invalid:[],issues:[],scope:'restricted',last_check_at:null,last_check_result:null,available:false,
  };
  const {params,p}=sqlParams();
  const entryConditions=[`tenant_id=${p(scope.tenantId)}`];
  const scoped=scopeCondition(p,scope,'site_id','created_by');
  if(scoped)entryConditions.push(scoped);
  const entries=(await query(`SELECT * FROM public.watchbook_entries WHERE ${entryConditions.join(' AND ')} ORDER BY created_at,id`,params)).rows as IntegrityEntryRow[];
  const entryIds=entries.map(entry=>String(entry.id));
  const revisions=entryIds.length===0?[]:(await query(
    `SELECT * FROM public.watchbook_revisions WHERE tenant_id=$1 AND entry_id=ANY($2::uuid[]) ORDER BY entry_id,revision_no`,
    [scope.tenantId,entryIds],
  )).rows as IntegrityRevisionRow[];
  const fullChain=scope.scope==='tenant'||scope.scope==='system';
  const result=checkWatchbookIntegrity(entries,revisions,{tenantId:scope.tenantId,fullChain});
  const audit=(await query(`SELECT details,created_at FROM public.audit_events
    WHERE tenant_id=$1 AND event_type='watchbook.integrity.checked'
    ORDER BY created_at DESC LIMIT 1`,[scope.tenantId])).rows[0] as {details:Record<string,unknown>;created_at:string}|undefined;
  return {
    ...result,
    scope:fullChain?'tenant':'restricted',
    last_check_at:audit?new Date(audit.created_at).toISOString():null,
    last_check_result:audit?(audit.details?.valid===true?'success':'violation'):null,
    issues:result.issues.slice(0,50),
    invalid:result.invalid.slice(0,50),
  };
}

export async function getOverview(scope:IntelligenceScope,filter:IntelligenceFilter){
  const period=resolvePeriod(filter);
  const previousPeriod=period.previousFrom
    ?{from:period.previousFrom,to:period.previousTo as string}:null;
  const hasEntries=scope.actions.includes('read');
  const hasMeasures=scope.actions.includes('task:read');
  const hasIncidents=scope.actions.includes('incident:read');
  const hasHandovers=scope.actions.includes('handover:read');
  const [entries,previousEntries,tasks,previousTasks,incidents,previousIncidents,handovers,integrity]=await Promise.all([
    hasEntries?entryStats(scope,filter,period):Promise.resolve(EMPTY_ENTRY_STATS),
    hasEntries&&previousPeriod?entryStats(scope,filter,previousPeriod):Promise.resolve(null),
    hasMeasures?measureStats(scope,filter,period):Promise.resolve(EMPTY_MEASURE_STATS),
    hasMeasures&&previousPeriod?measureStats(scope,filter,previousPeriod):Promise.resolve(null),
    hasIncidents?incidentStats(scope,filter,period):Promise.resolve(EMPTY_INCIDENT_STATS),
    hasIncidents&&previousPeriod?incidentStats(scope,filter,previousPeriod):Promise.resolve(null),
    hasHandovers?handoverStats(scope,filter,period):Promise.resolve(EMPTY_HANDOVER_STATS),
    integritySnapshot(scope,scope.actions.includes('integrity')),
  ]);
  const sources=sourcesFor(scope.actions);
  const lastDates=[entries.last_change,tasks.last_change,incidents.last_change,handovers.last_change]
    .filter((value):value is string=>Boolean(value)).sort();
  const lastDataAt=lastDates.at(-1)??null;
  const stale=lastDataAt
    ?Date.now()-Date.parse(lastDataAt)>SECURITY_THRESHOLDS.maxDataAgeHours*3600000
    :true;
  const overdueItems=tasks.overdue+incidents.overdue;
  const escalatedItems=tasks.escalated+incidents.escalated;
  const security=getSecurityStatus({
    metrics:{
      criticalIncidents:incidents.critical,overdueItems,escalatedItems,
      unconfirmedHandovers:handovers.open,openMeasures:tasks.open,
      integrityViolations:integrity.status_counts.invalid,
    },
    sources,stale,
  });
  return {
    generated_at:new Date().toISOString(),
    period:{...period,previousAvailable:Boolean(period.previousFrom)},
    site_id:filter.site_id??null,
    scope:scope.scope,
    sources:{...sources,stale,last_data_at:lastDataAt},
    kpis:{
      entries:compareMetric(entries.total,previousEntries?.total??null,'neutral'),
      incidents:compareMetric(incidents.total,previousIncidents?.total??null,'higher_is_worse'),
      critical_incidents:compareMetric(incidents.critical,previousIncidents?.critical??null,'higher_is_worse'),
      open_measures:compareMetric(tasks.open,previousTasks?.open??null,'higher_is_worse'),
      overdue_measures:compareMetric(tasks.overdue,previousTasks?.overdue??null,'higher_is_worse'),
      completed_measures:compareMetric(tasks.done,previousTasks?.done??null,'lower_is_worse'),
      open_handovers:compareMetric(handovers.open,null,'higher_is_worse'),
      pending_handover_confirmations:compareMetric(handovers.open_questions,null,'higher_is_worse'),
      escalated_items:compareMetric(escalatedItems,null,'higher_is_worse'),
    },
    entries,measures:tasks,incidents,handovers,
    integrity:{
      valid:integrity.valid,scope:integrity.scope,hmac_available:integrity.hmacAvailable,
      authenticated:integrity.authenticated,checked_entries:integrity.checked_entries,
      checked_revisions:integrity.checked_revisions,status_counts:integrity.status_counts,
      invalid_count:integrity.invalid.length,last_check_at:integrity.last_check_at,
      available:integrity.checked_entries>0||integrity.last_check_at!==null,
    },
    security,
    drilldown:{
      entries:'entries',incidents:'incidents',measures:'tasks',overdue:'tasks?overdue=true',
      handovers:'handovers',integrity:'integrity',escalations:'escalations',
    },
  };
}

const BUCKETS:Record<IntelligenceFilter['granularity'],string>={
  day:'YYYY-MM-DD',week:'IYYY-IW',month:'YYYY-MM',quarter:'YYYY-Q',year:'YYYY',
  hour:'HH24',weekday:'ID',
};

export async function getIncidentAnalysis(scope:IntelligenceScope,filter:IntelligenceFilter){
  const period=resolvePeriod(filter);
  const {where,params}=whereIncident(scope,filter,period);
  const [stats,previousStats,trends,categories,severities,recurring]=await Promise.all([
    incidentStats(scope,filter,period),
    period.previousFrom?incidentStats(scope,filter,{from:period.previousFrom,to:period.previousTo as string}):Promise.resolve(null),
    query(...(()=>{
      const q=withLeadingParam(`SELECT to_char((i.created_at AT TIME ZONE 'Europe/Berlin'),$1) bucket,COUNT(DISTINCT i.id)::int count
      ${INCIDENT_FROM} WHERE ${where} GROUP BY bucket ORDER BY bucket`,params,BUCKETS[filter.granularity]);
      return [q.sql,q.params] as const;
    })()),
    query(`SELECT COALESCE(t.name,'Nicht zugeordnet') label,COUNT(DISTINCT i.id)::int count
      ${INCIDENT_FROM} WHERE ${where} GROUP BY label ORDER BY count DESC,label LIMIT 50`,params),
    query(`SELECT COALESCE(ap.code,'nicht_zugeordnet') label,COUNT(DISTINCT i.id)::int count
      ${INCIDENT_FROM} WHERE ${where} GROUP BY label ORDER BY count DESC,label`,params),
    query(`SELECT COALESCE(t.name,'Nicht zugeordnet') label,COALESCE(s.name,'Ohne Objekt') site,
      COUNT(DISTINCT i.id)::int count,MIN(i.created_at) first_at,MAX(i.created_at) last_at
      ${INCIDENT_FROM} WHERE ${where} GROUP BY label,site HAVING COUNT(DISTINCT i.id)>=2
      ORDER BY count DESC,label LIMIT 50`,params),
  ]);
  return {
    generated_at:new Date().toISOString(),period:{...period,previousAvailable:Boolean(period.previousFrom)},
    scope:scope.scope,granularity:filter.granularity,
    stats,comparisons:comparisons({
      total:stats.total,open:stats.open,closed:stats.closed,critical:stats.critical,
      escalated:stats.escalated,overdue:stats.overdue,
    },previousStats?{
      total:previousStats.total,open:previousStats.open,closed:previousStats.closed,
      critical:previousStats.critical,escalated:previousStats.escalated,overdue:previousStats.overdue,
    }:null),
    trends:trends.rows,categories:categories.rows,severities:severities.rows,
    recurring:recurring.rows.map(row=>({
      ...row,
      hint:'Wiederholte Kategorie im selben Objekt; keine Aussage über Ursache oder Verantwortung.',
    })),
  };
}

export async function getActionAnalysis(scope:IntelligenceScope,filter:IntelligenceFilter){
  const period=resolvePeriod(filter);
  const {where,params}=whereMeasure(scope,filter,period);
  const [stats,previousStats,durations,bySite,byAssignee]=await Promise.all([
    measureStats(scope,filter,period),
    period.previousFrom?measureStats(scope,filter,{from:period.previousFrom,to:period.previousTo as string}):Promise.resolve(null),
    query(`SELECT
      ROUND(AVG(EXTRACT(EPOCH FROM (m.completed_at-m.created_at))/3600) FILTER (WHERE m.completed_at IS NOT NULL)::numeric,2) avg_hours,
      ROUND((PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (m.completed_at-m.created_at))/3600)
        FILTER (WHERE m.completed_at IS NOT NULL))::numeric,2) median_hours,
      ROUND(MAX(EXTRACT(EPOCH FROM (now()-m.created_at))/3600) FILTER (WHERE m.status NOT IN ('done','cancelled'))::numeric,2) longest_open_hours,
      ROUND(AVG(GREATEST(0,EXTRACT(EPOCH FROM (m.completed_at-m.due_at))/3600))
        FILTER (WHERE m.completed_at IS NOT NULL AND m.due_at IS NOT NULL)::numeric,2) avg_delay_hours,
      ROUND(AVG(EXTRACT(EPOCH FROM (started.started_at-m.created_at))/3600)
        FILTER (WHERE started.started_at IS NOT NULL)::numeric,2) avg_start_hours
      ${MEASURE_FROM}
      LEFT JOIN LATERAL (SELECT MIN(h.created_at) started_at FROM public.operations_measure_history h
        WHERE h.tenant_id=m.tenant_id AND h.measure_id=m.id AND h.to_status='in_progress') started ON true
      WHERE ${where}`,params),
    query(`SELECT COALESCE(s.name,'Ohne Objekt') label,COUNT(*)::int total,
      COUNT(*) FILTER (WHERE m.status IN ('open','in_progress','on_hold'))::int open,
      COUNT(*) FILTER (WHERE m.due_at<now() AND m.status NOT IN ('done','cancelled'))::int overdue,
      COUNT(*) FILTER (WHERE m.status='done')::int done,
      COUNT(*) FILTER (WHERE m.priority='critical')::int critical
      ${MEASURE_FROM} WHERE ${where} GROUP BY label ORDER BY total DESC,label LIMIT 100`,params),
    query(`SELECT m.assigned_user_id,COALESCE(a.email,'Nicht zugewiesen') label,COUNT(*)::int total,
      COUNT(*) FILTER (WHERE m.status IN ('open','in_progress','on_hold'))::int open,
      COUNT(*) FILTER (WHERE m.due_at<now() AND m.status NOT IN ('done','cancelled'))::int overdue,
      COUNT(*) FILTER (WHERE m.status='done')::int done,
      ROUND(AVG(EXTRACT(EPOCH FROM (m.completed_at-m.created_at))/3600)
        FILTER (WHERE m.completed_at IS NOT NULL)::numeric,2) avg_hours
      ${MEASURE_FROM} WHERE ${where} GROUP BY m.assigned_user_id,a.email ORDER BY total DESC,label LIMIT 100`,params),
  ]);
  const row=durations.rows[0]??{};
  const numeric=(value:unknown)=>value==null?null:Number(value);
  return {
    generated_at:new Date().toISOString(),period:{...period,previousAvailable:Boolean(period.previousFrom)},
    scope:scope.scope,stats,
    comparisons:comparisons({
      total:stats.total,open:stats.open,overdue:stats.overdue,done:stats.done,escalated:stats.escalated,
    },previousStats?{
      total:previousStats.total,open:previousStats.open,overdue:previousStats.overdue,
      done:previousStats.done,escalated:previousStats.escalated,
    }:null),
    durations:{
      avg_hours:numeric(row.avg_hours),median_hours:numeric(row.median_hours),
      longest_open_hours:numeric(row.longest_open_hours),avg_delay_hours:numeric(row.avg_delay_hours),
      avg_start_hours:numeric(row.avg_start_hours),
      definitions:{
        created_at:'Erstellungszeitpunkt der Maßnahme',
        started_at:'Erster Übergang zu in_progress in operations_measure_history',
        completed_at:'Abschlusszeitpunkt; erst danach wird Bearbeitungsdauer gezählt',
        due_at:'Fälligkeit; Verzögerung nur bei vorhandenem Fälligkeitsdatum',
      },
    },
    by_site:bySite.rows,by_assignee:byAssignee.rows,
    note:'Die Auswertung dient der Arbeitsplanung, nicht der Bewertung von Personen.',
  };
}

export async function getSiteComparison(scope:IntelligenceScope,filter:IntelligenceFilter){
  const period=resolvePeriod(filter);
  const visibleParams=sqlParams();
  const siteConditions=[`e.tenant_id=${visibleParams.p(scope.tenantId)}`,'e.site_id IS NOT NULL'];
  const visibleSite=scopeCondition(visibleParams.p,scope,'e.site_id','e.created_by');
  if(visibleSite)siteConditions.push(visibleSite);
  if(filter.site_id)siteConditions.push(`e.site_id=${visibleParams.p(filter.site_id)}`);
  const sites=(await query(`SELECT DISTINCT s.id,s.name FROM public.sites s
    JOIN public.watchbook_entries e ON e.tenant_id=s.tenant_id AND e.site_id=s.id
    WHERE ${siteConditions.join(' AND ')} ORDER BY s.name LIMIT 200`,visibleParams.params)).rows;

  const grouped=(sql:string,tenantColumn:string,siteColumn:string,ownerColumn:string,dateColumn:string,extra:string[]=[])=>{
    const {params,p}=sqlParams();
    const conditions=[
      `${tenantColumn}=${p(scope.tenantId)}`,
      `${siteColumn} IS NOT NULL`,
      periodCondition(p,dateColumn,period),
      ...extra,
    ];
    const scoped=scopeCondition(p,scope,siteColumn,ownerColumn);
    if(scoped)conditions.push(scoped);
    if(filter.site_id)conditions.push(`${siteColumn}=${p(filter.site_id)}`);
    return query(`${sql} WHERE ${conditions.join(' AND ')} GROUP BY ${siteColumn}`,params);
  };
  const berlin=(column:string)=>`(${column} AT TIME ZONE 'Europe/Berlin')::date`;
  const emptyRows={rows:[] as Array<Record<string,unknown>>};
  const hasEntries=scope.actions.includes('read');
  const hasMeasures=scope.actions.includes('task:read');
  const hasIncidents=scope.actions.includes('incident:read');
  const hasHandovers=scope.actions.includes('handover:read');
  const [entries,measures,incidents,technical,handovers,shifts]=await Promise.all([
    hasEntries?grouped(`SELECT e.site_id,COUNT(*)::int total,COUNT(*) FILTER (WHERE pr.code='critical')::int critical ${ENTRY_FROM}`,
      'e.tenant_id','e.site_id','e.created_by',berlin('e.created_at')):Promise.resolve(emptyRows),
    hasMeasures?grouped(`SELECT e.site_id,COUNT(*)::int open,
      COUNT(*) FILTER (WHERE m.due_at<now() AND m.status NOT IN ('done','cancelled'))::int overdue,
      COUNT(*) FILTER (WHERE m.status='done')::int done ${MEASURE_FROM}`,
      'm.tenant_id','e.site_id','e.created_by',berlin('m.created_at'),["m.source_type='watchbook'"]):Promise.resolve(emptyRows),
    hasIncidents?grouped(`SELECT i.site_id,COUNT(DISTINCT i.id)::int total,
      COUNT(DISTINCT i.id) FILTER (WHERE ap.code='critical')::int critical,
      COUNT(DISTINCT i.id) FILTER (WHERE i.status NOT IN ('completed','cancelled'))::int open ${INCIDENT_FROM}`,
      'i.tenant_id','i.site_id','i.created_by',berlin('i.created_at')):Promise.resolve(emptyRows),
    hasIncidents?grouped(`SELECT i.site_id,COUNT(DISTINCT i.id)::int total ${INCIDENT_FROM}`,
      'i.tenant_id','i.site_id','i.created_by',berlin('i.created_at'),["t.code='technical_fault'"]):Promise.resolve(emptyRows),
    hasHandovers?grouped(`SELECT e.site_id,COUNT(DISTINCT wl.id)::int total,
      COUNT(DISTINCT wl.id) FILTER (WHERE h.status='open')::int unconfirmed ${HANDOVER_FROM}`,
      'wl.tenant_id','e.site_id','e.created_by',berlin('h.created_at')):Promise.resolve(emptyRows),
    hasHandovers?grouped(`SELECT site_id,COUNT(*)::int shifts FROM public.schedule_shifts`,
      'tenant_id','site_id','created_by',berlin('starts_at')):Promise.resolve(emptyRows),
  ]);
  const byId=(result:{rows:Array<Record<string,unknown>>})=>new Map(result.rows.map(row=>[String(row.site_id),row]));
  const entryMap=byId(entries),measureMap=byId(measures),incidentMap=byId(incidents),
    technicalMap=byId(technical),handoverMap=byId(handovers),shiftMap=byId(shifts);
  const num=(row:Record<string,unknown>|undefined,key:string)=>Number(row?.[key]??0);
  return {
    generated_at:new Date().toISOString(),period:{...period},scope:scope.scope,
    comparison_basis:scope.scope==='own'?'own':'site',
    items:(sites as Array<{id:string;name:string}>).map((site)=>{
      const shiftCount=num(shiftMap.get(site.id),'shifts');
      const incidentCount=num(incidentMap.get(site.id),'total');
      return {
        site_id:site.id,site_name:site.name,
        entries:num(entryMap.get(site.id),'total'),critical_entries:num(entryMap.get(site.id),'critical'),
        incidents:incidentCount,critical_incidents:num(incidentMap.get(site.id),'critical'),
        technical_incidents:num(technicalMap.get(site.id),'total'),
        open_measures:num(measureMap.get(site.id),'open'),
        overdue_measures:num(measureMap.get(site.id),'overdue'),
        done_measures:num(measureMap.get(site.id),'done'),
        handovers:num(handoverMap.get(site.id),'total'),
        pending_confirmations:num(handoverMap.get(site.id),'unconfirmed'),
        shifts:shiftCount,
        incidents_per_100_shifts:shiftCount>0?Math.round((incidentCount/shiftCount)*10000)/100:null,
        relative_basis:shiftCount>0?'shifts':'absolute',
      };
    }),
    note:'Ohne verlässliche Bezugsgröße werden ausschließlich Absolute ausgewiesen und der Vergleich entsprechend gekennzeichnet.',
  };
}

export async function getWorkload(scope:IntelligenceScope,filter:IntelligenceFilter){
  const period=resolvePeriod(filter);
  const {where,params}=whereMeasure(scope,filter,period);
  const rows=(await query(`SELECT m.assigned_user_id,COALESCE(a.email,'Nicht zugewiesen') label,
    COUNT(*)::int assigned,
    COUNT(*) FILTER (WHERE m.status IN ('open','in_progress','on_hold'))::int open,
    COUNT(*) FILTER (WHERE m.due_at<now() AND m.status NOT IN ('done','cancelled'))::int overdue,
    COUNT(*) FILTER (WHERE m.status='done')::int done,
    COUNT(*) FILTER (WHERE m.exception_reason IS NOT NULL AND m.exception_approved_at IS NULL)::int pending_feedback,
    ROUND(AVG(EXTRACT(EPOCH FROM (m.completed_at-m.created_at))/3600)
      FILTER (WHERE m.completed_at IS NOT NULL)::numeric,2) avg_hours
    ${MEASURE_FROM} WHERE ${where}
    GROUP BY m.assigned_user_id,a.email ORDER BY assigned DESC,label LIMIT 200`,params)).rows;
  return {
    generated_at:new Date().toISOString(),period:{...period},scope:scope.scope,
    items:rows.map(row=>({...row,team:null,team_available:false})),
    note:'Operative Arbeitsplanung ohne Leistungsbewertung; Schichten, Rollen und Aufgabenverteilung werden nicht als Qualitätsmerkmal gewertet.',
  };
}

export async function getHandoverAnalysis(scope:IntelligenceScope,filter:IntelligenceFilter){
  const period=resolvePeriod(filter);
  const {params,p}=sqlParams();
  const conditions=[
    `wl.tenant_id=${p(scope.tenantId)}`,
    periodCondition(p,"(h.created_at AT TIME ZONE 'Europe/Berlin')::date",period),
  ];
  const scoped=scopeCondition(p,scope,'e.site_id','e.created_by');if(scoped)conditions.push(scoped);
  const [stats,bySite,byPeriod,confirmation,openItems]=await Promise.all([
    handoverStats(scope,filter,period),
    query(`SELECT COALESCE(s.name,'Ohne Objekt') label,COUNT(DISTINCT wl.id)::int total,
      COUNT(DISTINCT wl.id) FILTER (WHERE h.status='confirmed')::int confirmed,
      COUNT(DISTINCT wl.id) FILTER (WHERE h.status='open')::int unconfirmed
      ${HANDOVER_FROM} WHERE ${conditions.join(' AND ')} GROUP BY label ORDER BY total DESC,label LIMIT 100`,params),
    query(...(()=>{
      const q=withLeadingParam(`SELECT to_char((h.created_at AT TIME ZONE 'Europe/Berlin'),$1) bucket,COUNT(DISTINCT wl.id)::int count
      ${HANDOVER_FROM} WHERE ${conditions.join(' AND ')} GROUP BY bucket ORDER BY bucket`,params,BUCKETS[filter.granularity]);
      return [q.sql,q.params] as const;
    })()),
    query(`SELECT ROUND(AVG(EXTRACT(EPOCH FROM (ws.confirmed_at-ws.created_at))/3600)
      FILTER (WHERE ws.confirmed_at IS NOT NULL)::numeric,2) avg_confirmation_hours,
      COUNT(*) FILTER (WHERE ws.confirmed_at IS NOT NULL AND ws.confirmed_at>ws.created_at+interval '24 hours')::int late_confirmations
      ${HANDOVER_FROM} WHERE ${conditions.join(' AND ')}`,params),
    query(`SELECT COUNT(DISTINCT wl.id) FILTER (WHERE cardinality(ws.offered_measure_ids)>0)::int with_measures,
      COUNT(DISTINCT wl.id) FILTER (WHERE cardinality(ws.offered_incident_ids)>0)::int with_incidents,
      COUNT(DISTINCT wl.id) FILTER (WHERE ws.state='exception')::int exceptions
      ${HANDOVER_FROM} WHERE ${conditions.join(' AND ')}`,params),
  ]);
  const summary=stats;
  const confirmationRow=confirmation.rows[0]??{};
  const itemRow=openItems.rows[0]??{};
  return {
    generated_at:new Date().toISOString(),period:{...period},scope:scope.scope,
    stats:summary,by_site:bySite.rows,by_period:byPeriod.rows,
    avg_confirmation_hours:confirmationRow.avg_confirmation_hours==null?null:Number(confirmationRow.avg_confirmation_hours),
    late_confirmations:Number(confirmationRow.late_confirmations??0),
    open_measure_items:Number(itemRow.with_measures??0),
    open_incident_items:Number(itemRow.with_incidents??0),
    problems:{
      repeated_late_confirmations:Number(confirmationRow.late_confirmations??0)>=2,
      repeated_incomplete:summary.incomplete>=2,
      critical_without_confirmation:summary.exceptions>0||summary.open_questions>0,
    },
    distinction:'Fehlende Bestätigung wird getrennt von einer tatsächlich nicht erfolgten Übergabe ausgewiesen.',
  };
}

export async function getEscalationMonitor(scope:IntelligenceScope,filter:IntelligenceFilter){
  const period=resolvePeriod(filter);
  const hasTasks=scope.actions.includes('task:read');
  const hasIncidents=scope.actions.includes('incident:read');
  const taskWhere=hasTasks?whereMeasure(scope,filter,period):{where:'FALSE',params:[] as unknown[]};
  const incidentWhere=hasIncidents?whereIncident(scope,filter,period):{where:'FALSE',params:[] as unknown[]};
  const conditions:Record<'task'|'incident',string[]>={
    task:[taskWhere.where,"m.due_at IS NOT NULL","m.status NOT IN ('done','cancelled')"],
    incident:[incidentWhere.where,'i.due_at IS NOT NULL',"i.status NOT IN ('completed','cancelled')"],
  };
  const taskParams=[...taskWhere.params];
  const incidentParams=[...incidentWhere.params];
  const offset=(filter.page-1)*filter.pageSize;
  const emptyItems={rows:[] as Array<Record<string,unknown>>};
  const emptyCount={rows:[{total:0,escalated:0,overdue:0,due_today:0,due_soon:0,unanswered:0}]};
  const [tasks,incidents,taskCount,incidentCount]=await Promise.all([
    hasTasks?query(`SELECT 'measure' type,m.id,m.title,m.status,m.due_at,m.escalation_level,m.escalated_at,
      m.reminder_count,m.exception_reason,COALESCE(s.name,'Ohne Objekt') site_name,a.email assignee_email
      ${MEASURE_FROM} WHERE ${conditions.task.join(' AND ')}
      ORDER BY m.due_at ASC NULLS LAST,m.id LIMIT $${taskParams.length+1} OFFSET $${taskParams.length+2}`,
      [...taskParams,filter.pageSize,offset]):Promise.resolve(emptyItems),
    hasIncidents?query(`SELECT 'incident' type,i.id,i.description title,i.status,i.due_at,i.escalation_level,i.escalated_at,
      i.reminder_count,i.exception_reason,COALESCE(s.name,'Ohne Objekt') site_name,NULL::text assignee_email
      ${INCIDENT_FROM} WHERE ${conditions.incident.join(' AND ')}
      ORDER BY i.due_at ASC NULLS LAST,i.id LIMIT $${incidentParams.length+1} OFFSET $${incidentParams.length+2}`,
      [...incidentParams,filter.pageSize,offset]):Promise.resolve(emptyItems),
    hasTasks?query(`SELECT COUNT(*)::int total,COUNT(*) FILTER (WHERE m.escalation_level>0)::int escalated,
      COUNT(*) FILTER (WHERE m.due_at<now())::int overdue,
      COUNT(*) FILTER (WHERE (m.due_at AT TIME ZONE 'Europe/Berlin')::date=((now() AT TIME ZONE 'Europe/Berlin'))::date)::int due_today,
      COUNT(*) FILTER (WHERE m.due_at<=now()+interval '7 days')::int due_soon,
      COUNT(*) FILTER (WHERE m.reminder_count=0 AND m.escalation_level>0)::int unanswered
      ${MEASURE_FROM} WHERE ${conditions.task.join(' AND ')}`,taskParams):Promise.resolve(emptyCount),
    hasIncidents?query(`SELECT COUNT(*)::int total,COUNT(*) FILTER (WHERE i.escalation_level>0)::int escalated,
      COUNT(*) FILTER (WHERE i.due_at<now())::int overdue,
      COUNT(*) FILTER (WHERE (i.due_at AT TIME ZONE 'Europe/Berlin')::date=((now() AT TIME ZONE 'Europe/Berlin'))::date)::int due_today,
      COUNT(*) FILTER (WHERE i.due_at<=now()+interval '7 days')::int due_soon,
      COUNT(*) FILTER (WHERE i.reminder_count=0 AND i.escalation_level>0)::int unanswered
      ${INCIDENT_FROM} WHERE ${conditions.incident.join(' AND ')}`,incidentParams):Promise.resolve(emptyCount),
  ]);
  const taskTotals=(taskCount.rows[0]??{}) as Record<string,unknown>;
  const incidentTotals=(incidentCount.rows[0]??{}) as Record<string,unknown>;
  const sum=(key:string)=>Number(taskTotals[key]??0)+Number(incidentTotals[key]??0);
  const items=[...tasks.rows,...incidents.rows].sort((a,b)=>{
    const left=a.due_at?Date.parse(String(a.due_at)):Number.MAX_SAFE_INTEGER;
    const right=b.due_at?Date.parse(String(b.due_at)):Number.MAX_SAFE_INTEGER;
    return left-right||String(a.id).localeCompare(String(b.id));
  }).slice(0,filter.pageSize);
  return {
    generated_at:new Date().toISOString(),period:{...period},scope:scope.scope,items,
    totals:{
      total:sum('total'),escalated:sum('escalated'),overdue:sum('overdue'),
      due_today:sum('due_today'),due_soon:sum('due_soon'),unanswered:sum('unanswered'),
    },
    page:filter.page,page_size:filter.pageSize,
    note:'Die Fristenberechnung stammt ausschließlich aus der P3-Eskalationslogik; das Frontend berechnet keine eigenen Fristen.',
  };
}

export function getIntegrityMonitor(scope:IntelligenceScope,filter:IntelligenceFilter){
  return integritySnapshot(scope,scope.actions.includes('integrity')).then(result=>({
    generated_at:new Date().toISOString(),
    period:resolvePeriod(filter),
    scope:scope.scope,
    last_check_at:result.last_check_at,
    last_check_result:result.last_check_result,
    valid:result.valid,
    hash_chain_valid:result.hashChainValid,
    authenticated:result.authenticated,
    hmac_available:result.hmacAvailable,
    checked_entries:result.checked_entries,
    checked_revisions:result.checked_revisions,
    status_counts:result.status_counts,
    invalid_count:result.invalid.length,
    issues:result.issues,
    references:result.invalid.slice(0,20),
    note:'Nicht überprüfbare Einträge werden nie als erfolgreich geprüft ausgewiesen.',
  }));
}

export function buildAnomalies(input:{
  scope:IntelligenceScope;
  period:IntelligencePeriod;
  overview:{entries:number;incidents:number;critical:number;escalated:number;
    openMeasures:number;openHandovers:number};
  previous:{incidents:number;critical:number}|null;
  recurring:Array<{label:string;site:string;count:number}>;
  technical:number;
  overdue:number;
}){
  const anomalies:Array<{
    title:string;area:string;site:string|null;period:{from:string;to:string};
    basis:string;rule:string;severity:'critical'|'high'|'medium';
    recommended_check:string;link:string;
  }>=[];
  const add=(value:Omit<(typeof anomalies)[number],'period'|'site'> & {site?:string|null})=>{
    anomalies.push({...value,period:{from:input.period.from,to:input.period.to},site:value.site??null});
  };
  const previous=input.previous;
  if(previous&&input.period.previousFrom){
    const change=input.overview.incidents-previous.incidents;
    if(previous.incidents>=3&&change/previous.incidents>=0.5){
      add({title:'Anstieg der Vorfallzahl',area:'incidents',basis:`${input.overview.incidents} Vorfälle aktuell, ${previous.incidents} im Vorzeitraum`,
        rule:'Vorfallzahl mindestens 50 % höher als im vorherigen gleich langen Zeitraum bei mindestens 3 Vorfällen.',
        severity:'high',recommended_check:'Vorfallliste des Zeitraums nach Objekt und Kategorie prüfen.',link:'incidents'});
    }
  }
  for(const row of input.recurring.slice(0,5))add({
    title:`Wiederkehrende Kategorie: ${row.label}`,area:'incidents',site:row.site,
    basis:`${row.count} Vorfälle derselben Kategorie im selben Objekt`,
    rule:'Mindestens zwei Vorfälle gleicher Kategorie und gleichem Objekt im Auswertungszeitraum.',
    severity:row.count>=4?'high':'medium',
    recommended_check:'Einträge und Verknüpfungen prüfen; Ursache ist nicht automatisch belegt.',
    link:'incidents',
  });
  if(input.overdue>=3)add({title:'Gehäufte überfällige Vorgänge',area:'actions',
    basis:`${input.overdue} überfällige Maßnahmen und Vorfälle`,
    rule:'Mindestens drei überfällige Vorgänge im sichtbaren Bereich.',severity:'high',
    recommended_check:'Fristen- und Eskalationsmonitor nach Verantwortlichem prüfen.',link:'escalations'});
  if(input.technical>=3)add({title:'Gehäufte technische Störungen',area:'incidents',
    basis:`${input.technical} Vorfälle des Typs technical_fault`,
    rule:'Mindestens drei technische Störungen im Auswertungszeitraum.',severity:'medium',
    recommended_check:'Technische Vorfälle nach Objekt und Zeitpunkt prüfen.',link:'incidents'});
  if(input.overview.openHandovers>=2)add({title:'Wiederholt nicht bestätigte Schichtübergaben',area:'handovers',
    basis:`${input.overview.openHandovers} offene Schichtübergaben`,
    rule:'Mindestens zwei Schichtübergaben ohne Bestätigung.',severity:'medium',
    recommended_check:'Übergaben und offene Punkte je Objekt prüfen.',link:'handovers'});
  if(input.overview.escalated>=2)add({title:'Offene eskalierte Vorgänge',area:'escalations',
    basis:`${input.overview.escalated} eskalierte Vorgänge`,
    rule:'Mindestens zwei eskalierte Vorgänge im sichtbaren Bereich.',severity:'high',
    recommended_check:'Eskalationsstufen und Rückmeldungen prüfen.',link:'escalations'});
  return anomalies;
}

export async function getAnomalies(scope:IntelligenceScope,filter:IntelligenceFilter){
  const period=resolvePeriod(filter);
  const [overview,incidents]=await Promise.all([
    getOverview(scope,filter),
    scope.actions.includes('incident:read')?getIncidentAnalysis(scope,filter):Promise.resolve(null),
  ]);
  const technical=incidents
    ?(incidents.categories as Array<{label:string;count:number}>)
      .filter((row)=>/technisch/i.test(row.label))
      .reduce((sum,row)=>sum+Number(row.count),0)
    :0;
  const previous=overview.period.previousAvailable?{
    incidents:overview.incidents.total-previousDelta(overview.kpis.incidents),
    critical:overview.incidents.critical-previousDelta(overview.kpis.critical_incidents),
  }:null;
  return {
    generated_at:new Date().toISOString(),period:{...period,previousAvailable:Boolean(period.previousFrom)},
    scope:scope.scope,
    items:buildAnomalies({
      scope,period,
      overview:{
        entries:overview.entries.total,incidents:overview.incidents.total,
        critical:overview.incidents.critical,
        escalated:overview.kpis.escalated_items.current,
        openMeasures:overview.measures.open,openHandovers:overview.handovers.open,
      },
      previous,
      recurring:incidents
        ?(incidents.recurring as Array<{label:string;site:string;count:number;hint:string}>)
          .map(({label,site,count})=>({label,site,count}))
        :[],
      technical,
      overdue:overview.measures.overdue+overview.incidents.overdue,
    }),
    note:'Regelbasierte Hinweise, keine Ursachen- oder Verantwortlichkeitsaussage.',
  };
}
function previousDelta(metric:{current:number;previous:number|null;delta:number|null;available:boolean}){
  return metric.available&&metric.delta!==null?metric.delta:0;
}

export async function buildReportSnapshot(scope:IntelligenceScope,filter:IntelligenceFilter,reportType:ReportType){
  const overview=await getOverview(scope,filter);
  const base={generated_at:overview.generated_at,period:overview.period,scope:scope.scope,report_type:reportType};
  if(reportType==='incident')return {...base,overview,incidents:await getIncidentAnalysis(scope,filter)};
  if(reportType==='actions')return {...base,overview,actions:await getActionAnalysis(scope,filter)};
  if(reportType==='object')return {...base,overview,sites:await getSiteComparison(scope,filter)};
  if(reportType==='handover')return {...base,overview,handovers:await getHandoverAnalysis(scope,filter)};
  if(reportType==='escalation')return {...base,overview,escalations:await getEscalationMonitor(scope,filter)};
  if(reportType==='integrity')return {...base,overview,integrity:await getIntegrityMonitor(scope,filter)};
  if(reportType==='management')return {...base,overview,
    anomalies:await getAnomalies(scope,filter),sites:await getSiteComparison(scope,filter)};
  return {...base,overview};
}

/** CSV aus einem bereits berechtigungsgefilterten Snapshot; alle Zellen gehärtet. */
export function snapshotToCsv(snapshot:Record<string,unknown>):string{
  const period=(snapshot.period??{}) as {from?:string;to?:string};
  const overview=(snapshot.overview??{}) as Record<string,any>;
  const reportType=String(snapshot.report_type??'');
  const rows:Array<Array<unknown>>=[
    ['Bericht',REPORT_TYPE_LABELS[reportType as ReportType]??reportType],
    ['Zeitraum',`${period.from??''} bis ${period.to??''}`],
    ['Datenstand',snapshot.generated_at??''],
    ['Kennzahl','Wert'],
  ];
  const kpis=overview.kpis??{};
  for(const [key,value] of Object.entries(kpis as Record<string,{current:number}>)){
    rows.push([key,value?.current??0]);
  }
  rows.push(['Wachbucheinträge',overview.entries?.total??0]);
  rows.push(['Vorfälle',overview.incidents?.total??0]);
  rows.push(['kritische Vorfälle',overview.incidents?.critical??0]);
  rows.push(['offene Maßnahmen',overview.measures?.open??0]);
  rows.push(['überfällige Maßnahmen',overview.measures?.overdue??0]);
  rows.push(['abgeschlossene Maßnahmen',overview.measures?.done??0]);
  rows.push(['offene Schichtübergaben',overview.handovers?.open??0]);
  rows.push(['Sicherheitslage',overview.security?.status??'Datenlage unvollständig']);
  return `\uFEFF${rows.map(row=>row.map(csvCell).join(';')).join('\r\n')}\r\n`;
}

/** PDF-Zeilen für den vorhandenen pdf-lib-Generator (Unicode, Seitenzahlen, Umbruch). */
export function snapshotToPdfLines(title:string,snapshot:Record<string,unknown>):string[]{
  const period=(snapshot.period??{}) as {from?:string;to?:string};
  const overview=(snapshot.overview??{}) as Record<string,any>;
  const lines=[
    title,
    `Berichtszeitraum: ${period.from??''} bis ${period.to??''} (Europe/Berlin)`,
    `Erstellt: ${String(snapshot.generated_at??'')}`,
    `Scope: ${String(snapshot.scope??'')}`,
    '',
    'Zentrale Kennzahlen',
  ];
  const kpis=overview.kpis??{};
  for(const [key,value] of Object.entries(kpis as Record<string,{current:number;previous:number|null;percent:number|null;available:boolean}>)){
    const compare=value.available
      ?` (Vorzeitraum: ${value.previous??0}, ${value.percent==null?'k. A.':`${value.percent} %`})`
      :' (kein Vergleichszeitraum vorhanden)';
    lines.push(`${key}: ${value.current??0}${compare}`);
  }
  lines.push('',
    `Sicherheitslage: ${overview.security?.status??'Datenlage unvollständig'}`,
    `Datenquellen vollständig: ${overview.sources?.complete===true?'ja':'nein'}`,
    `Integrität verfügbar: ${overview.integrity?.available===true?'ja':'nein'}`,
    `Letzte Integritätsprüfung: ${overview.integrity?.last_check_at??'nicht vorhanden'}`,
  );
  const anomalies=(snapshot.anomalies as {items?:Array<{title:string;rule:string}>}|undefined)?.items??[];
  if(anomalies.length){
    lines.push('','Auffälligkeiten (Hinweise, keine Ursachenaussage)');
    for(const anomaly of anomalies)lines.push(`- ${anomaly.title}: ${anomaly.rule}`);
  }
  return lines;
}

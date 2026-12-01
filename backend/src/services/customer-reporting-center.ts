/**
 * P5-Vertrag für das integrierte Kundenberichts- und Reporting-Center.
 *
 * Der Service enthält ausschließlich fachliche Regeln, die serverseitig
 * durchgesetzt werden: Berichtstypen A–H, Vorlagen-Normalisierung,
 * Kunden-/Intern-Allowlist, Zeitplanberechnung in Europe/Berlin und
 * Versand-/Archivmetadaten. Es gibt keine Beispiel-Daten und keine zweite
 * Datei- oder Versandinfrastruktur.
 */
import {createHash} from 'node:crypto';
import {query} from '../db/pool.js';
import type {CustomerReportRow,CustomerReportSummary} from './customer-report-domain.js';

export const CUSTOMER_REPORT_TYPE_SLUGS=[
  'daily','weekly','monthly','incident','measures','site','shift_handover','special',
] as const;
export type CustomerReportTypeSlug=typeof CUSTOMER_REPORT_TYPE_SLUGS[number];

export const CUSTOMER_REPORT_SECTION_KEYS=[
  'summary','distribution','evidence','measures','handover','site','signature','attachments',
] as const;
export type CustomerReportSectionKey=typeof CUSTOMER_REPORT_SECTION_KEYS[number];

export type CustomerReportType={
  slug:CustomerReportTypeSlug;code:string;label:string;description:string;
  source_kind:'combined'|'incidents'|'measures'|'handovers';
  default_period:'previous_day'|'previous_week'|'previous_month'|'rolling_30d'|'custom';
  default_sections:CustomerReportSectionKey[];
};

export const CUSTOMER_REPORT_TYPES:CustomerReportType[]=[
  {slug:'daily',code:'A',label:'Tagesbericht',description:'Alle dokumentierten Nachweise des letzten Kalendertags.',
    source_kind:'combined',default_period:'previous_day',
    default_sections:['summary','distribution','evidence','handover']},
  {slug:'weekly',code:'B',label:'Wochenbericht',description:'Nachweise, Vorfälle und Maßnahmen der letzten Kalenderwoche.',
    source_kind:'combined',default_period:'previous_week',
    default_sections:['summary','distribution','evidence','measures']},
  {slug:'monthly',code:'C',label:'Monatsbericht',description:'Monatsauswertung mit Verteilungen, Maßnahmen und Objektübersicht.',
    source_kind:'combined',default_period:'previous_month',
    default_sections:['summary','distribution','evidence','measures','site']},
  {slug:'incident',code:'D',label:'Vorfallbericht',description:'Einsätze und Alarme des gewählten Zeitraums ohne interne Einsatzfreitexte.',
    source_kind:'incidents',default_period:'rolling_30d',
    default_sections:['summary','distribution','evidence','measures']},
  {slug:'measures',code:'E',label:'Maßnahmenbericht',description:'Maßnahmen mit Status und Fälligkeit ohne interne Beschreibung.',
    source_kind:'measures',default_period:'rolling_30d',
    default_sections:['summary','distribution','measures']},
  {slug:'site',code:'F',label:'Objektbericht',description:'Alle kundenfähigen Nachweise eines Objekts im Zeitraum.',
    source_kind:'combined',default_period:'rolling_30d',
    default_sections:['summary','distribution','evidence','measures','site']},
  {slug:'shift_handover',code:'G',label:'Schichtübergabebericht',description:'Bestätigte Schichtübergaben ohne Personal- oder Ereignisdetails.',
    source_kind:'handovers',default_period:'previous_day',
    default_sections:['summary','handover','evidence']},
  {slug:'special',code:'H',label:'Sonderbericht',description:'Frei gewählter Zeitraum mit den freigegebenen Standardabschnitten.',
    source_kind:'combined',default_period:'custom',
    default_sections:['summary','distribution','evidence','measures','site','signature','attachments']},
];

export function isCustomerReportType(value:string):value is CustomerReportTypeSlug{
  return CUSTOMER_REPORT_TYPE_SLUGS.includes(value as CustomerReportTypeSlug);
}
export function customerReportType(value:string):CustomerReportType{
  return CUSTOMER_REPORT_TYPES.find(item=>item.slug===value)??CUSTOMER_REPORT_TYPES[0];
}
export function customerReportTypeLabel(value:string):string{
  return customerReportType(value).label;
}

export const CUSTOMER_REPORT_SECTION_LABELS:Record<CustomerReportSectionKey,string>={
  summary:'Management-Zusammenfassung',
  distribution:'Verteilungen',
  evidence:'Nachweise und Vorfälle',
  measures:'Maßnahmen',
  handover:'Schichtübergabe',
  site:'Objektübersicht',
  signature:'Unterschrift und Freigabe',
  attachments:'Anlagen und Hinweise',
};

/** Nur diese Felder dürfen in Kunden-PDF, Portal-API und PDF-Metadaten. */
export const CUSTOMER_REPORT_SAFE_ROW_FIELDS=['occurred_at','site_name','category','label','status','metric'] as const;
const FORBIDDEN_CUSTOMER_KEYS=/fingerprint|sha-?256|hmac|audit|permission|grant|token|secret|internal|private|employee|reviewer|approver|created_by|approved_by|reviewed_by|object_key|document_id|tenant_id|user_id/i;

export type CustomerReportBranding={
  company_name:string;
  primary_color:string;
  accent_color:string;
  header_text:string;
  footer_text:string;
  contact_name:string;
  contact_email:string;
  logo_data_url:string|null;
};
export type CustomerReportTemplateConfig={
  branding:CustomerReportBranding;
  sections:CustomerReportSectionKey[];
};

const COLOR=/^#[0-9a-fA-F]{6}$/;
const EMAIL=/^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PNG=/^data:image\/png;base64,[A-Za-z0-9+/=\s]+$/;

export const DEFAULT_CUSTOMER_REPORT_BRANDING:CustomerReportBranding={
  company_name:'',primary_color:'#123b5d',accent_color:'#0e7c78',
  header_text:'',footer_text:'Vertraulich · Nur für den benannten Kunden',
  contact_name:'',contact_email:'',logo_data_url:null,
};

function cleanText(value:unknown,max:number):string{
  // eslint-disable-next-line no-control-regex
  return typeof value==='string'?value.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,max):'';
}
function uniqueSections(value:unknown):CustomerReportSectionKey[]{
  const list=Array.isArray(value)?value:[];
  const result:CustomerReportSectionKey[]=[];
  for(const entry of list){
    if(typeof entry==='string'&&CUSTOMER_REPORT_SECTION_KEYS.includes(entry as CustomerReportSectionKey)
      &&!result.includes(entry as CustomerReportSectionKey))result.push(entry as CustomerReportSectionKey);
  }
  return result.length?result:['summary'];
}
function normalizeBranding(value:unknown):CustomerReportBranding{
  const source=value&&typeof value==='object'?value as Record<string,unknown>:{};
  const logo=typeof source.logo_data_url==='string'?source.logo_data_url.trim():'';
  const email=cleanText(source.contact_email,180);
  return {
    company_name:cleanText(source.company_name,160),
    primary_color:typeof source.primary_color==='string'&&COLOR.test(source.primary_color)
      ?source.primary_color.toLowerCase():DEFAULT_CUSTOMER_REPORT_BRANDING.primary_color,
    accent_color:typeof source.accent_color==='string'&&COLOR.test(source.accent_color)
      ?source.accent_color.toLowerCase():DEFAULT_CUSTOMER_REPORT_BRANDING.accent_color,
    header_text:cleanText(source.header_text,240),
    footer_text:cleanText(source.footer_text,240)||DEFAULT_CUSTOMER_REPORT_BRANDING.footer_text,
    contact_name:cleanText(source.contact_name,160),
    contact_email:EMAIL.test(email)?email:'',
    logo_data_url:logo&&PNG.test(logo)&&logo.length<=300_000?logo:null,
  };
}
export function normalizeCustomerReportTemplate(input:{branding?:unknown;sections?:unknown}):CustomerReportTemplateConfig{
  return {branding:normalizeBranding(input.branding),sections:uniqueSections(input.sections)};
}
export function defaultCustomerReportTemplate(type:string):CustomerReportTemplateConfig{
  const definition=customerReportType(type);
  return {branding:{...DEFAULT_CUSTOMER_REPORT_BRANDING},sections:[...definition.default_sections]};
}

/** Unveränderliche Vorlagenkopie für ein Release. */
export function customerReportTemplateSnapshot(row:Record<string,unknown>){
  const config=normalizeCustomerReportTemplate({branding:row.branding,sections:row.sections});
  return {
    id:String(row.id??''),name:cleanText(row.name,160),version:Number(row.version??1),
    report_type:isCustomerReportType(String(row.report_type??''))?String(row.report_type):'daily',
    branding:config.branding,sections:config.sections,
  };
}

/** Entfernt alle nicht kundenfähigen Felder aus einer Zeile. */
export function customerReportSafeRow(row:CustomerReportRow){
  return {
    occurred_at:String(row.occurred_at??''),
    site_name:String(row.site_name??'Ohne Objektzuordnung'),
    category:String(row.category??''),
    label:String(row.label??''),
    status:String(row.status??''),
    metric:Number(row.metric??1),
  };
}
/** Kunden-API: ausschließlich Whitelist-Felder, keine Hashes oder Auditdaten. */
export function customerReportSafeRelease(release:Record<string,unknown>,rows:CustomerReportRow[],summary:CustomerReportSummary){
  return {
    id:String(release.id??''),title:String(release.title??''),
    report_type:String(release.report_type??'daily'),
    report_type_label:customerReportTypeLabel(String(release.report_type??'daily')),
    kind:String(release.kind??''),kind_label:String(release.kind_label??''),
    customer_id:String(release.customer_id??''),customer_name:release.customer_name??null,
    report_number:release.report_number??null,version_no:Number(release.version_no??1),
    from:release.from??null,to:release.to??null,
    status:String(release.status??''),approved_at:release.approved_at??null,
    sent_at:release.sent_at??null,archived_at:release.archived_at??null,
    row_count:Number(release.row_count??rows.length),
    completeness_percent:summary.completeness_percent,
    completeness_note:summary.completeness_note,
    documentation_profile:release.documentation_profile??'DIN 77200 – Dokumentationsprofil',
    read_only:true,export_allowed:false,
    rows:rows.map(customerReportSafeRow),
  };
}
export function customerReportPayloadIsSafe(value:unknown):boolean{
  if(Array.isArray(value))return value.every(customerReportPayloadIsSafe);
  if(value&&typeof value==='object'){
    return Object.entries(value as Record<string,unknown>).every(([key,entry])=>
      !FORBIDDEN_CUSTOMER_KEYS.test(key)&&customerReportPayloadIsSafe(entry));
  }
  return true;
}

export type CustomerReportPeriodMode='previous_day'|'previous_week'|'previous_month'|'rolling_30d'|'current_period';
export type CustomerReportPeriod={from:string;to:string};

function zonedParts(instant:Date,timeZone:string){
  const parts=new Intl.DateTimeFormat('en-US',{
    timeZone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',
    second:'2-digit',hour12:false,
  }).formatToParts(instant).reduce<Record<string,string>>((result,part)=>{
    if(part.type!=='literal')result[part.type]=part.value;
    return result;
  },{});
  return {year:Number(parts.year),month:Number(parts.month),day:Number(parts.day),
    hour:Number(parts.hour)%24,minute:Number(parts.minute)};
}
function offsetMinutes(instant:Date,timeZone:string):number{
  const parts=zonedParts(instant,timeZone);
  const asUtc=Date.UTC(parts.year,parts.month-1,parts.day,parts.hour,parts.minute);
  return Math.round((asUtc-instant.getTime())/60_000);
}
/** Wandelt eine Wandzeit in der Zielzone in einen exakten Zeitpunkt. */
export function zonedInstant(year:number,month:number,day:number,hour:number,minute:number,timeZone='Europe/Berlin'):Date{
  const naive=Date.UTC(year,month-1,day,hour,minute,0,0);
  let candidate=new Date(naive);
  for(let attempt=0;attempt<3;attempt+=1){
    const adjusted=new Date(naive-offsetMinutes(candidate,timeZone)*60_000);
    if(adjusted.getTime()===candidate.getTime())break;
    candidate=adjusted;
  }
  return candidate;
}
function dayString(year:number,month:number,day:number):string{
  return `${year}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`;
}
function addDays(value:{year:number;month:number;day:number},days:number){
  const date=new Date(Date.UTC(value.year,value.month-1,value.day));
  date.setUTCDate(date.getUTCDate()+days);
  return {year:date.getUTCFullYear(),month:date.getUTCMonth()+1,day:date.getUTCDate()};
}
function weekdayIndex(value:{year:number;month:number;day:number}):number{
  const day=new Date(Date.UTC(value.year,value.month-1,value.day)).getUTCDay();
  return day===0?7:day;
}
function daysInMonth(year:number,month:number):number{
  return new Date(Date.UTC(year,month,0)).getUTCDate();
}
export function customerReportPeriod(mode:CustomerReportPeriodMode,reference=new Date(),timeZone='Europe/Berlin'):CustomerReportPeriod{
  const today=zonedParts(reference,timeZone);
  if(mode==='previous_day'){
    const day=addDays(today,-1);return {from:dayString(day.year,day.month,day.day),to:dayString(day.year,day.month,day.day)};
  }
  if(mode==='previous_week'){
    const monday=addDays(today,-((weekdayIndex(today)-1)||7));
    const sunday=addDays(monday,6);
    return {from:dayString(monday.year,monday.month,monday.day),to:dayString(sunday.year,sunday.month,sunday.day)};
  }
  if(mode==='previous_month'){
    const year=today.month===1?today.year-1:today.year;
    const month=today.month===1?12:today.month-1;
    return {from:dayString(year,month,1),to:dayString(year,month,daysInMonth(year,month))};
  }
  if(mode==='current_period'){
    return {from:dayString(today.year,today.month,1),to:dayString(today.year,today.month,today.day)};
  }
  const from=addDays(today,-29);
  return {from:dayString(from.year,from.month,from.day),to:dayString(today.year,today.month,today.day)};
}
export type CustomerReportScheduleTiming={
  frequency:'daily'|'weekly'|'monthly'|'individual';
  hour:number;minute:number;weekday?:number|null;day_of_month?:number|null;timezone?:string;
};
/** Nächster Lauf strikt nach `after`, DST-korrekt in der konfigurierten Zone. */
export function nextCustomerReportRun(schedule:CustomerReportScheduleTiming,after=new Date()):Date{
  const timeZone=schedule.timezone||'Europe/Berlin';
  const today=zonedParts(after,timeZone);
  const candidateFor=(day:{year:number;month:number;day:number},monthOffset=0)=>{
    if(monthOffset===0)return zonedInstant(day.year,day.month,day.day,schedule.hour,schedule.minute,timeZone);
    const raw=new Date(Date.UTC(day.year,day.month-1+monthOffset,1));
    const year=raw.getUTCFullYear();const month=raw.getUTCMonth()+1;
    const dayOfMonth=Math.min(schedule.day_of_month??1,daysInMonth(year,month));
    return zonedInstant(year,month,dayOfMonth,schedule.hour,schedule.minute,timeZone);
  };
  if(schedule.frequency==='daily'||schedule.frequency==='individual'){
    let day:{year:number;month:number;day:number}=today;let candidate=candidateFor(day);
    if(candidate.getTime()<=after.getTime()){day=addDays(today,1);candidate=candidateFor(day);}
    return candidate;
  }
  if(schedule.frequency==='weekly'){
    const target=Math.min(7,Math.max(1,schedule.weekday??1));
    let delta=target-weekdayIndex(today);
    if(delta<0)delta+=7;
    let day=addDays(today,delta);
    let candidate=candidateFor(day);
    if(candidate.getTime()<=after.getTime()){day=addDays(day,7);candidate=candidateFor(day);}
    return candidate;
  }
  const dayOfMonth=Math.min(28,Math.max(1,schedule.day_of_month??1));
  const day={year:today.year,month:today.month,day:dayOfMonth};
  let candidate=candidateFor(day);
  if(candidate.getTime()<=after.getTime())candidate=candidateFor(day,1);
  return candidate;
}
export function customerReportIdempotencyKey(scheduleId:string,period:CustomerReportPeriod):string{
  return `${scheduleId}:${period.from}:${period.to}`;
}
export function customerReportNumber(type:string,version:number,reference=new Date()):string{
  const definition=customerReportType(type);
  const day=zonedParts(reference,'Europe/Berlin');
  return `KB-${day.year}${String(day.month).padStart(2,'0')}${String(day.day).padStart(2,'0')}-${definition.code}-${String(version).padStart(3,'0')}`;
}
export function customerReportContentHash(content:Buffer):string{
  return createHash('sha256').update(content).digest('hex');
}

export type CustomerReportDashboard={
  total:number;drafts:number;in_review:number;approved:number;sent:number;archived:number;
  failed:number;scheduled:number;overdue:number;last_created_at:string|null;
  by_status:Record<string,number>;by_type:Record<string,number>;
};
/**
 * Kennzahlen ausschließlich aus vorhandenen Tabellen. Eine fehlende
 * Integritätsprüfung oder ein fehlender Versand wird als 0 bzw. null
 * ausgewiesen, nie als erfundener Wert.
 */
export async function customerReportDashboard(tenantId:string,siteIds:string[]|null):Promise<CustomerReportDashboard>{
  const scope=[tenantId,siteIds];
  const release=await query<Record<string,string|number|null>>(
    `SELECT COUNT(*)::int AS total,
       COUNT(*) FILTER (WHERE status='draft')::int AS drafts,
       COUNT(*) FILTER (WHERE status='in_review')::int AS in_review,
       COUNT(*) FILTER (WHERE status='approved')::int AS approved,
       COUNT(*) FILTER (WHERE status='sent')::int AS sent,
       COUNT(*) FILTER (WHERE status='archived')::int AS archived,
       MAX(created_at) AS last_created_at
     FROM customer_report_releases
     WHERE tenant_id=$1 AND ($2::uuid[] IS NULL OR allowed_site_ids && $2::uuid[])` ,scope);
  const status=await query<{status:string;total:number}>(
    `SELECT status,COUNT(*)::int AS total FROM customer_report_releases
     WHERE tenant_id=$1 AND ($2::uuid[] IS NULL OR allowed_site_ids && $2::uuid[])
     GROUP BY status`,scope);
  const type=await query<{report_type:string;total:number}>(
    `SELECT report_type,COUNT(*)::int AS total FROM customer_report_releases
     WHERE tenant_id=$1 AND ($2::uuid[] IS NULL OR allowed_site_ids && $2::uuid[])
     GROUP BY report_type`,scope);
  const schedules=await query<{scheduled:number;overdue:number}>(
    `SELECT COUNT(*)::int AS scheduled,
       COUNT(*) FILTER (WHERE next_run_at IS NOT NULL AND next_run_at < now())::int AS overdue
     FROM customer_report_schedules
     WHERE tenant_id=$1 AND enabled=true AND ($2::uuid[] IS NULL OR site_id=ANY($2::uuid[]))`,scope);
  const failed=await query<{total:number}>(
    `SELECT COUNT(*)::int AS total FROM customer_report_deliveries
     WHERE tenant_id=$1 AND status='failed' AND created_at>=now()-interval '30 days'`, [tenantId]);
  const row=release.rows[0]??{};
  const number=(value:unknown)=>Number(value??0);
  return {
    total:number(row.total),drafts:number(row.drafts),in_review:number(row.in_review),
    approved:number(row.approved),sent:number(row.sent),archived:number(row.archived),
    failed:number(failed.rows[0]?.total),scheduled:number(schedules.rows[0]?.scheduled),
    overdue:number(schedules.rows[0]?.overdue),
    last_created_at:row.last_created_at?String(row.last_created_at):null,
    by_status:Object.fromEntries(status.rows.map(entry=>[entry.status,number(entry.total)])),
    by_type:Object.fromEntries(type.rows.map(entry=>[entry.report_type,number(entry.total)])),
  };
}

export type CustomerReportDeliveryChannel='portal'|'download'|'email'|'internal';
export async function recordCustomerReportDelivery(input:{
  tenantId:string;releaseId:string;channel:CustomerReportDeliveryChannel;recipient?:string|null;
  status:'queued'|'sent'|'failed';error?:string|null;requestedBy?:string|null;
  metadata?:Record<string,unknown>;
},run:typeof query=query){
  const result=await run(
    `INSERT INTO customer_report_deliveries
      (tenant_id,release_id,channel,recipient,status,error_message,requested_by,metadata,sent_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,CASE WHEN $5='sent' THEN now() ELSE NULL END)
     RETURNING id,status,channel,created_at,sent_at`,
    [input.tenantId,input.releaseId,input.channel,input.recipient??null,input.status,
      input.error?input.error.slice(0,500):null,input.requestedBy??null,
      JSON.stringify(input.metadata??{})]);
  return result.rows[0];
}

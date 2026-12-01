/**
 * Zentraler Vertrag für kundenfähige Nachweisberichte.
 *
 * Alle Auswertungen lesen ausschließlich aus den bestehenden Fachtabellen. Es
 * gibt keine Reporting-Tabellen, keine Materialized Views und keine
 * Beispieldaten oder Mock-Werte. Die Projektion enthält bewusst keine Freitexte,
 * Mitarbeiterdaten, internen Notizen oder Bewertungen: genau diese Felder
 * dürfen in Kundenberichten und Kundenportal nicht auftauchen.
 */
import {createHash} from 'node:crypto';
import {query} from '../db/pool.js';
import {csvCell} from './reporting-domain.js';

export const CUSTOMER_REPORT_KINDS=[
  {slug:'control-walks',label:'Kontrollgänge',description:'Regelgerecht erfasste Kontrollgänge je Objekt und Kontrollpunkt.',metricLabel:'Kontrollgänge'},
  {slug:'watchbook',label:'Wachbuch',description:'Geschlossene und offene Wachbucheinträge ohne Freitext und Autordaten.',metricLabel:'Einträge'},
  {slug:'alarms',label:'Alarme',description:'Ausgelöste Alarme mit Priorität und Bearbeitungsstand.',metricLabel:'Alarme'},
  {slug:'incidents',label:'Einsätze',description:'Einsätze mit Priorität und Einsatzstatus ohne Einsatzbeschreibung.',metricLabel:'Einsätze'},
  {slug:'measures',label:'Maßnahmen',description:'Maßnahmen mit Status und Fälligkeit ohne interne Beschreibung.',metricLabel:'Maßnahmen'},
  {slug:'handovers',label:'Schichtübergaben',description:'Bestätigte Schichtübergaben ohne Ereignisdetails oder Personalnotizen.',metricLabel:'Übergaben'},
  {slug:'combined',label:'Kombinierte Nachweise',description:'Alle kundenfähigen Nachweise des Zeitraums aus den vorhandenen Fachmodulen.',metricLabel:'Nachweise'},
] as const;

export type CustomerReportKind=typeof CUSTOMER_REPORT_KINDS[number]['slug'];
export type CustomerReportRow={
  id:string;
  occurred_at:string;
  site_id:string|null;
  site_name:string|null;
  category:string;
  label:string;
  status:string;
  metric:number;
};
export type CustomerReportFilters={
  from?:string;
  to?:string;
  site_id?:string;
  customer_id?:string;
  q?:string;
  sort?:string;
  order?:'asc'|'desc';
  page?:number;
  page_size?:number;
};

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY=/^\d{4}-\d{2}-\d{2}$/;
const SORTS:Record<string,string>={
  occurred_at:'occurred_at',site_name:'site_name',category:'category',label:'label',status:'status',
};
export const MAX_CUSTOMER_REPORT_ROWS=5000;

export function isCustomerReportKind(value:string):value is CustomerReportKind{
  return CUSTOMER_REPORT_KINDS.some(kind=>kind.slug===value);
}
export function customerReportKindLabel(kind:string):string{
  return CUSTOMER_REPORT_KINDS.find(item=>item.slug===kind)?.label??kind;
}
export function customerReportMetricLabel(kind:string):string{
  return CUSTOMER_REPORT_KINDS.find(item=>item.slug===kind)?.metricLabel??'Nachweise';
}

/** Kalendertagsgrenzen in Europe/Berlin, inklusive Sommer-/Winterzeit. */
function berlinOffsetMinutes(instant:Date):number{
  const parts=new Intl.DateTimeFormat('en-US',{
    timeZone:'Europe/Berlin',year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false,
  }).formatToParts(instant).reduce<Record<string,string>>((result,part)=>{
    if(part.type!=='literal')result[part.type]=part.value;
    return result;
  },{});
  const asUtc=Date.UTC(Number(parts.year),Number(parts.month)-1,Number(parts.day),
    Number(parts.hour)%24,Number(parts.minute),Number(parts.second));
  return Math.round((asUtc-instant.getTime())/60_000);
}
function berlinBoundary(day:string,endOfDay:boolean):Date{
  const [year,month,date]=day.split('-').map(Number);
  const naive=Date.UTC(year,month-1,date,endOfDay?23:0,endOfDay?59:0,endOfDay?59:0);
  return new Date(naive-berlinOffsetMinutes(new Date(naive))*60_000);
}
function berlinDay(instant:Date):string{
  return new Intl.DateTimeFormat('en-CA',{
    timeZone:'Europe/Berlin',year:'numeric',month:'2-digit',day:'2-digit',
  }).format(instant);
}
export function customerReportDayRange(filters:CustomerReportFilters,now=new Date()){
  const today=berlinDay(now);
  const previous=new Date(now.getTime()-30*86_400_000);
  const fromDay=filters.from??berlinDay(previous);
  const toDay=filters.to??today;
  return {from:berlinBoundary(fromDay,false),to:berlinBoundary(toDay,true),fromDay,toDay};
}

const BASE_SQL:Record<CustomerReportKind,string>={
  combined:'',
  'control-walks':`SELECT ps.id::text AS id,ps.scanned_at AS occurred_at,s.id AS site_id,s.name AS site_name,
      'Kontrollgang' AS category,cp.name AS label,
      CASE ps.deviation WHEN 'none' THEN 'Regelgerecht' WHEN 'late' THEN 'Verspätet'
        WHEN 'skipped' THEN 'Ausgelassen' ELSE 'Reihenfolge abweichend' END AS status,1::integer AS metric
    FROM patrol_scans ps
    JOIN patrol_routes r ON r.tenant_id=ps.tenant_id AND r.id=ps.route_id
    JOIN control_points cp ON cp.tenant_id=ps.tenant_id AND cp.id=ps.control_point_id
    JOIN sites s ON s.tenant_id=ps.tenant_id AND s.id=r.site_id
    WHERE ps.tenant_id=$1 AND ps.scanned_at BETWEEN $2 AND $3
      AND ($4::uuid IS NULL OR r.site_id=$4) AND ($5::uuid[] IS NULL OR r.site_id=ANY($5))`,
  watchbook:`SELECT e.id::text AS id,e.created_at AS occurred_at,s.id AS site_id,s.name AS site_name,
      c.name AS category,p.name AS label,
      CASE r.status WHEN 'closed' THEN 'Geschlossen' ELSE 'Offen' END AS status,1::integer AS metric
    FROM watchbook_entries e
    JOIN LATERAL (SELECT wr.* FROM watchbook_revisions wr WHERE wr.tenant_id=e.tenant_id
      AND wr.entry_id=e.id ORDER BY wr.revision_no DESC LIMIT 1) r ON true
    JOIN watchbook_priorities p ON p.tenant_id=e.tenant_id AND p.id=r.priority_id
    JOIN watchbook_categories c ON c.tenant_id=e.tenant_id AND c.id=r.category_id
    LEFT JOIN sites s ON s.tenant_id=e.tenant_id AND s.id=e.site_id
    WHERE e.tenant_id=$1 AND e.created_at BETWEEN $2 AND $3
      AND ($4::uuid IS NULL OR e.site_id=$4) AND ($5::uuid[] IS NULL OR e.site_id=ANY($5))`,
  alarms:`SELECT a.id::text AS id,a.triggered_at AS occurred_at,s.id AS site_id,s.name AS site_name,
      'Alarm' AS category,COALESCE(p.name,p.code,'Alarm') AS label,
      CASE a.status WHEN 'open' THEN 'Offen' WHEN 'acknowledged' THEN 'Bestätigt'
        WHEN 'resolved' THEN 'Gelöst' ELSE a.status END AS status,1::integer AS metric
    FROM alarms a
    LEFT JOIN alarm_priorities p ON p.tenant_id=a.tenant_id AND p.id=a.priority_id
    LEFT JOIN sites s ON s.tenant_id=a.tenant_id AND s.id=a.site_id
    WHERE a.tenant_id=$1 AND a.triggered_at BETWEEN $2 AND $3
      AND ($4::uuid IS NULL OR a.site_id=$4) AND ($5::uuid[] IS NULL OR a.site_id=ANY($5))`,
  incidents:`SELECT i.id::text AS id,i.created_at AS occurred_at,s.id AS site_id,s.name AS site_name,
      'Einsatz' AS category,COALESCE(p.name,p.code,'Einsatz') AS label,
      CASE i.status WHEN 'initiated' THEN 'Eingeleitet' WHEN 'en_route' THEN 'Anfahrt'
        WHEN 'on_site' THEN 'Vor Ort' WHEN 'completed' THEN 'Abgeschlossen' ELSE i.status END AS status,
      1::integer AS metric
    FROM incidents i
    LEFT JOIN alarm_priorities p ON p.tenant_id=i.tenant_id AND p.id=i.priority_id
    LEFT JOIN sites s ON s.tenant_id=i.tenant_id AND s.id=i.site_id
    WHERE i.tenant_id=$1 AND i.created_at BETWEEN $2 AND $3
      AND ($4::uuid IS NULL OR i.site_id=$4) AND ($5::uuid[] IS NULL OR i.site_id=ANY($5))`,
  measures:`SELECT m.id::text AS id,m.created_at AS occurred_at,s.id AS site_id,s.name AS site_name,
      'Maßnahme' AS category,m.title AS label,
      CASE m.status WHEN 'open' THEN 'Offen' WHEN 'in_progress' THEN 'In Bearbeitung'
        WHEN 'on_hold' THEN 'Pausiert' WHEN 'done' THEN 'Abgeschlossen'
        WHEN 'cancelled' THEN 'Abgebrochen' ELSE m.status END AS status,1::integer AS metric
    FROM operations_measures m
    LEFT JOIN sites s ON s.tenant_id=m.tenant_id AND s.id=m.site_id
    WHERE m.tenant_id=$1 AND m.created_at BETWEEN $2 AND $3
      AND ($4::uuid IS NULL OR m.site_id=$4) AND ($5::uuid[] IS NULL OR m.site_id=ANY($5))`,
  handovers:`SELECT h.id::text AS id,h.created_at AS occurred_at,s.id AS site_id,s.name AS site_name,
      'Schichtübergabe' AS category,h.title AS label,
      CASE h.status WHEN 'open' THEN 'Offen' WHEN 'confirmed' THEN 'Bestätigt'
        WHEN 'voided' THEN 'Storniert' ELSE h.status END AS status,1::integer AS metric
    FROM handover_records h
    LEFT JOIN sites s ON s.tenant_id=h.tenant_id AND s.id=h.site_id
    WHERE h.tenant_id=$1 AND h.created_at BETWEEN $2 AND $3
      AND ($4::uuid IS NULL OR h.site_id=$4) AND ($5::uuid[] IS NULL OR h.site_id=ANY($5))`,
};

// Kombinierte Nachweise werden ausschließlich aus denselben, bereits
// kundenfähigen Projektionen zusammengesetzt. Kein Freitext, keine Personen-
// oder Auditdaten und keine zusätzliche Reporting-Tabelle.
BASE_SQL.combined=`SELECT * FROM (
  ${BASE_SQL['watchbook']} UNION ALL
  ${BASE_SQL.alarms} UNION ALL
  ${BASE_SQL.incidents} UNION ALL
  ${BASE_SQL['control-walks']} UNION ALL
  ${BASE_SQL.measures} UNION ALL
  ${BASE_SQL.handovers}
) AS combined_basis`;

function filterValues(tenantId:string,kind:CustomerReportKind,filters:CustomerReportFilters,allowedSiteIds?:string[]){
  const range=customerReportDayRange(filters);
  if(filters.from&&!DAY.test(filters.from))throw Object.assign(new Error('Ungültiger Beginn'),{status:400});
  if(filters.to&&!DAY.test(filters.to))throw Object.assign(new Error('Ungültiges Ende'),{status:400});
  if(range.from>range.to)throw Object.assign(new Error('Ungültiger Zeitraum'),{status:400});
  if(filters.site_id&&!UUID.test(filters.site_id))throw Object.assign(new Error('Ungültiges Objekt'),{status:400});
  const siteIds=allowedSiteIds??(filters.site_id?[filters.site_id]:undefined);
  const q=filters.q?.trim().slice(0,100);
  const pattern=q?q.replace(/[\\%_]/g,'\\$&'):null;
  return {base:[tenantId,range.from,range.to,filters.site_id??null,siteIds??null],pattern,range};
}
function sortClause(filters:CustomerReportFilters){
  const column=SORTS[filters.sort??'occurred_at']??'occurred_at';
  const direction=filters.order==='asc'?'ASC':'DESC';
  return `basis.${column} ${direction},basis.id DESC`;
}

export async function customerReportRows(tenantId:string,kind:CustomerReportKind,filters:CustomerReportFilters,allowedSiteIds?:string[]){
  const {base,pattern}=filterValues(tenantId,kind,filters,allowedSiteIds);
  const page=Math.max(1,Math.floor(filters.page??1));
  const pageSize=Math.min(MAX_CUSTOMER_REPORT_ROWS,Math.max(1,Math.floor(filters.page_size??25)));
  const where=`($6::text IS NULL OR basis.label ILIKE $6 ESCAPE '\\' OR basis.category ILIKE $6 ESCAPE '\\' OR COALESCE(basis.site_name,'') ILIKE $6 ESCAPE '\\')`;
  const values=[...base,pattern?`%${pattern}%`:null,pageSize,(page-1)*pageSize];
  const result=await query<{id:string;occurred_at:Date;site_id:string|null;site_name:string|null;category:string;label:string;status:string;metric:number}>(
    `WITH basis AS (${BASE_SQL[kind]}) SELECT basis.* FROM basis WHERE ${where} ORDER BY ${sortClause(filters)} LIMIT $7 OFFSET $8`,values);
  const count=await query<{total:number}>(
    `WITH basis AS (${BASE_SQL[kind]}) SELECT count(*)::int AS total FROM basis WHERE ${where}`,[...base,pattern?`%${pattern}%`:null]);
  const rows:CustomerReportRow[]=result.rows.map(row=>({
    id:row.id,occurred_at:new Date(row.occurred_at).toISOString(),site_id:row.site_id??null,
    site_name:row.site_name??'Ohne Objektzuordnung',category:row.category,label:row.label,
    status:row.status,metric:Number(row.metric??1),
  }));
  return {rows,total:Number(count.rows[0]?.total??0),page,page_size:pageSize};
}

/**
 * Reihenfolge-unabhängige JSON-Kanonisierung. PostgreSQL jsonb speichert
 * Objektschlüssel nicht in Einfügereihenfolge; ohne Kanonisierung wäre ein
 * gespeicherter Snapshot nach dem Laden nicht mehr reproduzierbar.
 */
function canonicalJson(value:unknown):unknown{
  if(value instanceof Date)return value.toISOString();
  if(Array.isArray(value))return value.map(canonicalJson);
  if(value&&typeof value==='object'){
    return Object.keys(value as Record<string,unknown>).sort().reduce<Record<string,unknown>>((result,key)=>{
      result[key]=canonicalJson((value as Record<string,unknown>)[key]);return result;
    },{});
  }
  return value;
}

/** Fingerprint der ersten Generation; bestehende Snapshots bleiben lesbar. */
export function customerReportFingerprint(kind:string,filters:CustomerReportFilters,rows:CustomerReportRow[]){
  const canonical={kind,from:filters.from??null,to:filters.to??null,site_id:filters.site_id??null,
    customer_id:filters.customer_id??null,q:filters.q??null,rows};
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

export const CUSTOMER_REPORT_SNAPSHOT_VERSION=2;
export const CUSTOMER_REPORT_EXPORT_VERSION=2;

export type CustomerReportSnapshotMeta={
  snapshotAt?:string|null;
  dataVersion?:string|null;
  allowedSiteIds?:string[];
  exportVersion?:number;
  comparison?:Record<string,unknown>|null;
};

/** Aktuelle Datenversion: letzter Fachzeitpunkt des Snapshots oder null. */
export function customerReportDataVersion(rows:CustomerReportRow[]):string|null{
  return rows.reduce<string|null>((latest,row)=>{
    const value=String(row.occurred_at??'');
    return value&&(!latest||value>latest)?value:latest;
  },null);
}

/**
 * Fingerprint der zweiten Generation. Er umfasst zusätzlich Kunden- und
 * Objektzuordnung, Zeitraum, Erstellungszeitpunkt, Datenversion,
 * Exportversion und die vollständige, geordnete Zeilenbasis.
 */
export function customerReportSnapshotFingerprint(
  kind:string,filters:CustomerReportFilters,rows:CustomerReportRow[],meta:CustomerReportSnapshotMeta={},
){
  const canonical={
    version:CUSTOMER_REPORT_SNAPSHOT_VERSION,kind,
    from:filters.from??null,to:filters.to??null,site_id:filters.site_id??null,
    customer_id:filters.customer_id??null,q:filters.q??null,
    allowed_site_ids:[...(meta.allowedSiteIds??[])].sort(),
    snapshot_at:meta.snapshotAt??null,data_version:meta.dataVersion??null,
    export_version:meta.exportVersion??CUSTOMER_REPORT_EXPORT_VERSION,
    comparison:meta.comparison??null,rows,
  };
  return createHash('sha256').update(JSON.stringify(canonicalJson(canonical))).digest('hex');
}

export type CustomerReportIntegrity={
  valid:boolean;
  reason?:string;
  version:number;
  row_count:number;
};
type IntegrityInput={
  kind:string;filters:CustomerReportFilters|string;rows:CustomerReportRow[]|string;
  row_count:number;fingerprint:string;fingerprint_version?:number|null;
  snapshot_at?:string|null;data_version?:string|null;allowed_site_ids?:string[]|string|null;
  comparison?:Record<string,unknown>|string|null;
};
function asRows(value:IntegrityInput['rows']):CustomerReportRow[]|null{
  if(Array.isArray(value))return value as CustomerReportRow[];
  try{const parsed=JSON.parse(String(value));return Array.isArray(parsed)?parsed as CustomerReportRow[]:null;}catch{return null;}
}
function asFilters(value:IntegrityInput['filters']):CustomerReportFilters{
  if(value&&typeof value==='object')return value;
  try{return JSON.parse(String(value));}catch{return {};}
}
function asSites(value:IntegrityInput['allowed_site_ids']):string[]{
  if(Array.isArray(value))return value.map(String);
  if(typeof value==='string'){try{const parsed=JSON.parse(value);return Array.isArray(parsed)?parsed.map(String):[];}catch{return [];}}
  return [];
}
function asComparison(value:IntegrityInput['comparison']):Record<string,unknown>|null{
  if(value&&typeof value==='object')return value as Record<string,unknown>;
  if(typeof value==='string'){try{const parsed=JSON.parse(value);return parsed&&typeof parsed==='object'?parsed as Record<string,unknown>:null;}catch{return null;}}
  return null;
}
/** Integritätsprüfung vor jeder Freigabe und jedem Export. */
export function checkCustomerReportIntegrity(release:IntegrityInput):CustomerReportIntegrity{
  const rows=asRows(release.rows);
  const version=Number(release.fingerprint_version??1);
  const base={version,row_count:rows?.length??0};
  if(!rows)return {...base,valid:false,reason:'Snapshot-Daten nicht lesbar'};
  if(rows.length!==Number(release.row_count))return {...base,valid:false,reason:'Zeilenanzahl stimmt nicht mit dem Snapshot überein'};
  if(rows.length>MAX_CUSTOMER_REPORT_ROWS)
    return {...base,valid:false,reason:`Snapshot überschreitet die Höchstgrenze von ${MAX_CUSTOMER_REPORT_ROWS.toLocaleString('de-DE')} Datensätzen`};
  if(!rows.every(row=>row&&typeof row.id==='string'&&typeof row.occurred_at==='string'
    &&typeof row.category==='string'&&typeof row.label==='string'&&typeof row.status==='string'))
    return {...base,valid:false,reason:'Snapshot enthält unvollständige Datensätze'};
  if(new Set(rows.map(row=>row.id)).size!==rows.length)
    return {...base,valid:false,reason:'Snapshot enthält doppelte Datensatz-IDs'};
  const filters=asFilters(release.filters);
  const expected=version===2
    ?customerReportSnapshotFingerprint(release.kind,filters,rows,{
      snapshotAt:release.snapshot_at??null,dataVersion:release.data_version??null,
      allowedSiteIds:asSites(release.allowed_site_ids),comparison:asComparison(release.comparison),
    })
    :customerReportFingerprint(release.kind,filters,rows);
  if(expected!==String(release.fingerprint??''))return {...base,valid:false,reason:'SHA-256-Fingerprint entspricht nicht dem Snapshot'};
  return {...base,valid:true};
}

const CLOSED_STATUSES=new Set(['Regelgerecht','Geschlossen','Gelöst','Abgeschlossen']);
const NOTABLE_STATUSES=new Set(['Verspätet','Ausgelassen','Reihenfolge abweichend','Offen','Eskaliert']);
function tally(rows:CustomerReportRow[],key:(row:CustomerReportRow)=>string):Record<string,number>{
  return rows.reduce<Record<string,number>>((result,row)=>{
    const name=key(row)||'Nicht verfügbar';
    result[name]=(result[name]??0)+1;
    return result;
  },{});
}
export type CustomerReportSummary={
  total:number;
  closed:number;
  open:number;
  notable:number;
  by_status:Record<string,number>;
  by_category:Record<string,number>;
  by_site:Record<string,number>;
  completeness_percent:number|null;
  completeness_note:string|null;
};
/** Management-Kennzahlen ausschließlich aus der gespeicherten Zeilenbasis. */
export function customerReportSummary(rows:CustomerReportRow[]):CustomerReportSummary{
  const byStatus=tally(rows,row=>row.status);
  const complete=rows.filter(row=>row.id&&row.occurred_at&&row.site_id&&row.site_name&&row.category&&row.label&&row.status).length;
  return {
    total:rows.length,
    closed:rows.filter(row=>CLOSED_STATUSES.has(row.status)).length,
    open:rows.filter(row=>!CLOSED_STATUSES.has(row.status)).length,
    notable:rows.filter(row=>NOTABLE_STATUSES.has(row.status)).length,
    by_status:byStatus,
    by_category:tally(rows,row=>row.category),
    by_site:tally(rows,row=>row.site_name??'Ohne Objektzuordnung'),
    completeness_percent:rows.length?Math.round((complete/rows.length)*1000)/10:null,
    completeness_note:rows.length?null:'Keine Daten im Berichtszeitraum',
  };
}

/** Vorheriger Zeitraum gleicher Länge, ausschließlich auf Kalendertagsbasis. */
export function customerReportPreviousRange(filters:CustomerReportFilters){
  const {fromDay,toDay}=customerReportDayRange(filters);
  const from=Date.parse(`${fromDay}T00:00:00Z`);
  const to=Date.parse(`${toDay}T00:00:00Z`);
  const days=Math.max(1,Math.round((to-from)/86_400_000)+1);
  const previousTo=new Date(from-86_400_000);
  const previousFrom=new Date(previousTo.getTime()-(days-1)*86_400_000);
  const day=(value:Date)=>value.toISOString().slice(0,10);
  return {from:day(previousFrom),to:day(previousTo)};
}
export type CustomerReportComparison={
  available:boolean;
  current_total:number;
  previous_total:number;
  change_percent:number|null;
  direction:'up'|'down'|'unchanged'|'unknown';
  note:string|null;
};
export async function customerReportComparison(
  tenantId:string,kind:CustomerReportKind,filters:CustomerReportFilters,currentTotal:number,allowedSiteIds?:string[],
):Promise<CustomerReportComparison>{
  const previous=customerReportPreviousRange(filters);
  const result=await customerReportRows(tenantId,kind,
    {...filters,from:previous.from,to:previous.to,sort:'occurred_at',order:'desc',page:1,page_size:1},allowedSiteIds);
  if(result.total===0)return {available:false,current_total:currentTotal,previous_total:0,
    change_percent:null,direction:'unknown',note:'Vergleichswerte für den Vorzeitraum nicht verfügbar'};
  const change=Math.round(((currentTotal-result.total)/result.total)*1000)/10;
  return {available:true,current_total:currentTotal,previous_total:result.total,change_percent:change,
    direction:change>0?'up':change<0?'down':'unchanged',note:null};
}

export function customerReportFilterResponse(filters:CustomerReportFilters,range:{fromDay:string;toDay:string},page:number,pageSize:number,total:number){
  return {
    from:filters.from??range.fromDay,to:filters.to??range.toDay,
    site_id:filters.site_id??null,customer_id:filters.customer_id??null,q:filters.q??null,
    sort:filters.sort??'occurred_at',order:filters.order??'desc',page,page_size:pageSize,
    total,page_count:Math.max(1,Math.ceil(total/pageSize)),timezone:'Europe/Berlin',
  };
}

const berlinDateTimeFormatter=new Intl.DateTimeFormat('de-DE',{
  timeZone:'Europe/Berlin',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit',hour12:false,
});
/** Vollständiger Zeitstempel inklusive "Uhr", identisch mit PDF und XLSX. */
export function customerReportBerlinDateTime(value:string|Date):string{
  return berlinDateTimeFormatter.format(new Date(value)).replace(/[\u00a0\u202f]/g,' ')+' Uhr';
}
export function customerReportCsvLines(rows:CustomerReportRow[]):string[]{
  return [
    ['Referenz','Zeitpunkt (Europe/Berlin)','Objekt','Kategorie','Bezeichnung','Status','Kennzahl'].map(csvCell).join(';'),
    ...rows.map(row=>[row.id,customerReportBerlinDateTime(row.occurred_at),row.site_name,
      row.category,row.label,row.status,row.metric].map(csvCell).join(';')),
  ];
}
export function customerReportTextLines(title:string,kind:string,filters:CustomerReportFilters,rows:CustomerReportRow[]):string[]{
  const range=customerReportDayRange(filters);
  return [
    `SecurityOps – ${title}`,
    `Nachweisart: ${customerReportKindLabel(kind)}`,
    `Zeitraum: ${range.fromDay} bis ${range.toDay} (Europe/Berlin)`,
    `Nachweise: ${rows.length}`,
    'Dokumentationsprofil DIN 77200; keine Zertifizierungs- oder Rechtsaussage.',
    '',
    ...rows.map(row=>`${customerReportBerlinDateTime(row.occurred_at)} | ${row.site_name} | ${row.category} | ${row.label} | ${row.status}`),
  ];
}

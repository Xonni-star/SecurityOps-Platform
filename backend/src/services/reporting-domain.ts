import type {AuthUser} from '../types/models.js';
import {effectivePermissionScope,normalizePermissionGrants,type PermissionScope} from '../types/authorization.js';
import {
  REPORTING_KEY_FLAGS,REPORTING_SOON_DAYS,REPORTING_TIMEZONE,
  type ReportingKeyFlag,
} from './reporting-config.js';

/**
 * Zentrale Domäne des Reporting-Zentrums.
 *
 * Alle Module lesen live aus den vorhandenen Fachtabellen des einzigen
 * PostgreSQL-Pools. Es gibt bewusst keinen Reporting-Store, keine Views und
 * keine zweite Datenbank: Mandantentrennung, RLS und Audit bleiben damit in
 * einer Transaktionsdomäne. Die Module A–M sind aus den realen Betriebsdomänen
 * des Systems abgeleitet und hier einmal zentral definiert.
 */
export interface ReportingModule {
  key:string;
  slug:string;
  title:string;
  description:string;
  source:string;
  /** Fachliches Zeitfeld, das den Zeitraumfilter steuert. */
  time_field:string;
  filters:string[];
}

export const REPORTING_MODULES:ReportingModule[]=[
  {key:'A',slug:'schedule',title:'Schicht- und Dienstplanung',description:'Dienste, Schichten und Besetzungen',source:'schedule_shifts',time_field:'Beginn der Schicht',filters:['from','to','site','customer','employee','search','status']},
  {key:'B',slug:'qualifications',title:'Qualifikationen',description:'Nachweise, Gültigkeit und Abläufe',source:'employee_qualifications',time_field:'Gültigkeitsende (Ablauf)',filters:['from','to','site','customer','employee','search','status']},
  {key:'C',slug:'documents',title:'Dokumentenmanagement',description:'Dokumente und Freigabestatus',source:'dms_documents',time_field:'Erstellungsdatum',filters:['from','to','site','customer','employee','search','status']},
  {key:'D',slug:'retention',title:'Aufbewahrung und Fristen',description:'Dokumentfristen und Überfälligkeiten',source:'dms_documents',time_field:'Gültigkeitsende (Frist)',filters:['from','to','site','customer','employee','search','status']},
  {key:'E',slug:'keys',title:'Schlüssel und Ausgabe',description:'Bestand, Ausgabe und Rückgabe',source:'keys',time_field:'Ausgabe- oder Anlagedatum',filters:['from','to','site','customer','search','status']},
  {key:'F',slug:'handover',title:'Übergaben',description:'Schichtübergaben und Bestätigungen',source:'handover_records',time_field:'Erstellungsdatum',filters:['from','to','site','customer','search','status']},
  {key:'G',slug:'maintenance',title:'Instandhaltung',description:'Aufträge, Fristen und Ergebnisse',source:'maintenance_orders',time_field:'Fälligkeit oder Anlagedatum',filters:['from','to','site','customer','employee','search','status']},
  {key:'H',slug:'incidents',title:'Einsätze und Vorfälle',description:'Vorfallverlauf und Einsatzstatus',source:'incidents',time_field:'Ereignisbeginn',filters:['from','to','site','customer','employee','search','status']},
  {key:'I',slug:'alarms',title:'Alarm- und Leitstellenlage',description:'Alarme, Prioritäten und Bearbeitung',source:'alarms',time_field:'Auslösezeitpunkt',filters:['from','to','site','customer','employee','search','status']},
  {key:'J',slug:'customers',title:'Kunden und Objekte',description:'Aktive Kunden-Objekt-Beziehungen',source:'customer_sites',time_field:'Beginn der Kundenbeziehung',filters:['from','to','site','customer','search','status']},
  {key:'K',slug:'worktime',title:'Arbeitszeit',description:'Erfasste Arbeitszeiten und Importe',source:'work_time_entries',time_field:'Beginn der Arbeitszeit',filters:['from','to','site','customer','employee','search','status']},
  {key:'L',slug:'measures',title:'Operationelle Maßnahmen',description:'Maßnahmen aus allen Fachbereichen',source:'operations_measures',time_field:'Anlagedatum',filters:['from','to','site','customer','employee','search','status']},
  {key:'M',slug:'audit',title:'Audit und Exporte',description:'Nachvollziehbare Änderungs- und Exportereignisse',source:'audit_events',time_field:'Ereigniszeitpunkt',filters:['from','to','search','status']},
];

export type ReportingModuleSlug=typeof REPORTING_MODULES[number]['slug'];

/**
 * Fachliche Leseberechtigung je Reporting-Modul. Das Reporting-Zentrum fasst
 * vorhandene Fachtabellen zusammen, ersetzt aber keine der bestehenden
 * Leseberechtigungen. Module mit 'own'-Scope bleiben bewusst ausgeblendet,
 * weil der zentrale SQL-Vertrag keinen Owner-Filter kennt.
 */
export const REPORTING_MODULE_PERMISSIONS:Record<ReportingModuleSlug,string>={
  schedule:'scheduling:read',
  qualifications:'qualifications:read',
  documents:'dms:read',
  retention:'dms:read',
  keys:'keys:read',
  handover:'handover:read',
  maintenance:'devices:read',
  incidents:'incidents:read',
  alarms:'alarms:read',
  customers:'customers:read',
  worktime:'timescan:read',
  measures:'operations_measures:read',
  audit:'audit:read',
};
/**
 * Maschinenlesbare Berechtigungsmatrix aller 13 Module. Die Werte entsprechen
 * den Scope-Regeln der jeweiligen Fachmodule. `own` bleibt überall ausgeschlossen:
 * Der zentrale SQL-Vertrag kennt keinen Owner-Filter, und `resource_owners`
 * existiert nur für Objekte/Geräte, nicht für die hier zusammengeführten
 * Fachdatensätze. Ein `own`-Grant würde sonst fälschlich mandantenweit lesen.
 */
export const REPORTING_MODULE_SCOPES:Record<ReportingModuleSlug,PermissionScope[]>={
  schedule:['tenant','site','system'],
  qualifications:['tenant','site','system'],
  documents:['tenant','site','system'],
  retention:['tenant','site','system'],
  keys:['tenant','site','system'],
  handover:['tenant','site','system'],
  maintenance:['tenant','site','system'],
  incidents:['tenant','site','system'],
  alarms:['tenant','site','system'],
  // Kunden- und Zeiterfassungs-Routen erlauben keinen Site-Scope; das Reporting
  // darf hier nicht weiter lesen als das Fachmodul.
  customers:['tenant','system'],
  worktime:['tenant','system'],
  measures:['tenant','site','system'],
  // Auditsitzungen tragen keinen Objektbezug. Ein Site-Scope könnte hier nur
  // leere Ergebnisse erzeugen und würde fachlich eine falsche Sicherheit suggerieren.
  audit:['tenant','system'],
};

export type ReportingFormat='csv'|'pdf'|'xlsx';
export type ReportingSort='occurred_at'|'label'|'status';

export type ReportingView='zeitraum'|'stichtag';

export interface ReportingFilters {
  from:string;
  to:string;
  /** Zeitraumverläufe oder Bestandslage zu einem expliziten Stichtag. */
  view:ReportingView;
  asOf:string;
  siteId:string|null;
  customerId:string|null;
  employeeId:string|null;
  search:string|null;
  status:string|null;
  /** Zweiter Status für KPI-Drilldowns: UND-Verknüpfung mit dem globalen Status.
   *  Mehrere fachliche Status eines KPIs werden kommasepariert als ODER-Gruppe
   *  übermittelt (z. B. "open,acknowledged,escalated"). */
  secondaryStatus:string|null;
  category:string|null;
  /** Drilldown auf einen Berliner Kalendertag (YYYY-MM-DD). */
  day:string|null;
  /** Drilldown auf eine ISO-Kalenderwoche (YYYY-IWW). */
  week:string|null;
  withoutSite:boolean;
  flag:ReportingKeyFlag|null;
  secondaryFlag:ReportingKeyFlag|null;
  page:number;
  pageSize:number;
  sort:ReportingSort;
  order:'asc'|'desc';
}

const DATE_PATTERN=/^\d{4}-\d{2}-\d{2}$/;
const WEEK_PATTERN=/^\d{4}-I\d{2}$/;
const UUID_PATTERN=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PAGE_SIZE=500;

export function isReportingModuleSlug(value:unknown):value is ReportingModuleSlug{
  return typeof value==='string'&&REPORTING_MODULES.some(module=>module.slug===value);
}

export function reportingModule(slug:string):ReportingModule{
  const module=REPORTING_MODULES.find(entry=>entry.slug===slug);
  if(!module)throw Object.assign(new Error('Unbekanntes Reporting-Modul'),{status:400});
  return module;
}

function berlinToday(){
  return new Intl.DateTimeFormat('en-CA',{
    timeZone:'Europe/Berlin',year:'numeric',month:'2-digit',day:'2-digit',
  }).format(new Date());
}

function shiftDate(value:string,days:number){
  const date=new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate()+days);
  return date.toISOString().slice(0,10);
}

function validDate(value:unknown):value is string{
  if(typeof value!=='string'||!DATE_PATTERN.test(value))return false;
  const date=new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.valueOf())&&date.toISOString().slice(0,10)===value;
}

function validIsoWeek(value:unknown):value is string{
  if(typeof value!=='string'||!WEEK_PATTERN.test(value))return false;
  const week=Number(value.slice(-2));
  return week>=1&&week<=53&&reportingIsoWeekRange(value)!==null;
}

function berlinOffsetMs(value:Date){
  const parts=new Intl.DateTimeFormat('en-US',{
    timeZone:'Europe/Berlin',year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',
  }).formatToParts(value);
  const part=(type:string)=>Number(parts.find(entry=>entry.type===type)?.value);
  const localAsUtc=Date.UTC(part('year'),part('month')-1,part('day'),part('hour'),part('minute'),part('second'));
  return localAsUtc-value.valueOf();
}

function berlinMidnight(value:string){
  const naive=new Date(`${value}T00:00:00.000Z`).valueOf();
  let offset=berlinOffsetMs(new Date(naive));
  let result=naive-offset;
  offset=berlinOffsetMs(new Date(result));
  result=naive-offset;
  return new Date(result);
}

/** Berliner Kalendertagsgrenzen als echte UTC-Zeitstempel (inkl. Sommerzeit). */
export function reportingDayRange(query:Record<string,unknown>={}){
  const today=berlinToday();
  const from=query.from===undefined?shiftDate(today,-30):query.from;
  const to=query.to===undefined?today:query.to;
  if(!validDate(from)||!validDate(to)||from>to)throw Object.assign(new Error('Ungültiger Zeitraum'),{status:400});
  return {from:berlinMidnight(from),to:new Date(berlinMidnight(shiftDate(to,1)).valueOf()-1),from_day:from,to_day:to};
}

function optionalUuid(value:unknown,name:string):string|null{
  if(value===undefined||value===null||value==='')return null;
  if(typeof value!=='string'||!UUID_PATTERN.test(value))throw Object.assign(new Error(`Ungültiger Filter ${name}`),{status:400});
  return value;
}

function integer(value:unknown,fallback:number,min:number,max:number,name:string){
  if(value===undefined||value==='')return fallback;
  const parsed=typeof value==='number'?value:Number(value);
  if(!Number.isInteger(parsed)||parsed<min||parsed>max)throw Object.assign(new Error(`Ungültiger Filter ${name}`),{status:400});
  return parsed;
}

/** Externe Filterverträge verwenden durchgehend snake_case. */
export function reportingFilterResponse(filters:ReportingFilters){
  const {siteId,customerId,employeeId,search,pageSize,view,asOf,category,day,week,withoutSite,
    flag,secondaryFlag,secondaryStatus,...rest}=filters;
  return {...rest,site_id:siteId,customer_id:customerId,employee_id:employeeId,q:search,page_size:pageSize,
    view,as_of:asOf,kategorie:category,tag:day,woche:week,ohne_objekt:withoutSite,merkmal:flag,
    merkmal_zusatz:secondaryFlag,status_zusatz:secondaryStatus};
}

/** Statusfilter für KPI-Drilldowns; als Erweiterung zum bestehenden Vertrag. */
function optionalStatus(value:unknown){
  if(value===undefined||value===null||value==='')return null;
  if(typeof value!=='string'||value.length>80)throw Object.assign(new Error('Ungültiger Filter status'),{status:400});
  return value;
}

/** KPI-Drilldowns dürfen mehrere Statuswerte als eine ODER-Gruppe übertragen. */
function optionalStatusGroup(value:unknown){
  if(value===undefined||value===null||value==='')return null;
  if(typeof value!=='string'||value.length>320)throw Object.assign(new Error('Ungültiger Filter status_zusatz'),{status:400});
  const values=value.split(',');
  if(values.some(entry=>!entry.trim()||entry.trim().length>80)){
    throw Object.assign(new Error('Ungültiger Filter status_zusatz'),{status:400});
  }
  return values.map(entry=>entry.trim()).join(',');
}

function optionalBoolean(value:unknown,name:string):boolean{
  if(value===undefined||value===null||value==='')return false;
  if(value===true||value==='true')return true;
  if(value===false||value==='false')return false;
  throw Object.assign(new Error(`Ungültiger Filter ${name}`),{status:400});
}

function optionalFlag(value:unknown):ReportingKeyFlag|null{
  if(value===undefined||value===null||value==='')return null;
  if(typeof value!=='string'||!REPORTING_KEY_FLAGS.includes(value as ReportingKeyFlag)){
    throw Object.assign(new Error('Ungültiger Filter merkmal'),{status:400});
  }
  return value as ReportingKeyFlag;
}

export function parseReportingFilters(query:Record<string,unknown>):ReportingFilters{
  const today=berlinToday();
  const from=query.from===undefined?shiftDate(today,-30):query.from;
  const to=query.to===undefined?today:query.to;
  if(!validDate(from)||!validDate(to)||from>to)throw Object.assign(new Error('Ungültiger Zeitraum'),{status:400});
  const view=query.view===undefined||query.view===''? 'zeitraum':String(query.view);
  if(view!=='zeitraum'&&view!=='stichtag')throw Object.assign(new Error('Ungültige Betrachtung'),{status:400});
  const asOf=query.as_of===undefined||query.as_of===''?today:query.as_of;
  if(!validDate(asOf))throw Object.assign(new Error('Ungültiger Stichtag'),{status:400});
  const sort=query.sort===undefined?'occurred_at':String(query.sort);
  if(!['occurred_at','label','status'].includes(sort))throw Object.assign(new Error('Ungültige Sortierung'),{status:400});
  const order=query.order===undefined?'desc':String(query.order);
  if(order!=='asc'&&order!=='desc')throw Object.assign(new Error('Ungültige Sortierrichtung'),{status:400});
  const search=typeof query.q==='string'&&query.q.trim()?query.q.trim().slice(0,160):null;
  const siteId=optionalUuid(query.site_id,'site_id');
  // Das Frontend und die API verwenden „ohne_objekt“; „without_site“ bleibt
  // als historischer Alias erhalten, damit alte Drilldown-Links weiter wirken.
  const withoutSiteValue=query.ohne_objekt??query.without_site;
  const withoutSite=optionalBoolean(withoutSiteValue,'ohne_objekt');
  if(siteId&&withoutSite)throw Object.assign(new Error('Objekt und „ohne Objekt“ schließen sich aus'),{status:400});
  const category=typeof query.kategorie==='string'&&query.kategorie.trim()?query.kategorie.trim().slice(0,160):null;
  const day=query.tag===undefined||query.tag===''?null:query.tag;
  if(day!==null&&!validDate(day))throw Object.assign(new Error('Ungültiger Filter tag'),{status:400});
  const week=query.woche===undefined||query.woche===''?null:query.woche;
  if(week!==null&&!validIsoWeek(week))throw Object.assign(new Error('Ungültiger Filter woche'),{status:400});
  return {
    from,to,view,asOf,
    siteId,
    customerId:optionalUuid(query.customer_id,'customer_id'),
    employeeId:optionalUuid(query.employee_id,'employee_id'),
    search,
    status:optionalStatus(query.status),
    secondaryStatus:optionalStatusGroup(query.status_zusatz),
    category,
    day,
    week,
    withoutSite,
    flag:optionalFlag(query.merkmal),
    secondaryFlag:optionalFlag(query.merkmal_zusatz),
    page:integer(query.page,1,1,100000,'page'),
    pageSize:integer(query.page_size,25,1,MAX_PAGE_SIZE,'page_size'),
    sort:sort as ReportingSort,
    order:order as 'asc'|'desc',
  };
}

/**
 * Site-Scope aus der bestehenden RBAC-Domäne – keine zweite Rechteprüfung.
 * Für Module wird der Scope aus deren Fachrecht abgeleitet, damit ein
 * site-beschränkter Fachbenutzer nicht über reports:read auf Mandantenebene
 * sieht, was er in der Fachdomäne nicht sehen dürfte.
 */
export function reportingSiteScope(user:AuthUser,permission='reports:read'):string[]|null{
  const grants=normalizePermissionGrants(user.permissionGrants,user.permissions);
  const scope=effectivePermissionScope(grants,permission,{
    role:user.role,isSystemAdmin:user.isSystemAdmin===true,
  });
  return scope==='site'?(user.siteIds??[]):null;
}

const berlinDay="(now() AT TIME ZONE 'Europe/Berlin')::date";

/** Normalisierte, aber ungefilterte Fachdaten je Modul.
 *  Jede Zeile entspricht genau einem Fachdatensatz. Mitarbeiterlisten werden
 *  aggregiert, damit eine Schicht nicht pro Zuordnung mehrfach gezählt wird. */
const MODULE_SQL:Record<ReportingModuleSlug,string>={
  schedule:`SELECT sh.id::text AS id,
    concat_ws(' · ',p.name,sh.role_code,COALESCE(string_agg(e.name,', ' ORDER BY e.name),'unbesetzt')) AS label,
    CASE WHEN COUNT(sa.id) FILTER (WHERE sa.status='assigned')=0 THEN 'unbesetzt'
      WHEN COUNT(sa.id) FILTER (WHERE sa.status='assigned')>1 THEN 'mehrfach besetzt'
      ELSE 'besetzt' END AS status,
    sh.site_id,NULL::uuid AS customer_id,NULL::uuid AS employee_id,
    COALESCE(array_agg(sa.employee_id) FILTER (WHERE sa.status='assigned'),'{}'::uuid[]) AS employee_ids,
    sh.starts_at AS occurred_at,
    jsonb_build_object('Plan',p.name,'Beginn',to_char(sh.starts_at AT TIME ZONE 'Europe/Berlin','YYYY-MM-DD HH24:MI'),
      'Ende',to_char(sh.ends_at AT TIME ZONE 'Europe/Berlin','YYYY-MM-DD HH24:MI'),
      'Zugewiesene Mitarbeiter',COUNT(sa.id) FILTER (WHERE sa.status='assigned')) AS details,
    COUNT(sa.id) FILTER (WHERE sa.status='assigned')::numeric AS metric,
    'Zugewiesene Mitarbeiter' AS metric_label
    FROM schedule_shifts sh
    JOIN schedule_periods p ON p.tenant_id=sh.tenant_id AND p.id=sh.period_id
    LEFT JOIN schedule_assignments sa ON sa.tenant_id=sh.tenant_id AND sa.shift_id=sh.id AND sa.status='assigned'
    LEFT JOIN employees e ON e.tenant_id=sa.tenant_id AND e.id=sa.employee_id
    WHERE sh.tenant_id=$1
    GROUP BY sh.id,p.name,p.status,sh.site_id,sh.starts_at,sh.ends_at,sh.role_code`,
  qualifications:`SELECT q.id::text AS id,
    concat_ws(' · ',e.name,COALESCE((SELECT MIN(c.name) FROM qualification_catalog c WHERE c.tenant_id=q.tenant_id
      AND (c.id=q.catalog_id OR (q.catalog_id IS NULL AND c.code=q.code))),q.code)) AS label,
    CASE WHEN q.revoked_at IS NOT NULL OR q.status IN ('revoked','invalid') THEN 'ungueltig'
      WHEN q.valid_until IS NOT NULL AND q.valid_until<${berlinDay} THEN 'abgelaufen'
      WHEN q.status='valid' THEN 'gueltig' ELSE q.status END AS status,
    NULL::uuid AS site_id,NULL::uuid AS customer_id,q.employee_id,ARRAY[q.employee_id] AS employee_ids,
    (COALESCE(q.valid_until,q.valid_from,q.issued_on,${berlinDay})::timestamp AT TIME ZONE 'Europe/Berlin') AS occurred_at,
    jsonb_build_object('Code',q.code,'Gueltig bis',to_char(q.valid_until,'YYYY-MM-DD')) AS details,
    CASE WHEN q.valid_until IS NULL THEN NULL ELSE (q.valid_until-${berlinDay}) END AS metric,
    'Tage bis Ablauf' AS metric_label
    FROM employee_qualifications q
    JOIN employees e ON e.tenant_id=q.tenant_id AND e.id=q.employee_id
    WHERE q.tenant_id=$1`,
  documents:`SELECT d.id::text AS id,d.title AS label,d.approval_status AS status,
    d.site_id,d.customer_id,d.responsible_employee_id AS employee_id,
    CASE WHEN d.responsible_employee_id IS NULL THEN '{}'::uuid[] ELSE ARRAY[d.responsible_employee_id] END AS employee_ids,
    d.created_at AS occurred_at,
    jsonb_build_object('Dokumentart',d.document_type,'Version',v.version_no,'Groesse (KiB)',round(v.size_bytes/1024.0,2)) AS details,
    round(v.size_bytes/1024.0,2) AS metric,'KiB' AS metric_label
    FROM dms_documents d
    LEFT JOIN LATERAL (
      SELECT v.version_no,v.size_bytes FROM dms_versions v
      WHERE v.tenant_id=d.tenant_id AND v.document_id=d.id
        AND v.lifecycle_state='available' AND v.deleted_at IS NULL
      ORDER BY v.version_no DESC LIMIT 1
    ) v ON TRUE
    WHERE d.tenant_id=$1 AND d.document_status='active'`,
  retention:`SELECT d.id::text AS id,d.title AS label,
    CASE WHEN d.valid_until<${berlinDay} THEN 'ueberfaellig'
      WHEN d.valid_until<=${berlinDay}+30 THEN 'bald faellig' ELSE 'aktiv' END AS status,
    d.site_id,d.customer_id,d.responsible_employee_id AS employee_id,
    CASE WHEN d.responsible_employee_id IS NULL THEN '{}'::uuid[] ELSE ARRAY[d.responsible_employee_id] END AS employee_ids,
    (d.valid_until::timestamp AT TIME ZONE 'Europe/Berlin') AS occurred_at,
    jsonb_build_object('Gueltig ab',to_char(d.valid_from,'YYYY-MM-DD'),'Gueltig bis',to_char(d.valid_until,'YYYY-MM-DD')) AS details,
    (d.valid_until-${berlinDay}) AS metric,'Tage' AS metric_label
    FROM dms_documents d
    WHERE d.tenant_id=$1 AND d.document_status='active' AND d.valid_until IS NOT NULL`,
  keys:`SELECT k.id::text AS id,concat_ws(' · ',k.key_code,k.label) AS label,k.status,
    k.site_id,NULL::uuid AS customer_id,k.holder_employee_id AS employee_id,
    CASE WHEN k.holder_employee_id IS NULL THEN '{}'::uuid[] ELSE ARRAY[k.holder_employee_id] END AS employee_ids,
    COALESCE(k.issued_at,k.created_at) AS occurred_at,
    jsonb_build_object('Typ',k.key_type,'Ausgabe',to_char(k.issued_at AT TIME ZONE 'Europe/Berlin','YYYY-MM-DD HH24:MI')) AS details,
    NULL::numeric AS metric,NULL::text AS metric_label
    FROM keys k WHERE k.tenant_id=$1`,
  handover:`SELECT h.id::text AS id,h.title AS label,h.status,h.site_id,
    NULL::uuid AS customer_id,NULL::uuid AS employee_id,'{}'::uuid[] AS employee_ids,h.created_at AS occurred_at,
    jsonb_build_object('Schicht',h.shift_id::text) AS details,
    NULL::numeric AS metric,NULL::text AS metric_label
    FROM handover_records h WHERE h.tenant_id=$1`,
  maintenance:`SELECT mo.id::text AS id,concat_ws(' · ',mo.order_number,mo.description) AS label,
    mo.status,mo.site_id,NULL::uuid AS customer_id,mo.responsible_employee_id AS employee_id,
    CASE WHEN mo.responsible_employee_id IS NULL THEN '{}'::uuid[] ELSE ARRAY[mo.responsible_employee_id] END AS employee_ids,
    COALESCE(mo.due_on::timestamp AT TIME ZONE 'Europe/Berlin',mo.created_at) AS occurred_at,
    jsonb_build_object('Prioritaet',mo.priority_code,'Faellig',to_char(mo.due_on,'YYYY-MM-DD')) AS details,
    CASE WHEN mo.due_on IS NULL THEN NULL ELSE (mo.due_on-${berlinDay}) END AS metric,
    'Tage bis Frist' AS metric_label
    FROM maintenance_orders mo WHERE mo.tenant_id=$1`,
  incidents:`SELECT i.id::text AS id,i.description AS label,i.status,i.site_id,
    i.customer_id,i.employee_id,
    CASE WHEN i.employee_id IS NULL THEN '{}'::uuid[] ELSE ARRAY[i.employee_id] END AS employee_ids,
    i.created_at AS occurred_at,
    jsonb_build_object('Prioritaet',p.code,'Alarm',i.alarm_id::text) AS details,
    NULL::numeric AS metric,NULL::text AS metric_label
    FROM incidents i
    LEFT JOIN alarm_priorities p ON p.tenant_id=i.tenant_id AND p.id=i.priority_id
    WHERE i.tenant_id=$1`,
  alarms:`SELECT a.id::text AS id,COALESCE(a.description,a.type) AS label,a.status,
    a.site_id,NULL::uuid AS customer_id,a.employee_id,
    CASE WHEN a.employee_id IS NULL THEN '{}'::uuid[] ELSE ARRAY[a.employee_id] END AS employee_ids,
    a.triggered_at AS occurred_at,
    jsonb_build_object('Schwere',a.severity,'Prioritaet',p.code,'Typ',a.type) AS details,
    NULL::numeric AS metric,NULL::text AS metric_label
    FROM alarms a
    LEFT JOIN alarm_priorities p ON p.tenant_id=a.tenant_id AND p.id=a.priority_id
    WHERE a.tenant_id=$1`,
  customers:`SELECT cs.id::text AS id,concat_ws(' · ',c.name,s.name) AS label,
    cs.relationship_status AS status,cs.site_id,cs.customer_id,NULL::uuid AS employee_id,'{}'::uuid[] AS employee_ids,
    COALESCE(cs.starts_on::timestamp AT TIME ZONE 'Europe/Berlin',cs.created_at) AS occurred_at,
    jsonb_build_object('Beziehung',cs.relationship_type,'Hauptobjekt',cs.is_primary) AS details,
    NULL::numeric AS metric,NULL::text AS metric_label
    FROM customer_sites cs
    JOIN customers c ON c.tenant_id=cs.tenant_id AND c.id=cs.customer_id
    JOIN sites s ON s.tenant_id=cs.tenant_id AND s.id=cs.site_id
    WHERE cs.tenant_id=$1`,
  worktime:`SELECT w.id::text AS id,concat_ws(' · ',w.provider,w.external_id) AS label,
    w.status,NULL::uuid AS site_id,NULL::uuid AS customer_id,w.employee_id,
    CASE WHEN w.employee_id IS NULL THEN '{}'::uuid[] ELSE ARRAY[w.employee_id] END AS employee_ids,
    w.started_at AS occurred_at,
    jsonb_build_object('Anbieter',w.provider,'Ende',to_char(w.ended_at AT TIME ZONE 'Europe/Berlin','YYYY-MM-DD HH24:MI')) AS details,
    round(w.minutes/60.0::numeric,2) AS metric,'Stunden' AS metric_label
    FROM work_time_entries w WHERE w.tenant_id=$1 AND w.status<>'deleted'`,
  measures:`SELECT om.id::text AS id,om.title AS label,om.status,om.site_id,
    NULL::uuid AS customer_id,om.assigned_employee_id AS employee_id,
    CASE WHEN om.assigned_employee_id IS NULL THEN '{}'::uuid[] ELSE ARRAY[om.assigned_employee_id] END AS employee_ids,
    om.created_at AS occurred_at,
    jsonb_build_object('Modul',om.module,'Prioritaet',om.priority,'Faellig',to_char(om.due_at AT TIME ZONE 'Europe/Berlin','YYYY-MM-DD HH24:MI')) AS details,
    NULL::numeric AS metric,NULL::text AS metric_label
    FROM operations_measures om WHERE om.tenant_id=$1`,
  audit:`SELECT ae.id::text AS id,ae.event_type AS label,'—' AS status,
    NULL::uuid AS site_id,NULL::uuid AS customer_id,NULL::uuid AS employee_id,'{}'::uuid[] AS employee_ids,
    ae.created_at AS occurred_at,ae.details AS details,
    NULL::numeric AS metric,NULL::text AS metric_label
    FROM audit_events ae WHERE ae.tenant_id=$1`,
};

interface SnapshotContext { asOf:string; soonDays:number }

/**
 * Stichtagsbez Fachdaten. Im Gegensatz zu den Zeitraumabfragen werden hier
 * Bestandslagen und Fristen nicht über ein Ereignisdatum in den Berichtszeitraum
 * gezwungen. Ungültige, fehlende und widersprüchliche Daten werden nie als
 * gültig oder bald fällig klassifiziert.
 */
const SNAPSHOT_SQL:Partial<Record<ReportingModuleSlug,(context:SnapshotContext)=>string>>={
  qualifications:({asOf,soonDays})=>{
    const stichtag=`'${asOf}'::date`;
    const evidenceRequired='(c.required_document_type IS NOT NULL OR COALESCE(jsonb_array_length(c.required_documents),0)>0)';
    const status=`CASE
      WHEN q.revoked_at IS NOT NULL OR q.status='revoked' THEN 'widerrufen'
      WHEN q.status='invalid' OR c.active=false OR q.valid_until IS NULL THEN 'ungueltig'
      WHEN q.valid_until<${stichtag} THEN 'abgelaufen'
      WHEN q.valid_from>${stichtag} THEN 'noch_nicht_gueltig'
      WHEN ${evidenceRequired} AND q.document_id IS NULL THEN 'nachweis_fehlt'
      WHEN ${evidenceRequired} AND (d.document_status IS DISTINCT FROM 'active'
        OR d.approval_status IS DISTINCT FROM 'approved'
        OR dv.lifecycle_state IS DISTINCT FROM 'available') THEN 'freigabe_ausstehend'
      WHEN ${evidenceRequired} AND (d.valid_from>${stichtag} OR d.valid_until<${stichtag}) THEN 'abgelaufen'
      WHEN q.valid_until<=${stichtag}+${soonDays} THEN 'bald faellig'
      ELSE 'gueltig' END`;
    return `WITH bewertet AS (
      SELECT q.id,q.code,q.employee_id,q.valid_until,q.valid_from,
        concat_ws(' · ',e.name,COALESCE(c.name,q.code)) AS label,
        ${status} AS status,
        jsonb_build_object('Code',q.code,'Gueltig ab',to_char(q.valid_from,'YYYY-MM-DD'),
          'Gueltig bis',to_char(q.valid_until,'YYYY-MM-DD'),'Nachweis',q.document_id::text,
          'Katalog aktiv',c.active) AS details
      FROM employee_qualifications q
      JOIN employees e ON e.tenant_id=q.tenant_id AND e.id=q.employee_id
      LEFT JOIN qualification_catalog c ON c.tenant_id=q.tenant_id AND (
        (q.catalog_id IS NOT NULL AND c.id=q.catalog_id) OR (q.catalog_id IS NULL AND c.code=q.code))
      LEFT JOIN dms_documents d ON d.tenant_id=q.tenant_id AND d.id=q.document_id
      LEFT JOIN LATERAL (
        SELECT v.lifecycle_state FROM dms_versions v
        WHERE v.tenant_id=d.tenant_id AND v.document_id=d.id AND v.lifecycle_state='available'
        ORDER BY v.version_no DESC LIMIT 1
      ) dv ON TRUE
      WHERE q.tenant_id=$1
    )
    SELECT id::text AS id,label,status,
      NULL::uuid AS site_id,NULL::uuid AS customer_id,employee_id,ARRAY[employee_id] AS employee_ids,
      (${stichtag}::timestamp AT TIME ZONE 'Europe/Berlin') AS occurred_at,
      details,false::boolean AS flag_defekt,false::boolean AS flag_ohne_halter,false::boolean AS flag_vermisst,
      false::boolean AS flag_ungeklaert,
      CASE WHEN status IN ('gueltig','bald faellig') THEN (valid_until-${stichtag}) ELSE NULL END AS metric,
      'Tage bis Ablauf' AS metric_label
    FROM bewertet`;
  },
  retention:({asOf,soonDays})=>{
    const stichtag=`'${asOf}'::date`;
    return `SELECT d.id::text AS id,d.title AS label,
      CASE WHEN d.valid_until<${stichtag} THEN 'ueberfaellig'
        WHEN d.valid_until<=${stichtag}+${soonDays} THEN 'bald faellig' ELSE 'aktiv' END AS status,
      d.site_id,d.customer_id,d.responsible_employee_id AS employee_id,
      CASE WHEN d.responsible_employee_id IS NULL THEN '{}'::uuid[] ELSE ARRAY[d.responsible_employee_id] END AS employee_ids,
      (${stichtag}::timestamp AT TIME ZONE 'Europe/Berlin') AS occurred_at,
      jsonb_build_object('Gueltig ab',to_char(d.valid_from,'YYYY-MM-DD'),
        'Gueltig bis',to_char(d.valid_until,'YYYY-MM-DD')) AS details,
      false::boolean AS flag_defekt,false::boolean AS flag_ohne_halter,false::boolean AS flag_vermisst,
      false::boolean AS flag_ungeklaert,
      (d.valid_until-${stichtag}) AS metric,'Tage' AS metric_label
      FROM dms_documents d
      WHERE d.tenant_id=$1 AND d.document_status='active' AND d.valid_until IS NOT NULL`;
  },
  keys:({asOf})=>{
    const stichtag=`'${asOf}'::date`;
    const tagesende=`((${stichtag}+1)::timestamp AT TIME ZONE 'Europe/Berlin')`;
    // Der Stichtag wird ausschließlich aus den vorhandenen, unveränderlichen
    // Ereignissen rekonstruiert. Aktuelle Stammdatenfelder der keys-Tabelle
    // dürfen den historischen Zustand nicht verfälschen. Wo keine Ereignisse
    // bis zum Stichtag vorliegen, bleibt der Zustand bewusst ungeklärt.
    return `WITH vorhanden AS (
      SELECT tenant_id,key_id FROM key_movements
      WHERE tenant_id=$1 AND created_at<${tagesende}
      GROUP BY tenant_id,key_id
      UNION
      SELECT tenant_id,id AS key_id FROM keys
      WHERE tenant_id=$1 AND created_at<${tagesende}
    ),
    letzte_bewegung AS (
      SELECT DISTINCT ON (tenant_id,key_id)
        tenant_id,key_id,to_status::text AS bewegungsstatus,
        holder_user_id,holder_employee_id,created_at AS bewegungszeit,id::text AS bewegungs_id
      FROM key_movements
      WHERE tenant_id=$1 AND created_at<${tagesende}
      ORDER BY tenant_id,key_id,created_at DESC,id DESC
    ),
    letzte_ausgabe AS (
      SELECT DISTINCT ON (tenant_id,key_id)
        tenant_id,key_id,due_at,created_at AS ausgegeben_am,id::text AS ausgabe_id
      FROM key_receipts
      WHERE tenant_id=$1 AND kind='issue' AND created_at<${tagesende}
      ORDER BY tenant_id,key_id,created_at DESC,id DESC
    ),
    letzte_rueckgabe AS (
      SELECT DISTINCT ON (tenant_id,key_id)
        tenant_id,key_id,created_at AS zurueckgegeben_am,id::text AS rueckgabe_id
      FROM key_receipts
      WHERE tenant_id=$1 AND kind='return' AND created_at<${tagesende}
      ORDER BY tenant_id,key_id,created_at DESC,id DESC
    ),
    bewertet AS (
      SELECT k.*,
        CASE
          WHEN b.key_id IS NULL THEN NULL::text
          WHEN b.bewegungsstatus IN ('lost','blocked','deactivated') THEN b.bewegungsstatus
          WHEN b.bewegungsstatus IN ('issued','overdue') AND a.due_at IS NULL THEN 'issued'
          WHEN b.bewegungsstatus IN ('issued','overdue') AND a.due_at<${tagesende} THEN 'overdue'
          WHEN b.bewegungsstatus IN ('issued','overdue') THEN 'issued'
          ELSE b.bewegungsstatus END AS anzeigestatus,
        b.holder_user_id AS historischer_halter_user,
        b.holder_employee_id AS historischer_halter_mitarbeiter,
        a.due_at AS historische_faelligkeit,
        a.ausgegeben_am,r.zurueckgegeben_am,
        (b.key_id IS NULL OR EXISTS (SELECT 1 FROM key_loss_reports l
          WHERE l.tenant_id=k.tenant_id AND l.key_id=k.id AND l.reported_at IS NOT NULL
            AND l.reported_at<${tagesende} AND l.status='closed' AND l.updated_at>=${tagesende})) AS zustand_ungeklaert,
        zustand.condition AS letzter_zustand,
        inv.found AS inventur_gefunden,
        inv.expected_present AS inventur_erwartet,
        EXISTS (SELECT 1 FROM key_loss_reports l WHERE l.tenant_id=k.tenant_id AND l.key_id=k.id
          AND l.status<>'closed' AND l.lost_at<${tagesende}
          AND l.reported_at IS NOT NULL AND l.reported_at<${tagesende}) AS offene_verlustmeldung
      FROM keys k
      JOIN vorhanden v ON v.tenant_id=k.tenant_id AND v.key_id=k.id
      LEFT JOIN letzte_bewegung b ON b.tenant_id=k.tenant_id AND b.key_id=k.id
      LEFT JOIN letzte_ausgabe a ON a.tenant_id=k.tenant_id AND a.key_id=k.id
      LEFT JOIN letzte_rueckgabe r ON r.tenant_id=k.tenant_id AND r.key_id=k.id
      LEFT JOIN LATERAL (
        SELECT i.actual_condition,i.found,i.expected_present
        FROM key_inventory_check_items i
        JOIN key_inventory_checks c ON c.tenant_id=i.tenant_id AND c.id=i.check_id
        WHERE i.tenant_id=k.tenant_id AND i.key_id=k.id AND c.checked_at<${tagesende}
        ORDER BY c.checked_at DESC,c.id DESC LIMIT 1
      ) inv ON TRUE
      LEFT JOIN LATERAL (
        SELECT condition,ereignis_zeitpunkt,ereignis_id FROM (
          SELECT r.condition,r.created_at AS ereignis_zeitpunkt,r.id::text AS ereignis_id
            FROM key_receipts r WHERE r.tenant_id=k.tenant_id AND r.key_id=k.id
              AND r.kind='return' AND r.created_at<${tagesende}
          UNION ALL
          SELECT i.actual_condition,c.checked_at AS ereignis_zeitpunkt,c.id::text AS ereignis_id
            FROM key_inventory_check_items i
            JOIN key_inventory_checks c ON c.tenant_id=i.tenant_id AND c.id=i.check_id
            WHERE i.tenant_id=k.tenant_id AND i.key_id=k.id AND c.checked_at<${tagesende}
        ) ereignisse
        ORDER BY ereignis_zeitpunkt DESC,ereignis_id DESC LIMIT 1
      ) zustand ON TRUE
      WHERE k.tenant_id=$1
    )
    SELECT k.id::text AS id,concat_ws(' · ',k.key_code,k.label) AS label,
      k.anzeigestatus AS status,k.site_id,NULL::uuid AS customer_id,
      k.historischer_halter_mitarbeiter AS employee_id,
      COALESCE(array_remove(ARRAY[k.historischer_halter_mitarbeiter,k.responsible_employee_id]::uuid[],NULL),'{}'::uuid[]) AS employee_ids,
      (${stichtag}::timestamp AT TIME ZONE 'Europe/Berlin') AS occurred_at,
      jsonb_build_object('Typ',k.key_type,
        'Ausgabe',to_char(k.ausgegeben_am AT TIME ZONE 'Europe/Berlin','YYYY-MM-DD HH24:MI'),
        'Rueckgabe',to_char(k.zurueckgegeben_am AT TIME ZONE 'Europe/Berlin','YYYY-MM-DD HH24:MI'),
        'Faellig',to_char(k.historische_faelligkeit AT TIME ZONE 'Europe/Berlin','YYYY-MM-DD HH24:MI'),
        'Letzter Zustand',k.letzter_zustand,
        'Inventur gefunden',CASE WHEN k.inventur_erwartet IS NULL THEN NULL ELSE k.inventur_gefunden END,
        'Halter am Stichtag',COALESCE(u.email,e.name),
        'Verantwortlich (aktueller Stamm)',er.name,
        'Objekt (aktueller Stamm)',k.site_id::text,
        'Historische Rekonstruktion',CASE WHEN k.zustand_ungeklaert
          THEN 'unvollständig – Ereignisse oder Verlustmeldungsverlauf bis zum Stichtag unvollständig'
          ELSE 'aus Schlüsselereignissen bis zum Stichtag' END) AS details,
      NULL::numeric AS metric,NULL::text AS metric_label,
      COALESCE(k.letzter_zustand='nonfunctional',false) AS flag_defekt,
      COALESCE(k.anzeigestatus IN ('issued','overdue') AND k.historischer_halter_user IS NULL
        AND k.historischer_halter_mitarbeiter IS NULL,false) AS flag_ohne_halter,
      COALESCE(k.anzeigestatus='lost' OR k.offene_verlustmeldung
        OR (k.inventur_erwartet=true AND k.inventur_gefunden=false),false) AS flag_vermisst,
      COALESCE(k.zustand_ungeklaert,false) AS flag_ungeklaert
    FROM bewertet k
    LEFT JOIN users u ON u.tenant_id=k.tenant_id AND u.id=k.historischer_halter_user
    LEFT JOIN employees e ON e.tenant_id=k.tenant_id AND e.id=k.historischer_halter_mitarbeiter
    LEFT JOIN employees er ON er.tenant_id=k.tenant_id AND er.id=k.responsible_employee_id`;
  },
};

/**
 * Fachliche Auflösung von Objekt und Kunde. Eine Zuordnung wird nur
 * verwendet, wenn sie zum Ereigniszeitpunkt gültig ist. Mehrere konkurrierende
 * Zuordnungen führen bewusst zu NULL, statt einen Kunden willkürlich zu wählen.
 */
function resolvedModuleSql(slug:ReportingModuleSlug,filters:ReportingFilters){
  const snapshot=filters.view==='stichtag'?SNAPSHOT_SQL[slug]:undefined;
  const raw=snapshot?snapshot({asOf:filters.asOf,soonDays:REPORTING_SOON_DAYS}):MODULE_SQL[slug];
  // Module ohne eigene Merkmale erhalten explizite FALSE-Werte, damit der
  // gemeinsame Filter- und Aggregationsvertrag für alle Module identisch ist.
  const inner=snapshot
    ?raw
    :`SELECT f.*,false::boolean AS flag_defekt,false::boolean AS flag_ohne_halter,false::boolean AS flag_vermisst,
       false::boolean AS flag_ungeklaert FROM (${raw}) f`;
  return `WITH fachdaten AS (${inner}),
  aufgeloest AS (
    SELECT f.*,
      COALESCE(f.site_id,employee_site.site_id) AS scope_site_id,
      COALESCE(f.customer_id,
        CASE WHEN kunden.anzahl=1 THEN kunden.kunde ELSE NULL END) AS scope_customer_id
    FROM fachdaten f
    LEFT JOIN LATERAL (
      SELECT CASE WHEN COUNT(DISTINCT ea.site_id)=1 THEN MIN(ea.site_id::text)::uuid ELSE NULL END AS site_id
      FROM employee_object_assignments ea
      WHERE ea.tenant_id=$1 AND ea.employee_id=f.employee_id
        AND ea.starts_on<=f.occurred_at::date
        AND (ea.ends_on IS NULL OR ea.ends_on>=f.occurred_at::date)
    ) employee_site ON TRUE
    LEFT JOIN LATERAL (
      SELECT COUNT(DISTINCT cs.customer_id) AS anzahl,MIN(cs.customer_id::text)::uuid AS kunde
      FROM customer_sites cs
      JOIN customers cu ON cu.tenant_id=cs.tenant_id AND cu.id=cs.customer_id
      WHERE cs.tenant_id=$1 AND cs.site_id=COALESCE(f.site_id,employee_site.site_id)
        AND cs.relationship_status='active'
        AND (cs.starts_on IS NULL OR cs.starts_on<=f.occurred_at::date)
        AND (cs.ends_on IS NULL OR cs.ends_on>=f.occurred_at::date)
        AND (cu.started_on IS NULL OR cu.started_on<=f.occurred_at::date)
        AND (cu.ended_on IS NULL OR cu.ended_on>=f.occurred_at::date)
    ) kunden ON TRUE
  )
  SELECT id,label,status,scope_site_id AS site_id,scope_customer_id AS customer_id,
    employee_id,employee_ids,occurred_at,details,metric,metric_label,
    flag_defekt,flag_ohne_halter,flag_vermisst,flag_ungeklaert
  FROM aufgeloest`;
}

export interface ReportingRow {
  id:string;
  label:string;
  status:string;
  occurred_at:string;
  site_id:string|null;
  customer_id:string|null;
  employee_id:string|null;
  employee_ids?:string[]|null;
  site_name:string|null;
  customer_name:string|null;
  employee_name:string|null;
  details:Record<string,unknown>;
  metric:number|string|null;
  metric_label:string|null;
  flag_defekt?:boolean;
  flag_ohne_halter?:boolean;
  flag_vermisst?:boolean;
  flag_ungeklaert?:boolean;
  total?:number;
}

/**
 * Ein einziger SQL-Vertrag für alle 13 Module. Filter, Sortierung, Pagination,
 * Site-Scope und Kundenauflösung werden ausschließlich hier angewandt.
 */
export const REPORTING_CATEGORY_SQL="COALESCE(details->>'Typ',details->>'Prioritaet',details->>'Modul','Sonstige')";
const REPORTING_CATEGORY_FILTER_SQL="COALESCE(n.details->>'Typ',n.details->>'Prioritaet',n.details->>'Modul','Sonstige')";

/** ISO-Kalenderwoche (Europe/Berlin) als eindeutiger Zeitraum für Drilldowns. */
function isoWeekYear(date:Date){
  const result=new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth(),date.getUTCDate()));
  const weekday=result.getUTCDay()||7;
  result.setUTCDate(result.getUTCDate()+4-weekday);
  return result.getUTCFullYear();
}

export function reportingIsoWeekRange(label:string):{from:string;to:string}|null{
  const match=/^(\d{4})-I(\d{2})$/.exec(label);
  if(!match)return null;
  const year=Number(match[1]);const week=Number(match[2]);
  if(week<1||week>53)return null;
  const jan4=new Date(Date.UTC(year,0,4));
  const weekday=jan4.getUTCDay()||7;
  const monday=new Date(jan4.valueOf()+(1-weekday)*86400000+(week-1)*7*86400000);
  const sunday=new Date(monday.valueOf()+6*86400000);
  // ISO-Jahre haben 52 oder 53 Wochen. Ein Datum darf nur dann als Woche des
  // angegebenen Jahres gelten, wenn sein ISO-Wochenjahr ebenfalls passt.
  if(isoWeekYear(monday)!==year||isoWeekYear(sunday)!==year)return null;
  return {from:monday.toISOString().slice(0,10),to:sunday.toISOString().slice(0,10)};
}

export function reportingQuery(slug:ReportingModuleSlug,tenantId:string,filters:ReportingFilters,siteScope:string[]|null,limit?:number,customerDocumentsVisible=true){
  // Nur Module mit eigener Stichtagslage dürfen den Zeitraumfilter entfallen
  // lassen. Für alle anderen Module bleibt der Zeitraum verbindlich, damit ein
  // Stichtag nie zur unbeabsichtigten Anzeige der gesamten Historie führt.
  const effectiveView:ReportingView=SNAPSHOT_SQL[slug]&&filters.view==='stichtag'?'stichtag':'zeitraum';
  const effectiveFilters={...filters,view:effectiveView};
  const inner=resolvedModuleSql(slug,effectiveFilters);
  // Die DMS-Module dürfen Kundendokumente nur zeigen, wenn das Recht
  // customer_documents:read auf Mandantenebene vorhanden ist. Site-Scope reicht
  // dafür nicht aus – identisch zur DMS-Routenlogik.
  const clauses:string[]=[];
  if(effectiveView==='zeitraum'){
    clauses.push(`n.occurred_at >= ($2::date::timestamp AT TIME ZONE '${REPORTING_TIMEZONE}')`);
    clauses.push(`n.occurred_at < (($3::date + 1)::timestamp AT TIME ZONE '${REPORTING_TIMEZONE}')`);
  }else{
    // Stichtagsabfragen ignorieren den Berichtszeitraum fachlich, übermitteln
    // ihn aber typisiert: sonst kann PostgreSQL die unbenutzten Parameter
    // $2/$3 im Extended Query Protocol nicht auflösen.
    clauses.push('($2::date IS NULL OR $3::date IS NULL OR TRUE)');
  }
  clauses.push('($4::uuid IS NULL OR n.site_id=$4::uuid)');
  clauses.push('($5::uuid IS NULL OR n.customer_id=$5::uuid)');
  clauses.push('($6::uuid IS NULL OR n.employee_id=$6::uuid OR $6::uuid=ANY(n.employee_ids))');
  clauses.push(`($7::text IS NULL OR n.label ILIKE '%'||$7||'%'
      OR COALESCE(n.status,'') ILIKE '%'||$7||'%'
      OR n.details::text ILIKE '%'||$7||'%')`);
  clauses.push('($11::text IS NULL OR n.status=$11::text)');
  clauses.push('($17::text IS NULL OR n.status=ANY(string_to_array($17::text,\',\')))');
  clauses.push('($10::uuid[] IS NULL OR n.site_id=ANY($10::uuid[]))');
  clauses.push('($12::boolean IS NULL OR $12::boolean=false OR n.site_id IS NULL)');
  clauses.push(`($13::text IS NULL OR ${REPORTING_CATEGORY_FILTER_SQL}=$13::text)`);
  // Tages- und Wochen-Drilldowns gehören zum Bezugszeitraum. Bei echten
  // Stichtagsabfragen dürfen sie die Bestandslage nicht auf Null setzen;
  // übermittelte Werte werden fachlich ignoriert.
  if(effectiveView==='zeitraum'){
    clauses.push(`($15::date IS NULL OR (n.occurred_at AT TIME ZONE '${REPORTING_TIMEZONE}')::date=$15::date)`);
    clauses.push(`($16::text IS NULL OR to_char(n.occurred_at AT TIME ZONE '${REPORTING_TIMEZONE}','IYYY-IW')=$16::text)`);
  }else{
    clauses.push('($15::date IS NULL OR $16::text IS NULL OR TRUE)');
  }
  const flagClause=(parameter:string)=>`(${parameter}::text='defekt' AND n.flag_defekt
      OR ${parameter}::text='ohne_halter' AND n.flag_ohne_halter
      OR ${parameter}::text='vermisst' AND n.flag_vermisst
      OR ${parameter}::text='ungeklaert' AND n.flag_ungeklaert)`;
  clauses.push(filters.flag?flagClause('$14'):'($14::text IS NULL)');
  clauses.push(filters.secondaryFlag?flagClause('$18'):'($18::text IS NULL)');
  if((slug==='documents'||slug==='retention')&&!customerDocumentsVisible){
    clauses.push('n.customer_id IS NULL');
  }
  const filterSql=`WHERE ${clauses.join('\n      AND ')}`;
  const rowLimit=limit??filters.pageSize;
  const offset=limit===undefined?(filters.page-1)*filters.pageSize:0;
  const text=`WITH normalized AS (${inner}),
  filtered AS (
    SELECT n.* FROM normalized n ${filterSql}
  )
  SELECT count(*) OVER()::integer AS total,
    f.id,f.label,f.status,f.site_id,f.customer_id,f.employee_id,f.employee_ids,f.occurred_at,
    s.name AS site_name,dc.name AS customer_name,e.name AS employee_name,
    f.details,f.metric,f.metric_label,f.flag_defekt,f.flag_ohne_halter,f.flag_vermisst,f.flag_ungeklaert
  FROM filtered f
  LEFT JOIN sites s ON s.tenant_id=$1 AND s.id=f.site_id
  LEFT JOIN employees e ON e.tenant_id=$1 AND e.id=f.employee_id
  LEFT JOIN customers dc ON dc.tenant_id=$1 AND dc.id=f.customer_id
  ORDER BY f.${filters.sort} ${filters.order}, f.id ASC
  LIMIT $8::integer OFFSET $9::integer`;
  const values=[
    tenantId,filters.from,filters.to,filters.siteId,filters.customerId,filters.employeeId,
    filters.search,rowLimit,offset,siteScope,filters.status,filters.withoutSite,filters.category,
    filters.flag,filters.day,filters.week,filters.secondaryStatus,filters.secondaryFlag,
  ];
  // COUNT(*) OVER() liefert auf einer leeren Seite keine Zeile. Die
  // Gesamtzahl deshalb in einer eigenen, join-freien Zählabfrage ermitteln.
  const countText=`WITH normalized AS (${inner}),
  filtered AS (
    SELECT n.* FROM normalized n ${filterSql}
  )
  SELECT COUNT(*)::integer AS total FROM filtered`;
  const aggregateText=`WITH normalized AS (${inner}),
  filtered AS (
    SELECT n.* FROM normalized n ${filterSql}
  ), grouped AS (
    SELECT status,COUNT(*)::integer AS anzahl,
      COALESCE(SUM(metric::numeric),0) AS kennzahl_summe,
      COUNT(*) FILTER (WHERE metric::numeric BETWEEN 0 AND ${REPORTING_SOON_DAYS})::integer AS metric_soon,
      COALESCE(SUM((details->>'Zugewiesene Mitarbeiter')::numeric),0) AS zuweisungen,
      COALESCE(SUM(CASE WHEN flag_defekt THEN 1 ELSE 0 END),0)::integer AS defekt,
      COALESCE(SUM(CASE WHEN flag_ohne_halter THEN 1 ELSE 0 END),0)::integer AS ohne_halter,
      COALESCE(SUM(CASE WHEN flag_vermisst THEN 1 ELSE 0 END),0)::integer AS vermisst,
      COALESCE(SUM(CASE WHEN flag_ungeklaert THEN 1 ELSE 0 END),0)::integer AS ungeklaert
    FROM filtered GROUP BY status
  )
  SELECT COALESCE(SUM(anzahl),0)::integer AS total,
    COALESCE(SUM(kennzahl_summe),0)::numeric AS metric_sum,
    COALESCE(SUM(metric_soon),0)::integer AS metric_soon,
    COALESCE(SUM(zuweisungen),0)::integer AS assignments,
    COALESCE(SUM(anzahl) FILTER (WHERE status IN ('besetzt','mehrfach besetzt')),0)::integer AS staffed,
    COALESCE(SUM(defekt),0)::integer AS flag_defekt,
    COALESCE(SUM(ohne_halter),0)::integer AS flag_ohne_halter,
    COALESCE(SUM(vermisst),0)::integer AS flag_vermisst,
    COALESCE(SUM(ungeklaert),0)::integer AS flag_ungeklaert,
    COALESCE(jsonb_object_agg(COALESCE(status,'ungeklaert'),anzahl),'{}'::jsonb) AS statuses
  FROM grouped`;
  const groupedText=(dimension:string)=>`WITH normalized AS (${inner}),
  filtered AS (
    SELECT n.* FROM normalized n ${filterSql}
  )
  SELECT ${dimension} AS label,COUNT(*)::integer AS value
  FROM filtered GROUP BY 1 ORDER BY value DESC, label ASC LIMIT 100`;
  // Zähl- und Aggregatabfragen benötigen weder Limit noch Offset. Der
  // Extended-Query-Protocol von PostgreSQL verlangt für jeden übergebenen
  // Parameter einen bestimmbaren Typ – deshalb werden die Parameter $10–$18
  // auf $8–$16 umgenummert.
  const compact=(sql:string)=>sql.replace(/\$(1[0-8])\b/g,(_all,group:string)=>`$${Number(group)-2}`);
  const compactValues=[tenantId,filters.from,filters.to,filters.siteId,filters.customerId,
    filters.employeeId,filters.search,siteScope,filters.status,filters.withoutSite,filters.category,
    filters.flag,filters.day,filters.week,filters.secondaryStatus,filters.secondaryFlag];
  return {
    view:effectiveView,asOf:filters.asOf,soonDays:REPORTING_SOON_DAYS,
    text,countText:compact(countText),aggregateText:compact(aggregateText),
    statusText:compact(groupedText("COALESCE(status,'—')")),
    dayText:compact(groupedText(`to_char(occurred_at AT TIME ZONE '${REPORTING_TIMEZONE}','YYYY-MM-DD')`)),
    weekText:compact(groupedText(`to_char(occurred_at AT TIME ZONE '${REPORTING_TIMEZONE}','IYYY-IW')`)),
    siteText:compact(`WITH normalized AS (${inner}),
  filtered AS (
    SELECT n.* FROM normalized n ${filterSql}
  )
  SELECT f.site_id::text AS key,f.site_id::text AS site_id,COALESCE(s.name,'Ohne Objekt') AS label,COUNT(*)::integer AS value
  FROM filtered f LEFT JOIN sites s ON s.tenant_id=$1 AND s.id=f.site_id
  GROUP BY f.site_id,s.name ORDER BY value DESC, label ASC LIMIT 100`),
    customerText:compact(`WITH normalized AS (${inner}),
  filtered AS (
    SELECT n.* FROM normalized n ${filterSql}
  )
  SELECT f.customer_id::text AS key,COALESCE(dc.name,'Ohne Kunde') AS label,COUNT(*)::integer AS value
  FROM filtered f LEFT JOIN customers dc ON dc.tenant_id=$1 AND dc.id=f.customer_id
  GROUP BY f.customer_id,dc.name ORDER BY value DESC, label ASC LIMIT 100`),
    categoryText:compact(groupedText(REPORTING_CATEGORY_SQL)),
    values,countValues:compactValues,aggregateValues:compactValues,
  };
}

export function safeReportFilename(slug:string,filters:ReportingFilters,extension:string){
  const cleaned=slug.replace(/[^a-z0-9-]/gi,'').slice(0,40)||'bericht';
  const basis=filters.view==='stichtag'?`stichtag-${filters.asOf}`:`${filters.from}-bis-${filters.to}`;
  return `reporting-${cleaned}-${basis}.${extension}`;
}

export function reportHeaders(_rows:ReportingRow[]):string[]{
  return ['Zeitpunkt','Bezeichnung','Status','Objekt','Kunde','Mitarbeiter','Kennzahl','Einheit','Details'];
}

// Unsichtbare Richtungs- und Formatierungszeichen können ein Formelpräfix
// verdecken (z. B. RLO vor "@SUM"). Sie werden deshalb wie andere unsichtbare
// Zeichen durch ein Leerzeichen ersetzt, bevor die Zelle bewertet wird.
const INVISIBLE_CSV_CHARS=new Set([
  '\uFEFF','\u200B','\u200C','\u200D','\u2060','\u200E','\u200F','\u061C',
  '\u202A','\u202B','\u202C','\u202D','\u202E',
  '\u2066','\u2067','\u2068','\u2069',
]);

function isCsvControlChar(char:string){
  const code=char.codePointAt(0)??0;
  return code<=0x1f||code===0x7f||code===0x2028||code===0x2029;
}

function isCsvPaddingChar(char:string){
  return /\s/.test(char)||INVISIBLE_CSV_CHARS.has(char);
}

function hasCsvFormulaPrefix(text:string){
  let index=0;
  while(index<text.length&&isCsvPaddingChar(text[index]))index++;
  return '=@+-'.includes(text[index]??'\0');
}

/** Eine CSV-Zelle sicher quoten. Wird auch für Titel- und Filterzeilen von
 *  DMS-Exporten benutzt, damit dort keine Formel oder neue Zeile eingeschleust
 *  werden kann. */
export function csvCell(value:unknown):string{
  const original=String(value??'');
  // Steuerzeichen und unsichtbare Zeichen dürfen eine Formel weder verstecken
  // noch die CSV-Datei beschädigen. Die Prüfung läuft vor und nach der
  // Bereinigung, damit z. B. NUL nicht als Präfix übersehen wird.
  let cleaned='';
  let inUnsafeRun=false;
  for(const char of original){
    if(isCsvControlChar(char)||INVISIBLE_CSV_CHARS.has(char)){
      if(!inUnsafeRun)cleaned+=' ';
      inUnsafeRun=true;
    }else{
      cleaned+=char;
      inUnsafeRun=false;
    }
  }
  const text=cleaned.replace(/^\s+/,' ');
  const formula=hasCsvFormulaPrefix(original)||hasCsvFormulaPrefix(text);
  const escaped=text.replaceAll('"','""');
  return `"${formula?`'${escaped}`:escaped}"`;
}

export function reportCsv(rows:ReportingRow[]):string{
  const header=reportHeaders(rows).join(';');
  const lines=rows.map(row=>[
    row.occurred_at,row.label,row.status,row.site_name??row.site_id??'',
    row.customer_name??row.customer_id??'',row.employee_name??row.employee_id??'',
    row.metric??'',row.metric_label??'',JSON.stringify(row.details??{}),
  ].map(csvCell).join(';'));
  return `\uFEFF${[header,...lines].join('\r\n')}\r\n`;
}

export function reportPdfLines(moduleTitle:string,filters:ReportingFilters,rows:ReportingRow[]):string[]{
  const scope=[
    filters.view==='stichtag'?`Stichtag: ${filters.asOf} (Europe/Berlin); Berichtszeitraum ${filters.from} bis ${filters.to} nur für Vergleiche`
      :`Zeitraum: ${filters.from} bis ${filters.to} (Europe/Berlin)`,
    `Objekt: ${filters.withoutSite?'ohne Objekt':filters.siteId??'alle'}`,
    `Kunde: ${filters.customerId??'alle'}`,
    `Mitarbeiter: ${filters.employeeId??'alle'}`,
    `Status: ${filters.status??'alle'}${filters.secondaryStatus?` und ${filters.secondaryStatus}`:''}`,
    `Kategorie: ${filters.category??'alle'}`,
    `Merkmal: ${filters.flag??'alle'}${filters.secondaryFlag?` und ${filters.secondaryFlag}`:''}`,
    `Tag: ${filters.day??'alle'} · Woche: ${filters.week??'alle'}`,
    `Suche: ${filters.search??'—'}`,
  ].join(' | ');
  return [
    `Reporting-Zentrum · ${moduleTitle}`,
    scope,
    `Datensätze: ${rows.length}`,
    '',
    ...rows.flatMap((row,index)=>[
      `${index+1}. ${row.label} — ${row.status}`,
      `   Zeitpunkt: ${row.occurred_at} | Objekt: ${row.site_name??'—'} | Kunde: ${row.customer_name??'—'} | Mitarbeiter: ${row.employee_name??'—'}`,
      `   Kennzahl: ${row.metric??'—'} ${row.metric_label??''}`.trimEnd(),
    ]),
  ];
}

export function reportTitle(slug:ReportingModuleSlug){
  return reportingModule(slug).title;
}

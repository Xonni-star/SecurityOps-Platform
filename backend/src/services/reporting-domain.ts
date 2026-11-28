import type {AuthUser} from '../types/models.js';
import {effectivePermissionScope,normalizePermissionGrants} from '../types/authorization.js';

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
export type ReportingFormat='csv'|'pdf'|'xlsx';
export type ReportingSort='occurred_at'|'label'|'status';

export interface ReportingFilters {
  from:string;
  to:string;
  siteId:string|null;
  customerId:string|null;
  employeeId:string|null;
  search:string|null;
  status:string|null;
  page:number;
  pageSize:number;
  sort:ReportingSort;
  order:'asc'|'desc';
}

const DATE_PATTERN=/^\d{4}-\d{2}-\d{2}$/;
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
  const {siteId,customerId,employeeId,search,pageSize,...rest}=filters;
  return {...rest,site_id:siteId,customer_id:customerId,employee_id:employeeId,q:search,page_size:pageSize};
}

/** Statusfilter für KPI-Drilldowns; als Erweiterung zum bestehenden Vertrag. */
function optionalStatus(value:unknown){
  if(value===undefined||value===null||value==='')return null;
  if(typeof value!=='string'||value.length>80)throw Object.assign(new Error('Ungültiger Filter status'),{status:400});
  return value;
}

export function parseReportingFilters(query:Record<string,unknown>):ReportingFilters{
  const today=berlinToday();
  const from=query.from===undefined?shiftDate(today,-30):query.from;
  const to=query.to===undefined?today:query.to;
  if(!validDate(from)||!validDate(to)||from>to)throw Object.assign(new Error('Ungültiger Zeitraum'),{status:400});
  const sort=query.sort===undefined?'occurred_at':String(query.sort);
  if(!['occurred_at','label','status'].includes(sort))throw Object.assign(new Error('Ungültige Sortierung'),{status:400});
  const order=query.order===undefined?'desc':String(query.order);
  if(order!=='asc'&&order!=='desc')throw Object.assign(new Error('Ungültige Sortierrichtung'),{status:400});
  const search=typeof query.q==='string'&&query.q.trim()?query.q.trim().slice(0,160):null;
  return {
    from,to,
    siteId:optionalUuid(query.site_id,'site_id'),
    customerId:optionalUuid(query.customer_id,'customer_id'),
    employeeId:optionalUuid(query.employee_id,'employee_id'),
    search,
    status:optionalStatus(query.status),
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

/**
 * Fachliche Auflösung von Objekt und Kunde. Eine Zuordnung wird nur
 * verwendet, wenn sie zum Ereigniszeitpunkt gültig ist. Mehrere konkurrierende
 * Zuordnungen führen bewusst zu NULL, statt einen Kunden willkürlich zu wählen.
 */
function resolvedModuleSql(slug:ReportingModuleSlug){
  const inner=MODULE_SQL[slug];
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
    employee_id,employee_ids,occurred_at,details,metric,metric_label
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
  total?:number;
}

/**
 * Ein einziger SQL-Vertrag für alle 13 Module. Filter, Sortierung, Pagination,
 * Site-Scope und Kundenauflösung werden ausschließlich hier angewandt.
 */
export function reportingQuery(slug:ReportingModuleSlug,tenantId:string,filters:ReportingFilters,siteScope:string[]|null,limit?:number,customerDocumentsVisible=true){
  const inner=resolvedModuleSql(slug);
  // Die DMS-Module dürfen Kundendokumente nur zeigen, wenn das Recht
  // customer_documents:read auf Mandantenebene vorhanden ist. Site-Scope reicht
  // dafür nicht aus – identisch zur DMS-Routenlogik.
  const dmsCustomerClause=(slug==='documents'||slug==='retention')&&!customerDocumentsVisible
    ?'AND n.customer_id IS NULL':'';
  const filterSql=`WHERE n.occurred_at >= ($2::date::timestamp AT TIME ZONE 'Europe/Berlin')
      AND n.occurred_at < (($3::date + 1)::timestamp AT TIME ZONE 'Europe/Berlin')
      AND ($4::uuid IS NULL OR n.site_id=$4::uuid)
      AND ($5::uuid IS NULL OR n.customer_id=$5::uuid)
      AND ($6::uuid IS NULL OR n.employee_id=$6::uuid OR $6::uuid=ANY(n.employee_ids))
      AND ($7::text IS NULL OR n.label ILIKE '%'||$7||'%'
        OR COALESCE(n.status,'') ILIKE '%'||$7||'%'
        OR n.details::text ILIKE '%'||$7||'%')
      AND ($11::text IS NULL OR n.status=$11::text)
      AND ($10::uuid[] IS NULL OR n.site_id=ANY($10::uuid[]))
      ${dmsCustomerClause}`;
  const rowLimit=limit??filters.pageSize;
  const offset=limit===undefined?(filters.page-1)*filters.pageSize:0;
  const text=`WITH normalized AS (${inner}),
  filtered AS (
    SELECT n.* FROM normalized n ${filterSql}
  )
  SELECT count(*) OVER()::integer AS total,
    f.id,f.label,f.status,f.site_id,f.customer_id,f.employee_id,f.employee_ids,f.occurred_at,
    s.name AS site_name,dc.name AS customer_name,e.name AS employee_name,
    f.details,f.metric,f.metric_label
  FROM filtered f
  LEFT JOIN sites s ON s.tenant_id=$1 AND s.id=f.site_id
  LEFT JOIN employees e ON e.tenant_id=$1 AND e.id=f.employee_id
  LEFT JOIN customers dc ON dc.tenant_id=$1 AND dc.id=f.customer_id
  ORDER BY f.${filters.sort} ${filters.order}, f.id ASC
  LIMIT $8::integer OFFSET $9::integer`;
  const values=[
    tenantId,filters.from,filters.to,filters.siteId,filters.customerId,filters.employeeId,
    filters.search,rowLimit,offset,siteScope,filters.status,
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
      COUNT(*) FILTER (WHERE metric::numeric BETWEEN 0 AND 30)::integer AS metric_soon,
      COALESCE(SUM((details->>'Zugewiesene Mitarbeiter')::numeric),0) AS zuweisungen
    FROM filtered GROUP BY status
  )
  SELECT COALESCE(SUM(anzahl),0)::integer AS total,
    COALESCE(SUM(kennzahl_summe),0)::numeric AS metric_sum,
    COALESCE(SUM(metric_soon),0)::integer AS metric_soon,
    COALESCE(SUM(zuweisungen),0)::integer AS assignments,
    COALESCE(SUM(anzahl) FILTER (WHERE status IN ('besetzt','mehrfach besetzt')),0)::integer AS staffed,
    COALESCE(jsonb_object_agg(status,anzahl),'{}'::jsonb) AS statuses
  FROM grouped`;
  const groupedText=(dimension:string)=>`WITH normalized AS (${inner}),
  filtered AS (
    SELECT n.* FROM normalized n ${filterSql}
  )
  SELECT ${dimension} AS label,COUNT(*)::integer AS value
  FROM filtered GROUP BY 1 ORDER BY value DESC, label ASC LIMIT 100`;
  // Zähl- und Aggregatabfragen benötigen weder Limit noch Offset. Der
  // Extended-Query-Protocol von PostgreSQL verlangt für jeden übergebenen
  // Parameter einen bestimmbaren Typ – deshalb werden $8/$9 hier entfernt
  // und $10/$11 auf $8/$9 umgenummert.
  const compact=(sql:string)=>sql.replace(/\$10\b/g,'$8').replace(/\$11\b/g,'$9');
  const compactValues=[tenantId,filters.from,filters.to,filters.siteId,filters.customerId,
    filters.employeeId,filters.search,siteScope,filters.status];
  return {
    text,countText:compact(countText),aggregateText:compact(aggregateText),
    statusText:compact(groupedText("COALESCE(status,'—')")),
    dayText:compact(groupedText("to_char(occurred_at AT TIME ZONE 'Europe/Berlin','YYYY-MM-DD')")),
    weekText:compact(groupedText("to_char(occurred_at AT TIME ZONE 'Europe/Berlin','IYYY-IW')")),
    siteText:compact(`WITH normalized AS (${inner}),
  filtered AS (
    SELECT n.* FROM normalized n ${filterSql}
  )
  SELECT COALESCE(s.name,'Ohne Objekt') AS label,COUNT(*)::integer AS value
  FROM filtered f LEFT JOIN sites s ON s.tenant_id=$1 AND s.id=f.site_id
  GROUP BY 1 ORDER BY value DESC, label ASC LIMIT 100`),
    categoryText:compact(groupedText("COALESCE(details->>'Typ',details->>'Prioritaet',details->>'Modul','Sonstige')")),
    values,countValues:compactValues,aggregateValues:compactValues,
  };
}

export function safeReportFilename(slug:string,filters:ReportingFilters,extension:string){
  const cleaned=slug.replace(/[^a-z0-9-]/gi,'').slice(0,40)||'bericht';
  return `reporting-${cleaned}-${filters.from}-bis-${filters.to}.${extension}`;
}

export function reportHeaders(_rows:ReportingRow[]):string[]{
  return ['Zeitpunkt','Bezeichnung','Status','Objekt','Kunde','Mitarbeiter','Kennzahl','Einheit','Details'];
}

/** Eine CSV-Zelle sicher quoten. Wird auch für Titel- und Filterzeilen von
 *  DMS-Exporten benutzt, damit dort keine Formel oder neue Zeile eingeschleust
 *  werden kann. */
export function csvCell(value:unknown):string{
  const original=String(value??'');
  const formula=/^[\s\uFEFF\u200B]*[=+\-@]/.test(original);
  let text=original
    .replaceAll('\r\n',' ').replaceAll('\r',' ').replaceAll('\n',' ').replaceAll('\t',' ')
    .replaceAll('\u2028',' ').replaceAll('\u2029',' ')
    .replace(/^[\s\uFEFF\u200B]+/,' ');
  text=text.replaceAll('"','""');
  return `"${formula?`'${text}`:text}"`;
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
    `Zeitraum: ${filters.from} bis ${filters.to} (Europe/Berlin)`,
    `Objekt: ${filters.siteId??'alle'}`,
    `Kunde: ${filters.customerId??'alle'}`,
    `Mitarbeiter: ${filters.employeeId??'alle'}`,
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

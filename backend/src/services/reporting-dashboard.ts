import {
  REPORTING_MODULES,reportingFilterResponse,reportingQuery,
  type ReportingFilters,type ReportingModuleSlug,
} from './reporting-domain.js';

/**
 * Management-Dashboard des Reporting-Zentrums.
 *
 * Alle Kennzahlen werden aus demselben zentralen SQL-Vertrag wie die 13 Module
 * abgeleitet. Es gibt keine gespeicherten Aggregate und keine eigenen
 * Datenquellen. Jede Kennzahl nennt ihre Fachdefinition, das Quellmodul und ein
 * Drilldown-Ziel, damit Werte im Detail überprüft werden können.
 */

export type DashboardTrend='up'|'down'|'flat';
export type DashboardBewertung='verbesserung'|'verschlechterung'|'unveraendert';

interface Aggregat {
  total:number;
  metric_sum:number;
  metric_soon:number;
  assignments:number;
  staffed:number;
  statuses:Record<string,number>;
}

interface KpiDefinition {
  id:string;
  label:string;
  definition:string;
  unit:string|null;
  module:ReportingModuleSlug;
  status?:string;
  gut_bei:'hoch'|'niedrig'|'neutral';
  value:(aggregate:Aggregat)=>number;
}

const count=(statuses:Record<string,number>,...keys:string[])=>
  keys.reduce((sum,key)=>sum+Number(statuses[key]??0),0);

export const DASHBOARD_KPIS:KpiDefinition[]=[
  {id:'schichten_gesamt',label:'Schichten gesamt',definition:'Anzahl Schichten mit Beginn im gewählten Kalenderzeitraum (Europe/Berlin).',unit:'Schichten',module:'schedule',gut_bei:'neutral',value:a=>a.total},
  {id:'schichten_besetzt',label:'Besetzte Schichten',definition:'Schichten mit mindestens einer zugeordneten Person; Mehrfachbesetzung zählt als eine Schicht.',unit:'Schichten',module:'schedule',gut_bei:'hoch',value:a=>a.staffed},
  {id:'schichten_unbesetzt',label:'Unbesetzte Schichten',definition:'Schichten ohne gültige Zuordnung im gewählten Zeitraum.',unit:'Schichten',module:'schedule',status:'unbesetzt',gut_bei:'niedrig',value:a=>count(a.statuses,'unbesetzt')},
  {id:'besetzungsquote',label:'Besetzungsquote',definition:'Prozentualer Anteil besetzter an allen Schichten des Zeitraums.',unit:'%',module:'schedule',gut_bei:'hoch',value:a=>a.total?Math.round(a.staffed/a.total*1000)/10:0},
  {id:'schicht_besetzungen',label:'Zugewiesene Mitarbeiter',definition:'Summe der gültigen Mitarbeiterzuordnungen über alle Schichten des Zeitraums.',unit:'Zuordnungen',module:'schedule',gut_bei:'neutral',value:a=>a.assignments},
  {id:'qualifikationen_gueltig',label:'Gültige Qualifikationen',definition:'Qualifikationen mit Status gültig, nicht widerrufen und nicht abgelaufen.',unit:'Nachweise',module:'qualifications',status:'gueltig',gut_bei:'hoch',value:a=>count(a.statuses,'gueltig')},
  {id:'qualifikationen_abgelaufen',label:'Abgelaufene Qualifikationen',definition:'Qualifikationen, deren Gültigkeitsende vor dem Berichtsstichtag liegt.',unit:'Nachweise',module:'qualifications',status:'abgelaufen',gut_bei:'niedrig',value:a=>count(a.statuses,'abgelaufen')},
  {id:'qualifikationen_30_tage',label:'Qualifikationen bald fällig',definition:'Qualifikationen mit Ablauf innerhalb der nächsten 30 Tage ab Berichtsstichtag.',unit:'Nachweise',module:'qualifications',gut_bei:'niedrig',value:a=>a.metric_soon},
  {id:'dokumente_gesamt',label:'Dokumente gesamt',definition:'Aktive Dokumente, die im gewählten Zeitraum erstellt wurden.',unit:'Dokumente',module:'documents',gut_bei:'neutral',value:a=>a.total},
  {id:'dokumente_freigegeben',label:'Freigegebene Dokumente',definition:'Aktive Dokumente mit Freigabestatus approved.',unit:'Dokumente',module:'documents',status:'approved',gut_bei:'hoch',value:a=>count(a.statuses,'approved')},
  {id:'fristen_ueberfaellig',label:'Überfällige Dokumentfristen',definition:'Aktive Dokumente mit Gültigkeitsende vor dem Berichtsstichtag.',unit:'Dokumente',module:'retention',status:'ueberfaellig',gut_bei:'niedrig',value:a=>count(a.statuses,'ueberfaellig')},
  {id:'fristen_30_tage',label:'Dokumentfristen bald fällig',definition:'Aktive Dokumente mit Gültigkeitsende innerhalb der nächsten 30 Tage.',unit:'Dokumente',module:'retention',gut_bei:'niedrig',value:a=>a.metric_soon},
  {id:'schluessel_bestand',label:'Schlüssel im Bestand',definition:'Schlüssel mit Ausgabe- oder Anlagezeitpunkt im gewählten Zeitraum.',unit:'Schlüssel',module:'keys',gut_bei:'neutral',value:a=>a.total},
  {id:'alarme_offen',label:'Offene Alarme',definition:'Alarme mit Status open, acknowledged oder escalated.',unit:'Alarme',module:'alarms',gut_bei:'niedrig',value:a=>count(a.statuses,'open','acknowledged','escalated')},
  {id:'alarme_geloest',label:'Gelöste Alarme',definition:'Alarme mit Status resolved.',unit:'Alarme',module:'alarms',status:'resolved',gut_bei:'hoch',value:a=>count(a.statuses,'resolved')},
  {id:'vorfaelle_offen',label:'Offene Vorfälle',definition:'Vorfälle mit Status initiated, en_route oder on_site.',unit:'Vorfälle',module:'incidents',gut_bei:'niedrig',value:a=>count(a.statuses,'initiated','en_route','on_site')},
  {id:'massnahmen_abgeschlossen',label:'Abgeschlossene Maßnahmen',definition:'Operationelle Maßnahmen mit Status done.',unit:'Maßnahmen',module:'measures',status:'done',gut_bei:'hoch',value:a=>count(a.statuses,'done')},
  {id:'arbeitszeit_stunden',label:'Erfasste Arbeitszeit',definition:'Summe der importierten Arbeitszeit in Stunden ohne gelöschte Einträge.',unit:'Stunden',module:'worktime',gut_bei:'neutral',value:a=>Math.round(a.metric_sum*100)/100},
];

/** Module, aus denen die Kennzahlen aggregiert werden. */
const DASHBOARD_MODULE_SLUGS=[...new Set(DASHBOARD_KPIS.map(kpi=>kpi.module))];

function shiftDay(value:string,days:number){
  const date=new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate()+days);
  return date.toISOString().slice(0,10);
}

function previousFilters(filters:ReportingFilters):ReportingFilters{
  const days=Math.round((new Date(`${filters.to}T00:00:00.000Z`).valueOf()
    -new Date(`${filters.from}T00:00:00.000Z`).valueOf())/86400000)+1;
  return {...filters,from:shiftDay(filters.from,-days),to:shiftDay(filters.to,-days),page:1};
}

export type DashboardRun=(text:string,values:unknown[])=>Promise<{rows:Record<string,unknown>[]}>;
export type DashboardSiteScope=string[]|null|((slug:ReportingModuleSlug)=>string[]|null);

export async function reportingDashboard(
  filters:ReportingFilters,
  tenantId:string,
  siteScope:DashboardSiteScope,
  customerDocumentsVisible:boolean,
  run:DashboardRun,
  visibleSlugs:readonly ReportingModuleSlug[]=DASHBOARD_MODULE_SLUGS,
){
  const previous=previousFilters(filters);
  const scopeFor=(slug:ReportingModuleSlug)=>typeof siteScope==='function'?siteScope(slug):siteScope;
  const allowed=new Set(visibleSlugs);
  const dashboardSlugs=DASHBOARD_MODULE_SLUGS.filter(slug=>allowed.has(slug));
  const aggregate=async(period:ReportingFilters)=>{
    const entries=await Promise.all(dashboardSlugs.map(async slug=>{
      const dataset=reportingQuery(slug,tenantId,{...period,page:1},scopeFor(slug),undefined,customerDocumentsVisible);
      const result=await run(dataset.aggregateText,dataset.aggregateValues);
      const row=(result.rows[0]??{}) as Partial<Aggregat>;
      return [slug,{
        total:Number(row.total??0),metric_sum:Number(row.metric_sum??0),
        metric_soon:Number(row.metric_soon??0),assignments:Number(row.assignments??0),
        staffed:Number(row.staffed??0),statuses:(row.statuses??{}) as Record<string,number>,
      }] as const;
    }));
    return Object.fromEntries(entries) as Record<ReportingModuleSlug,Aggregat>;
  };
  const [aktuell,vergleich]=await Promise.all([aggregate(filters),aggregate(previous)]);
  const moduleTitles=Object.fromEntries(REPORTING_MODULES.map(module=>[module.slug,module]));
  const kpis=DASHBOARD_KPIS.filter(definition=>allowed.has(definition.module)).map(definition=>{
    const value=definition.value(aktuell[definition.module]);
    const previousValue=definition.value(vergleich[definition.module]);
    const delta=Math.round((value-previousValue)*100)/100;
    const deltaPercent=previousValue===0?null:Math.round(delta/previousValue*1000)/10;
    const trend:DashboardTrend=delta>0?'up':delta<0?'down':'flat';
    const bewertung:DashboardBewertung=trend==='flat'?'unveraendert'
      :definition.gut_bei==='neutral'?'unveraendert'
        :(definition.gut_bei==='hoch'?trend==='up':trend==='down')?'verbesserung':'verschlechterung';
    const params=new URLSearchParams({from:filters.from,to:filters.to});
    if(definition.status)params.set('status',definition.status);
    return {
      id:definition.id,label:definition.label,definition:definition.definition,unit:definition.unit,
      value,previous_value:previousValue,delta,delta_percent:deltaPercent,trend,bewertung,
      module:definition.module,module_key:moduleTitles[definition.module].key,
      module_title:moduleTitles[definition.module].title,
      drilldown:`/api/v1/reports/center/modules/${definition.module}?${params.toString()}`,
    };
  });
  return {
    generated_at:new Date().toISOString(),timezone:'Europe/Berlin',
    filters:reportingFilterResponse(filters),
    comparison:{...reportingFilterResponse(previous),label:'Vorperiode'},
    scope:dashboardSlugs.some(slug=>scopeFor(slug)!==null)?'site':'tenant',
    site_count:new Set(dashboardSlugs.flatMap(slug=>scopeFor(slug)??[])).size,
    kpis,
  };
}

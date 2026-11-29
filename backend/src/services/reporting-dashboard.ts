import {
  REPORTING_MODULES,REPORTING_MODULE_PERMISSIONS,reportingFilterResponse,reportingQuery,
  type ReportingFilters,type ReportingModuleSlug,
} from './reporting-domain.js';
import {REPORTING_SOON_DAYS,REPORTING_TIMEZONE,type ReportingKeyFlag} from './reporting-config.js';

/**
 * Management-Dashboard des Reporting-Zentrums.
 *
 * Alle Kennzahlen werden aus demselben zentralen SQL-Vertrag wie die 13 Module
 * abgeleitet. Es gibt keine gespeicherten Aggregate und keine eigenen
 * Datenquellen. Zeitraumkennzahlen und Stichtagskennzahlen werden getrennt
 * aggregiert; Drilldowns tragen dieselbe Betrachtung und denselben Stichtag.
 */

export type DashboardTrend='up'|'down'|'flat';
export type DashboardBewertung='verbesserung'|'verschlechterung'|'unveraendert';
export type DashboardBasis='zeitraum'|'stichtag';

interface Aggregat {
  total:number;
  metric_sum:number;
  metric_soon:number;
  assignments:number;
  staffed:number;
  statuses:Record<string,number>;
  flag_defekt:number;
  flag_ohne_halter:number;
  flag_vermisst:number;
  flag_ungeklaert:number;
}

interface KpiDefinition {
  id:string;
  label:string;
  definition:string;
  unit:string|null;
  module:ReportingModuleSlug;
  basis:DashboardBasis;
  status?:string;
  /** Mehrere Statuswerte einer Kennzahl (ODER-Gruppe im Drilldown). */
  statusGruppe?:string[];
  flag?:ReportingKeyFlag;
  gut_bei:'hoch'|'niedrig'|'neutral';
  /** Hinweis, wenn die Kennzahl kein direkt zählbares Detailäquivalent hat. */
  drilldownHinweis?:string;
  value:(aggregate:Aggregat)=>number;
}

const count=(statuses:Record<string,number>,...keys:string[])=>
  keys.reduce((sum,key)=>sum+Number(statuses[key]??0),0);

/**
 * Die Kennzahlen mit Stichtagsbezug sind bewusst nicht aus dem Berichtszeitraum
 * abgeleitet. Ein historical report period ändert ihren Wert nicht; sie werden
 * höchstens mit dem Stichtag am Ende der Vorperiode verglichen.
 */
export const DASHBOARD_KPIS:KpiDefinition[]=[
  {id:'schichten_gesamt',label:'Schichten gesamt',definition:'Anzahl Schichten mit Beginn im gewählten Kalenderzeitraum (Europe/Berlin).',unit:'Schichten',module:'schedule',basis:'zeitraum',gut_bei:'neutral',value:a=>a.total},
  {id:'schichten_besetzt',label:'Besetzte Schichten',definition:'Schichten mit mindestens einer zugeordneten Person; Mehrfachbesetzung zählt als eine Schicht.',unit:'Schichten',module:'schedule',basis:'zeitraum',statusGruppe:['besetzt','mehrfach besetzt'],gut_bei:'hoch',value:a=>a.staffed},
  {id:'schichten_unbesetzt',label:'Unbesetzte Schichten',definition:'Schichten ohne gültige Zuordnung im gewählten Zeitraum.',unit:'Schichten',module:'schedule',basis:'zeitraum',status:'unbesetzt',gut_bei:'niedrig',value:a=>count(a.statuses,'unbesetzt')},
  {id:'besetzungsquote',label:'Besetzungsquote',definition:'Prozentualer Anteil besetzter an allen Schichten des Zeitraums.',unit:'%',module:'schedule',basis:'zeitraum',gut_bei:'hoch',drilldownHinweis:'Die Kennzahl ist ein Verhältnis; der Drilldown zeigt alle Schichten der Grundgesamtheit.',value:a=>a.total?Math.round(a.staffed/a.total*1000)/10:0},
  {id:'schicht_besetzungen',label:'Zugewiesene Mitarbeiter',definition:'Summe der gültigen Mitarbeiterzuordnungen über alle Schichten des Zeitraums.',unit:'Zuordnungen',module:'schedule',basis:'zeitraum',gut_bei:'neutral',drilldownHinweis:'Der Drilldown zeigt die einzelnen Schichten; die Spalte „Zugewiesene Mitarbeiter“ summiert sich auf diese Kennzahl.',value:a=>a.assignments},
  {id:'qualifikationen_gueltig',label:'Gültige Qualifikationen',definition:'Qualifikationen am Stichtag mit gültigem Katalog, vorhandenem und freigegebenem Nachweis sowie Ablauf nach der bald-fälligen Schwelle; abgelaufene, widerrufene, ungültige und noch nicht gültige Nachweise sind ausgeschlossen.',unit:'Nachweise',module:'qualifications',basis:'stichtag',status:'gueltig',gut_bei:'hoch',value:a=>count(a.statuses,'gueltig')},
  {id:'qualifikationen_abgelaufen',label:'Abgelaufene Qualifikationen',definition:'Qualifikationen mit Ablaufdatum vor dem Stichtag oder abgelaufenem Nachweis; fehlt das Ablaufdatum, wird der Datensatz nicht gezählt.',unit:'Nachweise',module:'qualifications',basis:'stichtag',status:'abgelaufen',gut_bei:'niedrig',value:a=>count(a.statuses,'abgelaufen')},
  {id:'qualifikationen_30_tage',label:'Qualifikationen bald fällig',definition:'Gültige Qualifikationen mit Ablaufdatum vom Stichtag bis einschließlich 30 Tage danach; ungültige, widerrufene oder nachweislose Datensätze werden nicht gezählt.',unit:'Nachweise',module:'qualifications',basis:'stichtag',status:'bald faellig',gut_bei:'niedrig',value:a=>a.metric_soon},
  {id:'dokumente_gesamt',label:'Dokumente gesamt',definition:'Aktive Dokumente, die im gewählten Zeitraum erstellt wurden.',unit:'Dokumente',module:'documents',basis:'zeitraum',gut_bei:'neutral',value:a=>a.total},
  {id:'dokumente_freigegeben',label:'Freigegebene Dokumente',definition:'Aktive Dokumente mit Freigabestatus approved.',unit:'Dokumente',module:'documents',basis:'zeitraum',status:'approved',gut_bei:'hoch',value:a=>count(a.statuses,'approved')},
  {id:'fristen_ueberfaellig',label:'Überfällige Dokumentfristen',definition:'Aktive Dokumente mit vorhandenem Gültigkeitsende vor dem Stichtag; Dokumente ohne Frist werden nicht gezählt.',unit:'Dokumente',module:'retention',basis:'stichtag',status:'ueberfaellig',gut_bei:'niedrig',value:a=>count(a.statuses,'ueberfaellig')},
  {id:'fristen_30_tage',label:'Dokumentfristen bald fällig',definition:'Aktive Dokumente mit vorhandenem Gültigkeitsende vom Stichtag bis einschließlich 30 Tage danach.',unit:'Dokumente',module:'retention',basis:'stichtag',status:'bald faellig',gut_bei:'niedrig',value:a=>a.metric_soon},
  {id:'schluessel_gesamt',label:'Schlüssel im Bestand',definition:'Anzahl der tatsächlich erfassten Schlüssel des Mandanten am Stichtag, unabhängig vom gewählten Berichtszeitraum; deaktivierte Schlüssel bleiben als Bestand sichtbar und werden gesondert ausgewiesen.',unit:'Schlüssel',module:'keys',basis:'stichtag',gut_bei:'neutral',value:a=>a.total},
  {id:'schluessel_ausgegeben',label:'Ausgegebene Schlüssel',definition:'Schlüssel am Stichtag mit Status ausgegeben, einschließlich überfälliger Rückgaben.',unit:'Schlüssel',module:'keys',basis:'stichtag',statusGruppe:['issued','overdue'],gut_bei:'neutral',value:a=>count(a.statuses,'issued','overdue')},
  {id:'schluessel_verfuegbar',label:'Verfügbare Schlüssel',definition:'Schlüssel am Stichtag mit Status verfügbar.',unit:'Schlüssel',module:'keys',basis:'stichtag',status:'available',gut_bei:'hoch',value:a=>count(a.statuses,'available')},
  {id:'schluessel_gesperrt',label:'Gesperrte Schlüssel',definition:'Schlüssel am Stichtag mit Status gesperrt.',unit:'Schlüssel',module:'keys',basis:'stichtag',status:'blocked',gut_bei:'niedrig',value:a=>count(a.statuses,'blocked')},
  {id:'schluessel_ausser_betrieb',label:'Außer Betrieb',definition:'Deaktivierte Schlüssel am Stichtag; der Status bleibt im Bestand sichtbar.',unit:'Schlüssel',module:'keys',basis:'stichtag',status:'deactivated',gut_bei:'neutral',value:a=>count(a.statuses,'deactivated')},
  {id:'schluessel_defekt',label:'Als defekt gemeldet',definition:'Schlüssel, deren letzte echte Rückgabe- oder Bestandsprüfung bis zum Stichtag den Zustand „nicht funktionsfähig“ ausweist.',unit:'Schlüssel',module:'keys',basis:'stichtag',flag:'defekt',gut_bei:'niedrig',value:a=>a.flag_defekt},
  {id:'schluessel_ueberfaellig',label:'Überfällige Schlüsselrückgaben',definition:'Ausgegebene Schlüssel, deren Rückgabefrist vor dem Stichtag liegt.',unit:'Schlüssel',module:'keys',basis:'stichtag',status:'overdue',gut_bei:'niedrig',value:a=>count(a.statuses,'overdue')},
  {id:'schluessel_vermisst',label:'Vermisste Schlüssel',definition:'Schlüssel mit Status verloren, einer zum Stichtag nicht abgeschlossenen echten Verlustmeldung oder einer Bestandsprüfung, in der der Schlüssel erwartet aber nicht gefunden wurde.',unit:'Schlüssel',module:'keys',basis:'stichtag',flag:'vermisst',gut_bei:'niedrig',value:a=>a.flag_vermisst},
  {id:'schluessel_ohne_halter',label:'Ausgegeben ohne Halter',definition:'Ausgegebene Schlüssel am Stichtag ohne zugeordneten Benutzer und ohne zugeordneten Mitarbeiter.',unit:'Schlüssel',module:'keys',basis:'stichtag',flag:'ohne_halter',gut_bei:'niedrig',value:a=>a.flag_ohne_halter},
  {id:'schluessel_ungeklaert',label:'Schlüssel mit ungeklärtem Zustand',definition:'Erfasste Schlüssel ohne auswertbare Bewegung bis zum Stichtag oder mit einem erst nach dem Stichtag geschlossenen Verlustmeldungsverlauf; der Zustand wird nicht aus aktuellen Stammdaten erraten.',unit:'Schlüssel',module:'keys',basis:'stichtag',flag:'ungeklaert',gut_bei:'niedrig',drilldownHinweis:'Der Drilldown zeigt alle Schlüssel mit unvollständiger Historie bis zum Stichtag.',value:a=>a.flag_ungeklaert},
  {id:'alarme_offen',label:'Offene Alarme',definition:'Alarme mit Status open, acknowledged oder escalated im gewählten Zeitraum.',unit:'Alarme',module:'alarms',basis:'zeitraum',statusGruppe:['open','acknowledged','escalated'],gut_bei:'niedrig',value:a=>count(a.statuses,'open','acknowledged','escalated')},
  {id:'alarme_geloest',label:'Gelöste Alarme',definition:'Alarme mit Status resolved im gewählten Zeitraum.',unit:'Alarme',module:'alarms',basis:'zeitraum',status:'resolved',gut_bei:'hoch',value:a=>count(a.statuses,'resolved')},
  {id:'vorfaelle_offen',label:'Offene Vorfälle',definition:'Vorfälle mit Status initiated, en_route oder on_site im gewählten Zeitraum.',unit:'Vorfälle',module:'incidents',basis:'zeitraum',statusGruppe:['initiated','en_route','on_site'],gut_bei:'niedrig',value:a=>count(a.statuses,'initiated','en_route','on_site')},
  {id:'massnahmen_abgeschlossen',label:'Abgeschlossene Maßnahmen',definition:'Operationelle Maßnahmen mit Status done im gewählten Zeitraum.',unit:'Maßnahmen',module:'measures',basis:'zeitraum',status:'done',gut_bei:'hoch',value:a=>count(a.statuses,'done')},
  {id:'arbeitszeit_stunden',label:'Erfasste Arbeitszeit',definition:'Summe der importierten Arbeitszeit in Stunden ohne gelöschte Einträge im gewählten Zeitraum.',unit:'Stunden',module:'worktime',basis:'zeitraum',gut_bei:'neutral',value:a=>Math.round(a.metric_sum*100)/100},
];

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
  visibleSlugs:readonly ReportingModuleSlug[]=REPORTING_MODULES.map(module=>module.slug),
){
  const previous=previousFilters(filters);
  const scopeFor=(slug:ReportingModuleSlug)=>typeof siteScope==='function'?siteScope(slug):siteScope;
  const allowed=new Set(visibleSlugs);
  const periodSlugs=DASHBOARD_KPIS.filter(kpi=>kpi.basis==='zeitraum').map(kpi=>kpi.module)
    .filter((slug,index,list)=>allowed.has(slug)&&list.indexOf(slug)===index);
  const snapshotSlugs=DASHBOARD_KPIS.filter(kpi=>kpi.basis==='stichtag').map(kpi=>kpi.module)
    .filter((slug,index,list)=>allowed.has(slug)&&list.indexOf(slug)===index);
  const dashboardSlugs=[...new Set([...periodSlugs,...snapshotSlugs])];

  const aggregate=async(slugs:ReportingModuleSlug[],period:ReportingFilters)=>{
    const entries=await Promise.all(slugs.map(async slug=>{
      const dataset=reportingQuery(slug,tenantId,{...period,page:1},scopeFor(slug),undefined,customerDocumentsVisible);
      const result=await run(dataset.aggregateText,dataset.aggregateValues);
      const row=(result.rows[0]??{}) as Partial<Aggregat>;
      return [slug,{
        total:Number(row.total??0),metric_sum:Number(row.metric_sum??0),
        metric_soon:Number(row.metric_soon??0),assignments:Number(row.assignments??0),
        staffed:Number(row.staffed??0),statuses:(row.statuses??{}) as Record<string,number>,
        flag_defekt:Number(row.flag_defekt??0),flag_ohne_halter:Number(row.flag_ohne_halter??0),
        flag_vermisst:Number(row.flag_vermisst??0),flag_ungeklaert:Number(row.flag_ungeklaert??0),
      }] as const;
    }));
    return Object.fromEntries(entries) as Record<ReportingModuleSlug,Aggregat>;
  };

  const [periodNow,periodPrevious,snapshotNow,snapshotPrevious]=await Promise.all([
    aggregate(periodSlugs,{...filters,view:'zeitraum'}),
    aggregate(periodSlugs,{...previous,view:'zeitraum'}),
    aggregate(snapshotSlugs,{...filters,view:'stichtag',asOf:filters.asOf}),
    aggregate(snapshotSlugs,{...previous,view:'stichtag',asOf:previous.to}),
  ]);
  const aktuell={...periodNow,...snapshotNow};
  const vergleich={...periodPrevious,...snapshotPrevious};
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
    // Der Drilldown übernimmt den vollständigen Filterkontext des Dashboards.
    // KPI-eigene Status-/Merkmalskriterien werden als zusätzliche AND-Filter
    // übertragen, damit KPI-Zahl und Detailzeilen nie auseinanderlaufen.
    const params=new URLSearchParams();
    const response=reportingFilterResponse({...filters,view:definition.basis,
      asOf:definition.basis==='stichtag'?filters.asOf:filters.to});
    for(const [key,value] of Object.entries(response)){
      if(value===null||value===undefined||value===''||value===false)continue;
      if(['page','page_size'].includes(key))continue;
      params.set(key,String(value));
    }
    if(definition.statusGruppe){
      // Die KPI-Gruppe bleibt immer eine eigenständige AND-Bedingung. Damit
      // kann ein global gesetzter Status den KPI-Wert nicht vergrößern.
      params.set('status_zusatz',definition.statusGruppe.join(','));
    }else if(definition.status){
      if(filters.status&&filters.status!==definition.status)params.set('status_zusatz',definition.status);
      else params.set('status',definition.status);
    }
    if(definition.flag){
      if(filters.flag&&filters.flag!==definition.flag)params.set('merkmal_zusatz',definition.flag);
      else params.set('merkmal',definition.flag);
    }
    const module=moduleTitles[definition.module];
    return {
      id:definition.id,label:definition.label,definition:definition.definition,unit:definition.unit,
      basis:definition.basis,
      calculation:definition.basis==='stichtag'
        ?`Bestandswert aus ${module.source} zum Stichtag ${filters.asOf}; nicht aus Ereignissen im Berichtszeitraum.`
        :`Aggregation aus ${module.source} für den Kalenderzeitraum ${filters.from} bis ${filters.to} in ${REPORTING_TIMEZONE}.`,
      reference:definition.basis==='stichtag'
        ?`Stichtag ${filters.asOf} (Berichtszeitraum ${filters.from} bis ${filters.to} nur für den Vergleich)`
        :`Bezugszeitraum ${filters.from} bis ${filters.to} (${REPORTING_TIMEZONE})`,
      soon_days:definition.basis==='stichtag'?REPORTING_SOON_DAYS:null,
      drilldown_hinweis:definition.drilldownHinweis??null,
      data_scope:`${module.title} · Quelle ${module.source} · Zeitfeld ${module.time_field}`,
      permission_note:`Zusätzlich zu reports:read wird ${REPORTING_MODULE_PERMISSIONS[definition.module]} benötigt; der Objekt-Scope wird aus diesem Fachrecht abgeleitet.`,
      value,previous_value:previousValue,delta,delta_percent:deltaPercent,trend,bewertung,
      module:definition.module,module_key:module.key,module_title:module.title,
      drilldown:`/api/v1/reports/center/modules/${definition.module}?${params.toString()}`,
    };
  });
  return {
    generated_at:new Date().toISOString(),timezone:REPORTING_TIMEZONE,
    filters:reportingFilterResponse(filters),
    comparison:{...reportingFilterResponse(previous),label:'Vorperiode'},
    stichtag_comparison:{...reportingFilterResponse({...previous,view:'stichtag',asOf:previous.to}),
      label:'Stichtag am Ende der Vorperiode'},
    config:{soon_days:REPORTING_SOON_DAYS,timezone:REPORTING_TIMEZONE},
    scope:dashboardSlugs.some(slug=>scopeFor(slug)!==null)?'site':'tenant',
    site_count:new Set(dashboardSlugs.flatMap(slug=>scopeFor(slug)??[])).size,
    kpis,
  };
}

/** Öffentlicher KPI-Vertrag für die Intelligence-Erweiterungen. */
export type DashboardKpi=Awaited<ReturnType<typeof reportingDashboard>>['kpis'][number];

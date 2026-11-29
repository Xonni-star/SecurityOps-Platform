import {FormEvent,useCallback,useEffect,useRef,useState} from 'react';
import {api,hasPermission} from '../lib/api';
import {formatDateTime,formatNumber} from '../lib/format';
import {statusLabel} from '../lib/status';
import {commonText,historyDetailText} from '../lib/text';
import {errorText,text} from '../lib/operations';
import {
  Badge,EmptyState,ErrorState,LoadingSkeleton,Modal,Meta,Pagination,ResponsiveTable,Section,
  type TableColumn,
} from '../components/operative/Common';

type ReportingModule={
  key:string;slug:string;title:string;description:string;source:string;filters:string[];time_field?:string;
};
type OverviewModule=ReportingModule&{total:number};
type View='zeitraum'|'stichtag';
type Flag='defekt'|'ohne_halter'|'vermisst';
type FilterResponse={
  from:string;to:string;view:View;as_of:string;tag:string|null;woche:string|null;
  kategorie:string|null;ohne_objekt:boolean;merkmal:Flag|null;
  site_id:string|null;customer_id:string|null;employee_id:string|null;
  q:string|null;status:string|null;status_zusatz:string|null;merkmal_zusatz:Flag|null;
  sort:FilterState['sort'];order:FilterState['order'];page:number;page_size:number;
};
type Overview={
  generated_at:string;timezone:string;filters:FilterResponse;
  scope:'site'|'tenant';site_count?:number;modules:OverviewModule[];
};
type FilterState={
  from:string;to:string;view:View;as_of:string;tag:string;woche:string;
  site_id:string;customer_id:string;employee_id:string;status:string;status_zusatz:string;
  q:string;kategorie:string;merkmal:string;merkmal_zusatz:string;ohne_objekt:boolean;
  sort:'occurred_at'|'label'|'status';order:'asc'|'desc';page:number;page_size:number;
};
type ReportingRow={
  id:string;label:string;status:string;occurred_at:string;
  site_id:string|null;customer_id:string|null;employee_id:string|null;
  site_name:string|null;customer_name:string|null;employee_name:string|null;
  details:Record<string,unknown>;metric:number|string|null;metric_label:string|null;total?:number;
};
type ModuleDetail={
  module:ReportingModule;filters:FilterResponse;total:number;page:number;page_size:number;page_count:number;rows:ReportingRow[];
};
type Option={id:string;name:string};
type DashboardKpi={
  id:string;label:string;definition:string;unit:string|null;
  calculation:string;reference:string;data_scope:string;permission_note:string;
  basis:View;soon_days:number|null;
  value:number;previous_value:number;delta:number;delta_percent:number|null;
  trend:'up'|'down'|'flat';bewertung:'verbesserung'|'verschlechterung'|'unveraendert';
  module:string;module_key:string;module_title:string;drilldown:string;drilldown_hinweis:string|null;
};
type Dashboard={
  generated_at:string;timezone:string;filters:FilterResponse;
  comparison:FilterResponse&{label:string};stichtag_comparison?:FilterResponse&{label:string};
  config:{soon_days:number;timezone:string};scope:'site'|'tenant';site_count?:number;kpis:DashboardKpi[];
};
type ChartDatum={label:string;value:number;drilldown_filter?:Record<string,unknown>};
type Chart={id:string;title:string;definition:string;data:ChartDatum[]};
type Analytics={module:ReportingModule;filters:FilterResponse;time_field:string;soon_days?:number;charts:Chart[]};

const initialFilters:FilterState={
  from:'',to:'',view:'zeitraum',as_of:'',tag:'',woche:'',site_id:'',customer_id:'',employee_id:'',
  status:'',status_zusatz:'',q:'',kategorie:'',merkmal:'',merkmal_zusatz:'',ohne_objekt:false,
  sort:'occurred_at',order:'desc',page:1,page_size:25,
};

const managedUrlKeys=[
  'von','bis','betrachtung','stichtag','objekt','kunde','mitarbeiter','status','status_zusatz',
  'suche','kategorie','tag','woche','merkmal','merkmal_zusatz','ohne_objekt','sortierung','richtung',
  'seite','groesse','modul',
  'from','to','view','as_of','site_id','customer_id','employee_id','q','page','page_size',
  'without_site','flag','status2','flag2','category',
];

const exportKinds:{kind:string;label:string}[]=[
  {kind:'employees',label:'Mitarbeiter'},
  {kind:'sites',label:'Objekte'},
  {kind:'patrols',label:'Kontrollgänge'},
  {kind:'alarms',label:'Alarme'},
  {kind:'incidents',label:'Einsätze'},
  {kind:'work-time',label:'Arbeitszeiten'},
];

const unitSingular:Record<string,string>={
  'Schichten':'Schicht','Nachweise':'Nachweis','Dokumente':'Dokument','Schlüssel':'Schlüssel',
  'Zuordnungen':'Zuordnung','Stunden':'Stunde','Alarme':'Alarm','Vorfälle':'Vorfall','Maßnahmen':'Maßnahme',
  'Datensätze':'Datensatz','%':'%',
};

function einheit(value:number,unit:string|null){
  if(!unit)return '';
  return value===1?(unitSingular[unit]??unit):unit;
}

function datensaetze(value:number){
  return value===1?'Datensatz':'Datensätze';
}

function first(params:URLSearchParams,...keys:string[]):string{
  for(const key of keys){
    const value=params.get(key);
    if(value!==null)return value;
  }
  return '';
}

function readFilterState(params:URLSearchParams):FilterState{
  const sort=first(params,'sortierung','sort');
  const order=first(params,'richtung','order');
  const size=Number(first(params,'groesse','page_size')||'25');
  const page=Number(first(params,'seite','page')||'1');
  const view=first(params,'betrachtung','view')==='stichtag'?'stichtag':'zeitraum';
  const withoutSite=first(params,'ohne_objekt','without_site');
  return {
    from:first(params,'von','from'),
    to:first(params,'bis','to'),
    view,
    as_of:first(params,'stichtag','as_of'),
    tag:view==='stichtag'?'':first(params,'tag'),
    woche:view==='stichtag'?'':first(params,'woche'),
    site_id:first(params,'objekt','site_id'),
    customer_id:first(params,'kunde','customer_id'),
    employee_id:first(params,'mitarbeiter','employee_id'),
    status:first(params,'status'),
    status_zusatz:first(params,'status_zusatz','status2'),
    q:first(params,'suche','q'),
    kategorie:first(params,'kategorie','category'),
    merkmal:first(params,'merkmal','flag'),
    merkmal_zusatz:first(params,'merkmal_zusatz','flag2'),
    ohne_objekt:withoutSite==='true',
    sort:sort==='label'||sort==='status'?sort:'occurred_at',
    order:order==='asc'?'asc':'desc',
    page:Number.isInteger(page)&&page>0&&page<=100000?page:1,
    page_size:[25,50,100,250,500].includes(size)?size:25,
  };
}

/** Deep-Links akzeptieren deutsche und Backend-Parameternamen. */
function readUrlState():{filters:FilterState;selected:string}{
  if(typeof window==='undefined')return {filters:initialFilters,selected:''};
  const params=new URLSearchParams(window.location.search);
  return {filters:readFilterState(params),selected:first(params,'modul','module')};
}

const drilldownStateKeys:Record<keyof FilterState,string[]>={
  from:['from','von'],to:['to','bis'],view:['view','betrachtung'],as_of:['as_of','stichtag'],
  tag:['tag'],woche:['woche'],site_id:['site_id','objekt'],customer_id:['customer_id','kunde'],
  employee_id:['employee_id','mitarbeiter'],status:['status'],status_zusatz:['status_zusatz','status2'],
  q:['q','suche'],kategorie:['kategorie','category'],merkmal:['merkmal','flag'],
  merkmal_zusatz:['merkmal_zusatz','flag2'],ohne_objekt:['ohne_objekt','without_site'],
  sort:['sort','sortierung'],order:['order','richtung'],page:['page','seite'],page_size:['page_size','groesse'],
};

/** KPI-Drilldowns überschreiben nur tatsächlich übermittelte Filter. */
function mergeFilterState(base:FilterState,params:URLSearchParams):FilterState{
  const subset=new URLSearchParams();
  const present=new Set<keyof FilterState>();
  for(const [stateKey,aliases] of Object.entries(drilldownStateKeys) as [keyof FilterState,string[]][]){
    for(const alias of aliases){
      if(!params.has(alias))continue;
      subset.set(alias,params.get(alias)??'');
      present.add(stateKey);
    }
  }
  const parsed=readFilterState(subset);
  const next={...base,page:1};
  for(const stateKey of present){
    (next as unknown as Record<string,unknown>)[stateKey]
      =(parsed as unknown as Record<string,unknown>)[stateKey];
  }
  next.page=1;
  return next;
}

function syncUrl(filters:FilterState,selected:string,mode:'push'|'replace'){
  if(typeof window==='undefined'||typeof window.history?.replaceState!=='function')return;
  const params=new URLSearchParams(window.location.search);
  for(const key of managedUrlKeys)params.delete(key);
  const values:Record<string,string|number|boolean>={
    von:filters.from,bis:filters.to,betrachtung:filters.view==='zeitraum'?'':filters.view,
    stichtag:filters.as_of,objekt:filters.site_id,kunde:filters.customer_id,
    mitarbeiter:filters.employee_id,status:filters.status,status_zusatz:filters.status_zusatz,
    suche:filters.q,kategorie:filters.kategorie,tag:filters.tag,woche:filters.woche,
    merkmal:filters.merkmal,merkmal_zusatz:filters.merkmal_zusatz,
    ohne_objekt:filters.ohne_objekt,sortierung:filters.sort,richtung:filters.order,
    seite:filters.page,groesse:filters.page_size,modul:selected,
  };
  for(const [key,value] of Object.entries(values)){
    if(value===''||value===false)continue;
    if(key==='seite'&&filters.page===1)continue;
    if(key==='groesse'&&filters.page_size===25)continue;
    if(key==='richtung'&&filters.order==='desc')continue;
    if(key==='sortierung'&&filters.sort==='occurred_at')continue;
    params.set(key,String(value));
  }
  const query=params.toString();
  const url=`${window.location.pathname}${query?`?${query}`:''}${window.location.hash}`;
  if(mode==='push'&&typeof window.history.pushState==='function')window.history.pushState(null,'',url);
  else window.history.replaceState(null,'',url);
}

function queryString(filters:FilterState,extra:Record<string,string>={}){
  const params=new URLSearchParams();
  const values:Record<string,string|number|boolean>={
    from:filters.from,to:filters.to,view:filters.view,as_of:filters.as_of,
    tag:filters.tag,woche:filters.woche,site_id:filters.site_id,customer_id:filters.customer_id,
    employee_id:filters.employee_id,status:filters.status,status_zusatz:filters.status_zusatz,
    q:filters.q,kategorie:filters.kategorie,merkmal:filters.merkmal,
    merkmal_zusatz:filters.merkmal_zusatz,ohne_objekt:filters.ohne_objekt,
    sort:filters.sort,order:filters.order,page:filters.page,page_size:filters.page_size,
    ...extra,
  };
  for(const [key,value] of Object.entries(values)){
    if(value===''||value===false||value===null||value===undefined)continue;
    if(key==='order'&&filters.order==='desc'&&!extra.order)continue;
    if(key==='sort'&&filters.sort==='occurred_at'&&!extra.sort)continue;
    params.set(key,String(value));
  }
  const query=params.toString();
  return query?`?${query}`:'';
}

function statusTone(value:string):'good'|'critical'|'warning'|'info'|'neutral'{
  const key=value.toLowerCase();
  if(['approved','valid','gueltig','resolved','completed','done','active','available','closed','besetzt'].includes(key))return 'good';
  if(['expired','abgelaufen','revoked','widerrufen','ueberfaellig','invalid','ungueltig','lost','cancelled','rejected','vermisst','nachweis_fehlt','noch_nicht_gueltig'].includes(key))return 'critical';
  if(['pending_approval','freigabe_ausstehend','pruefung_ausstehend','bald faellig','in_progress','escalated','open','issued','initiated','en_route','on_site','acknowledged','mehrfach besetzt'].includes(key))return 'warning';
  if(['archived','draft','unbesetzt','deactivated','—'].includes(key))return 'info';
  return 'neutral';
}

function statusAnzeige(value:string){
  if(!value||value==='—')return 'Ohne Status';
  return statusLabel(value);
}

function detailFeld(key:string,value:unknown):{label:string;value:string}{
  const display=historyDetailText(key,value);
  const separator=display.indexOf(': ');
  if(separator<0)return {label:key,value:display};
  return {label:display.slice(0,separator),value:display.slice(separator+2)};
}

function deltaLabel(kpi:DashboardKpi){
  const sign=kpi.delta>0?'+':'';
  const percent=kpi.delta_percent===null?'':` (${kpi.delta_percent>0?'+':''}${formatNumber(kpi.delta_percent)} %)`;
  const basis=kpi.basis==='stichtag'?'zum Stichtag der Vorperiode':'zur Vorperiode';
  return `${sign}${formatNumber(kpi.delta)}${percent} ${basis}`;
}

function bewertungLabel(value:DashboardKpi['bewertung']){
  if(value==='verbesserung')return 'Verbesserung';
  if(value==='verschlechterung')return 'Verschlechterung';
  return 'Unverändert';
}

function fokussiereDetail(){
  const element=document.getElementById('reporting-detail');
  if(!element)return;
  const reduce=typeof window.matchMedia==='function'&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  element.scrollIntoView?.({behavior:reduce?'auto':'smooth',block:'start'});
  const heading=element.querySelector('h3');
  if(heading instanceof HTMLElement){
    heading.tabIndex=-1;
    heading.focus({preventScroll:true});
  }
}

export function Reports(){
  const canRead=hasPermission('reports:read');
  const initial=readUrlState();
  const [draft,setDraft]=useState<FilterState>(initial.filters);
  const [applied,setApplied]=useState<FilterState>(initial.filters);
  const [selected,setSelected]=useState(initial.selected);
  const [overview,setOverview]=useState<Overview|null>(null);
  const [dashboard,setDashboard]=useState<Dashboard|null>(null);
  const [analytics,setAnalytics]=useState<Analytics|null>(null);
  const [detail,setDetail]=useState<ModuleDetail|null>(null);
  const [sites,setSites]=useState<Option[]>([]);
  const [customers,setCustomers]=useState<Option[]>([]);
  const [employees,setEmployees]=useState<Option[]>([]);
  const [overviewLoading,setOverviewLoading]=useState(canRead);
  const [dashboardLoading,setDashboardLoading]=useState(canRead);
  const [detailLoading,setDetailLoading]=useState(false);
  const [analyticsLoading,setAnalyticsLoading]=useState(false);
  const [error,setError]=useState('');
  const [detailError,setDetailError]=useState('');
  const [detailRow,setDetailRow]=useState<ReportingRow|null>(null);
  const [reloadKey,setReloadKey]=useState(0);
  const historyInitialized=useRef(false);
  const popstateSync=useRef(false);
  const selectedRef=useRef(selected);
  selectedRef.current=selected;

  useEffect(()=>{
    const handler=()=>{
      popstateSync.current=true;
      const next=readUrlState();
      setDraft(next.filters);setApplied(next.filters);setSelected(next.selected);
    };
    window.addEventListener('popstate',handler);
    return ()=>window.removeEventListener('popstate',handler);
  },[]);

  useEffect(()=>{
    const mode=!historyInitialized.current||popstateSync.current?'replace':'push';
    syncUrl(applied,selected,mode);
    historyInitialized.current=true;
    popstateSync.current=false;
  },[applied,selected]);

  useEffect(()=>{
    if(!canRead)return;
    let active=true;
    setOverviewLoading(true);setDashboardLoading(true);setError('');
    setOverview(null);setDashboard(null);
    void Promise.all([
      api<Overview>(`/reports/center/overview${queryString(applied)}`),
      api<Dashboard>(`/reports/center/dashboard${queryString(applied)}`),
    ]).then(([overviewValue,dashboardValue])=>{
      if(!active)return;
      if(!overviewValue)throw new Error('Die Modulübersicht konnte nicht geladen werden.');
      setOverview(overviewValue);
      setDashboard(dashboardValue&&Array.isArray(dashboardValue.kpis)?dashboardValue:null);
      const available=overviewValue.modules.map(module=>module.slug);
      const fallback=available[0]??'';
      // Ohne gültige Auswahl wird das erste verfügbare Modul angezeigt; damit
      // sind Detailtabelle, Analytics und Exporte auch ohne Deep-Link nutzbar.
      if(fallback&&(!selectedRef.current||!available.includes(selectedRef.current))){
        popstateSync.current=true;
        setSelected(fallback);
      }
    }).catch(cause=>{if(active)setError(errorText(cause));})
      .finally(()=>{if(active){setOverviewLoading(false);setDashboardLoading(false);}});
    return ()=>{active=false;};
  },[canRead,applied,reloadKey]);

  useEffect(()=>{
    if(!canRead)return;
    void Promise.all([
      api<Option[]>('/sites').catch(()=>[]),
      api<Option[]>('/customers').catch(()=>[]),
      api<Option[]>('/employees').catch(()=>[]),
    ]).then(([siteOptions,customerOptions,employeeOptions])=>{
      setSites(Array.isArray(siteOptions)?siteOptions:[]);
      setCustomers(Array.isArray(customerOptions)?customerOptions:[]);
      setEmployees(Array.isArray(employeeOptions)?employeeOptions:[]);
    });
  },[canRead]);

  useEffect(()=>{
    // Ein unbekannter Modul-Deep-Link darf erst nach der Modulübersicht
    // aufgelöst werden; sonst entsteht eine Detailansicht ohne Modulkontext.
    if(!canRead||!selected||!overview)return;
    if(!overview.modules.some(module=>module.slug===selected))return;
    let active=true;
    setDetailLoading(true);setAnalyticsLoading(true);setDetailError('');
    setDetail(null);setAnalytics(null);
    void Promise.all([
      api<ModuleDetail>(`/reports/center/modules/${encodeURIComponent(selected)}${queryString(applied)}`),
      api<Analytics>(`/reports/center/analytics${queryString(applied,{module:selected})}`),
    ]).then(([detailValue,analyticsValue])=>{
      if(!active)return;
      if(!detailValue?.module||!Array.isArray(detailValue.rows)){
        throw new Error('Die Modulauswertung konnte nicht geladen werden.');
      }
      setDetail(detailValue);
      setAnalytics(analyticsValue&&Array.isArray(analyticsValue.charts)?analyticsValue:null);
    }).catch(cause=>{if(active){setDetail(null);setDetailError(errorText(cause));}})
      .finally(()=>{if(active){setDetailLoading(false);setAnalyticsLoading(false);}});
    return ()=>{active=false;};
  },[canRead,applied,selected,overview,reloadKey]);

  const reload=useCallback(()=>{setReloadKey(current=>current+1);},[]);

  function submit(event:FormEvent){
    event.preventDefault();
    const next=draft.view==='stichtag'?{...draft,tag:'',woche:''}:draft;
    setDraft(next);setApplied({...next,page:1});
  }

  function reset(){
    const next={...initialFilters};
    setDraft(next);setApplied(next);setSelected('');
    setOverview(null);setDashboard(null);setDetail(null);setAnalytics(null);
  }

  function changePage(page:number){
    setDraft(current=>({...current,page}));
    setApplied(current=>({...current,page}));
  }

  function drilldown(kpi:DashboardKpi){
    const params=new URLSearchParams(kpi.drilldown.split('?')[1]??'');
    const next=mergeFilterState(applied,params);
    setDraft(next);setApplied(next);setSelected(kpi.module);
    window.requestAnimationFrame?.(fokussiereDetail);
  }

  function drilldownChart(chart:Chart,item:ChartDatum){
    if(!analytics)return;
    const next:FilterState={...applied,page:1};
    const filter=item.drilldown_filter??{};
    switch(chart.id){
      case 'status':
        next.status=typeof filter.status==='string'?filter.status:item.label;
        next.status_zusatz='';
        break;
      case 'day':{
        if(applied.view==='stichtag'){next.tag='';break;}
        const tag=typeof filter.from==='string'?filter.from:item.label;
        next.tag=tag;next.from=tag;next.to=tag;
        break;
      }
      case 'week':{
        const range=filter as {from?:unknown;to?:unknown};
        if(applied.view==='stichtag'){next.woche='';break;}
        if(typeof range.from==='string'&&typeof range.to==='string'){
          next.from=range.from;next.to=range.to;next.woche=item.label;
        }
        break;
      }
      case 'site':
        if(typeof filter.site_id==='string'){next.site_id=filter.site_id;next.ohne_objekt=false;}
        else{next.site_id='';next.ohne_objekt=true;}
        break;
      case 'category':
        next.kategorie=typeof filter.kategorie==='string'?filter.kategorie:item.label;
        break;
      default:return;
    }
    setDraft(next);setApplied(next);setSelected(analytics.module.slug);
  }

  function openExport(format:'csv'|'pdf'|'xlsx'){
    if(!selected)return;
    const query=queryString(applied,{module:selected,format});
    window.open(`/api/v1/reports/center/export${query}`,'_blank','noopener,noreferrer');
  }

  if(!canRead)return <div className="ops-page"><section><h1>Reporting-Zentrum</h1><p>{commonText.noPermission}</p></section></div>;

  const columns:TableColumn<ReportingRow>[]=[
    {key:'occurred_at',label:'Zeitpunkt',render:row=><span>{formatDateTime(row.occurred_at)}</span>},
    {key:'label',label:'Bezeichnung',render:row=><strong>{row.label}</strong>},
    {key:'status',label:'Status',render:row=><Badge tone={statusTone(row.status)}>{statusAnzeige(row.status)}</Badge>},
    {key:'site_name',label:'Objekt',render:row=>text(row.site_name??row.site_id)},
    {key:'customer_name',label:'Kunde',render:row=>text(row.customer_name??row.customer_id)},
    {key:'employee_name',label:'Mitarbeiter',render:row=>text(row.employee_name??row.employee_id)},
    {key:'metric',label:'Kennzahl',render:row=>row.metric===null||row.metric===undefined?'–':`${formatNumber(Number(row.metric))} ${row.metric_label??''}`.trim()},
    {key:'details',label:'Details',render:row=><button type="button" className="ops-secondary" onClick={()=>setDetailRow(row)}>Ansehen</button>},
  ];

  function chartAnzeige(chart:Chart,item:ChartDatum){
    if(chart.id==='status')return statusAnzeige(item.label);
    return item.label;
  }

  const maxChartValue=Math.max(1,...(analytics?.charts.flatMap(chart=>chart.data.map(item=>item.value))??[]));

  return <div className="ops-page">
    <section>
      <h1>Reporting-Zentrum</h1>
      <p>Alle Auswertungen werden live aus den vorhandenen Fachdaten des Mandanten abgeleitet. Es gibt keine zweite Datenbank, keine zwischengespeicherten Kennzahlen und keine Beispieldaten.</p>
      {error&&<ErrorState message={error} onRetry={reload}/>}
    </section>

    <Section level={2} id="reporting-dashboard" title="Management-Dashboard" description={`${dashboard?.kpis.length??'Die für Sie verfügbaren'} Kennzahlen mit Vorperiodenvergleich. Zeitraumkennzahlen und Stichtagskennzahlen werden getrennt ausgewiesen; ein Klick öffnet die identisch gefilterten Datensätze.`}>
      {dashboardLoading?<LoadingSkeleton rows={4}/>:dashboard?
        <>
          <p className="ops-generated">
            Zeitraum: {dashboard.filters.from||'Anfang'} bis {dashboard.filters.to||'heute'} · Stichtag: {dashboard.stichtag_comparison?.as_of??dashboard.filters.as_of??'heute'} · Vergleich: {dashboard.comparison.from} bis {dashboard.comparison.to} · Stand: {formatDateTime(dashboard.generated_at)} · Zeitzone: {dashboard.timezone}
          </p>
          <div className="ops-kpis ops-kpis-dashboard">
            {dashboard.kpis.map(kpi=><button type="button" key={kpi.id} className={`ops-kpi ops-kpi-button ops-kpi-${kpi.bewertung}`}
              onClick={()=>drilldown(kpi)}>
              <span>{kpi.label}</span>
              <strong>{formatNumber(kpi.value)} <small>{einheit(kpi.value,kpi.unit)}</small></strong>
              <small>{deltaLabel(kpi)}</small>
              <small className="ops-kpi-trend">{bewertungLabel(kpi.bewertung)} · Modul {kpi.module_key} · {kpi.basis==='stichtag'?'Stichtag':'Bezugszeitraum'}</small>
              <small className="ops-definition">{kpi.definition}</small>
              {kpi.drilldown_hinweis&&<small className="ops-definition">Drilldown-Hinweis: {kpi.drilldown_hinweis}</small>}
              <small className="ops-definition">{kpi.calculation}</small>
              <small className="ops-definition">{kpi.reference}</small>
              <small className="ops-definition">Datenbereich: {kpi.data_scope}</small>
              {kpi.soon_days!==null&&<small className="ops-definition">Schwelle „bald fällig“: {kpi.soon_days} Tage (zentral konfiguriert).</small>}
              <small className="ops-definition">Berechtigung: {kpi.permission_note}</small>
              <small className="ops-definition">Aktualisiert: {formatDateTime(dashboard.generated_at)}</small>
            </button>)}
          </div>
          {dashboard.kpis.length===0&&<EmptyState>Für Ihre Berechtigungen sind keine Kennzahlen verfügbar.</EmptyState>}
        </>:<EmptyState>Das Management-Dashboard konnte nicht geladen werden.</EmptyState>}
    </Section>

    <Section level={2} id="reporting-filter" title="Zentraler Filter" description="Kalendertage, Stichtage und Wochen werden ausschließlich in Europe/Berlin ausgewertet. Der Statusfilter wirkt auf alle Module.">
      <form className="ops-filters" onSubmit={submit}>
        <label>Von
          <input type="date" value={draft.from} onChange={event=>setDraft({...draft,from:event.target.value})}/>
        </label>
        <label>Bis
          <input type="date" value={draft.to} onChange={event=>setDraft({...draft,to:event.target.value})}/>
        </label>
        <label>Betrachtung
          <select value={draft.view} onChange={event=>{
            const view=event.target.value as View;
            setDraft(view==='stichtag'?{...draft,view,tag:'',woche:''}:{...draft,view});
          }}>
            <option value="zeitraum">Bezugszeitraum</option>
            <option value="stichtag">Stichtag (Bestand und Fristen)</option>
          </select>
        </label>
        <label>Stichtag
          <input type="date" value={draft.as_of} onChange={event=>setDraft({...draft,as_of:event.target.value})}/>
        </label>
        <label>Objekt
          <select value={draft.site_id} onChange={event=>setDraft({...draft,site_id:event.target.value,ohne_objekt:false})}>
            <option value="">Alle Objekte</option>
            {sites.map(site=><option key={site.id} value={site.id}>{site.name}</option>)}
          </select>
        </label>
        <label className="ops-check"><input type="checkbox" checked={draft.ohne_objekt}
          onChange={event=>setDraft({...draft,ohne_objekt:event.target.checked,site_id:event.target.checked?'':draft.site_id})}/> Nur Datensätze ohne Objekt</label>
        <label>Kunde
          <select value={draft.customer_id} onChange={event=>setDraft({...draft,customer_id:event.target.value})}>
            <option value="">Alle Kunden</option>
            {customers.map(customer=><option key={customer.id} value={customer.id}>{customer.name}</option>)}
          </select>
        </label>
        <label>Mitarbeiter
          <select value={draft.employee_id} onChange={event=>setDraft({...draft,employee_id:event.target.value})}>
            <option value="">Alle Mitarbeiter</option>
            {employees.map(employee=><option key={employee.id} value={employee.id}>{employee.name}</option>)}
          </select>
        </label>
        <label>Status
          <input type="search" value={draft.status} maxLength={80} placeholder="z. B. Offen, Genehmigt" onChange={event=>setDraft({...draft,status:event.target.value})}/>
        </label>
        <label>Kategorie
          <input type="search" value={draft.kategorie} maxLength={160} placeholder="z. B. Hauptschlüssel" onChange={event=>setDraft({...draft,kategorie:event.target.value})}/>
        </label>
        <label>Schlüsselmerkmal
          <select value={draft.merkmal} onChange={event=>setDraft({...draft,merkmal:event.target.value})}>
            <option value="">Alle Merkmale</option>
            <option value="defekt">Defekt</option>
            <option value="ohne_halter">Ausgegeben ohne Halter</option>
            <option value="vermisst">Vermisst</option>
          </select>
        </label>
        <label>Suche
          <input type="search" value={draft.q} maxLength={160} placeholder="Bezeichnung, Status oder Details" onChange={event=>setDraft({...draft,q:event.target.value})}/>
        </label>
        <label>Sortierung
          <select value={draft.sort} onChange={event=>setDraft({...draft,sort:event.target.value as FilterState['sort']})}>
            <option value="occurred_at">Zeitpunkt</option>
            <option value="label">Bezeichnung</option>
            <option value="status">Status</option>
          </select>
        </label>
        <label>Richtung
          <select value={draft.order} onChange={event=>setDraft({...draft,order:event.target.value as FilterState['order']})}>
            <option value="desc">Absteigend</option>
            <option value="asc">Aufsteigend</option>
          </select>
        </label>
        <label>Einträge je Seite
          <select value={draft.page_size} onChange={event=>setDraft({...draft,page_size:Number(event.target.value)})}>
            {[25,50,100,250,500].map(size=><option key={size} value={size}>{size}</option>)}
          </select>
        </label>
        <div className="ops-filter-actions">
          <button type="submit">Filter anwenden</button>
          <button type="button" className="ops-secondary" onClick={reset}>Zurücksetzen</button>
        </div>
      </form>
      {overview&&<p className="ops-generated">
        Zeitraum: {overview.filters.from||'Anfang'} bis {overview.filters.to||'heute'} · Betrachtung: {overview.filters.view==='stichtag'?`Stichtag ${overview.filters.as_of}`:'Bezugszeitraum'} · Scope: {overview.scope==='site'?`Objektbereich (${overview.site_count??0} Objekte)`:'Mandant'} · Stand: {formatDateTime(overview.generated_at)}
      </p>}
    </Section>

    <Section level={2} id="reporting-analytics" title="Verteilungen und Verläufe" description="Jeder Balken öffnet die gefilterten Datensätze des jeweiligen Moduls und übernimmt alle globalen Filter.">
      {analyticsLoading?<LoadingSkeleton rows={3}/>:analytics?
        <div className="ops-chart-grid">
          {analytics.charts.map(chart=><article className="ops-tile" key={chart.id}>
            <h3>{chart.title}</h3>
            <p className="ops-note">{chart.definition}</p>
            {chart.data.length?<div className="ops-chart" role="group" aria-label={chart.title}>
              <div className="ops-chart-list">
                {chart.data.map(item=><button type="button" className="ops-chart-row" key={`${chart.id}-${item.label}`}
                  onClick={()=>drilldownChart(chart,item)}>
                  <span className="ops-chart-label" title={`${chartAnzeige(chart,item)}: ${item.value} ${datensaetze(item.value)} im Modul ${analytics.module.title} anzeigen`}>{chartAnzeige(chart,item)}</span>
                  <span className="ops-chart-track"><span className="ops-chart-bar" style={{width:`${Math.max(2,item.value/maxChartValue*100)}%`}}/></span>
                  <strong>{formatNumber(item.value)}</strong>
                </button>)}
              </div>
            </div>:<EmptyState>{commonText.noData}</EmptyState>}
          </article>)}
        </div>:<EmptyState>Für dieses Modul sind keine Verteilungen verfügbar.</EmptyState>}
    </Section>

    <Section level={2} id="reporting-modules" title="Module" description={`${overview?.modules.length??'Die für Sie verfügbaren'} Module stammen aus den Fachtabellen der jeweiligen Betriebsdomäne. Das genannte Zeitfeld steuert den Bezugszeitraum.`}>
      {overviewLoading?<LoadingSkeleton rows={4}/>:overview?
        <div className="ops-grid">
          {overview.modules.map(module=><article className="ops-tile" key={module.slug}>
            <h3><Badge tone="info">{module.key}</Badge> {module.title}</h3>
            <p className="ops-note">{module.description}</p>
            <p className="ops-note">Zeitfeld: {module.time_field??'Ereigniszeitpunkt'}</p>
            <div className="ops-kpis"><div className="ops-kpi">
              <strong>{formatNumber(module.total)}</strong><span>{module.total===1?'Datensatz':'Datensätze'} im Filter</span>
            </div></div>
            <button type="button" className="ops-secondary" aria-pressed={selected===module.slug} onClick={()=>setSelected(module.slug)}>
              {selected===module.slug?'Ausgewählt':'Details anzeigen'}
            </button>
          </article>)}
        </div>:<EmptyState>{commonText.noData}</EmptyState>}
    </Section>

    {selected&&<Section id="reporting-detail" title={detail?.module.title??'Modulauswertung'} description={detail?.module.description}
      actions={<>
        <button type="button" className="ops-secondary" onClick={()=>openExport('csv')}>{commonText.exportCsv}</button>
        <button type="button" className="ops-secondary" onClick={()=>openExport('pdf')}>{commonText.exportPdf}</button>
        <button type="button" className="ops-secondary" onClick={()=>openExport('xlsx')}>XLSX exportieren</button>
      </>}>
      {detailError&&<ErrorState message={detailError} onRetry={reload}/>}
      {!detailError&&(detailLoading?<LoadingSkeleton rows={5}/>:detail?
        <>
          <ResponsiveTable columns={columns} rows={detail.rows} rowKey={row=>row.id}
            caption={`Gefilterte Datensätze aus ${detail.module.title}`}
            empty="Für diesen Filter und dieses Modul wurden keine Datensätze gefunden."/>
          <Pagination page={detail.page} pages={detail.page_count} total={detail.total} onChange={changePage} label={datensaetze(detail.total)}/>
          <p className="ops-note">Exporte sind auf 5.000 Zeilen begrenzt; eine Kürzung wird im Download und im Auditprotokoll ausgewiesen.</p>
        </>:<EmptyState>{commonText.noData}</EmptyState>)}
    </Section>}

    <Section level={2} id="reporting-legacy-exports" title="Weitere Standardexporte" description="Bestehende Mitarbeiter-, Objekt-, Kontrollgang-, Alarm-, Vorfalls- und Arbeitszeitberichte bleiben mit ihren Fachrechten und Objektbereichen verfügbar.">
      <ul>{exportKinds.map(({kind,label})=><li key={kind}>
        {label}: {' '}
        <a href={`/api/v1/reports/${kind}?format=csv`} target="_blank" rel="noreferrer">CSV-Datei</a>
        {' · '}<a href={`/api/v1/reports/${kind}?format=pdf`} target="_blank" rel="noreferrer">PDF-Datei</a>
      </li>)}</ul>
    </Section>

    {detailRow&&<Modal title="Berichtsdetails" subtitle={detailRow.label} onClose={()=>setDetailRow(null)}>
      <div className="ops-meta-list">
        <Meta label="Zeitpunkt" value={formatDateTime(detailRow.occurred_at)}/>
        <Meta label="Status" value={statusAnzeige(detailRow.status)}/>
        <Meta label="Objekt" value={text(detailRow.site_name??detailRow.site_id)}/>
        <Meta label="Kunde" value={text(detailRow.customer_name??detailRow.customer_id)}/>
        <Meta label="Mitarbeiter" value={text(detailRow.employee_name??detailRow.employee_id)}/>
        {detailRow.metric!==null&&detailRow.metric!==undefined&&<Meta label="Kennzahl" value={`${formatNumber(Number(detailRow.metric))} ${detailRow.metric_label??''}`.trim()}/>}
      </div>
      <h4>Weitere Angaben</h4>
      <div className="ops-meta-list">
        {Object.entries(detailRow.details??{}).map(([key,value])=>{
          const field=detailFeld(key,value);
          return <Meta key={key} label={field.label} value={field.value}/>;
        })}
      </div>
    </Modal>}
  </div>;
}

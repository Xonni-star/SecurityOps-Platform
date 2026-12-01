import type {Chart,ChartDatum,FilterState,DashboardKpi} from './types';
import type {ReportingViewMode} from './intelligence-types';

export const initialFilters:FilterState={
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

const drilldownStateKeys:Record<keyof FilterState,string[]>={
  from:['from','von'],to:['to','bis'],view:['view','betrachtung'],as_of:['as_of','stichtag'],
  tag:['tag'],woche:['woche'],site_id:['site_id','objekt'],customer_id:['customer_id','kunde'],
  employee_id:['employee_id','mitarbeiter'],status:['status'],status_zusatz:['status_zusatz','status2'],
  q:['q','suche'],kategorie:['kategorie','category'],merkmal:['merkmal','flag'],
  merkmal_zusatz:['merkmal_zusatz','flag2'],ohne_objekt:['ohne_objekt','without_site'],
  sort:['sort','sortierung'],order:['order','richtung'],page:['page','seite'],page_size:['page_size','groesse'],
};

function first(params:URLSearchParams,...keys:string[]):string{
  for(const key of keys){
    const value=params.get(key);
    if(value!==null)return value;
  }
  return '';
}

export function readFilterState(params:URLSearchParams):FilterState{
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
export function readUrlState():{filters:FilterState;selected:string}{
  if(typeof window==='undefined')return {filters:initialFilters,selected:''};
  const params=new URLSearchParams(window.location.search);
  return {filters:readFilterState(params),selected:first(params,'modul','module')};
}

/** Die Intelligence-Ansicht ist ein In-Page-Deep-Link, keine neue Route.
 *  Unbekannte Werte bleiben bewusst beim klassischen Reporting-Zentrum. */
export function readReportingView(params:URLSearchParams):ReportingViewMode{
  return params.get('ansicht')==='intelligence'?'intelligence':'center';
}

/** Baut die URL für den Ansichtswechsel, ohne Filter oder fremde Parameter
 *  zu verlieren. Das eigentliche Schreiben bleibt im Seiten-Orchestrator. */
export function reportingViewUrl(params:URLSearchParams,mode:ReportingViewMode):string{
  const next=new URLSearchParams(params);
  if(mode==='intelligence')next.set('ansicht','intelligence');
  else next.delete('ansicht');
  const query=next.toString();
  return `${window.location.pathname}${query?`?${query}`:''}${window.location.hash}`;
}

/** KPI-Drilldowns überschreiben nur tatsächlich übermittelte Filter. */
export function mergeFilterState(base:FilterState,params:URLSearchParams):FilterState{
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
  const next:FilterState={...base,page:1};
  for(const stateKey of present){
    Object.assign(next,{[stateKey]:parsed[stateKey]});
  }
  next.page=1;
  return next;
}

export function mergeKpiDrilldown(base:FilterState,drilldown:string):FilterState{
  const params=new URLSearchParams(drilldown.split('?')[1]??'');
  return mergeFilterState(base,params);
}

/** Fachregeln der Filtersteuerung an einer zentralen Stelle. */
export function applyFilterPatch(current:FilterState,patch:Partial<FilterState>):FilterState{
  const next:FilterState={...current,...patch};
  if(next.view==='stichtag'){next.tag='';next.woche='';}
  if(patch.site_id&&patch.ohne_objekt!==true)next.ohne_objekt=false;
  if(patch.ohne_objekt===true)next.site_id='';
  return next;
}

/** Gibt für jeden Diagrammtyp den identischen Filterkontext wie die Detailansicht. */
export function applyChartDrilldown(applied:FilterState,chart:Chart,item:ChartDatum):FilterState|null{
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
    default:return null;
  }
  return next;
}

export function syncUrl(filters:FilterState,selected:string,mode:'push'|'replace'){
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

export function queryString(filters:FilterState,extra:Record<string,string>={}){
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

export type {DashboardKpi};

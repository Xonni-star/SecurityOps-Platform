import {FormEvent,useCallback,useEffect,useState} from 'react';
import {api,hasPermission} from '../lib/api';
import {formatDateTime,formatNumber} from '../lib/format';
import {statusLabel} from '../lib/status';
import {commonText} from '../lib/text';
import {errorText,text} from '../lib/operations';
import {
  Badge,EmptyState,ErrorState,LoadingSkeleton,Modal,Meta,Pagination,ResponsiveTable,Section,
  type TableColumn,
} from '../components/operative/Common';

type ReportingModule={
  key:string;slug:string;title:string;description:string;source:string;filters:string[];time_field?:string;
};
type OverviewModule=ReportingModule&{total:number};
type FilterResponse={
  from:string;to:string;site_id:string|null;customer_id:string|null;employee_id:string|null;
  q:string|null;status:string|null;sort:FilterState['sort'];order:FilterState['order'];page:number;page_size:number;
};
type Overview={
  generated_at:string;timezone:string;filters:FilterResponse;
  scope:'site'|'tenant';site_count?:number;modules:OverviewModule[];
};
type FilterState={
  from:string;to:string;site_id:string;customer_id:string;employee_id:string;status:string;
  q:string;sort:'occurred_at'|'label'|'status';order:'asc'|'desc';page:number;page_size:number;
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
  value:number;previous_value:number;delta:number;delta_percent:number|null;
  trend:'up'|'down'|'flat';bewertung:'verbesserung'|'verschlechterung'|'unveraendert';
  module:string;module_key:string;module_title:string;drilldown:string;
};
type Dashboard={
  generated_at:string;timezone:string;filters:FilterResponse;
  comparison:FilterResponse&{label:string};scope:'site'|'tenant';site_count?:number;kpis:DashboardKpi[];
};
type Chart={id:string;title:string;definition:string;data:{label:string;value:number}[]};
type Analytics={module:ReportingModule;filters:FilterResponse;time_field:string;charts:Chart[]};

const initialFilters:FilterState={
  from:'',to:'',site_id:'',customer_id:'',employee_id:'',status:'',q:'',
  sort:'occurred_at',order:'desc',page:1,page_size:25,
};

const exportKinds:{kind:string;label:string}[]=[
  {kind:'employees',label:'Mitarbeiter'},
  {kind:'sites',label:'Objekte'},
  {kind:'patrols',label:'Kontrollgänge'},
  {kind:'alarms',label:'Alarme'},
  {kind:'incidents',label:'Einsätze'},
  {kind:'work-time',label:'Arbeitszeiten'},
];

/** Deep-Links: Filter und gewähltes Modul sind direkt aufrufbar und teilbar. */
function readUrlState():{filters:FilterState;selected:string}{
  if(typeof window==='undefined')return {filters:initialFilters,selected:''};
  const params=new URLSearchParams(window.location.search);
  const sort=String(params.get('sortierung')??'occurred_at');
  const order=String(params.get('richtung')??'desc');
  const size=Number(params.get('groesse')??25);
  return {
    filters:{
      from:params.get('von')??'',to:params.get('bis')??'',
      site_id:params.get('objekt')??'',customer_id:params.get('kunde')??'',
      employee_id:params.get('mitarbeiter')??'',status:params.get('status')??'',
      q:params.get('suche')??'',
      sort:sort==='label'||sort==='status'?sort:'occurred_at',
      order:order==='asc'?'asc':'desc',
      page:Math.max(1,Number(params.get('seite')??1)||1),
      page_size:[25,50,100,250,500].includes(size)?size:25,
    },
    selected:params.get('modul')??'',
  };
}

function syncUrl(filters:FilterState,selected:string){
  if(typeof window==='undefined'||typeof window.history?.replaceState!=='function')return;
  const params=new URLSearchParams();
  const values:Record<string,string|number>={
    von:filters.from,bis:filters.to,objekt:filters.site_id,kunde:filters.customer_id,
    mitarbeiter:filters.employee_id,status:filters.status,suche:filters.q,modul:selected,
    sortierung:filters.sort,richtung:filters.order,seite:filters.page,groesse:filters.page_size,
  };
  for(const [key,value] of Object.entries(values))if(value!=='')params.set(key,String(value));
  // page=1 und page_size=25 sind die Defaults und werden bewusst weggelassen.
  if(filters.page===1)params.delete('seite');
  if(filters.page_size===25)params.delete('groesse');
  const query=params.toString();
  window.history.replaceState(null,'',`${window.location.pathname}${query?`?${query}`:''}${window.location.hash}`);
}

function queryString(filters:FilterState,extra:Record<string,string>={}){
  const params=new URLSearchParams();
  for(const [key,value] of Object.entries(filters)){
    if(value!==''&&value!==null&&value!==undefined)params.set(key,String(value));
  }
  for(const [key,value] of Object.entries(extra))if(value)params.set(key,value);
  const query=params.toString();
  return query?`?${query}`:'';
}

function statusTone(value:string):'good'|'critical'|'warning'|'info'|'neutral'{
  const key=value.toLowerCase();
  if(['approved','valid','gueltig','resolved','completed','done','active','available','closed'].includes(key))return 'good';
  if(['expired','abgelaufen','revoked','ueberfaellig','invalid','lost','cancelled','rejected'].includes(key))return 'critical';
  if(['pending_approval','bald faellig','in_progress','escalated','open','issued','initiated','en_route','on_site','acknowledged'].includes(key))return 'warning';
  if(['archived','draft','unbesetzt','mehrfach besetzt'].includes(key))return 'info';
  return 'neutral';
}

function detailValue(value:unknown){
  if(value===null||value===undefined||value==='')return text(value);
  if(typeof value==='object')return JSON.stringify(value);
  return text(value);
}

function deltaLabel(kpi:DashboardKpi){
  const sign=kpi.delta>0?'+':'';
  const percent=kpi.delta_percent===null?'':` (${kpi.delta_percent > 0 ? '+' : ''}${formatNumber(kpi.delta_percent)} %)`;
  return `${sign}${formatNumber(kpi.delta)}${percent} zur Vorperiode`;
}

function bewertungLabel(value:DashboardKpi['bewertung']){
  if(value==='verbesserung')return 'Verbesserung';
  if(value==='verschlechterung')return 'Verschlechterung';
  return 'Unverändert';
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

  useEffect(()=>{syncUrl(applied,selected);},[applied,selected]);

  useEffect(()=>{
    if(!canRead)return;
    let active=true;
    setOverviewLoading(true);setDashboardLoading(true);setError('');
    void Promise.all([
      api<Overview>(`/reports/center/overview${queryString(applied)}`),
      api<Dashboard>(`/reports/center/dashboard${queryString(applied)}`),
    ]).then(([overviewValue,dashboardValue])=>{
      if(!active)return;
      if(!overviewValue)throw new Error('Die Modulübersicht konnte nicht geladen werden.');
      setOverview(overviewValue);
      setSelected(current=>current||overviewValue.modules[0]?.slug||'');
      setDashboard(dashboardValue&&Array.isArray(dashboardValue.kpis)?dashboardValue:null);
    }).catch(cause=>{if(active)setError(errorText(cause));})
      .finally(()=>{if(active){setOverviewLoading(false);setDashboardLoading(false);}});
    return ()=>{active=false;};
  },[canRead,applied]);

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
    if(!canRead||!selected)return;
    let active=true;
    setDetailLoading(true);setAnalyticsLoading(true);setDetailError('');
    void Promise.all([
      api<ModuleDetail>(`/reports/center/modules/${selected}${queryString(applied)}`),
      api<Analytics>(`/reports/center/analytics${queryString(applied,{module:selected})}`),
    ]).then(([detailValue,analyticsValue])=>{
      if(!active)return;
      if(!detailValue)throw new Error('Die Modulauswertung konnte nicht geladen werden.');
      setDetail(detailValue);
      setAnalytics(analyticsValue&&Array.isArray(analyticsValue.charts)?analyticsValue:null);
    }).catch(cause=>{if(active)setDetailError(errorText(cause));})
      .finally(()=>{if(active){setDetailLoading(false);setAnalyticsLoading(false);}});
    return ()=>{active=false;};
  },[canRead,applied,selected]);

  const reload=useCallback(()=>{setApplied(current=>({...current}));},[]);

  function submit(event:FormEvent){
    event.preventDefault();
    setApplied({...draft,page:1});
  }

  function reset(){
    setDraft(initialFilters);setApplied(initialFilters);setSelected('');
    setOverview(null);setDashboard(null);setDetail(null);setAnalytics(null);
  }

  function changePage(page:number){
    setDraft(current=>({...current,page}));
    setApplied(current=>({...current,page}));
  }

  function drilldown(kpi:DashboardKpi){
    const params=new URLSearchParams(kpi.drilldown.split('?')[1]??'');
    const next:FilterState={
      ...applied,
      from:params.get('from')??applied.from,
      to:params.get('to')??applied.to,
      status:params.get('status')??'',
      page:1,
    };
    setDraft(next);setApplied(next);setSelected(kpi.module);
    if(typeof document.getElementById('reporting-detail')?.scrollIntoView==='function'){
      document.getElementById('reporting-detail')?.scrollIntoView({behavior:'smooth',block:'start'});
    }
  }

  function drilldownChart(chart:Chart,label:string){
    if(!analytics)return;
    const next:FilterState={...applied,status:chart.id==='status'?label:'',page:1};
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
    {key:'status',label:'Status',render:row=><Badge tone={statusTone(row.status)}>{statusLabel(row.status)}</Badge>},
    {key:'site_name',label:'Objekt',render:row=>text(row.site_name??row.site_id)},
    {key:'customer_name',label:'Kunde',render:row=>text(row.customer_name??row.customer_id)},
    {key:'employee_name',label:'Mitarbeiter',render:row=>text(row.employee_name??row.employee_id)},
    {key:'metric',label:'Kennzahl',render:row=>row.metric===null||row.metric===undefined?'–':`${formatNumber(Number(row.metric))} ${row.metric_label??''}`.trim()},
    {key:'details',label:'Details',render:row=><button type="button" className="ops-secondary" onClick={()=>setDetailRow(row)}>Ansehen</button>},
  ];

  const maxChartValue=Math.max(1,...(analytics?.charts.flatMap(chart=>chart.data.map(item=>item.value))??[]));
  function dashboardErrorFallback(){
    return <EmptyState>Das Management-Dashboard konnte nicht geladen werden.</EmptyState>;
  }

  return <div className="ops-page">
    <section>
      <h1>Reporting-Zentrum</h1>
      <p>Alle Auswertungen werden live aus den vorhandenen Fachdaten des Mandanten abgeleitet. Es gibt keine zweite Datenbank, keine zwischengespeicherten Kennzahlen und keine Beispieldaten.</p>
      {error&&<ErrorState message={error} onRetry={reload}/>}
    </section>

    <Section id="reporting-dashboard" title="Management-Dashboard" description="18 definierte Kennzahlen mit Vorperiodenvergleich. Ein Klick öffnet die zugehörigen Datensätze im gewählten Zeitraum.">
      {dashboardLoading&&!dashboard?<LoadingSkeleton rows={4}/>:dashboard?
        <>
          <p className="ops-generated">
            Zeitraum: {dashboard.filters.from} bis {dashboard.filters.to} · Vergleich: {dashboard.comparison.from} bis {dashboard.comparison.to} · Stand: {formatDateTime(dashboard.generated_at)}
          </p>
          <div className="ops-kpis ops-kpis-dashboard">
            {dashboard.kpis.map(kpi=><button type="button" key={kpi.id} className={`ops-kpi ops-kpi-button ops-kpi-${kpi.bewertung}`}
              aria-label={`${kpi.label}: ${formatNumber(kpi.value)} ${kpi.unit??''}. ${deltaLabel(kpi)}. Im Modul ${kpi.module_title} anzeigen.`}
              onClick={()=>drilldown(kpi)}>
              <span>{kpi.label}</span>
              <strong>{formatNumber(kpi.value)} <small>{kpi.unit}</small></strong>
              <small>{deltaLabel(kpi)}</small>
              <small className="ops-kpi-trend">{bewertungLabel(kpi.bewertung)} · Modul {kpi.module_key}</small>
              <small className="ops-definition">{kpi.definition}</small>
            </button>)}
          </div>
        </>:dashboardErrorFallback()}
    </Section>

    <Section id="reporting-filter" title="Zentraler Filter" description="Kalendertage und Zeiten werden in Europe/Berlin ausgewertet. Der Statusfilter wirkt auf alle Module.">
      <form className="ops-filters" onSubmit={submit}>
        <label>Von
          <input type="date" value={draft.from} onChange={event=>setDraft({...draft,from:event.target.value})}/>
        </label>
        <label>Bis
          <input type="date" value={draft.to} onChange={event=>setDraft({...draft,to:event.target.value})}/>
        </label>
        <label>Objekt
          <select value={draft.site_id} onChange={event=>setDraft({...draft,site_id:event.target.value})}>
            <option value="">Alle Objekte</option>
            {sites.map(site=><option key={site.id} value={site.id}>{site.name}</option>)}
          </select>
        </label>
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
          <input type="search" value={draft.status} maxLength={80} placeholder="z. B. open, approved" onChange={event=>setDraft({...draft,status:event.target.value})}/>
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
        Zeitraum: {overview.filters.from} bis {overview.filters.to} · Scope: {overview.scope==='site'?`Objektbereich (${overview.site_count??0} Objekte)`:'Mandant'} · Stand: {formatDateTime(overview.generated_at)}
      </p>}
    </Section>

    <Section id="reporting-analytics" title="Verteilungen und Verläufe" description="Jeder Balken öffnet die gefilterten Datensätze des jeweiligen Moduls.">
      {analyticsLoading&&!analytics?<LoadingSkeleton rows={3}/>:analytics?
        <div className="ops-chart-grid">
          {analytics.charts.map(chart=><article className="ops-tile" key={chart.id}>
            <h4>{chart.title}</h4>
            <p className="ops-note">{chart.definition}</p>
            {chart.data.length?<div className="ops-chart" role="img" aria-label={`${chart.title}: ${chart.data.map(item=>`${item.label} ${item.value}`).join(', ')}`}>
              {chart.data.slice(0,12).map(item=><button type="button" className="ops-chart-row" key={item.label}
                onClick={()=>drilldownChart(chart,item.label)}
                aria-label={`${item.label}: ${item.value} Datensätze im Modul ${analytics.module.title} anzeigen`}>
                <span className="ops-chart-label">{item.label}</span>
                <span className="ops-chart-track"><span className="ops-chart-bar" style={{width:`${Math.max(2,item.value/maxChartValue*100)}%`}}/></span>
                <strong>{formatNumber(item.value)}</strong>
              </button>)}
            </div>:<EmptyState>{commonText.noData}</EmptyState>}
          </article>)}
        </div>:<EmptyState>Für dieses Modul sind keine Verteilungen verfügbar.</EmptyState>}
    </Section>

    <Section id="reporting-modules" title="Module A–M" description="Kennzahlen stammen aus den Fachtabellen der jeweiligen Betriebsdomäne. Das genannte Zeitfeld steuert den Zeitraumfilter.">
      {overviewLoading&&!overview?<LoadingSkeleton rows={4}/>:overview?
        <div className="ops-grid">
          {overview.modules.map(module=><article className="ops-tile" key={module.slug}>
            <h4><Badge tone="info">{module.key}</Badge> {module.title}</h4>
            <p className="ops-note">{module.description}</p>
            <p className="ops-note">Zeitfeld: {module.time_field??'Ereigniszeitpunkt'}</p>
            <div className="ops-kpis"><div className="ops-kpi">
              <strong>{formatNumber(module.total)}</strong><span>Datensätze im Filter</span>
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
      {detailError&&<ErrorState message={detailError} onRetry={()=>setApplied(current=>({...current}))}/>}
      {detailLoading&&!detail?<LoadingSkeleton rows={5}/>:detail?
        <>
          <ResponsiveTable columns={columns} rows={detail.rows} rowKey={row=>row.id}
            caption={`Gefilterte Datensätze aus ${detail.module.source}`}
            empty="Für diesen Filter und dieses Modul wurden keine Datensätze gefunden."/>
          <Pagination page={detail.page} pages={detail.page_count} total={detail.total} onChange={changePage} label="Datensätze"/>
          <p className="ops-note">Exporte sind auf 5.000 Zeilen begrenzt; eine Kürzung wird im Download und im Auditprotokoll ausgewiesen.</p>
        </>:detailError?'':<EmptyState>{commonText.noData}</EmptyState>}
    </Section>}

    <Section id="reporting-legacy-exports" title="Weitere Standardexporte" description="Bestehende Mitarbeiter-, Objekt-, Kontrollgang-, Alarm-, Vorfalls- und Arbeitszeitberichte bleiben unverändert verfügbar.">
      <ul>{exportKinds.map(({kind,label})=><li key={kind}>
        {label}: {' '}
        <a href={`/api/v1/reports/${kind}?format=csv`} target="_blank" rel="noreferrer">CSV-Datei</a>
        {' · '}<a href={`/api/v1/reports/${kind}?format=pdf`} target="_blank" rel="noreferrer">PDF-Datei</a>
      </li>)}</ul>
    </Section>

    {detailRow&&<Modal title="Berichtsdetails" subtitle={detailRow.label} onClose={()=>setDetailRow(null)}>
      <div className="ops-meta-list">
        <Meta label="Zeitpunkt" value={formatDateTime(detailRow.occurred_at)}/>
        <Meta label="Status" value={statusLabel(detailRow.status)}/>
        <Meta label="Objekt" value={text(detailRow.site_name??detailRow.site_id)}/>
        <Meta label="Kunde" value={text(detailRow.customer_name??detailRow.customer_id)}/>
        <Meta label="Mitarbeiter" value={text(detailRow.employee_name??detailRow.employee_id)}/>
        {detailRow.metric!==null&&detailRow.metric!==undefined&&<Meta label="Kennzahl" value={`${formatNumber(Number(detailRow.metric))} ${detailRow.metric_label??''}`.trim()}/>}
      </div>
      <h4>Weitere Angaben</h4>
      <div className="ops-meta-list">
        {Object.entries(detailRow.details??{}).map(([key,value])=><Meta key={key} label={key} value={detailValue(value)}/>)}
      </div>
    </Modal>}
  </div>;
}

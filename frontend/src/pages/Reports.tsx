import {FormEvent,useCallback,useEffect,useRef,useState} from 'react';
import {api,hasPermission} from '../lib/api';
import {commonText} from '../lib/text';
import {errorText} from '../lib/operations';
import {ErrorState} from '../components/operative/Common';
import {
  applyChartDrilldown,applyFilterPatch,initialFilters,mergeKpiDrilldown,queryString,readUrlState,syncUrl,
} from '../components/reporting/state';
import {
  ReportingCharts,ReportingDashboard,ReportingDataTable,ReportingDetailModal,ReportingFilters,
  ReportingLegacyExports,ReportingModules,
} from '../components/reporting/parts';
import type {
  Analytics,Dashboard,DashboardKpi,ExportFormat,FilterState,ModuleDetail,Option,Overview,ReportingRow,
} from '../components/reporting/types';

/** KPI-Drilldowns springen in die Detailansicht, ohne den Filterkontext zu ändern. */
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

  function changeFilter(patch:Partial<FilterState>){
    setDraft(current=>applyFilterPatch(current,patch));
  }

  function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const next=applyFilterPatch(draft,{});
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
    const next=mergeKpiDrilldown(applied,kpi.drilldown);
    setDraft(next);setApplied(next);setSelected(kpi.module);
    window.requestAnimationFrame?.(fokussiereDetail);
  }

  function drilldownChart(chart:Parameters<typeof applyChartDrilldown>[1],item:Parameters<typeof applyChartDrilldown>[2]){
    if(!analytics)return;
    const next=applyChartDrilldown(applied,chart,item);
    if(!next)return;
    setDraft(next);setApplied(next);setSelected(analytics.module.slug);
  }

  function openExport(format:ExportFormat){
    if(!selected)return;
    const query=queryString(applied,{module:selected,format});
    window.open(`/api/v1/reports/center/export${query}`,'_blank','noopener,noreferrer');
  }

  if(!canRead)return <div className="ops-page"><section><h1>Reporting-Zentrum</h1><p>{commonText.noPermission}</p></section></div>;

  return <div className="ops-page">
    <section>
      <h1>Reporting-Zentrum</h1>
      <p>Alle Auswertungen werden live aus den vorhandenen Fachdaten des Mandanten abgeleitet. Es gibt keine zweite Datenbank, keine zwischengespeicherten Kennzahlen und keine Beispieldaten.</p>
      {error&&<ErrorState message={error} onRetry={reload}/>}
    </section>

    <ReportingDashboard dashboard={dashboard} loading={dashboardLoading} onDrilldown={drilldown}/>

    <ReportingFilters draft={draft} sites={sites} customers={customers} employees={employees}
      overview={overview} onChange={changeFilter} onSubmit={submit} onReset={reset}/>

    <ReportingCharts analytics={analytics} loading={analyticsLoading} onDrilldown={drilldownChart}/>

    <ReportingModules overview={overview} loading={overviewLoading} selected={selected} onSelect={setSelected}/>

    {selected&&<ReportingDataTable detail={detail} loading={detailLoading} error={detailError}
      onRetry={reload} onPageChange={changePage} onOpenRow={setDetailRow} onExport={openExport}/>}

    <ReportingLegacyExports/>

    {detailRow&&<ReportingDetailModal row={detailRow} onClose={()=>setDetailRow(null)}/>}
  </div>;
}

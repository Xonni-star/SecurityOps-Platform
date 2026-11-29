import {FormEvent,useCallback,useEffect,useRef,useState} from 'react';
import {api,hasPermission} from '../lib/api';
import {commonText} from '../lib/text';
import {errorText} from '../lib/operations';
import {ErrorState,Section} from '../components/operative/Common';
import {
  applyChartDrilldown,applyFilterPatch,initialFilters,mergeFilterState,mergeKpiDrilldown,queryString,
  readReportingView,readUrlState,reportingViewUrl,syncUrl,
} from '../components/reporting/state';
import {
  ReportingCharts,ReportingDashboard,ReportingDataTable,ReportingDetailModal,ReportingFilters,
  ReportingLegacyExports,ReportingModules,
} from '../components/reporting/parts';
import {
  AmpelPanel,AnomaliesPanel,BenchmarkPanel,DocumentsPanel,IntelligenceControls,IntelligenceNav,
  JobsPanel,MeasureDialog,MeasuresPanel,QualityPanel,SchedulesPanel,ThresholdsPanel,TrendPanel,
} from '../components/reporting/intelligence-parts';
import type {
  Analytics,Dashboard,DashboardKpi,ExportFormat,FilterState,ModuleDetail,Option,Overview,ReportingRow,
} from '../components/reporting/types';
import type {
  AmpelItem,Anomaly,BenchmarkResponse,IntelligenceModule,IntelligenceModulesResponse,
  IntelligencePage,JobRun,ManagementAmpel,Measure,MeasureDraft,QualityFinding,ReportingViewMode,
  Schedule,ScheduleDraft,ScheduleRun,Threshold,ThresholdDraft,ThresholdsResponse,TrendResponse,
} from '../components/reporting/intelligence-types';

function currentView():ReportingViewMode{
  if(typeof window==='undefined')return 'center';
  return readReportingView(new URLSearchParams(window.location.search));
}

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

const thresholdEmpty:ThresholdDraft={
  kpi_id:'',mode:'absolute',operator:'gt',threshold:'1',severity:'warning',enabled:true,
};
const scheduleEmpty:ScheduleDraft={
  id:'',name:'',modules:[],frequency:'daily',hour:'8',minute:'0',weekday:'',day_of_month:'',
  timezone:'Europe/Berlin',site_id:'',recipient_user_ids:[],enabled:true,
};
const measureEmpty:MeasureDraft={title:'',description:'',module:'objekt',priority:'high',due_at:'',site_id:''};
type MeasureSource={type:'reporting_anomaly'|'reporting_quality';id:string;label:string;site_id:string|null;
  severity:string;module:string};

export function Reports(){
  const canRead=hasPermission('reports:read');
  const canIntelRead=canRead&&hasPermission('reporting_intelligence:read');
  const canIntelWrite=canIntelRead&&hasPermission('reporting_intelligence:write');
  const initial=readUrlState();
  const [draft,setDraft]=useState<FilterState>(initial.filters);
  const [applied,setApplied]=useState<FilterState>(initial.filters);
  const [selected,setSelected]=useState(initial.selected);
  const [view,setView]=useState<ReportingViewMode>(currentView);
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

  const [intelModules,setIntelModules]=useState<IntelligenceModulesResponse|null>(null);
  const [ampel,setAmpel]=useState<ManagementAmpel|null>(null);
  const [thresholds,setThresholds]=useState<ThresholdsResponse|null>(null);
  const [anomalies,setAnomalies]=useState<IntelligencePage<Anomaly>|null>(null);
  const [quality,setQuality]=useState<IntelligencePage<QualityFinding>|null>(null);
  const [measures,setMeasures]=useState<IntelligencePage<Measure>|null>(null);
  const [schedules,setSchedules]=useState<Schedule[]>([]);
  const [scheduleRuns,setScheduleRuns]=useState<ScheduleRun[]>([]);
  const [jobs,setJobs]=useState<JobRun[]>([]);
  const [trend,setTrend]=useState<TrendResponse|null>(null);
  const [benchmark,setBenchmark]=useState<BenchmarkResponse|null>(null);
  const [benchmarkDimension,setBenchmarkDimension]=useState<'site'|'customer'>('site');
  const [intelLoading,setIntelLoading]=useState(canIntelRead&&currentView()==='intelligence');
  const [chartLoading,setChartLoading]=useState(canIntelRead&&currentView()==='intelligence');
  const [intelError,setIntelError]=useState('');
  const [chartError,setChartError]=useState('');
  const [actionError,setActionError]=useState('');
  const [actionMessage,setActionMessage]=useState('');
  const [intelReloadKey,setIntelReloadKey]=useState(0);
  const [anomalyPage,setAnomalyPage]=useState(1);
  const [qualityPage,setQualityPage]=useState(1);
  const [measurePage,setMeasurePage]=useState(1);
  const [thresholdDraft,setThresholdDraft]=useState<ThresholdDraft>(thresholdEmpty);
  const [scheduleDraft,setScheduleDraft]=useState<ScheduleDraft>(scheduleEmpty);
  const [measureSource,setMeasureSource]=useState<MeasureSource|null>(null);
  const [measureDraft,setMeasureDraft]=useState<MeasureDraft>(measureEmpty);
  const [busy,setBusy]=useState<Record<string,boolean>>({});

  const reload=useCallback(()=>{setReloadKey(current=>current+1);},[]);
  const reloadIntel=useCallback(()=>{setIntelReloadKey(current=>current+1);},[]);
  const isBusy=(key:string)=>busy[key]===true;
  const withBusy=async(key:string,work:()=>Promise<void>)=>{
    setBusy(current=>({...current,[key]:true}));
    try{await work();}finally{setBusy(current=>({...current,[key]:false}));}
  };

  useEffect(()=>{
    const handler=()=>{
      popstateSync.current=true;
      const next=readUrlState();
      setDraft(next.filters);setApplied(next.filters);setSelected(next.selected);setView(currentView());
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
    if(!canRead||view!=='center')return;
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
  },[canRead,view,applied,reloadKey]);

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
    if(!canRead||view!=='center'||!selected||!overview)return;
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
  },[canRead,view,applied,selected,overview,reloadKey]);

  useEffect(()=>{
    if(!canIntelRead||view!=='intelligence')return;
    let active=true;
    setIntelLoading(true);setIntelError('');
    const pageQuery=(page:number)=>`?page=${page}&page_size=25`;
    void Promise.all([
      api<IntelligenceModulesResponse>('/reports/intelligence/modules'),
      api<ManagementAmpel>(`/reports/intelligence/management${queryString(applied)}`),
      api<ThresholdsResponse>('/reports/intelligence/thresholds'),
      api<IntelligencePage<Anomaly>>(`/reports/intelligence/anomalies${pageQuery(anomalyPage)}`),
      api<IntelligencePage<QualityFinding>>(`/reports/intelligence/quality${pageQuery(qualityPage)}`),
      api<IntelligencePage<Measure>>(`/reports/intelligence/measures${pageQuery(measurePage)}`),
      api<{schedules:Schedule[]}>('/reports/intelligence/schedules'),
      api<{jobs:JobRun[]}>('/reports/intelligence/jobs?limit=100'),
    ]).then(async ([modulesValue,ampelValue,thresholdsValue,anomaliesValue,qualityValue,
      measuresValue,schedulesValue,jobsValue])=>{
      if(!active)return;
      setIntelModules(modulesValue&&Array.isArray(modulesValue.modules)?modulesValue:null);
      setAmpel(ampelValue&&Array.isArray(ampelValue.items)?ampelValue:null);
      setThresholds(thresholdsValue&&Array.isArray(thresholdsValue.thresholds)?thresholdsValue:null);
      setAnomalies(anomaliesValue&&Array.isArray(anomaliesValue.rows)?anomaliesValue:null);
      setQuality(qualityValue&&Array.isArray(qualityValue.rows)?qualityValue:null);
      setMeasures(measuresValue&&Array.isArray(measuresValue.rows)?measuresValue:null);
      setSchedules(Array.isArray(schedulesValue?.schedules)?schedulesValue.schedules:[]);
      setJobs(Array.isArray(jobsValue?.jobs)?jobsValue.jobs:[]);
      const firstKpi=thresholdsValue?.available_kpis?.[0]?.id??'';
      setThresholdDraft(current=>current.kpi_id||!firstKpi?current:{...current,kpi_id:firstKpi});
      const available=(modulesValue?.modules??[]).map(module=>module.slug);
      if(available.length&&(!selectedRef.current||!available.includes(selectedRef.current))){
        popstateSync.current=true;
        setSelected(available[0]);
      }
      const runLists=await Promise.all((schedulesValue?.schedules??[]).map(schedule=>
        api<{runs:ScheduleRun[]}>(`/reports/intelligence/schedules/${encodeURIComponent(String(schedule.id))}/runs?limit=100`)
          .then(value=>Array.isArray(value?.runs)?value.runs:[]).catch(()=>[])));
      if(active)setScheduleRuns(runLists.flat());
    }).catch(cause=>{if(active)setIntelError(errorText(cause));})
      .finally(()=>{if(active)setIntelLoading(false);});
    return ()=>{active=false;};
  },[canIntelRead,view,applied,anomalyPage,qualityPage,measurePage,intelReloadKey]);

  useEffect(()=>{
    if(!canIntelRead||view!=='intelligence'||!selected)return;
    let active=true;
    setChartLoading(true);setChartError('');
    void Promise.all([
      api<TrendResponse>(`/reports/intelligence/trends${queryString(applied,{module:selected})}`),
      api<BenchmarkResponse>(`/reports/intelligence/benchmark${queryString(applied,{module:selected,dimension:benchmarkDimension})}`),
    ]).then(([trendValue,benchmarkValue])=>{
      if(!active)return;
      setTrend(trendValue&&Array.isArray(trendValue.series)?trendValue:null);
      setBenchmark(benchmarkValue&&Array.isArray(benchmarkValue.rows)?benchmarkValue:null);
    }).catch(cause=>{if(active){setChartError(errorText(cause));setTrend(null);setBenchmark(null);}})
      .finally(()=>{if(active)setChartLoading(false);});
    return ()=>{active=false;};
  },[canIntelRead,view,applied,selected,benchmarkDimension]);

  function changeView(next:ReportingViewMode){
    if(typeof window==='undefined')return;
    window.history.pushState(null,'',reportingViewUrl(new URLSearchParams(window.location.search),next));
    setView(next);
    setActionError('');setActionMessage('');
  }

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

  function openAmpelKpi(item:AmpelItem){
    const next=mergeKpiDrilldown(applied,item.drilldown);
    popstateSync.current=true;
    setDraft(next);setApplied(next);setSelected(item.module);
    changeView('center');
    window.requestAnimationFrame?.(fokussiereDetail);
  }

  function openBenchmarkRow(row:BenchmarkResponse['rows'][number]){
    const params=new URLSearchParams(row.drilldown.split('?')[1]??'');
    const next=mergeFilterState(applied,params);
    popstateSync.current=true;
    setDraft(next);setApplied(next);setSelected(benchmark?.module??selected);
    changeView('center');
    window.requestAnimationFrame?.(fokussiereDetail);
  }

  async function saveThreshold(){
    if(!thresholdDraft.kpi_id||!Number.isFinite(Number(thresholdDraft.threshold)))return;
    await withBusy('threshold',async()=>{
      try{
        await api('/reports/intelligence/thresholds',{method:'POST',body:JSON.stringify({
          kpi_id:thresholdDraft.kpi_id,mode:thresholdDraft.mode,operator:thresholdDraft.operator,
          threshold:Number(thresholdDraft.threshold),severity:thresholdDraft.severity,enabled:thresholdDraft.enabled,
        })});
        setActionError('');setActionMessage('Schwellenwert wurde gespeichert und gilt für den gesamten Mandanten.');
        reloadIntel();
      }catch(cause){setActionError(errorText(cause));}
    });
  }

  async function toggleThreshold(threshold:Threshold){
    await withBusy(`threshold-${threshold.id}`,async()=>{
      try{
        await api(`/reports/intelligence/thresholds/${encodeURIComponent(threshold.id)}`,{
          method:'PATCH',body:JSON.stringify({enabled:!threshold.enabled}),
        });
        setActionError('');setActionMessage('Schwellenwert wurde aktualisiert.');
        reloadIntel();
      }catch(cause){setActionError(errorText(cause));}
    });
  }

  async function detectAnomalies(){
    await withBusy('detect',async()=>{
      try{
        const result=await api<{detected:number}>(
          `/reports/intelligence/anomalies/detect${queryString(applied)}`,{method:'POST',body:'{}'});
        setActionError('');setActionMessage(`${result?.detected??0} Auffälligkeit(en) wurden aus echten Kennzahlen erkannt.`);
        reloadIntel();
      }catch(cause){setActionError(errorText(cause));}
    });
  }

  async function changeAnomalyStatus(row:Anomaly,status:'acknowledged'|'resolved'){
    await withBusy(`anomaly-${row.id}`,async()=>{
      try{
        await api(`/reports/intelligence/anomalies/${encodeURIComponent(String(row.id))}`,{
          method:'PATCH',body:JSON.stringify({status}),
        });
        setActionError('');setActionMessage('Der Status der Auffälligkeit wurde gespeichert.');
        reloadIntel();
      }catch(cause){setActionError(errorText(cause));}
    });
  }

  async function scanQuality(){
    await withBusy('quality-scan',async()=>{
      try{
        const result=await api<{findings:number}>('/reports/intelligence/quality/scan',
          {method:'POST',body:'{}'});
        setActionError('');setActionMessage(`${result?.findings??0} Qualitätsbefund(e) wurden aus den Fachdaten ermittelt.`);
        reloadIntel();
      }catch(cause){setActionError(errorText(cause));}
    });
  }

  async function changeQualityStatus(row:QualityFinding,status:'acknowledged'|'resolved'){
    await withBusy(`quality-${row.id}`,async()=>{
      try{
        await api(`/reports/intelligence/quality/${encodeURIComponent(String(row.id))}`,{
          method:'PATCH',body:JSON.stringify({status}),
        });
        setActionError('');setActionMessage('Der Status des Qualitätsbefunds wurde gespeichert.');
        reloadIntel();
      }catch(cause){setActionError(errorText(cause));}
    });
  }

  function openMeasure(source:MeasureSource){
    setMeasureSource(source);
    setMeasureDraft({...measureEmpty,title:source.label,
      module:['leitstelle','einsatz','schicht','objekt','mitarbeiter','qualifikation','dokument','nfc',
        'schluessel','kunde','system'].includes(source.module)?source.module:'objekt',
      priority:source.severity==='critical'?'critical':source.severity==='warning'?'high':'medium',
      site_id:source.site_id??''});
    setActionError('');setActionMessage('');
  }

  async function saveMeasure(){
    if(!measureSource)return;
    await withBusy('measure',async()=>{
      try{
        await api('/reports/intelligence/measures',{method:'POST',body:JSON.stringify({
          title:measureDraft.title,description:measureDraft.description||undefined,
          module:measureDraft.module,priority:measureDraft.priority,
          due_at:measureDraft.due_at||undefined,site_id:measureDraft.site_id||null,
          source_type:measureSource.type,source_id:measureSource.id,
        })});
        setMeasureSource(null);setActionError('');setActionMessage('Maßnahme wurde aus der geprüften Quelle erstellt.');
        reloadIntel();
      }catch(cause){setActionError(errorText(cause));}
    });
  }

  async function saveSchedule(){
    if(!scheduleDraft.name.trim()||scheduleDraft.modules.length===0)return;
    if(scheduleDraft.frequency==='weekly'&&!scheduleDraft.weekday){
      setActionError('Bitte wählen Sie einen Wochentag für den wöchentlichen Plan.');return;
    }
    if(scheduleDraft.frequency==='monthly'&&!scheduleDraft.day_of_month){
      setActionError('Bitte wählen Sie einen Kalendertag für den monatlichen Plan.');return;
    }
    await withBusy('schedule',async()=>{
      try{
        const body={
          name:scheduleDraft.name,modules:scheduleDraft.modules,format:'pdf',
          frequency:scheduleDraft.frequency,hour:Number(scheduleDraft.hour),minute:Number(scheduleDraft.minute),
          weekday:scheduleDraft.frequency==='weekly'?Number(scheduleDraft.weekday):null,
          day_of_month:scheduleDraft.frequency==='monthly'?Number(scheduleDraft.day_of_month):null,
          timezone:scheduleDraft.timezone,filters:applied,
          recipient_user_ids:scheduleDraft.recipient_user_ids,site_id:scheduleDraft.site_id||null,
          enabled:scheduleDraft.enabled,
        };
        if(scheduleDraft.id){
          await api(`/reports/intelligence/schedules/${encodeURIComponent(scheduleDraft.id)}`,
            {method:'PATCH',body:JSON.stringify(body)});
        }else{
          await api('/reports/intelligence/schedules',{method:'POST',body:JSON.stringify(body)});
        }
        setScheduleDraft(scheduleEmpty);setActionError('');setActionMessage('Berichtsplan wurde gespeichert.');
        reloadIntel();
      }catch(cause){setActionError(errorText(cause));}
    });
  }

  async function deleteSchedule(schedule:Schedule){
    await withBusy(`schedule-delete-${schedule.id}`,async()=>{
      try{
        await api(`/reports/intelligence/schedules/${encodeURIComponent(String(schedule.id))}`,{method:'DELETE'});
        setActionError('');setActionMessage('Berichtsplan wurde gelöscht.');
        if(scheduleDraft.id===String(schedule.id))setScheduleDraft(scheduleEmpty);
        reloadIntel();
      }catch(cause){setActionError(errorText(cause));}
    });
  }

  async function loadRuns(schedule:Schedule){
    await withBusy(`schedule-runs-${schedule.id}`,async()=>{
      try{
        const value=await api<{runs:ScheduleRun[]}>(
          `/reports/intelligence/schedules/${encodeURIComponent(String(schedule.id))}/runs?limit=100`);
        setScheduleRuns(current=>{
          const incoming=Array.isArray(value?.runs)?value.runs:[];
          const byId=new Map([...current,...incoming].map(run=>[String(run.id),run]));
          return [...byId.values()].sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at)));
        });
        setActionError('');setActionMessage('Ausführungshistorie wurde geladen.');
      }catch(cause){setActionError(errorText(cause));}
    });
  }

  async function runScheduleNow(schedule:Schedule){
    await withBusy(`schedule-run-${schedule.id}`,async()=>{
      try{
        const suffix=typeof crypto!=='undefined'&&typeof crypto.randomUUID==='function'
          ?crypto.randomUUID().slice(0,8):String(Date.now());
        await api(`/reports/intelligence/schedules/${encodeURIComponent(String(schedule.id))}/run`,{
          method:'POST',body:JSON.stringify({idempotency_key:`web-${suffix}`}),
        });
        const value=await api<{runs:ScheduleRun[]}>(
          `/reports/intelligence/schedules/${encodeURIComponent(String(schedule.id))}/runs?limit=100`);
        setScheduleRuns(current=>{
          const incoming=Array.isArray(value?.runs)?value.runs:[];
          const byId=new Map([...current,...incoming].map(run=>[String(run.id),run]));
          return [...byId.values()].sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at)));
        });
        setActionError('');setActionMessage('Berichtlauf wurde ausgeführt und protokolliert.');
        reloadIntel();
      }catch(cause){setActionError(errorText(cause));}
    });
  }

  function openDocument(documentId:string){
    window.open(`/dms?bereich=berichte&document=${encodeURIComponent(documentId)}`,'_blank','noopener,noreferrer');
  }

  const intelligenceModules:IntelligenceModule[]=intelModules?.modules??[];
  const moduleTitle=intelligenceModules.find(module=>module.slug===selected)?.title??selected??'dem gewählten Modul';

  if(!canRead)return <div className="ops-page"><section><h1>Reporting-Zentrum</h1><p>{commonText.noPermission}</p></section></div>;

  return <div className="ops-page">
    <section>
      <h1>Reporting-Zentrum</h1>
      <p>Alle Auswertungen werden live aus den vorhandenen Fachdaten des Mandanten abgeleitet. Es gibt keine zweite Datenbank, keine zwischengespeicherten Kennzahlen und keine Beispieldaten.</p>
      {canIntelRead&&<IntelligenceNav mode={view} onChange={changeView}/>}
    </section>

    {actionMessage&&<p role="status" className="ops-success">{actionMessage}</p>}
    {actionError&&<ErrorState message={actionError} onRetry={()=>setActionError('')} label="Meldung schließen"/>}

    {view==='center'?<>
      {error&&<ErrorState message={error} onRetry={reload}/>}
      <ReportingDashboard dashboard={dashboard} loading={dashboardLoading} onDrilldown={drilldown}/>
      <ReportingFilters draft={draft} sites={sites} customers={customers} employees={employees}
        overview={overview} onChange={changeFilter} onSubmit={submit} onReset={reset}/>
      <ReportingCharts analytics={analytics} loading={analyticsLoading} onDrilldown={drilldownChart}/>
      <ReportingModules overview={overview} loading={overviewLoading} selected={selected} onSelect={setSelected}/>
      {selected&&<ReportingDataTable detail={detail} loading={detailLoading} error={detailError}
        onRetry={reload} onPageChange={changePage} onOpenRow={setDetailRow} onExport={openExport}/>}
      <ReportingLegacyExports/>
      {detailRow&&<ReportingDetailModal row={detailRow} onClose={()=>setDetailRow(null)}/>}
    </>:!canIntelRead?<Section level={2} title="Intelligence & Management" description="Für diese Ansicht wird die zusätzliche Berechtigung reporting_intelligence:read benötigt.">
      <p>{commonText.noPermission}</p>
    </Section>:<>
      {intelError&&<ErrorState message={intelError} onRetry={reloadIntel}/>}
      {chartError&&<ErrorState message={chartError} onRetry={()=>{
        setChartError('');setIntelReloadKey(current=>current+1);
      }}/>}
      <IntelligenceControls modules={intelligenceModules} selected={selected} onSelect={setSelected}
        dimension={benchmarkDimension} onDimension={setBenchmarkDimension}/>
      <AmpelPanel data={ampel} loading={intelLoading} error="" onRetry={reloadIntel} onKpi={openAmpelKpi}/>
      <TrendPanel data={trend} loading={chartLoading} error="" onRetry={()=>setIntelReloadKey(current=>current+1)}
        title={moduleTitle}/>
      <BenchmarkPanel data={benchmark} loading={chartLoading} error="" onRetry={()=>setIntelReloadKey(current=>current+1)}
        onDrilldown={openBenchmarkRow}/>
      <ThresholdsPanel data={thresholds} loading={intelLoading} error="" onRetry={reloadIntel}
        draft={thresholdDraft} onChange={patch=>setThresholdDraft(current=>({...current,...patch}))}
        onSubmit={()=>void saveThreshold()} saving={isBusy('threshold')} canWrite={canIntelWrite}
        onToggle={threshold=>void toggleThreshold(threshold)}/>
      <AnomaliesPanel data={anomalies} loading={intelLoading} error="" onRetry={reloadIntel}
        onPage={setAnomalyPage} onStatus={(row,status)=>void changeAnomalyStatus(row,status)}
        onMeasure={row=>openMeasure({type:'reporting_anomaly',id:String(row.id),label:row.title,
          site_id:row.site_id,severity:row.severity,module:row.module})} canWrite={canIntelWrite}
        onDetect={()=>void detectAnomalies()} detecting={isBusy('detect')}/>
      <QualityPanel data={quality} loading={intelLoading} error="" onRetry={reloadIntel}
        onPage={setQualityPage} onScan={()=>void scanQuality()} scanning={isBusy('quality-scan')}
        onStatus={(row,status)=>void changeQualityStatus(row,status)}
        onMeasure={row=>openMeasure({type:'reporting_quality',id:String(row.id),label:row.title,
          site_id:row.site_id,severity:row.severity,module:'objekt'})} canWrite={canIntelWrite}/>
      <MeasuresPanel data={measures} loading={intelLoading} error="" onRetry={reloadIntel} onPage={setMeasurePage}/>
      <SchedulesPanel schedules={schedules} runs={scheduleRuns} loading={intelLoading} error="" onRetry={reloadIntel}
        draft={scheduleDraft} onDraftChange={patch=>setScheduleDraft(current=>({...current,...patch}))}
        onSave={()=>void saveSchedule()} onDelete={schedule=>void deleteSchedule(schedule)}
        onRun={schedule=>void runScheduleNow(schedule)} onRuns={schedule=>void loadRuns(schedule)}
        canWrite={canIntelWrite} modules={intelligenceModules} sites={sites} employees={employees}/>
      <DocumentsPanel runs={scheduleRuns} onOpen={openDocument}/>
      <JobsPanel jobs={jobs} loading={intelLoading} error="" onRetry={reloadIntel}/>
      {measureSource&&<MeasureDialog draft={measureDraft} sources={[{
        id:measureSource.id,label:`${measureSource.type}: ${measureSource.label}`,site_id:measureSource.site_id,
      }]} onChange={patch=>setMeasureDraft(current=>({...current,...patch}))}
        onClose={()=>setMeasureSource(null)} onSubmit={()=>void saveMeasure()} saving={isBusy('measure')}/>}
    </>}
  </div>;
}

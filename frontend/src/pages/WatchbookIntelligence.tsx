import {useEffect,useMemo,useState} from 'react';
import {api,ApiError} from '../lib/api';
import {formatDateTime,formatNumber} from '../lib/format';
import {Badge,EmptyState,ErrorState,LoadingSkeleton,ResponsiveTable,Section,TableColumn} from '../components/operative/Common';

export const INTELLIGENCE_AREAS=[
  {key:'management',label:'Management-Dashboard'},
  {key:'security',label:'Sicherheitslage'},
  {key:'incidents',label:'Vorfallanalyse'},
  {key:'actions',label:'Maßnahmencontrolling'},
  {key:'sites',label:'Objektvergleich'},
  {key:'team',label:'Mitarbeiter-/Teamübersicht'},
  {key:'handovers',label:'Schichtübergabeanalyse'},
  {key:'escalations',label:'Fristen/Eskalationen'},
  {key:'integrity',label:'Integritätsmonitoring'},
  {key:'reports',label:'Berichte/Exporte'},
] as const;
export type IntelligenceArea=typeof INTELLIGENCE_AREAS[number]['key'];
export const isIntelligenceArea=(value:string|null):value is IntelligenceArea=>
  INTELLIGENCE_AREAS.some(area=>area.key===value);
export const intelligenceSectionKey=(area:IntelligenceArea)=>area==='management'?'management_dashboard'
  :area==='security'?'security_situation':area==='incidents'?'incident_analysis'
  :area==='actions'?'action_controlling':area==='sites'?'object_comparison'
  :area==='team'?'team_overview':area==='handovers'?'handover_analysis'
  :area==='escalations'?'deadlines_escalations':area==='integrity'?'integrity_monitoring':'reports_exports';

export type IntelligenceAccess={
  actions:Record<string,boolean>;
  sections:Record<string,boolean>;
  can_write_reports:boolean;
  can_read_reports:boolean;
};
export type IntelligenceFilters={
  preset:'7d'|'30d'|'90d'|'year'|'custom';
  from:string;
  to:string;
  site_id:string;
  category:string;
  priority:string;
  status:string;
  granularity:'day'|'week'|'month'|'quarter'|'year'|'hour'|'weekday';
  compare:'true'|'false';
};
export const emptyIntelligenceFilters:IntelligenceFilters={
  preset:'30d',from:'',to:'',site_id:'',category:'',priority:'',status:'',
  granularity:'day',compare:'true',
};
type SiteOption={id:string;name:string};
export type DrilldownTarget='entries'|'incidents'|'tasks'|'handovers'|'integrity'|'escalations';
export type IntelligenceDrilldownContext={
  from?:string;to?:string;site_id?:string;category?:string;priority?:string;status?:string;
};
type Metric={current:number;previous:number|null;delta:number|null;percent:number|null;
  direction:string;trend:'positive'|'negative'|'neutral';available:boolean};
type Overview={
  generated_at:string;period:{from:string;to:string;previousFrom:string|null;previousTo:string|null;
    previousAvailable:boolean};
  scope:string;sources:{entries:boolean;incidents:boolean;measures:boolean;
    handovers:boolean;integrity:boolean;complete:boolean;stale:boolean;last_data_at:string|null};
  kpis:Record<string,Metric>;
  entries:{total:number;open:number;closed:number;critical:number;corrected:number};
  incidents:{total:number;open:number;closed:number;critical:number;escalated:number;overdue:number};
  measures:{total:number;open:number;done:number;overdue:number;escalated:number};
  handovers:{total:number;open:number;confirmed:number;open_questions:number;exceptions:number};
  integrity:{valid:boolean;available:boolean;scope:string;checked_entries:number;
    invalid_count:number;last_check_at:string|null};
  security:{status:string;reasons:string[];complete:boolean;thresholds:Record<string,number>};
  drilldown:Record<string,string>;
};
type SecurityView={generated_at:string;status:Overview['security'];sources:Overview['sources'];
  integrity:Overview['integrity'];period:Overview['period']};
type ListRow=Record<string,unknown>;
type Analysis={
  generated_at:string;period:Overview['period'];scope:string;
  stats?:Record<string,number>;comparisons?:Record<string,Metric>;
  trends?:ListRow[];categories?:ListRow[];severities?:ListRow[];recurring?:ListRow[];
  durations?:Record<string,number|string|null|Record<string,string>>;
  by_site?:ListRow[];by_assignee?:ListRow[];items?:ListRow[];
  totals?:Record<string,number>;page?:number;page_size?:number;
  by_period?:ListRow[];problems?:Record<string,boolean>;
  note?:string;distinction?:string;hint?:string;
};
type IntegrityView={generated_at:string;valid:boolean;hash_chain_valid:boolean;authenticated:boolean;
  hmac_available:boolean;checked_entries:number;checked_revisions:number;
  status_counts:Record<string,number>;invalid_count:number;issues:ListRow[];
  last_check_at:string|null;last_check_result:string|null;note:string};
type Template={id:string;name:string;report_type:string;sections:string[];filters:Record<string,unknown>;
  options:Record<string,unknown>;created_at:string};
type ReportRun={id:string;template_id:string|null;report_type:string;title:string;status:string;
  file_name:string|null;created_at:string};
type ReportTypes=Record<string,string>;
const REPORT_TYPE_OPTIONS:Array<{key:string;label:string}>=[
  {key:'day',label:'Tagesbericht'},{key:'week',label:'Wochenbericht'},
  {key:'month',label:'Monatsbericht'},{key:'object',label:'Objektbericht'},
  {key:'incident',label:'Vorfallbericht'},{key:'actions',label:'Maßnahmenbericht'},
  {key:'handover',label:'Schichtübergabebericht'},{key:'escalation',label:'Eskalationsbericht'},
  {key:'integrity',label:'Integritätsbericht'},{key:'management',label:'Managementbericht'},
];
const REPORT_SECTIONS=['summary','kpis','incidents','actions','open_items','overdue',
  'handovers','anomalies','integrity','sites'] as const;

const num=(value:unknown)=>typeof value==='number'?value:Number(value??0);
const label=(value:unknown)=>String(value??'–');
const pct=(value:number|null|undefined)=>value==null?'kein Vorwert':`${value>0?'+':''}${formatNumber(value)} %`;
const toneForStatus=(status:string):'critical'|'warning'|'good'|'neutral'=>
  status==='Akuter Handlungsbedarf'?'critical':status==='Kritische Lage'||status==='Datenlage unvollständig'?'warning'
    :status==='Normal'?'good':'neutral';

function query(filters:IntelligenceFilters){
  const params=new URLSearchParams();
  params.set('preset',filters.preset);
  if(filters.preset==='custom'){
    if(filters.from)params.set('from',filters.from);
    if(filters.to)params.set('to',filters.to);
  }
  if(filters.site_id)params.set('site_id',filters.site_id);
  if(filters.category)params.set('category',filters.category);
  if(filters.priority)params.set('priority',filters.priority);
  if(filters.status)params.set('status',filters.status);
  params.set('granularity',filters.granularity);
  params.set('compare',filters.compare);
  return params.toString();
}

function Bar({label:name,value,max}:{label:string;value:number;max:number}){
  const width=max>0?Math.min(100,Math.round((value/max)*100)):0;
  return <div className="wb-intel-bar">
    <span>{name}</span>
    <div className="wb-intel-bar-track" role="img" aria-label={`${name}: ${formatNumber(value)}`}>
      <i style={{width:`${width}%`}}/>
    </div>
    <strong>{formatNumber(value)}</strong>
  </div>;
}

function Kpis({kpis,onDrilldown}:{kpis:Record<string,Metric>;
  onDrilldown:(target:DrilldownTarget)=>void}){
  const entries=Object.entries(kpis);
  if(entries.length===0)return <EmptyState>Keine Kennzahlen verfügbar.</EmptyState>;
  return <div className="wb-intel-kpis">
    {entries.map(([key,value])=><button type="button" className="wb-intel-kpi" key={key}
      onClick={()=>onDrilldown(key.includes('incident')?'incidents'
        :key.includes('measure')||key.includes('escalated')?'tasks'
        :key.includes('handover')?'handovers':'entries')}>
      <span>{key.replace(/_/g,' ')}</span>
      <strong>{formatNumber(value?.current??0)}</strong>
      <small>{value?.available?`Vorzeitraum ${formatNumber(value.previous??0)} · ${pct(value.percent)}`
        :'kein Vergleichszeitraum'}</small>
      {value?.trend==='negative'&&<Badge tone="warning">Verschlechterung</Badge>}
    </button>)}
  </div>;
}

function SourceNote({sources,generatedAt}:{sources?:Overview['sources'];generatedAt?:string}){
  if(!sources)return null;
  const missing=Object.entries(sources).filter(([key,value])=>
    ['entries','incidents','measures','handovers','integrity'].includes(key)&&value===false)
    .map(([key])=>key);
  return <div className="wb-intel-note" role="note">
    <span>Datenstand: {generatedAt?formatDateTime(generatedAt):'nicht vorhanden'}</span>
    {sources.stale&&<Badge tone="warning">Daten älter als 24 Stunden</Badge>}
    {missing.length>0&&<Badge tone="warning">Nicht freigegeben: {missing.join(', ')}</Badge>}
    {!sources.complete&&<span>Unvollständige Datenlage – keine belastbare Gesamtbewertung.</span>}
  </div>;
}

function rows<T extends ListRow>(columns:Array<{key:string;label:string;render?:(row:T)=>React.ReactNode}>,
  data:T[]|undefined,caption:string){
  const tableColumns:TableColumn<T>[]=columns.map(column=>({
    key:column.key,label:column.label,
    render:column.render??((row:T)=>label(row[column.key])),
  }));
  return <ResponsiveTable columns={tableColumns} rows={data??[]} rowKey={(row,index)=>
    String(row.id??row.label??row.site_id??row.type??index)} caption={caption}
    empty={<EmptyState>Keine Einträge im gewählten Zeitraum.</EmptyState>}/>;
}

export function WatchbookIntelligencePanel({
  initialArea,initialFilters,onAreaChange,onFiltersChange,sites,categories,priorities,onDrilldown,
}:{
  initialArea:IntelligenceArea;
  initialFilters:IntelligenceFilters;
  onAreaChange:(area:IntelligenceArea)=>void;
  onFiltersChange:(filters:IntelligenceFilters)=>void;
  sites:SiteOption[];
  categories:Array<{id:string;code?:string;name:string}>;
  priorities:Array<{code:string;name:string}>;
  onDrilldown:(target:DrilldownTarget,context:IntelligenceDrilldownContext)=>void;
}){
  const [access,setAccess]=useState<IntelligenceAccess|null>(null);
  const [area,setAreaState]=useState<IntelligenceArea>(initialArea);
  const [filters,setFilters]=useState<IntelligenceFilters>(initialFilters);
  const initialFilterKey=JSON.stringify(initialFilters);
  const [data,setData]=useState<unknown>(null);
  const [extra,setExtra]=useState<unknown>(null);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [reload,setReload]=useState(0);
  const [templates,setTemplates]=useState<Template[]>([]);
  const [reports,setReports]=useState<ReportRun[]>([]);
  const [templateForm,setTemplateForm]=useState({name:'',report_type:'management',sections:['summary','kpis'] as string[]});
  const [runForm,setRunForm]=useState({report_type:'management',title:''});
  const [reportTypes,setReportTypes]=useState<ReportTypes>({});
  const [busy,setBusy]=useState(false);
  const [reportMessage,setReportMessage]=useState('');

  useEffect(()=>{
    let active=true;
    api<IntelligenceAccess|null>('/watchbook/intelligence/access').then(value=>{if(active)setAccess(value??null);})
      .catch(()=>{if(active)setAccess(null);});
    return ()=>{active=false;};
  },[]);

  // Deep-Link und Browser-Historie aktualisieren den Panelszustand, ohne dass
  // dadurch ein zweiter, rekursiver Filter-Update ausgelöst wird.
  useEffect(()=>{setAreaState(initialArea);},[initialArea]);
  useEffect(()=>{setFilters(JSON.parse(initialFilterKey) as IntelligenceFilters);},[initialFilterKey]);
  useEffect(()=>{
    if(access&&access.sections[intelligenceSectionKey(area)]===false&&area!=='management'){
      setAreaState('management');onAreaChange('management');
    }
  },[access,area,onAreaChange]);

  useEffect(()=>{
    let active=true;
    const load=async()=>{
      setLoading(true);setError('');
      const endpoint=area==='team'?'workload':area;
      const base=`/watchbook/intelligence/${endpoint}`;
      try{
        if(area==='reports'){
          const [templateList,reportList]=await Promise.all([
            api<{items:Template[]}>('/watchbook/intelligence/templates'),
            api<{items:ReportRun[]}>('/watchbook/intelligence/reports'),
          ]);
          if(active){setTemplates(templateList?.items??[]);setReports(reportList?.items??[]);setData(null);setExtra(null);}
          return;
        }
        if(area==='management'){
          const [overview,anomalies]=await Promise.all([
            api<Overview>(`/watchbook/intelligence/overview?${query(filters)}`),
            api<Analysis>(`/watchbook/intelligence/anomalies?${query(filters)}`).catch(()=>null),
          ]);
          if(active){setData(overview);setExtra(anomalies);}
          return;
        }
        const result=await api<Overview|SecurityView|Analysis|IntegrityView>(`${base}?${query(filters)}`);
        if(active){setData(result);setExtra(null);}
      }catch(cause){
        if(active)setError(cause instanceof ApiError?cause.message:'Die Auswertung konnte nicht geladen werden.');
      }finally{if(active)setLoading(false);}
    };
    void load();
    return ()=>{active=false;};
  },[area,query(filters),reload]);

  useEffect(()=>{
    setReportTypes(Object.fromEntries(REPORT_TYPE_OPTIONS.map(item=>[item.key,item.label])));
  },[]);

  const allowed=(key:string)=>!access||access.sections[key]!==false;
  const applyFilters=(next:IntelligenceFilters)=>{setFilters(next);onFiltersChange(next);};
  const changeArea=(next:IntelligenceArea)=>{setAreaState(next);onAreaChange(next);};
  const setFilter=<K extends keyof IntelligenceFilters>(key:K,value:IntelligenceFilters[K])=>
    applyFilters({...filters,[key]:value,preset:key==='from'||key==='to'?'custom':filters.preset});

  const createTemplate=async()=>{
    if(busy)return;
    setBusy(true);setReportMessage('');
    try{
      await api('/watchbook/intelligence/templates',{method:'POST',body:JSON.stringify({
        name:templateForm.name.trim(),report_type:templateForm.report_type,
        sections:templateForm.sections,
        filters:{preset:filters.preset,...(filters.from?{from:filters.from}:{}),
          ...(filters.to?{to:filters.to}:{}),...(filters.site_id?{site_id:filters.site_id}:{})},
        options:{},
      })});
      setTemplateForm(current=>({...current,name:''}));
      const result=await api<{items:Template[]}>('/watchbook/intelligence/templates');
      setTemplates(result?.items??[]);
      setReportMessage('Die Berichtsvorlage wurde zentral gespeichert.');
    }catch(cause){setReportMessage(cause instanceof ApiError?cause.message:'Die Vorlage konnte nicht gespeichert werden.');}
    finally{setBusy(false);}
  };

  const generateReport=async()=>{
    if(busy)return;
    setBusy(true);setReportMessage('');
    try{
      await api('/watchbook/intelligence/reports',{method:'POST',body:JSON.stringify({
        report_type:runForm.report_type,
        title:runForm.title.trim()||undefined,
        filters:{preset:filters.preset,...(filters.from?{from:filters.from}:{}),
          ...(filters.to?{to:filters.to}:{}),...(filters.site_id?{site_id:filters.site_id}:{})},
      })});
      const result=await api<{items:ReportRun[]}>('/watchbook/intelligence/reports');
      setReports(result?.items??[]);
      setReportMessage('Der Bericht wurde aus dem berechtigten Datenbestand erzeugt.');
    }catch(cause){setReportMessage(cause instanceof ApiError?cause.message:'Der Bericht konnte nicht erzeugt werden.');}
    finally{setBusy(false);}
  };

  const overview=data&&'kpis'in (data as object)?data as Overview:null;
  const security=data&&'status'in (data as object)?data as SecurityView:null;
  const integrity=data&&'status_counts'in (data as object)?data as IntegrityView:null;
  const analysis=data&&!overview&&!security&&!integrity?data as Analysis:null;
  const anomalies=extra as Analysis|null;
  const drilldown=(target:DrilldownTarget)=>{
    const period=(overview?.period??security?.period??analysis?.period) as Overview['period']|undefined;
    onDrilldown(target,{
      from:period?.from,to:period?.to,
      site_id:filters.site_id||undefined,
      category:filters.category||undefined,
      priority:filters.priority||undefined,
      status:filters.status||undefined,
    });
  };

  const renderManagement=()=>{
    if(!overview)return <EmptyState>Keine Managementdaten verfügbar.</EmptyState>;
    const max=Math.max(1,...Object.values(overview.kpis??{}).map(metric=>num(metric?.current)));
    return <>
      <Section title="Sicherheitslage" description="Regelbasierte Einordnung aus vollständigen, aktuellen Datenquellen.">
        <div className="wb-intel-status"><Badge tone={toneForStatus(overview.security?.status??'')}>{overview.security?.status??'Keine Bewertung'}</Badge>
          {(overview.security?.reasons??[]).map(reason=><span key={reason}>{reason}</span>)}
        </div>
        <SourceNote sources={overview.sources} generatedAt={overview.generated_at}/>
      </Section>
      <Section title="Zentrale Kennzahlen" description="Vergleich zum vorherigen gleich langen Zeitraum; Klick öffnet die gefilterten Details.">
        <Kpis kpis={overview.kpis??{}} onDrilldown={drilldown}/>
        <div className="wb-intel-grid">
          <Bar label="Einträge" value={overview.entries?.total??0} max={max}/>
          <Bar label="Vorfälle" value={overview.incidents?.total??0} max={max}/>
          <Bar label="Offene Maßnahmen" value={overview.measures?.open??0} max={max}/>
          <Bar label="Überfällige Maßnahmen" value={overview.measures?.overdue??0} max={max}/>
          <Bar label="Offene Übergaben" value={overview.handovers?.open??0} max={max}/>
        </div>
      </Section>
      <Section title="Auffälligkeiten" description="Hinweise mit Prüfauftrag, keine Ursachen- oder Verantwortlichkeitsaussage.">
        {rows<{title:string;area:string;basis:string;rule:string;severity:string;recommended_check:string}>(
          [{key:'title',label:'Hinweis'},{key:'area',label:'Bereich'},{key:'basis',label:'Grundlage'},
            {key:'rule',label:'Regel'},{key:'severity',label:'Stufe',render:row=><Badge tone={row.severity==='critical'?'critical':'warning'}>{label(row.severity)}</Badge>},
            {key:'recommended_check',label:'Prüfauftrag'}],
          (anomalies?.items??[]) as Array<{title:string;area:string;basis:string;rule:string;severity:string;recommended_check:string}>,
          'Regelbasierte Hinweise')}
      </Section>
    </>;
  };

  const renderSecurity=()=>{
    if(!security)return <EmptyState>Keine Sicherheitslage verfügbar.</EmptyState>;
    return <Section title="Sicherheitslage" description="Schwellenwerte und Datenqualität werden gemeinsam ausgewiesen.">
      <div className="wb-intel-status"><Badge tone={toneForStatus(security.status?.status??'')}>{security.status?.status??'Keine Bewertung'}</Badge>
        {(security.status?.reasons??[]).map(reason=><span key={reason}>{reason}</span>)}
      </div>
      <SourceNote sources={security.sources} generatedAt={security.generated_at}/>
      <div className="wb-intel-grid">
        {Object.entries(security.status?.thresholds??{}).map(([key,value])=><div className="wb-intel-threshold" key={key}>
          <span>{key.replace(/_/g,' ')}</span><strong>{formatNumber(value)}</strong>
        </div>)}
      </div>
      <p className="wb-intel-note">Integrität: {security.integrity?.available?'Verprüfdaten vorhanden':'nicht verfügbar'} ·
        {security.integrity?.valid?' gültig':' nicht als gültig ausgewiesen'}</p>
    </Section>;
  };

  const renderAnalysis=(title:string,description:string,columns:Array<{key:string;label:string;render?:(row:ListRow)=>React.ReactNode}>,
    rowData:ListRow[]|undefined,stats?:Record<string,number>)=><>
    <Section title={title} description={description}>
      {stats&&<div className="wb-intel-grid">{Object.entries(stats).map(([key,value])=><div className="wb-intel-stat" key={key}>
        <span>{key.replace(/_/g,' ')}</span><strong>{formatNumber(value)}</strong>
      </div>)}</div>}
      {rows(columns,rowData,title)}
    </Section>
  </>;

  const renderIntegrity=()=>{
    if(!integrity)return <EmptyState>Keine Integritätsdaten verfügbar.</EmptyState>;
    return <Section title="Integritätsmonitoring" description="Nicht überprüfbare Einträge werden nie als erfolgreich geprüft dargestellt.">
      <div className="wb-intel-grid">
        <div className="wb-intel-stat"><span>Geprüfte Einträge</span><strong>{formatNumber(integrity.checked_entries)}</strong></div>
        <div className="wb-intel-stat"><span>Geprüfte Revisionen</span><strong>{formatNumber(integrity.checked_revisions)}</strong></div>
        <div className="wb-intel-stat"><span>Abweichungen</span><strong>{formatNumber(integrity.invalid_count)}</strong></div>
        <div className="wb-intel-stat"><span>Letzte Prüfung</span><strong className="ops-kpi-text">{integrity.last_check_at?formatDateTime(integrity.last_check_at):'nicht vorhanden'}</strong></div>
      </div>
      <p className="wb-intel-note">Hashkette {integrity.hash_chain_valid?'gültig':'nicht als gültig ausgewiesen'} ·
        HMAC {integrity.hmac_available?'verfügbar':'nicht verfügbar'} · Authentizität {integrity.authenticated?'bestätigt':'nicht bestätigt'}</p>
      {rows<{status:string;count:number}>([{key:'status',label:'Status'},{key:'count',label:'Anzahl'}],
        Object.entries(integrity.status_counts??{}).map(([status,count])=>({status,count})),'Prüfstatus')}
      {(integrity.issues??[]).length>0&&rows<{message:string}>([{key:'message',label:'Hinweis'}],
        (integrity.issues??[]).map(issue=>({message:label((issue as ListRow).message??(issue as ListRow).detail??issue)})),'Hinweise')}
    </Section>;
  };

  const renderReports=()=><>
    {access&&!access.can_read_reports&&<EmptyState>Berichte und Exporte sind für Ihre Rolle nicht freigegeben.</EmptyState>}
    {(!access||access.can_read_reports)&&<>
      {access?.can_write_reports!==false&&<Section title="Zentrale Berichtsvorlage" description="Vorlagen enthalten nur Berichtstyp, Abschnitte und validierte Filter – keine Kennzahlen.">
        <div className="ops-form-grid">
          <label>Name<input maxLength={120} value={templateForm.name} onChange={event=>setTemplateForm(current=>({...current,name:event.target.value}))}/></label>
          <label>Berichtstyp<select value={templateForm.report_type} onChange={event=>setTemplateForm(current=>({...current,report_type:event.target.value}))}>
            {REPORT_TYPE_OPTIONS.map(item=><option key={item.key} value={item.key}>{item.label}</option>)}
          </select></label>
          <label className="wb-intel-full">Abschnitte<select multiple value={templateForm.sections}
            onChange={event=>setTemplateForm(current=>({...current,sections:Array.from(event.target.selectedOptions).map(option=>option.value)}))}>
            {REPORT_SECTIONS.map(section=><option key={section} value={section}>{section}</option>)}
          </select></label>
          <button type="button" disabled={busy||!templateForm.name.trim()||templateForm.sections.length===0}
            onClick={()=>void createTemplate()}>Vorlage speichern</button>
        </div>
        {rows<Template>([{key:'name',label:'Vorlage'},{key:'report_type',label:'Typ',render:row=><Badge>{reportTypes[row.report_type]??row.report_type}</Badge>},
          {key:'created_at',label:'Erstellt',render:row=>formatDateTime(row.created_at)}],templates,'Berichtsvorlagen')}
      </Section>}
      <Section title="Bericht erzeugen" description="Der Snapshot wird serverseitig aus dem berechtigten Datenbestand gebildet.">
        <div className="ops-form-grid">
          <label>Berichtstyp<select value={runForm.report_type} onChange={event=>setRunForm(current=>({...current,report_type:event.target.value}))}>
            {REPORT_TYPE_OPTIONS.map(item=><option key={item.key} value={item.key}>{item.label}</option>)}
          </select></label>
          <label>Titel (optional)<input maxLength={160} value={runForm.title} onChange={event=>setRunForm(current=>({...current,title:event.target.value}))}/></label>
          <button type="button" disabled={busy} onClick={()=>void generateReport()}>Bericht erzeugen</button>
        </div>
        {reportMessage&&<p role="status" className="ops-success">{reportMessage}</p>}
        {rows<ReportRun>([
          {key:'title',label:'Bericht'},
          {key:'report_type',label:'Typ',render:row=><Badge>{reportTypes[row.report_type]??row.report_type}</Badge>},
          {key:'created_at',label:'Erstellt',render:row=>formatDateTime(row.created_at)},
          {key:'export',label:'Export',render:row=><span className="wb-intel-actions">
            <a className="ops-secondary" href={`/api/v1/watchbook/intelligence/reports/${row.id}/export?format=pdf`}>PDF</a>
            <a className="ops-secondary" href={`/api/v1/watchbook/intelligence/reports/${row.id}/export?format=csv`}>CSV</a>
          </span>},
        ],reports,'Erzeugte Berichte')}
      </Section>
    </>}
  </>;

  const renderArea=()=>{
    if(area==='management')return renderManagement();
    if(area==='security')return renderSecurity();
    if(area==='integrity')return renderIntegrity();
    if(area==='reports')return renderReports();
    if(!analysis)return <EmptyState>Keine Auswertung verfügbar.</EmptyState>;
    if(area==='incidents')return <>
      {renderAnalysis('Vorfallanalyse','Zeitverlauf, Kategorien und wiederkehrende Kategorien aus echten Vorfällen.',
        [{key:'bucket',label:'Zeitraum'},{key:'count',label:'Vorfälle'}],analysis.trends,analysis.stats)}
      {rows<{label:string;count:number}>([{key:'label',label:'Kategorie'},{key:'count',label:'Anzahl'}],
        (analysis.categories??[]) as Array<{label:string;count:number}>,'Kategorien')}
      {rows<{label:string;site:string;count:number;hint:string}>([
        {key:'label',label:'Kategorie'},{key:'site',label:'Objekt'},{key:'count',label:'Anzahl'},
        {key:'hint',label:'Hinweis'}],(analysis.recurring??[]) as Array<{label:string;site:string;count:number;hint:string}>,
        'Wiederholte Kategorien')}
    </>;
    if(area==='actions')return <>
      {renderAnalysis('Maßnahmencontrolling','Durchlaufzeiten und Fristen aus dem vorhandenen Maßnahmenmodell.',
        [{key:'label',label:'Objekt'},{key:'total',label:'Gesamt'},{key:'open',label:'Offen'},
          {key:'overdue',label:'Überfällig'},{key:'done',label:'Erledigt'}],analysis.by_site,analysis.stats)}
      {rows<{label:string;assigned:number;open:number;overdue:number;done:number;avg_hours:number|null}>(
        [{key:'label',label:'Bearbeiter'},{key:'assigned',label:'Zugewiesen'},{key:'open',label:'Offen'},
          {key:'overdue',label:'Überfällig'},{key:'done',label:'Erledigt'},
          {key:'avg_hours',label:'Ø Stunden',render:row=>row.avg_hours==null?'–':formatNumber(num(row.avg_hours))}],
        (analysis.by_assignee??[]) as Array<{label:string;assigned:number;open:number;overdue:number;done:number;avg_hours:number|null}>,
        'Arbeitsverteilung')}
      <p className="wb-intel-note">{label(analysis.note)}</p>
    </>;
    if(area==='sites')return renderAnalysis('Objektvergleich','Absolute und – nur mit Schichtbezugsgröße – Vorfälle je 100 Schichten.',
      [{key:'site_name',label:'Objekt'},{key:'entries',label:'Einträge'},{key:'incidents',label:'Vorfälle'},
        {key:'critical_incidents',label:'Kritisch'},{key:'open_measures',label:'Offene Maßnahmen'},
        {key:'overdue_measures',label:'Überfällig'},{key:'handovers',label:'Übergaben'},
        {key:'shifts',label:'Schichten'},
        {key:'incidents_per_100_shifts',label:'Je 100 Schichten',render:row=>row.incidents_per_100_shifts==null?'keine Bezugsgröße':formatNumber(num(row.incidents_per_100_shifts))}],
      (analysis.items??[]) as ListRow[]);
    if(area==='team')return renderAnalysis('Mitarbeiter-/Teamübersicht','Operative Arbeitsplanung ohne Leistungsbewertung.',
      [{key:'label',label:'Bearbeiter'},{key:'assigned',label:'Zugewiesen'},{key:'open',label:'Offen'},
        {key:'overdue',label:'Überfällig'},{key:'done',label:'Erledigt'},
        {key:'avg_hours',label:'Ø Stunden',render:row=>row.avg_hours==null?'–':formatNumber(num(row.avg_hours))}],
      (analysis.items??[]) as ListRow[]);
    if(area==='handovers')return <>
      {renderAnalysis('Schichtübergabeanalyse','Fehlende Bestätigung wird getrennt von nicht erfolgter Übergabe ausgewiesen.',
        [{key:'label',label:'Objekt'},{key:'total',label:'Übergaben'},{key:'confirmed',label:'Bestätigt'},
          {key:'unconfirmed',label:'Offen'}],(analysis.by_site??[]) as ListRow[],analysis.stats)}
      <p className="wb-intel-note">{label(analysis.distinction)}</p>
    </>;
    if(area==='escalations')return renderAnalysis('Fristen und Eskalationen','Fristenberechnung aus der bestehenden Eskalationslogik.',
      [{key:'type',label:'Typ'},{key:'title',label:'Vorgang'},{key:'status',label:'Status'},
        {key:'due_at',label:'Fällig',render:row=>row.due_at?formatDateTime(String(row.due_at)):'–'},
        {key:'escalation_level',label:'Stufe',render:row=><Badge tone={num(row.escalation_level)>0?'warning':'neutral'}>{formatNumber(num(row.escalation_level))}</Badge>},
        {key:'site_name',label:'Objekt'},{key:'assignee_email',label:'Bearbeiter'}],
      (analysis.items??[]) as ListRow[],analysis.totals);
    return null;
  };

  const filterContext=useMemo(()=>query(filters),[filters]);
  return <div className="wb-intel">
    <nav className="wb-intel-tabs" aria-label="Bereiche von Intelligence & Reporting">
      {INTELLIGENCE_AREAS.map(item=><button type="button" key={item.key}
        className={area===item.key?'active':''} aria-current={area===item.key?'page':undefined}
        disabled={!allowed(item.key==='management'?'management_dashboard':item.key==='security'?'security_situation'
          :item.key==='incidents'?'incident_analysis':item.key==='actions'?'action_controlling'
          :item.key==='sites'?'object_comparison':item.key==='team'?'team_overview'
          :item.key==='handovers'?'handover_analysis':item.key==='escalations'?'deadlines_escalations'
          :item.key==='integrity'?'integrity_monitoring':'reports_exports')}
        onClick={()=>changeArea(item.key)}>{item.label}</button>)}
    </nav>

    <Section title="Auswertungsfilter" description="Alle Werte werden serverseitig gefiltert; Zeitraum und Objekt bleiben beim Drill-down erhalten.">
      <div className="wb-intel-filters">
        <label>Zeitraum<select value={filters.preset} onChange={event=>applyFilters({...filters,preset:event.target.value as IntelligenceFilters['preset']})}>
          <option value="7d">Letzte 7 Tage</option><option value="30d">Letzte 30 Tage</option>
          <option value="90d">Letzte 90 Tage</option><option value="year">Letzte 365 Tage</option>
          <option value="custom">Zeitraum wählen</option>
        </select></label>
        {filters.preset==='custom'&&<>
          <label>Von<input type="date" value={filters.from} onChange={event=>setFilter('from',event.target.value)}/></label>
          <label>Bis<input type="date" value={filters.to} onChange={event=>setFilter('to',event.target.value)}/></label>
        </>}
        <label>Objekt<select value={filters.site_id} onChange={event=>setFilter('site_id',event.target.value)}>
          <option value="">Alle zugelassenen Objekte</option>
          {sites.map(site=><option key={site.id} value={site.id}>{site.name}</option>)}
        </select></label>
        <label>Kategorie<select value={filters.category} onChange={event=>setFilter('category',event.target.value)}>
          <option value="">Alle</option>
          {categories.filter(item=>item.code).map(item=><option key={item.id} value={item.code}>{item.name}</option>)}
        </select></label>
        <label>Priorität<select value={filters.priority} onChange={event=>setFilter('priority',event.target.value)}>
          <option value="">Alle</option>
          {priorities.map(item=><option key={item.code} value={item.code}>{item.name}</option>)}
        </select></label>
        <label>Auflösung<select value={filters.granularity} onChange={event=>setFilter('granularity',event.target.value as IntelligenceFilters['granularity'])}>
          <option value="day">Tag</option><option value="week">Woche</option><option value="month">Monat</option>
          <option value="quarter">Quartal</option><option value="year">Jahr</option>
          <option value="hour">Stunde</option><option value="weekday">Wochentag</option>
        </select></label>
        <label className="ops-check"><input type="checkbox" checked={filters.compare==='true'}
          onChange={event=>setFilter('compare',event.target.checked?'true':'false')}/> Vorzeitraum vergleichen</label>
        <button type="button" className="ops-secondary" onClick={()=>applyFilters(emptyIntelligenceFilters)}>Filter zurücksetzen</button>
        <button type="button" className="ops-secondary" onClick={()=>setReload(value=>value+1)}>Aktualisieren</button>
      </div>
      <p className="wb-intel-note">Aktiver Filterkontext: {filterContext||'Standard (30 Tage)'}</p>
    </Section>

    {error&&<ErrorState message={error} onRetry={()=>setReload(value=>value+1)}/>}
    {loading?<LoadingSkeleton rows={6}/>:renderArea()}
    <p className="wb-intel-note">Kennzahlen und Schwellenwerte: <a href="/docs/QA/WATCHBUCH-INTELLIGENCE-DATENGRUNDLAGE.md" target="_blank" rel="noreferrer">Datenbasis und Berechnungsregeln</a></p>
  </div>;
}

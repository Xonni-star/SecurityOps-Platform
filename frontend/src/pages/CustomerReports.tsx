import {FormEvent,useCallback,useEffect,useRef,useState} from 'react';
import {api,hasPermission} from '../lib/api';
import '../styles/customer-reports.css';
import {useSearchParams} from 'react-router-dom';
import {berlinToday,formatDate,formatDateTime,formatNumber} from '../lib/format';
import {commonText} from '../lib/text';
import {
  Badge,EmptyState,ErrorState,LoadingSkeleton,Modal,Pagination,ResponsiveTable,Section,
} from '../components/operative/Common';

type Site={id:string;name:string};
type Customer={id:string;name:string};
type PortalCustomer={id:string;name:string;site_ids:string[]};
type CustomerProfile={customer:{name:string};sites:{site_id:string;site_name:string}[]};
type Kind={slug:string;label:string;description:string;metricLabel:string};
type Row={
  id:string;occurred_at:string;site_id:string|null;site_name:string|null;
  category:string;label:string;status:string;metric:number;
};
type Filter={
  from:string;to:string;site_id:string|null;customer_id:string|null;q:string|null;
  sort:string;order:string;page:number;page_size:number;total:number;page_count:number;timezone:string;
};
type Summary={
  total:number;closed:number;open:number;notable:number;
  by_status:Record<string,number>;by_category:Record<string,number>;by_site:Record<string,number>;
  completeness_percent:number|null;completeness_note:string|null;
};
type Comparison={
  available:boolean;current_total:number;previous_total:number;change_percent:number|null;
  direction:'up'|'down'|'unchanged'|'unknown';note:string|null;
};
type Preview={kind:string;kind_label:string;metric_label:string;rows:Row[];filter:Filter;summary?:Summary;comparison?:Comparison};
type Release={
  id:string;title:string;kind:string;kind_label:string;status:string;
  customer_id:string;customer_name:string|null;row_count:number;fingerprint:string;
  from:string;to:string;site_id:string|null;created_by:string;created_at:string;
  approved_by:string|null;approved_at:string|null;rejected_reason:string|null;
  revoked_reason:string|null;filters:Record<string,unknown>;
  integrity_status?:string;export_version?:number;snapshot_at?:string|null;data_version?:string|null;
  submitted_at?:string|null;reviewed_at?:string|null;approval_note?:string|null;
};
type ReleaseDetail=Release&{
  rows:Row[];allowed_site_ids:string[];current_row_count:number;data_basis_current:boolean;
  summary?:Summary;comparison?:Comparison;
};
type PortalDetail=Release&{rows:Row[];read_only:boolean;export_allowed:boolean;summary?:Summary};
type Integrity={
  status:string;checked:number;unchecked:number;failed:number;outdated:number;complete:boolean;
  started_at:string|null;checked_at:string|null;last_success_at:string|null;run_id:string|null;
};
type Overview={
  total:number;by_status:Record<string,number>;by_kind:Record<string,number>;row_total:number;
  customer_count:number;pending_review:number;integrity_issues:number|null;outdated_snapshots:number|null;
  open_cases:number;notable_snapshots:number;integrity:Integrity;
  metric_definitions:Record<string,string>;completeness_label:string;
  recent:(Release&{integrity_valid:boolean;data_basis_current:boolean})[];
};
type HistoryEntry={
  version:number;from_status:string|null;to_status:string;actor_id:string|null;
  reason:string|null;note:string|null;fingerprint:string;created_at:string;
};
type PortalAccess={
  id:string;user_id:string;customer_id:string;status:'active'|'disabled';allowed_site_ids:string[];
  created_at:string;updated_at:string;email:string;customer_name:string;
};
type PortalAccessResponse={
  access:PortalAccess[];total:number;page:number;limit:number;pages:number;page_count:number;
  search:string;status:string|null;
};

const STATUS_LABEL:Record<string,string>={
  draft:'Entwurf',in_review:'In Prüfung',approved:'Freigegeben',rejected:'Zurückgegeben',revoked:'Widerrufen',
};
const STATUS_TONE:Record<string,'neutral'|'info'|'warning'|'good'|'critical'>={
  draft:'neutral',in_review:'info',approved:'good',rejected:'critical',revoked:'critical',
};
const DEFAULT_INTEGRITY:Integrity={
  status:'not_started',checked:0,unchecked:0,failed:0,outdated:0,complete:false,
  started_at:null,checked_at:null,last_success_at:null,run_id:null,
};
const exportUrl=(id:string,format:'csv'|'pdf'|'xlsx')=>
  `/api/v1/customer-reports/releases/${encodeURIComponent(id)}/export?format=${format}`;
const today=berlinToday();
async function required<T>(path:string,options:RequestInit={}):Promise<T>{
  const value=await api<T>(path,options);
  if(value===undefined)throw new Error(commonText.requestFailed);
  return value;
}
function snapshotLabel(value?:string|null){return value?formatDateTime(value):'Version 1';}
function integrityBadge(integrity?:Integrity){
  const status=integrity?.status||'not_started';
  const complete=integrity?.complete===true;
  const label=status==='not_started'?'Nicht geprüft':status==='running'?'Läuft'
    :status==='queued'?'In Warteschlange':status==='failed'?'Fehlgeschlagen'
    :status==='completed'?(complete?'Abgeschlossen':'Abgeschlossen (unvollständig)'):status;
  const tone=status==='not_started'?'neutral':status==='running'||status==='queued'?'info'
    :status==='failed'?'critical':status==='completed'?(complete?'good':'warning'):'neutral';
  return <Badge tone={tone}>{label}</Badge>;
}
function Metrics({items}:{items:{label:string;value:string|number;hint?:string}[]}){
  return <div className="customer-report-metrics">
    {items.map(item=><div className="customer-report-metric" key={item.label}>
      <span>{item.label}</span><strong>{typeof item.value==='number'?formatNumber(item.value):item.value}</strong>
      {item.hint&&<small>{item.hint}</small>}
    </div>)}
  </div>;
}
function StatusChart({summary,caption}:{summary:Summary;caption:string}){
  const entries=Object.entries(summary.by_status??{}).sort((a,b)=>b[1]-a[1]);
  const max=Math.max(1,...entries.map(([,value])=>value));
  return <div className="customer-report-chart" role="img" aria-label={`${caption}: ${entries.map(([label,value])=>`${label} ${value}`).join(', ')}`}>
    <strong>{caption}</strong>
    {entries.length?entries.map(([label,value])=><div className="customer-report-chart-row" key={label}>
      <span>{label}</span>
      <div className="customer-report-chart-track"><span style={{width:`${(value/max)*100}%`}}/></div>
      <b>{formatNumber(value)}</b>
    </div>):<p className="muted">Keine Daten im Berichtszeitraum.</p>}
  </div>;
}
function ComparisonNote({comparison}:{comparison?:Comparison|null}){
  if(!comparison)return null;
  if(!comparison.available)return <p className="muted">{comparison.note??'Kein Vergleichswert verfügbar.'}</p>;
  const change=comparison.change_percent??0;
  return <p className="customer-report-comparison">
    Vorperiodenvergleich: <strong>{formatNumber(comparison.previous_total)}</strong> →{' '}
    <strong>{formatNumber(comparison.current_total)}</strong> Nachweise
    ({change>0?'+':''}{change} %; {comparison.direction==='up'?'mehr':comparison.direction==='down'?'weniger':'unverändert'}).
  </p>;
}

export function CustomerReports(){
  const [searchParams]=useSearchParams();
  const initialCustomer=searchParams.get('customer_id');
  const initialSite=searchParams.get('site_id');
  const canRead=hasPermission('customer_reports:read')||hasPermission('customer_reports:write')||hasPermission('customer_reports:approve');
  const canWrite=hasPermission('customer_reports:write');
  const canApprove=hasPermission('customer_reports:approve');
  const canExport=hasPermission('customer_reports:export');
  const canPortal=hasPermission('customer_portal:read');
  const canManageAccess=hasPermission('account_security:manage');

  const [tab,setTab]=useState<'overview'|'create'|'releases'|'portal'|'access'>(
    canManageAccess&&!canRead&&!canPortal?'access':canPortal&&!canRead?'portal':'create');
  const [kinds,setKinds]=useState<Kind[]>([]);
  const [customers,setCustomers]=useState<Customer[]>([]);
  const [sites,setSites]=useState<Site[]>([]);
  const [customerName,setCustomerName]=useState('');
  const [title,setTitle]=useState('');
  const [kind,setKind]=useState('control-walks');
  const [customerId,setCustomerId]=useState(canRead?(initialCustomer??''):'');
  const [siteId,setSiteId]=useState(canRead?(initialSite??''):'');
  const [from,setFrom]=useState('');
  const [to,setTo]=useState('');
  const [q,setQ]=useState('');
  const [sort,setSort]=useState('occurred_at');
  const [order,setOrder]=useState('desc');
  const [preview,setPreview]=useState<Preview|null>(null);
  const [releases,setReleases]=useState<Release[]>([]);
  const [portalReleases,setPortalReleases]=useState<Release[]>([]);
  const [portalCustomers,setPortalCustomers]=useState<PortalCustomer[]>([]);
  const [portalCustomerId,setPortalCustomerId]=useState('');
  const portalCustomerIdRef=useRef('');
  const [portalInternal,setPortalInternal]=useState(false);
  const [portalCustomersLoaded,setPortalCustomersLoaded]=useState(false);
  const [access,setAccess]=useState<PortalAccess[]>([]);
  const [accessPage,setAccessPage]=useState(1);
  const [accessSearch,setAccessSearch]=useState('');
  const [accessStatus,setAccessStatus]=useState('');
  const [accessTotal,setAccessTotal]=useState(0);
  const [accessPages,setAccessPages]=useState(1);
  const [accessLoading,setAccessLoading]=useState(false);
  const [detail,setDetail]=useState<ReleaseDetail|null>(null);
  const [detailHistory,setDetailHistory]=useState<HistoryEntry[]>([]);
  const [portalDetail,setPortalDetail]=useState<PortalDetail|null>(null);
  const [overview,setOverview]=useState<Overview|null>(null);
  const [reason,setReason]=useState('');
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState('');
  const [success,setSuccess]=useState('');

  const queryString=useCallback(()=>{
    const params=new URLSearchParams();
    if(from)params.set('from',from);
    if(to)params.set('to',to);
    if(siteId)params.set('site_id',siteId);
    if(customerId)params.set('customer_id',customerId);
    if(q.trim())params.set('q',q.trim());
    params.set('sort',sort);
    params.set('order',order);
    if(preview){
      params.set('page',String(preview.filter.page));
      params.set('page_size',String(preview.filter.page_size));
    }
    return params.toString();
  },[from,to,siteId,customerId,q,sort,order,preview]);

  const loadPreview=useCallback(async()=>{
    setLoading(true);setError('');
    try{
      const value=await required<Preview>(`/customer-reports/preview/${kind}?${queryString()}`);
      setPreview(value);
    }catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  },[kind,queryString]);

  const loadReleases=useCallback(async()=>{
    setLoading(true);setError('');
    try{
      const value=await required<{releases:Release[]}>('/customer-reports/releases');
      setReleases(value.releases??[]);
    }catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  },[]);

  const loadPortal=useCallback(async(selectedCustomerId:string)=>{
    setLoading(true);setError('');
    try{
      const params=selectedCustomerId?`?customer_id=${encodeURIComponent(selectedCustomerId)}`:'';
      const value=await required<{releases:Release[]}>(`/customer-portal/releases${params}`);
      setPortalReleases(value.releases??[]);
    }catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  },[]);

  const loadPortalCustomers=useCallback(async()=>{
    setLoading(true);setError('');
    try{
      const value=await required<{internal:boolean;customers:PortalCustomer[]}>('/customer-portal/customers');
      const internal=value.internal===true;
      const list=internal?[]:(value.customers??[]);
      const current=portalCustomerIdRef.current;
      const next=list.some(item=>item.id===current)?current:'';
      setPortalInternal(internal);
      setPortalCustomers(list);
      setPortalCustomersLoaded(true);
      if(next!==current){
        portalCustomerIdRef.current=next;
        setPortalCustomerId(next);
        setPortalDetail(null);
      }
      await loadPortal(next);
    }catch(cause){
      setPortalCustomers([]);
      setPortalCustomersLoaded(false);
      setError((cause as Error).message);
    }
    finally{setLoading(false);}
  },[loadPortal]);

  const loadAccess=useCallback(async()=>{
    setAccessLoading(true);setError('');
    try{
      const params=new URLSearchParams({page:String(accessPage),limit:'25'});
      if(accessSearch.trim())params.set('search',accessSearch.trim());
      if(accessStatus)params.set('status',accessStatus);
      const value=await required<PortalAccessResponse>(`/customer-portal/access?${params.toString()}`);
      setAccess(value.access??[]);
      setAccessTotal(Number(value.total??0));
      setAccessPages(Number(value.pages??value.page_count??1));
      if(value.page&&value.page!==accessPage)setAccessPage(value.page);
    }catch(cause){setAccess([]);setError((cause as Error).message);}
    finally{setAccessLoading(false);}
  },[accessPage,accessSearch,accessStatus]);

  function selectPortalCustomer(id:string){
    portalCustomerIdRef.current=id;
    setPortalCustomerId(id);
    setPortalDetail(null);
    void loadPortal(id);
  }

  const loadOverview=useCallback(async()=>{
    setLoading(true);setError('');
    try{setOverview(await required<Overview>('/customer-reports/management/overview'));return true;}
    catch(cause){setError((cause as Error).message);return false;}
    finally{setLoading(false);}
  },[]);

  async function runIntegrityCheck(){
    setError('');setSuccess('');
    try{
      await required('/customer-reports/management/integrity/check?wait=false',{method:'POST',body:'{}'});
    }catch(cause){
      setError(`Integritätsprüfung konnte nicht gestartet werden: ${(cause as Error).message}`);
      return;
    }
    const refreshed=await loadOverview();
    if(refreshed)setSuccess('Integritätsprüfung gestartet. Der aktuelle Fortschritt steht in der Übersicht; der Lauf läuft im Hintergrund weiter.');
  }

  useEffect(()=>{
    if(!canRead)return;
    required<{kinds:Kind[]}>('/customer-reports/kinds').then(value=>setKinds(value.kinds??[])).catch(()=>{});
    if(canWrite)required<Customer[]>('/customers?pageSize=100').then(value=>setCustomers(previous=>{
      const merged=[...(value??[])];
      for(const customer of previous)if(!merged.some(item=>item.id===customer.id))merged.push(customer);
      return merged;
    })).catch(()=>{});
  },[canRead,canWrite]);

  useEffect(()=>{
    if(customerId){
      required<CustomerProfile>(`/customers/${encodeURIComponent(customerId)}/profile`)
        .then(value=>{
          setCustomerName(value.customer.name);
          setCustomers(previous=>previous.some(customer=>customer.id===customerId)
            ?previous:[...previous,{id:customerId,name:value.customer.name}]);
          setSites(value.sites.map(site=>({id:site.site_id,name:site.site_name})));
        })
        .catch(cause=>setError((cause as Error).message));
    }else{
      setCustomerName('');
      required<Site[]>('/sites').then(value=>setSites(value??[])).catch(cause=>setError((cause as Error).message));
    }
    setSiteId(canRead?(initialSite??''):'');
    setPreview(null);
  },[customerId,initialSite,canRead]);

  useEffect(()=>{
    if(kinds.length&&!kinds.some(item=>item.slug===kind))setKind(kinds[0].slug);
  },[kinds,kind]);

  useEffect(()=>{if(tab==='releases'&&canRead)void loadReleases();},[tab,canRead,loadReleases]);
  useEffect(()=>{if(tab==='portal'&&canPortal)void loadPortalCustomers();},[tab,canPortal,loadPortalCustomers]);
  useEffect(()=>{if(tab==='overview'&&canRead)void loadOverview();},[tab,canRead,loadOverview]);
  useEffect(()=>{if(tab==='access'&&canManageAccess)void loadAccess();},[tab,canManageAccess,loadAccess]);

  async function createRelease(event:FormEvent){
    event.preventDefault();setError('');setSuccess('');
    if(!customerId){setError('Bitte einen Kunden auswählen.');return;}
    if(!preview){setError('Bitte zuerst eine Vorschau laden.');return;}
    setLoading(true);
    try{
      const created=await required<{id:string;row_count:number}>('/customer-reports/releases',{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({title,kind,customer_id:customerId,filters:{
          from:preview.filter.from,to:preview.filter.to,site_id:preview.filter.site_id,
          customer_id:preview.filter.customer_id,q:preview.filter.q,
          sort:preview.filter.sort,order:preview.filter.order,
          page:1,page_size:preview.filter.page_size,
        }}),
      });
      setSuccess(`Entwurf mit ${formatNumber(created.row_count)} Nachweisen angelegt. Eine Freigabe steht noch aus.`);
      setReason('');
      if(canRead)await loadReleases();
      setTab('releases');
    }catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  }

  async function action(id:string,name:'submit'|'approve'|'reject'|'revoke'){
    const reportTitle=detail?.id===id?detail.title
      :releases.find(item=>item.id===id)?.title??portalReleases.find(item=>item.id===id)?.title??'dieser Bericht';
    if(name==='reject'||name==='revoke'){
      if(reason.trim().length<3){setError('Bitte eine Begründung mit mindestens 3 Zeichen angeben.');return;}
    }
    const confirmation={
      submit:`Bericht „${reportTitle}“ zur Freigabe einreichen? Danach prüft eine zweite Person den Schnappschuss.`,
      approve:`Bericht „${reportTitle}“ freigeben? Er wird anschließend im Kundenportal sichtbar.`,
      reject:`Bericht „${reportTitle}“ zurückgeben? Begründung: ${reason.trim()}`,
      revoke:`Freigabe von „${reportTitle}“ widerrufen? Der Bericht wird aus dem Kundenportal entfernt. Begründung: ${reason.trim()}`,
    }[name];
    if(!window.confirm(confirmation))return;
    setError('');setSuccess('');setLoading(true);
    try{
      await api(`/customer-reports/releases/${encodeURIComponent(id)}/${name}`,{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify(name==='reject'||name==='revoke'?{reason}:{}),
      });
      setSuccess(name==='approve'?'Der Kundenbericht ist freigegeben und im Kundenportal sichtbar.'
        :name==='submit'?'Der Bericht wurde zur Freigabe eingereicht.'
        :name==='reject'?'Der Bericht wurde zurückgegeben.':'Die Freigabe wurde widerrufen.');
      setReason('');
      await loadReleases();
      if(detail?.id===id)await openDetail(id);
      if(canPortal)void loadPortal(portalCustomerIdRef.current);
    }catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  }

  async function openDetail(id:string){
    setError('');setLoading(true);
    try{
      const [value,history]=await Promise.all([
        required<ReleaseDetail>(`/customer-reports/releases/${encodeURIComponent(id)}`),
        required<{history:HistoryEntry[]}>(`/customer-reports/releases/${encodeURIComponent(id)}/history`),
      ]);
      setDetail(value);setDetailHistory(history.history??[]);
    }catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  }
  async function openPortalDetail(id:string){
    setError('');setLoading(true);
    try{setPortalDetail(await required<PortalDetail>(`/customer-portal/releases/${encodeURIComponent(id)}`));}
    catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  }

  function retry(){
    setError('');
    if(tab==='releases'&&canRead)void loadReleases();
    else if(tab==='portal'&&canPortal)void loadPortalCustomers();
    else if(tab==='overview'&&canRead)void loadOverview();
    else if(tab==='access'&&canManageAccess)void loadAccess();
  }

  if(!canRead&&!canPortal&&!canManageAccess)return <section><h2>Kundenberichte</h2><p>{commonText.noPermission}</p></section>;

  const currentIntegrity=overview?.integrity??DEFAULT_INTEGRITY;
  const integrityTotal=Number(overview?.total??0);
  const integrityProgress=integrityTotal>0?Math.min(100,Math.round((currentIntegrity.checked/integrityTotal)*100)):0;
  const exportBlockers=detail?[
    ...(detail.status!=='approved'?['Nur freigegebene Berichte dürfen exportiert werden.']:[]),
    ...(detail.integrity_status!=='gueltig'?['Die Snapshot-Integrität ist nicht gültig.']:[]),
    ...(!detail.data_basis_current?['Die Datenbasis hat sich seit dem Snapshot verändert.']:[]),
  ]:[];
  const exportReady=Boolean(canExport&&detail&&exportBlockers.length===0);

  const rowColumns=[
    {key:'occurred_at',label:'Zeitpunkt',render:(row:Row)=>formatDateTime(row.occurred_at)},
    {key:'site_name',label:'Objekt',render:(row:Row)=>row.site_name??commonText.notAvailable},
    {key:'category',label:'Kategorie',render:(row:Row)=>row.category},
    {key:'label',label:'Bezeichnung',render:(row:Row)=>row.label},
    {key:'status',label:'Status',render:(row:Row)=><Badge tone="neutral">{row.status}</Badge>},
    {key:'metric',label:'Kennzahl',render:(row:Row)=>formatNumber(row.metric)},
  ];

  return <section className="customer-report-page">
    <h2>Kundenberichte und Nachweise</h2>
    <p>Echte Nachweise aus den Fachmodulen werden mit gespeicherter Datenbasis geprüft, freigegeben und erst danach im Kundenportal bereitgestellt.</p>
    <nav className="employee-tabs" aria-label="Bereiche der Kundenberichte">
      {canRead&&<button type="button" className={tab==='overview'?'active':''} onClick={()=>setTab('overview')}>Übersicht</button>}
      {canRead&&<button type="button" className={tab==='create'?'active':''} onClick={()=>setTab('create')}>Bericht erstellen</button>}
      {canRead&&<button type="button" className={tab==='releases'?'active':''} onClick={()=>setTab('releases')}>Entwürfe und Freigaben</button>}
      {canPortal&&<button type="button" className={tab==='portal'?'active':''} onClick={()=>setTab('portal')}>Kundenportal</button>}
      {canManageAccess&&<button type="button" className={tab==='access'?'active':''} onClick={()=>setTab('access')}>Portalzugriff</button>}
    </nav>
    {error&&<ErrorState message={error} onRetry={retry}/>}
    {success&&<p className="customer-report-success" role="status">{success}</p>}
    {loading&&<LoadingSkeleton rows={3}/>}

    {tab==='overview'&&canRead&&<Section id="customer-report-overview" title="Managementübersicht"
      description="Kennzahlen aus vorhandenen Freigaben; keine zweite Reporting-Datenbank und keine simulierten Werte."
      actions={<button type="button" className="ops-secondary" disabled={loading} onClick={()=>void runIntegrityCheck()}>Integritätsprüfung starten</button>}>
      {overview&&<>
        <Metrics items={[
          {label:'Berichte gesamt',value:overview.total},
          {label:'Nachweise',value:overview.row_total},
          {label:'Kunden',value:overview.customer_count},
          {label:'Offene Berichtsprozesse',value:overview.open_cases??0,hint:overview.metric_definitions?.offene_berichtsprozesse},
          {label:'Auffällige Snapshots',value:overview.notable_snapshots??0,hint:overview.metric_definitions?.auffällig},
          {label:'In Prüfung',value:overview.pending_review},
          {label:'Integritätsabweichungen',value:overview.integrity_issues??'–',
            hint:overview.integrity?.status==='not_started'?'Noch keine Integritätsprüfung durchgeführt':undefined},
          {label:'Veraltete Snapshots',value:overview.outdated_snapshots??'–',
            hint:overview.integrity?.status==='not_started'?'Noch keine Integritätsprüfung durchgeführt':undefined},
        ]}/>
        <div className="customer-report-integrity">
          <div className="customer-report-integrity-head">
            <strong>Integritätsprüfung</strong>{integrityBadge(currentIntegrity)}
          </div>
          <div className="customer-report-progress">
            <div className="customer-report-progress-track" aria-hidden="true"><span style={{width:`${integrityProgress}%`}}/></div>
            <span>Geprüft: {formatNumber(currentIntegrity.checked)} / {formatNumber(integrityTotal)}</span>
          </div>
          <p className="muted">Letzter erfolgreicher Lauf: {currentIntegrity.last_success_at
            ?formatDateTime(currentIntegrity.last_success_at):'Kein erfolgreicher Lauf'}{currentIntegrity.started_at
            ?` · Lauf gestartet ${formatDateTime(currentIntegrity.started_at)}`:''}</p>
        </div>
        <div className="customer-report-overview-grid">
          <StatusChart summary={{total:overview.total,closed:0,open:0,notable:0,
            by_status:overview.by_status??{},by_category:overview.by_kind??{},by_site:{},
            completeness_percent:null,completeness_note:null}} caption="Freigabestatus"/>
          <div className="customer-report-chart">
            <strong>Nachweisarten</strong>
            {Object.entries(overview.by_kind??{}).map(([label,value])=><div className="customer-report-chart-row" key={label}>
              <span>{label}</span><b>{formatNumber(value)}</b>
            </div>)}
          </div>
        </div>
        {overview.completeness_label&&<p className="muted">Datenfeld-Vollständigkeit: {overview.completeness_label}</p>}
        {overview.metric_definitions&&<dl className="customer-report-definitions">
          {Object.entries(overview.metric_definitions).map(([key,text])=><div key={key}>
            <dt>{key}</dt><dd>{text}</dd>
          </div>)}
        </dl>}
        <ResponsiveTable<Release&{integrity_valid:boolean;data_basis_current:boolean}> columns={[
          {key:'title',label:'Bericht',render:row=><strong>{row.title}</strong>},
          {key:'status',label:'Status',render:row=><Badge tone={STATUS_TONE[row.status]??'neutral'}>{STATUS_LABEL[row.status]??row.status}</Badge>},
          {key:'integrity',label:'Integrität',render:row=><Badge tone={row.integrity_valid?'good':'critical'}>{row.integrity_valid?'Gültig':'Abweichung'}</Badge>},
          {key:'current',label:'Datenbasis',render:row=><Badge tone={row.data_basis_current?'good':'warning'}>{row.data_basis_current?'Aktuell':'Veraltet'}</Badge>},
          {key:'snapshot',label:'Snapshot',render:row=>snapshotLabel(row.snapshot_at)},
          {key:'data_version',label:'Datenversion',render:row=>row.data_version??'–'},
          {key:'rows',label:'Nachweise',render:row=>formatNumber(row.row_count)},
        ]} rows={overview.recent??[]} rowKey={row=>row.id}
          empty="Noch keine Freigaben vorhanden." caption="Letzte Kundenberichte"/>
      </>}
      {!overview&&!loading&&!error&&<EmptyState>Die Managementübersicht enthält noch keine Daten.</EmptyState>}
    </Section>}

    {tab==='create'&&canRead&&<>
      <Section id="customer-report-filter" title="Bericht vorbereiten" description="Filter, Sortierung und Zeitraum werden serverseitig auf echte Fachdaten angewendet.">
        <ol className="customer-report-steps">
          <li><span>1</span> Filter und Zeitraum festlegen</li>
          <li><span>2</span> Vorschau mit Kennzahlen prüfen</li>
          <li><span>3</span> Entwurf anlegen und durch eine zweite Person freigeben</li>
        </ol>
        <form onSubmit={createRelease} className="customer-report-form">
          {canWrite&&<label>Titel
            <input value={title} onChange={event=>setTitle(event.target.value)} minLength={3} maxLength={160} required placeholder="Nachweisbericht November"/>
          </label>}
          <label>Nachweisart
            <select value={kind} onChange={event=>{setKind(event.target.value);setPreview(null);}}>
              {(kinds.length?kinds:[{slug:'control-walks',label:'Kontrollgänge'},{slug:'watchbook',label:'Wachbuch'},
                {slug:'alarms',label:'Alarme'},{slug:'incidents',label:'Einsätze'}]).map(item=>
                <option key={item.slug} value={item.slug}>{item.label}</option>)}
            </select>
          </label>
          <label>Kunde
            <select value={customerId} onChange={event=>setCustomerId(event.target.value)}>
              <option value="">Kundenübergreifend (nur Vorschau)</option>
              {customers.map(customer=><option key={customer.id} value={customer.id}>{customer.name}</option>)}
            </select>
          </label>
          <label>Objekt
            <select value={siteId} onChange={event=>{setSiteId(event.target.value);setPreview(null);}}>
              <option value="">{customerId?'Alle verknüpften Kundenobjekte':'Alle freigegebenen Objekte'}</option>
              {sites.map(site=><option key={site.id} value={site.id}>{site.name}</option>)}
            </select>
          </label>
          <label>Von<input type="date" value={from} max={to||today} onChange={event=>{setFrom(event.target.value);setPreview(null);}}/></label>
          <label>Bis<input type="date" value={to} min={from||undefined} max={today} onChange={event=>{setTo(event.target.value);setPreview(null);}}/></label>
          <label>Suche<input value={q} onChange={event=>{setQ(event.target.value);setPreview(null);}} placeholder="Objekt, Kategorie oder Bezeichnung"/></label>
          <label>Sortierung
            <select value={sort} onChange={event=>{setSort(event.target.value);setPreview(null);}}>
              <option value="occurred_at">Zeitpunkt</option><option value="site_name">Objekt</option>
              <option value="category">Kategorie</option><option value="label">Bezeichnung</option>
              <option value="status">Status</option>
            </select>
          </label>
          <label>Richtung
            <select value={order} onChange={event=>{setOrder(event.target.value);setPreview(null);}}>
              <option value="desc">Absteigend</option><option value="asc">Aufsteigend</option>
            </select>
          </label>
          <button type="button" onClick={()=>void loadPreview()}>Vorschau laden</button>
          {canWrite&&<button type="submit" disabled={loading||!preview}>Entwurf anlegen</button>}
        </form>
      </Section>
      {customerName&&<p>Berichtsbereich des Kunden <strong>{customerName}</strong>; die Auswertung berücksichtigt nur verknüpfte Objekte.</p>}
      {preview&&<Section id="customer-report-preview" title="Vorschau" description={`${formatNumber(preview.filter.total)} ${preview.metric_label} im gewählten Zeitraum. Ohne Freigabe keine Kundenweitergabe.`}>
        {preview.summary&&<Metrics items={[
          {label:'Nachweise',value:preview.summary.total},
          {label:'Abgeschlossene Nachweise',value:preview.summary.closed},
          {label:'Nicht abgeschlossene Nachweise',value:preview.summary.open},
          {label:'Auffällige Nachweise',value:preview.summary.notable},
          {label:'Datenfeld-Vollständigkeit',value:preview.summary.completeness_percent===null?'–':`${preview.summary.completeness_percent} %`},
        ]}/>}
        {preview.summary&&<StatusChart summary={preview.summary} caption="Statusverteilung der Vorschau"/>}
        <ComparisonNote comparison={preview.comparison}/>
        <ResponsiveTable columns={rowColumns} rows={preview.rows} rowKey={row=>row.id}
          empty="Keine Nachweise im gewählten Zeitraum." caption="Vorschau der Nachweise aus den Fachtabellen"/>
        <Pagination page={preview.filter.page} pages={preview.filter.page_count} total={preview.filter.total}
          onChange={page=>{setPreview({...preview,filter:{...preview.filter,page}});
            const params=new URLSearchParams(queryString());params.set('page',String(page));
            void required<Preview>(`/customer-reports/preview/${kind}?${params.toString()}`)
              .then(setPreview).catch(cause=>setError((cause as Error).message));}}
          label="Nachweise"/>
      </Section>}
      <p className="muted">Datumsangaben werden in Europe/Berlin ausgewertet. DIN 77200 ist ausschließlich ein Dokumentationsprofil, keine Zertifizierungs- oder Rechtsaussage.</p>
    </>}

    {tab==='releases'&&canRead&&<Section id="customer-report-releases" title="Entwürfe und Freigaben"
      description="Freigaben erfolgen durch eine andere Person und nur mit nachvollziehbarer Datenbasis.">
      <ResponsiveTable<Release> columns={[
        {key:'title',label:'Bericht',render:row=><strong>{row.title}</strong>},
        {key:'customer',label:'Kunde',render:row=>row.customer_name??row.customer_id},
        {key:'kind',label:'Nachweisart',render:row=>row.kind_label},
        {key:'status',label:'Status',render:row=><Badge tone={STATUS_TONE[row.status]??'neutral'}>{STATUS_LABEL[row.status]??row.status}</Badge>},
        {key:'period',label:'Zeitraum',render:row=>`${formatDate(row.from)} – ${formatDate(row.to)}`},
        {key:'rows',label:'Nachweise',render:row=>formatNumber(row.row_count)},
        {key:'integrity',label:'Integrität',render:row=>row.integrity_status
          ?<Badge tone={row.integrity_status==='gueltig'?'good':'critical'}>{row.integrity_status==='gueltig'?'Gültig':'Abweichung'}</Badge>
          :<Badge tone="neutral">Nicht geprüft</Badge>},
        {key:'actions',label:'Aktion',render:row=><button type="button" onClick={()=>void openDetail(row.id)}>Details</button>},
      ]} rows={releases} rowKey={row=>row.id} empty="Noch keine Kundenberichte angelegt."
        caption="Gespeicherte Kundenberichte des Mandanten"/>
    </Section>}

    {tab==='portal'&&canPortal&&<Section id="customer-report-portal" title="Kundenportal"
      description="Schreibgeschützte Ansicht ausschließlich freigegebener eigener Berichte. Exporte sind hier bewusst nicht verfügbar.">
      <p className="customer-report-readonly">Nur freigegebene Schnappschüsse. Die Kundenidentität wird serverseitig aus Ihrem Konto abgeleitet; die Kundenauswahl filtert nur bereits erteilte Zugriffe und erweitert keine Berechtigung.</p>
      {portalInternal?<p className="muted">Interne Ansicht: Die sichtbaren Berichte ergeben sich aus Ihrem Zugriffsbereich; eine Kundenauswahl ist nicht erforderlich.</p>
        :<label className="customer-report-portal-selector">Kundenauswahl (Kundenportal)
          <select value={portalCustomerId} disabled={loading} onChange={event=>selectPortalCustomer(event.target.value)}>
            <option value="">Alle meine Kunden</option>
            {portalCustomers.map(customer=><option key={customer.id} value={customer.id}>{customer.name}</option>)}
          </select>
        </label>}
      {portalCustomersLoaded&&!portalInternal&&!portalCustomers.length&&
        <p className="muted">Für Ihr Portalkonto sind derzeit keine aktiven Kunden verknüpft.</p>}
      <ResponsiveTable<Release> columns={[
        {key:'title',label:'Bericht',render:row=><strong>{row.title}</strong>},
        {key:'customer',label:'Kunde',render:row=>row.customer_name??row.customer_id},
        {key:'kind',label:'Nachweisart',render:row=>row.kind_label},
        {key:'period',label:'Zeitraum',render:row=>`${formatDate(row.from)} – ${formatDate(row.to)}`},
        {key:'rows',label:'Nachweise',render:row=>formatNumber(row.row_count)},
        {key:'actions',label:'Aktion',render:row=><button type="button" onClick={()=>void openPortalDetail(row.id)}>Öffnen</button>},
      ]} rows={portalReleases} rowKey={row=>row.id}
        empty="Für diesen Kunden liegen keine freigegebenen Berichte vor."
        caption="Freigegebene Kundenberichte"/>
      <p className="muted">Interne Notizen, Bewertungen und Personaldaten werden im Kundenportal nicht angezeigt.</p>
    </Section>}

    {detail&&<Modal title={detail.title} subtitle={`${detail.kind_label} · ${STATUS_LABEL[detail.status]??detail.status}`}
      onClose={()=>setDetail(null)} wide>
      <dl className="ops-meta-list">
        <div className="ops-meta"><dt>Kunde</dt><dd>{detail.customer_name??detail.customer_id}</dd></div>
        <div className="ops-meta"><dt>Zeitraum</dt><dd>{formatDate(detail.from)} – {formatDate(detail.to)}</dd></div>
        <div className="ops-meta"><dt>Nachweise</dt><dd>{formatNumber(detail.row_count)}</dd></div>
        <div className="ops-meta"><dt>Datenbasis</dt><dd>{detail.data_basis_current?'Aktuell':'Seit dem Entwurf verändert'}</dd></div>
        <div className="ops-meta"><dt>Integrität</dt><dd>{detail.integrity_status==='gueltig'?'SHA-256 gültig':detail.integrity_status??'Nicht geprüft'}</dd></div>
        <div className="ops-meta"><dt>Datenstand</dt><dd>{snapshotLabel(detail.snapshot_at)}{detail.data_version?` · Datenversion ${detail.data_version}`:''}</dd></div>
        <div className="ops-meta"><dt>Fingerprint</dt><dd><code>{detail.fingerprint.slice(0,16)}…</code></dd></div>
        {detail.submitted_at&&<div className="ops-meta"><dt>Eingereicht</dt><dd>{formatDateTime(detail.submitted_at)}</dd></div>}
        {detail.reviewed_at&&<div className="ops-meta"><dt>Geprüft</dt><dd>{formatDateTime(detail.reviewed_at)}</dd></div>}
        {detail.approved_at&&<div className="ops-meta"><dt>Freigegeben</dt><dd>{formatDateTime(detail.approved_at)}</dd></div>}
        {detail.approval_note&&<div className="ops-meta"><dt>Freigabenotiz</dt><dd>{detail.approval_note}</dd></div>}
        {detail.rejected_reason&&<div className="ops-meta"><dt>Grund der Rückgabe</dt><dd>{detail.rejected_reason}</dd></div>}
        {detail.revoked_reason&&<div className="ops-meta"><dt>Grund des Widerrufs</dt><dd>{detail.revoked_reason}</dd></div>}
      </dl>
      {detail.summary&&<>
        <Metrics items={[
          {label:'Abgeschlossene Nachweise',value:detail.summary.closed},
          {label:'Nicht abgeschlossene Nachweise',value:detail.summary.open},
          {label:'Auffällige Nachweise',value:detail.summary.notable},
          {label:'Datenfeld-Vollständigkeit',value:detail.summary.completeness_percent===null?'–':`${detail.summary.completeness_percent} %`},
        ]}/>
        <StatusChart summary={detail.summary} caption="Statusverteilung der Freigabe"/>
      </>}
      <ComparisonNote comparison={detail.comparison}/>
      {detailHistory.length>0&&<div className="customer-report-history">
        <strong>Statushistorie</strong>
        <ol>{detailHistory.map(entry=><li key={entry.version}>
          <span>{formatDateTime(entry.created_at)}</span>
          <Badge tone={STATUS_TONE[entry.to_status]??'neutral'}>{STATUS_LABEL[entry.to_status]??entry.to_status}</Badge>
          <small>Version {entry.version}{entry.reason?` · ${entry.reason}`:''}{entry.note?` · ${entry.note}`:''}</small>
        </li>)}</ol>
      </div>}
      <ResponsiveTable columns={rowColumns} rows={detail.rows} rowKey={row=>row.id}
        empty="Keine Nachweise in freigegebener Datenbasis." caption="Freigegebene Nachweise"/>
      {(canApprove||canWrite)&&<label>Begründung für Rückgabe oder Widerruf
        <textarea value={reason} onChange={event=>setReason(event.target.value)} maxLength={500} rows={2}/>
      </label>}
      <div className="ops-section-actions">
        {canWrite&&(detail.status==='draft'||detail.status==='rejected')&&<button type="button" disabled={loading||!detail.data_basis_current} onClick={()=>void action(detail.id,'submit')}>Zur Freigabe einreichen</button>}
        {canApprove&&detail.status==='in_review'&&<button type="button" disabled={loading} onClick={()=>void action(detail.id,'approve')}>Freigeben</button>}
        {canApprove&&detail.status==='in_review'&&<button type="button" className="ops-secondary" disabled={loading||reason.trim().length<3} onClick={()=>void action(detail.id,'reject')}>Zurückgeben</button>}
        {canApprove&&detail.status==='approved'&&<button type="button" className="ops-secondary" disabled={loading||reason.trim().length<3} onClick={()=>void action(detail.id,'revoke')}>Freigabe widerrufen</button>}
        {canExport&&!exportReady&&<p className="customer-report-warning">Export nicht verfügbar: {exportBlockers.join(' ')}</p>}
        {exportReady&&(['csv','pdf','xlsx'] as const).map(format=>
          <button key={format} type="button" className="ops-secondary"
            onClick={()=>window.open(exportUrl(detail.id,format),'_blank','noopener,noreferrer')}>
            {format.toUpperCase()} exportieren
          </button>)}
      </div>
    </Modal>}

    {portalDetail&&<Modal title={portalDetail.title} subtitle={`${portalDetail.kind_label} · freigegeben am ${formatDate(portalDetail.approved_at)}`}
      onClose={()=>setPortalDetail(null)} wide>
      <p className="muted">Schreibgeschützt. Exportfunktionen sind im Kundenportal nicht enthalten.</p>
      {portalDetail.export_allowed===false&&<p className="customer-report-warning" role="status">Export ist für diesen Bericht nicht freigegeben.</p>}
      <dl className="ops-meta-list">
        <div className="ops-meta"><dt>Zeitraum</dt><dd>{formatDate(portalDetail.from)} – {formatDate(portalDetail.to)}</dd></div>
        <div className="ops-meta"><dt>Nachweise</dt><dd>{formatNumber(portalDetail.row_count)}</dd></div>
        <div className="ops-meta"><dt>Datenstand</dt><dd>{snapshotLabel(portalDetail.snapshot_at)}{portalDetail.data_version?` · Datenversion ${portalDetail.data_version}`:''}</dd></div>
      </dl>
      {portalDetail.summary&&<StatusChart summary={portalDetail.summary} caption="Statusverteilung"/>}
      <ResponsiveTable columns={rowColumns} rows={portalDetail.rows} rowKey={row=>row.id}
        empty="Keine Nachweise im freigegebenen Zeitraum." caption="Freigegebene Nachweise"/>
    </Modal>}
    {tab==='access'&&canManageAccess&&<Section id="customer-report-access" title="Kundenportalzugriff"
      description="Serverseitig seitweise Zuordnungen aus dem eigenen Mandanten; Suche und Statusfilter wirken in der Datenbank.">
      <div className="customer-report-access-filters">
        <label>Zugriffe durchsuchen
          <input type="search" value={accessSearch} placeholder="E-Mail, Kunde oder ID"
            onChange={event=>{setAccessSearch(event.target.value);setAccessPage(1);}}/>
        </label>
        <label>Statusfilter
          <select value={accessStatus} onChange={event=>{setAccessStatus(event.target.value);setAccessPage(1);}}>
            <option value="">Alle Status</option>
            <option value="active">Aktiv</option>
            <option value="disabled">Deaktiviert</option>
          </select>
        </label>
      </div>
      {accessLoading&&<LoadingSkeleton rows={3}/>}
      {!accessLoading&&<ResponsiveTable<PortalAccess> columns={[
        {key:'email',label:'Benutzer',render:row=><strong>{row.email}</strong>},
        {key:'customer',label:'Kunde',render:row=>row.customer_name},
        {key:'status',label:'Status',render:row=><Badge tone={row.status==='active'?'good':'critical'}>
          {row.status==='active'?'Aktiv':'Deaktiviert'}</Badge>},
        {key:'sites',label:'Objekte',render:row=>formatNumber(row.allowed_site_ids.length)},
        {key:'updated',label:'Geändert',render:row=>formatDateTime(row.updated_at)},
      ]} rows={access} rowKey={row=>row.id}
        empty="Keine Zugriffszuordnungen für diese Suche." caption="Kundenportalzuordnungen"/>}
      <Pagination page={accessPage} pages={accessPages} total={accessTotal}
        onChange={setAccessPage} label="Zuordnungen"/>
    </Section>}
    {!detail&&!portalDetail&&loading&&<p>{commonText.loading}</p>}
    {!releases.length&&tab==='releases'&&!loading&&<EmptyState>Noch keine Kundenberichte angelegt.</EmptyState>}
    {!portalReleases.length&&tab==='portal'&&!loading&&<EmptyState>Keine freigegebenen Berichte vorhanden.</EmptyState>}
  </section>;
}

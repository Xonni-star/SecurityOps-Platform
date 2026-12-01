import {FormEvent,useCallback,useEffect,useRef,useState} from 'react';
import {api,csrf,hasPermission} from '../lib/api';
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
  report_type?:string;report_type_label?:string;report_number?:string|null;version_no?:number;
  customer_id:string;customer_name:string|null;row_count:number;fingerprint:string;
  from:string|null;to:string|null;site_id:string|null;created_by:string;created_at:string;
  approved_by:string|null;approved_at:string|null;rejected_reason:string|null;
  revoked_reason:string|null;filters:Record<string,unknown>;
  integrity_status?:string;export_version?:number;snapshot_at?:string|null;data_version?:string|null;
  submitted_at?:string|null;reviewed_at?:string|null;approval_note?:string|null;
  sent_at?:string|null;archived_at?:string|null;template_id?:string|null;
  template_version?:number|null;document_id?:string|null;settings?:Record<string,unknown>;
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
type Branding={
  company_name:string;primary_color:string;accent_color:string;header_text:string;footer_text:string;
  contact_name:string;contact_email:string;logo_data_url:string|null;
};
type ReportType={
  slug:string;code:string;label:string;description:string;source_kind:string;
  default_period:string;default_sections:string[];
};
type ReportSection={key:string;label:string};
type Template={
  id:string;name:string;customer_id:string|null;report_type:string;status:string;version:number;
  is_default:boolean;branding:Branding|Record<string,unknown>;sections:string[];
  config:{branding:Branding;sections:string[]};created_at:string;updated_at:string;
};
type TemplateResponse={templates:Template[];total:number;page:number;page_size:number;page_count:number};
type Schedule={
  id:string;name:string;customer_id:string;customer_name?:string;site_id:string|null;site_name?:string|null;
  report_type:string;template_id:string|null;title_template:string;frequency:string;hour:number;minute:number;
  weekday:number|null;day_of_month:number|null;timezone:string;period_mode:string;responsible_user_id:string|null;
  requires_approval:boolean;auto_send:boolean;delivery_channel:string;delivery_recipient:string|null;
  enabled:boolean;next_run_at:string|null;last_run_at:string|null;last_status:string|null;last_error:string|null;
  run_count?:number;created_at:string;
};
type ScheduleRun={
  id:string;status:string;period_from:string;period_to:string;release_id:string|null;
  attempts:number;error_message:string|null;started_at:string|null;finished_at:string|null;created_at:string;
};
type Delivery={
  id:string;release_id:string;channel:string;recipient:string|null;status:string;error_message:string|null;
  metadata:Record<string,unknown>;created_at:string;sent_at:string|null;
  title?:string;report_number?:string|null;customer_id?:string;customer_name?:string|null;
};
type Dashboard={
  total:number;drafts:number;in_review:number;approved:number;sent:number;archived:number;
  failed:number;scheduled:number;overdue:number;last_created_at:string|null;
  by_status:Record<string,number>;by_type:Record<string,number>;templates_active:number;
  recent:Release[];metric_definitions:Record<string,string>;
};
type GeneratorResult={id:string;status:string;row_count:number;report_number:string;version_no:number;
  series_id:string;template_id:string|null;template_version:number|null;summary?:Summary};

const STATUS_LABEL:Record<string,string>={
  draft:'Entwurf',in_review:'In Prüfung',approved:'Freigegeben',rejected:'Abgelehnt',
  revoked:'Widerrufen',sent:'Versendet',archived:'Archiviert',
};
const STATUS_TONE:Record<string,'neutral'|'info'|'warning'|'good'|'critical'>={
  draft:'neutral',in_review:'info',approved:'good',rejected:'critical',revoked:'critical',
  sent:'good',archived:'neutral',
};
const CHANNEL_LABEL:Record<string,string>={
  portal:'Kundenportal',download:'Download',email:'E-Mail',internal:'Interne Bereitstellung',
};
const FREQUENCY_LABEL:Record<string,string>={
  daily:'Täglich',weekly:'Wöchentlich',monthly:'Monatlich',individual:'Individuell',
};
const PERIOD_LABEL:Record<string,string>={
  previous_day:'Vortag',previous_week:'Vorwoche',previous_month:'Vormonat',
  rolling_30d:'Letzte 30 Tage',current_period:'Laufender Monat',
};
const DEFAULT_INTEGRITY:Integrity={
  status:'not_started',checked:0,unchecked:0,failed:0,outdated:0,complete:false,
  started_at:null,checked_at:null,last_success_at:null,run_id:null,
};
const DEFAULT_BRANDING:Branding={
  company_name:'',primary_color:'#123b5d',accent_color:'#0e7c78',header_text:'',
  footer_text:'Vertraulich · Nur für den benannten Kunden',contact_name:'',contact_email:'',logo_data_url:null,
};
const exportUrl=(id:string,format:'csv'|'pdf'|'xlsx')=>
  `/api/v1/customer-reports/releases/${encodeURIComponent(id)}/export?format=${format}`;
const pdfUrl=(id:string,preview=false)=>
  `/api/v1/customer-reports/releases/${encodeURIComponent(id)}/pdf${preview?'?preview=1':''}`;
const today=berlinToday();
async function required<T>(path:string,options:RequestInit={}):Promise<T>{
  const value=await api<T>(path,options);
  if(value===undefined)throw new Error(commonText.requestFailed);
  return value;
}
async function pdfBlob(path:string,body?:unknown):Promise<Blob>{
  const response=await fetch(path,{
    method:'POST',credentials:'include',
    headers:{'Content-Type':'application/json','x-csrf-token':csrf()},
    body:JSON.stringify(body??{}),
  });
  if(!response.ok){
    let message:string=commonText.requestFailed;
    try{const payload=await response.json() as {error?:string};if(payload.error)message=payload.error;}catch{/* PDF-Fehler ohne JSON */}
    throw new Error(message);
  }
  return response.blob();
}
function showBlob(blob:Blob){
  const url=URL.createObjectURL(blob);
  window.open(url,'_blank','noopener,noreferrer');
  window.setTimeout(()=>URL.revokeObjectURL(url),60_000);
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
function BarList({values,caption}:{values:Record<string,number>;caption:string}){
  const entries=Object.entries(values??{}).sort((a,b)=>b[1]-a[1]);
  const max=Math.max(1,...entries.map(([,value])=>value));
  return <div className="customer-report-chart">
    <strong>{caption}</strong>
    {entries.length?entries.map(([label,value])=><div className="customer-report-chart-row" key={label}>
      <span>{STATUS_LABEL[label]??label}</span>
      <div className="customer-report-chart-track"><span style={{width:`${(value/max)*100}%`}}/></div>
      <b>{formatNumber(value)}</b>
    </div>):<p className="muted">Keine Daten vorhanden.</p>}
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

type Tab='dashboard'|'releases'|'create'|'templates'|'schedules'|'deliveries'|'approvals'|'portal'|'archive'|'access';

export function CustomerReports(){
  const [searchParams]=useSearchParams();
  const initialCustomer=searchParams.get('customer_id');
  const initialSite=searchParams.get('site_id');
  const canRead=hasPermission('customer_reports:read')||hasPermission('customer_reports:write')||hasPermission('customer_reports:approve');
  const canWrite=hasPermission('customer_reports:write');
  const canApprove=hasPermission('customer_reports:approve');
  const canExport=hasPermission('customer_reports:export');
  const canTemplates=hasPermission('customer_reports:templates');
  const canSend=hasPermission('customer_reports:send');
  const canArchive=hasPermission('customer_reports:archive');
  const canAutomate=hasPermission('customer_reports:automate');
  const canDelivery=hasPermission('customer_reports:delivery');
  const canPortal=hasPermission('customer_portal:read');
  const canManageAccess=hasPermission('account_security:manage');

  const [tab,setTab]=useState<Tab>(
    canRead?'dashboard':canPortal?'portal':canManageAccess?'access':'dashboard');
  const [types,setTypes]=useState<ReportType[]>([]);
  const [sections,setSections]=useState<ReportSection[]>([]);
  const [kinds,setKinds]=useState<Kind[]>([]);
  const [customers,setCustomers]=useState<Customer[]>([]);
  const [sites,setSites]=useState<Site[]>([]);
  const [customerName,setCustomerName]=useState('');
  const [title,setTitle]=useState('');
  const [kind,setKind]=useState('incidents');
  const [reportType,setReportType]=useState('daily');
  const [templateId,setTemplateId]=useState('');
  const [customerId,setCustomerId]=useState(canRead?(initialCustomer??''):'');
  const [siteId,setSiteId]=useState(canRead?(initialSite??''):'');
  const [from,setFrom]=useState('');
  const [to,setTo]=useState('');
  const [q,setQ]=useState('');
  const [generatorStep,setGeneratorStep]=useState(1);
  const [preview,setPreview]=useState<Preview|null>(null);
  const [pdfPreviewing,setPdfPreviewing]=useState(false);

  const [releases,setReleases]=useState<Release[]>([]);
  const [releaseTotal,setReleaseTotal]=useState(0);
  const [releasePage,setReleasePage]=useState(1);
  const [releasePages,setReleasePages]=useState(1);
  const [releaseSearch,setReleaseSearch]=useState('');
  const [releaseStatus,setReleaseStatus]=useState('');
  const [releaseSort,setReleaseSort]=useState('updated_at');
  const [releaseOrder,setReleaseOrder]=useState('desc');

  const [dashboard,setDashboard]=useState<Dashboard|null>(null);
  const [templates,setTemplates]=useState<Template[]>([]);
  const [templatePage,setTemplatePage]=useState(1);
  const [templatePages,setTemplatePages]=useState(1);
  const [templateTotal,setTemplateTotal]=useState(0);
  const [editingTemplate,setEditingTemplate]=useState<Template|null>(null);
  const [templateEditorOpen,setTemplateEditorOpen]=useState(false);
  const [templateForm,setTemplateForm]=useState({
    name:'',customer_id:'',report_type:'daily',is_default:false,
    company_name:DEFAULT_BRANDING.company_name,primary_color:DEFAULT_BRANDING.primary_color,
    accent_color:DEFAULT_BRANDING.accent_color,header_text:'',footer_text:DEFAULT_BRANDING.footer_text,
    contact_name:'',contact_email:'',logo_data_url:'',sections:['summary','distribution','evidence'] as string[],
  });
  const [schedules,setSchedules]=useState<Schedule[]>([]);
  const [editingSchedule,setEditingSchedule]=useState<Schedule|null>(null);
  const [scheduleEditorOpen,setScheduleEditorOpen]=useState(false);
  const [scheduleRuns,setScheduleRuns]=useState<{schedule:Schedule;runs:ScheduleRun[]}|null>(null);
  const [scheduleForm,setScheduleForm]=useState({
    name:'',customer_id:'',site_id:'',report_type:'daily',template_id:'',title_template:'Kundenbericht {zeitraum}',
    frequency:'monthly',hour:8,minute:0,weekday:1,day_of_month:1,timezone:'Europe/Berlin',
    period_mode:'previous_month',requires_approval:true,auto_send:false,delivery_channel:'portal',
    delivery_recipient:'',enabled:true,
  });
  const [deliveries,setDeliveries]=useState<Delivery[]>([]);
  const [deliveryTotal,setDeliveryTotal]=useState(0);
  const [deliveryPage,setDeliveryPage]=useState(1);
  const [deliveryPages,setDeliveryPages]=useState(1);
  const [deliveryStatus,setDeliveryStatus]=useState('');
  const [deliveryChannel,setDeliveryChannel]=useState('');
  const [archiveReleases,setArchiveReleases]=useState<Release[]>([]);
  const [approvalReleases,setApprovalReleases]=useState<Release[]>([]);
  const [sendTarget,setSendTarget]=useState<ReleaseDetail|null>(null);
  const [sendForm,setSendForm]=useState({channel:'portal',recipient:'',note:''});
  const [detailDeliveries,setDetailDeliveries]=useState<Delivery[]>([]);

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
    params.set('sort','occurred_at');
    params.set('order','desc');
    if(preview){
      params.set('page',String(preview.filter.page));
      params.set('page_size',String(preview.filter.page_size));
    }
    return params.toString();
  },[from,to,siteId,customerId,q,preview]);

  const loadPreview=useCallback(async(previewKind=kind)=>{
    setLoading(true);setError('');
    try{
      const value=await required<Preview>(`/customer-reports/preview/${encodeURIComponent(previewKind)}?${queryString()}`);
      setPreview(value);
      return true;
    }catch(cause){setError((cause as Error).message);return false;}
    finally{setLoading(false);}
  },[kind,queryString]);

  const loadReleases=useCallback(async()=>{
    setLoading(true);setError('');
    try{
      const params=new URLSearchParams({page:String(releasePage),page_size:'25',sort:releaseSort,order:releaseOrder});
      if(releaseSearch.trim())params.set('q',releaseSearch.trim());
      if(releaseStatus)params.set('status',releaseStatus);
      const legacy=releasePage===1&&!releaseSearch.trim()&&!releaseStatus&&
        releaseSort==='updated_at'&&releaseOrder==='desc';
      const value=await required<{releases:Release[];total?:number;page?:number;page_count?:number}>(
        `/customer-reports/releases${legacy?'':`?${params.toString()}`}`);
      setReleases(value.releases??[]);
      setReleaseTotal(Number(value.total??value.releases?.length??0));
      setReleasePages(Number(value.page_count??1));
    }catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  },[releasePage,releaseSearch,releaseStatus,releaseSort,releaseOrder]);

  const loadDashboard=useCallback(async()=>{
    setLoading(true);setError('');
    try{
      const [p5,management]=await Promise.all([
        required<Dashboard>('/customer-reports/dashboard'),
        required<Overview>('/customer-reports/management/overview').catch(()=>null),
      ]);
      setDashboard(p5);
      if(management)setOverview(management);
      return true;
    }catch(cause){setError((cause as Error).message);return false;}
    finally{setLoading(false);}
  },[]);

  const loadTypes=useCallback(async()=>{
    try{
      const value=await required<{types:ReportType[];sections:ReportSection[]}>('/customer-reports/types');
      setTypes(value.types??[]);
      setSections(value.sections??[]);
      if(value.types?.length)setReportType(current=>
        value.types.some(type=>type.slug===current)?current:value.types[0].slug);
    }catch(cause){setError((cause as Error).message);}
  },[]);

  const loadTemplates=useCallback(async()=>{
    setLoading(true);setError('');
    try{
      const value=await required<TemplateResponse>(
        `/customer-reports/templates?page=${templatePage}&page_size=25`);
      setTemplates(value.templates??[]);
      setTemplateTotal(Number(value.total??0));
      setTemplatePages(Number(value.page_count??1));
    }catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  },[templatePage]);

  /* Vorlagenauswahl im Generator: lädt ohne den globalen Ladezustand zu setzen,
   * damit der geführte Generator nicht bei jedem Tabwechsel flackert. */
  const loadTemplateOptions=useCallback(async()=>{
    try{
      const value=await required<TemplateResponse>('/customer-reports/templates?page=1&page_size=100');
      setTemplates(value.templates??[]);
    }catch{/* Vorlagen sind optional; der Standard des Typs bleibt verfügbar. */}
  },[]);

  const loadSchedules=useCallback(async()=>{
    setLoading(true);setError('');
    try{
      const value=await required<{schedules:Schedule[]}>('/customer-reports/schedules');
      setSchedules(value.schedules??[]);
    }catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  },[]);

  const loadDeliveries=useCallback(async()=>{
    setLoading(true);setError('');
    try{
      const params=new URLSearchParams({page:String(deliveryPage),page_size:'25'});
      if(deliveryStatus)params.set('status',deliveryStatus);
      if(deliveryChannel)params.set('channel',deliveryChannel);
      const value=await required<{deliveries:Delivery[];total:number;page_count:number}>(
        `/customer-reports/deliveries?${params.toString()}`);
      setDeliveries(value.deliveries??[]);
      setDeliveryTotal(Number(value.total??0));
      setDeliveryPages(Number(value.page_count??1));
    }catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  },[deliveryPage,deliveryStatus,deliveryChannel]);

  const loadArchive=useCallback(async()=>{
    setLoading(true);setError('');
    try{
      const value=await required<{releases:Release[]}>('/customer-reports/archive');
      setArchiveReleases(value.releases??[]);
    }catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  },[]);

  const loadApprovals=useCallback(async()=>{
    setLoading(true);setError('');
    try{
      const [approved,sent]=await Promise.all([
        required<{releases:Release[]}>('/customer-reports/releases?status=approved&page=1&page_size=50'),
        required<{releases:Release[]}>('/customer-reports/releases?status=sent&page=1&page_size=50'),
      ]);
      setApprovalReleases([...(approved.releases??[]),...(sent.releases??[])]);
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

  async function runIntegrityCheck(){
    setError('');setSuccess('');
    try{
      await required('/customer-reports/management/integrity/check?wait=false',{method:'POST',body:'{}'});
    }catch(cause){
      setError(`Integritätsprüfung konnte nicht gestartet werden: ${(cause as Error).message}`);
      return;
    }
    const refreshed=await loadDashboard();
    if(refreshed)setSuccess('Integritätsprüfung gestartet. Der aktuelle Fortschritt steht in der Übersicht; der Lauf läuft im Hintergrund weiter.');
  }

  useEffect(()=>{
    if(!canRead)return;
    void loadTypes();
    required<{kinds:Kind[]}>('/customer-reports/kinds').then(value=>setKinds(value.kinds??[])).catch(()=>{});
    if(canWrite)required<Customer[]>('/customers?pageSize=100').then(value=>setCustomers(previous=>{
      const merged=[...(value??[])];
      for(const customer of previous)if(!merged.some(item=>item.id===customer.id))merged.push(customer);
      return merged;
    })).catch(()=>{});
  },[canRead,canWrite,loadTypes]);

  useEffect(()=>{
    if(!canRead)return;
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
  useEffect(()=>{if(tab==='dashboard'&&canRead)void loadDashboard();},[tab,canRead,loadDashboard]);
  useEffect(()=>{if(tab==='templates'&&canRead)void loadTemplates();},[tab,canRead,loadTemplates]);
  useEffect(()=>{if(tab==='create'&&canRead&&!templates.length)void loadTemplateOptions();},
    [tab,canRead,templates.length,loadTemplateOptions]);
  useEffect(()=>{if(tab==='schedules'&&canRead)void loadSchedules();},[tab,canRead,loadSchedules]);
  useEffect(()=>{if(tab==='deliveries'&&canDelivery)void loadDeliveries();},[tab,canDelivery,loadDeliveries]);
  useEffect(()=>{if(tab==='archive'&&canRead)void loadArchive();},[tab,canRead,loadArchive]);
  useEffect(()=>{if(tab==='approvals'&&canRead)void loadApprovals();},[tab,canRead,loadApprovals]);
  useEffect(()=>{if(tab==='access'&&canManageAccess)void loadAccess();},[tab,canManageAccess,loadAccess]);

  const selectedType=types.find(type=>type.slug===reportType);
  const sourceKind=selectedType?.source_kind??'combined';

  async function generate(event:FormEvent){
    event.preventDefault();setError('');setSuccess('');
    if(!customerId){setError('Bitte einen Kunden auswählen.');return;}
    if(!title.trim()){setError('Bitte einen Titel angeben.');return;}
    setLoading(true);
    try{
      const created=await required<GeneratorResult>('/customer-reports/releases/generate',{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({title:title.trim(),customer_id:customerId,report_type:reportType,
          site_id:siteId||null,from:from||undefined,to:to||undefined,q:q.trim()||undefined,
          template_id:templateId||null}),
      });
      setSuccess(`Entwurf ${created.report_number} mit ${formatNumber(created.row_count)} Nachweisen und Version ${created.version_no} angelegt. Eine Freigabe steht noch aus.`);
      setPreview(null);setGeneratorStep(1);
      setTab('releases');setReleasePage(1);
      await loadReleases();
    }catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  }

  async function openDataPreview(){
    setError('');setSuccess('');
    const ok=await loadPreview(sourceKind);
    if(ok)setGeneratorStep(3);
  }

  async function openGeneratorPdf(){
    if(!customerId||!title.trim()){setError('Bitte Kunde und Titel angeben.');return;}
    setPdfPreviewing(true);setError('');
    try{
      const blob=await pdfBlob('/api/v1/customer-reports/releases/pdf-preview',{
        title:title.trim(),customer_id:customerId,report_type:reportType,
        site_id:siteId||null,from:from||undefined,to:to||undefined,q:q.trim()||undefined,
        template_id:templateId||null,
      });
      showBlob(blob);setGeneratorStep(4);
    }catch(cause){setError((cause as Error).message);}
    finally{setPdfPreviewing(false);}
  }

  async function action(id:string,name:'submit'|'approve'|'reject'|'revoke'){
    const reportTitle=detail?.id===id?detail.title
      :releases.find(item=>item.id===id)?.title??'dieser Bericht';
    if(name==='reject'||name==='revoke'){
      if(reason.trim().length<3){setError('Bitte eine Begründung mit mindestens 3 Zeichen angeben.');return;}
    }
    const confirmation={
      submit:`Bericht „${reportTitle}“ zur Freigabe einreichen? Danach prüft eine zweite Person den Schnappschuss.`,
      approve:`Bericht „${reportTitle}“ freigeben? Er wird anschließend im Kundenportal sichtbar.`,
      reject:`Bericht „${reportTitle}“ ablehnen? Begründung: ${reason.trim()}`,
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
        :name==='reject'?'Der Bericht wurde abgelehnt und kann überarbeitet werden.':'Die Freigabe wurde widerrufen.');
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
      const [value,history,deliveriesValue]=await Promise.all([
        required<ReleaseDetail>(`/customer-reports/releases/${encodeURIComponent(id)}`),
        required<{history:HistoryEntry[]}>(`/customer-reports/releases/${encodeURIComponent(id)}/history`),
        canDelivery?required<{deliveries:Delivery[]}>(`/customer-reports/releases/${encodeURIComponent(id)}/deliveries`).catch(()=>null):Promise.resolve(null),
      ]);
      setDetail(value);setDetailHistory(history.history??[]);
      setDetailDeliveries(deliveriesValue?.deliveries??[]);
    }catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  }
  async function openPortalDetail(id:string){
    setError('');setLoading(true);
    try{setPortalDetail(await required<PortalDetail>(`/customer-portal/releases/${encodeURIComponent(id)}`));}
    catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  }

  async function archiveRelease(release:Release){
    if(!window.confirm(`Bericht „${release.title}“ archivieren? Der freigegebene Snapshot bleibt unverändert.`))return;
    setError('');setSuccess('');setLoading(true);
    try{
      await required(`/customer-reports/releases/${encodeURIComponent(release.id)}/archive`,{
        method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
      setSuccess('Der Bericht wurde archiviert.');
      await loadReleases();
      if(detail?.id===release.id)await openDetail(release.id);
    }catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  }

  async function newVersion(release:Release){
    if(!window.confirm(`Neue Version von „${release.title}“ als Entwurf anlegen? Die bestehende Version bleibt unverändert.`))return;
    setError('');setSuccess('');setLoading(true);
    try{
      const created=await required<{id:string;report_number:string;version_no:number}>(
        `/customer-reports/releases/${encodeURIComponent(release.id)}/new-version`,{
          method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
      setSuccess(`Neue Version ${created.version_no} (${created.report_number}) als Entwurf angelegt.`);
      await loadReleases();
    }catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  }

  function openSend(release:ReleaseDetail){
    setSendTarget(release);
    setSendForm({channel:'portal',recipient:'',note:''});
  }
  async function openSendById(id:string){
    setError('');setLoading(true);
    try{
      const value=await required<ReleaseDetail>(`/customer-reports/releases/${encodeURIComponent(id)}`);
      setDetail(value);
      openSend(value);
    }catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  }
  async function submitSend(event:FormEvent){
    event.preventDefault();
    if(!sendTarget)return;
    if(sendForm.channel==='email'&&!sendForm.recipient.trim()){
      setError('Für den E-Mail-Versand ist eine vorhandene Empfängeradresse erforderlich.');return;
    }
    setError('');setSuccess('');setLoading(true);
    try{
      const result=await required<{release_status:string;delivery?:Delivery;idempotent?:boolean}>(
        `/customer-reports/releases/${encodeURIComponent(sendTarget.id)}/send`,{
          method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({channel:sendForm.channel,
            recipient:sendForm.channel==='email'?sendForm.recipient.trim():undefined,
            note:sendForm.note.trim()||undefined}),
        });
      setSuccess(result.idempotent?'Der Bericht war bereits versendet; der letzte Zustellstatus wird angezeigt.'
        :`Bericht über ${CHANNEL_LABEL[sendForm.channel]??sendForm.channel} bereitgestellt.`);
      setSendTarget(null);
      if(detail?.id===sendTarget.id)await openDetail(sendTarget.id);
      await loadReleases();
    }catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  }

  function openTemplateForm(template?:Template){
    setEditingTemplate(template??null);
    setTemplateEditorOpen(true);
    if(template){
      const branding=template.config?.branding??DEFAULT_BRANDING;
      setTemplateForm({
        name:template.name,customer_id:template.customer_id??'',report_type:template.report_type,
        is_default:template.is_default,company_name:branding.company_name??'',
        primary_color:branding.primary_color??DEFAULT_BRANDING.primary_color,
        accent_color:branding.accent_color??DEFAULT_BRANDING.accent_color,
        header_text:branding.header_text??'',footer_text:branding.footer_text??'',
        contact_name:branding.contact_name??'',contact_email:branding.contact_email??'',
        logo_data_url:branding.logo_data_url??'',sections:template.config?.sections??[],
      });
    }else{
      const definition=types.find(type=>type.slug===reportType)??types[0];
      setTemplateForm({name:'',customer_id:customerId,report_type:definition?.slug??'daily',
        is_default:false,company_name:DEFAULT_BRANDING.company_name,
        primary_color:DEFAULT_BRANDING.primary_color,accent_color:DEFAULT_BRANDING.accent_color,
        header_text:'',footer_text:DEFAULT_BRANDING.footer_text,contact_name:'',contact_email:'',
        logo_data_url:'',sections:definition?.default_sections??['summary','distribution','evidence']});
    }
  }
  function readLogoFile(file:File){
    setError('');setSuccess('');
    if(file.type!=='image/png'){setError('Das Logo muss eine PNG-Datei sein.');return;}
    if(file.size>300*1024){setError('Das Logo darf höchstens 300 KB groß sein.');return;}
    const reader=new FileReader();
    reader.onload=()=>{
      if(typeof reader.result==='string')setTemplateForm(previous=>({...previous,logo_data_url:reader.result as string}));
    };
    reader.onerror=()=>setError('Das Logo konnte nicht gelesen werden.');
    reader.readAsDataURL(file);
  }
  async function saveTemplate(event:FormEvent){
    event.preventDefault();setError('');setSuccess('');
    if(templateForm.name.trim().length<3){setError('Der Vorlagenname benötigt mindestens 3 Zeichen.');return;}
    const payload={
      name:templateForm.name.trim(),customer_id:templateForm.customer_id||null,
      report_type:templateForm.report_type,is_default:templateForm.is_default,
      branding:{company_name:templateForm.company_name,primary_color:templateForm.primary_color,
        accent_color:templateForm.accent_color,header_text:templateForm.header_text,
        footer_text:templateForm.footer_text,contact_name:templateForm.contact_name,
        contact_email:templateForm.contact_email,
        logo_data_url:templateForm.logo_data_url.trim()||null},
      sections:templateForm.sections,
    };
    setLoading(true);
    try{
      if(editingTemplate){
        await required(`/customer-reports/templates/${encodeURIComponent(editingTemplate.id)}`,{
          method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
        setSuccess('Vorlage geändert. Bestehende Berichte behalten ihre eingefrorene Vorlagenversion.');
      }else{
        await required('/customer-reports/templates',{
          method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
        setSuccess('Vorlage angelegt.');
      }
      setTemplateEditorOpen(false);
      setEditingTemplate(null);
      await loadTemplates();
    }catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  }
  async function templateAction(template:Template,action:'duplicate'|'archive'|'default'|'preview'){
    setError('');setSuccess('');
    if(action==='preview'){
      setPdfPreviewing(true);
      try{
        const blob=await pdfBlob(`/api/v1/customer-reports/templates/${encodeURIComponent(template.id)}/preview`,{});
        showBlob(blob);
      }catch(cause){setError((cause as Error).message);}
      finally{setPdfPreviewing(false);}
      return;
    }
    if(action==='archive'&&!window.confirm(`Vorlage „${template.name}“ archivieren? Bestehende Berichte bleiben unverändert.`))return;
    setLoading(true);
    try{
      await required(`/customer-reports/templates/${encodeURIComponent(template.id)}/${action}`,{
        method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
      setSuccess(action==='duplicate'?'Vorlage dupliziert.':action==='archive'?'Vorlage archiviert.'
        :'Vorlage als Standard markiert.');
      await loadTemplates();
    }catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  }

  function openScheduleForm(schedule?:Schedule){
    setEditingSchedule(schedule??null);
    setScheduleEditorOpen(true);
    setScheduleForm(schedule?{
      name:schedule.name,customer_id:schedule.customer_id,site_id:schedule.site_id??'',
      report_type:schedule.report_type,template_id:schedule.template_id??'',
      title_template:schedule.title_template,frequency:schedule.frequency,hour:schedule.hour,
      minute:schedule.minute,weekday:schedule.weekday??1,day_of_month:schedule.day_of_month??1,
      timezone:schedule.timezone,period_mode:schedule.period_mode,
      requires_approval:schedule.requires_approval,auto_send:schedule.auto_send,
      delivery_channel:schedule.delivery_channel,delivery_recipient:schedule.delivery_recipient??'',
      enabled:schedule.enabled,
    }:{
      name:'',customer_id:customerId,site_id:siteId,report_type:reportType,template_id:'',
      title_template:'Kundenbericht {zeitraum}',frequency:'monthly',hour:8,minute:0,weekday:1,
      day_of_month:1,timezone:'Europe/Berlin',period_mode:'previous_month',requires_approval:true,
      auto_send:false,delivery_channel:'portal',delivery_recipient:'',enabled:true,
    });
  }
  async function saveSchedule(event:FormEvent){
    event.preventDefault();setError('');setSuccess('');
    if(!scheduleForm.customer_id){setError('Bitte einen Kunden auswählen.');return;}
    if(scheduleForm.auto_send&&!scheduleForm.requires_approval){
      setError('Automatischer Versand setzt eine Freigabepflicht voraus.');return;
    }
    if(scheduleForm.delivery_channel==='email'&&!scheduleForm.delivery_recipient.trim()){
      setError('Für E-Mail ist eine vorhandene Empfängeradresse erforderlich.');return;
    }
    const payload={
      name:scheduleForm.name.trim(),customer_id:scheduleForm.customer_id,
      site_id:scheduleForm.site_id||null,report_type:scheduleForm.report_type,
      template_id:scheduleForm.template_id||null,title_template:scheduleForm.title_template.trim(),
      frequency:scheduleForm.frequency,hour:Number(scheduleForm.hour),minute:Number(scheduleForm.minute),
      weekday:scheduleForm.frequency==='weekly'?Number(scheduleForm.weekday):null,
      day_of_month:scheduleForm.frequency==='monthly'?Number(scheduleForm.day_of_month):null,
      timezone:scheduleForm.timezone,period_mode:scheduleForm.period_mode,
      requires_approval:scheduleForm.requires_approval,auto_send:scheduleForm.auto_send,
      delivery_channel:scheduleForm.delivery_channel,
      delivery_recipient:scheduleForm.delivery_channel==='email'?scheduleForm.delivery_recipient.trim():null,
      enabled:scheduleForm.enabled,
    };
    setLoading(true);
    try{
      if(editingSchedule){
        await required(`/customer-reports/schedules/${encodeURIComponent(editingSchedule.id)}`,{
          method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
        setSuccess('Automatisierter Bericht geändert.');
      }else{
        await required('/customer-reports/schedules',{
          method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
        setSuccess('Automatisierter Bericht angelegt. Er erzeugt ausschließlich Entwürfe.');
      }
      setScheduleEditorOpen(false);
      setEditingSchedule(null);
      await loadSchedules();
    }catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  }
  async function toggleSchedule(schedule:Schedule){
    setError('');setSuccess('');
    try{
      await required(`/customer-reports/schedules/${encodeURIComponent(schedule.id)}`,{
        method:'PATCH',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({enabled:!schedule.enabled})});
      setSuccess(schedule.enabled?'Zeitplan deaktiviert.':'Zeitplan aktiviert.');
      await loadSchedules();
    }catch(cause){setError((cause as Error).message);}
  }
  async function openRuns(schedule:Schedule){
    setError('');setLoading(true);
    try{
      const value=await required<{runs:ScheduleRun[]}>(
        `/customer-reports/schedules/${encodeURIComponent(schedule.id)}/runs`);
      setScheduleRuns({schedule,runs:value.runs??[]});
    }catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  }
  async function runScheduleNow(schedule:Schedule){
    setError('');setSuccess('');setLoading(true);
    try{
      const run=await required<{status:string;release_id?:string;report_number?:string}>(
        `/customer-reports/schedules/${encodeURIComponent(schedule.id)}/run`,{
          method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
      setSuccess(run.status==='completed'
        ?`Lauf abgeschlossen: ${run.report_number??run.release_id??'Entwurf erzeugt'}.`
        :'Lauf wurde eingeplant.');
      await loadSchedules();
    }catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  }

  function retry(){
    setError('');
    if(tab==='releases'&&canRead)void loadReleases();
    else if(tab==='portal'&&canPortal)void loadPortalCustomers();
    else if(tab==='dashboard'&&canRead)void loadDashboard();
    else if(tab==='templates'&&canRead)void loadTemplates();
    else if(tab==='schedules'&&canRead)void loadSchedules();
    else if(tab==='deliveries'&&canDelivery)void loadDeliveries();
    else if(tab==='archive'&&canRead)void loadArchive();
    else if(tab==='approvals'&&canRead)void loadApprovals();
    else if(tab==='access'&&canManageAccess)void loadAccess();
  }

  if(!canRead&&!canPortal&&!canManageAccess)return <section><h2>Kundenberichte</h2><p>{commonText.noPermission}</p></section>;

  const currentIntegrity=overview?.integrity??DEFAULT_INTEGRITY;
  const integrityTotal=Number(overview?.total??0);
  const integrityProgress=integrityTotal>0?Math.min(100,Math.round((currentIntegrity.checked/integrityTotal)*100)):0;
  const exportBlockers=detail?[
    ...(detail.status!=='approved'&&detail.status!=='sent'?['Nur freigegebene Berichte dürfen exportiert werden.']:[]),
    ...(detail.integrity_status!=='gueltig'?['Die Snapshot-Integrität ist nicht gültig.']:[]),
    ...(!detail.data_basis_current?['Die Datenbasis hat sich seit dem Snapshot verändert.']:[]),
  ]:[];
  const exportReady=Boolean(canExport&&detail&&exportBlockers.length===0);
  const gradePercent=preview?.summary?.completeness_percent;
  const dataWarnings=[
    ...(preview&&preview.filter.total===0?['Im gewählten Zeitraum sind keine kundenfähigen Nachweise vorhanden.']:[]),
    ...(gradePercent!==null&&gradePercent!==undefined&&gradePercent<80
      ?[`Die Datenfeld-Vollständigkeit liegt bei ${gradePercent} %. Fehlende Angaben werden im PDF transparent gekennzeichnet.`]:[]),
    ...(preview&&preview.filter.total>10000?['Der Zeitraum umfasst sehr viele Nachweise; die Snapshot-Grenze kann erreicht werden.']:[]),
  ];

  const rowColumns=[
    {key:'occurred_at',label:'Zeitpunkt',render:(row:Row)=>formatDateTime(row.occurred_at)},
    {key:'site_name',label:'Objekt',render:(row:Row)=>row.site_name??commonText.notAvailable},
    {key:'category',label:'Kategorie',render:(row:Row)=>row.category},
    {key:'label',label:'Bezeichnung',render:(row:Row)=>row.label},
    {key:'status',label:'Status',render:(row:Row)=><Badge tone="neutral">{row.status}</Badge>},
    {key:'metric',label:'Kennzahl',render:(row:Row)=>formatNumber(row.metric)},
  ];
  const detailColumns=[
    {key:'occurred_at',label:'Zeitpunkt',render:(row:Row)=>formatDateTime(row.occurred_at)},
    {key:'site_name',label:'Objekt',render:(row:Row)=>row.site_name??commonText.notAvailable},
    {key:'category',label:'Kategorie',render:(row:Row)=>row.category},
    {key:'label',label:'Bezeichnung',render:(row:Row)=>row.label},
    {key:'status',label:'Status',render:(row:Row)=><Badge tone="neutral">{row.status}</Badge>},
    {key:'metric',label:'Kennzahl',render:(row:Row)=>formatNumber(row.metric)},
  ];

  return <section className="customer-report-page">
    <h2>Kundenberichte und Reporting-Center</h2>
    <p>Echte Nachweise aus den Fachmodulen werden als unveränderliche Snapshots geprüft, freigegeben, versioniert und erst danach für Kunden bereitgestellt.</p>
    <nav className="employee-tabs" aria-label="Bereiche des Reporting Centers">
      {canRead&&<button type="button" className={tab==='dashboard'?'active':''} onClick={()=>setTab('dashboard')}>Übersicht</button>}
      {canRead&&<button type="button" className={tab==='releases'?'active':''} onClick={()=>setTab('releases')}>Alle Berichte</button>}
      {canRead&&<button type="button" className={tab==='create'?'active':''} onClick={()=>setTab('create')}>Bericht erstellen</button>}
      {canRead&&<button type="button" className={tab==='templates'?'active':''} onClick={()=>setTab('templates')}>Berichtsvorlagen</button>}
      {canRead&&<button type="button" className={tab==='schedules'?'active':''} onClick={()=>setTab('schedules')}>Automatisierte Berichte</button>}
      {canDelivery&&<button type="button" className={tab==='deliveries'?'active':''} onClick={()=>setTab('deliveries')}>Versandhistorie</button>}
      {canRead&&<button type="button" className={tab==='approvals'?'active':''} onClick={()=>setTab('approvals')}>Kundenfreigaben</button>}
      {canPortal&&<button type="button" className={tab==='portal'?'active':''} onClick={()=>setTab('portal')}>Kundenportal</button>}
      {canRead&&<button type="button" className={tab==='archive'?'active':''} onClick={()=>setTab('archive')}>Archiv</button>}
      {canManageAccess&&<button type="button" className={tab==='access'?'active':''} onClick={()=>setTab('access')}>Portalzugriff</button>}
    </nav>
    {error&&<ErrorState message={error} onRetry={retry}/>}
    {success&&<p className="customer-report-success" role="status">{success}</p>}
    {loading&&<LoadingSkeleton rows={3}/>}

    {tab==='dashboard'&&canRead&&<>
      <Section id="customer-report-dashboard" title="Reporting-Übersicht"
        description="Kennzahlen ausschließlich aus vorhandenen Berichten, Freigaben, Versand- und Zeitplanläufen."
        actions={canApprove?<button type="button" className="ops-secondary" disabled={loading}
          onClick={()=>void runIntegrityCheck()}>Integritätsprüfung starten</button>:undefined}>
        {dashboard&&<>
          <Metrics items={[
            {label:'Berichte gesamt',value:dashboard.total},
            {label:'Entwürfe',value:dashboard.drafts,hint:dashboard.metric_definitions?.entwurf},
            {label:'Zur Freigabe',value:dashboard.in_review,hint:dashboard.metric_definitions?.in_pruefung},
            {label:'Freigegeben',value:dashboard.approved,hint:dashboard.metric_definitions?.freigegeben},
            {label:'Versendet',value:dashboard.sent,hint:dashboard.metric_definitions?.versendet},
            {label:'Fehlgeschlagen',value:dashboard.failed,hint:dashboard.metric_definitions?.fehlgeschlagen},
            {label:'Geplant',value:dashboard.scheduled,hint:dashboard.metric_definitions?.geplant},
            {label:'Überfällig',value:dashboard.overdue,hint:dashboard.metric_definitions?.ueberfaellig},
            {label:'Letzte Erstellung',value:dashboard.last_created_at?formatDateTime(dashboard.last_created_at):'–'},
            {label:'Aktive Vorlagen',value:dashboard.templates_active},
          ]}/>
          <div className="customer-report-overview-grid">
            <BarList values={dashboard.by_status??{}} caption="Berichte nach Status"/>
            <BarList values={dashboard.by_type??{}} caption="Berichte nach Typ"/>
          </div>
          <h4>Zuletzt bearbeitet</h4>
          <ResponsiveTable<Release> columns={[
            {key:'title',label:'Bericht',render:row=><strong>{row.title}</strong>},
            {key:'number',label:'Nummer',render:row=>row.report_number??'–'},
            {key:'type',label:'Typ',render:row=>row.report_type_label??row.report_type??row.kind_label},
            {key:'status',label:'Status',render:row=><Badge tone={STATUS_TONE[row.status]??'neutral'}>{STATUS_LABEL[row.status]??row.status}</Badge>},
            {key:'created',label:'Erstellt',render:row=>formatDateTime(row.created_at)},
            {key:'actions',label:'Aktion',render:row=><button type="button" className="ops-secondary" onClick={()=>void openDetail(row.id)}>Details</button>},
          ]} rows={dashboard.recent??[]} rowKey={row=>row.id} empty="Noch keine Berichte vorhanden."
            caption="Zuletzt bearbeitete Kundenberichte"/>
        </>}
        {overview&&<div className="customer-report-integrity">
          <div className="customer-report-integrity-head">
            <strong>Snapshot-Integrität (intern)</strong>{integrityBadge(currentIntegrity)}
          </div>
          <div className="customer-report-progress">
            <div className="customer-report-progress-track" aria-hidden="true"><span style={{width:`${integrityProgress}%`}}/></div>
            <span>Geprüft: {formatNumber(currentIntegrity.checked)} / {formatNumber(integrityTotal)}</span>
          </div>
          <p className="muted">Letzter erfolgreicher Lauf: {currentIntegrity.last_success_at
            ?formatDateTime(currentIntegrity.last_success_at):'Kein erfolgreicher Lauf'}. Diese technische Prüfung erscheint niemals im Kunden-PDF.</p>
          <div className="customer-report-overview-grid">
            <StatusChart summary={{total:overview.total,closed:0,open:0,notable:0,
              by_status:overview.by_status??{},by_category:overview.by_kind??{},by_site:{},
              completeness_percent:null,completeness_note:null}} caption="Freigabestatus"/>
            <BarList values={overview.by_kind??{}} caption="Nachweisarten"/>
          </div>
          {overview.completeness_label&&<p className="muted">Datenfeld-Vollständigkeit: {overview.completeness_label}</p>}
        </div>}
        {!dashboard&&!loading&&!error&&<EmptyState>Die Übersicht enthält noch keine Daten.</EmptyState>}
      </Section>
    </>}

    {tab==='create'&&canRead&&<>
      <Section id="customer-report-generator" title="Bericht erstellen"
        description="Geführter Generator mit Typ, Vorlage, Zeitraum, Datenprüfung und PDF-Vorschau vor dem Speichern.">
        <ol className="customer-report-steps" aria-label="Schritte des Berichtsgenerators">
          {['Typ & Zeitraum','Inhalte','Datenprüfung','PDF-Vorschau','Erstellen'].map((label,index)=>
            <li key={label} className={generatorStep===index+1?'active':generatorStep>index+1?'done':''}>
              <span>{index+1}</span>{label}
            </li>)}
        </ol>
        <form onSubmit={generate} className="customer-report-form">
          <label>Berichtstyp
            <select value={reportType} onChange={event=>{setReportType(event.target.value);setPreview(null);setGeneratorStep(1);}}>
              {(types.length?types:[{slug:'daily',code:'A',label:'Tagesbericht',description:'',source_kind:'combined',default_period:'previous_day',default_sections:[]}])
                .map(type=><option key={type.slug} value={type.slug}>{type.code} · {type.label}</option>)}
            </select>
          </label>
          <label>Vorlage
            <select value={templateId} onChange={event=>setTemplateId(event.target.value)}>
              <option value="">Standardvorlage des Typs</option>
              {templates.filter(template=>template.report_type===reportType&&template.status==='active')
                .map(template=><option key={template.id} value={template.id}>{template.name} (v{template.version})</option>)}
            </select>
          </label>
          {canWrite&&<label>Titel
            <input value={title} onChange={event=>setTitle(event.target.value)} minLength={3} maxLength={160}
              required placeholder="Kundenbericht November"/>
          </label>}
          <label>Kunde
            <select value={customerId} onChange={event=>{setCustomerId(event.target.value);setPreview(null);}}>
              <option value="">Bitte wählen</option>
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
          <label>Suche<input value={q} onChange={event=>{setQ(event.target.value);setPreview(null);}}
            placeholder="Objekt, Kategorie oder Bezeichnung"/></label>
          <button type="button" onClick={()=>void openDataPreview()}>Vorschau laden</button>
          {canWrite&&<button type="submit" disabled={loading||!customerId||!title.trim()}>Entwurf anlegen</button>}
        </form>
        {selectedType&&<p className="muted">{selectedType.description} Standardzeitraum: {PERIOD_LABEL[selectedType.default_period]??selectedType.default_period}. Datenquelle: {sourceKind}.</p>}
      </Section>
      {customerName&&<p>Berichtsbereich des Kunden <strong>{customerName}</strong>; die Auswertung berücksichtigt nur verknüpfte Objekte.</p>}
      {preview&&<>
        <Section id="customer-report-preview" title="Inhalte und Datenprüfung"
          description={`${formatNumber(preview.filter.total)} kundenfähige Nachweise im gewählten Zeitraum. Ohne Freigabe keine Kundenweitergabe.`}>
          {preview.summary&&<Metrics items={[
            {label:'Nachweise',value:preview.summary.total},
            {label:'Abgeschlossene Nachweise',value:preview.summary.closed},
            {label:'Nicht abgeschlossene Nachweise',value:preview.summary.open},
            {label:'Auffällige Nachweise',value:preview.summary.notable},
            {label:'Datenfeld-Vollständigkeit',value:preview.summary.completeness_percent===null?'–':`${preview.summary.completeness_percent} %`},
          ]}/>}
          <ComparisonNote comparison={preview.comparison}/>
          {dataWarnings.length?<ul className="customer-report-warnings">{dataWarnings.map(warning=>
            <li key={warning}>{warning}</li>)}</ul>
            :<p className="customer-report-comparison">Datenprüfung ohne Auffälligkeiten: Zeitraum, Kunde, Objekt und Pflichtfelder sind vollständig.</p>}
          <StatusChart summary={preview.summary??{total:0,closed:0,open:0,notable:0,by_status:{},
            by_category:{},by_site:{},completeness_percent:null,completeness_note:null}}
            caption="Statusverteilung der Vorschau"/>
          <ResponsiveTable columns={rowColumns} rows={preview.rows} rowKey={row=>row.id}
            empty="Keine Nachweise im gewählten Zeitraum." caption="Vorschau der Nachweise aus den Fachtabellen"/>
          <Pagination page={preview.filter.page} pages={preview.filter.page_count} total={preview.filter.total}
            onChange={page=>{setPreview({...preview,filter:{...preview.filter,page}});
              const params=new URLSearchParams(queryString());params.set('page',String(page));
              void required<Preview>(`/customer-reports/preview/${encodeURIComponent(sourceKind)}?${params.toString()}`)
                .then(setPreview).catch(cause=>setError((cause as Error).message));}}
            label="Nachweise"/>
          <div className="ops-section-actions">
            {canWrite&&<button type="button" className="ops-secondary" disabled={pdfPreviewing}
              onClick={()=>void openGeneratorPdf()}>{pdfPreviewing?'PDF wird erzeugt …':'PDF-Vorschau öffnen'}</button>}
            {canWrite&&<button type="button" disabled={loading||!customerId||!title.trim()}
              onClick={()=>void generate(new Event('submit') as unknown as FormEvent)}>Bericht erstellen und archivieren</button>}
          </div>
        </Section>
      </>}
      <p className="muted">Datumsangaben werden in Europe/Berlin ausgewertet. DIN 77200 ist ausschließlich ein Dokumentationsprofil, keine Zertifizierungs- oder Rechtsaussage. Interne Kommentare, Bewertungen und Integritätsdetails werden serverseitig ausgeschlossen.</p>
    </>}

    {tab==='releases'&&canRead&&<Section id="customer-report-releases" title="Alle Berichte"
      description="Filter, Sortierung und Seiten werden serverseitig angewendet. Freigaben erfolgen durch eine andere Person.">
      <div className="customer-report-access-filters">
        <label>Berichte durchsuchen
          <input type="search" value={releaseSearch} placeholder="Titel, Kunde oder Nummer"
            onChange={event=>{setReleaseSearch(event.target.value);setReleasePage(1);}}/>
        </label>
        <label>Status
          <select value={releaseStatus} onChange={event=>{setReleaseStatus(event.target.value);setReleasePage(1);}}>
            <option value="">Alle Status</option>
            {Object.entries(STATUS_LABEL).map(([value,label])=><option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label>Sortierung
          <select value={releaseSort} onChange={event=>setReleaseSort(event.target.value)}>
            <option value="updated_at">Zuletzt geändert</option>
            <option value="created_at">Erstellt</option>
            <option value="title">Titel</option>
            <option value="status">Status</option>
            <option value="report_type">Berichtstyp</option>
            <option value="row_count">Nachweise</option>
          </select>
        </label>
        <label>Richtung
          <select value={releaseOrder} onChange={event=>setReleaseOrder(event.target.value)}>
            <option value="desc">Absteigend</option><option value="asc">Aufsteigend</option>
          </select>
        </label>
      </div>
      <ResponsiveTable<Release> columns={[
        {key:'title',label:'Bericht',render:row=><strong>{row.title}</strong>},
        {key:'number',label:'Nummer',render:row=>row.report_number??'–'},
        {key:'customer',label:'Kunde',render:row=>row.customer_name??row.customer_id},
        {key:'type',label:'Typ',render:row=>row.report_type_label??row.kind_label},
        {key:'version',label:'Version',render:row=>`v${row.version_no??1}`},
        {key:'status',label:'Status',render:row=><Badge tone={STATUS_TONE[row.status]??'neutral'}>{STATUS_LABEL[row.status]??row.status}</Badge>},
        {key:'period',label:'Zeitraum',render:row=>row.from&&row.to?`${formatDate(row.from)} – ${formatDate(row.to)}`:'–'},
        {key:'rows',label:'Nachweise',render:row=>formatNumber(row.row_count)},
        {key:'actions',label:'Aktion',render:row=><button type="button" className="ops-secondary" onClick={()=>void openDetail(row.id)}>Details</button>},
      ]} rows={releases} rowKey={row=>row.id} empty="Noch keine Kundenberichte angelegt."
        caption="Gespeicherte Kundenberichte des Mandanten"/>
      <Pagination page={releasePage} pages={releasePages} total={releaseTotal}
        onChange={setReleasePage} label="Berichte"/>
    </Section>}

    {tab==='templates'&&canRead&&<Section id="customer-report-templates" title="Berichtsvorlagen"
      description="Kundenindividuelles Branding, Abschnitte und Standardzuordnung. Änderungen wirken nur auf neue Berichte."
      actions={canTemplates?<button type="button" onClick={()=>openTemplateForm()}>Vorlage anlegen</button>:undefined}>
      <ResponsiveTable<Template> columns={[
        {key:'name',label:'Vorlage',render:row=><strong>{row.name}{row.is_default&&<Badge tone="good">Standard</Badge>}</strong>},
        {key:'type',label:'Berichtstyp',render:row=>types.find(type=>type.slug===row.report_type)?.label??row.report_type},
        {key:'customer',label:'Kunde',render:row=>row.customer_id?customers.find(customer=>customer.id===row.customer_id)?.name??row.customer_id:'Mandantenweit'},
        {key:'version',label:'Version',render:row=>`v${row.version}`},
        {key:'sections',label:'Abschnitte',render:row=>formatNumber(row.config?.sections?.length??0)},
        {key:'status',label:'Status',render:row=><Badge tone={row.status==='active'?'good':'neutral'}>{row.status==='active'?'Aktiv':'Archiviert'}</Badge>},
        {key:'actions',label:'Aktionen',render:row=><div className="customer-report-inline-actions">
          {canTemplates&&row.status==='active'&&<button type="button" className="ops-secondary" onClick={()=>openTemplateForm(row)}>Bearbeiten</button>}
          <button type="button" className="ops-secondary" disabled={pdfPreviewing} onClick={()=>void templateAction(row,'preview')}>PDF testen</button>
          {canTemplates&&row.status==='active'&&<button type="button" className="ops-secondary" onClick={()=>void templateAction(row,'duplicate')}>Duplizieren</button>}
          {canTemplates&&row.status==='active'&&!row.is_default&&<button type="button" className="ops-secondary" onClick={()=>void templateAction(row,'default')}>Als Standard</button>}
          {canTemplates&&row.status==='active'&&<button type="button" className="ops-secondary" onClick={()=>void templateAction(row,'archive')}>Archivieren</button>}
        </div>},
      ]} rows={templates} rowKey={row=>row.id} empty="Noch keine eigenen Vorlagen. Der Standard des Berichtstyps wird verwendet."
        caption="Kundenindividuelle Berichtsvorlagen"/>
      <Pagination page={templatePage} pages={templatePages} total={templateTotal}
        onChange={setTemplatePage} label="Vorlagen"/>
    </Section>}

    {tab==='schedules'&&canRead&&<Section id="customer-report-schedules" title="Automatisierte Berichte"
      description="Zeitpläne erzeugen ausschließlich Entwürfe. Ohne Freigabepflicht kein Auto-Versand; DST-korrekt in Europe/Berlin."
      actions={canAutomate?<button type="button" onClick={()=>openScheduleForm()}>Zeitplan anlegen</button>:undefined}>
      <ResponsiveTable<Schedule> columns={[
        {key:'name',label:'Zeitplan',render:row=><strong>{row.name}</strong>},
        {key:'customer',label:'Kunde',render:row=>row.customer_name??row.customer_id},
        {key:'type',label:'Typ',render:row=>types.find(type=>type.slug===row.report_type)?.label??row.report_type},
        {key:'frequency',label:'Rhythmus',render:row=>`${FREQUENCY_LABEL[row.frequency]??row.frequency} · ${String(row.hour).padStart(2,'0')}:${String(row.minute).padStart(2,'0')}`},
        {key:'period',label:'Zeitraum',render:row=>PERIOD_LABEL[row.period_mode]??row.period_mode},
        {key:'next',label:'Nächster Lauf',render:row=>row.enabled&&row.next_run_at?formatDateTime(row.next_run_at):'Deaktiviert'},
        {key:'status',label:'Status',render:row=><Badge tone={row.enabled?"good":'neutral'}>{row.enabled?'Aktiv':'Deaktiviert'}</Badge>},
        {key:'auto',label:'Auto-Versand',render:row=>row.auto_send?<Badge tone="warning">Nach Freigabe</Badge>:<Badge tone="neutral">Nein</Badge>},
        {key:'actions',label:'Aktionen',render:row=><div className="customer-report-inline-actions">
          {canAutomate&&<button type="button" className="ops-secondary" onClick={()=>openScheduleForm(row)}>Bearbeiten</button>}
          {canAutomate&&<button type="button" className="ops-secondary" onClick={()=>void toggleSchedule(row)}>{row.enabled?'Deaktivieren':'Aktivieren'}</button>}
          <button type="button" className="ops-secondary" onClick={()=>void openRuns(row)}>Läufe</button>
          {canAutomate&&<button type="button" className="ops-secondary" onClick={()=>void runScheduleNow(row)}>Jetzt ausführen</button>}
        </div>},
      ]} rows={schedules} rowKey={row=>row.id} empty="Noch keine automatisierten Berichte."
        caption="Kundenbezogene automatisierte Berichte"/>
    </Section>}

    {tab==='deliveries'&&canDelivery&&<Section id="customer-report-deliveries" title="Versandhistorie"
      description="Empfänger, Kanal, Status, Fehler und Verantwortlicher aus realen Zustellungen. Keine erfundenen Adressen, keine öffentlichen URLs.">
      <div className="customer-report-access-filters">
        <label>Status
          <select value={deliveryStatus} onChange={event=>{setDeliveryStatus(event.target.value);setDeliveryPage(1);}}>
            <option value="">Alle Status</option>
            <option value="sent">Versendet</option>
            <option value="queued">In Warteschlange</option>
            <option value="failed">Fehlgeschlagen</option>
          </select>
        </label>
        <label>Kanal
          <select value={deliveryChannel} onChange={event=>{setDeliveryChannel(event.target.value);setDeliveryPage(1);}}>
            <option value="">Alle Kanäle</option>
            {Object.entries(CHANNEL_LABEL).map(([value,label])=><option key={value} value={value}>{label}</option>)}
          </select>
        </label>
      </div>
      <ResponsiveTable<Delivery> columns={[
        {key:'created',label:'Zeitpunkt',render:row=>formatDateTime(row.created_at)},
        {key:'title',label:'Bericht',render:row=><strong>{row.title??row.release_id}</strong>},
        {key:'number',label:'Nummer',render:row=>row.report_number??'–'},
        {key:'customer',label:'Kunde',render:row=>row.customer_name??row.customer_id??'–'},
        {key:'channel',label:'Kanal',render:row=>CHANNEL_LABEL[row.channel]??row.channel},
        {key:'recipient',label:'Empfänger',render:row=>row.recipient??'–'},
        {key:'status',label:'Status',render:row=><Badge tone={row.status==='sent'?'good':row.status==='failed'?'critical':'info'}>
          {row.status==='sent'?'Versendet':row.status==='failed'?'Fehlgeschlagen':'In Warteschlange'}</Badge>},
        {key:'error',label:'Fehler',render:row=>row.error_message??'–'},
      ]} rows={deliveries} rowKey={row=>row.id} empty="Noch keine Zustellungen vorhanden."
        caption="Versand- und Zustellhistorie"/>
      <Pagination page={deliveryPage} pages={deliveryPages} total={deliveryTotal}
        onChange={setDeliveryPage} label="Zustellungen"/>
    </Section>}

    {tab==='approvals'&&canRead&&<Section id="customer-report-approvals" title="Kundenfreigaben"
      description="Freigegebene und bereits versendete Berichte. Versand nur nach Freigabe und gültiger Snapshot-Integrität.">
      <ResponsiveTable<Release> columns={[
        {key:'title',label:'Bericht',render:row=><strong>{row.title}</strong>},
        {key:'number',label:'Nummer',render:row=>row.report_number??'–'},
        {key:'customer',label:'Kunde',render:row=>row.customer_name??row.customer_id},
        {key:'version',label:'Version',render:row=>`v${row.version_no??1}`},
        {key:'status',label:'Status',render:row=><Badge tone={STATUS_TONE[row.status]??'neutral'}>{STATUS_LABEL[row.status]??row.status}</Badge>},
        {key:'approved',label:'Freigegeben',render:row=>row.approved_at?formatDateTime(row.approved_at):'–'},
        {key:'sent',label:'Versendet',render:row=>row.sent_at?formatDateTime(row.sent_at):'–'},
        {key:'actions',label:'Aktionen',render:row=><div className="customer-report-inline-actions">
          <button type="button" className="ops-secondary" onClick={()=>void openDetail(row.id)}>Details</button>
          {canSend&&row.status==='approved'&&<button type="button" onClick={()=>void openSendById(row.id)}>Bereitstellen</button>}
        </div>},
      ]} rows={approvalReleases} rowKey={row=>row.id} empty="Keine freigegebenen Berichte vorhanden."
        caption="Freigegebene und versendete Kundenberichte"/>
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
        {key:'type',label:'Typ',render:row=>row.report_type_label??row.kind_label},
        {key:'period',label:'Zeitraum',render:row=>row.from&&row.to?`${formatDate(row.from)} – ${formatDate(row.to)}`:'–'},
        {key:'rows',label:'Nachweise',render:row=>formatNumber(row.row_count)},
        {key:'actions',label:'Aktion',render:row=><button type="button" className="ops-secondary" onClick={()=>void openPortalDetail(row.id)}>Öffnen</button>},
      ]} rows={portalReleases} rowKey={row=>row.id}
        empty="Für diesen Kunden liegen keine freigegebenen Berichte vor."
        caption="Freigegebene Kundenberichte"/>
      <p className="muted">Interne Notizen, Bewertungen, Hashes und Personaldaten werden im Kundenportal nicht angezeigt.</p>
    </Section>}

    {tab==='archive'&&canRead&&<Section id="customer-report-archive" title="Archiv"
      description="Archivierte Berichte mit Version, Zeitraum und DMS-Referenz. Freigegebene Snapshots bleiben unverändert.">
      <ResponsiveTable<Release> columns={[
        {key:'title',label:'Bericht',render:row=><strong>{row.title}</strong>},
        {key:'number',label:'Nummer',render:row=>row.report_number??'–'},
        {key:'customer',label:'Kunde',render:row=>row.customer_name??row.customer_id},
        {key:'version',label:'Version',render:row=>`v${row.version_no??1}`},
        {key:'period',label:'Zeitraum',render:row=>row.from&&row.to?`${formatDate(row.from)} – ${formatDate(row.to)}`:'–'},
        {key:'archived',label:'Archiviert',render:row=>row.archived_at?formatDateTime(row.archived_at):'–'},
        {key:'document',label:'DMS',render:row=>row.document_id?<Badge tone="good">Abgelegt</Badge>:<Badge tone="neutral">Nicht abgelegt</Badge>},
        {key:'actions',label:'Aktion',render:row=><button type="button" className="ops-secondary" onClick={()=>void openDetail(row.id)}>Details</button>},
      ]} rows={archiveReleases} rowKey={row=>row.id} empty="Noch keine archivierten Berichte."
        caption="Archivierte Kundenberichte"/>
    </Section>}

    {detail&&<Modal title={detail.title} subtitle={`${detail.report_type_label??detail.kind_label} · ${STATUS_LABEL[detail.status]??detail.status}`}
      onClose={()=>setDetail(null)} wide>
      <dl className="ops-meta-list">
        <div className="ops-meta"><dt>Nummer</dt><dd>{detail.report_number??'–'}</dd></div>
        <div className="ops-meta"><dt>Version</dt><dd>v{detail.version_no??1}</dd></div>
        <div className="ops-meta"><dt>Kunde</dt><dd>{detail.customer_name??detail.customer_id}</dd></div>
        <div className="ops-meta"><dt>Zeitraum</dt><dd>{detail.from&&detail.to?`${formatDate(detail.from)} – ${formatDate(detail.to)}`:'–'}</dd></div>
        <div className="ops-meta"><dt>Nachweise</dt><dd>{formatNumber(detail.row_count)}</dd></div>
        <div className="ops-meta"><dt>Datenbasis</dt><dd>{detail.data_basis_current?'Aktuell':'Seit dem Entwurf verändert'}</dd></div>
        <div className="ops-meta"><dt>Intern: Snapshot-Integrität</dt><dd>{detail.integrity_status==='gueltig'?'Gültig':detail.integrity_status??'Nicht geprüft'}</dd></div>
        <div className="ops-meta"><dt>Datenstand</dt><dd>{snapshotLabel(detail.snapshot_at)}</dd></div>
        <div className="ops-meta"><dt>DMS-Ablage</dt><dd>{detail.document_id?'Im DMS abgelegt':'Noch nicht abgelegt'}</dd></div>
        {detail.template_id&&<div className="ops-meta"><dt>Vorlage</dt><dd>{detail.template_id} · v{detail.template_version??1}</dd></div>}
        {detail.submitted_at&&<div className="ops-meta"><dt>Eingereicht</dt><dd>{formatDateTime(detail.submitted_at)}</dd></div>}
        {detail.approved_at&&<div className="ops-meta"><dt>Freigegeben</dt><dd>{formatDateTime(detail.approved_at)}</dd></div>}
        {detail.sent_at&&<div className="ops-meta"><dt>Versendet</dt><dd>{formatDateTime(detail.sent_at)}</dd></div>}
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
      {detailDeliveries.length>0&&<div className="customer-report-history">
        <strong>Versandhistorie</strong>
        <ol>{detailDeliveries.map(entry=><li key={entry.id}>
          <span>{formatDateTime(entry.created_at)}</span>
          <Badge tone={entry.status==='sent'?'good':entry.status==='failed'?'critical':'info'}>
            {entry.status==='sent'?'Versendet':entry.status==='failed'?'Fehlgeschlagen':'In Warteschlange'}</Badge>
          <small>{CHANNEL_LABEL[entry.channel]??entry.channel}{entry.recipient?` · ${entry.recipient}`:''}{entry.error_message?` · ${entry.error_message}`:''}</small>
        </li>)}</ol>
      </div>}
      <ResponsiveTable columns={detailColumns} rows={detail.rows} rowKey={row=>row.id}
        empty="Keine Nachweise in freigegebener Datenbasis." caption="Freigegebene Nachweise"/>
      {(canApprove||canWrite)&&<label>Begründung für Rückgabe oder Widerruf
        <textarea value={reason} onChange={event=>setReason(event.target.value)} maxLength={500} rows={2}/>
      </label>}
      <div className="ops-section-actions">
        {canWrite&&(detail.status==='draft'||detail.status==='rejected')&&<button type="button" disabled={loading||!detail.data_basis_current} onClick={()=>void action(detail.id,'submit')}>Zur Freigabe einreichen</button>}
        {canApprove&&detail.status==='in_review'&&<button type="button" disabled={loading} onClick={()=>void action(detail.id,'approve')}>Freigeben</button>}
        {canApprove&&detail.status==='in_review'&&<button type="button" className="ops-secondary" disabled={loading||reason.trim().length<3} onClick={()=>void action(detail.id,'reject')}>Ablehnen</button>}
        {canApprove&&detail.status==='approved'&&<button type="button" className="ops-secondary" disabled={loading||reason.trim().length<3} onClick={()=>void action(detail.id,'revoke')}>Freigabe widerrufen</button>}
        {canSend&&detail.status==='approved'&&<button type="button" onClick={()=>openSend(detail)}>Bereitstellen</button>}
        {canWrite&&['approved','sent','archived','revoked'].includes(detail.status)&&
          <button type="button" className="ops-secondary" disabled={loading} onClick={()=>void newVersion(detail)}>Neue Version</button>}
        {canArchive&&['approved','sent','revoked','rejected'].includes(detail.status)&&
          <button type="button" className="ops-secondary" disabled={loading} onClick={()=>void archiveRelease(detail)}>Archivieren</button>}
        <button type="button" className="ops-secondary" onClick={()=>window.open(pdfUrl(detail.id,detail.status!=='approved'&&detail.status!=='sent'),'_blank','noopener,noreferrer')}>
          Kunden-PDF {detail.status==='approved'||detail.status==='sent'?'öffnen':'als Vorschau öffnen'}
        </button>
        {canExport&&!exportReady&&<p className="customer-report-warning">Export nicht verfügbar: {exportBlockers.join(' ')}</p>}
        {exportReady&&(['csv','pdf','xlsx'] as const).map(format=>
          <button key={format} type="button" className="ops-secondary"
            onClick={()=>window.open(exportUrl(detail.id,format),'_blank','noopener,noreferrer')}>
            {format.toUpperCase()} exportieren
          </button>)}
      </div>
    </Modal>}

    {portalDetail&&<Modal title={portalDetail.title} subtitle={`${portalDetail.report_type_label??portalDetail.kind_label} · freigegeben am ${portalDetail.approved_at?formatDate(portalDetail.approved_at):'–'}`}
      onClose={()=>setPortalDetail(null)} wide>
      <p className="muted">Schreibgeschützt. Exportfunktionen sind im Kundenportal nicht enthalten.</p>
      {portalDetail.export_allowed===false&&<p className="customer-report-warning" role="status">Export ist für diesen Bericht nicht freigegeben.</p>}
      <dl className="ops-meta-list">
        <div className="ops-meta"><dt>Zeitraum</dt><dd>{portalDetail.from&&portalDetail.to?`${formatDate(portalDetail.from)} – ${formatDate(portalDetail.to)}`:'–'}</dd></div>
        <div className="ops-meta"><dt>Nachweise</dt><dd>{formatNumber(portalDetail.row_count)}</dd></div>
        <div className="ops-meta"><dt>Datenstand</dt><dd>{snapshotLabel(portalDetail.snapshot_at)}</dd></div>
      </dl>
      {portalDetail.summary&&<StatusChart summary={portalDetail.summary} caption="Statusverteilung"/>}
      <ResponsiveTable columns={rowColumns} rows={portalDetail.rows} rowKey={row=>row.id}
        empty="Keine Nachweise im freigegebenen Zeitraum." caption="Freigegebene Nachweise"/>
    </Modal>}

    {sendTarget&&<Modal title="Bericht bereitstellen" subtitle={sendTarget.title} onClose={()=>setSendTarget(null)}>
      <form onSubmit={submitSend} className="customer-report-form">
        <label>Kanal
          <select value={sendForm.channel} onChange={event=>setSendForm({...sendForm,channel:event.target.value})}>
            {Object.entries(CHANNEL_LABEL).map(([value,label])=><option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        {sendForm.channel==='email'&&<label>Vorhandene Empfängeradresse
          <input type="email" value={sendForm.recipient} required
            onChange={event=>setSendForm({...sendForm,recipient:event.target.value})}
            placeholder="Kundenadresse aus dem Kundenkonto"/>
        </label>}
        <label>Hinweis (intern)
          <input value={sendForm.note} maxLength={500}
            onChange={event=>setSendForm({...sendForm,note:event.target.value})}/>
        </label>
        <p className="muted">Der Versand wird mit Kanal, Empfänger, Status, Fehler und Verantwortlichem auditiert. Es werden keine öffentlichen URLs erzeugt.</p>
        <button type="submit" disabled={loading}>Jetzt bereitstellen</button>
      </form>
    </Modal>}

    {templateEditorOpen&&<Modal
      title={editingTemplate?`Vorlage bearbeiten: ${editingTemplate.name}`:'Neue Berichtsvorlage'}
      onClose={()=>{setTemplateEditorOpen(false);setEditingTemplate(null);}} wide>
      <form onSubmit={saveTemplate} className="customer-report-form">
        <label>Name<input value={templateForm.name} onChange={event=>setTemplateForm({...templateForm,name:event.target.value})} minLength={3} maxLength={160} required/></label>
        <label>Kunde
          <select value={templateForm.customer_id} onChange={event=>setTemplateForm({...templateForm,customer_id:event.target.value})}>
            <option value="">Mandantenweit</option>
            {customers.map(customer=><option key={customer.id} value={customer.id}>{customer.name}</option>)}
          </select>
        </label>
        <label>Berichtstyp
          <select value={templateForm.report_type} onChange={event=>setTemplateForm({...templateForm,report_type:event.target.value})}>
            {types.map(type=><option key={type.slug} value={type.slug}>{type.code} · {type.label}</option>)}
          </select>
        </label>
        <label>Firmenname<input value={templateForm.company_name} maxLength={160} onChange={event=>setTemplateForm({...templateForm,company_name:event.target.value})}/></label>
        <label>Primärfarbe<input type="color" value={templateForm.primary_color} onChange={event=>setTemplateForm({...templateForm,primary_color:event.target.value})}/></label>
        <label>Akzentfarbe<input type="color" value={templateForm.accent_color} onChange={event=>setTemplateForm({...templateForm,accent_color:event.target.value})}/></label>
        <label>Kopfzeile<input value={templateForm.header_text} maxLength={240} onChange={event=>setTemplateForm({...templateForm,header_text:event.target.value})}/></label>
        <label>Fußzeile<input value={templateForm.footer_text} maxLength={240} onChange={event=>setTemplateForm({...templateForm,footer_text:event.target.value})}/></label>
        <label>Ansprechpartner<input value={templateForm.contact_name} maxLength={160} onChange={event=>setTemplateForm({...templateForm,contact_name:event.target.value})}/></label>
        <label>Kontakt-E-Mail<input type="email" value={templateForm.contact_email} maxLength={180} onChange={event=>setTemplateForm({...templateForm,contact_email:event.target.value})}/></label>
        <label>Logo (PNG, max. 300 KB)
          <input type="file" accept="image/png"
            onChange={event=>{const file=event.target.files?.[0];if(file)readLogoFile(file);}}/>
        </label>
        {templateForm.logo_data_url&&<div className="customer-report-logo-preview">
          <img src={templateForm.logo_data_url} alt="Vorschau des Vorlagenlogos"/>
          <button type="button" className="ops-secondary"
            onClick={()=>setTemplateForm({...templateForm,logo_data_url:''})}>Logo entfernen</button>
        </div>}
        <label className="customer-report-check">
          <input type="checkbox" checked={templateForm.is_default} onChange={event=>setTemplateForm({...templateForm,is_default:event.target.checked})}/>
          Als Standard für diesen Berichtstyp
        </label>
        <fieldset className="customer-report-sections">
          <legend>Abschnitte</legend>
          {sections.map(section=><label key={section.key} className="customer-report-check">
            <input type="checkbox" checked={templateForm.sections.includes(section.key)}
              onChange={event=>setTemplateForm({...templateForm,sections:event.target.checked
                ?[...templateForm.sections,section.key]
                :templateForm.sections.filter(key=>key!==section.key)})}/>
            {section.label}
          </label>)}
        </fieldset>
        <div className="ops-section-actions">
          <button type="submit" disabled={loading}>Vorlage speichern</button>
          <button type="button" className="ops-secondary" onClick={()=>{setTemplateEditorOpen(false);setEditingTemplate(null);}}>Abbrechen</button>
        </div>
      </form>
    </Modal>}

    {scheduleRuns&&<Modal title={`Läufe: ${scheduleRuns.schedule.name}`} onClose={()=>setScheduleRuns(null)} wide>
      <ResponsiveTable<ScheduleRun> columns={[
        {key:'created',label:'Erstellt',render:row=>formatDateTime(row.created_at)},
        {key:'period',label:'Zeitraum',render:row=>`${formatDate(row.period_from)} – ${formatDate(row.period_to)}`},
        {key:'status',label:'Status',render:row=><Badge tone={row.status==='completed'?'good':row.status==='failed'?'critical':'info'}>{row.status}</Badge>},
        {key:'attempts',label:'Versuche',render:row=>formatNumber(row.attempts)},
        {key:'release',label:'Entwurf',render:row=>row.release_id??'–'},
        {key:'error',label:'Fehler',render:row=>row.error_message??'–'},
      ]} rows={scheduleRuns.runs} rowKey={row=>row.id} empty="Noch keine Läufe vorhanden."
        caption="Lauf- und Fehlerhistorie"/>
    </Modal>}

    {scheduleEditorOpen&&<Modal
      title={editingSchedule?`Zeitplan bearbeiten: ${editingSchedule.name}`:'Neuen automatisierten Bericht anlegen'}
      onClose={()=>{setScheduleEditorOpen(false);setEditingSchedule(null);}} wide>
      <form onSubmit={saveSchedule} className="customer-report-form">
        <label>Name<input value={scheduleForm.name} minLength={3} maxLength={160} required onChange={event=>setScheduleForm({...scheduleForm,name:event.target.value})}/></label>
        <label>Kunde
          <select value={scheduleForm.customer_id} onChange={event=>setScheduleForm({...scheduleForm,customer_id:event.target.value})}>
            <option value="">Bitte wählen</option>
            {customers.map(customer=><option key={customer.id} value={customer.id}>{customer.name}</option>)}
          </select>
        </label>
        <label>Objekt
          <select value={scheduleForm.site_id} onChange={event=>setScheduleForm({...scheduleForm,site_id:event.target.value})}>
            <option value="">Alle Kundenobjekte</option>
            {sites.map(site=><option key={site.id} value={site.id}>{site.name}</option>)}
          </select>
        </label>
        <label>Berichtstyp
          <select value={scheduleForm.report_type} onChange={event=>setScheduleForm({...scheduleForm,report_type:event.target.value})}>
            {types.map(type=><option key={type.slug} value={type.slug}>{type.code} · {type.label}</option>)}
          </select>
        </label>
        <label>Titelvorlage<input value={scheduleForm.title_template} minLength={3} maxLength={200} required onChange={event=>setScheduleForm({...scheduleForm,title_template:event.target.value})}/></label>
        <label>Rhythmus
          <select value={scheduleForm.frequency} onChange={event=>setScheduleForm({...scheduleForm,frequency:event.target.value})}>
            {Object.entries(FREQUENCY_LABEL).map(([value,label])=><option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label>Stunde<input type="number" min={0} max={23} value={scheduleForm.hour} onChange={event=>setScheduleForm({...scheduleForm,hour:Number(event.target.value)})}/></label>
        <label>Minute<input type="number" min={0} max={59} value={scheduleForm.minute} onChange={event=>setScheduleForm({...scheduleForm,minute:Number(event.target.value)})}/></label>
        {scheduleForm.frequency==='weekly'&&<label>Wochentag
          <select value={scheduleForm.weekday} onChange={event=>setScheduleForm({...scheduleForm,weekday:Number(event.target.value)})}>
            <option value={1}>Montag</option><option value={2}>Dienstag</option><option value={3}>Mittwoch</option>
            <option value={4}>Donnerstag</option><option value={5}>Freitag</option><option value={6}>Samstag</option>
            <option value={7}>Sonntag</option>
          </select>
        </label>}
        {scheduleForm.frequency==='monthly'&&<label>Tag im Monat
          <input type="number" min={1} max={28} value={scheduleForm.day_of_month}
            onChange={event=>setScheduleForm({...scheduleForm,day_of_month:Number(event.target.value)})}/>
        </label>}
        <label>Zeitzone<input value={scheduleForm.timezone} maxLength={80} onChange={event=>setScheduleForm({...scheduleForm,timezone:event.target.value})}/></label>
        <label>Berichtszeitraum
          <select value={scheduleForm.period_mode} onChange={event=>setScheduleForm({...scheduleForm,period_mode:event.target.value})}>
            {Object.entries(PERIOD_LABEL).map(([value,label])=><option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label>Versandkanal
          <select value={scheduleForm.delivery_channel} onChange={event=>setScheduleForm({...scheduleForm,delivery_channel:event.target.value})}>
            <option value="portal">Kundenportal</option><option value="download">Download</option><option value="email">E-Mail</option>
          </select>
        </label>
        {scheduleForm.delivery_channel==='email'&&<label>Empfängeradresse
          <input type="email" value={scheduleForm.delivery_recipient} required
            onChange={event=>setScheduleForm({...scheduleForm,delivery_recipient:event.target.value})}/>
        </label>}
        <label className="customer-report-check">
          <input type="checkbox" checked={scheduleForm.requires_approval}
            onChange={event=>setScheduleForm({...scheduleForm,requires_approval:event.target.checked,
              auto_send:event.target.checked?scheduleForm.auto_send:false})}/>
          Freigabepflicht vor Versand
        </label>
        <label className="customer-report-check">
          <input type="checkbox" checked={scheduleForm.auto_send} disabled={!scheduleForm.requires_approval}
            onChange={event=>setScheduleForm({...scheduleForm,auto_send:event.target.checked})}/>
          Nach manueller Freigabe automatisch bereitstellen
        </label>
        <label className="customer-report-check">
          <input type="checkbox" checked={scheduleForm.enabled} onChange={event=>setScheduleForm({...scheduleForm,enabled:event.target.checked})}/>
          Zeitplan aktiv
        </label>
        <div className="ops-section-actions">
          <button type="submit" disabled={loading}>Zeitplan speichern</button>
          <button type="button" className="ops-secondary" onClick={()=>{setScheduleEditorOpen(false);setEditingSchedule(null);}}>Abbrechen</button>
        </div>
      </form>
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

import {FormEvent,useEffect,useState} from 'react';
import {useSearchParams} from 'react-router-dom';
import {ApiError,api,apiPaged,hasPermission,storedUser} from '../lib/api';
import {formatDate,formatDateTime,formatNumber} from '../lib/format';
import {statusLabel} from '../lib/status';
import {useRealtimeRefresh} from '../lib/useRealtimeRefresh';
import {uuid} from '../lib/uuid';
import {Badge,EmptyState,ErrorState,LoadingSkeleton,Modal,Pagination,ResponsiveTable,Section,TableColumn} from '../components/operative/Common';
import {ReasonDialog} from '../components/dms2/parts';
import {WATCHBOOK_SECTIONS,WatchbookOperationsPanel,type WatchbookDrilldownContext,type WatchbookSectionKey} from './WatchbookOperations';
import {WatchbookIntelligencePanel,isIntelligenceArea,type DrilldownTarget,type IntelligenceArea,type IntelligenceDrilldownContext,type IntelligenceFilters} from './WatchbookIntelligence';
import '../styles/watchbook.css';

type Option={id:string;code:string;name:string;color?:string;rank?:number};
type SiteOption={id:string;name:string};
type UserOption={id:string;email:string};
type Entry={
  id:string;revision_id:string;revision_no:number;subject:string|null;content:string;status:'open'|'closed';
  category_id:string;category_code:string;category_name:string;
  priority_id:string;priority_code:string;priority_name:string;priority_rank:number;
  site_id:string|null;site_name:string|null;author_email:string;created_at:string;
  correction_reason:string|null;corrected_at:string|null;hash_present:boolean;
};
type Summary={
  total_entries:number;entries_today:number;entries_week:number;open_entries:number;closed_entries:number;
  critical_entries:number;high_entries:number;unprocessed_entries:number;corrected_entries:number;entries_without_hash:number;
  last_change:string|null;open_actions:number|null;pending_handovers:number|null;integrity_last_check:string|null;
};
type IntegrityStatus='valid'|'invalid'|'unverifiable'|'missing_hash'|'hmac_unavailable';
type Integrity={valid:boolean;hashChainValid:boolean;authenticated:boolean;hmacAvailable:boolean;checked_entries:number;checked_revisions:number;invalid:string[];issues:Array<{kind:'entry'|'revision';id:string;status:Exclude<IntegrityStatus,'valid'|'hmac_unavailable'>;reason:string}>;status_counts:Record<IntegrityStatus,number>;scope:'tenant'|'restricted'};
type HistoryRow={id:string;revision_no:number;subject:string|null;content:string;status:'open'|'closed';created_at:string;author_email:string;category_name:string;priority_name:string;priority_code?:string;correction_of_revision_id:string|null;revision_reason?:string|null;hash_present?:boolean;hash_algorithm_version?:string|null;hmac_version?:string|null};
type EntryIntegrity={valid:boolean;checked_revisions:number;first_failure:{kind:'entry'|'revision';revision_id:string;revision_no:number|null;status:IntegrityStatus;reason:string}|null;status_counts:Record<IntegrityStatus,number>;hmac_available:boolean;authenticated:boolean};
type Measure={id:string;title:string;description:string|null;status:string;priority:string;due_at:string|null;assignee_email:string|null;site_name:string|null;created_at:string};
type MeasureHistoryRow={id:string;measure_id:string;event_type:string;from_status:string|null;to_status:string|null;comment:string|null;actor_user_id:string|null;created_at:string};
type DocumentLink={id:string;document_id:string;category:string;note:string|null;created_at:string;linked_by_email:string|null;title?:string;document_number?:string};
type HandoverLink={id:string;handover_id:string;handover_status:string;shift_id:string|null;handover_created_at:string};
type DmsOption={id:string;title?:string;document_number?:string;document_type?:string};
type HandoverOption={id:string;title:string;status:string};
type DetailData={measures:Measure[];documents:DocumentLink[];handover_links:HandoverLink[];document_options:DmsOption[];handover_options:HandoverOption[]};
type SortKey='date'|'priority'|'category'|'status'|'site'|'updated';
type ViewMode='table'|'timeline';
type Filters={
  from:string;to:string;site_id:string;category_id:string;priority_code:string;status:string;
  critical:string;corrected:string;created_by:string;q:string;sort:SortKey;dir:'asc'|'desc';page:number;pageSize:number;
};
type FieldErrors=Record<string,string>;
type CorrectionState={entry:Entry;reason:string;subject:string;category_id:string;priority_code:string;content:string;status:'open'|'closed';expected_revision_no:number};
type MeasureForm={title:string;description:string;priority:string;status:string;assigned_user_id:string;due_at:string};

const sortKeys:SortKey[]=['date','priority','category','status','site','updated'];
const sortLabels:Record<SortKey,string>={date:'Erstellungsdatum',priority:'Priorität',category:'Kategorie',status:'Status',site:'Objekt',updated:'Letzte Änderung'};
const integrityStatusLabels:Record<IntegrityStatus,string>={
  valid:'Geprüft ohne Abweichung',invalid:'Fehlerhaft – Abweichung festgestellt',unverifiable:'Nicht prüfbar',
  missing_hash:'Historisch ohne Prüfdaten',hmac_unavailable:'HMAC-Nachweis nicht verfügbar',
};
const emptyFilters:Filters={
  from:'',to:'',site_id:'',category_id:'',priority_code:'',status:'',critical:'',corrected:'',created_by:'',q:'',
  sort:'date',dir:'desc',page:1,pageSize:25,
};
const emptyMeasure:MeasureForm={title:'',description:'',priority:'medium',status:'open',assigned_user_id:'',due_at:''};
const measureStatuses=['open','in_progress','on_hold','waiting_document','waiting_approval','done','cancelled'] as const;

function priorityTone(code:string):'critical'|'high'|'medium'|'low'|'neutral'{
  if(code==='critical')return 'critical';if(code==='high')return 'high';if(code==='medium')return 'medium';if(code==='low')return 'low';return 'neutral';
}
function statusTone(status:string):'good'|'warning'{return status==='closed'||status==='done'?'good':'warning';}
/** 403/409 werden bewusst nicht als Rohantwort angezeigt; ReasonCodes bleiben technisch, aber verständlich. */
function actionMessage(cause:unknown,fallback:string){
  if(!(cause instanceof ApiError))return fallback;
  if(cause.status===403)return 'Keine Berechtigung für diese Aktion oder diesen Eintrag. Die Anfrage wurde serverseitig abgelehnt.';
  if(cause.status===409){
    if(cause.reasonCode==='WATCHBOOK_REVISION_CONFLICT')return 'Der Eintrag wurde inzwischen korrigiert. Bitte neu laden und die Korrektur erneut prüfen.';
    if(cause.reasonCode==='SYNC_HASH_MISMATCH')return 'Die Offline-Übertragung wurde mit einem abweichenden Inhalt wiederholt. Bitte erneut synchronisieren.';
    return 'Der Eintrag wurde inzwischen geändert. Bitte neu laden und den Vorgang erneut starten.';
  }
  return cause.message||fallback;
}
function berlinToday(){
  return new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Berlin',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
}
function initialView(params:URLSearchParams):ViewMode{
  const fromUrl=params.get('view');
  if(fromUrl==='table'||fromUrl==='timeline')return fromUrl;
  try{return sessionStorage.getItem('watchbook-view')==='timeline'?'timeline':'table';}
  catch{return 'table';}
}
function initialSection(params:URLSearchParams):WatchbookSectionKey{
  const fromUrl=params.get('section');
  return WATCHBOOK_SECTIONS.some(item=>item.key===fromUrl)?fromUrl as WatchbookSectionKey:'entries';
}
function initialIntelligenceArea(params:URLSearchParams):IntelligenceArea{
  const fromUrl=params.get('area');
  return isIntelligenceArea(fromUrl)?fromUrl:'management';
}
function initialIntelligenceFilters(params:URLSearchParams):IntelligenceFilters{
  const preset=params.get('intel_preset');
  const granularity=params.get('intel_granularity');
  const compare=params.get('intel_compare');
  return {
    preset:preset==='7d'||preset==='30d'||preset==='90d'||preset==='year'||preset==='custom'?preset:'30d',
    from:params.get('intel_from')??'',
    to:params.get('intel_to')??'',
    site_id:params.get('intel_site')??'',
    category:params.get('intel_category')??'',
    priority:params.get('intel_priority')??'',
    status:params.get('intel_status')??'',
    granularity:granularity==='day'||granularity==='week'||granularity==='month'||granularity==='quarter'
      ||granularity==='year'||granularity==='hour'||granularity==='weekday'?granularity:'day',
    compare:compare==='false'?'false':'true',
  };
}
function intelligenceQuery(filters:IntelligenceFilters){
  const params=new URLSearchParams();
  params.set('intel_preset',filters.preset);
  if(filters.from)params.set('intel_from',filters.from);
  if(filters.to)params.set('intel_to',filters.to);
  if(filters.site_id)params.set('intel_site',filters.site_id);
  if(filters.category)params.set('intel_category',filters.category);
  if(filters.priority)params.set('intel_priority',filters.priority);
  if(filters.status)params.set('intel_status',filters.status);
  params.set('intel_granularity',filters.granularity);
  params.set('intel_compare',filters.compare);
  return params;
}
function startOfWeek(date:string){
  const value=new Date(`${date}T00:00:00Z`);const monday=(value.getUTCDay()+6)%7;
  value.setUTCDate(value.getUTCDate()-monday);return value.toISOString().slice(0,10);
}
function filtersFromParams(params:URLSearchParams):Filters{
  const sort=params.get('sort');const dir=params.get('dir');const pageSize=Number(params.get('pageSize'));
  const page=Number(params.get('page'));
  return {
    from:params.get('from')??'',to:params.get('to')??'',
    site_id:params.get('site_id')??params.get('site')??'',
    category_id:params.get('category_id')??'',priority_code:params.get('priority_code')??'',
    status:params.get('status')??'',critical:params.get('critical')??'',corrected:params.get('corrected')??'',
    created_by:params.get('created_by')??'',q:params.get('q')??'',
    sort:sort&&sortKeys.includes(sort as SortKey)?sort as SortKey:'date',
    dir:dir==='asc'?'asc':'desc',
    page:Number.isInteger(page)&&page>0?page:1,
    pageSize:[25,50,100].includes(pageSize)?pageSize:25,
  };
}
function queryString(filters:Filters){
  const params=new URLSearchParams();
  for(const [key,value] of Object.entries(filters))if(value!==''&&value!==undefined&&value!==null)params.set(key,String(value));
  return params.toString();
}
function exportQuery(filters:Filters){
  const params=new URLSearchParams();
  for(const key of ['from','to','site_id','category_id','priority_code','status','critical','corrected','created_by','q'] as const){
    if(filters[key])params.set(key,String(filters[key]));
  }
  return params.toString();
}
function documentLabel(row:DmsOption){return row.title||row.document_number||row.id.slice(0,8);}
function hashLabel(row:Entry){return row.hash_present?'Prüfdaten vorhanden':'Historisch ohne Prüfdaten';}
function scrollTo(id:string){document.getElementById(id)?.scrollIntoView?.({behavior:'smooth',block:'start'});}

export function Watchbook(){
  const [searchParams,setSearchParams]=useSearchParams();
  // Grobe UI-Sichtbarkeit; die endgültige Objekt- und Eintragsprüfung erfolgt serverseitig.
  const canRead=hasPermission('watchbook:read');
  const canCreate=hasPermission('watchbook:write');
  const canCorrect=hasPermission('watchbook:correct');
  const canIntegrity=hasPermission('watchbook:integrity:read');
  const canMeasure=hasPermission('watchbook:write');
  const canAttachRead=hasPermission('watchbook:attach:read');
  const canAttachWrite=hasPermission('watchbook:attach:write');
  const canLinkRead=hasPermission('watchbook:link:read');
  const canLinkWrite=hasPermission('watchbook:write');
  const canIncidentsRead=hasPermission('incidents:read');
  const canIncidentsWrite=hasPermission('incidents:write');
  const canHandoverRead=canLinkRead;
  const canHandoverWrite=canLinkWrite;
  const canEscalate=hasPermission('operations_measures:write');
  const canManageCategories=hasPermission('watchbook_categories:write');
  const canManagePriorities=hasPermission('watchbook_priorities:write');
  const currentUser=storedUser();

  const [filters,setFilters]=useState<Filters>(()=>filtersFromParams(searchParams));
  const [view,setView]=useState<ViewMode>(()=>initialView(searchParams));
  const [activeSection,setActiveSection]=useState<WatchbookSectionKey>(()=>initialSection(searchParams));
  const [intelligenceArea,setIntelligenceArea]=useState<IntelligenceArea>(()=>initialIntelligenceArea(searchParams));
  const [intelligenceFilters,setIntelligenceFilters]=useState<IntelligenceFilters>(()=>initialIntelligenceFilters(searchParams));
  const [intelligenceContext,setIntelligenceContext]=useState<WatchbookDrilldownContext|undefined>(undefined);
  const [detailEntryId,setDetailEntryId]=useState(searchParams.get('entry')??'');
  const [entries,setEntries]=useState<Entry[]>([]);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [success,setSuccess]=useState('');
  const [summary,setSummary]=useState<Summary|null>(null);
  const [integrity,setIntegrity]=useState<Integrity|null>(null);
  const [categories,setCategories]=useState<Option[]>([]);
  const [priorities,setPriorities]=useState<Option[]>([]);
  const [sites,setSites]=useState<SiteOption[]>([]);
  const [users,setUsers]=useState<UserOption[]>([]);
  const [pagination,setPagination]=useState({total:null as number|null,pages:1});
  const [form,setForm]=useState({site_id:searchParams.get('site_id')??searchParams.get('site')??'',category_id:'',priority_code:'',subject:'',detail:'',client_entry_id:uuid()});
  const [formErrors,setFormErrors]=useState<FieldErrors>({});
  const [busy,setBusy]=useState(false);
  const [correction,setCorrection]=useState<CorrectionState|null>(null);
  const [correctionErrors,setCorrectionErrors]=useState<FieldErrors>({});
  const [historyEntry,setHistoryEntry]=useState<Entry|null>(null);
  const [history,setHistory]=useState<HistoryRow[]|null>(null);
  const [integrityEntry,setIntegrityEntry]=useState<Entry|null>(null);
  const [entryIntegrity,setEntryIntegrity]=useState<EntryIntegrity|null>(null);
  const [detailEntry,setDetailEntry]=useState<Entry|null>(null);
  const [detail,setDetail]=useState<DetailData|null>(null);
  const [measureHistory,setMeasureHistory]=useState<Record<string,MeasureHistoryRow[]|null|undefined>>({});
  const [measureForm,setMeasureForm]=useState<MeasureForm>(emptyMeasure);
  const [attachmentForm,setAttachmentForm]=useState({document_id:'',category:'attachment',note:''});
  const [handoverForm,setHandoverForm]=useState({handover_id:''});
  const [categoryForm,setCategoryForm]=useState({code:'',name:''});
  const [priorityForm,setPriorityForm]=useState({code:'',name:'',rank:'2',color:'#347ee8'});

  const loadBase=async()=>{
    const [nextCategories,nextPriorities,nextSites,nextUsers,nextSummary,nextIntegrity]=await Promise.all([
      canRead?api<Option[]>('/watchbook/categories').catch(()=>[]):Promise.resolve([]),
      canRead?api<Option[]>('/watchbook/priorities').catch(()=>[]):Promise.resolve([]),
      api<SiteOption[]>('/sites').catch(()=>[]),
      canRead?api<UserOption[]>('/watchbook/users').catch(()=>[]):Promise.resolve([]),
      canRead?api<Summary|null>('/watchbook/summary').catch(()=>null):Promise.resolve(null),
      canIntegrity?api<Integrity|null>('/watchbook/integrity').catch(()=>null):Promise.resolve(null),
    ]);
    setCategories(nextCategories??[]);setPriorities(nextPriorities??[]);setSites(nextSites??[]);setUsers(nextUsers??[]);
    setSummary(nextSummary??null);setIntegrity(nextIntegrity??null);
    setForm(current=>({...current,category_id:current.category_id||nextCategories?.[0]?.id||'',priority_code:current.priority_code||nextPriorities?.[0]?.code||''}));
  };

  const loadDetailData=async(entry:Entry)=>{
    setDetail(null);setMeasureHistory({});setMeasureForm(emptyMeasure);
    setAttachmentForm({document_id:'',category:'attachment',note:''});setHandoverForm({handover_id:''});
    const [nextMeasures,nextDocuments,nextLinks,nextDocumentsOptions,nextHandovers]=await Promise.all([
      canRead?api<Measure[]|null>(`/watchbook/measures?entry_id=${entry.id}`).catch(()=>[]):Promise.resolve([]),
      canAttachRead?api<DocumentLink[]|null>(`/watchbook/entries/${entry.id}/documents`).catch(()=>[]):Promise.resolve([]),
      canLinkRead?api<HandoverLink[]|null>(`/watchbook/entries/${entry.id}/handover-links`).catch(()=>[]):Promise.resolve([]),
      canAttachWrite?api<DmsOption[]|null>('/dms/documents').catch(()=>[]):Promise.resolve([]),
      canLinkWrite?api<HandoverOption[]|null>('/handover-protocols').catch(()=>[]):Promise.resolve([]),
    ]);
    setDetail({
      measures:nextMeasures??[],documents:nextDocuments??[],handover_links:nextLinks??[],
      document_options:nextDocumentsOptions??[],handover_options:nextHandovers??[],
    });
  };

  const loadEntry=async(id:string)=>{
    if(!canRead)return;
    setDetailEntryId(id);setDetailEntry(null);setDetail(null);
    try{
      const entry=await api<Entry|null>(`/watchbook/entries/${id}`);
      if(!entry)throw new Error('Kein Eintrag zurückgegeben.');
      setDetailEntry(entry);await loadDetailData(entry);
    }catch(cause){setError(actionMessage(cause,'Der verknüpfte Eintrag konnte nicht geladen werden.'));setDetailEntryId('');}
  };

  const loadEntries=async()=>{
    if(!canRead){setEntries([]);setPagination({total:0,pages:1});setLoading(false);return;}
    setLoading(true);
    try{
      const result=await apiPaged<Entry[]>(`/watchbook/entries?${queryString(filters)}`);
      setEntries(result.data??[]);setPagination({total:result.total,pages:result.pages});setError('');
      if(detailEntryId&&!detailEntry)void loadEntry(detailEntryId);
    }catch(cause){setError(actionMessage(cause,'Die Einträge konnten nicht geladen werden.'));}
    finally{setLoading(false);}
  };

  useEffect(()=>{
    const next=new URLSearchParams();
    const values:Record<string,string|number>={
      ...filters,view,section:activeSection,entry:detailEntryId,
    };
    for(const [key,value] of Object.entries(values))if(value!==''&&value!==undefined&&value!==null)next.set(key,String(value));
    if(activeSection==='intelligence'){
      next.set('area',intelligenceArea);
      for(const [key,value] of intelligenceQuery(intelligenceFilters))next.set(key,value);
    }
    setSearchParams(next,{replace:true});
  },[filters,view,activeSection,detailEntryId,intelligenceArea,intelligenceFilters,setSearchParams]);

  useEffect(()=>{
    const onPop=()=>{
      const params=new URLSearchParams(window.location.search);
      setFilters(filtersFromParams(params));
      setView(params.get('view')==='timeline'?'timeline':'table');
      setActiveSection(initialSection(params));
      setIntelligenceArea(initialIntelligenceArea(params));
      setIntelligenceFilters(initialIntelligenceFilters(params));
      setDetailEntryId(params.get('entry')??'');
    };
    window.addEventListener('popstate',onPop);
    return ()=>window.removeEventListener('popstate',onPop);
  },[]);

  useEffect(()=>{void loadBase();},[]);
  useEffect(()=>{void loadEntries();},[filters]);
  useEffect(()=>{try{sessionStorage.setItem('watchbook-view',view);}catch{/* Speicher nicht verfügbar */}},[view]);
  useRealtimeRefresh(()=>{void loadBase();void loadEntries();},['watchbook.','operations.measure.','incident.','handover.','notification.created'],canRead);

  const updateFilter=<K extends keyof Filters>(key:K,value:Filters[K])=>setFilters(current=>({...current,[key]:value,page:key==='page'?Number(value):1}));
  const resetFilter=(key:keyof Filters)=>setFilters(current=>({...current,[key]:'',page:1}));
  const resetFilters=()=>setFilters({...emptyFilters,site_id:searchParams.get('site_id')??searchParams.get('site')??''});
  const changeView=(next:ViewMode)=>{
    setView(next);
    if(next==='timeline')setFilters(current=>({...current,sort:'date',dir:'desc',page:1}));
  };
  const drilldown=(patch:Partial<Filters>)=>{
    setFilters(current=>({...emptyFilters,site_id:current.site_id,...patch,page:1}));
    scrollTo('watchbook-entries');
  };
  const intelligenceDrilldown=(target:DrilldownTarget,context:IntelligenceDrilldownContext)=>{
    const from=context.from??'';const to=context.to??'';
    const siteId=context.site_id??'';
    const categoryId=categories.find(item=>item.code===context.category)?.id??'';
    const nextFilters:Partial<Filters>={from,to,site_id:siteId,category_id:categoryId,
      priority_code:context.priority??'',status:context.status??'',page:1};
    setFilters(current=>({...current,...nextFilters}));
    setIntelligenceContext({from:from||undefined,to:to||undefined,site_id:siteId||undefined});
    const targetSection:WatchbookSectionKey=target==='incidents'&&canIncidentsRead?'incidents'
      :(target==='tasks'||target==='escalations')&&canRead?'tasks'
      :target==='handovers'&&canHandoverRead?'handovers':'entries';
    setActiveSection(targetSection);
    scrollTo('watchbook-entries');
  };
  const refreshAll=async()=>{await Promise.all([loadBase(),loadEntries()]);if(detailEntry)await loadDetailData(detailEntry);};

  const create=async(event:FormEvent)=>{
    event.preventDefault();if(busy)return;
    if(!canCreate){setError('Ihre Rolle erlaubt das Erstellen von Wachbucheinträgen nicht.');return;}
    const subject=form.subject.trim();const detailText=form.detail.trim();
    const errors:FieldErrors={};
    if(!form.category_id)errors.category_id='Bitte eine Kategorie auswählen.';
    if(!form.priority_code)errors.priority_code='Bitte eine Priorität auswählen.';
    if(!subject)errors.subject='Bitte einen Betreff angeben.';
    if(!detailText)errors.content='Bitte eine Beschreibung angeben.';
    setFormErrors(errors);
    if(Object.keys(errors).length>0)return;
    setBusy(true);
    try{
      await api('/watchbook/entries',{method:'POST',body:JSON.stringify({
        site_id:form.site_id||null,category_id:form.category_id,priority_code:form.priority_code,
        subject,content:detailText,client_entry_id:form.client_entry_id,
      })});
      setForm(current=>({...current,subject:'',detail:'',client_entry_id:uuid()}));
      setFormErrors({});setSuccess('Der Eintrag wurde gespeichert und in der Historie nachvollziehbar erfasst.');setError('');
      await Promise.all([loadEntries(),loadBase()]);
    }catch(cause){
      setError(actionMessage(cause,'Der Eintrag konnte nicht gespeichert werden.'));setSuccess('');
      if(cause instanceof ApiError&&Object.keys(cause.fields??{}).length>0)setFormErrors(cause.fields);
    }
    finally{setBusy(false);}
  };

  const openCorrection=(entry:Entry)=>{
    setCorrection({entry,reason:'',subject:entry.subject??'',category_id:entry.category_id,priority_code:entry.priority_code,
      content:entry.content,status:entry.status,expected_revision_no:entry.revision_no});
    setCorrectionErrors({});
  };
  const submitCorrection=async()=>{
    if(!correction||busy)return;
    if(!canCorrect){setError('Ihre Rolle erlaubt keine Korrektur von Wachbucheinträgen.');return;}
    const reason=correction.reason.trim();const content=correction.content.trim();
    const errors:FieldErrors={};
    if(!reason)errors.reason='Eine Begründung ist zwingend erforderlich.';
    if(!content)errors.content='Der korrigierte Eintrag darf nicht leer sein.';
    setCorrectionErrors(errors);
    if(Object.keys(errors).length>0)return;
    setBusy(true);
    try{
      const result=await api<{revision_no:number;created_at:string}>(`/watchbook/entries/${correction.entry.id}/corrections`,{method:'POST',body:JSON.stringify({
        reason,subject:correction.subject.trim()||null,category_id:correction.category_id,priority_code:correction.priority_code,
        content,status:correction.status,expected_revision_no:correction.expected_revision_no,
      })});
      setCorrection(null);setCorrectionErrors({});
      setSuccess(`Korrektur als Revision ${formatNumber(result?.revision_no??correction.entry.revision_no+1)} vom ${formatDateTime(result?.created_at??new Date().toISOString())} gespeichert.`);
      setError('');
      await Promise.all([loadEntries(),loadBase()]);
      if(detailEntry?.id===correction.entry.id)await loadDetailData(correction.entry);
    }catch(cause){
      setError(actionMessage(cause,'Die Korrektur konnte nicht gespeichert werden.'));setSuccess('');
      if(cause instanceof ApiError&&Object.keys(cause.fields??{}).length>0)setCorrectionErrors(cause.fields);
    }
    finally{setBusy(false);}
  };

  const openHistory=async(entry:Entry)=>{
    setHistoryEntry(entry);setHistory(null);
    try{setHistory((await api<HistoryRow[]|null>(`/watchbook/entries/${entry.id}/history`))??null);}
    catch(cause){setError(actionMessage(cause,'Die Historie konnte nicht geladen werden.'));}
  };
  const openIntegrity=async(entry:Entry)=>{
    if(!canIntegrity){setError('Für die Eintragsprüfung ist watchbook:integrity:read erforderlich.');return;}
    setIntegrityEntry(entry);setEntryIntegrity(null);
    try{setEntryIntegrity((await api<EntryIntegrity|null>(`/watchbook/entries/${entry.id}/integrity`))??null);}
    catch(cause){setError(actionMessage(cause,'Die Eintragsprüfung konnte nicht gestartet werden.'));}
  };
  const openDetails=(entry:Entry)=>{
    setDetailEntryId(entry.id);setDetailEntry(entry);
    scrollTo('watchbook-entries');void loadDetailData(entry);
  };
  const closeDetails=()=>{setDetailEntry(null);setDetailEntryId('');setDetail(null);setMeasureHistory({});};

  const loadMeasureHistory=async(measure:Measure)=>{
    if(measureHistory[measure.id]!==undefined){setMeasureHistory(current=>({...current,[measure.id]:undefined}));return;}
    setMeasureHistory(current=>({...current,[measure.id]:null}));
    try{
      const rows=await api<MeasureHistoryRow[]|null>(`/watchbook/measures/${measure.id}/history`);
      setMeasureHistory(current=>({...current,[measure.id]:rows??[]}));
    }catch(cause){
      setError(actionMessage(cause,'Die Maßnahmenhistorie konnte nicht geladen werden.'));
      setMeasureHistory(current=>({...current,[measure.id]:[]}));
    }
  };

  const createMeasure=async(event:FormEvent)=>{
    event.preventDefault();if(!detailEntry||busy||!measureForm.title.trim())return;
    if(!canMeasure){setError('Ihre Rolle erlaubt keine Maßnahmen an Wachbucheinträgen.');return;}
    setBusy(true);
    try{
      await api('/watchbook/measures',{method:'POST',body:JSON.stringify({
        entry_id:detailEntry.id,title:measureForm.title.trim(),description:measureForm.description.trim()||undefined,
        priority:measureForm.priority,status:measureForm.status,assigned_user_id:measureForm.assigned_user_id||undefined,
        due_at:measureForm.due_at?new Date(measureForm.due_at).toISOString():undefined,
      })});
      setSuccess('Die Maßnahme wurde dem Wachbucheintrag zugeordnet.');setError('');
      await loadDetailData(detailEntry);
    }catch(cause){setError(actionMessage(cause,'Die Maßnahme konnte nicht gespeichert werden.'));setSuccess('');}
    finally{setBusy(false);}
  };
  const changeMeasureStatus=async(measure:Measure,status:string)=>{
    if(!detailEntry||!canMeasure||busy)return;
    try{
      await api(`/watchbook/measures/${measure.id}`,{method:'PATCH',body:JSON.stringify({status})});
      setSuccess('Maßnahmenstatus aktualisiert.');setMeasureHistory(current=>({...current,[measure.id]:undefined}));await loadDetailData(detailEntry);
    }catch(cause){setError(actionMessage(cause,'Der Maßnahmenstatus konnte nicht geändert werden.'));}
  };
  const attachDocument=async(event:FormEvent)=>{
    event.preventDefault();if(!detailEntry||busy||!attachmentForm.document_id||!canAttachWrite)return;
    setBusy(true);
    try{
      await api(`/watchbook/entries/${detailEntry.id}/documents`,{method:'POST',body:JSON.stringify({
        document_id:attachmentForm.document_id,category:attachmentForm.category,note:attachmentForm.note.trim()||undefined,
      })});
      setSuccess('Freigegebenes Dokument als Anhang verknüpft.');setError('');await loadDetailData(detailEntry);
    }catch(cause){setError(actionMessage(cause,'Der Anhang konnte nicht verknüpft werden.'));setSuccess('');}
    finally{setBusy(false);}
  };
  const linkHandover=async(event:FormEvent)=>{
    event.preventDefault();if(!detailEntry||busy||!handoverForm.handover_id||!canLinkWrite)return;
    setBusy(true);
    try{
      await api(`/watchbook/entries/${detailEntry.id}/handover-links`,{method:'POST',body:JSON.stringify({handover_id:handoverForm.handover_id})});
      setSuccess('Schichtübergabe mit dem Eintrag verknüpft.');setError('');await loadDetailData(detailEntry);
    }catch(cause){setError(actionMessage(cause,'Die Schichtübergabe konnte nicht verknüpft werden.'));setSuccess('');}
    finally{setBusy(false);}
  };
  const createCategory=async(event:FormEvent)=>{
    event.preventDefault();if(busy||!canManageCategories||!categoryForm.code.trim()||!categoryForm.name.trim())return;
    setBusy(true);
    try{
      await api('/watchbook/categories',{method:'POST',body:JSON.stringify({code:categoryForm.code.trim(),name:categoryForm.name.trim()})});
      setCategoryForm({code:'',name:''});setSuccess('Wachbuchkategorie angelegt.');setError('');await loadBase();
    }catch(cause){setError(actionMessage(cause,'Die Kategorie konnte nicht angelegt werden.'));setSuccess('');}
    finally{setBusy(false);}
  };
  const createPriority=async(event:FormEvent)=>{
    event.preventDefault();if(busy||!canManagePriorities||!priorityForm.code.trim()||!priorityForm.name.trim())return;
    const rank=Number(priorityForm.rank);
    if(!Number.isInteger(rank)||rank<1){setError('Die Priorität benötigt einen positiven ganzzahligen Rang.');return;}
    setBusy(true);
    try{
      await api('/watchbook/priorities',{method:'POST',body:JSON.stringify({code:priorityForm.code.trim(),name:priorityForm.name.trim(),rank,color:priorityForm.color})});
      setPriorityForm({code:'',name:'',rank:'2',color:'#347ee8'});setSuccess('Wachbuchpriorität angelegt.');setError('');await loadBase();
    }catch(cause){setError(actionMessage(cause,'Die Priorität konnte nicht angelegt werden.'));setSuccess('');}
    finally{setBusy(false);}
  };
  const runIntegrity=async()=>{
    if(!canIntegrity){setError('Für Integritätsprüfungen ist die Berechtigung watchbook:integrity:read erforderlich.');return;}
    try{
      const result=await api<Integrity>('/watchbook/integrity');if(!result)throw new Error('Keine Integritätsauskunft erhalten.');
      setIntegrity(result);
      setSuccess(result.valid
        ? result.hmacAvailable?'Integritätsprüfung erfolgreich abgeschlossen.':'Hashkette geprüft; HMAC-Nachweis ist nicht verfügbar.'
        :'Integritätsprüfung hat Abweichungen festgestellt.');
      setError('');
    }catch(cause){setError(actionMessage(cause,'Die Integritätsprüfung konnte nicht gestartet werden.'));setSuccess('');}
  };

  const renderActions=(row:Entry)=><div className="watchbook-row-actions">
    {canRead&&<button type="button" className="ops-secondary" onClick={()=>openDetails(row)}>Details</button>}
    {canRead&&<button type="button" className="ops-secondary" onClick={()=>void openHistory(row)}>Historie</button>}
    {canIntegrity&&<button type="button" className="ops-secondary" onClick={()=>void openIntegrity(row)}>Prüfen</button>}
    {canCorrect&&<button type="button" onClick={()=>openCorrection(row)}>Korrigieren</button>}
  </div>;

  const columns:TableColumn<Entry>[]=[
    {key:'created_at',label:'Zeitpunkt',render:row=><time dateTime={row.created_at}>{formatDateTime(row.created_at)}</time>},
    {key:'site',label:'Objekt',render:row=>row.site_name??'–'},
    {key:'category',label:'Kategorie',render:row=>row.category_name},
    {key:'priority',label:'Priorität',render:row=><Badge tone={priorityTone(row.priority_code)} title={row.priority_name}>{row.priority_name}</Badge>},
    {key:'content',label:'Eintrag',render:row=><span className="watchbook-content">{row.subject&&<strong>{row.subject} · </strong>}{row.content}</span>},
    {key:'status',label:'Status',render:row=><Badge tone={statusTone(row.status)}>{statusLabel(row.status)}</Badge>},
    {key:'revision',label:'Revision',render:row=>`${formatNumber(row.revision_no)}${row.corrected_at?' · korrigiert':''}`},
    {key:'integrity',label:'Integrität',render:row=>row.hash_present?<Badge tone="good">Prüfdaten vorhanden</Badge>:<Badge tone="warning">Historisch ohne Prüfdaten</Badge>},
    {key:'actions',label:'Aktionen',render:renderActions},
  ];
  const measureColumns:TableColumn<Measure>[]=[
    {key:'title',label:'Maßnahme',render:row=><><strong>{row.title}</strong>{row.description&&<span className="watchbook-content">{row.description}</span>}</>},
    {key:'status',label:'Status',render:row=><select aria-label={`Status für ${row.title}`} value={row.status} disabled={!canMeasure||busy} onChange={event=>void changeMeasureStatus(row,event.target.value)}>{measureStatuses.map(status=><option key={status} value={status}>{statusLabel(status)}</option>)}</select>},
    {key:'priority',label:'Priorität',render:row=><Badge tone={priorityTone(row.priority)}>{statusLabel(row.priority)}</Badge>},
    {key:'due',label:'Fällig',render:row=>row.due_at?formatDateTime(row.due_at):'–'},
    {key:'assignee',label:'Bearbeiter',render:row=>row.assignee_email??'–'},
    {key:'history',label:'Historie',render:row=><button type="button" className="ops-secondary" aria-label={`Maßnahmenhistorie für ${row.title}`} onClick={()=>void loadMeasureHistory(row)}>Historie</button>},
  ];

  const selectedSiteName=sites.find(site=>site.id===filters.site_id)?.name??(filters.site_id?filters.site_id.slice(0,8):'Alle zugelassenen Objekte');
  const today=berlinToday();
  const restrictedIntegrity=integrity?.scope==='restricted';
  const sectionVisible=(key:WatchbookSectionKey)=>{
    if(key==='entries'||key==='tasks'||key==='mine')return canRead;
    if(key==='overview'||key==='analytics')return canRead&&canIncidentsRead;
    if(key==='incidents')return canIncidentsRead;
    if(key==='handovers')return canHandoverRead;
    // Das Management-Dashboard ist mit watchbook:read verfügbar; weitere
    // Bereiche werden im Panel serverseitig über /access freigeschaltet.
    if(key==='intelligence')return canRead;
    return false;
  };
  const visibleSections=WATCHBOOK_SECTIONS.filter(item=>sectionVisible(item.key));
  const effectiveSection=visibleSections.some(item=>item.key===activeSection)?activeSection:visibleSections[0]?.key??'entries';
  const integrityLabel=!canIntegrity?'Nicht freigegeben':!integrity?'Prüfung ausstehend':!integrity.valid?'Abweichung festgestellt':restrictedIntegrity?'Eingeschränkt geprüft (sichtbare Einträge)':integrity.hmacAvailable===false?'Hashkette geprüft, ohne HMAC-Nachweis':summary?.entries_without_hash?'Historische Datensätze ohne Prüfdaten':'Integrität erfolgreich geprüft';
  const integrityTone:'neutral'|'critical'|'warning'|'good'=!canIntegrity||!integrity?'neutral':!integrity.valid?'critical':restrictedIntegrity||summary?.entries_without_hash?'warning':'good';
  const exportHref=`/api/v1/watchbook/export?${exportQuery(filters)}`;
  const activeFilters:Array<{key:keyof Filters;label:string}>=[
    ...(filters.from?[{key:'from' as const,label:`Von: ${filters.from}`}]:[]),
    ...(filters.to?[{key:'to' as const,label:`Bis: ${filters.to}`}]:[]),
    ...(filters.site_id?[{key:'site_id' as const,label:`Objekt: ${selectedSiteName}`}]:[]),
    ...(filters.category_id?[{key:'category_id' as const,label:`Kategorie: ${categories.find(item=>item.id===filters.category_id)?.name??filters.category_id.slice(0,8)}`}]:[]),
    ...(filters.priority_code?[{key:'priority_code' as const,label:`Priorität: ${priorities.find(item=>item.code===filters.priority_code)?.name??filters.priority_code}`}]:[]),
    ...(filters.status?[{key:'status' as const,label:`Status: ${statusLabel(filters.status)}`}]:[]),
    ...(filters.critical?[{key:'critical' as const,label:'Nur kritische Ereignisse'}]:[]),
    ...(filters.corrected?[{key:'corrected' as const,label:filters.corrected==='true'?'Nur korrigierte Einträge':'Nur nicht korrigierte Einträge'}]:[]),
    ...(filters.created_by?[{key:'created_by' as const,label:`Mitarbeiter: ${users.find(user=>user.id===filters.created_by)?.email??filters.created_by.slice(0,8)}`}]:[]),
    ...(filters.q?[{key:'q' as const,label:`Suche: ${filters.q}`}]:[]),
  ];
  const emptyState=<div className="watchbook-empty-inline"><span>Keine Einträge für die gewählten Filter.</span>
    {activeFilters.length>0&&<button type="button" className="ops-secondary" onClick={resetFilters}>Filter zurücksetzen</button>}</div>;
  const timelineGroups=entries.reduce<Record<string,Entry[]>>((groups,row)=>{
    const key=formatDate(row.created_at);
    (groups[key]??=[]).push(row);return groups;
  },{});

  return <div className="ops-page watchbook-page">
    <header className="ops-head">
      <div>
        <h2>Digitales Wachbuch</h2>
        <p>Einträge nachvollziehbar erfassen, objektbezogen auswerten, Maßnahmen verknüpfen und Integrität ohne Preisgabe von Hashwerten prüfen.</p>
        <p className="watchbook-context">Objekt: {selectedSiteName} · Angemeldet: {currentUser?.email??'–'} · Datum: {today}</p>
      </div>
      <div className="ops-head-actions">
        {canRead&&<button type="button" className="ops-secondary" onClick={()=>void refreshAll()}>Aktualisieren</button>}
        {canCreate&&<button type="button" onClick={()=>scrollToForm()}>Neuer Eintrag</button>}
        {canCreate&&<button type="button" className="ops-danger" onClick={()=>scrollToForm(true)}>Kritisches Ereignis melden</button>}
        {canIntegrity&&<button type="button" className="ops-secondary" onClick={()=>void runIntegrity()}>Integrität prüfen</button>}
      </div>
    </header>
    {error&&<ErrorState message={error} onRetry={()=>{void refreshAll();}}/>}
    {success&&<p role="status" className="ops-success">{success}</p>}

    <nav className="watchbook-nav" aria-label="Wachbuchbereiche">
      {visibleSections.map(item=><button
        type="button" key={item.key} className={effectiveSection===item.key?'active':''}
        aria-current={effectiveSection===item.key?'page':undefined}
        onClick={()=>setActiveSection(item.key)}>{item.label}</button>)}
    </nav>

    {effectiveSection!=='intelligence'&&<>
    <Section title="Statusübersicht" description={`Kennzahlen aus dem berechtigten Datenbestand${summary?.integrity_last_check?` · letzte Integritätsprüfung ${formatDateTime(summary.integrity_last_check)}`:''}; ohne Beispielwerte.`}>
      <div className="ops-kpis">
        <button type="button" className="ops-kpi" onClick={()=>drilldown({from:today,to:today})}><span>Einträge heute</span><strong>{summary?formatNumber(summary.entries_today):'–'}</strong><small>Klick filtert auf heute</small></button>
        <button type="button" className="ops-kpi" onClick={()=>drilldown({from:startOfWeek(today),to:today})}><span>Diese Woche</span><strong>{summary?formatNumber(summary.entries_week):'–'}</strong><small>Klick filtert auf die laufende Woche</small></button>
        <button type="button" className="ops-kpi" onClick={()=>drilldown({status:'open'})}><span>Offene Einträge</span><strong>{summary?formatNumber(summary.open_entries):'–'}</strong><small>Klick filtert auf offen</small></button>
        <button type="button" className="ops-kpi" onClick={()=>drilldown({status:'closed'})}><span>Abgeschlossene Einträge</span><strong>{summary?formatNumber(summary.closed_entries):'–'}</strong><small>Klick filtert auf abgeschlossen</small></button>
        <button type="button" className="ops-kpi" onClick={()=>drilldown({critical:'true'})}><span>Kritische Ereignisse</span><strong>{summary?formatNumber(summary.critical_entries):'–'}</strong><small>Klick filtert auf kritisch</small></button>
        <button type="button" className="ops-kpi" onClick={()=>drilldown({priority_code:'high'})}><span>Hohe Priorität</span><strong>{summary?formatNumber(summary.high_entries):'–'}</strong><small>Klick filtert auf hoch</small></button>
        <button type="button" className="ops-kpi" onClick={()=>drilldown({status:'open',corrected:'false'})}><span>Noch nicht bearbeitete Ereignisse</span><strong>{summary?formatNumber(summary.unprocessed_entries):'–'}</strong><small>Klick filtert auf offen und unkorrigiert</small></button>
        <div className="ops-kpi"><span>Offene Maßnahmen</span><strong>{summary?formatNumber(summary.open_actions??0):'–'}</strong><small>Aus verknüpften Wachbuchmaßnahmen</small></div>
        <div className="ops-kpi"><span>Ausstehende Übergaben</span><strong>{summary?formatNumber(summary.pending_handovers??0):'–'}</strong><small>Aus verknüpften Schichtübergaben</small></div>
        <div className="ops-kpi"><span>Letzte Änderung</span><strong className="ops-kpi-text">{summary?.last_change?formatDateTime(summary.last_change):'–'}</strong></div>
        {canIntegrity?<button type="button" className="ops-kpi" onClick={()=>void runIntegrity()}><span>Integritätsstatus</span><strong><Badge tone={integrityTone}>{integrityLabel}</Badge></strong><small>Klick startet eine neue Prüfung</small></button>
          :<div className="ops-kpi"><span>Integritätsstatus</span><strong><Badge tone="neutral">Nicht freigegeben</Badge></strong><small>Keine Berechtigung für Integritätsprüfungen</small></div>}
      </div>
      {integrity&&!integrity.valid&&<>
        <p role="alert" className="ops-error">Abweichungen: {formatNumber(integrity.invalid.length)} · {Object.entries(integrity.status_counts)
          .filter(([status,count])=>status!=='valid'&&status!=='hmac_unavailable'&&count>0)
          .map(([status,count])=>`${status}: ${formatNumber(count)}`).join(' · ')}</p>
        <p className="watchbook-hinweis">Bedeutung: invalid = Abweichung, unverifiable = nicht prüfbar, missing_hash = historisch ohne Prüfdaten.</p>
      </>}
      {integrity&&integrity.hmacAvailable===false&&<p className="watchbook-hinweis">HMAC-Nachweis nicht verfügbar; die SHA-256-Hashkette wurde geprüft.</p>}
      {restrictedIntegrity&&<p className="watchbook-hinweis">Die Prüfung umfasst nur die sichtbaren Einträge. Eine mandantenweite Kette erfordert watchbook:integrity:read mit Mandanten- oder System-Scope.</p>}
    </Section>

    <Section title="Schnelle Aktionen" description="Häufige Schritte direkt aus der Wachbuchübersicht.">
      <div className="ops-inline-form watchbook-quick">
        {canCreate&&<button type="button" onClick={()=>scrollToForm()}>Eintrag erfassen</button>}
        <button type="button" className="ops-secondary" onClick={()=>drilldown({status:'open'})}>Offene Einträge anzeigen</button>
        {canCreate&&<button type="button" className="ops-secondary" onClick={()=>{scrollToForm();document.getElementById('watchbook-site')?.focus();}}>Objektwachbuch öffnen</button>}
        {canRead&&<a className="ops-secondary" href={`${exportHref}&report=day&format=pdf`} target="_blank" rel="noreferrer">Tagesbericht als PDF</a>}
        <a className="ops-secondary" href="/handovers">Schichtübergabe</a>
        {canIntegrity&&<button type="button" className="ops-secondary" onClick={()=>void runIntegrity()}>Integritätsprüfung starten</button>}
      </div>
    </Section>
    </>}

    {effectiveSection==='intelligence'&&<WatchbookIntelligencePanel
      initialArea={intelligenceArea}
      initialFilters={intelligenceFilters}
      onAreaChange={setIntelligenceArea}
      onFiltersChange={setIntelligenceFilters}
      sites={sites}
      categories={categories}
      priorities={priorities}
      onDrilldown={intelligenceDrilldown}
    />}

    {effectiveSection==='entries'&&<>
    {canCreate&&<Section id="watchbook-form" title="Neuen Wachbucheintrag erfassen" description="Objekt, Kategorie und Priorität stammen aus freigegebenen Stammdaten; Zeitpunkt und Ersteller kommen aus der Sitzung. Objektgrenzen prüft ausschließlich der Server.">
      <form className="ops-form-grid" onSubmit={create} noValidate>
        <label>Objekt
          <select id="watchbook-site" value={form.site_id} onChange={event=>setForm({...form,site_id:event.target.value})}>
            <option value="">Alle Objekte / ohne Objekt</option>
            {sites.map(site=><option key={site.id} value={site.id}>{site.name}</option>)}
          </select>
        </label>
        <label>Kategorie
          <select required value={form.category_id} onChange={event=>setForm({...form,category_id:event.target.value})}>
            {categories.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        <label>Priorität
          <select required value={form.priority_code} onChange={event=>setForm({...form,priority_code:event.target.value})}>
            {priorities.map(item=><option key={item.code} value={item.code}>{item.name}</option>)}
          </select>
        </label>
        <label>Betreff
          <input required maxLength={200} value={form.subject} onChange={event=>setForm({...form,subject:event.target.value})} placeholder="Kurzer Betreff des Ereignisses"/>
        </label>
        <label className="watchbook-full">Ausführliche Beschreibung
          <textarea required rows={4} maxLength={9800} value={form.detail} onChange={event=>setForm({...form,detail:event.target.value})} placeholder="Vorfall, Beobachtung, Maßnahme und Beteiligte beschreiben"/>
        </label>
        <div className="watchbook-full ops-inline-form">
          <button type="submit" disabled={busy||!form.category_id||!form.priority_code}>{busy?'Eintrag wird gespeichert …':'Eintrag speichern'}</button>
          <span>Ersteller und Zeitpunkt werden automatisch aus der Sitzung übernommen; Objektgrenzen prüft der Server.</span>
        </div>
        {Object.entries(formErrors).length>0&&<p role="alert" className="watchbook-field-error watchbook-full">{Object.values(formErrors).join(' ')}</p>}
      </form>
    </Section>}

    {(canManageCategories||canManagePriorities)&&<details className="watchbook-admin">
      <summary>Kategorien und Prioritäten verwalten</summary>
      <div className="ops-grid">
        {canManageCategories&&<form className="ops-inline-form" onSubmit={createCategory}>
          <label>Neue Kategorie<input required maxLength={64} value={categoryForm.code} onChange={event=>setCategoryForm({...categoryForm,code:event.target.value})} placeholder="code"/></label>
          <label>Name der Kategorie<input required maxLength={120} value={categoryForm.name} onChange={event=>setCategoryForm({...categoryForm,name:event.target.value})}/></label>
          <button type="submit" disabled={busy}>Kategorie anlegen</button>
        </form>}
        {canManagePriorities&&<form className="ops-inline-form" onSubmit={createPriority}>
          <label>Neue Priorität<input required maxLength={64} value={priorityForm.code} onChange={event=>setPriorityForm({...priorityForm,code:event.target.value})} placeholder="high"/></label>
          <label>Name der Priorität<input required maxLength={120} value={priorityForm.name} onChange={event=>setPriorityForm({...priorityForm,name:event.target.value})}/></label>
          <label>Rang<input type="number" min={1} value={priorityForm.rank} onChange={event=>setPriorityForm({...priorityForm,rank:event.target.value})}/></label>
          <label>Farbe<input type="color" value={priorityForm.color} onChange={event=>setPriorityForm({...priorityForm,color:event.target.value})}/></label>
          <button type="submit" disabled={busy}>Priorität anlegen</button>
        </form>}
      </div>
    </details>}

    <Section title="Suche und Filter" description="Filter sind kombinierbar und werden vollständig serverseitig angewendet.">
      <div className="ops-filters">
        <label>Von<input type="date" value={filters.from} onChange={event=>updateFilter('from',event.target.value)}/></label>
        <label>Bis<input type="date" value={filters.to} onChange={event=>updateFilter('to',event.target.value)}/></label>
        <label>Objekt<select aria-label="Objektfilter" value={filters.site_id} onChange={event=>updateFilter('site_id',event.target.value)}><option value="">Alle</option>{sites.map(site=><option key={site.id} value={site.id}>{site.name}</option>)}</select></label>
        <label>Kategorie<select value={filters.category_id} onChange={event=>updateFilter('category_id',event.target.value)}><option value="">Alle</option>{categories.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label>Priorität<select value={filters.priority_code} onChange={event=>updateFilter('priority_code',event.target.value)}><option value="">Alle</option>{priorities.map(item=><option key={item.code} value={item.code}>{item.name}</option>)}</select></label>
        <label>Status<select value={filters.status} onChange={event=>updateFilter('status',event.target.value)}><option value="">Alle</option><option value="open">Offen</option><option value="closed">Abgeschlossen</option></select></label>
        <label>Mitarbeiter<select value={filters.created_by} onChange={event=>updateFilter('created_by',event.target.value)}><option value="">Alle</option>{users.map(user=><option key={user.id} value={user.id}>{user.email}</option>)}</select></label>
        <label className="ops-check"><input type="checkbox" checked={filters.critical==='true'} onChange={event=>updateFilter('critical',event.target.checked?'true':'')}/> Nur kritische Ereignisse</label>
        <label className="ops-check"><input type="checkbox" checked={filters.corrected==='true'} onChange={event=>updateFilter('corrected',event.target.checked?'true':'')}/> Nur korrigierte Einträge</label>
        <label>Freitext<input value={filters.q} onChange={event=>updateFilter('q',event.target.value)} placeholder="Text, Objekt oder Autor"/></label>
        <label>Sortierung<select value={filters.sort} onChange={event=>updateFilter('sort',event.target.value as SortKey)}>{sortKeys.map(key=><option key={key} value={key}>{sortLabels[key]}</option>)}</select></label>
        <label>Richtung<select value={filters.dir} onChange={event=>updateFilter('dir',event.target.value as Filters['dir'])}><option value="desc">Absteigend</option><option value="asc">Aufsteigend</option></select></label>
        <label>Seitengröße<select value={filters.pageSize} onChange={event=>updateFilter('pageSize',Number(event.target.value))}><option value={25}>25</option><option value={50}>50</option><option value={100}>100</option></select></label>
        <button type="button" className="ops-secondary" onClick={resetFilters}>Filter zurücksetzen</button>
      </div>
      {activeFilters.length>0&&<div className="watchbook-active-filters" aria-label="Aktive Filter">
        <span>Aktive Filter:</span>
        {activeFilters.map(filter=><button type="button" key={filter.key} className="ops-secondary" onClick={()=>resetFilter(filter.key)} aria-label={`Filter entfernen: ${filter.label}`}>{filter.label} ×</button>)}
      </div>}
    </Section>

    <Section id="watchbook-entries" title="Aktuelle Ereignisse" description={`${pagination.total===null?'':`${formatNumber(pagination.total)} Einträge · `}serverseitig sortiert und seitenweise geladen.`}
      actions={<div className="watchbook-view-tabs" role="tablist" aria-label="Darstellung">
        <button type="button" role="tab" aria-selected={view==='table'} className={view==='table'?'active':''} onClick={()=>changeView('table')}>Tabelle</button>
        <button type="button" role="tab" aria-selected={view==='timeline'} className={view==='timeline'?'active':''} onClick={()=>changeView('timeline')}>Ereignisverlauf</button>
      </div>}>
      <div className="ops-tab-panel" role="tabpanel" aria-label={view==='table'?'Tabellarische Ansicht':'Chronologische Ereignisansicht'}>
        {loading?<LoadingSkeleton rows={5}/>:view==='table'
          ?<ResponsiveTable columns={columns} rows={entries} rowKey={row=>row.id} caption="Wachbucheinträge" empty={emptyState}/>
          :entries.length===0?<div className="ops-empty" role="status">{emptyState}</div>
            :<ol className="watchbook-timeline">
              {Object.entries(timelineGroups).map(([day,rows])=><li key={day} className="watchbook-timeline-item">
                <h4>{day}</h4>
                <ol>{rows.map(row=><li key={row.id}>
                  <div className="watchbook-timeline-head">
                    <time dateTime={row.created_at}>{formatDateTime(row.created_at)}</time>
                    <Badge tone={priorityTone(row.priority_code)}>{row.priority_name}</Badge>
                    <Badge tone={statusTone(row.status)}>{statusLabel(row.status)}</Badge>
                    {row.corrected_at&&<Badge tone="info">Korrigiert</Badge>}
                  </div>
                  <strong>{row.subject??row.category_name}</strong>
                  <span className="watchbook-content">{row.content}</span>
                  <small>{row.site_name??'Ohne Objekt'} · {row.author_email} · Revision {formatNumber(row.revision_no)} · {hashLabel(row)}</small>
                  {renderActions(row)}
                </li>)}</ol>
              </li>)}
            </ol>}
        <Pagination page={filters.page} pages={pagination.pages} total={pagination.total} onChange={page=>updateFilter('page',page)} label="Einträge"/>
      </div>
      {canRead&&<div className="watchbook-export-grid">
        <a className="ops-secondary" href={`${exportHref}&report=day&format=pdf`}>Tagesbericht (PDF)</a>
        <a className="ops-secondary" href={`${exportHref}&report=week&format=csv`}>Wochenbericht (CSV)</a>
        <a className="ops-secondary" href={`${exportHref}&report=month&format=pdf`}>Monatsbericht (PDF)</a>
        {filters.site_id&&<a className="ops-secondary" href={`${exportHref}&report=object&format=csv`}>Objektbericht (CSV)</a>}
        <a className="ops-secondary" href={`${exportHref}&report=shift&format=pdf`}>Schichtbericht (PDF)</a>
        <a className="ops-secondary" href={`${exportHref}&report=critical&format=csv`}>Kritische Ereignisse (CSV)</a>
        <a className="ops-secondary" href={`${exportHref}&report=open&format=pdf`}>Offene Einträge (PDF)</a>
        <a className="ops-secondary" href={`${exportHref}&report=history&format=csv`}>Historie (CSV)</a>
      </div>}
    </Section>
    </>}

    {effectiveSection!=='entries'&&effectiveSection!=='intelligence'&&sectionVisible(effectiveSection)&&<WatchbookOperationsPanel
      section={effectiveSection}
      context={intelligenceContext}
      canWrite={canMeasure}
      canIncidentsRead={canIncidentsRead}
      canIncidentsWrite={canIncidentsWrite}
      canHandoverRead={canHandoverRead}
      canHandoverWrite={canHandoverWrite}
      canEscalate={canEscalate}
      entries={entries}
      users={users}
      onChanged={()=>{void loadBase();void loadEntries();}}
    />}

    {correction&&<ReasonDialog
      title="Wachbucheintrag korrigieren"
      description="Die Korrektur wird als neue Revision gespeichert. Die bisherigen Revisionen bleiben unverändert; Begründung und Zeitpunkt sind Teil der Historie."
      label="Begründung der Korrektur"
      value={correction.reason}
      onChange={value=>setCorrection(current=>current?{...current,reason:value}:current)}
      onConfirm={()=>void submitCorrection()}
      onClose={()=>setCorrection(null)}
      busy={busy}
      confirmLabel="Korrektur speichern"
      disabled={!canCorrect}
    >
      <div className="ops-form-grid">
        <label>Betreff<input maxLength={200} value={correction.subject} onChange={event=>setCorrection(current=>current?{...current,subject:event.target.value}:current)}/></label>
        <label>Kategorie<select value={correction.category_id} onChange={event=>setCorrection(current=>current?{...current,category_id:event.target.value}:current)}>{categories.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label>Priorität<select value={correction.priority_code} onChange={event=>setCorrection(current=>current?{...current,priority_code:event.target.value}:current)}>{priorities.map(item=><option key={item.code} value={item.code}>{item.name}</option>)}</select></label>
        <label>Status<select aria-label="Status der Korrektur" value={correction.status} disabled={correction.status==='closed'} onChange={event=>setCorrection(current=>current?{...current,status:event.target.value as 'open'|'closed'}:current)}>
          <option value="open">Offen</option><option value="closed">Abgeschlossen</option>
        </select></label>
        <label className="watchbook-full">Eintragstext<textarea rows={4} maxLength={10000} value={correction.content} onChange={event=>setCorrection(current=>current?{...current,content:event.target.value}:current)}/></label>
        <p className="watchbook-hinweis watchbook-full">Ausgegangen wird von Revision {formatNumber(correction.expected_revision_no)}. Bei einer zwischenzeitlichen Korrektur bricht der Server mit einem Konflikt ab.</p>
        {Object.entries(correctionErrors).length>0&&<p role="alert" className="watchbook-field-error watchbook-full">{Object.values(correctionErrors).join(' ')}</p>}
      </div>
    </ReasonDialog>}

    {detailEntry&&<div className="watchbook-drawer"><Modal title="Eintragsdetails" subtitle={detailEntry.subject??detailEntry.content.split('\n')[0]} onClose={closeDetails} wide>
      {detail===null?<LoadingSkeleton rows={6}/>:<div className="watchbook-details">
        <section className="watchbook-detail-section">
          <h4>Ereignis</h4>
          <dl className="ops-meta-list">
            <div className="ops-meta"><dt>Zeitpunkt</dt><dd>{formatDateTime(detailEntry.created_at)}</dd></div>
            <div className="ops-meta"><dt>Objekt</dt><dd>{detailEntry.site_name??'Ohne Objekt'}</dd></div>
            <div className="ops-meta"><dt>Kategorie</dt><dd>{detailEntry.category_name}</dd></div>
            <div className="ops-meta"><dt>Priorität</dt><dd><Badge tone={priorityTone(detailEntry.priority_code)}>{detailEntry.priority_name}</Badge></dd></div>
            <div className="ops-meta"><dt>Status</dt><dd><Badge tone={statusTone(detailEntry.status)}>{statusLabel(detailEntry.status)}</Badge></dd></div>
            <div className="ops-meta"><dt>Revision</dt><dd>{formatNumber(detailEntry.revision_no)}</dd></div>
            <div className="ops-meta"><dt>Ersteller</dt><dd>{detailEntry.author_email}</dd></div>
            <div className="ops-meta"><dt>Letzte Korrektur</dt><dd>{detailEntry.corrected_at?formatDateTime(detailEntry.corrected_at):'Keine'}</dd></div>
          </dl>
          {detailEntry.subject&&<strong>{detailEntry.subject}</strong>}
          <p className="watchbook-content">{detailEntry.content}</p>
          {canCorrect&&<button type="button" onClick={()=>openCorrection(detailEntry)}>Eintrag korrigieren</button>}
        </section>
        <section className="watchbook-detail-section">
          <h4>Änderungen und Revisionen</h4>
          <p className="watchbook-hinweis">Jede Korrektur erzeugt eine neue Revision. Die vorherige Fassung bleibt in der Historie sichtbar.</p>
          <div className="ops-inline-form">
            {canRead&&<button type="button" className="ops-secondary" onClick={()=>void openHistory(detailEntry)}>Revisionshistorie öffnen</button>}
            {canIntegrity&&<button type="button" className="ops-secondary" onClick={()=>void openIntegrity(detailEntry)}>Integrität dieses Eintrags prüfen</button>}
          </div>
          <dl className="ops-meta-list">
            <div className="ops-meta"><dt>Prüfdaten</dt><dd>{hashLabel(detailEntry)}</dd></div>
            <div className="ops-meta"><dt>Integritätsstatus</dt><dd>{canIntegrity?'Auf Anfrage prüfbar':'Nicht freigegeben'}</dd></div>
          </dl>
        </section>
        <section className="watchbook-detail-section">
          <h4>Maßnahmen</h4>
          <ResponsiveTable columns={measureColumns} rows={detail.measures} rowKey={row=>row.id} caption="Zugeordnete Maßnahmen" empty="Keine Maßnahmen zugeordnet"/>
          {Object.entries(measureHistory).filter((entry):entry is [string,MeasureHistoryRow[]|null]=>entry[1]!==undefined).map(([id,rows])=><div key={id} className="watchbook-measure-history">
            <h5>Verlauf der Maßnahme {id.slice(0,8)}</h5>
            {rows===null?<LoadingSkeleton rows={2}/>:rows.length===0?<EmptyState>Keine Historie vorhanden</EmptyState>:<ol className="ops-history">
              {rows.map(row=><li key={row.id}><time dateTime={row.created_at}>{formatDateTime(row.created_at)}</time>
                <span>{statusLabel(row.event_type)}{row.from_status?` · von ${statusLabel(row.from_status)}`:''}{row.to_status?` nach ${statusLabel(row.to_status)}`:''}</span>
                {row.comment&&<span className="watchbook-content">{row.comment}</span>}</li>)}
            </ol>}
          </div>)}
          {canMeasure&&<form className="ops-inline-form" onSubmit={createMeasure}>
            <label>Titel<input required maxLength={240} value={measureForm.title} onChange={event=>setMeasureForm({...measureForm,title:event.target.value})}/></label>
            <label>Beschreibung<input maxLength={4000} value={measureForm.description} onChange={event=>setMeasureForm({...measureForm,description:event.target.value})}/></label>
            <label>Priorität<select value={measureForm.priority} onChange={event=>setMeasureForm({...measureForm,priority:event.target.value})}>{['critical','high','medium','low'].map(code=><option key={code} value={code}>{statusLabel(code)}</option>)}</select></label>
            <label>Status<select value={measureForm.status} onChange={event=>setMeasureForm({...measureForm,status:event.target.value})}>{measureStatuses.map(status=><option key={status} value={status}>{statusLabel(status)}</option>)}</select></label>
            <label>Bearbeiter<select value={measureForm.assigned_user_id} onChange={event=>setMeasureForm({...measureForm,assigned_user_id:event.target.value})}><option value="">–</option>{users.map(user=><option key={user.id} value={user.id}>{user.email}</option>)}</select></label>
            <label>Fällig<input type="datetime-local" value={measureForm.due_at} onChange={event=>setMeasureForm({...measureForm,due_at:event.target.value})}/></label>
            <button type="submit" disabled={busy}>Maßnahme anlegen</button>
          </form>}
        </section>
        <section className="watchbook-detail-section">
          <h4>Anhänge aus dem DMS</h4>
          {!canAttachRead?<p className="watchbook-hinweis">Dokumentverknüpfungen sind für Ihre Rolle nicht freigegeben.</p>:<ResponsiveTable columns={[
            {key:'document',label:'Dokument',render:row=>documentLabel(row)},
            {key:'category',label:'Kategorie',render:row=>row.category},
            {key:'note',label:'Notiz',render:row=>row.note??'–'},
            {key:'created',label:'Verknüpft',render:row=>formatDateTime(row.created_at)},
          ]} rows={detail.documents} rowKey={row=>row.id} caption="Verknüpfte Dokumente" empty="Keine Anhänge verknüpft"/>}
          {canAttachWrite&&<form className="ops-inline-form" onSubmit={attachDocument}>
            <label>Dokument<select required value={attachmentForm.document_id} onChange={event=>setAttachmentForm({...attachmentForm,document_id:event.target.value})}><option value="">Bitte wählen</option>{detail.document_options.map(doc=><option key={doc.id} value={doc.id}>{documentLabel(doc)}</option>)}</select></label>
            <label>Kategorie<select value={attachmentForm.category} onChange={event=>setAttachmentForm({...attachmentForm,category:event.target.value})}><option value="attachment">Anhang</option><option value="photo">Foto</option><option value="report">Bericht</option><option value="evidence">Beweis</option></select></label>
            <label>Notiz<input maxLength={1000} value={attachmentForm.note} onChange={event=>setAttachmentForm({...attachmentForm,note:event.target.value})}/></label>
            <button type="submit" disabled={busy}>Dokument verknüpfen</button>
          </form>}
        </section>
        <section className="watchbook-detail-section">
          <h4>Schichtübergaben</h4>
          {!canLinkRead?<p className="watchbook-hinweis">Schichtübergaben sind für Ihre Rolle nicht freigegeben.</p>:<ResponsiveTable columns={[
            {key:'handover',label:'Übergabe',render:row=>row.handover_id.slice(0,8)},
            {key:'status',label:'Status',render:row=><Badge tone={statusTone(row.handover_status)}>{statusLabel(row.handover_status)}</Badge>},
            {key:'created',label:'Erstellt',render:row=>formatDateTime(row.handover_created_at)},
          ]} rows={detail.handover_links} rowKey={row=>row.id} caption="Verknüpfte Schichtübergaben" empty="Keine Schichtübergabe verknüpft"/>}
          {canLinkWrite&&<form className="ops-inline-form" onSubmit={linkHandover}>
            <label>Übergabe<select required value={handoverForm.handover_id} onChange={event=>setHandoverForm({...handoverForm,handover_id:event.target.value})}><option value="">Bitte wählen</option>{detail.handover_options.map(handover=><option key={handover.id} value={handover.id}>{handover.title} · {handover.status}</option>)}</select></label>
            <button type="submit" disabled={busy}>Übergabe verknüpfen</button>
          </form>}
        </section>
      </div>}
    </Modal></div>}

    {historyEntry&&<Modal title={`Revisionshistorie · ${historyEntry.id.slice(0,8)}`} subtitle={historyEntry.subject??historyEntry.content.split('\n')[0]} onClose={()=>setHistoryEntry(null)} wide>
      {history===null?<LoadingSkeleton rows={3}/>:history.length===0?<EmptyState>Keine Revisionen vorhanden</EmptyState>:<ol className="ops-history watchbook-history">
        {history.map((row,index)=>{
          const previous=history[index-1];
          const changed=previous?[
            previous.category_name!==row.category_name?'Kategorie':null,
            previous.priority_name!==row.priority_name?'Priorität':null,
            previous.status!==row.status?'Status':null,
            previous.content!==row.content?'Inhalt':null,
            previous.subject!==row.subject?'Betreff':null,
          ].filter(Boolean):['Originaleintrag'];
          return <li key={row.id}>
            <div><strong>Revision {formatNumber(row.revision_no)}</strong> · <time dateTime={row.created_at}>{formatDateTime(row.created_at)}</time> · {row.author_email}</div>
            <div><Badge tone={priorityTone(row.priority_code??'')}>{row.priority_name}</Badge> <Badge tone={statusTone(row.status)}>{statusLabel(row.status)}</Badge> <span className="watchbook-change">{changed.join(', ')}</span></div>
            <div className="watchbook-history-compare">
              <div><strong>Vorher</strong><span>{previous?`${previous.subject??''} · ${statusLabel(previous.status)}`:'Keine vorherige Fassung'}</span><span className="watchbook-content">{previous?.content??'–'}</span></div>
              <div><strong>Nach dieser Revision</strong><span>{row.subject??'–'} · {statusLabel(row.status)}</span><span className="watchbook-content">{row.content}</span></div>
            </div>
            {row.revision_reason&&<p className="watchbook-reason">Begründung: {row.revision_reason}</p>}
            <p className="watchbook-hinweis">Prüfdaten: {row.hash_present?`vorhanden${row.hash_algorithm_version?` (${row.hash_algorithm_version})`:''}`:'historisch nicht vorhanden'} · HMAC-Version: {row.hmac_version??'nicht verfügbar'}. Hashwerte werden nicht angezeigt.</p>
          </li>;
        })}
      </ol>}
    </Modal>}

    {integrityEntry&&<Modal title="Integritätsprüfung des Eintrags" subtitle={integrityEntry.subject??integrityEntry.content.split('\n')[0]} onClose={()=>setIntegrityEntry(null)}>
      {entryIntegrity===null?<LoadingSkeleton rows={2}/>:<div className="ops-meta-grid">
        <div className="ops-meta"><dt>Ergebnis</dt><dd><Badge tone={entryIntegrity.valid?'good':'critical'}>{entryIntegrity.valid?'Geprüft – keine Abweichung':'Abweichung festgestellt'}</Badge></dd></div>
        <div className="ops-meta"><dt>Geprüfte Revisionen</dt><dd>{formatNumber(entryIntegrity.checked_revisions)}</dd></div>
        <div className="ops-meta"><dt>Erste Abweichung</dt><dd>{entryIntegrity.first_failure?`${integrityStatusLabels[entryIntegrity.first_failure.status]} (${entryIntegrity.first_failure.status}): ${entryIntegrity.first_failure.reason}${entryIntegrity.first_failure.revision_no!==null?` · Revision ${formatNumber(entryIntegrity.first_failure.revision_no)}`:''}`:'–'}</dd></div>
        <div className="ops-meta"><dt>Statuszählung</dt><dd>{Object.entries(entryIntegrity.status_counts??{}).filter(([,count])=>count>0).map(([status,count])=>`${status}: ${formatNumber(count)}`).join(' · ')}</dd></div>
        <div className="ops-meta"><dt>HMAC-Nachweis</dt><dd>{entryIntegrity.hmac_available?'Verfügbar':'Nicht verfügbar'}</dd></div>
        <div className="ops-meta"><dt>Authentifizierung</dt><dd>{entryIntegrity.authenticated?'Bestätigt':'Nicht bestätigt'}</dd></div>
        <div className="ops-meta"><dt>Hash-Schlüssel</dt><dd>Nie im Frontend verfügbar</dd></div>
      </div>}
    </Modal>}
  </div>;

  function scrollToForm(critical=false){
    if(critical)setForm(current=>({...current,priority_code:'critical'}));
    scrollTo('watchbook-form');
  }
}

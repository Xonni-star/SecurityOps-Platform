import {FormEvent,useEffect,useState} from 'react';
import {useSearchParams} from 'react-router-dom';
import {api,apiPaged,hasPermission} from '../lib/api';
import {formatDateTime,formatNumber} from '../lib/format';
import {statusLabel} from '../lib/status';
import {uuid} from '../lib/uuid';
import {Badge,LoadingSkeleton,Modal,EmptyState,ErrorState,ResponsiveTable,Pagination,Section,TableColumn} from '../components/operative/Common';
import {ReasonDialog} from '../components/dms2/parts';
import '../styles/watchbook.css';

type Option={id:string;code:string;name:string;color?:string;rank?:number};
type SiteOption={id:string;name:string};
type Entry={
  id:string;revision_id:string;revision_no:number;subject:string|null;content:string;status:'open'|'closed';
  category_id:string;category_code:string;category_name:string;
  priority_id:string;priority_code:string;priority_name:string;priority_rank:number;
  site_id:string|null;site_name:string|null;author_email:string;created_at:string;
  correction_reason:string|null;corrected_at:string|null;revision_hash:string|null;
};
type Summary={
  total_entries:number;entries_today:number;entries_week:number;open_entries:number;
  critical_entries:number;high_entries:number;corrected_entries:number;entries_without_hash:number;
  last_change:string|null;open_actions:number|null;pending_handovers:number|null;integrity_last_check:string|null;
};
type Integrity={valid:boolean;checked_entries:number;checked_revisions:number;invalid:string[]};
type HistoryRow={id:string;revision_no:number;subject:string|null;content:string;status:'open'|'closed';created_at:string;author_email:string;category_name:string;priority_name:string;priority_code?:string;correction_of_revision_id:string|null;revision_reason?:string|null};
type EntryIntegrity={valid:boolean;checked_revisions:number;first_failure:{revision_id:string;revision_no:number;reason:string}|null};
type Measure={id:string;title:string;description:string|null;status:string;priority:string;due_at:string|null;assignee_email:string|null;site_name:string|null;created_at:string};
type DocumentLink={id:string;document_id:string;category:string;note:string|null;created_at:string;linked_by_email:string|null;title?:string;document_number?:string};
type HandoverLink={id:string;handover_id:string;handover_status:string;shift_id:string|null;handover_created_at:string};
type DmsOption={id:string;title?:string;document_number?:string;document_type?:string};
type HandoverOption={id:string;title:string;status:string};
type UserOption={id:string;email:string};
type DetailData={measures:Measure[];documents:DocumentLink[];handover_links:HandoverLink[];document_options:DmsOption[];handover_options:HandoverOption[];user_options:UserOption[]};
type Filters={
  from:string;to:string;site_id:string;category_id:string;priority_code:string;status:string;
  critical:string;q:string;sort:'date'|'priority'|'site';dir:'asc'|'desc';page:number;pageSize:number;
};
type CorrectionState={entry:Entry;reason:string;subject:string;category_id:string;priority_code:string;content:string;status:'open'|'closed'};
type MeasureForm={title:string;description:string;priority:string;status:string;assigned_user_id:string;due_at:string};

const emptyFilters:Filters={from:'',to:'',site_id:'',category_id:'',priority_code:'',status:'',critical:'',q:'',sort:'date',dir:'desc',page:1,pageSize:25};
const emptyMeasure:MeasureForm={title:'',description:'',priority:'medium',status:'open',assigned_user_id:'',due_at:''};
const measureStatuses=['open','in_progress','on_hold','waiting_document','waiting_approval','done','cancelled'] as const;

function priorityTone(code:string):'critical'|'high'|'medium'|'low'|'neutral'{
  if(code==='critical')return 'critical';if(code==='high')return 'high';if(code==='medium')return 'medium';if(code==='low')return 'low';return 'neutral';
}
function statusTone(status:string):'good'|'warning'{return status==='closed'||status==='done'?'good':'warning';}
function message(cause:unknown){return cause instanceof Error?cause.message:'Die Anfrage konnte nicht abgeschlossen werden.';}
function queryString(filters:Filters){const params=new URLSearchParams();for(const [key,value] of Object.entries(filters))if(value!==''&&value!==undefined)params.set(key,String(value));return params.toString();}
function exportQuery(filters:Filters){
  const params=new URLSearchParams();
  for(const key of ['from','to','site_id','category_id','priority_code','status','critical','q'] as const){
    if(filters[key])params.set(key,String(filters[key]));
  }
  return params.toString();
}
function documentLabel(row:DmsOption){return row.title||row.document_number||row.id.slice(0,8);}

export function Watchbook(){
  const [searchParams]=useSearchParams();
  const [entries,setEntries]=useState<Entry[]>([]);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [success,setSuccess]=useState('');
  const [summary,setSummary]=useState<Summary|null>(null);
  const [integrity,setIntegrity]=useState<Integrity|null>(null);
  const [categories,setCategories]=useState<Option[]>([]);
  const [priorities,setPriorities]=useState<Option[]>([]);
  const [sites,setSites]=useState<SiteOption[]>([]);
  const [filters,setFilters]=useState<Filters>({...emptyFilters,site_id:searchParams.get('site')??''});
  const [pagination,setPagination]=useState({total:null as number|null,pages:1});
  const [form,setForm]=useState({site_id:searchParams.get('site')??'',category_id:'',priority_code:'',subject:'',detail:'',client_entry_id:uuid()});
  const [busy,setBusy]=useState(false);
  const [correction,setCorrection]=useState<CorrectionState|null>(null);
  const [historyEntry,setHistoryEntry]=useState<Entry|null>(null);
  const [history,setHistory]=useState<HistoryRow[]|null>(null);
  const [integrityEntry,setIntegrityEntry]=useState<Entry|null>(null);
  const [entryIntegrity,setEntryIntegrity]=useState<EntryIntegrity|null>(null);
  const [detailEntry,setDetailEntry]=useState<Entry|null>(null);
  const [detail,setDetail]=useState<DetailData|null>(null);
  const [measureForm,setMeasureForm]=useState<MeasureForm>(emptyMeasure);
  const [attachmentForm,setAttachmentForm]=useState({document_id:'',category:'attachment',note:''});
  const [handoverForm,setHandoverForm]=useState({handover_id:''});

  const loadBase=async()=>{
    const [nextCategories,nextPriorities,nextSites,nextSummary,nextIntegrity]=await Promise.all([
      api<Option[]>('/watchbook/categories').catch(()=>[]),
      api<Option[]>('/watchbook/priorities').catch(()=>[]),
      api<SiteOption[]>('/sites').catch(()=>[]),
      api<Summary|null>('/watchbook/summary').catch(()=>null),
      api<Integrity|null>('/watchbook/integrity').catch(()=>null),
    ]);
    setCategories(nextCategories??[]);setPriorities(nextPriorities??[]);setSites(nextSites??[]);
    setSummary(nextSummary??null);setIntegrity(nextIntegrity??null);
    setForm(current=>({...current,category_id:current.category_id||nextCategories?.[0]?.id||'',priority_code:current.priority_code||nextPriorities?.[0]?.code||''}));
  };

  const loadEntries=async()=>{
    setLoading(true);
    try{
      const result=await apiPaged<Entry[]>(`/watchbook/entries?${queryString(filters)}`);
      setEntries(result.data??[]);setPagination({total:result.total,pages:result.pages});setError('');
    }catch(cause){setError(message(cause));}
    finally{setLoading(false);}
  };

  useEffect(()=>{void loadBase();},[]);
  useEffect(()=>{void loadEntries();},[filters]);

  const updateFilter=<K extends keyof Filters>(key:K,value:Filters[K])=>setFilters(current=>({...current,[key]:value,page:key==='page'?Number(value):1}));

  const create=async(event:FormEvent)=>{
    event.preventDefault();
    const subject=form.subject.trim();const detailText=form.detail.trim();
    if(!subject||!detailText){setError('Bitte Betreff und Beschreibung angeben.');return;}
    setBusy(true);
    try{
      await api('/watchbook/entries',{method:'POST',body:JSON.stringify({
        site_id:form.site_id||null,category_id:form.category_id,priority_code:form.priority_code,
        subject,content:detailText,client_entry_id:form.client_entry_id,
      })});
      setForm(current=>({...current,subject:'',detail:'',client_entry_id:uuid()}));
      setSuccess('Der Eintrag wurde revisionssicher gespeichert.');setError('');
      await Promise.all([loadEntries(),loadBase()]);
    }catch(cause){setError(message(cause));setSuccess('');}
    finally{setBusy(false);}
  };

  const openCorrection=(entry:Entry)=>setCorrection({entry,reason:'',subject:entry.subject??'',category_id:entry.category_id,priority_code:entry.priority_code,content:entry.content,status:entry.status});

  const submitCorrection=async()=>{
    if(!correction)return;
    if(!correction.reason.trim())return;
    setBusy(true);
    try{
      await api(`/watchbook/entries/${correction.entry.id}/corrections`,{method:'POST',body:JSON.stringify({
        reason:correction.reason.trim(),subject:correction.subject.trim()||null,category_id:correction.category_id,priority_code:correction.priority_code,
        content:correction.content,status:correction.status,
      })});
      setCorrection(null);setSuccess('Die Korrektur wurde als neue Revision gespeichert.');setError('');
      await Promise.all([loadEntries(),loadBase()]);
    }catch(cause){setError(message(cause));setSuccess('');}
    finally{setBusy(false);}
  };

  const openHistory=async(entry:Entry)=>{
    setHistoryEntry(entry);setHistory(null);
    try{setHistory((await api<HistoryRow[]|null>(`/watchbook/entries/${entry.id}/history`))??null);}
    catch(cause){setError(message(cause));}
  };

  const openIntegrity=async(entry:Entry)=>{
    setIntegrityEntry(entry);setEntryIntegrity(null);
    try{setEntryIntegrity((await api<EntryIntegrity|null>(`/watchbook/entries/${entry.id}/integrity`))??null);}
    catch(cause){setError(message(cause));}
  };

  const loadDetails=async(entry:Entry)=>{
    setDetailEntry(entry);setDetail(null);setMeasureForm(emptyMeasure);setAttachmentForm({document_id:'',category:'attachment',note:''});setHandoverForm({handover_id:''});
    try{
      const [nextMeasures,nextDocuments,nextLinks,nextDocumentsOptions,nextHandovers,nextUsers]=await Promise.all([
        api<Measure[]|null>(`/watchbook/measures?entry_id=${entry.id}`).catch(()=>[]),
        api<DocumentLink[]|null>(`/watchbook/entries/${entry.id}/documents`).catch(()=>[]),
        api<HandoverLink[]|null>(`/watchbook/entries/${entry.id}/handover-links`).catch(()=>[]),
        api<DmsOption[]|null>('/dms/documents').catch(()=>[]),
        api<HandoverOption[]|null>('/handover-protocols').catch(()=>[]),
        api<UserOption[]|null>('/watchbook/users').catch(()=>[]),
      ]);
      setDetail({measures:nextMeasures??[],documents:nextDocuments??[],handover_links:nextLinks??[],document_options:nextDocumentsOptions??[],handover_options:nextHandovers??[],user_options:nextUsers??[]});
    }catch(cause){setError(message(cause));}
  };

  const createMeasure=async(event:FormEvent)=>{
    event.preventDefault();if(!detailEntry||!measureForm.title.trim())return;
    setBusy(true);
    try{
      await api('/watchbook/measures',{method:'POST',body:JSON.stringify({
        entry_id:detailEntry.id,title:measureForm.title.trim(),description:measureForm.description.trim()||undefined,
        priority:measureForm.priority,status:measureForm.status,assigned_user_id:measureForm.assigned_user_id||undefined,
        due_at:measureForm.due_at?new Date(measureForm.due_at).toISOString():undefined,
      })});
      setSuccess('Die Maßnahme wurde dem Wachbucheintrag zugeordnet.');setError('');
      await loadDetails(detailEntry);
    }catch(cause){setError(message(cause));setSuccess('');}
    finally{setBusy(false);}
  };

  const changeMeasureStatus=async(measure:Measure,status:string)=>{
    if(!detailEntry)return;
    try{
      await api(`/watchbook/measures/${measure.id}`,{method:'PATCH',body:JSON.stringify({status})});
      setSuccess('Maßnahmenstatus aktualisiert.');await loadDetails(detailEntry);
    }catch(cause){setError(message(cause));}
  };

  const attachDocument=async(event:FormEvent)=>{
    event.preventDefault();if(!detailEntry||!attachmentForm.document_id)return;
    setBusy(true);
    try{
      await api(`/watchbook/entries/${detailEntry.id}/documents`,{method:'POST',body:JSON.stringify({
        document_id:attachmentForm.document_id,category:attachmentForm.category,note:attachmentForm.note.trim()||undefined,
      })});
      setSuccess('Freigegebenes Dokument als Anhang verknüpft.');setError('');await loadDetails(detailEntry);
    }catch(cause){setError(message(cause));setSuccess('');}
    finally{setBusy(false);}
  };

  const linkHandover=async(event:FormEvent)=>{
    event.preventDefault();if(!detailEntry||!handoverForm.handover_id)return;
    setBusy(true);
    try{
      await api(`/watchbook/entries/${detailEntry.id}/handover-links`,{method:'POST',body:JSON.stringify({handover_id:handoverForm.handover_id})});
      setSuccess('Schichtübergabe mit dem Eintrag verknüpft.');setError('');await loadDetails(detailEntry);
    }catch(cause){setError(message(cause));setSuccess('');}
    finally{setBusy(false);}
  };

  const runIntegrity=async()=>{
    try{
      const result=await api<Integrity>('/watchbook/integrity');if(!result)throw new Error('Keine Integritätsauskunft erhalten.');
      setIntegrity(result);
      setSuccess(result.valid?'Integritätsprüfung erfolgreich abgeschlossen.':'Integritätsprüfung hat Abweichungen festgestellt.');
    }catch(cause){setError(message(cause));}
  };

  const scrollToForm=(critical=false)=>{
    if(critical)setForm(current=>({...current,priority_code:'critical'}));
    document.getElementById('watchbook-form')?.scrollIntoView({behavior:'smooth',block:'start'});
  };

  const measureColumns:TableColumn<Measure>[]=[
    {key:'title',label:'Maßnahme',render:row=><><strong>{row.title}</strong>{row.description&&<span className="watchbook-content">{row.description}</span>}</>},
    {key:'status',label:'Status',render:row=><select aria-label={`Status für ${row.title}`} value={row.status} onChange={event=>void changeMeasureStatus(row,event.target.value)}>{measureStatuses.map(status=><option key={status} value={status}>{status}</option>)}</select>},
    {key:'priority',label:'Priorität',render:row=><Badge tone={priorityTone(row.priority)}>{row.priority}</Badge>},
    {key:'due',label:'Fällig',render:row=>row.due_at?formatDateTime(row.due_at):'–'},
    {key:'assignee',label:'Bearbeiter',render:row=>row.assignee_email??'–'},
  ];
  const columns:TableColumn<Entry>[]=[
    {key:'created_at',label:'Zeitpunkt',render:row=><time dateTime={row.created_at}>{formatDateTime(row.created_at)}</time>},
    {key:'site',label:'Objekt',render:row=>row.site_name??'–'},
    {key:'category',label:'Kategorie',render:row=>row.category_name},
    {key:'priority',label:'Priorität',render:row=><Badge tone={priorityTone(row.priority_code)} title={row.priority_name}>{row.priority_name}</Badge>},
    {key:'content',label:'Eintrag',render:row=><span className="watchbook-content">{row.subject&&<strong>{row.subject} · </strong>}{row.content}</span>},
    {key:'status',label:'Status',render:row=><Badge tone={statusTone(row.status)}>{statusLabel(row.status)}</Badge>},
    {key:'revision',label:'Revision',render:row=>`${formatNumber(row.revision_no)}${row.correction_reason?' · korrigiert':''}`},
    {key:'integrity',label:'Integrität',render:row=>row.revision_hash?<Badge tone="good">Hash vorhanden</Badge>:<Badge tone="warning">Historisch ohne Hash</Badge>},
    {key:'actions',label:'Aktionen',render:row=><div className="watchbook-row-actions">
      <button type="button" className="ops-secondary" onClick={()=>void loadDetails(row)}>Details</button>
      <button type="button" className="ops-secondary" onClick={()=>void openHistory(row)}>Historie</button>
      <button type="button" className="ops-secondary" onClick={()=>void openIntegrity(row)}>Prüfen</button>
      {row.status==='open'&&<button type="button" onClick={()=>openCorrection(row)}>Korrigieren</button>}
    </div>},
  ];

  const integrityLabel=!integrity?'Prüfung ausstehend':!integrity.valid?'Abweichung festgestellt':summary?.entries_without_hash?'Historische Datensätze ohne Prüfdaten':'Integrität erfolgreich geprüft';
  const integrityTone=!integrity?'neutral':!integrity.valid?'critical':summary?.entries_without_hash?'warning':'good';
  const exportHref=`/api/v1/watchbook/export?${exportQuery(filters)}`;

  return <div className="ops-page watchbook-page">
    <header className="ops-head">
      <div><h2>Digitales Wachbuch</h2><p>Einträge revisionssicher erfassen, objektbezogen auswerten, Maßnahmen verknüpfen und Integrität nachvollziehbar prüfen.</p></div>
      <div className="ops-head-actions">
        <button type="button" onClick={()=>scrollToForm()}>Neuer Eintrag</button>
        <button type="button" className="ops-danger" onClick={()=>scrollToForm(true)}>Kritisches Ereignis melden</button>
      </div>
    </header>
    {error&&<ErrorState message={error} onRetry={()=>{void loadBase();void loadEntries();}}/>}
    {success&&<p role="status" className="ops-success">{success}</p>}

    <Section title="Wachbuch-Dashboard" description={`Kennzahlen aus dem berechtigten Datenbestand${summary?.integrity_last_check?` · letzte Integritätsprüfung ${formatDateTime(summary.integrity_last_check)}`:''}; ohne Beispielwerte.`}>
      <div className="ops-kpis">
        <button type="button" className="ops-kpi" onClick={()=>updateFilter('from','')}><span>Heute</span><strong>{summary?formatNumber(summary.entries_today):'–'}</strong></button>
        <button type="button" className="ops-kpi" onClick={()=>updateFilter('from',new Date().toISOString().slice(0,10))}><span>Diese Woche</span><strong>{summary?formatNumber(summary.entries_week):'–'}</strong></button>
        <button type="button" className="ops-kpi" onClick={()=>updateFilter('status','open')}><span>Offene Einträge</span><strong>{summary?formatNumber(summary.open_entries):'–'}</strong></button>
        <button type="button" className="ops-kpi" onClick={()=>updateFilter('critical','true')}><span>Kritische Ereignisse</span><strong>{summary?formatNumber(summary.critical_entries):'–'}</strong></button>
        <button type="button" className="ops-kpi" onClick={()=>updateFilter('priority_code','high')}><span>Hohe Priorität</span><strong>{summary?formatNumber(summary.high_entries):'–'}</strong></button>
        <div className="ops-kpi"><span>Offene Maßnahmen</span><strong>{summary?formatNumber(summary.open_actions??0):'–'}</strong></div>
        <div className="ops-kpi"><span>Ausstehende Übergaben</span><strong>{summary?formatNumber(summary.pending_handovers??0):'–'}</strong></div>
        <div className="ops-kpi"><span>Letzte Änderung</span><strong className="ops-kpi-text">{summary?.last_change?formatDateTime(summary.last_change):'–'}</strong></div>
        <button type="button" className="ops-kpi" onClick={()=>void runIntegrity()}><span>Integritätsstatus</span><strong><Badge tone={integrityTone}>{integrityLabel}</Badge></strong></button>
      </div>
      {integrity&&!integrity.valid&&<p role="alert" className="ops-error">Betroffene Prüfungen: {integrity.invalid.join(', ')}</p>}
    </Section>

    <Section title="Schnelle Aktionen" description="Häufige Schritte direkt aus der Wachbuchübersicht.">
      <div className="ops-inline-form watchbook-quick">
        <button type="button" onClick={()=>document.getElementById('watchbook-form')?.scrollIntoView({behavior:'smooth'})}>Eintrag erfassen</button>
        <button type="button" className="ops-secondary" onClick={()=>updateFilter('status','open')}>Offene Maßnahmen / Einträge</button>
        <button type="button" className="ops-secondary" onClick={()=>document.getElementById('watchbook-site')?.focus()}>Objektwachbuch öffnen</button>
        <a className="ops-secondary" href={`${exportHref}&report=day&format=pdf`} target="_blank" rel="noreferrer">Tagesbericht als PDF</a>
        <a className="ops-secondary" href="/handovers">Schichtübergabe</a>
        <button type="button" className="ops-secondary" onClick={()=>void runIntegrity()}>Integritätsprüfung starten</button>
      </div>
    </Section>

    <Section id="watchbook-form" title="Neuen Wachbucheintrag erfassen" description="Objekt, Kategorie und Priorität werden serverseitig geprüft; Zeitpunkt und Ersteller stammen aus der Sitzung.">
      <form className="ops-form-grid" onSubmit={create}>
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
          <button type="submit" disabled={busy||!form.category_id||!form.priority_code}>Eintrag revisionssicher speichern</button>
          <span>{!hasPermission('watchbook:write')?'Ihre Rolle erlaubt das Erstellen nur für freigegebene Objekte.':'Ersteller und Zeitpunkt werden automatisch aus der Sitzung übernommen.'}</span>
        </div>
      </form>
    </Section>

    <Section title="Suche und Filter" description="Filter sind kombinierbar und werden vollständig serverseitig angewendet.">
      <div className="ops-filters">
        <label>Von<input type="date" value={filters.from} onChange={event=>updateFilter('from',event.target.value)}/></label>
        <label>Bis<input type="date" value={filters.to} onChange={event=>updateFilter('to',event.target.value)}/></label>
        <label>Objekt<select value={filters.site_id} onChange={event=>updateFilter('site_id',event.target.value)}><option value="">Alle</option>{sites.map(site=><option key={site.id} value={site.id}>{site.name}</option>)}</select></label>
        <label>Kategorie<select value={filters.category_id} onChange={event=>updateFilter('category_id',event.target.value)}><option value="">Alle</option>{categories.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label>Priorität<select value={filters.priority_code} onChange={event=>updateFilter('priority_code',event.target.value)}><option value="">Alle</option>{priorities.map(item=><option key={item.code} value={item.code}>{item.name}</option>)}</select></label>
        <label>Status<select value={filters.status} onChange={event=>updateFilter('status',event.target.value)}><option value="">Alle</option><option value="open">Offen</option><option value="closed">Abgeschlossen</option></select></label>
        <label className="ops-check"><input type="checkbox" checked={filters.critical==='true'} onChange={event=>updateFilter('critical',event.target.checked?'true':'')}/> Nur kritische Ereignisse</label>
        <label>Freitext<input value={filters.q} onChange={event=>updateFilter('q',event.target.value)} placeholder="Text, Objekt oder Autor"/></label>
        <label>Sortierung<select value={filters.sort} onChange={event=>updateFilter('sort',event.target.value as Filters['sort'])}><option value="date">Datum</option><option value="priority">Priorität</option><option value="site">Objekt</option></select></label>
        <label>Richtung<select value={filters.dir} onChange={event=>updateFilter('dir',event.target.value as Filters['dir'])}><option value="desc">Absteigend</option><option value="asc">Aufsteigend</option></select></label>
        <label>Seitengröße<select value={filters.pageSize} onChange={event=>updateFilter('pageSize',Number(event.target.value))}><option value={10}>10</option><option value={25}>25</option><option value={50}>50</option><option value={100}>100</option></select></label>
        <button type="button" className="ops-secondary" onClick={()=>setFilters({...emptyFilters,site_id:searchParams.get('site')??''})}>Filter zurücksetzen</button>
      </div>
    </Section>

    <Section title="Aktuelle Ereignisse" description={`${pagination.total===null?'':`${formatNumber(pagination.total)} Einträge · `}chronologisch, mit Revisions- und Integritätsstatus.`}>
      {loading?<LoadingSkeleton rows={5}/>:<ResponsiveTable columns={columns} rows={entries} rowKey={row=>row.id} caption="Wachbucheinträge" empty="Keine Einträge für die gewählten Filter"/>}
      <Pagination page={filters.page} pages={pagination.pages} total={pagination.total} onChange={page=>updateFilter('page',page)} label="Einträge"/>
      <div className="ops-inline-form">
        <a className="ops-secondary" href={`${exportHref}&report=shift&format=pdf`}>Schichtbericht (PDF)</a>
        <a className="ops-secondary" href={`${exportHref}&report=critical&format=csv`}>Kritische Ereignisse (CSV)</a>
        <a className="ops-secondary" href={`${exportHref}&report=day&format=csv`}>Tagesbericht (CSV)</a>
      </div>
    </Section>

    {correction&&<ReasonDialog
      title="Wachbucheintrag korrigieren"
      description="Die Korrektur wird als neue, unveränderliche Revision gespeichert. Begründung und Betreff sind Teil des Prüfmaterials."
      label="Begründung der Korrektur"
      value={correction.reason}
      onChange={value=>setCorrection(current=>current?{...current,reason:value}:current)}
      onConfirm={()=>void submitCorrection()}
      onClose={()=>setCorrection(null)}
      busy={busy}
      confirmLabel="Korrektur speichern"
    >
      <div className="ops-form-grid">
        <label>Betreff<input maxLength={200} value={correction.subject} onChange={event=>setCorrection(current=>current?{...current,subject:event.target.value}:current)}/></label>
        <label>Kategorie<select value={correction.category_id} onChange={event=>setCorrection(current=>current?{...current,category_id:event.target.value}:current)}>{categories.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label>Priorität<select value={correction.priority_code} onChange={event=>setCorrection(current=>current?{...current,priority_code:event.target.value}:current)}>{priorities.map(item=><option key={item.code} value={item.code}>{item.name}</option>)}</select></label>
        <label>Status<select value={correction.status} onChange={event=>setCorrection(current=>current?{...current,status:event.target.value as 'open'|'closed'}:current)}><option value="open">Offen</option><option value="closed">Abgeschlossen</option></select></label>
        <label className="watchbook-full">Eintragstext<textarea rows={4} maxLength={10000} value={correction.content} onChange={event=>setCorrection(current=>current?{...current,content:event.target.value}:current)}/></label>
      </div>
    </ReasonDialog>}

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
            {row.subject&&<strong>{row.subject}</strong>}
            <p className="watchbook-content">{row.content}</p>
            {row.revision_reason&&<p className="watchbook-reason">Begründung: {row.revision_reason}</p>}
          </li>;
        })}
      </ol>}
    </Modal>}

    {integrityEntry&&<Modal title="Integritätsprüfung des Eintrags" subtitle={integrityEntry.subject??integrityEntry.content.split('\n')[0]} onClose={()=>setIntegrityEntry(null)}>
      {entryIntegrity===null?<LoadingSkeleton rows={2}/>:<div className="ops-meta-grid">
        <div className="ops-meta"><dt>Ergebnis</dt><dd><Badge tone={entryIntegrity.valid?'good':'critical'}>{entryIntegrity.valid?'Geprüft – keine Abweichung':'Abweichung festgestellt'}</Badge></dd></div>
        <div className="ops-meta"><dt>Geprüfte Revisionen</dt><dd>{formatNumber(entryIntegrity.checked_revisions)}</dd></div>
        <div className="ops-meta"><dt>Erste Abweichung</dt><dd>{entryIntegrity.first_failure?`Revision ${formatNumber(entryIntegrity.first_failure.revision_no)} · ${entryIntegrity.first_failure.reason}`:'–'}</dd></div>
        <div className="ops-meta"><dt>Hash-Schlüssel</dt><dd>Nie im Frontend verfügbar</dd></div>
      </div>}
    </Modal>}

    {detailEntry&&<Modal title="Eintragsdetails" subtitle={detailEntry.subject??detailEntry.content.split('\n')[0]} onClose={()=>setDetailEntry(null)} wide>
      {detail===null?<LoadingSkeleton rows={6}/>:<div className="watchbook-details">
        <section>
          <h4>Maßnahmen</h4>
          <ResponsiveTable columns={measureColumns} rows={detail.measures} rowKey={row=>row.id} caption="Zugeordnete Maßnahmen" empty="Keine Maßnahmen zugeordnet"/>
          <form className="ops-inline-form" onSubmit={createMeasure}>
            <label>Titel<input required maxLength={240} value={measureForm.title} onChange={event=>setMeasureForm({...measureForm,title:event.target.value})}/></label>
            <label>Beschreibung<input maxLength={4000} value={measureForm.description} onChange={event=>setMeasureForm({...measureForm,description:event.target.value})}/></label>
            <label>Priorität<select value={measureForm.priority} onChange={event=>setMeasureForm({...measureForm,priority:event.target.value})}>{['critical','high','medium','low'].map(code=><option key={code} value={code}>{code}</option>)}</select></label>
            <label>Status<select value={measureForm.status} onChange={event=>setMeasureForm({...measureForm,status:event.target.value})}>{measureStatuses.map(status=><option key={status} value={status}>{status}</option>)}</select></label>
            <label>Bearbeiter<select value={measureForm.assigned_user_id} onChange={event=>setMeasureForm({...measureForm,assigned_user_id:event.target.value})}><option value="">–</option>{detail.user_options.map(user=><option key={user.id} value={user.id}>{user.email}</option>)}</select></label>
            <label>Fällig<input type="datetime-local" value={measureForm.due_at} onChange={event=>setMeasureForm({...measureForm,due_at:event.target.value})}/></label>
            <button type="submit" disabled={busy}>Maßnahme anlegen</button>
          </form>
        </section>
        <section>
          <h4>Anhänge aus dem DMS</h4>
          <ResponsiveTable columns={[
            {key:'document',label:'Dokument',render:row=>documentLabel(row)},
            {key:'category',label:'Kategorie',render:row=>row.category},
            {key:'note',label:'Notiz',render:row=>row.note??'–'},
            {key:'created',label:'Verknüpft',render:row=>formatDateTime(row.created_at)},
          ]} rows={detail.documents} rowKey={row=>row.id} caption="Verknüpfte Dokumente" empty="Keine Anhänge verknüpft"/>
          {hasPermission('watchbook:attach:write')&&<form className="ops-inline-form" onSubmit={attachDocument}>
            <label>Dokument<select required value={attachmentForm.document_id} onChange={event=>setAttachmentForm({...attachmentForm,document_id:event.target.value})}><option value="">Bitte wählen</option>{detail.document_options.map(doc=><option key={doc.id} value={doc.id}>{documentLabel(doc)}</option>)}</select></label>
            <label>Kategorie<select value={attachmentForm.category} onChange={event=>setAttachmentForm({...attachmentForm,category:event.target.value})}><option value="attachment">Anhang</option><option value="photo">Foto</option><option value="report">Bericht</option><option value="evidence">Beweis</option></select></label>
            <label>Notiz<input maxLength={1000} value={attachmentForm.note} onChange={event=>setAttachmentForm({...attachmentForm,note:event.target.value})}/></label>
            <button type="submit" disabled={busy}>Dokument verknüpfen</button>
          </form>}
        </section>
        <section>
          <h4>Schichtübergaben</h4>
          <ResponsiveTable columns={[
            {key:'handover',label:'Übergabe',render:row=>row.handover_id.slice(0,8)},
            {key:'status',label:'Status',render:row=><Badge tone={statusTone(row.handover_status)}>{row.handover_status}</Badge>},
            {key:'created',label:'Erstellt',render:row=>formatDateTime(row.handover_created_at)},
          ]} rows={detail.handover_links} rowKey={row=>row.id} caption="Verknüpfte Schichtübergaben" empty="Keine Schichtübergabe verknüpft"/>
          <form className="ops-inline-form" onSubmit={linkHandover}>
            <label>Übergabe<select required value={handoverForm.handover_id} onChange={event=>setHandoverForm({...handoverForm,handover_id:event.target.value})}><option value="">Bitte wählen</option>{detail.handover_options.map(handover=><option key={handover.id} value={handover.id}>{handover.title} · {handover.status}</option>)}</select></label>
            <button type="submit" disabled={busy}>Übergabe verknüpfen</button>
          </form>
        </section>
      </div>}
    </Modal>}
  </div>;
}

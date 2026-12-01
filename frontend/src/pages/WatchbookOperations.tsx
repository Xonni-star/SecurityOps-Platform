import {FormEvent,useEffect,useState} from 'react';
import {api,apiPaged,ApiError} from '../lib/api';
import {formatDateTime,formatNumber} from '../lib/format';
import {uuid} from '../lib/uuid';
import {statusLabel} from '../lib/status';
import {Badge,EmptyState,LoadingSkeleton,Modal,Pagination,ResponsiveTable,Section,TableColumn} from '../components/operative/Common';
import {ReasonDialog} from '../components/dms2/parts';

export type WatchbookSectionKey='overview'|'entries'|'tasks'|'incidents'|'handovers'|'mine'|'analytics'|'intelligence';
export const WATCHBOOK_SECTIONS:Array<{key:WatchbookSectionKey;label:string}>=[
  {key:'overview',label:'Übersicht'},{key:'entries',label:'Einträge'},{key:'tasks',label:'Maßnahmen'},
  {key:'incidents',label:'Vorfälle'},{key:'handovers',label:'Schichtübergaben'},
  {key:'mine',label:'Meine Aufgaben'},{key:'analytics',label:'Auswertungen'},
  {key:'intelligence',label:'Intelligence & Reporting'},
];

type Option={id:string;code?:string;name:string;rank?:number};
type UserOption={id:string;email:string};
type EntryOption={id:string;subject:string|null;site_name:string|null};
type WatchbookTask={
  id:string;title:string;description:string|null;status:string;priority:string;due_at:string|null;
  assigned_user_id:string|null;assignee_email:string|null;site_name:string|null;entry_id:string;
  entry_subject:string|null;escalation_level:number;reminder_count:number;exception_reason:string|null;completed_at:string|null;
};
type WatchbookIncident={
  id:string;incident_number:string;description:string;status:string;priority_code:string|null;priority_name:string|null;
  incident_type_name:string|null;site_name:string|null;site_id:string|null;entry_id?:string|null;due_at:string|null;escalation_level:number;created_at:string;
};
type WatchbookIncidentLink={id:string;category:string;incident_id:string;incident_number:string;description:string;status:string};
type WatchbookHandover={
  id:string;entry_id:string;handover_id:string;handover_status:string;title:string|null;site_name:string|null;
  section_count:number;open_questions:number;exceptions:number;created_at:string;
};
type WatchbookHandoverSection={
  id:string;section_code:string;revision_no:number;state:string;question:string|null;answer:string|null;
  exception_reason:string|null;confirmed_at:string|null;content:Record<string,unknown>;created_at:string;
};
type DueItem={
  type:'measure'|'incident';id:string;title:string;due_at:string;status:string;escalation_level:number;
  entry_id:string|null;site_name:string|null;assignee_email:string|null;exception_reason:string|null;
};
type WatchbookReport={
  entries:{total:number;open_entries:number;critical_entries:number;corrected_entries:number};
  tasks:{total:number;open:number;overdue:number;escalated:number;exceptions:number};
  incidents:{total:number;open:number;escalated:number};
  handovers:{total:number;open:number;open_questions:number;exceptions:number};
  by_site:Array<{site_name:string|null;entries:number}>;
};
type TaskHistoryRow={id:string;event_type:string;from_status:string|null;to_status:string|null;comment:string|null;created_at:string};

export type WatchbookDrilldownContext={from?:string;to?:string;site_id?:string};
type Props={
  section:Exclude<WatchbookSectionKey,'entries'|'intelligence'>;
  canWrite:boolean;canIncidentsRead:boolean;canIncidentsWrite:boolean;
  canHandoverRead:boolean;canHandoverWrite:boolean;canEscalate:boolean;
  entries:EntryOption[];users:UserOption[];context?:WatchbookDrilldownContext;
  onChanged:()=>void;
};

const taskStatuses=['open','in_progress','on_hold','waiting_document','waiting_approval','done','cancelled'] as const;
const incidentStatuses=['initiated','en_route','on_site','completed','cancelled'] as const;
const sectionCodes=['situation','measures','incidents','open_points','questions','decisions','exceptions'] as const;
const sectionStates=['draft','confirmed','supplemented','answered','exception'] as const;

function isoOrUndefined(value:string){return value?new Date(value).toISOString():undefined;}
function toneFor(value:string|null|undefined):'critical'|'high'|'medium'|'low'|'neutral'{
  if(value==='critical')return 'critical';if(value==='high')return 'high';if(value==='medium')return 'medium';if(value==='low')return 'low';return 'neutral';
}
function escalationLabel(level:number){return level>0?`Eskalationsstufe ${formatNumber(level)}`:'Keine Eskalation';}

export function WatchbookOperationsPanel({
  section,canWrite,canIncidentsRead,canIncidentsWrite,canHandoverRead,canHandoverWrite,canEscalate,entries,users,context,onChanged,
}:Props){
  const [tasks,setTasks]=useState<WatchbookTask[]>([]);
  const [incidents,setIncidents]=useState<WatchbookIncident[]>([]);
  const [handovers,setHandovers]=useState<WatchbookHandover[]>([]);
  const [due,setDue]=useState<DueItem[]>([]);
  const [report,setReport]=useState<WatchbookReport|null>(null);
  const [total,setTotal]=useState<number|null>(null);
  const [pages,setPages]=useState(1);
  const [page,setPage]=useState(1);
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [success,setSuccess]=useState('');
  const [reloadKey,setReloadKey]=useState(0);
  const [taskFilter,setTaskFilter]=useState({status:'',overdue:false,escalated:false,q:''});
  const [incidentFilter,setIncidentFilter]=useState({status:'',escalated:false,q:''});
  const [handoverFilter,setHandoverFilter]=useState({status:'',q:''});
  const [taskHistory,setTaskHistory]=useState<Record<string,TaskHistoryRow[]|null|undefined>>({});
  const [exceptionTask,setExceptionTask]=useState<{task:WatchbookTask;status:string}|null>(null);
  const [exceptionReason,setExceptionReason]=useState('');
  const [escalationTask,setEscalationTask]=useState<WatchbookTask|null>(null);
  const [escalationLevel,setEscalationLevel]=useState('1');
  const [escalationReason,setEscalationReason]=useState('');
  const [linkIncident,setLinkIncident]=useState<WatchbookIncident|null>(null);
  const [linkEntryId,setLinkEntryId]=useState('');
  const [incidentCreate,setIncidentCreate]=useState<{entry_id:string;incident_type_code:string;priority_id:string;description:string;due_at:string}|null>(null);
  const [incidentOptions,setIncidentOptions]=useState<{types:Option[];priorities:Option[]}>({types:[],priorities:[]});
  const [selectedHandover,setSelectedHandover]=useState<WatchbookHandover|null>(null);
  const [handoverSections,setHandoverSections]=useState<WatchbookHandoverSection[]>([]);
  const [handoverOptions,setHandoverOptions]=useState<Option[]>([]);
  const [sectionForm,setSectionForm]=useState({section_code:'situation' as typeof sectionCodes[number],state:'draft' as typeof sectionStates[number],content:'',question:'',answer:'',exception_reason:''});
  const [offeredMeasures,setOfferedMeasures]=useState<string[]>([]);
  const [offeredIncidents,setOfferedIncidents]=useState<string[]>([]);
  const [linkedIncidents,setLinkedIncidents]=useState<WatchbookIncidentLink[]|null>(null);

  const contextKey=context?`${context.from??''}|${context.to??''}|${context.site_id??''}`:'';
  const notify=(message:string)=>{setSuccess(message);setError('');setReloadKey(value=>value+1);onChanged();};
  const fail=(cause:unknown,fallback:string)=>{
    setError(cause instanceof ApiError&&cause.status===403
      ?'Die Aktion wurde serverseitig wegen fehlender Berechtigung abgelehnt.'
      :cause instanceof ApiError?cause.message:fallback);
    setSuccess('');
  };

  useEffect(()=>{setPage(1);},[section,taskFilter.status,taskFilter.overdue,taskFilter.escalated,taskFilter.q,incidentFilter.status,incidentFilter.escalated,incidentFilter.q,handoverFilter.status,handoverFilter.q]);

  useEffect(()=>{
    let cancelled=false;
    const load=async()=>{
      setLoading(true);
      try{
        if(section==='overview'){
          const result=await api<{items:DueItem[]}>('/watchbook/due?limit=200');
          if(!cancelled){setDue(result?.items??[]);setReport(null);setTotal(null);}
        }else if(section==='tasks'||section==='mine'){
          const params=new URLSearchParams({mine:section==='mine'?'true':'false',page:String(page),pageSize:'25',sort:'due',dir:'asc'});
          if(taskFilter.status)params.set('status',taskFilter.status);
          if(taskFilter.overdue)params.set('overdue','true');
          if(taskFilter.escalated)params.set('escalated','true');
          if(taskFilter.q)params.set('q',taskFilter.q);
          if(context?.from)params.set('from',context.from);
          if(context?.to)params.set('to',context.to);
          if(context?.site_id)params.set('site_id',context.site_id);
          const result=await apiPaged<WatchbookTask[]>(`/watchbook/tasks?${params}`);
          if(!cancelled){setTasks(result.data??[]);setTotal(result.total);setPages(result.pages);setDue([]);setReport(null);}
        }else if(section==='incidents'){
          const params=new URLSearchParams({page:String(page),pageSize:'25'});
          if(incidentFilter.status)params.set('status',incidentFilter.status);
          if(incidentFilter.escalated)params.set('escalated','true');
          if(incidentFilter.q)params.set('q',incidentFilter.q);
          if(context?.from)params.set('from',`${context.from}T00:00:00.000Z`);
          if(context?.to)params.set('to',`${context.to}T23:59:59.999Z`);
          if(context?.site_id)params.set('site_id',context.site_id);
          const result=await apiPaged<WatchbookIncident[]>(`/watchbook/incidents?${params}`);
          if(!cancelled){setIncidents(result.data??[]);setTotal(result.total);setPages(result.pages);setDue([]);setReport(null);}
        }else if(section==='handovers'){
          const params=new URLSearchParams({page:String(page),pageSize:'25'});
          if(handoverFilter.status)params.set('status',handoverFilter.status);
          if(handoverFilter.q)params.set('q',handoverFilter.q);
          if(context?.from)params.set('from',context.from);
          if(context?.to)params.set('to',context.to);
          if(context?.site_id)params.set('site_id',context.site_id);
          const result=await apiPaged<WatchbookHandover[]>(`/watchbook/handovers?${params}`);
          if(!cancelled){setHandovers(result.data??[]);setTotal(result.total);setPages(result.pages);setDue([]);setReport(null);}
        }else{
          const result=await api<WatchbookReport>('/watchbook/reports');
          if(!cancelled){setReport(result??null);setDue([]);setTotal(null);}
        }
        if(!cancelled)setError('');
      }catch(cause){if(!cancelled)fail(cause,'Die operativen Wachbuchdaten konnten nicht geladen werden.');}
      finally{if(!cancelled)setLoading(false);}
    };
    void load();
    return ()=>{cancelled=true;};
  },[section,page,taskFilter.status,taskFilter.overdue,taskFilter.escalated,taskFilter.q,incidentFilter.status,incidentFilter.escalated,incidentFilter.q,handoverFilter.status,handoverFilter.q,contextKey,reloadKey]);

  useEffect(()=>{
    if(section!=='incidents'&&section!=='handovers')return;
    const loadOptions=async()=>{
      if(canIncidentsWrite){
        try{const result=await api<{types:Option[];priorities:Option[]}>('/watchbook/incident-options');setIncidentOptions({types:result?.types??[],priorities:result?.priorities??[]});}
        catch{setIncidentOptions({types:[],priorities:[]});}
      }
      if(canHandoverWrite){
        try{const result=await api<Option[]|null>('/handover-protocols');setHandoverOptions(result??[]);}
        catch{setHandoverOptions([]);}
      }
    };
    void loadOptions();
  },[section,canIncidentsWrite,canHandoverWrite]);

  useEffect(()=>{
    if(!selectedHandover||!canHandoverRead)return;
    let cancelled=false;
    const load=async()=>{
      try{
        const [rows,openTasks,openIncidents]=await Promise.all([
          api<WatchbookHandoverSection[]|null>(`/watchbook/handovers/${selectedHandover.handover_id}/sections`),
          apiPaged<WatchbookTask[]>('/watchbook/tasks?mine=false&pageSize=200&status=open'),
          apiPaged<WatchbookIncident[]>('/watchbook/incidents?pageSize=200&status=initiated'),
        ]);
        if(cancelled)return;
        setHandoverSections(rows??[]);
        const measureIds=(openTasks.data??[]).map(row=>row.id);
        const incidentIds=(openIncidents.data??[]).map(row=>row.id);
        setOfferedMeasures(measureIds);setOfferedIncidents(incidentIds);
        setSectionForm(current=>({...current,content:current.content||`Offene Maßnahmen: ${measureIds.length} · offene Vorfälle: ${incidentIds.length}`}));
      }catch(cause){if(!cancelled)fail(cause,'Die Übergabeabschnitte konnten nicht geladen werden.');}
    };
    void load();
    return ()=>{cancelled=true;};
  },[selectedHandover,canHandoverRead,reloadKey]);

  const loadTaskHistory=async(task:WatchbookTask)=>{
    if(taskHistory[task.id]!==undefined){setTaskHistory(current=>({...current,[task.id]:undefined}));return;}
    setTaskHistory(current=>({...current,[task.id]:null}));
    try{const rows=await api<TaskHistoryRow[]|null>(`/watchbook/tasks/${task.id}/history`);setTaskHistory(current=>({...current,[task.id]:rows??[]}));}
    catch(cause){fail(cause,'Die Maßnahmenhistorie konnte nicht geladen werden.');setTaskHistory(current=>({...current,[task.id]:[]}));}
  };

  const patchTask=async(task:WatchbookTask,status:string,exceptionReason?:string)=>{
    return api(`/watchbook/tasks/${task.id}`,{method:'PATCH',body:JSON.stringify({
      status,...(exceptionReason?{exception_reason:exceptionReason}:{}),client_mutation_id:uuid(),
    })});
  };
  const changeTaskStatus=async(task:WatchbookTask,status:string)=>{
    if(!canWrite||busy)return;
    setBusy(true);
    try{await patchTask(task,status);notify('Maßnahmenstatus wurde aktualisiert.');}
    catch(cause){
      if(cause instanceof ApiError&&cause.reasonCode==='WATCHBOOK_SOURCE_OPEN'){
        setExceptionTask({task,status});setExceptionReason('');setError('Der Wachbucheintrag ist noch offen. Eine begründete Ausnahme ist erforderlich.');
      }else fail(cause,'Der Maßnahmenstatus konnte nicht geändert werden.');
    }finally{setBusy(false);}
  };
  const submitException=async()=>{
    if(!exceptionTask||!canWrite||busy)return;
    setBusy(true);
    try{await patchTask(exceptionTask.task,exceptionTask.status,exceptionReason.trim());setExceptionTask(null);setExceptionReason('');notify('Ausnahme begründet und gespeichert.');}
    catch(cause){fail(cause,'Die Ausnahme konnte nicht gespeichert werden.');}
    finally{setBusy(false);}
  };
  const submitEscalation=async()=>{
    if(!escalationTask||!canEscalate||busy)return;
    setBusy(true);
    try{
      await api(`/watchbook/tasks/${escalationTask.id}/escalate`,{method:'POST',body:JSON.stringify({
        level:Number(escalationLevel),reason:escalationReason.trim(),notify:true,client_mutation_id:uuid(),
      })});
      setEscalationTask(null);setEscalationReason('');notify('Eskalation und Benachrichtigung wurden ausgelöst.');
    }catch(cause){fail(cause,'Die Eskalation konnte nicht ausgelöst werden.');}
    finally{setBusy(false);}
  };
  const linkIncidentToEntry=async()=>{
    if(!linkIncident||!canIncidentsWrite||busy)return;
    const entryId=linkIncident.entry_id??linkEntryId??entries[0]?.id;
    if(!entryId){setError('Bitte zuerst einen Wachbucheintrag auswählen.');return;}
    setBusy(true);
    try{
      await api(`/watchbook/entries/${entryId}/incidents`,{method:'POST',body:JSON.stringify({
        incident_id:linkIncident.id,category:'related',client_mutation_id:uuid(),
      })});
      setLinkIncident(null);notify('Vorfall mit dem Wachbucheintrag verknüpft.');
    }catch(cause){fail(cause,'Die Verknüpfung konnte nicht gespeichert werden.');}
    finally{setBusy(false);}
  };
  const showIncidentLinks=async(entryId:string)=>{
    setLinkedIncidents(null);
    try{const rows=await api<WatchbookIncidentLink[]|null>(`/watchbook/entries/${entryId}/incidents`);setLinkedIncidents(rows??[]);}
    catch(cause){fail(cause,'Die verknüpften Vorfälle konnten nicht geladen werden.');}
  };
  const createIncidentFromEntry=async(event:FormEvent)=>{
    event.preventDefault();if(!incidentCreate||!canIncidentsWrite||busy)return;
    setBusy(true);
    try{
      await api('/watchbook/incidents',{method:'POST',body:JSON.stringify({
        ...incidentCreate,description:incidentCreate.description.trim(),due_at:isoOrUndefined(incidentCreate.due_at),
        client_mutation_id:uuid(),
      })});
      setIncidentCreate(null);notify('Vorfall aus dem Wachbucheintrag erstellt und verknüpft.');
    }catch(cause){fail(cause,'Der Vorfall konnte nicht erstellt werden.');}
    finally{setBusy(false);}
  };
  const saveHandoverSection=async(event:FormEvent)=>{
    event.preventDefault();
    if(!selectedHandover||!canHandoverWrite||busy||!selectedHandover.entry_id)return;
    const reason=sectionForm.exception_reason.trim();
    if(sectionForm.state==='exception'&&reason.length<10){setError('Eine Ausnahme benötigt eine Begründung mit mindestens zehn Zeichen.');return;}
    setBusy(true);
    try{
      await api(`/watchbook/entries/${selectedHandover.entry_id}/handover-sections`,{method:'POST',body:JSON.stringify({
        handover_id:selectedHandover.handover_id,section_code:sectionForm.section_code,state:sectionForm.state,
        content:{text:sectionForm.content.trim()},offered_measure_ids:offeredMeasures,offered_incident_ids:offeredIncidents,
        question:sectionForm.question.trim()||undefined,answer:sectionForm.answer.trim()||undefined,
        exception_reason:sectionForm.state==='exception'?reason:undefined,client_mutation_id:uuid(),
      })});
      setSectionForm(current=>({...current,content:'',question:'',answer:'',exception_reason:''}));
      notify('Übergabeabschnitt als neue Fassung gespeichert.');
    }catch(cause){fail(cause,'Der Übergabeabschnitt konnte nicht gespeichert werden.');}
    finally{setBusy(false);}
  };
  const confirmSection=async(item:WatchbookHandoverSection,state:'confirmed'|'answered'|'supplemented')=>{
    if(!canHandoverWrite||busy)return;
    setBusy(true);
    try{
      await api(`/watchbook/handover-sections/${item.id}/confirm`,{method:'POST',body:JSON.stringify({
        state,...(state==='answered'&&item.question?{question:item.question}:{}),client_mutation_id:uuid(),
      })});
      notify('Bestätigung als neue Revision der Schichtübergabe gespeichert.');
    }catch(cause){fail(cause,'Die Bestätigung konnte nicht gespeichert werden.');}
    finally{setBusy(false);}
  };

  const taskColumns:TableColumn<WatchbookTask>[]=[
    {key:'title',label:'Maßnahme',render:row=><><strong>{row.title}</strong><small className="watchbook-content">{row.entry_subject??row.entry_id.slice(0,8)} · {row.site_name??'Ohne Objekt'}</small></>},
    {key:'priority',label:'Priorität',render:row=><Badge tone={toneFor(row.priority)}>{statusLabel(row.priority)}</Badge>},
    {key:'status',label:'Status',render:row=>canWrite?<select aria-label={`Status für ${row.title}`} value={row.status} disabled={busy} onChange={event=>void changeTaskStatus(row,event.target.value)}>{taskStatuses.map(status=><option key={status} value={status}>{statusLabel(status)}</option>)}</select>:statusLabel(row.status)},
    {key:'due',label:'Fälligkeit',render:row=>row.due_at?formatDateTime(row.due_at):'–'},
    {key:'escalation',label:'Eskalation',render:row=><Badge tone={row.escalation_level>0?'warning':'neutral'}>{escalationLabel(row.escalation_level)}</Badge>},
    {key:'history',label:'Verlauf',render:row=><button type="button" className="ops-secondary" onClick={()=>void loadTaskHistory(row)}>Historie</button>},
    {key:'actions',label:'Aktionen',render:row=><button type="button" className="ops-secondary" disabled={!canEscalate||['done','cancelled'].includes(row.status)} onClick={()=>{setEscalationTask(row);setEscalationReason('');setEscalationLevel('1');}}>Eskalation</button>},
  ];
  const incidentColumns:TableColumn<WatchbookIncident>[]=[
    {key:'number',label:'Vorfall',render:row=><><strong>{row.incident_number}</strong><span className="watchbook-content">{row.description}</span></>},
    {key:'type',label:'Art / Priorität',render:row=>`${row.incident_type_name??'–'} · ${row.priority_name??'–'}`},
    {key:'status',label:'Status',render:row=><Badge tone={['completed','cancelled'].includes(row.status)?'good':'warning'}>{statusLabel(row.status)}</Badge>},
    {key:'due',label:'Frist',render:row=>row.due_at?formatDateTime(row.due_at):'–'},
    {key:'site',label:'Objekt',render:row=>row.site_name??'–'},
    {key:'actions',label:'Aktionen',render:row=><div className="ops-inline-form">
      {canIncidentsWrite&&(row.site_id||entries[0])&&<button type="button" className="ops-secondary" onClick={()=>{setLinkIncident(row);setLinkEntryId(entryIdFor(row));}}>Verknüpfen</button>}
      {canIncidentsWrite&&<button type="button" className="ops-secondary" onClick={()=>setIncidentCreate({entry_id:entryIdFor(row),incident_type_code:incidentOptions.types[0]?.code??'',priority_id:incidentOptions.priorities[0]?.id??'',description:row.description,due_at:''})}>Aus Eintrag anlegen</button>}
    </div>},
  ];
  const handoverColumns:TableColumn<WatchbookHandover>[]=[
    {key:'title',label:'Übergabe',render:row=><><strong>{row.title??row.handover_id.slice(0,8)}</strong><small>{row.site_name??'Ohne Objekt'} · {formatDateTime(row.created_at)}</small></>},
    {key:'status',label:'Status',render:row=><Badge tone={row.handover_status==='confirmed'?'good':'warning'}>{statusLabel(row.handover_status)}</Badge>},
    {key:'sections',label:'Abschnitte',render:row=>`${formatNumber(row.section_count)} · ${formatNumber(row.open_questions)} offen · ${formatNumber(row.exceptions)} Ausnahmen`},
    {key:'actions',label:'Aktionen',render:row=><button type="button" className="ops-secondary" disabled={!canHandoverRead} onClick={()=>setSelectedHandover(row)}>Abschnitte öffnen</button>},
  ];

  function entryIdFor(row:WatchbookIncident){return entries.find(entry=>entry.site_name===row.site_name)?.id??entries[0]?.id??'';}

  const dueColumns:TableColumn<DueItem>[]=[
    {key:'title',label:'Vorgang',render:row=><><strong>{row.title}</strong><small>{row.type==='measure'?'Maßnahme':'Vorfall'} · {row.site_name??'Ohne Objekt'}</small></>},
    {key:'due',label:'Fällig',render:row=>formatDateTime(row.due_at)},
    {key:'status',label:'Status',render:row=><Badge tone={['done','completed','cancelled'].includes(row.status)?'good':'warning'}>{statusLabel(row.status)}</Badge>},
    {key:'escalation',label:'Eskalation',render:row=>escalationLabel(row.escalation_level)},
    {key:'exception',label:'Ausnahme',render:row=>row.exception_reason?'Begründet':'–'},
  ];

  return <div className="watchbook-operations-panel">
    {error&&<p role="alert" className="ops-error">{error}</p>}
    {success&&<p role="status" className="ops-success">{success}</p>}

    {section==='overview'&&<Section title="Fristen und Eskalationen" description="Überfällige Maßnahmen und Vorfälle aus dem berechtigten Datenbestand; Erinnerungen werden einmal je Zeitfenster zugestellt.">
      {loading?<LoadingSkeleton rows={4}/>:due.length===0?<EmptyState>Keine offenen Fristen im sichtbaren Bereich</EmptyState>:<ResponsiveTable columns={dueColumns} rows={due} rowKey={row=>`${row.type}-${row.id}`} caption="Fristen"/>}
    </Section>}

    {(section==='tasks'||section==='mine')&&<Section title={section==='mine'?'Meine Aufgaben':'Maßnahmen'} description="Pflichtfelder, Zuweisung, Status, Historie und Kontrollfreigabe werden serverseitig gegen den verknüpften Wachbucheintrag geprüft.">
      <div className="ops-filters">
        <label>Status<select value={taskFilter.status} onChange={event=>setTaskFilter({...taskFilter,status:event.target.value})}><option value="">Alle</option>{taskStatuses.map(status=><option key={status} value={status}>{statusLabel(status)}</option>)}</select></label>
        <label className="ops-check"><input type="checkbox" checked={taskFilter.overdue} onChange={event=>setTaskFilter({...taskFilter,overdue:event.target.checked})}/>Überfällig</label>
        <label className="ops-check"><input type="checkbox" checked={taskFilter.escalated} onChange={event=>setTaskFilter({...taskFilter,escalated:event.target.checked})}/>Eskaliert</label>
        <label>Suche<input value={taskFilter.q} onChange={event=>setTaskFilter({...taskFilter,q:event.target.value})} placeholder="Titel oder Eintrag"/></label>
      </div>
      {loading?<LoadingSkeleton rows={5}/>:<ResponsiveTable columns={taskColumns} rows={tasks} rowKey={row=>row.id} caption="Maßnahmen" empty="Keine Maßnahmen gefunden"/>}
      <Pagination page={page} pages={pages} total={total} onChange={setPage} label="Maßnahmen"/>
      {Object.entries(taskHistory).map(([id,rows])=><div key={id} className="watchbook-measure-history">
        <h4>Verlauf der Maßnahme {id.slice(0,8)}</h4>
        {rows===undefined||rows===null?<LoadingSkeleton rows={2}/>:rows.length===0?<EmptyState>Keine Historie vorhanden</EmptyState>:<ol className="ops-history">
          {rows.map(row=><li key={row.id}><time dateTime={row.created_at}>{formatDateTime(row.created_at)}</time><span>{statusLabel(row.event_type)}{row.from_status?` · ${statusLabel(row.from_status)}`:''}{row.to_status?` → ${statusLabel(row.to_status)}`:''}</span>{row.comment&&<span className="watchbook-content">{row.comment}</span>}</li>)}
        </ol>}
      </div>)}
      {canEscalate&&<p className="watchbook-hinweis">Eskalationen setzen Fristen neu und erzeugen eine eindeutige Benachrichtigung pro Eskalationsereignis.</p>}
    </Section>}

    {section==='incidents'&&<Section title="Vorfälle" description="Vorfälle werden im bestehenden Einsatzmodell geführt und mit Wachbucheinträgen verknüpft. Abschlussbedingungen und Ausnahmen prüft der Server.">
      <div className="ops-filters">
        <label>Status<select value={incidentFilter.status} onChange={event=>setIncidentFilter({...incidentFilter,status:event.target.value})}><option value="">Alle</option>{incidentStatuses.map(status=><option key={status} value={status}>{statusLabel(status)}</option>)}</select></label>
        <label className="ops-check"><input type="checkbox" checked={incidentFilter.escalated} onChange={event=>setIncidentFilter({...incidentFilter,escalated:event.target.checked})}/>Eskaliert</label>
        <label>Suche<input value={incidentFilter.q} onChange={event=>setIncidentFilter({...incidentFilter,q:event.target.value})} placeholder="Nummer, Art oder Beschreibung"/></label>
        {canIncidentsWrite&&<label>Verknüpfung<select value={linkEntryId} onChange={event=>setLinkEntryId(event.target.value)}><option value="">Bitte wählen</option>{entries.map(entry=><option key={entry.id} value={entry.id}>{entry.subject??entry.id.slice(0,8)} · {entry.site_name??'Ohne Objekt'}</option>)}</select></label>}
      </div>
      {loading?<LoadingSkeleton rows={5}/>:<ResponsiveTable columns={incidentColumns} rows={incidents} rowKey={row=>row.id} caption="Vorfälle" empty="Keine Vorfälle gefunden"/>}
      <Pagination page={page} pages={pages} total={total} onChange={setPage} label="Vorfälle"/>
      {linkedIncidents!==null&&<div className="watchbook-measure-history"><h4>Verknüpfte Vorfälle</h4>
        {linkedIncidents.length===0?<EmptyState>Keine Verknüpfungen vorhanden</EmptyState>:<ul className="ops-history">{linkedIncidents.map(row=><li key={row.id}>{row.incident_number} · {statusLabel(row.status)} · {row.description}</li>)}</ul>}
      </div>}
      {entries[0]&&canIncidentsRead&&<button type="button" className="ops-secondary" onClick={()=>void showIncidentLinks(linkEntryId||entries[0].id)}>Verknüpfte Vorfälle des Eintrags anzeigen</button>}
    </Section>}

    {section==='handovers'&&<Section title="Schichtübergaben" description="Strukturierte, unveränderbare Abschnitte mit Schicht-, Objekt- und Zeitraumbezug. Offene Maßnahmen und Vorfälle werden automatisch angeboten.">
      <div className="ops-filters">
        <label>Status<select value={handoverFilter.status} onChange={event=>setHandoverFilter({...handoverFilter,status:event.target.value})}><option value="">Alle</option><option value="open">Offen</option><option value="confirmed">Bestätigt</option><option value="voided">Entwertet</option></select></label>
        <label>Suche<input value={handoverFilter.q} onChange={event=>setHandoverFilter({...handoverFilter,q:event.target.value})} placeholder="Titel oder Objekt"/></label>
      </div>
      {loading?<LoadingSkeleton rows={5}/>:<ResponsiveTable columns={handoverColumns} rows={handovers} rowKey={row=>row.id} caption="Schichtübergaben" empty="Keine Schichtübergaben gefunden"/>}
      <Pagination page={page} pages={pages} total={total} onChange={setPage} label="Schichtübergaben"/>
      {selectedHandover&&<div className="watchbook-handover-editor">
        <h4>Abschnitte · {selectedHandover.title??selectedHandover.handover_id.slice(0,8)}</h4>
        {!selectedHandover.entry_id?<p className="watchbook-hinweis">Für diese Übergabe fehlt der Wachbucheintrag; Abschnitte können daher nicht im Wachbuch erfasst werden.</p>:
          <form className="ops-form-grid" onSubmit={saveHandoverSection}>
            <label>Abschnitt<select value={sectionForm.section_code} onChange={event=>setSectionForm({...sectionForm,section_code:event.target.value as typeof sectionCodes[number]})}>{sectionCodes.map(code=><option key={code} value={code}>{statusLabel(code)}</option>)}</select></label>
            <label>Status<select value={sectionForm.state} onChange={event=>setSectionForm({...sectionForm,state:event.target.value as typeof sectionStates[number]})}>{sectionStates.map(state=><option key={state} value={state}>{statusLabel(state)}</option>)}</select></label>
            <label className="watchbook-full">Inhalt<textarea rows={3} value={sectionForm.content} onChange={event=>setSectionForm({...sectionForm,content:event.target.value})}/></label>
            <label>Rückfrage<input value={sectionForm.question} onChange={event=>setSectionForm({...sectionForm,question:event.target.value})}/></label>
            <label>Antwort<input value={sectionForm.answer} onChange={event=>setSectionForm({...sectionForm,answer:event.target.value})}/></label>
            <label>Ausnahmebegründung<input value={sectionForm.exception_reason} onChange={event=>setSectionForm({...sectionForm,exception_reason:event.target.value})}/></label>
            <fieldset className="watchbook-full"><legend>Angebotene offene Maßnahmen</legend><div className="ops-inline-form">
              {offeredMeasures.length===0?<span>Keine offenen Maßnahmen</span>:offeredMeasures.map(id=><label key={id} className="ops-check"><input type="checkbox" checked={offeredMeasures.includes(id)} onChange={event=>setOfferedMeasures(current=>event.target.checked?[...new Set([...current,id])]:current.filter(value=>value!==id))}/>{id.slice(0,8)}</label>)}
            </div></fieldset>
            <fieldset className="watchbook-full"><legend>Angebotene offene Vorfälle</legend><div className="ops-inline-form">
              {offeredIncidents.length===0?<span>Keine offenen Vorfälle</span>:offeredIncidents.map(id=><label key={id} className="ops-check"><input type="checkbox" checked={offeredIncidents.includes(id)} onChange={event=>setOfferedIncidents(current=>event.target.checked?[...new Set([...current,id])]:current.filter(value=>value!==id))}/>{id.slice(0,8)}</label>)}
            </div></fieldset>
            <button type="submit" className="watchbook-full" disabled={busy||!canHandoverWrite}>Abschnitt speichern</button>
          </form>}
        {handoverSections.length===0?<EmptyState>Noch keine Abschnitte erfasst</EmptyState>:<ol className="ops-history">
          {handoverSections.map(row=><li key={row.id}><div><strong>{statusLabel(row.section_code)}</strong> · Revision {formatNumber(row.revision_no)} · <Badge tone={row.state==='confirmed'?'good':'warning'}>{statusLabel(row.state)}</Badge></div>
            <div className="watchbook-content">{String(row.content?.text??'')}</div>
            {row.question&&<div>Rückfrage: {row.question}</div>}{row.answer&&<div>Antwort: {row.answer}</div>}{row.exception_reason&&<div>Ausnahme: {row.exception_reason}</div>}
            {canHandoverWrite&&row.state!=='confirmed'&&<div className="ops-inline-form">
              <button type="button" className="ops-secondary" disabled={busy} onClick={()=>void confirmSection(row,'confirmed')}>Bestätigen</button>
              <button type="button" className="ops-secondary" disabled={busy} onClick={()=>void confirmSection(row,'answered')}>Rückfrage beantworten</button>
              <button type="button" className="ops-secondary" disabled={busy} onClick={()=>void confirmSection(row,'supplemented')}>Nachtrag</button>
            </div>}
          </li>)}
        </ol>}
      </div>}
    </Section>}

    {section==='analytics'&&<Section title="Auswertungen" description="Kennzahlen aus dem berechtigten Datenbestand; keine Demo- oder Beispielwerte.">
      {loading||!report?<LoadingSkeleton rows={5}/>:<>
        <div className="ops-kpis">
          <div className="ops-kpi"><span>Einträge gesamt</span><strong>{formatNumber(report.entries.total)}</strong><small>{formatNumber(report.entries.open_entries)} offen · {formatNumber(report.entries.critical_entries)} kritisch</small></div>
          <div className="ops-kpi"><span>Maßnahmen</span><strong>{formatNumber(report.tasks.total)}</strong><small>{formatNumber(report.tasks.open)} offen · {formatNumber(report.tasks.overdue)} überfällig</small></div>
          <div className="ops-kpi"><span>Eskalationen</span><strong>{formatNumber(report.tasks.escalated+report.incidents.escalated)}</strong><small>{formatNumber(report.tasks.exceptions)} begründete Ausnahmen</small></div>
          <div className="ops-kpi"><span>Vorfälle</span><strong>{formatNumber(report.incidents.total)}</strong><small>{formatNumber(report.incidents.open)} offen</small></div>
          <div className="ops-kpi"><span>Übergaben</span><strong>{formatNumber(report.handovers.total)}</strong><small>{formatNumber(report.handovers.open_questions)} Rückfragen · {formatNumber(report.handovers.exceptions)} Ausnahmen</small></div>
        </div>
        <ResponsiveTable columns={[
          {key:'site',label:'Objekt',render:row=>row.site_name??'Ohne Objekt'},
          {key:'entries',label:'Einträge',render:row=>formatNumber(row.entries)},
        ]} rows={report.by_site} rowKey={row=>row.site_name??'none'} caption="Einträge nach Objekt" empty="Keine Objektdaten im sichtbaren Bereich"/>
      </>}
    </Section>}

    {exceptionTask&&<ReasonDialog
      title="Ausnahme bei offenen Wachbucheintrag"
      description={`Die Maßnahme „${exceptionTask.task.title}“ soll auf ${statusLabel(exceptionTask.status)} gesetzt werden. Der Eintrag ist noch offen; die Begründung wird auditiert, der Eintrag bleibt unverändert.`}
      label="Begründung der Ausnahme"
      value={exceptionReason}
      onChange={setExceptionReason}
      onConfirm={()=>void submitException()}
      onClose={()=>setExceptionTask(null)}
      busy={busy}
      disabled={exceptionReason.trim().length<10}
      confirmLabel="Ausnahme speichern"
    />}

    {escalationTask&&<ReasonDialog
      title={`Maßnahme eskalieren: ${escalationTask.title}`}
      description="Die Eskalation setzt eine kürzere Erinnerungsfrist und löst genau eine Benachrichtigung aus."
      label="Grund der Eskalation"
      value={escalationReason}
      onChange={setEscalationReason}
      onConfirm={()=>void submitEscalation()}
      onClose={()=>setEscalationTask(null)}
      busy={busy}
      disabled={escalationReason.trim().length<10}
      confirmLabel="Eskalation auslösen"
    >
      <label>Stufe<select value={escalationLevel} onChange={event=>setEscalationLevel(event.target.value)}><option value="1">1</option><option value="2">2</option><option value="3">3</option></select></label>
    </ReasonDialog>}

    {linkIncident&&<Modal title="Vorfall verknüpfen" subtitle={linkIncident.incident_number} onClose={()=>setLinkIncident(null)}>
      <div className="ops-inline-form">
        <label>Wachbucheintrag<select value={linkEntryId||entries[0]?.id||''} onChange={event=>setLinkEntryId(event.target.value)}><option value="">Bitte wählen</option>{entries.map(entry=><option key={entry.id} value={entry.id}>{entry.subject??entry.id.slice(0,8)} · {entry.site_name??'Ohne Objekt'}</option>)}</select></label>
        <button type="button" disabled={busy||!linkEntryId} onClick={()=>void linkIncidentToEntry()}>Verknüpfung speichern</button>
      </div>
    </Modal>}

    {incidentCreate&&<Modal title="Vorfall aus Wachbucheintrag anlegen" subtitle={entries.find(entry=>entry.id===incidentCreate.entry_id)?.subject??incidentCreate.entry_id.slice(0,8)} onClose={()=>setIncidentCreate(null)}>
      <form className="ops-form-grid" onSubmit={createIncidentFromEntry}>
        <label>Wachbucheintrag<select value={incidentCreate.entry_id} onChange={event=>setIncidentCreate({...incidentCreate,entry_id:event.target.value})}><option value="">Bitte wählen</option>{entries.map(entry=><option key={entry.id} value={entry.id}>{entry.subject??entry.id.slice(0,8)} · {entry.site_name??'Ohne Objekt'}</option>)}</select></label>
        <label>Art<select required value={incidentCreate.incident_type_code} onChange={event=>setIncidentCreate({...incidentCreate,incident_type_code:event.target.value})}><option value="">Bitte wählen</option>{incidentOptions.types.map(type=><option key={type.id} value={type.code??''}>{type.name}</option>)}</select></label>
        <label>Priorität<select required value={incidentCreate.priority_id} onChange={event=>setIncidentCreate({...incidentCreate,priority_id:event.target.value})}><option value="">Bitte wählen</option>{incidentOptions.priorities.map(priority=><option key={priority.id} value={priority.id}>{priority.name}</option>)}</select></label>
        <label>Frist<input type="datetime-local" value={incidentCreate.due_at} onChange={event=>setIncidentCreate({...incidentCreate,due_at:event.target.value})}/></label>
        <label className="watchbook-full">Beschreibung<textarea rows={3} required maxLength={5000} value={incidentCreate.description} onChange={event=>setIncidentCreate({...incidentCreate,description:event.target.value})}/></label>
        <button type="submit" className="watchbook-full" disabled={busy||!canIncidentsWrite}>Vorfall anlegen</button>
      </form>
    </Modal>}

    {section==='overview'&&canEscalate&&<p className="watchbook-hinweis">Eskalierbare Maßnahmen finden Sie unter „Maßnahmen“. Auslösende Aktionen sind dort berechtigungsabhängig freigeschaltet.</p>}
    {section==='tasks'&&users.length===0&&<p className="watchbook-hinweis">Zuweisungen können nur an freigegebene Bearbeiter des sichtbaren Bereichs erfolgen.</p>}
    {section==='handovers'&&handoverOptions.length===0&&canHandoverWrite&&<p className="watchbook-hinweis">Es sind keine Schichtübergaben zur Auswahl vorhanden.</p>}
  </div>;
}

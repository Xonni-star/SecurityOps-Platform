import {FormEvent,useState} from 'react';
import {hasPermission} from '../../lib/api';
import {berlinDateTimeToIso,formatDateTime,formatNumber,isoToBerlinDateTimeLocal} from '../../lib/format';
import {Badge,Modal,Pagination,ResponsiveTable,Section} from '../operative/Common';
import {priorityTone,taskPriorityLabels,taskSourceLabels,taskStatusLabels,taskStatusTone} from './labels';
import {useDms2Action,useDms2Query} from './hooks';
import {Dms2ActionError,Dms2State,Dms2Success} from './parts';
import type {Dms2Options,PageResponse,TaskRow} from './types';

const taskStatuses=['open','in_progress','on_hold','waiting_document','waiting_approval','done','cancelled'];
const priorities=['critical','high','medium','low'];
const sourceTypes=Object.keys(taskSourceLabels);

type TaskDraft={
  title:string;description:string;document_id:string;source_type:string;
  due_at:string;priority:string;assigned_employee_id:string;affected_employee_ids:string[];
};
const emptyDraft:TaskDraft={
  title:'',description:'',document_id:'',source_type:'document',
  due_at:'',priority:'medium',assigned_employee_id:'',affected_employee_ids:[],
};
type EditDraft={
  title:string;description:string;status:string;priority:string;due_at:string;
  assigned_employee_id:string;affected_employee_ids:string[];completion_comment:string;
};

export function AufgabenWorkspace({options,onOpenDocument}:{
  options:Dms2Options;onOpenDocument:(id:string)=>void;
}){
  const [status,setStatus]=useState('');
  const [documentId,setDocumentId]=useState('');
  const [assigned,setAssigned]=useState('');
  const [page,setPage]=useState(1);
  const [creating,setCreating]=useState(false);
  const [draft,setDraft]=useState<TaskDraft>(emptyDraft);
  const [editing,setEditing]=useState<TaskRow|null>(null);
  const [editDraft,setEditDraft]=useState<EditDraft|null>(null);
  const canWrite=hasPermission('dms:write');
  const action=useDms2Action();

  const query=new URLSearchParams({page:String(page),page_size:'25'});
  if(status)query.set('status',status);
  if(documentId)query.set('document_id',documentId);
  if(assigned)query.set('assigned',assigned);
  const {data,loading,error,reload}=useDms2Query<PageResponse<TaskRow>>(
    `/dms/tasks/query?${query.toString()}`,
    'Die Aufgabenliste konnte nicht geladen werden.',
  );

  const changeFilter=(patch:{status?:string;documentId?:string;assigned?:string})=>{
    if(patch.status!==undefined)setStatus(patch.status);
    if(patch.documentId!==undefined)setDocumentId(patch.documentId);
    if(patch.assigned!==undefined)setAssigned(patch.assigned);
    setPage(1);
  };

  const openCreate=()=>{action.clear();setDraft({...emptyDraft,document_id:documentId||'',assigned_employee_id:assigned||''});setCreating(true);};
  const closeCreate=()=>{setCreating(false);setDraft(emptyDraft);};
  const createTask=async()=>{
    if(!draft.title.trim()||!draft.document_id)return;
    await action.run<TaskRow>('/dms/tasks','POST',{
      title:draft.title.trim(),
      description:draft.description||null,
      document_id:draft.document_id,
      source_type:draft.source_type,
      due_at:draft.due_at?berlinDateTimeToIso(draft.due_at):null,
      priority:draft.priority,
      assigned_employee_id:draft.assigned_employee_id||null,
      affected_employee_ids:draft.affected_employee_ids,
    },'Die Aufgabe wurde angelegt und im Audit dokumentiert.');
    if(action.succeeded()){closeCreate();reload();}
  };

  const openEdit=(row:TaskRow)=>{
    action.clear();setEditing(row);
    setEditDraft({
      title:row.title,description:row.description??'',status:row.status,priority:row.priority,
      due_at:isoToBerlinDateTimeLocal(row.due_at),
      assigned_employee_id:row.assigned_employee_id??'',
      affected_employee_ids:[],
      completion_comment:row.completion_comment??'',
    });
  };
  const closeEdit=()=>{setEditing(null);setEditDraft(null);};
  const completionMissing=editDraft?.status==='done'&&!editDraft.completion_comment.trim();
  const saveTask=async()=>{
    if(!editing||!editDraft||!editDraft.title.trim()||completionMissing)return;
    await action.run<TaskRow>(`/dms/tasks/${editing.id}`,'PATCH',{
      status:editDraft.status,
      title:editDraft.title.trim(),
      description:editDraft.description||null,
      due_at:editDraft.due_at?berlinDateTimeToIso(editDraft.due_at):null,
      priority:editDraft.priority,
      assigned_employee_id:editDraft.assigned_employee_id||null,
      affected_employee_ids:editDraft.affected_employee_ids,
      completion_comment:editDraft.completion_comment||null,
    },'Die Aufgabe wurde aktualisiert und im Audit dokumentiert.');
    if(action.succeeded()){closeEdit();reload();}
  };

  const rows=data?.rows??[];
  const emptyRows=rows.length===0;

  return <div className="dms2-workspace" data-testid="dms2-aufgaben-root">
    <Section id="dms2-aufgaben-liste" title="Aufgaben" description="Aufgaben bleiben an Dokumente gebunden. Abschlüsse benötigen einen Abschlusskommentar; wartende Status dokumentieren, worauf gearbeitet wird." actions={
      canWrite?<button type="button" onClick={openCreate}>Aufgabe erstellen</button>:undefined
    }>
      <form className="ops-filters dms2-filters" onSubmit={event=>event.preventDefault()} aria-label="Aufgaben filtern">
        <label>Status<select value={status} onChange={event=>changeFilter({status:event.target.value})}>
          <option value="">Alle Status</option>{taskStatuses.map(value=><option key={value} value={value}>{taskStatusLabels[value]}</option>)}
        </select></label>
        <label>Dokument<select value={documentId} onChange={event=>changeFilter({documentId:event.target.value})}>
          <option value="">Alle Dokumente</option>{options.documents.map(document=><option key={document.id} value={document.id}>{document.name}</option>)}
        </select></label>
        <label>Zugewiesen an<select value={assigned} onChange={event=>changeFilter({assigned:event.target.value})}>
          <option value="">Alle Mitarbeitenden</option>{options.employees.map(employee=><option key={employee.id} value={employee.id}>{employee.name}</option>)}
        </select></label>
        <button type="button" className="ops-secondary" onClick={()=>{
          setStatus('');setDocumentId('');setAssigned('');setPage(1);
        }}>Zurücksetzen</button>
      </form>

      {action.success&&<Dms2Success bereich="aufgaben" message={action.success}/>}
      {action.error&&<Dms2ActionError bereich="aufgaben" message={action.error}/>}

      <Dms2State
        bereich="aufgaben"
        loading={loading}
        error={error}
        onRetry={reload}
        showEmpty={!loading&&!error&&emptyRows}
        empty="Keine Aufgaben für die gewählten Filter vorhanden."
      />

      {!loading&&!error&&!emptyRows&&<>
        <div data-testid="dms2-aufgaben-table">
          <ResponsiveTable<TaskRow>
            caption="Aufgabenübersicht"
            rows={rows}
            rowKey={row=>row.id}
            columns={[
              {key:'title',label:'Aufgabe',render:row=><><strong>{row.title}</strong><small>{row.description??'Keine Beschreibung'}</small></>},
              {key:'document',label:'Dokument',render:row=>row.document_id?<button type="button" onClick={()=>onOpenDocument(row.document_id)}>{row.document_title??'Akte öffnen'}</button>:'–'},
              {key:'status',label:'Status',render:row=><Badge tone={taskStatusTone(row.status)}>{taskStatusLabels[row.status]??row.status}</Badge>},
              {key:'priority',label:'Priorität',render:row=><Badge tone={priorityTone(row.priority)}>{taskPriorityLabels[row.priority]??row.priority}</Badge>},
              {key:'assigned',label:'Zugewiesen',render:row=>row.assigned_employee_name??'Nicht zugewiesen'},
              {key:'affected',label:'Betroffene',render:row=>row.affected_employee_names.length>0?row.affected_employee_names.join(', '):'–'},
              {key:'due',label:'Fällig',render:row=>formatDateTime(row.due_at)},
              {key:'source',label:'Quelle',render:row=><>{taskSourceLabels[row.source_type]??row.source_type}<small>{row.module}</small></>},
              {key:'comment',label:'Abschlussvermerk',render:row=>row.completion_comment??'–'},
              {key:'actions',label:'Aktionen',render:row=><div className="dms-row-actions">
                {canWrite&&<button type="button" className="ops-secondary" onClick={()=>openEdit(row)}>Bearbeiten</button>}
                <span className="muted">Aktualisiert: {formatDateTime(row.updated_at)}</span>
              </div>},
            ]}
          />
        </div>
        <Pagination page={page} pages={data?.pages??1} total={data?.total??0} label="Aufgaben" onChange={setPage}/>
      </>}
      {!canWrite&&<p className="muted">Zum Anlegen und Bearbeiten von Aufgaben ist die Berechtigung „Dokumente schreiben“ erforderlich.</p>}
      {canWrite&&<p className="muted">{formatNumber(data?.total??0)} Aufgaben in der autorisierten Sicht.</p>}
    </Section>

    {creating&&<Modal title="Aufgabe erstellen" onClose={closeCreate}>
      <form className="dms2-form" onSubmit={(event:FormEvent)=>{event.preventDefault();void createTask();}}>
        <label>Titel<input required maxLength={240} value={draft.title} onChange={event=>setDraft({...draft,title:event.target.value})}/></label>
        <label>Beschreibung<textarea rows={2} maxLength={4000} value={draft.description} onChange={event=>setDraft({...draft,description:event.target.value})}/></label>
        <label>Dokument<select required value={draft.document_id} onChange={event=>setDraft({...draft,document_id:event.target.value})}>
          <option value="">Bitte Dokument wählen</option>{options.documents.map(document=><option key={document.id} value={document.id}>{document.name}</option>)}
        </select></label>
        <label>Quelle<select value={draft.source_type} onChange={event=>setDraft({...draft,source_type:event.target.value})}>
          {sourceTypes.map(value=><option key={value} value={value}>{taskSourceLabels[value]}</option>)}
        </select></label>
        <label>Fällig am<input type="datetime-local" value={draft.due_at} onChange={event=>setDraft({...draft,due_at:event.target.value})}/></label>
        <label>Priorität<select value={draft.priority} onChange={event=>setDraft({...draft,priority:event.target.value})}>
          {priorities.map(value=><option key={value} value={value}>{taskPriorityLabels[value]}</option>)}
        </select></label>
        <label>Zugewiesen an<select value={draft.assigned_employee_id} onChange={event=>setDraft({...draft,assigned_employee_id:event.target.value})}>
          <option value="">Nicht zugewiesen</option>{options.employees.map(employee=><option key={employee.id} value={employee.id}>{employee.name}</option>)}
        </select></label>
        <label>Betroffene Mitarbeitende<select multiple value={draft.affected_employee_ids} onChange={event=>setDraft({
          ...draft,affected_employee_ids:Array.from(event.target.selectedOptions,option=>option.value),
        })}>
          {options.employees.map(employee=><option key={employee.id} value={employee.id}>{employee.name}</option>)}
        </select></label>
        <div className="dms-row-actions">
          <button type="submit" disabled={action.busy||!draft.title.trim()||!draft.document_id}>Aufgabe anlegen</button>
          <button type="button" className="ops-secondary" onClick={closeCreate}>Abbrechen</button>
        </div>
      </form>
    </Modal>}

    {editing&&editDraft&&<Modal title="Aufgabe bearbeiten" subtitle={editing.title} onClose={closeEdit}>
      <form className="dms2-form" onSubmit={(event:FormEvent)=>{event.preventDefault();void saveTask();}}>
        <label>Titel<input required maxLength={240} value={editDraft.title} onChange={event=>setEditDraft({...editDraft,title:event.target.value})}/></label>
        <label>Beschreibung<textarea rows={2} maxLength={4000} value={editDraft.description} onChange={event=>setEditDraft({...editDraft,description:event.target.value})}/></label>
        <label>Status<select value={editDraft.status} onChange={event=>setEditDraft({...editDraft,status:event.target.value})}>
          {taskStatuses.map(value=><option key={value} value={value}>{taskStatusLabels[value]}</option>)}
        </select></label>
        <label>Priorität<select value={editDraft.priority} onChange={event=>setEditDraft({...editDraft,priority:event.target.value})}>
          {priorities.map(value=><option key={value} value={value}>{taskPriorityLabels[value]}</option>)}
        </select></label>
        <label>Fällig am<input type="datetime-local" value={editDraft.due_at} onChange={event=>setEditDraft({...editDraft,due_at:event.target.value})}/></label>
        <label>Zugewiesen an<select value={editDraft.assigned_employee_id} onChange={event=>setEditDraft({...editDraft,assigned_employee_id:event.target.value})}>
          <option value="">Nicht zugewiesen</option>{options.employees.map(employee=><option key={employee.id} value={employee.id}>{employee.name}</option>)}
        </select></label>
        <label>Betroffene Mitarbeitende<select multiple value={editDraft.affected_employee_ids} onChange={event=>setEditDraft({
          ...editDraft,affected_employee_ids:Array.from(event.target.selectedOptions,option=>option.value),
        })}>
          {options.employees.map(employee=><option key={employee.id} value={employee.id}>{employee.name}</option>)}
        </select></label>
        <label>Abschlusskommentar<textarea rows={2} maxLength={4000} value={editDraft.completion_comment} onChange={event=>setEditDraft({...editDraft,completion_comment:event.target.value})}/></label>
        {completionMissing&&<p role="alert" className="dms-field-error">Zum Abschluss ist ein Abschlusskommentar erforderlich.</p>}
        <div className="dms-row-actions">
          <button type="submit" disabled={action.busy||!editDraft.title.trim()||completionMissing}>Änderungen speichern</button>
          <button type="button" className="ops-secondary" onClick={closeEdit}>Abbrechen</button>
        </div>
      </form>
    </Modal>}
  </div>;
}

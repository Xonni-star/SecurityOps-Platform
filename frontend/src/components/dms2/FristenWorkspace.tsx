import {useState} from 'react';
import {formatDate,formatDateTime,formatNumber} from '../../lib/format';
import {hasPermission} from '../../lib/api';
import {Badge,EmptyState,ErrorState,LoadingSkeleton,Pagination,ResponsiveTable,Section} from '../operative/Common';
import {
  deadlineFilters,deadlineKpis,deadlineTone,escalationLabels,escalationTone,processingLabels,
} from './labels';
import {useDms2Action,useDms2Query} from './hooks';
import {Dms2ActionError,Dms2State,Dms2Success,ReasonDialog} from './parts';
import type {
  Dms2Options,DeadlineHistoryRow,DeadlineQuery,DeadlineRow,PageResponse,ReminderHistoryRow,
} from './types';

type DeadlineDraft = {
  valid_until:string;review_on:string;next_review_on:string;next_action:string;
  deputy_employee_id:string;processing_status:string;reason:string;
};
function draftFromRow(row:DeadlineRow):DeadlineDraft{
  return {
    valid_until:row.valid_until??'',review_on:row.review_on??'',next_review_on:row.next_review_on??'',
    next_action:row.next_action??'',deputy_employee_id:'',processing_status:'open',reason:'',
  };
}
type HistoryTarget={kind:'deadline'|'reminder';row:DeadlineRow}|null;

export function FristenWorkspace({options,onOpenDocument}:{
  options:Dms2Options;onOpenDocument:(id:string)=>void;
}){
  const [deadline,setDeadline]=useState('');
  const [page,setPage]=useState(1);
  const [editing,setEditing]=useState<DeadlineRow|null>(null);
  const [draft,setDraft]=useState<DeadlineDraft|null>(null);
  const [historyTarget,setHistoryTarget]=useState<HistoryTarget>(null);
  const canWrite=hasPermission('dms:write');
  const action=useDms2Action();

  const query=new URLSearchParams({page:String(page),page_size:'25'});
  if(deadline)query.set('deadline',deadline);
  const {data,loading,error,reload}=useDms2Query<DeadlineQuery>(
    `/dms/deadlines/query?${query.toString()}`,
    'Die Fristenliste konnte nicht geladen werden.',
  );

  const historyQuery=historyTarget
    ? new URLSearchParams({document_id:historyTarget.row.id,page:'1',page_size:'25'}).toString()
    : '';
  const deadlineHistory=useDms2Query<PageResponse<DeadlineHistoryRow>>(
    historyTarget?.kind==='deadline'?`/dms/deadlines/history?${historyQuery}`:null,
    'Die Fristenhistorie konnte nicht geladen werden.',
  );
  const reminderHistory=useDms2Query<PageResponse<ReminderHistoryRow>>(
    historyTarget?.kind==='reminder'?`/dms/reminders/history?${historyQuery}`:null,
    'Der Erinnerungsverlauf konnte nicht geladen werden.',
  );

  const changeFilter=(value:string)=>{setDeadline(value);setPage(1);};
  const openEditor=(row:DeadlineRow)=>{
    action.clear();setEditing(row);setDraft(draftFromRow(row));
  };
  const closeEditor=()=>{setEditing(null);setDraft(null);};
  const deadlineChanged=editing&&draft?(
    (draft.valid_until??'')!==(editing.valid_until??'')||
    (draft.review_on??'')!==(editing.review_on??'')||
    (draft.next_review_on??'')!==(editing.next_review_on??'')||
    (draft.next_action??'')!==(editing.next_action??'')
  ):false;
  const saveDeadline=async()=>{
    if(!editing||!draft||!deadlineChanged||!draft.reason.trim())return;
    await action.run<DeadlineRow>(
      `/dms/documents/${editing.id}/deadline`,
      'PATCH',
      {
        valid_until:draft.valid_until||null,
        review_on:draft.review_on||null,
        next_review_on:draft.next_review_on||null,
        next_action:draft.next_action||null,
        deputy_employee_id:draft.deputy_employee_id||null,
        reason:draft.reason.trim(),
        processing_status:draft.processing_status,
      },
      'Die Frist wurde geändert und im Audit dokumentiert.',
    );
    if(action.succeeded()){closeEditor();reload();}
  };

  const historyLoading=historyTarget?.kind==='deadline'?deadlineHistory.loading:reminderHistory.loading;
  const historyError=historyTarget?.kind==='deadline'?deadlineHistory.error:reminderHistory.error;
  const historyRetry=historyTarget?.kind==='deadline'?deadlineHistory.reload:reminderHistory.reload;
  const deadlineRows=deadlineHistory.data?.rows??[];
  const reminderRows=reminderHistory.data?.rows??[];
  const emptyRows=(data?.rows??[]).length===0;

  return <div className="dms2-workspace" data-testid="dms2-fristen-root">
    <Section id="dms2-fristen-kennzahlen" title="Fristen im Blick" description="Jede Kennzahl setzt genau einen Fristenfilter und beginnt wieder auf Seite 1. Die Werte stammen aus der autorisierten Fristenabfrage.">
      <div className="ops-kpis dms2-kpis">
        {deadlineKpis.map(kpi=>{
          const value=data?.stats?.[kpi.stat]??0;
          return <article className={`ops-kpi${deadline===kpi.filter?' active':''}`} key={kpi.key} data-testid={`dms2-fristen-kpi-${kpi.stat}`}>
            <button type="button" aria-label={`Fristen-Kennzahl ${kpi.label}`} onClick={()=>changeFilter(kpi.filter)}>
              <strong>{formatNumber(value)}</strong><span>{kpi.label}</span>
            </button>
          </article>;
        })}
      </div>
    </Section>

    <Section id="dms2-fristen-liste" title="Fristen und Nachweise" description="Gültigkeitsende, Prüfungstermine, Vertretung und Eskalation werden zentral aus der Dokumentakte abgeleitet. Änderungen benötigen immer eine Begründung.">
      <form className="ops-filters dms2-filters" onSubmit={event=>event.preventDefault()} aria-label="Fristen filtern">
        <label>Fristenkategorie<select value={deadline} onChange={event=>changeFilter(event.target.value)}>
          {deadlineFilters.map(filter=><option key={filter.value} value={filter.value}>{filter.label}</option>)}
        </select></label>
        <button type="button" className="ops-secondary" onClick={()=>changeFilter('')}>Zurücksetzen</button>
      </form>

      {action.success&&<Dms2Success bereich="fristen" message={action.success}/>}
      {action.error&&<Dms2ActionError bereich="fristen" message={action.error}/>}

      <Dms2State
        bereich="fristen"
        loading={loading}
        error={error}
        onRetry={reload}
        showEmpty={!loading&&!error&&emptyRows}
        empty="Keine Dokumente entsprechen der gewählten Fristenkategorie."
      />

      {!loading&&!error&&!emptyRows&&<>
        <div data-testid="dms2-fristen-table">
          <ResponsiveTable<DeadlineRow>
            caption="Fristenübersicht"
            rows={data?.rows??[]}
            rowKey={row=>row.id}
            columns={[
              {key:'title',label:'Dokument',render:row=><>
                <button type="button" onClick={()=>onOpenDocument(row.id)}>{row.title}</button>
                <small>{row.document_number??'Ohne Nummer'}</small>
              </>},
              {key:'status',label:'Fristenlage',render:row=><Badge tone={deadlineTone(row.computed_status)}>{row.status_label}</Badge>},
              {key:'valid',label:'Gültig bis',render:row=><>{formatDate(row.valid_until)}{typeof row.days_until_expiry==='number'&&<small>{row.days_until_expiry} Tage</small>}</>},
              {key:'review',label:'Prüfung',render:row=><>{formatDate(row.review_on)}<small>Nächste: {formatDate(row.next_review_on)}</small></>},
              {key:'people',label:'Verantwortlich / Vertretung',render:row=><>{row.responsible_employee_name??'Kein Verantwortlicher'}<small>{row.deputy_employee_name??'Keine Vertretung'}</small></>},
              {key:'escalation',label:'Eskalation',render:row=><Badge tone={escalationTone(row.escalation_status)}>{escalationLabels[row.escalation_status]??row.escalation_status}</Badge>},
              {key:'next',label:'Nächste Maßnahme',render:row=>row.next_action??'–'},
              {key:'actions',label:'Aktionen',render:row=><div className="dms-row-actions">
                {canWrite&&<button type="button" className="ops-secondary" onClick={()=>openEditor(row)}>Frist ändern</button>}
                <button type="button" className="ops-secondary" onClick={()=>setHistoryTarget({kind:'deadline',row})}>Änderungshistorie</button>
                <button type="button" className="ops-secondary" onClick={()=>setHistoryTarget({kind:'reminder',row})}>Erinnerungen</button>
              </div>},
            ]}
          />
        </div>
        <Pagination page={page} pages={data?.pages??1} total={data?.total??0} label="Fristen" onChange={setPage}/>
      </>}
      {!canWrite&&<p className="muted">Zum Ändern von Fristen ist die Berechtigung „Dokumente schreiben“ erforderlich. Verlauf und Erinnerungen bleiben lesbar.</p>}
    </Section>

    {editing&&draft&&<ReasonDialog
      title="Frist ändern"
      description="Termin, Vertretung und nächste Maßnahme werden mit Vorher-/Nachher-Werten protokolliert. Eine bestehende Freigabe wird durch die Friständerung nicht ersetzt."
      label="Begründung (pflicht)"
      value={draft.reason}
      onChange={reason=>setDraft({...draft,reason})}
      onConfirm={()=>void saveDeadline()}
      onClose={closeEditor}
      busy={action.busy}
      disabled={!deadlineChanged}
      confirmLabel="Änderung speichern"
    >
      <div className="ops-grid dms2-form-grid">
        <label>Gültig bis<input type="date" value={draft.valid_until} onChange={event=>setDraft({...draft,valid_until:event.target.value})}/></label>
        <label>Nächste Prüfung<input type="date" value={draft.review_on} onChange={event=>setDraft({...draft,review_on:event.target.value})}/></label>
        <label>Folge-Prüfung<input type="date" value={draft.next_review_on} onChange={event=>setDraft({...draft,next_review_on:event.target.value})}/></label>
        <label>Vertretung<select value={draft.deputy_employee_id} onChange={event=>setDraft({...draft,deputy_employee_id:event.target.value})}>
          <option value="">Keine Vertretung</option>{options.employees.map(employee=><option key={employee.id} value={employee.id}>{employee.name}</option>)}
        </select></label>
        <label>Bearbeitungsstatus<select value={draft.processing_status} onChange={event=>setDraft({...draft,processing_status:event.target.value})}>
          {Object.entries(processingLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}
        </select></label>
        <label className="dms2-span">Nächste Maßnahme<input maxLength={1000} value={draft.next_action} onChange={event=>setDraft({...draft,next_action:event.target.value})}/></label>
      </div>
    </ReasonDialog>}

    {historyTarget&&<div className="ops-modal-backdrop" onMouseDown={event=>{if(event.target===event.currentTarget)setHistoryTarget(null);}}>
      <section className="ops-modal wide" role="dialog" aria-modal="true" aria-label={historyTarget.kind==='deadline'?'Änderungshistorie der Frist':'Erinnerungsverlauf'}>
        <header className="ops-modal-head">
          <div><h3>{historyTarget.kind==='deadline'?'Änderungshistorie der Frist':'Erinnerungsverlauf'}</h3><p>{historyTarget.row.title}</p></div>
          <button type="button" className="ops-secondary" onClick={()=>setHistoryTarget(null)}>Schließen</button>
        </header>
        <div className="ops-modal-body">
          {historyLoading&&<div data-testid="dms2-fristen-history-loading"><LoadingRows/></div>}
          {historyError&&<div data-testid="dms2-fristen-history-error"><ErrorState message={historyError} onRetry={historyRetry}/></div>}
          {!historyLoading&&!historyError&&historyTarget.kind==='deadline'&&deadlineRows.length===0&&<EmptyRows text="Keine Friständerungen protokolliert."/>}
          {!historyLoading&&!historyError&&historyTarget.kind==='reminder'&&reminderRows.length===0&&<EmptyRows text="Keine Erinnerungen protokolliert."/>}
          {!historyLoading&&!historyError&&historyTarget.kind==='deadline'&&deadlineRows.length>0&&<ul className="dms2-history-list">
            {deadlineRows.map(item=><li key={item.id}>
              <strong>{formatDateTime(item.created_at)}</strong> · {item.field} · {formatDate(item.old_due_date)} → {formatDate(item.new_due_date)}
              <span>{item.reason}</span>
              <small>{item.actor_email??'System'} · {processingLabels[item.processing_status]??item.processing_status}{item.next_action?` · ${item.next_action}`:''}</small>
            </li>)}
          </ul>}
          {!historyLoading&&!historyError&&historyTarget.kind==='reminder'&&reminderRows.length>0&&<ul className="dms2-history-list">
            {reminderRows.map((item,index)=><li key={`${item.event_key}-${index}`}>
              <strong>{formatDateTime(item.created_at)}</strong> · Stufe {item.stage} · {formatDate(item.due_date)} · {item.days} Tage
              <span>{item.event_type} · {item.delivery_status} · {item.attempts} Versuche</span>
              <small>{item.delivered_at?`Zugestellt: ${formatDateTime(item.delivered_at)}`:'Noch nicht zugestellt'}{item.acknowledged_at?` · Bestätigt: ${formatDateTime(item.acknowledged_at)}`:''}{item.last_error?` · ${item.last_error}`:''}</small>
            </li>)}
          </ul>}
        </div>
      </section>
    </div>}
  </div>;
}

function LoadingRows(){return <LoadingSkeleton rows={2} label="Verlauf wird geladen …"/>;}
function EmptyRows({text}:{text:string}){return <EmptyState>{text}</EmptyState>;}

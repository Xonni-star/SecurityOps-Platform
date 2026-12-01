import {FormEvent,useState} from 'react';
import {hasPermission} from '../../lib/api';
import {formatDate,formatDateTime} from '../../lib/format';
import {Badge,EmptyState,ErrorState,LoadingSkeleton,Modal,Pagination,ResponsiveTable,Section} from '../operative/Common';
import {archiveStatusLabels,archiveTone,approvalLabels} from './labels';
import {useDms2Action,useDms2Query} from './hooks';
import {Dms2ActionError,Dms2State,Dms2Success,ReasonDialog} from './parts';
import type {
  ArchiveRow,DeletionRequest,Dms2Options,PageResponse,RetentionPolicy,
} from './types';

const archiveStatuses=['aktiv','abgelaufen','gesperrt','archiviert','loeschvorschlag'];
const startBases=[{value:'version_created',label:'Fassung erstellt'},{value:'valid_until',label:'Gültig bis'},{value:'review_on',label:'Nächste Prüfung'}];
const emptyPolicy:RetentionPolicy={
  name:'',retention_days:365,document_type:'',start_basis:'version_created',
  legal_hold:false,deletion_hold:false,responsible_employee_id:'',enabled:true,
};
type ReasonTarget={kind:'archive'|'restore'|'delete';row:ArchiveRow}|null;
type DecisionTarget={kind:'approved'|'rejected';request:DeletionRequest}|null;

export function ArchivWorkspace({options,onOpenDocument}:{
  options:Dms2Options;onOpenDocument:(id:string)=>void;
}){
  const [status,setStatus]=useState('');
  const [page,setPage]=useState(1);
  const [reasonTarget,setReasonTarget]=useState<ReasonTarget>(null);
  const [reason,setReason]=useState('');
  const [decisionTarget,setDecisionTarget]=useState<DecisionTarget>(null);
  const [decisionReason,setDecisionReason]=useState('');
  const [requests,setRequests]=useState<DeletionRequest[]>([]);
  const [policyDraft,setPolicyDraft]=useState<RetentionPolicy|null>(null);
  const canWrite=hasPermission('dms:write');
  const canDelete=hasPermission('dms:delete');
  const action=useDms2Action();

  const query=new URLSearchParams({page:String(page),page_size:'25'});
  if(status)query.set('status',status);
  const archive=useDms2Query<PageResponse<ArchiveRow>>(
    `/dms/archive/query?${query.toString()}`,
    'Die Archivübersicht konnte nicht geladen werden.',
  );
  const policies=useDms2Query<{rows:RetentionPolicy[]}>(
    '/dms/retention/policies',
    'Die Aufbewahrungsrichtlinien konnten nicht geladen werden.',
  );

  const changeFilter=(value:string)=>{setStatus(value);setPage(1);};
  const openReason=(target:NonNullable<ReasonTarget>)=>{action.clear();setReason('');setReasonTarget(target);};
  const closeReason=()=>{setReasonTarget(null);setReason('');};

  const submitReason=async()=>{
    if(!reasonTarget||!reason.trim())return;
    const row=reasonTarget.row;
    let created:DeletionRequest|null=null;
    if(reasonTarget.kind==='archive'){
      await action.run(`/dms/documents/${row.id}/archive-stage2`,'POST',{reason:reason.trim()},'Das Dokument wurde archiviert und im Audit dokumentiert.');
    }else if(reasonTarget.kind==='restore'){
      await action.run(`/dms/documents/${row.id}/restore-stage2`,'POST',{reason:reason.trim()},'Das Dokument wurde wiederhergestellt und im Audit dokumentiert.');
    }else{
      const body:Record<string,unknown>={document_id:row.id,reason:reason.trim()};
      if(row.version_id)body.version_id=row.version_id;
      created=await action.run<DeletionRequest>('/dms/deletion-requests','POST',body,'Der Löschvorschlag wurde eingereicht und im Audit dokumentiert.');
      if(created)setRequests(current=>[created as DeletionRequest,...current.filter(item=>item.id!==created?.id)]);
    }
    if(action.succeeded()){closeReason();archive.reload();}
  };

  const openDecision=(request:DeletionRequest,kind:'approved'|'rejected')=>{
    action.clear();setDecisionReason('');setDecisionTarget({kind,request});
  };
  const submitDecision=async()=>{
    if(!decisionTarget)return;
    if(decisionTarget.kind==='rejected'&&!decisionReason.trim())return;
    const body:{decision:string;reason?:string}={decision:decisionTarget.kind};
    if(decisionReason.trim())body.reason=decisionReason.trim();
    await action.run(`/dms/deletion-requests/${decisionTarget.request.id}/decision`,'POST',body,
      decisionTarget.kind==='approved'?'Der Löschvorschlag wurde genehmigt.':'Der Löschvorschlag wurde abgelehnt.');
    if(action.succeeded()){
      setDecisionTarget(null);setDecisionReason('');
      setRequests(current=>current.map(item=>item.id===decisionTarget.request.id?{...item,status:decisionTarget.kind}:item));
      archive.reload();
    }
  };

  const savePolicy=async(event:FormEvent)=>{
    event.preventDefault();
    if(!policyDraft||!policyDraft.name.trim()||policyDraft.retention_days<1)return;
    await action.run<RetentionPolicy>('/dms/retention/policies','PUT',{
      name:policyDraft.name.trim(),
      retention_days:policyDraft.retention_days,
      document_type:policyDraft.document_type||null,
      start_basis:policyDraft.start_basis||'version_created',
      legal_hold:policyDraft.legal_hold===true,
      deletion_hold:policyDraft.deletion_hold===true,
      responsible_employee_id:policyDraft.responsible_employee_id||null,
      enabled:policyDraft.enabled!==false,
    },'Die Aufbewahrungsrichtlinie wurde gespeichert und im Audit dokumentiert.');
    if(action.succeeded()){setPolicyDraft(null);policies.reload();}
  };

  const rows=archive.data?.rows??[];
  const policyRows=policies.data?.rows??[];
  const decisions=[...requests,...rows
    .filter(row=>row.deletion_request_id)
    .map(row=>({id:row.deletion_request_id as string,document_id:row.id,reason:'',status:row.deletion_request_status??undefined}))];

  return <div className="dms2-workspace" data-testid="dms2-archiv-root">
    <Section id="dms2-archiv-liste" title="Archiv und Aufbewahrung" description="Aufbewahrungsfristen, Sperren und Löschvorschläge werden aus den autorisierten Dokumentdaten abgeleitet. Löschvorschläge benötigen eine Begründung und eine gesonderte Entscheidung.">
      <form className="ops-filters dms2-filters" onSubmit={event=>event.preventDefault()} aria-label="Archiv filtern">
        <label>Aufbewahrungsstatus<select value={status} onChange={event=>changeFilter(event.target.value)}>
          <option value="">Alle Status</option>{archiveStatuses.map(value=><option key={value} value={value}>{archiveStatusLabels[value]}</option>)}
        </select></label>
        <button type="button" className="ops-secondary" onClick={()=>changeFilter('')}>Zurücksetzen</button>
      </form>

      {action.success&&<Dms2Success bereich="archiv" message={action.success}/>}
      {action.error&&<Dms2ActionError bereich="archiv" message={action.error}/>}

      <Dms2State
        bereich="archiv"
        loading={archive.loading}
        error={archive.error}
        onRetry={archive.reload}
        showEmpty={!archive.loading&&!archive.error&&rows.length===0}
        empty="Keine Dokumente entsprechen dem gewählten Aufbewahrungsstatus."
      />

      {!archive.loading&&!archive.error&&rows.length>0&&<>
        <div data-testid="dms2-archiv-table">
          <ResponsiveTable<ArchiveRow>
            caption="Archivübersicht"
            rows={rows}
            rowKey={row=>row.id}
            columns={[
              {key:'title',label:'Dokument',render:row=><>
                <button type="button" onClick={()=>onOpenDocument(row.id)}>{row.title}</button>
                <small>{row.document_number??'Ohne Nummer'}</small>
              </>},
              {key:'retention',label:'Aufbewahrung',render:row=><Badge tone={archiveTone(row.retention_status)}>{archiveStatusLabels[row.retention_status]??row.retention_status}</Badge>},
              {key:'approval',label:'Freigabe',render:row=><Badge tone="info">{approvalLabels[row.approval_status]??row.approval_status}</Badge>},
              {key:'policy',label:'Richtlinie',render:row=>row.policy_name??'Keine Richtlinie'},
              {key:'dates',label:'Beginn / geplantes Ende',render:row=><>{formatDate(row.retention_start)}<small>{formatDate(row.retention_planned_end)}</small></>},
              {key:'holds',label:'Sperren',render:row=><>{row.legal_hold?'Rechtliche Sperre':row.deletion_hold?'Löschsperre':'Keine Sperre'}<small>{row.responsible_employee_name??'Kein Verantwortlicher'}</small></>},
              {key:'archived',label:'Archiviert am',render:row=>formatDateTime(row.archived_at)},
              {key:'actions',label:'Aktionen',render:row=><div className="dms-row-actions">
                {canWrite&&(row.approval_status==='archived'||row.document_status==='archived'
                  ?<button type="button" className="ops-secondary" onClick={()=>openReason({kind:'restore',row})}>Wiederherstellen</button>
                  :<button type="button" className="ops-secondary" onClick={()=>openReason({kind:'archive',row})}>Archivieren</button>)}
                {canWrite&&<button type="button" className="ops-danger" onClick={()=>openReason({kind:'delete',row})}>Löschvorschlag</button>}
                {canDelete&&row.deletion_request_id&&<>
                  <button type="button" className="ops-secondary" onClick={()=>openDecision({id:row.deletion_request_id as string,document_id:row.id,reason:''},'approved')}>Genehmigen</button>
                  <button type="button" className="ops-secondary" onClick={()=>openDecision({id:row.deletion_request_id as string,document_id:row.id,reason:''},'rejected')}>Ablehnen</button>
                </>}
              </div>},
            ]}
          />
        </div>
        <Pagination page={page} pages={archive.data?.pages??1} total={archive.data?.total??0} label="Dokumente" onChange={setPage}/>
      </>}
      {!canWrite&&!canDelete&&<p className="muted">Archivierung und Löschvorschläge benötigen „Dokumente schreiben“, Entscheidungen „Dokumente löschen“; die Übersicht bleibt lesbar.</p>}
    </Section>

    <Section id="dms2-archiv-richtlinien" title="Aufbewahrungsrichtlinien" description="Richtlinien legen Startbasis und Dauer fest. Sperren schützen Dokumente unabhängig von einer Löschbewertung." actions={
      canWrite?<button type="button" onClick={()=>{action.clear();setPolicyDraft({...emptyPolicy});}}>Richtlinie anlegen</button>:undefined
    }>
      {policies.loading&&<div data-testid="dms2-archiv-policies-loading"><LoadingRows/></div>}
      {policies.error&&<div data-testid="dms2-archiv-policies-error"><ErrorState message={policies.error} onRetry={policies.reload}/></div>}
      {!policies.loading&&!policies.error&&policyRows.length===0&&<EmptyState>Keine Aufbewahrungsrichtlinien hinterlegt.</EmptyState>}
      {!policies.loading&&!policies.error&&policyRows.length>0&&<div data-testid="dms2-archiv-policies-table">
        <ResponsiveTable<RetentionPolicy>
          caption="Aufbewahrungsrichtlinien"
          rows={policyRows}
          rowKey={(row,index)=>row.id??`${row.name}-${index}`}
          columns={[
            {key:'name',label:'Name',render:row=>row.name},
            {key:'type',label:'Dokumentart',render:row=>row.document_type??'Alle Arten'},
            {key:'days',label:'Aufbewahrung',render:row=>`${row.retention_days} Tage`},
            {key:'basis',label:'Startbasis',render:row=>startBases.find(item=>item.value===row.start_basis)?.label??row.start_basis??'–'},
            {key:'holds',label:'Sperren',render:row=><>{row.legal_hold?'Rechtliche Sperre':row.deletion_hold?'Löschsperre':'–'}</>},
            {key:'enabled',label:'Aktiv',render:row=><Badge tone={row.enabled===false?'neutral':'good'}>{row.enabled===false?'Deaktiviert':'Aktiv'}</Badge>},
            {key:'actions',label:'Aktionen',render:row=>canWrite?<button type="button" className="ops-secondary" onClick={()=>{action.clear();setPolicyDraft({...row});}}>Bearbeiten</button>:<span>Keine Berechtigung</span>},
          ]}
        />
      </div>}
    </Section>

    {canDelete&&decisions.length>0&&<Section id="dms2-archiv-vorschlaege" title="Offene Löschvorschläge" description="Entscheidungen werden getrennt vom Einreichen erfasst und dürfen nicht durch dieselbe Person umgangen werden; der Server bleibt autoritativ.">
      <ul className="dms2-history-list">
        {decisions.map(request=><li key={`${request.id}-${request.document_id}`}>
          <strong>{request.document_id}</strong>
          <span>{request.reason||'Löschvorschlag aus der Archivübersicht'}{request.status?` · ${request.status}`:''}</span>
          <div className="dms-row-actions">
            <button type="button" className="ops-secondary" onClick={()=>openDecision(request,'approved')}>Genehmigen</button>
            <button type="button" className="ops-secondary" onClick={()=>openDecision(request,'rejected')}>Ablehnen</button>
          </div>
        </li>)}
      </ul>
    </Section>}

    {reasonTarget&&<ReasonDialog
      title={reasonTarget.kind==='delete'?'Löschvorschlag einreichen':reasonTarget.kind==='archive'?'Dokument archivieren':'Dokument wiederherstellen'}
      description={reasonTarget.kind==='delete'
        ?'Der Vorschlag wird protokolliert. Die tatsächliche Löschung erfordert eine gesonderte, berechtigte Entscheidung.'
        :'Die Statusänderung wird mit Begründung protokolliert; Fassungen und Freigaben bleiben revisionssicher erhalten.'}
      label="Begründung (pflicht)"
      value={reason}
      onChange={setReason}
      onConfirm={()=>void submitReason()}
      onClose={closeReason}
      busy={action.busy}
      confirmLabel={reasonTarget.kind==='delete'?'Vorschlag erstellen':reasonTarget.kind==='archive'?'Archivieren':'Wiederherstellen'}
      danger={reasonTarget.kind==='delete'}
    />}

    {decisionTarget&&<ReasonDialog
      title={decisionTarget.kind==='approved'?'Löschvorschlag genehmigen':'Löschvorschlag ablehnen'}
      description={decisionTarget.kind==='approved'
        ?'Die Genehmigung wird im Audit dokumentiert. Eine Begründung ist optional.'
        :'Bitte begründen Sie die Ablehnung des Löschvorschlags.'}
      label={decisionTarget.kind==='approved'?'Begründung (optional)':'Begründung (pflicht)'}
      required={decisionTarget.kind==='rejected'}
      value={decisionReason}
      onChange={setDecisionReason}
      onConfirm={()=>void submitDecision()}
      onClose={()=>{setDecisionTarget(null);setDecisionReason('');}}
      busy={action.busy}
      confirmLabel={decisionTarget.kind==='approved'?'Genehmigen':'Ablehnen'}
    />}

    {policyDraft&&<Modal title={policyDraft.id?'Richtlinie bearbeiten':'Richtlinie anlegen'} onClose={()=>setPolicyDraft(null)}>
      <form className="dms2-form" onSubmit={savePolicy}>
        <label>Name<input required maxLength={200} value={policyDraft.name} onChange={event=>setPolicyDraft({...policyDraft,name:event.target.value})}/></label>
        <label>Aufbewahrung in Tagen<input required type="number" min={1} max={36500} value={policyDraft.retention_days} onChange={event=>setPolicyDraft({...policyDraft,retention_days:Number(event.target.value)})}/></label>
        <label>Dokumentart<input maxLength={120} value={policyDraft.document_type??''} onChange={event=>setPolicyDraft({...policyDraft,document_type:event.target.value})}/></label>
        <label>Startbasis<select value={policyDraft.start_basis??'version_created'} onChange={event=>setPolicyDraft({...policyDraft,start_basis:event.target.value})}>
          {startBases.map(item=><option key={item.value} value={item.value}>{item.label}</option>)}
        </select></label>
        <label>Verantwortlicher<select value={policyDraft.responsible_employee_id??''} onChange={event=>setPolicyDraft({...policyDraft,responsible_employee_id:event.target.value})}>
          <option value="">Kein Verantwortlicher</option>{options.employees.map(employee=><option key={employee.id} value={employee.id}>{employee.name}</option>)}
        </select></label>
        <label className="dms2-check"><input type="checkbox" checked={policyDraft.legal_hold===true} onChange={event=>setPolicyDraft({...policyDraft,legal_hold:event.target.checked})}/>Rechtliche Sperre</label>
        <label className="dms2-check"><input type="checkbox" checked={policyDraft.deletion_hold===true} onChange={event=>setPolicyDraft({...policyDraft,deletion_hold:event.target.checked})}/>Löschsperre</label>
        <label className="dms2-check"><input type="checkbox" checked={policyDraft.enabled!==false} onChange={event=>setPolicyDraft({...policyDraft,enabled:event.target.checked})}/>Richtlinie aktiv</label>
        <div className="dms-row-actions">
          <button type="submit" disabled={action.busy||!policyDraft.name.trim()||policyDraft.retention_days<1}>Richtlinie speichern</button>
          <button type="button" className="ops-secondary" onClick={()=>setPolicyDraft(null)}>Abbrechen</button>
        </div>
      </form>
    </Modal>}
  </div>;
}

function LoadingRows(){return <LoadingSkeleton rows={3}/>;}

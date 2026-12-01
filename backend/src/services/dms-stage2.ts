import {classifyDocument,type ClassifiableDocument,type DocumentClassification} from './dms-document-status.js';

/**
 * Ausbaustufe 2 nutzt ausschließlich die bereits zentrale Statusdomäne. Die
 * Qualitätsbewertung ergänzt sie, ersetzt aber weder Freigabe noch Gültigkeit.
 */
export type DmsQualityStatus='vollstaendig'|'kleine_unvollstaendigkeit'|'handlungsbedarf'|'kritisch';

export const dmsQualityLabels:Record<DmsQualityStatus,string>={
  vollstaendig:'Vollständig',
  kleine_unvollstaendigkeit:'Kleine Unvollständigkeit',
  handlungsbedarf:'Handlungsbedarf',
  kritisch:'Kritisch',
};

export type DmsQualityInput=ClassifiableDocument&{
  responsible_employee_id?:string|null;
  document_type?:string|null;
  document_number?:string|null;
  next_action?:string|null;
};

export function classifyDmsQuality(document:DmsQualityInput,classification?:DocumentClassification):DmsQualityStatus{
  const status=classification??classifyDocument(document);
  const criticallyExpired=status.days_until_expiry!==null&&status.days_until_expiry<0;
  if(status.has_available_version===false)return 'kritisch';
  if(status.is_approved&&(criticallyExpired||status.review_state==='overdue'))return 'kritisch';
  if(document.document_status==='deleted'||document.approval_status==='rejected'||document.approval_status==='archived')return 'handlungsbedarf';
  if(document.approval_status==='draft'||document.approval_status==='pending_approval')return 'handlungsbedarf';
  if(status.days_until_expiry!==null&&status.days_until_expiry>=0&&status.days_until_expiry<=7)return 'handlungsbedarf';
  if(status.review_state==='due_soon'||status.review_state==='pending')return 'handlungsbedarf';
  if(typeof document.next_action==='string'&&document.next_action.trim().length>0)return 'handlungsbedarf';
  const incomplete=[
    document.responsible_employee_id,document.document_type,document.document_number,
    document.valid_from,document.valid_until,document.review_on,
  ].some(value=>value===null||value===undefined||value==='');
  return incomplete?'kleine_unvollstaendigkeit':'vollstaendig';
}

export const dmsQualityStatuses=['vollstaendig','kleine_unvollstaendigkeit','handlungsbedarf','kritisch'] as const;

export const dmsTaskStatuses=['open','in_progress','on_hold','waiting_document','waiting_approval','done','cancelled'] as const;
export type DmsTaskStatus=typeof dmsTaskStatuses[number];
export const dmsTaskStatusLabels:Record<DmsTaskStatus,string>={
  open:'Offen',
  in_progress:'In Bearbeitung',
  on_hold:'Pausiert',
  waiting_document:'Wartet auf Dokument',
  waiting_approval:'Wartet auf Freigabe',
  done:'Erledigt',
  cancelled:'Abgebrochen',
};

export const dmsTaskSourceTypes=[
  'deadline','qualification','customer','site','device','nfc','approval',
  'missing_document','document','quality',
] as const;

export const dmsEscalationStatuses=['none','reminded','escalated','acknowledged','resolved'] as const;
export type DmsEscalationStatus=typeof dmsEscalationStatuses[number];
export const dmsEscalationLabels:Record<DmsEscalationStatus,string>={
  none:'Keine Eskalation',
  reminded:'Erinnert',
  escalated:'Eskaliert',
  acknowledged:'Bestätigt',
  resolved:'Gelöst',
};

export const dmsReportKinds=['inventory','deadlines','quality','activity'] as const;
export type DmsReportKind=typeof dmsReportKinds[number];
export const dmsReportLabels:Record<DmsReportKind,string>={
  inventory:'Bestandsbericht',
  deadlines:'Fristenbericht',
  quality:'Qualitätsbericht',
  activity:'Aktivitätsbericht',
};

export type DmsRetentionInfo={
  status:'aktiv'|'abgelaufen'|'gesperrt'|'archiviert'|'loeschvorschlag';
  start:string|null;
  planned_end:string|null;
  policy:string|null;
  legal_hold:boolean;
  deletion_hold:boolean;
  responsible_employee_id:string|null;
};

export function classifyRetention(document:{
  approval_status?:string|null;
  document_status?:string|null;
  created_at?:string|Date|null;
  retention_until?:string|Date|null;
  legal_hold?:boolean|null;
  deletion_hold?:boolean|null;
  deletion_proposed?:boolean|null;
  policy_name?:string|null;
  responsible_employee_id?:string|null;
},now=new Date()):DmsRetentionInfo{
  const legalHold=document.legal_hold===true;
  const deletionHold=document.deletion_hold===true;
  const parsed=document.retention_until?new Date(document.retention_until):null;
  const validEnd=parsed&&!Number.isNaN(parsed.valueOf())?parsed.toISOString():null;
  const expired=parsed!==null&&!Number.isNaN(parsed.valueOf())&&parsed.valueOf()<=now.valueOf();
  let status:DmsRetentionInfo['status']='aktiv';
  if(document.approval_status==='archived')status='archiviert';
  if(expired)status='abgelaufen';
  if(document.deletion_proposed===true)status='loeschvorschlag';
  if(legalHold||deletionHold)status='gesperrt';
  return {
    status,
    start:document.created_at?new Date(document.created_at).toISOString():null,
    planned_end:validEnd,
    policy:document.policy_name??null,
    legal_hold:legalHold,deletion_hold:deletionHold,
    responsible_employee_id:document.responsible_employee_id??null,
  };
}

import {ChangeEvent,FormEvent,useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {useSearchParams} from 'react-router-dom';
import {ApiError,api,csrf,hasPermission,storedUser} from '../lib/api';
import {formatDate,formatDateTime,formatNumber} from '../lib/format';
import {isUuid} from '../lib/validation';
import {requiredUuidMessage} from '../lib/text';
import {uuid} from '../lib/uuid';
import {Badge,EmptyState,ErrorState,LoadingSkeleton,Modal,Pagination,ResponsiveTable,Section} from '../components/operative/Common';
import {DmsStage2,type WorkspaceKey} from '../components/dms2/DmsStage2';

const dms2Tabs:Array<[string,WorkspaceKey|null]>=[
  ['Dokumente',null],['Fristen','fristen'],['Aufgaben','aufgaben'],
  ['Berichte','berichte'],['Qualität','qualitaet'],['Archiv','archiv'],
];
function parseWorkspace(value:string|null):WorkspaceKey|null{
  return value==='fristen'||value==='aufgaben'||value==='berichte'||value==='qualitaet'||value==='archiv'?value:null;
}

type Version={
  id:string;version_no:number;size_bytes:number;content_type:string;lifecycle_state:string;
  rejection_reason:string|null;created_at:string;scanned_at:string|null;retention_until:string|null;
  sha256?:string;uploaded_by?:string;original_filename?:string|null;
};
type DmsDocument={
  id:string;title:string;description:string|null;site_id:string|null;location_id:string|null;customer_id:string|null;
  employee_id:string|null;responsible_employee_id:string|null;device_id:string|null;nfc_device_id:string|null;
  customer_document_category:string|null;employee_document_category:string|null;
  document_number:string|null;document_type:string|null;
  document_status:string;approval_status:string;created_at:string;updated_at:string|null;
  valid_from:string|null;valid_until:string|null;review_on:string|null;approved_at:string|null;
  reviewed_at:string|null;approval_feedback:string|null;rejection_reason:string|null;
  versions:Version[];current_version:Version|null;site_name:string|null;customer_name:string|null;
  employee_name:string|null;responsible_employee_name:string|null;created_by:string|null;created_by_email:string|null;
  submitted_at:string|null;submitted_by:string|null;submitted_by_email:string|null;
  approved_by:string|null;approved_by_email:string|null;approved_version_id:string|null;approved_version_no:number|null;
  location_name:string|null;device_name:string|null;nfc_device_name:string|null;
  computed_status:string;status_label:string;expiry_bucket:string;days_until_expiry:number|null;
  review_state:string;has_available_version:boolean;is_approved:boolean;is_currently_valid:boolean;
  is_reviewed:boolean;scan_status:string;
};
type NamedOption={id:string;name:string};
type Preview={url:string;name:string;contentType:string;text?:string};
type Stats={
  total:number;approved:number;draft:number;pending_approval:number;returned:number;archived:number;
  expired:number;expiring_30d:number;missing_file:number;scan_pending:number;scan_error:number;quarantined:number;
  review_due:number;review_overdue:number;frist_today:number;frist_7d:number;frist_30d:number;frist_overdue:number;
  frist_not_yet_valid:number;frist_unlimited:number;frist_no_validity:number;
  review_pending:number;review_due_soon:number;review_none:number;responsibility_missing:number;
};
type FilterOptions={
  sites:NamedOption[];customers:NamedOption[];employees:NamedOption[];responsible_employees:NamedOption[];
  locations:NamedOption[];devices:NamedOption[];nfc_devices:NamedOption[];
  employee_categories:string[];customer_categories:string[];types:string[];document_numbers:string[];
};
type QueryResponse={rows:DmsDocument[];total:number;page:number;pages:number;page_size:number;stats:Stats;filter_options:FilterOptions};
type HistoryRow={id:string;event_type:string;entity_type:string|null;entity_id:string|null;details:Record<string,unknown>;created_at:string;actor_email:string|null};
type ActivityRow={id:string;event_type:string;entity_type:string|null;entity_id:string|null;details:Record<string,unknown>;created_at:string;actor_email:string|null};
type OverviewResponse={approvals:ApprovalRow[];activities:ActivityRow[];stats:Stats};
type ApprovalRow={
  id:string;title:string;document_number:string|null;document_type:string|null;
  created_by:string|null;created_by_email:string|null;site_name:string|null;customer_name:string|null;
  created_at:string;submitted_at:string|null;submitted_by_email:string|null;
  current_version:Version|null;scan_status:string;
};

type Filters={
  q:string;site_id:string;location_id:string;customer_id:string;employee_id:string;responsible_employee_id:string;
  device_id:string;nfc_device_id:string;customer_document_category:string;employee_document_category:string;
  document_type:string;document_number:string;
  approval_status:string;scan_status:string;validity:string;review_status:string;deadline:string;
  created_from:string;created_to:string;expiry_from:string;expiry_to:string;
  sort:string;order:string;page_size:string;include_deleted:boolean;
};

const emptyFilters:Filters={
  q:'',site_id:'',location_id:'',customer_id:'',employee_id:'',responsible_employee_id:'',
  device_id:'',nfc_device_id:'',customer_document_category:'',employee_document_category:'',
  document_type:'',document_number:'',
  approval_status:'',scan_status:'',validity:'',review_status:'',deadline:'',
  created_from:'',created_to:'',expiry_from:'',expiry_to:'',
  sort:'created_at',order:'desc',page_size:'25',include_deleted:false,
};

/** Vollständiger, bearbeitbarer Zielzustand der Dokumentenakte. */
type EditDraft={
  title:string;description:string;document_number:string;document_type:string;
  site_id:string;location_id:string;customer_id:string;employee_id:string;
  customer_document_category:string;employee_document_category:string;
  responsible_employee_id:string;device_id:string;nfc_device_id:string;
  valid_from:string;valid_until:string;review_on:string;
};
type FieldErrors=Record<string,string>;
type Dependencies={locations:NamedOption[];devices:NamedOption[];nfc_devices:NamedOption[]};
const emptyDependencies:Dependencies={locations:[],devices:[],nfc_devices:[]};
const customerCategoryLabels:Record<string,string>={
  contract:'Vertrag',service:'Leistung',insurance:'Versicherung',security_plan:'Sicherheitskonzept',
  correspondence:'Schriftverkehr',other:'Sonstiges',
};
const employeeCategoryLabels:Record<string,string>={
  contract:'Arbeitsvertrag',qualification:'Qualifikationsnachweis',training:'Schulung',
  instruction:'Unterweisung',personal:'Personalunterlage',other:'Sonstiges',
};
const deadlineLabels:Record<string,string>={
  today:'Heute fällig',within_7d:'Innerhalb 7 Tage',within_30d:'Innerhalb 30 Tage',overdue:'Überfällig',
  not_yet_valid:'Noch nicht gültig',unlimited:'Unbefristet',no_validity:'Keine Gültigkeit',review_pending:'Prüfung ausstehend',
};
const expiryBucketLabels:Record<string,string>={
  no_expiry:'Kein Ablaufdatum',expired:'Abgelaufen',today:'Heute fällig',
  within_7_days:'Innerhalb von 7 Tagen',within_8_30_days:'Innerhalb von 30 Tagen',
  within_31_60_days:'Innerhalb von 60 Tagen',beyond_60_days:'Später als 60 Tage',
};
function draftFromDocument(row:DmsDocument):EditDraft{
  return {
    title:row.title,description:row.description??'',document_number:row.document_number??'',document_type:row.document_type??'',
    site_id:row.site_id??'',location_id:row.location_id??'',customer_id:row.customer_id??'',employee_id:row.employee_id??'',
    customer_document_category:row.customer_document_category??'',employee_document_category:row.employee_document_category??'',
    responsible_employee_id:row.responsible_employee_id??'',device_id:row.device_id??'',nfc_device_id:row.nfc_device_id??'',
    valid_from:row.valid_from??'',valid_until:row.valid_until??'',review_on:row.review_on??'',
  };
}

const approvalLabels:Record<string,string>={
  draft:'Entwurf',pending_approval:'In Prüfung',approved:'Freigegeben',rejected:'Zurückgegeben',archived:'Archiviert',
};
const scanLabels:Record<string,string>={
  quarantined:'In Quarantäne',scanning:'Virenprüfung läuft',available:'Geprüft',rejected:'Abgelehnt',deleted:'Gelöscht',missing:'Keine Datei',
};
const validityLabels:Record<string,string>={
  valid:'Gültig',expiring:'Läuft bald ab',expired:'Abgelaufen',not_yet_valid:'Noch nicht gültig',undefined:'Ohne Ablaufdatum',
};
const reviewLabels:Record<string,string>={
  due:'Prüfung fällig',overdue:'Prüfung überfällig',due_soon:'Bald prüfpflichtig',pending:'In Prüfung',none:'Keine Prüfung fällig',
};
const activityLabels:Record<string,string>={
  'dms.document.created':'Dokument hochgeladen','dms.document.version':'Neue Fassung hochgeladen',
  'dms.document.review_requested':'Zur Prüfung eingereicht','dms.document.approved':'Freigegeben',
  'dms.document.returned_for_revision':'Zur Überarbeitung zurückgegeben','dms.document.archived':'Archiviert',
  'dms.document.restored':'Wiederhergestellt','dms.document.deleted':'Gelöscht',
  'dms.document.updated':'Metadaten geändert','dms.document.downloaded':'Fassung heruntergeladen',
  'dms.document.previewed':'Fassung in der Vorschau geöffnet',
};

function toneForStatus(status:string):'good'|'warning'|'critical'|'info'|'neutral'{
  if(status==='gueltig')return 'good';
  if(status==='lauf_bald_ab'||status==='bald_pruefpflichtig')return 'warning';
  if(status==='abgelaufen'||status==='fehlend')return 'critical';
  if(status==='pruefung_ausstehend'||status==='nicht_freigegeben')return 'info';
  return 'neutral';
}
function toneForApproval(status:string):'good'|'warning'|'critical'|'info'|'neutral'{
  if(status==='approved')return 'good';
  if(status==='pending_approval')return 'warning';
  if(status==='rejected')return 'critical';
  if(status==='archived')return 'neutral';
  return 'info';
}
function toBase64(file:File,onProgress:(percent:number)=>void,signal?:AbortSignal){
  return new Promise<string>((resolve,reject)=>{
    const reader=new FileReader();
    reader.onprogress=event=>{
      if(signal?.aborted){reader.abort();return;}
      if(event.lengthComputable)onProgress(Math.round(event.loaded/event.total*90));
    };
    reader.onerror=()=>reject(reader.error??new Error('Die Datei konnte nicht gelesen werden.'));
    reader.onabort=()=>reject(new Error('Der Upload wurde abgebrochen.'));
    reader.onload=()=>{
      if(signal?.aborted){reject(new Error('Der Upload wurde abgebrochen.'));return;}
      onProgress(92);
      const value=String(reader.result).split(',')[1]??'';
      resolve(value);
    };
    reader.readAsDataURL(file);
  });
}
/** Clientseitige Spiegelung der serverseitig erlaubten Upload-Parameter.
 *  Die Validierung im Backend bleibt autoritativ; diese Prüfung verhindert nur,
 *  dass große oder unerlaubte Dateien überhaupt erst nach Base64 konvertiert
 *  und übertragen werden. */
export const DMS_UPLOAD_ACCEPT='application/pdf,image/jpeg,image/png,image/webp,text/plain';
export const DMS_UPLOAD_MAX_BYTES=52_428_800; // 50 MiB – identisch mit DMS_MAX_BYTES des Servers.
const dmsAllowedContentTypes=new Set(DMS_UPLOAD_ACCEPT.split(','));
const dmsExtensionByType:Record<string,string>={
  'application/pdf':'pdf','image/jpeg':'jpg','image/png':'png','image/webp':'webp','text/plain':'txt',
};

export function validateDmsUploadFile(file:File):string|null{
  if(!Number.isFinite(file.size)||file.size>DMS_UPLOAD_MAX_BYTES){
    return `Die Datei „${file.name}“ ist zu groß. Maximal sind 50 MiB (${formatNumber(DMS_UPLOAD_MAX_BYTES)} Byte) erlaubt.`;
  }
  if(!dmsAllowedContentTypes.has(file.type)){
    return `Der Dateityp „${file.type||'unbekannt'}“ ist nicht erlaubt. Bitte PDF, JPEG, PNG, WebP oder Textdateien hochladen.`;
  }
  return null;
}

function safeDmsFilename(value:string):string{
  const basename=(String(value).replace(/\\/g,'/').split('/').pop()??'')
    .replace(/["'`\r\n\t]/g,'').trim()
    .replace(/[^\p{L}\p{N}._ -]+/gu,'_')
    .replace(/^\.+/,'');
  return basename;
}

/** Der Server liefert den freigegebenen Dateinamen im Content-Disposition-Header.
 *  Ohne Header (z. B. bei einem älteren Proxy) wird der Originaldateiname bzw.
 *  der Dokumenttitel bereinigt verwendet – ohne künstliches „-vN“. */
export function downloadNameFromContentDisposition(header:string|null,fallbackName:string,contentType?:string):string{
  let fromHeader='';
  if(header){
    const encoded=/filename\*\s*=\s*(?:[^']*'')?([^;]+)/i.exec(header);
    const plain=/filename\s*=\s*("[^"]*"|[^;]+)/i.exec(header);
    const raw=(encoded?.[1]??plain?.[1]??'').trim().replace(/^"|"$/g,'');
    try{fromHeader=decodeURIComponent(raw);}catch{fromHeader=raw;}
  }
  let name=safeDmsFilename(fromHeader)||safeDmsFilename(fallbackName);
  if(!name)name='dokument';
  if(!/\.[a-z0-9]+$/i.test(name)){
    const extension=dmsExtensionByType[contentType??''];
    if(extension)name=`${name}.${extension}`;
  }
  return name;
}

function queryString(filters:Filters,page:number){
  const params=new URLSearchParams();
  for(const [key,value] of Object.entries(filters)){
    if(value===''||value===false)continue;
    params.set(key,String(value));
  }
  params.set('page',String(page));
  return params.toString();
}

export function Dms(){
  const [searchParams,setSearchParams]=useSearchParams();
  const [filters,setFilters]=useState<Filters>(emptyFilters);
  const [page,setPage]=useState(1);
  const [data,setData]=useState<QueryResponse|null>(null);
  const [approvals,setApprovals]=useState<ApprovalRow[]>([]);
  const [activities,setActivities]=useState<ActivityRow[]>([]);
  const [detailLoading,setDetailLoading]=useState(false);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [success,setSuccess]=useState('');
  const [selected,setSelected]=useState<DmsDocument|null>(null);
  const [history,setHistory]=useState<HistoryRow[]>([]);
  const [preview,setPreview]=useState<Preview|null>(null);
  const [previewZoom,setPreviewZoom]=useState(100);
  const [previewFullscreen,setPreviewFullscreen]=useState(false);
  const [reason,setReason]=useState('');
  const [feedback,setFeedback]=useState('');
  const [reasonAction,setReasonAction]=useState<'return'|'delete'|null>(null);
  const [busy,setBusy]=useState(false);
  const [draft,setDraft]=useState<EditDraft|null>(null);
  const [fieldErrors,setFieldErrors]=useState<FieldErrors>({});
  const [dependencies,setDependencies]=useState<Dependencies>(emptyDependencies);
  const [uploadDependencies,setUploadDependencies]=useState<Dependencies>(emptyDependencies);
  const [exporting,setExporting]=useState(false);

  const [sites,setSites]=useState<NamedOption[]>([]);
  const [customers,setCustomers]=useState<NamedOption[]>([]);
  const [employees,setEmployees]=useState<NamedOption[]>([]);
  const [title,setTitle]=useState('');
  const [description,setDescription]=useState('');
  const [uploadSite,setUploadSite]=useState('');
  const [uploadLocation,setUploadLocation]=useState('');
  const [uploadResponsible,setUploadResponsible]=useState('');
  const [uploadDevice,setUploadDevice]=useState('');
  const [uploadNfc,setUploadNfc]=useState('');
  const [uploadCustomer,setUploadCustomer]=useState('');
  const [uploadEmployee,setUploadEmployee]=useState('');
  const [category,setCategory]=useState('other');
  const [customerCategory,setCustomerCategory]=useState('contract');
  const [documentNumber,setDocumentNumber]=useState('');
  const [documentType,setDocumentType]=useState('');
  const [validFrom,setValidFrom]=useState('');
  const [validUntil,setValidUntil]=useState('');
  const [reviewOn,setReviewOn]=useState('');
  const [retentionUntil,setRetentionUntil]=useState('');
  const [file,setFile]=useState<File|null>(null);
  const [uploadMutation,setUploadMutation]=useState('');
  const [uploadProgress,setUploadProgress]=useState(0);
  const [uploading,setUploading]=useState(false);
  const uploadAbort=useRef<AbortController|null>(null);

  const [versionFile,setVersionFile]=useState<File|null>(null);
  const [versionMutation,setVersionMutation]=useState('');
  const [versionProgress,setVersionProgress]=useState(0);
  const [versionUploading,setVersionUploading]=useState(false);
  const versionAbort=useRef<AbortController|null>(null);

  const canWrite=hasPermission('dms:write');
  const canDelete=hasPermission('dms:delete');
  const currentUser=storedUser();
  const query=useMemo(()=>queryString(filters,page),[filters,page]);
  const loadSequence=useRef(0);
  const loadAbort=useRef<AbortController|null>(null);

  const load=useCallback(async()=>{
    const sequence=++loadSequence.current;
    loadAbort.current?.abort();
    const controller=new AbortController();loadAbort.current=controller;
    setLoading(true);setError('');
    try{
      const [result,overview,siteRows,customerRows,employeeRows]=await Promise.all([
        api<QueryResponse>(`/dms/documents/query?${query}`,{signal:controller.signal}),
        api<OverviewResponse>(`/dms/overview?${query}`,{signal:controller.signal}),
        hasPermission('sites:read')?api<NamedOption[]>('/sites',{signal:controller.signal}):Promise.resolve([]),
        hasPermission('customers:read')?api<NamedOption[]>('/customers',{signal:controller.signal}):Promise.resolve([]),
        hasPermission('employees:read')?api<NamedOption[]>('/employees',{signal:controller.signal}):Promise.resolve([]),
      ]);
      // Verspätete Antworten früherer Filter dürfen den aktuellen Stand nicht überschreiben.
      if(controller.signal.aborted||sequence!==loadSequence.current)return;
      if(!result)throw new Error('Die Dokumentliste konnte nicht geladen werden.');
      setData(result);setApprovals(overview?.approvals??[]);setActivities(overview?.activities??[]);
      setSites(result.filter_options?.sites??siteRows??[]);
      setCustomers(result.filter_options?.customers??customerRows??[]);
      setEmployees(result.filter_options?.employees??employeeRows??[]);
    }catch(cause){
      if(controller.signal.aborted||sequence!==loadSequence.current)return;
      setError((cause as Error).message);
    }finally{
      if(sequence===loadSequence.current)setLoading(false);
    }
  },[query]);

  /** Abhängige Auswahlmöglichkeiten werden immer aus den zuständigen
   *  Fachmodulen geladen – nie aus einer zweiten, DMS-eigenen Stammtabelle. */
  const loadDependencies=async(siteId:string,target:(value:Dependencies)=>void=setDependencies)=>{
    if(!siteId){target(emptyDependencies);return;}
    const [context,locations,devices,nfcOptions]=await Promise.all([
      hasPermission('sites:read')?api<{locations?:NamedOption[]}>(`/sites/${siteId}/object-context`).catch(()=>null):Promise.resolve(null),
      hasPermission('devices:read')?api<NamedOption[]>(`/devices/locations/${siteId}`).catch(()=>[]):Promise.resolve([]),
      hasPermission('devices:read')?api<{rows:NamedOption[]}>(`/devices/inventory?${new URLSearchParams({site_id:siteId,pageSize:'100'})}`).catch(()=>null):Promise.resolve(null),
      hasPermission('nfc_devices:read')?api<{devices?:Array<{id:string;identifier:string;site_id?:string|null;control_point_site_id?:string|null}>}>('/nfc-devices/filter-options').catch(()=>null):Promise.resolve(null),
    ]);
    const nfcRows=nfcOptions?.devices??[];
    target({
      locations:context?.locations??locations??[],
      devices:devices?.rows??[],
      nfc_devices:nfcRows
        .filter(device=>!device.site_id||device.site_id===siteId||device.control_point_site_id===siteId)
        .map(device=>({id:device.id,name:device.identifier})),
    });
  };

  // Suche entprellen, damit nicht pro Tastendruck eine Anfrage startet.
  useEffect(()=>{
    const timer=window.setTimeout(()=>{void load();},250);
    return ()=>window.clearTimeout(timer);
  },[load]);

  useEffect(()=>()=>loadAbort.current?.abort(),[]);
  useEffect(()=>{void loadDependencies(uploadSite,setUploadDependencies);},[uploadSite]);

  const loadHistory=async(id:string)=>{
    try{setHistory((await api<HistoryRow[]>(`/dms/documents/${id}/history`))??[]);}
    catch(cause){setError((cause as Error).message);setHistory([]);}
  };

  const focusedId=searchParams.get('document');
  useEffect(()=>{
    if(!focusedId){setSelected(null);return;}
    // Die Akte wird immer direkt per ID geladen – auch wenn das Dokument nicht
    // auf der aktuellen Seite oder unter den aktiven Filtern sichtbar ist.
    if(selected?.id===focusedId)return;
    let cancelled=false;
    setDetailLoading(true);
    api<DmsDocument>(`/dms/documents/${focusedId}`).then(async row=>{
      if(cancelled)return;
      if(!row)throw new Error('Die Dokumentenakte konnte nicht geladen werden.');
      setSelected(row);setDraft(draftFromDocument(row));setFieldErrors({});
      await loadDependencies(row.site_id??'');
      await loadHistory(focusedId);
    }).catch(cause=>{
      if(cancelled)return;
      setSelected(null);setError((cause as Error).message);
    }).finally(()=>{if(!cancelled)setDetailLoading(false);});
    return ()=>{cancelled=true;};
    // Der Effekt hängt nur an der ID; manuelle Aufrufe setzen `selected` selbst.
  },[focusedId]);

  const openDetails=async(row:DmsDocument)=>{
    setSelected(row);setDraft(draftFromDocument(row));setFieldErrors({});
    setError('');setSuccess('');setPreview(null);
    const next=new URLSearchParams(searchParams);next.set('document',row.id);
    setSearchParams(next,{replace:true});
    await loadDependencies(row.site_id??'');
    await loadHistory(row.id);
  };

  const openDetailsById=async(id:string)=>{
    setError('');setSuccess('');setDetailLoading(true);setPreview(null);
    try{
      const row=await api<DmsDocument>(`/dms/documents/${id}`);
      if(!row)throw new Error('Die Dokumentenakte konnte nicht geladen werden.');
      setSelected(row);setDraft(draftFromDocument(row));setFieldErrors({});setHistory([]);
      const next=new URLSearchParams(searchParams);next.set('document',id);
      setSearchParams(next,{replace:true});
      await loadDependencies(row.site_id??'');
      await loadHistory(id);
    }catch(cause){setError((cause as Error).message);}
    finally{setDetailLoading(false);}
  };
  const closePreview=()=>{
    if(preview)URL.revokeObjectURL(preview.url);
    setPreview(null);setPreviewZoom(100);setPreviewFullscreen(false);
  };
  const closeDetails=()=>{
    setSelected(null);setDraft(null);setFieldErrors({});setDependencies(emptyDependencies);
    closePreview();setReason('');setReasonAction(null);
    const next=new URLSearchParams(searchParams);next.delete('document');
    setSearchParams(next,{replace:true});
  };

  const mutate=async(path:string,body?:unknown,method='POST')=>{
    setBusy(true);setError('');setSuccess('');
    try{
      const updated=await api<DmsDocument>(path,{method,body:body===undefined?undefined:JSON.stringify(body)});
      setSuccess('Die Änderung wurde gespeichert und im Audit dokumentiert.');
      if(updated){
        setSelected(updated);
        setDraft(current=>current?draftFromDocument(updated):null);
      }
      await load();
      return updated;
    }catch(cause){
      setError((cause as Error).message);
      if(cause instanceof ApiError&&Object.keys(cause.fields).length>0)setFieldErrors(cause.fields);
      return null;
    }
    finally{setBusy(false);}
  };

  const isOwnUpload=(createdBy:string|null|undefined)=>!!currentUser?.id&&createdBy===currentUser.id;

  const approveFromList=async(id:string)=>{
    const updated=await mutate(`/dms/documents/${id}/approve`,{feedback:null});
    if(updated)await openDetailsById(id);
  };

  const upload=async(event:FormEvent)=>{
    event.preventDefault();
    if(!file)return;
    const uploadProblem=validateDmsUploadFile(file);
    if(uploadProblem){setError(uploadProblem);return;}
    if(uploadSite&&!isUuid(uploadSite)){setError(requiredUuidMessage('Objekt','neutral'));return;}
    if(uploadCustomer&&!isUuid(uploadCustomer)){setError('Bitte einen gültigen Kunden auswählen.');return;}
    if(uploadEmployee&&!isUuid(uploadEmployee)){setError(requiredUuidMessage('Mitarbeiter','maskulin'));return;}
    if(Boolean(uploadCustomer)===Boolean(uploadEmployee)){
      setError('Bitte entweder einen Kunden oder einen Mitarbeiter zuordnen – nicht beides und nicht keines.');return;
    }
    if(uploadCustomer&&!customerCategory){setError('Bitte eine Kundendokumentkategorie auswählen.');return;}
    if(uploadEmployee&&!category){setError('Bitte eine Personaldokumentkategorie auswählen.');return;}
    if(uploadLocation&&!uploadSite){setError('Für einen Objektbereich ist ein Objekt erforderlich.');return;}
    if(uploadDevice&&uploadNfc){setError('Ein Betriebsgerät und ein NFC-Gerät schließen sich aus.');return;}
    if(validFrom&&validUntil&&validUntil<validFrom){setError('Gültig bis darf nicht vor gültig ab liegen.');return;}
    if(validFrom&&reviewOn&&reviewOn<validFrom){setError('Die nächste Prüfung darf nicht vor gültig ab liegen.');return;}
    const controller=new AbortController();uploadAbort.current=controller;
    setUploading(true);setUploadProgress(0);setError('');setSuccess('');
    const mutationId=uploadMutation||uuid();setUploadMutation(mutationId);
    try{
      const content=await toBase64(file,setUploadProgress,controller.signal);
      setUploadProgress(95);
      await api('/dms/documents',{method:'POST',signal:controller.signal,body:JSON.stringify({
        title,description:description||null,site_id:uploadSite||null,location_id:uploadLocation||null,
        customer_id:uploadCustomer||null,customer_document_category:uploadCustomer?customerCategory:null,
        employee_id:uploadEmployee||null,employee_document_category:uploadEmployee?category:null,
        responsible_employee_id:uploadResponsible||null,device_id:uploadDevice||null,nfc_device_id:uploadNfc||null,
        document_number:documentNumber||null,document_type:documentType||null,
        valid_from:validFrom||null,valid_until:validUntil||null,review_on:reviewOn||null,
        retention_until:retentionUntil?new Date(`${retentionUntil}T23:59:59`).toISOString():null,
        content_type:file.type,file_name:file.name,content_base64:content,client_mutation_id:mutationId,
      })});
      setUploadProgress(100);
      setSuccess('Das Dokument wurde hochgeladen und durchläuft die Virenprüfung.');
      setTitle('');setDescription('');setUploadSite('');setUploadLocation('');setUploadResponsible('');
      setUploadDevice('');setUploadNfc('');setUploadCustomer('');setUploadEmployee('');
      setCategory('other');setCustomerCategory('contract');setDocumentNumber('');setDocumentType('');
      setValidFrom('');setValidUntil('');setReviewOn('');setRetentionUntil('');setFile(null);setUploadMutation('');
      await load();
    }catch(cause){setError((cause as Error).message);}
    finally{setUploading(false);uploadAbort.current=null;}
  };

  const uploadVersion=async(event:FormEvent)=>{
    event.preventDefault();
    if(!selected||!versionFile)return;
    const versionProblem=validateDmsUploadFile(versionFile);
    if(versionProblem){setError(versionProblem);return;}
    const controller=new AbortController();versionAbort.current=controller;
    setVersionUploading(true);setVersionProgress(0);setError('');setSuccess('');
    const mutationId=versionMutation||uuid();setVersionMutation(mutationId);
    try{
      const content=await toBase64(versionFile,setVersionProgress,controller.signal);
      setVersionProgress(95);
      const updated=await api<Version>(`/dms/documents/${selected.id}/versions`,{method:'POST',signal:controller.signal,body:JSON.stringify({
        content_base64:content,content_type:versionFile.type,file_name:versionFile.name,
        retention_until:retentionUntil?new Date(`${retentionUntil}T23:59:59`).toISOString():null,
        client_mutation_id:mutationId,
      })});
      if(!updated)throw new Error('Die neue Fassung konnte nicht bestätigt werden.');
      setVersionProgress(100);setVersionFile(null);setVersionMutation('');
      setSuccess(`Fassung ${updated.version_no} wurde hochgeladen und geprüft. Die Freigabe wurde entzogen.`);
      setSelected({...selected,versions:[updated,...(selected.versions??[]).filter(version=>version.id!==updated.id)],current_version:updated,approval_status:'pending_approval',is_approved:false});
      await load();
    }catch(cause){setError((cause as Error).message);}
    finally{setVersionUploading(false);versionAbort.current=null;}
  };

  const download=async(row:DmsDocument,version:Version,inline=false)=>{
    try{
      const response=await fetch(`/api/v1/dms/documents/${row.id}/versions/${version.id}/${inline?'preview':'download'}`,{
        credentials:'include',headers:{'x-csrf-token':csrf()},
      });
      if(!response.ok)throw new Error(((await response.json().catch(()=>({}))) as {error?:string}).error||'Der Zugriff ist fehlgeschlagen.');
      const blob=await response.blob();
      const disposition=typeof response.headers?.get==='function'?response.headers.get('content-disposition'):null;
      const filename=downloadNameFromContentDisposition(disposition,version.original_filename??row.title,version.content_type);
      if(inline){
        if(preview)URL.revokeObjectURL(preview.url);
        const contentType=version.content_type;
        const text=contentType==='text/plain'?await blob.text():undefined;
        setPreview({url:URL.createObjectURL(blob),name:filename,contentType,text});
        setPreviewZoom(100);setPreviewFullscreen(false);
        return;
      }
      const url=URL.createObjectURL(blob);
      const link=window.document.createElement('a');
      link.href=url;link.download=filename;
      link.click();URL.revokeObjectURL(url);
      setSuccess('Der Download wurde im Audit protokolliert.');
    }catch(cause){setError((cause as Error).message);}
  };

  const confirmAction=async()=>{
    if(!selected||!reasonAction)return;
    const target=reasonAction;setReasonAction(null);
    if(target==='return')await mutate(`/dms/documents/${selected.id}/return-for-revision`,{reason});
    if(target==='delete')await mutate(`/dms/documents/${selected.id}`,{reason},'DELETE');
    setReason('');
  };

  const patchMetadata=async(event:FormEvent)=>{
    event.preventDefault();
    if(!selected||!draft)return;
    setFieldErrors({});
    const updated=await mutate(`/dms/documents/${selected.id}`,{
      title:draft.title,description:draft.description||null,
      document_number:draft.document_number||null,document_type:draft.document_type||null,
      site_id:draft.site_id||null,location_id:draft.location_id||null,
      customer_id:draft.customer_id||null,employee_id:draft.employee_id||null,
      customer_document_category:draft.customer_id?draft.customer_document_category||null:null,
      employee_document_category:draft.employee_id?draft.employee_document_category||null:null,
      responsible_employee_id:draft.responsible_employee_id||null,
      device_id:draft.device_id||null,nfc_device_id:draft.nfc_device_id||null,
      valid_from:draft.valid_from||null,valid_until:draft.valid_until||null,review_on:draft.review_on||null,
    },'PATCH');
    if(updated)await loadHistory(updated.id);
  };

  /** Kennzahlen filtern additive zur bestehenden Sicht; die bisherigen
   *  Fachfilter bleiben erhalten, nur die KPI-Dimension wird ersetzt. */
  const applyKpi=(patch:Partial<Filters>)=>{
    const kpiKeys:Array<keyof Filters>=['approval_status','validity','scan_status','review_status','deadline'];
    setFilters(current=>{
      const next={...current};
      for(const key of kpiKeys)Object.assign(next,{[key]:''});
      return {...next,...patch};
    });
    setPage(1);
  };

  const exportReport=async(format:'csv'|'pdf'|'xlsx')=>{
    setExporting(true);setError('');
    try{
      const params=new URLSearchParams(query);params.set('format',format);
      const response=await fetch(`/api/v1/dms/documents/export?${params}`,{
        credentials:'include',headers:{'x-csrf-token':csrf()},
      });
      if(!response.ok){
        const body=(await response.json().catch(()=>({}))) as {error?:string};
        throw new Error(body.error??'Der Export konnte nicht erstellt werden.');
      }
      const blob=await response.blob();
      const url=URL.createObjectURL(blob);
      const link=window.document.createElement('a');
      link.href=url;
      link.download=`dms-bericht-${new Date().toISOString().slice(0,10)}.${format}`;
      link.click();URL.revokeObjectURL(url);
      setSuccess(`Der ${format.toUpperCase()}-Export wurde erstellt und im Audit protokolliert.`);
    }catch(cause){setError((cause as Error).message);}
    finally{setExporting(false);}
  };

  const stats=data?.stats;
  const kpis:[string,number,Partial<Filters>][]=[
    ['Gesamt',stats?.total??0,{}],
    ['Freigegeben',stats?.approved??0,{approval_status:'approved'}],
    ['In Prüfung',stats?.pending_approval??0,{approval_status:'pending_approval'}],
    ['Entwürfe',stats?.draft??0,{approval_status:'draft'}],
    ['Zurückgegeben',stats?.returned??0,{approval_status:'rejected'}],
    ['Archiviert',stats?.archived??0,{approval_status:'archived'}],
    ['Abgelaufen',stats?.expired??0,{validity:'expired'}],
    ['Läuft bald ab',stats?.expiring_30d??0,{validity:'expiring'}],
    ['Datei fehlt',stats?.missing_file??0,{scan_status:'missing'}],
    ['Virenprüfung offen',stats?.scan_pending??0,{scan_status:'scanning'}],
    ['Virenscanfehler',stats?.scan_error??0,{scan_status:'rejected'}],
    ['Prüfung fällig',stats?.review_due??0,{review_status:'due'}],
    ['Prüfung überfällig',stats?.review_overdue??0,{review_status:'overdue'}],
  ];
  const deadlines:[string,number,Partial<Filters>][]=[
    ['Heute fällig',stats?.frist_today??0,{deadline:'today'}],
    ['Innerhalb 7 Tage',stats?.frist_7d??0,{deadline:'within_7d'}],
    ['Innerhalb 30 Tage',stats?.frist_30d??0,{deadline:'within_30d'}],
    ['Überfällig',stats?.frist_overdue??0,{deadline:'overdue'}],
    ['Noch nicht gültig',stats?.frist_not_yet_valid??0,{deadline:'not_yet_valid'}],
    ['Unbefristet',stats?.frist_unlimited??0,{deadline:'unlimited'}],
    ['Keine Gültigkeit',stats?.frist_no_validity??0,{deadline:'no_validity'}],
    ['Prüfung ausstehend',stats?.review_pending??0,{deadline:'review_pending'}],
  ];
  const activeKpi=(patch:Partial<Filters>)=>Object.entries(patch).every(([key,value])=>filters[key as keyof Filters]===value);

  // Ausbaustufe 2: fünf umschaltbare Arbeitsbereiche. Ohne `bereich` bleibt
  // die bisherige Dokumentenansicht unverändert; der Deep-Link `?document=`
  // funktioniert in jedem Arbeitsbereich weiter.
  const workspace=parseWorkspace(searchParams.get('bereich'));
  const switchWorkspace=(next:WorkspaceKey|null)=>{
    const params=new URLSearchParams(searchParams);
    if(next)params.set('bereich',next);else params.delete('bereich');
    params.delete('document');
    setSearchParams(params);
    closePreview();
    setSelected(null);setDraft(null);setFieldErrors({});setDetailLoading(false);
    setReasonAction(null);setReason('');setFeedback('');
    setError('');setSuccess('');
  };
  const openWorkspaceDocument=(id:string)=>{
    const params=new URLSearchParams(searchParams);
    params.set('document',id);
    setSearchParams(params);
    setDetailLoading(true);setError('');setSuccess('');
  };

  // Download und Vorschau folgen genau der freigegebenen Fassung – nicht
  // automatisch der höchsten Fassung, wenn Metadaten zwischenzeitlich weichen.
  const releasedVersion=(row:DmsDocument)=>row.versions?.find(version=>version.id===(row.approved_version_id??row.current_version?.id))??null;
  const downloadable=(row:DmsDocument)=>row.document_status==='active'&&row.is_approved&&row.scan_status==='available'&&releasedVersion(row)!==null;
  const fieldError=(key:string)=>fieldErrors[key]?<small className="dms-field-error" role="alert">{fieldErrors[key]}</small>:null;
  const editable=!!canWrite&&selected?.document_status==='active'&&!!draft;

  // Dateiauswahl und Drag & Drop werden sofort geprüft, damit eine unzulässige
  // Datei gar nicht erst in den Uploadpfad (toBase64/api) gelangt.
  const selectUploadFile=(candidate:File|null)=>{
    if(candidate){
      const problem=validateDmsUploadFile(candidate);
      if(problem){setError(problem);setFile(null);setUploadMutation(uuid());return;}
    }
    setError('');setFile(candidate);setUploadMutation(uuid());
  };
  const selectVersionFile=(candidate:File|null)=>{
    if(candidate){
      const problem=validateDmsUploadFile(candidate);
      if(problem){setError(problem);setVersionFile(null);setVersionMutation(uuid());return;}
    }
    setError('');setVersionFile(candidate);setVersionMutation(uuid());
  };

  return <section className="dms-page">
    <h2>Dokumentenmanagement</h2>
    <p>Alle Dokumente werden mandantengetrennt, versionsbasiert und revisionssicher verwaltet. Die Freigabe erfolgt erst nach erfolgreicher Virenprüfung durch eine berechtigte Person.</p>
    {error&&<ErrorState message={error} onRetry={()=>void load()}/>}
    {success&&<p role="status" className="dms-success">{success}</p>}

    <nav className="ops-tabs dms2-tabs" aria-label="DMS-Arbeitsbereiche">
      {dms2Tabs.map(([label,value])=><button
        type="button"
        key={label}
        data-testid={`dms2-tab-${value??'dokumente'}`}
        className={workspace===value?'active':''}
        aria-current={workspace===value?'page':undefined}
        onClick={()=>switchWorkspace(value)}
      >{label}</button>)}
    </nav>

    {workspace?<DmsStage2 bereich={workspace} onOpenDocument={openWorkspaceDocument}/>:<>
    <Section id="dms-kennzahlen" title="Kennzahlen" description="Ein Klick auf eine Kennzahl filtert die Dokumentliste. Die Werte stammen ausschließlich aus den autorisierten Dokumentdaten.">
      <div className="ops-kpis">
        {kpis.map(([label,value,patch],index)=><article className={`ops-kpi${activeKpi(patch)&&index>0?' active':''}`} key={label}>
          <button type="button" onClick={()=>applyKpi(patch)} aria-label={`Nach ${label} filtern`}>
            <strong>{formatNumber(value)}</strong>
            <span>{label}</span>
          </button>
        </article>)}
      </div>
    </Section>

    <Section id="dms-fristen" title="Fristen und Sicherheit" description="Die Fristen beziehen sich auf das Gültigkeitsende und werden in Europe/Berlin berechnet. Jedes Dokument wird genau einem Zeitraum zugeordnet.">
      <div className="ops-kpis">
        {deadlines.map(([label,value,patch],index)=><article className={`ops-kpi${activeKpi(patch)&&index>0?' active':''}`} key={label}>
          <button type="button" onClick={()=>applyKpi(patch)} aria-label={`Nach ${label} filtern`}>
            <strong>{formatNumber(value)}</strong><span>{label}</span>
          </button>
        </article>)}
      </div>
      <p className="muted">
        {formatNumber(stats?.quarantined??0)} Dokumente befinden sich in Quarantäne und können nicht heruntergeladen werden.
        Bei {formatNumber(stats?.responsibility_missing??0)} Dokumenten ist kein Verantwortlicher hinterlegt.
      </p>
    </Section>

    <Section id="dms-aktivitaeten" title="Aktuelle Aktivitäten" description="Die letzten protokollierten DMS-Vorgänge aus Ihrer autorisierten Sicht.">
      {detailLoading?<LoadingSkeleton rows={3}/>:activities.length===0?<EmptyState>Keine aktuellen Aktivitäten vorhanden.</EmptyState>:<ul className="dms-activity-list">
        {activities.slice(0,8).map(item=>{
          const documentId=item.entity_type==='dms_document'?item.entity_id:null;
          const label=activityLabels[item.event_type]??item.event_type;
          return <li key={item.id}>
            <strong>{formatDateTime(item.created_at)}</strong> · {label} · {item.actor_email??'System'}
            {documentId&&<button type="button" className="ops-secondary" onClick={()=>void openDetailsById(documentId)}>Akte öffnen</button>}
          </li>;
        })}
      </ul>}
    </Section>

    <Section id="dms-upload" title="Dokument hochladen" description="Erlaubt sind PDF, JPEG, PNG, WebP und Textdateien bis 50 MiB. Der Upload ist wiederholbar, ohne doppelte Fassungen zu erzeugen.">
      {!canWrite?<p>Für das Hochladen von Dokumenten ist die Berechtigung „Dokumente schreiben“ erforderlich.</p>:<form onSubmit={upload}>
        <div className="ops-grid">
          <label>Titel<input required maxLength={240} value={title} onChange={event=>setTitle(event.target.value)} placeholder="z. B. Sicherheitskonzept 2026"/></label>
          <label>Dokumentnummer<input maxLength={100} value={documentNumber} onChange={event=>setDocumentNumber(event.target.value)}/></label>
          <label>Dokumentart<input maxLength={160} list="dms-document-types" value={documentType} onChange={event=>setDocumentType(event.target.value)}/>
            <datalist id="dms-document-types">{(data?.filter_options?.types??[]).map(type=><option key={type} value={type}/>)}</datalist>
          </label>
          <label>Objekt<select value={uploadSite} onChange={event=>{
            setUploadSite(event.target.value);setUploadLocation('');setUploadDevice('');setUploadNfc('');
          }}>
            <option value="">Kein Objekt</option>{sites.map(site=><option key={site.id} value={site.id}>{site.name}</option>)}
          </select></label>
          <label>Objektbereich<select value={uploadLocation} disabled={!uploadSite} onChange={event=>setUploadLocation(event.target.value)}>
            <option value="">Kein Bereich</option>{uploadDependencies.locations.map(location=><option key={location.id} value={location.id}>{location.name}</option>)}
          </select></label>
          <label>Verantwortlicher<select value={uploadResponsible} onChange={event=>setUploadResponsible(event.target.value)}>
            <option value="">Kein Verantwortlicher</option>{employees.map(employee=><option key={employee.id} value={employee.id}>{employee.name}</option>)}
          </select></label>
          <label>Betriebsgerät<select value={uploadDevice} disabled={!!uploadNfc||!uploadSite} onChange={event=>setUploadDevice(event.target.value)}>
            <option value="">Kein Gerät</option>{uploadDependencies.devices.map(device=><option key={device.id} value={device.id}>{device.name}</option>)}
          </select></label>
          <label>NFC-Gerät<select value={uploadNfc} disabled={!!uploadDevice||!uploadSite} onChange={event=>setUploadNfc(event.target.value)}>
            <option value="">Kein NFC-Gerät</option>{uploadDependencies.nfc_devices.map(device=><option key={device.id} value={device.id}>{device.name}</option>)}
          </select></label>
          <label>Kunde<select value={uploadCustomer} onChange={event=>{setUploadCustomer(event.target.value);if(event.target.value)setUploadEmployee('');}}>
            <option value="">Kein Kunde</option>{customers.map(customer=><option key={customer.id} value={customer.id}>{customer.name}</option>)}
          </select></label>
          {uploadCustomer&&<label>Kundendokumentkategorie<select value={customerCategory} onChange={event=>setCustomerCategory(event.target.value)}>
            <option value="contract">Vertrag</option><option value="service">Leistung</option><option value="insurance">Versicherung</option>
            <option value="security_plan">Sicherheitskonzept</option><option value="correspondence">Schriftverkehr</option><option value="other">Sonstiges</option>
          </select></label>}
          <label>Mitarbeiter<select value={uploadEmployee} onChange={event=>{setUploadEmployee(event.target.value);if(event.target.value)setUploadCustomer('');}}>
            <option value="">Kein Mitarbeiter</option>{employees.map(employee=><option key={employee.id} value={employee.id}>{employee.name}</option>)}
          </select></label>
          {uploadEmployee&&<label>Personaldokumentkategorie<select value={category} onChange={event=>setCategory(event.target.value)}>
            <option value="contract">Arbeitsvertrag</option><option value="qualification">Qualifikationsnachweis</option><option value="training">Schulung</option>
            <option value="instruction">Unterweisung</option><option value="personal">Personalunterlage</option><option value="other">Sonstiges</option>
          </select></label>}
          <label>Gültig ab<input type="date" value={validFrom} onChange={event=>setValidFrom(event.target.value)}/></label>
          <label>Gültig bis<input type="date" value={validUntil} onChange={event=>setValidUntil(event.target.value)}/></label>
          <label>Nächste Prüfung<input type="date" value={reviewOn} onChange={event=>setReviewOn(event.target.value)}/></label>
          <label>Aufbewahrung bis<input type="date" value={retentionUntil} onChange={event=>setRetentionUntil(event.target.value)}/></label>
        </div>
        <label>Beschreibung<textarea maxLength={4000} rows={2} value={description} onChange={event=>setDescription(event.target.value)}/></label>
        <div className="dms-file-drop" onDragOver={event=>event.preventDefault()} onDrop={event=>{
          event.preventDefault();selectUploadFile(event.dataTransfer.files?.[0]??null);
        }}>
          <label>Datei<input required type="file" accept={DMS_UPLOAD_ACCEPT} onChange={(event:ChangeEvent<HTMLInputElement>)=>{selectUploadFile(event.target.files?.[0]??null);}}/></label>
          {file&&<span>{file.name} · {formatNumber(file.size)} Byte</span>}
          {uploading&&<div className="dms-progress" role="progressbar" aria-valuenow={uploadProgress} aria-valuemin={0} aria-valuemax={100}>
            <div style={{width:`${uploadProgress}%`}}/><span>{uploadProgress} %</span>
          </div>}
          {uploading&&<button type="button" className="ops-secondary" onClick={()=>uploadAbort.current?.abort()}>Upload abbrechen</button>}
        </div>
        <button type="submit" disabled={uploading||!file}>{uploading?'Wird hochgeladen …':'Hochladen und prüfen'}</button>
      </form>}
    </Section>

    <Section id="dms-freigaben" title="Offene Freigaben" description={`${formatNumber(approvals.length)} Dokumente warten derzeit auf Prüfung und Freigabe. Die Akte wird unabhängig von Suche und Pagination direkt über ihre ID geladen.`}>
      {approvals.length===0?<EmptyState>Keine offenen Freigaben.</EmptyState>:<ResponsiveTable<ApprovalRow>
        caption="Offene Freigaben"
        rows={approvals}
        rowKey={row=>row.id}
        columns={[
          {key:'title',label:'Dokument',render:row=><><button type="button" onClick={()=>void openDetailsById(row.id)}>{row.title}</button><small>{row.document_number??row.document_type??'–'}</small></>},
          {key:'customer',label:'Kunde',render:row=>row.customer_name??'–'},
          {key:'site',label:'Objekt',render:row=>row.site_name??'–'},
          {key:'creator',label:'Erstellt von',render:row=>row.created_by_email??'Unbekannt'},
          {key:'submitted',label:'Eingereicht am',render:row=>formatDateTime(row.submitted_at??row.created_at)},
          {key:'version',label:'Fassung',render:row=>row.current_version?`v${row.current_version.version_no}`:'–'},
          {key:'scan',label:'Virenscan',render:row=><Badge tone={row.scan_status==='available'?'good':row.scan_status==='rejected'?'critical':'warning'}>{scanLabels[row.scan_status]??row.scan_status}</Badge>},
          {key:'actions',label:'Aktion',render:row=><div className="dms-row-actions">
            <button type="button" className="ops-secondary" onClick={()=>void openDetailsById(row.id)}>Akte öffnen</button>
            {canWrite&&!isOwnUpload(row.created_by)&&<button type="button" disabled={busy} onClick={()=>void approveFromList(row.id)}>Freigeben</button>}
          </div>},
        ]}
      />}
      <p className="muted">Eine Freigabe durch die einreichende Person ist nicht möglich; die Prüfung erfolgt immer unabhängig.</p>
    </Section>

    <Section id="dms-liste" title="Dokumente" description="Suche, Filter, Sortierung und Seitennavigation werden serverseitig ausgeführt. Exporte verwenden exakt dieselben aktiven Filter und Berechtigungen.">
      <div className="dms-row-actions">
        <button type="button" className="ops-secondary" disabled={exporting} onClick={()=>void exportReport('csv')}>CSV exportieren</button>
        <button type="button" className="ops-secondary" disabled={exporting} onClick={()=>void exportReport('xlsx')}>Excel exportieren</button>
        <button type="button" className="ops-secondary" disabled={exporting} onClick={()=>void exportReport('pdf')}>PDF-Vorschau exportieren</button>
      </div>
      <form className="ops-filters" onSubmit={event=>{event.preventDefault();setPage(1);}} aria-label="Dokumente filtern">
        <label aria-label="Dokumente suchen">Suche<input value={filters.q} onChange={event=>setFilters({...filters,q:event.target.value})} placeholder="Titel, Nummer, Art, Objekt …"/></label>
        <label>Objekt<select value={filters.site_id} onChange={event=>setFilters({...filters,site_id:event.target.value})}>
          <option value="">Alle Objekte</option>{(data?.filter_options?.sites??sites).map(site=><option key={site.id} value={site.id}>{site.name}</option>)}
        </select></label>
        <label>Kunde<select value={filters.customer_id} onChange={event=>setFilters({...filters,customer_id:event.target.value})}>
          <option value="">Alle Kunden</option>{(data?.filter_options?.customers??customers).map(customer=><option key={customer.id} value={customer.id}>{customer.name}</option>)}
        </select></label>
        <label>Objektbereich<select value={filters.location_id} onChange={event=>setFilters({...filters,location_id:event.target.value})}>
          <option value="">Alle Bereiche</option>{(data?.filter_options?.locations??[]).map(location=><option key={location.id} value={location.id}>{location.name}</option>)}
        </select></label>
        <label>Mitarbeiter<select value={filters.employee_id} onChange={event=>setFilters({...filters,employee_id:event.target.value})}>
          <option value="">Alle Mitarbeiter</option>{(data?.filter_options?.employees??employees).map(employee=><option key={employee.id} value={employee.id}>{employee.name}</option>)}
        </select></label>
        <label>Verantwortlicher<select value={filters.responsible_employee_id} onChange={event=>setFilters({...filters,responsible_employee_id:event.target.value})}>
          <option value="">Alle Verantwortlichen</option>{(data?.filter_options?.responsible_employees??[]).map(employee=><option key={employee.id} value={employee.id}>{employee.name}</option>)}
        </select></label>
        <label>Gerät<select value={filters.device_id} onChange={event=>setFilters({...filters,device_id:event.target.value})}>
          <option value="">Alle Geräte</option>{(data?.filter_options?.devices??[]).map(device=><option key={device.id} value={device.id}>{device.name}</option>)}
        </select></label>
        <label>NFC-Gerät<select value={filters.nfc_device_id} onChange={event=>setFilters({...filters,nfc_device_id:event.target.value})}>
          <option value="">Alle NFC-Geräte</option>{(data?.filter_options?.nfc_devices??[]).map(device=><option key={device.id} value={device.id}>{device.name}</option>)}
        </select></label>
        <label>Kundendokumentkategorie<select value={filters.customer_document_category} onChange={event=>setFilters({...filters,customer_document_category:event.target.value})}>
          <option value="">Alle</option>{Object.entries(customerCategoryLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}
        </select></label>
        <label>Personaldokumentkategorie<select value={filters.employee_document_category} onChange={event=>setFilters({...filters,employee_document_category:event.target.value})}>
          <option value="">Alle</option>{Object.entries(employeeCategoryLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}
        </select></label>
        <label>Dokumentart<input list="dms-filter-types" value={filters.document_type} onChange={event=>setFilters({...filters,document_type:event.target.value})}/>
          <datalist id="dms-filter-types">{(data?.filter_options?.types??[]).map(type=><option key={type} value={type}/>)}</datalist>
        </label>
        <label>Dokumentnummer<input list="dms-filter-numbers" value={filters.document_number} onChange={event=>setFilters({...filters,document_number:event.target.value})}/>
          <datalist id="dms-filter-numbers">{(data?.filter_options?.document_numbers??[]).map(number=><option key={number} value={number}/>)}</datalist>
        </label>
        <label>Freigabestatus<select value={filters.approval_status} onChange={event=>setFilters({...filters,approval_status:event.target.value})}>
          <option value="">Alle</option>{Object.entries(approvalLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}
        </select></label>
        <label>Dateistatus<select value={filters.scan_status} onChange={event=>setFilters({...filters,scan_status:event.target.value})}>
          <option value="">Alle</option>{Object.entries(scanLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}
        </select></label>
        <label>Gültigkeit<select value={filters.validity} onChange={event=>setFilters({...filters,validity:event.target.value})}>
          <option value="">Alle</option>{Object.entries(validityLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}
        </select></label>
        <label>Prüfstatus<select value={filters.review_status} onChange={event=>setFilters({...filters,review_status:event.target.value})}>
          <option value="">Alle</option>{Object.entries(reviewLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}
        </select></label>
        <label>Fristenkategorie<select value={filters.deadline} onChange={event=>setFilters({...filters,deadline:event.target.value})}>
          <option value="">Alle</option>{Object.entries(deadlineLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}
        </select></label>
        <label>Erstellt ab<input type="date" value={filters.created_from} onChange={event=>setFilters({...filters,created_from:event.target.value})}/></label>
        <label>Erstellt bis<input type="date" value={filters.created_to} onChange={event=>setFilters({...filters,created_to:event.target.value})}/></label>
        <label>Ablauf ab<input type="date" value={filters.expiry_from} onChange={event=>setFilters({...filters,expiry_from:event.target.value})}/></label>
        <label>Ablauf bis<input type="date" value={filters.expiry_to} onChange={event=>setFilters({...filters,expiry_to:event.target.value})}/></label>
        <label>Sortierung<select value={filters.sort} onChange={event=>setFilters({...filters,sort:event.target.value})}>
          <option value="created_at">Erstellungsdatum</option><option value="updated_at">Änderungsdatum</option>
          <option value="title">Titel</option><option value="document_number">Dokumentnummer</option>
          <option value="valid_until">Gültig bis</option><option value="review_on">Nächste Prüfung</option>
        </select></label>
        <label>Richtung<select value={filters.order} onChange={event=>setFilters({...filters,order:event.target.value})}>
          <option value="desc">Absteigend</option><option value="asc">Aufsteigend</option>
        </select></label>
        <label>Seitengröße<select value={filters.page_size} onChange={event=>setFilters({...filters,page_size:event.target.value})}>
          {['10','25','50','100'].map(size=><option key={size} value={size}>{size}</option>)}
        </select></label>
        {canDelete&&<label className="dms-checkbox"><input type="checkbox" checked={filters.include_deleted} onChange={event=>setFilters({...filters,include_deleted:event.target.checked})}/>Gelöschte anzeigen</label>}
        <button type="submit">Filter anwenden</button>
        <button type="button" className="ops-secondary" onClick={()=>{setFilters(emptyFilters);setPage(1);}}>Zurücksetzen</button>
      </form>

      {loading?<LoadingSkeleton rows={6}/>:<>
        <ResponsiveTable<DmsDocument>
          caption="Gefilterte Dokumente"
          rows={data?.rows??[]}
          rowKey={row=>row.id}
          empty="Keine Dokumente entsprechen den aktiven Filtern."
          columns={[
            {key:'title',label:'Dokument',render:row=><>
              <button type="button" onClick={()=>void openDetails(row)}>{row.title}</button>
              <small>{row.document_number??row.document_type??'–'}</small>
            </>},
            {key:'status',label:'Status',render:row=><Badge tone={toneForStatus(row.computed_status)}>{row.status_label}</Badge>},
            {key:'approval',label:'Freigabe',render:row=><Badge tone={toneForApproval(row.approval_status)}>{approvalLabels[row.approval_status]??row.approval_status}</Badge>},
            {key:'assignment',label:'Zuordnung',render:row=><>{row.customer_name??row.site_name??row.employee_name??'–'}</>},
            {key:'version',label:'Fassung',render:row=><>{row.current_version?`v${row.current_version.version_no}`:'–'}<small>{scanLabels[row.scan_status]??row.scan_status}</small></>},
            {key:'validity',label:'Gültig bis',render:row=><>{formatDate(row.valid_until)}{typeof row.days_until_expiry==='number'&&<small>{row.days_until_expiry} Tage</small>}</>},
            {key:'review',label:'Prüfung',render:row=><>{formatDate(row.review_on)}</>},
            {key:'actions',label:'Aktionen',render:row=><div className="dms-row-actions">
              <button type="button" className="ops-secondary" onClick={()=>void openDetails(row)}>Details</button>
              {downloadable(row)&&<>
                <button type="button" className="ops-secondary" onClick={()=>void download(row,releasedVersion(row)!,true)}>Vorschau</button>
                <button type="button" onClick={()=>void download(row,releasedVersion(row)!,false)}>Download</button>
              </>}
            </div>},
          ]}
        />
        <Pagination page={page} pages={data?.pages??1} total={data?.total??0} label="Dokumente" onChange={setPage}/>
      </>}
    </Section>
    </>}

    {selected&&<Modal title={selected.title} subtitle={`${selected.document_number??'Ohne Nummer'} · erstellt am ${formatDateTime(selected.created_at)}`} wide onClose={closeDetails}>
      <div className="dms-detail">
        <div className="dms-detail-header">
          <Badge tone={toneForStatus(selected.computed_status)}>{selected.status_label}</Badge>
          <Badge tone={toneForApproval(selected.approval_status)}>{approvalLabels[selected.approval_status]??selected.approval_status}</Badge>
          <Badge tone={selected.scan_status==='available'?'good':selected.scan_status==='rejected'?'critical':'warning'}>{scanLabels[selected.scan_status]??selected.scan_status}</Badge>
          {selected.document_status!=='active'&&<Badge tone="critical">Gelöscht</Badge>}
        </div>
        {selected.rejection_reason&&<p role="alert">Rückgabegrund: {selected.rejection_reason}</p>}
        {selected.approval_feedback&&<p>Freigabevermerk: {selected.approval_feedback}</p>}
        <div className="dms-akte">
          <section>
            <h4>Stammdaten</h4>
            <div className="ops-grid">
              <div><strong>Titel:</strong> {selected.title}</div>
              <div><strong>Dokumentnummer:</strong> {selected.document_number??'–'}</div>
              <div><strong>Dokumentart:</strong> {selected.document_type??'–'}</div>
              <div><strong>Beschreibung:</strong> {selected.description??'–'}</div>
              <div><strong>Erstellt von:</strong> {selected.created_by_email??'–'}</div>
              <div><strong>Letzte Änderung:</strong> {formatDateTime(selected.updated_at)}</div>
            </div>
          </section>
          <section>
            <h4>Zuordnungen</h4>
            <div className="ops-grid">
              <div><strong>Objekt:</strong> {selected.site_name??'–'}</div>
              <div><strong>Objektbereich:</strong> {selected.location_name??'–'}</div>
              <div><strong>Kunde:</strong> {selected.customer_name??'–'}</div>
              <div><strong>Kundendokumentkategorie:</strong> {selected.customer_document_category?customerCategoryLabels[selected.customer_document_category]??selected.customer_document_category:'–'}</div>
              <div><strong>Mitarbeiter:</strong> {selected.employee_name??'–'}</div>
              <div><strong>Personaldokumentkategorie:</strong> {selected.employee_document_category?employeeCategoryLabels[selected.employee_document_category]??selected.employee_document_category:'–'}</div>
              <div><strong>Verantwortlich:</strong> {selected.responsible_employee_name??'–'}</div>
              <div><strong>Betriebsgerät:</strong> {selected.device_name??'–'}</div>
              <div><strong>NFC-Gerät:</strong> {selected.nfc_device_name??'–'}</div>
            </div>
          </section>
          <section>
            <h4>Gültigkeit und Prüfpflichten</h4>
            <div className="ops-grid">
              <div><strong>Gültig ab:</strong> {formatDate(selected.valid_from)}</div>
              <div><strong>Gültig bis:</strong> {formatDate(selected.valid_until)}</div>
              <div><strong>Nächste Prüfung:</strong> {formatDate(selected.review_on)}</div>
              <div><strong>Prüfstatus:</strong> {reviewLabels[selected.review_state]??selected.review_state}</div>
              <div><strong>Fristenlage:</strong> {expiryBucketLabels[selected.expiry_bucket]??'–'}</div>
            </div>
          </section>
          <section>
            <h4>Freigabe</h4>
            <div className="ops-grid">
              <div><strong>Freigabestatus:</strong> {approvalLabels[selected.approval_status]??selected.approval_status}</div>
              <div><strong>Eingereicht am:</strong> {formatDateTime(selected.submitted_at)}{selected.submitted_by_email?` · ${selected.submitted_by_email}`:''}</div>
              <div><strong>Freigegeben am:</strong> {formatDateTime(selected.approved_at)}{selected.approved_by_email?` · ${selected.approved_by_email}`:''}</div>
              <div><strong>Freigegebene Fassung:</strong> {selected.approved_version_no?`v${selected.approved_version_no}`:'–'}</div>
            </div>
          </section>
          <section>
            <h4>Dateiinformationen</h4>
            <div className="ops-grid">
              <div><strong>Virenscan:</strong> {scanLabels[selected.scan_status]??selected.scan_status}</div>
              <div><strong>Aktuelle Fassung:</strong> {selected.current_version?`v${selected.current_version.version_no}`:'–'}</div>
              <div><strong>Dateiname:</strong> {selected.current_version?.original_filename??'–'}</div>
              <div><strong>SHA-256:</strong> {selected.current_version?.sha256??'–'}</div>
            </div>
          </section>
        </div>

        {editable&&<form className="dms-metadata" onSubmit={patchMetadata}>
          <h4>Dokumentenakte bearbeiten</h4>
          <p className="muted">Eine fachlich relevante Änderung entzieht eine bestehende Freigabe sofort und wird mit Vorher-/Nachher-Werten protokolliert.</p>
          <fieldset><legend>Stammdaten</legend>
            <div className="ops-grid">
              <label>Titel<input required maxLength={240} value={draft.title} onChange={event=>setDraft({...draft,title:event.target.value})}/>{fieldError('title')}</label>
              <label>Dokumentnummer<input maxLength={100} value={draft.document_number} onChange={event=>setDraft({...draft,document_number:event.target.value})}/>{fieldError('document_number')}</label>
              <label>Dokumentart<input maxLength={160} list="dms-edit-types" value={draft.document_type} onChange={event=>setDraft({...draft,document_type:event.target.value})}/>{fieldError('document_type')}</label>
              <datalist id="dms-edit-types">{(data?.filter_options?.types??[]).map(type=><option key={type} value={type}/>)}</datalist>
            </div>
            <label>Beschreibung<textarea maxLength={4000} rows={2} value={draft.description} onChange={event=>setDraft({...draft,description:event.target.value})}/>{fieldError('description')}</label>
          </fieldset>
          <fieldset><legend>Zuordnungen</legend>
            <div className="ops-grid">
              <label>Objekt<select value={draft.site_id} onChange={event=>{
                const siteId=event.target.value;
                setDraft({...draft,site_id:siteId,location_id:'',device_id:'',nfc_device_id:''});
                void loadDependencies(siteId);
              }}><option value="">Kein Objekt</option>{sites.map(site=><option key={site.id} value={site.id}>{site.name}</option>)}
                {(data?.filter_options?.sites??[]).filter(site=>!sites.some(known=>known.id===site.id)).map(site=><option key={site.id} value={site.id}>{site.name}</option>)}
              </select>{fieldError('site_id')}</label>
              <label>Objektbereich<select value={draft.location_id} disabled={!draft.site_id} onChange={event=>setDraft({...draft,location_id:event.target.value})}>
                <option value="">Kein Bereich</option>{dependencies.locations.map(location=><option key={location.id} value={location.id}>{location.name}</option>)}
              </select>{fieldError('location_id')}</label>
              <label>Kunde<select value={draft.customer_id} disabled={!!draft.employee_id} onChange={event=>{
                const customerId=event.target.value;
                setDraft({...draft,customer_id:customerId,employee_id:'',customer_document_category:customerId?draft.customer_document_category||'contract':'',employee_document_category:''});
              }}><option value="">Kein Kunde</option>{customers.map(customer=><option key={customer.id} value={customer.id}>{customer.name}</option>)}
                {(data?.filter_options?.customers??[]).filter(customer=>!customers.some(known=>known.id===customer.id)).map(customer=><option key={customer.id} value={customer.id}>{customer.name}</option>)}
              </select>{fieldError('customer_id')}</label>
              {draft.customer_id&&<label>Kundendokumentkategorie<select value={draft.customer_document_category} onChange={event=>setDraft({...draft,customer_document_category:event.target.value})}>
                {Object.entries(customerCategoryLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}
              </select>{fieldError('customer_document_category')}</label>}
              <label>Mitarbeiter<select value={draft.employee_id} disabled={!!draft.customer_id} onChange={event=>{
                const employeeId=event.target.value;
                setDraft({...draft,employee_id:employeeId,customer_id:'',employee_document_category:employeeId?draft.employee_document_category||'qualification':'',customer_document_category:''});
              }}><option value="">Kein Mitarbeiter</option>{employees.map(employee=><option key={employee.id} value={employee.id}>{employee.name}</option>)}
                {(data?.filter_options?.employees??[]).filter(employee=>!employees.some(known=>known.id===employee.id)).map(employee=><option key={employee.id} value={employee.id}>{employee.name}</option>)}
              </select>{fieldError('employee_id')}</label>
              {draft.employee_id&&<label>Personaldokumentkategorie<select value={draft.employee_document_category} onChange={event=>setDraft({...draft,employee_document_category:event.target.value})}>
                {Object.entries(employeeCategoryLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}
              </select>{fieldError('employee_document_category')}</label>}
              <label>Verantwortlicher<select value={draft.responsible_employee_id} onChange={event=>setDraft({...draft,responsible_employee_id:event.target.value})}>
                <option value="">Kein Verantwortlicher</option>{employees.map(employee=><option key={employee.id} value={employee.id}>{employee.name}</option>)}
                {(data?.filter_options?.responsible_employees??[]).filter(employee=>!employees.some(known=>known.id===employee.id)).map(employee=><option key={employee.id} value={employee.id}>{employee.name}</option>)}
              </select>{fieldError('responsible_employee_id')}</label>
              <label>Betriebsgerät<select value={draft.device_id} disabled={!!draft.nfc_device_id||!draft.site_id} onChange={event=>setDraft({...draft,device_id:event.target.value})}>
                <option value="">Kein Gerät</option>{dependencies.devices.map(device=><option key={device.id} value={device.id}>{device.name}</option>)}
              </select>{fieldError('device_id')}</label>
              <label>NFC-Gerät<select value={draft.nfc_device_id} disabled={!!draft.device_id||!draft.site_id} onChange={event=>setDraft({...draft,nfc_device_id:event.target.value})}>
                <option value="">Kein NFC-Gerät</option>{dependencies.nfc_devices.map(device=><option key={device.id} value={device.id}>{device.name}</option>)}
              </select>{fieldError('nfc_device_id')}</label>
            </div>
          </fieldset>
          <fieldset><legend>Gültigkeit und Prüfpflichten</legend>
            <div className="ops-grid">
              <label>Gültig ab<input type="date" value={draft.valid_from} onChange={event=>setDraft({...draft,valid_from:event.target.value})}/>{fieldError('valid_from')}</label>
              <label>Gültig bis<input type="date" value={draft.valid_until} onChange={event=>setDraft({...draft,valid_until:event.target.value})}/>{fieldError('valid_until')}</label>
              <label>Nächste Prüfung<input type="date" value={draft.review_on} onChange={event=>setDraft({...draft,review_on:event.target.value})}/>{fieldError('review_on')}</label>
            </div>
          </fieldset>
          <button type="submit" disabled={busy}>Änderungen speichern</button>
        </form>}

        <div className="dms-versions">
          <h4>Fassungen</h4>
          <ResponsiveTable<Version> rows={[...(selected.versions??[])].sort((a,b)=>b.version_no-a.version_no)} rowKey={version=>version.id} empty="Keine Fassungen vorhanden."
            columns={[
              {key:'no',label:'Fassung',render:version=><>{`v${version.version_no}`}{version.id===selected.approved_version_id&&<small>Freigegeben</small>}</>},
              {key:'file',label:'Dateiname',render:version=>version.original_filename??'–'},
              {key:'state',label:'Scanstatus',render:version=><Badge tone={version.lifecycle_state==='available'?'good':version.lifecycle_state==='rejected'?'critical':'warning'}>{scanLabels[version.lifecycle_state]??version.lifecycle_state}</Badge>},
              {key:'size',label:'Größe',render:version=>`${formatNumber(version.size_bytes)} Byte`},
              {key:'created',label:'Hochgeladen',render:version=>formatDateTime(version.created_at)},
              {key:'retention',label:'Aufbewahrung',render:version=>formatDate(version.retention_until)},
              {key:'actions',label:'Aktionen',render:version=>downloadable(selected)&&version.id===releasedVersion(selected)?.id?<div className="dms-row-actions">
                <button type="button" className="ops-secondary" onClick={()=>void download(selected,version,true)}>Vorschau</button>
                <button type="button" onClick={()=>void download(selected,version,false)}>Download</button>
              </div>:<span>{version.lifecycle_state==='quarantined'?'Quarantäne':version.lifecycle_state==='rejected'?'Abgelehnt':'Nicht freigegeben'}</span>},
            ]}/>
        </div>

        {canWrite&&selected.document_status==='active'&&<form className="dms-version-upload" onSubmit={uploadVersion}>
          <h4>Neue Fassung hochladen</h4>
          <p>Eine neue Fassung entzieht die aktuelle Freigabe sofort und muss erneut geprüft werden.</p>
          <label>Datei<input required type="file" accept={DMS_UPLOAD_ACCEPT} onChange={event=>{selectVersionFile(event.target.files?.[0]??null);}}/></label>
          <label>Aufbewahrung bis<input type="date" value={retentionUntil} onChange={event=>setRetentionUntil(event.target.value)}/></label>
          {versionUploading&&<div className="dms-progress" role="progressbar" aria-valuenow={versionProgress} aria-valuemin={0} aria-valuemax={100}>
            <div style={{width:`${versionProgress}%`}}/><span>{versionProgress} %</span>
          </div>}
          <div className="dms-row-actions">
            <button type="submit" disabled={versionUploading||!versionFile}>{versionUploading?'Wird hochgeladen …':'Fassung hochladen'}</button>
            {versionUploading&&<button type="button" className="ops-secondary" onClick={()=>versionAbort.current?.abort()}>Abbrechen</button>}
          </div>
        </form>}

        {canWrite&&selected.document_status==='active'&&<div className="dms-workflow">
          <h4>Freigabeworkflow</h4>
          {['pending_approval','draft','rejected'].includes(selected.approval_status)&&<label>Freigabevermerk (optional)<textarea rows={2} maxLength={2000} value={feedback} onChange={event=>setFeedback(event.target.value)}/></label>}
          <div className="dms-row-actions">
            {['draft','rejected'].includes(selected.approval_status)&&<button type="button" disabled={busy} onClick={()=>void mutate(`/dms/documents/${selected.id}/request-review`)}>Zur Prüfung einreichen</button>}
            {['pending_approval','draft','rejected'].includes(selected.approval_status)&&!isOwnUpload(selected.created_by)&&<button type="button" disabled={busy} onClick={async()=>{
              const updated=await mutate(`/dms/documents/${selected.id}/approve`,{feedback:feedback||null});
              if(updated)setFeedback('');
            }}>Freigeben</button>}
            {['pending_approval','approved'].includes(selected.approval_status)&&<button type="button" className="ops-secondary" disabled={busy} onClick={()=>setReasonAction('return')}>Zur Überarbeitung zurückgeben</button>}
            {selected.approval_status!=='archived'&&<button type="button" className="ops-secondary" disabled={busy} onClick={()=>void mutate(`/dms/documents/${selected.id}/archive`)}>Archivieren</button>}
            {selected.approval_status==='archived'&&<button type="button" className="ops-secondary" disabled={busy} onClick={()=>void mutate(`/dms/documents/${selected.id}/restore`)}>Wiederherstellen</button>}
            {canDelete&&<button type="button" className="ops-danger" disabled={busy} onClick={()=>setReasonAction('delete')}>Dokument löschen</button>}
          </div>
          {isOwnUpload(selected.created_by)
            ?<p role="note" className="muted">Sie haben dieses Dokument hochgeladen. Die Freigabe muss durch eine unabhängige Prüfperson erfolgen; die Beschränkung wird auch serverseitig durchgesetzt.</p>
            :<p className="muted">Eine Selbstfreigabe durch die hochladende Person ist nicht möglich; die Beschränkung wird auch serverseitig durchgesetzt.</p>}
        </div>}

        <div className="dms-history">
          <h4>Änderungshistorie</h4>
          {history.length===0?<EmptyState>Keine Audit-Einträge vorhanden.</EmptyState>:<ul>{history.map(item=><li key={item.id}>
            <strong>{formatDateTime(item.created_at)}</strong> · {activityLabels[item.event_type]??item.event_type} · {item.actor_email??'System'}
            {item.details&&Object.keys(item.details).length>0&&<small>{JSON.stringify(item.details)}</small>}
          </li>)}</ul>}
        </div>
      </div>
    </Modal>}

    {reasonAction&&<Modal title={reasonAction==='delete'?'Dokument löschen':'Zur Überarbeitung zurückgeben'} onClose={()=>{setReasonAction(null);setReason('');}}>
      <p>{reasonAction==='delete'
        ?'Das Dokument wird aus der aktiven Übersicht entfernt. Die Audit-Historie bleibt erhalten.'
        :'Die Freigabe wird entzogen. Bitte nennen Sie den Grund für die Rückgabe.'}</p>
      <label>Begründung<textarea required rows={3} maxLength={2000} value={reason} onChange={event=>setReason(event.target.value)}/></label>
      <div className="dms-row-actions">
        <button type="button" className="ops-danger" disabled={!reason.trim()||busy} onClick={()=>void confirmAction()}>{reasonAction==='delete'?'Endgültig löschen':'Zurückgeben'}</button>
        <button type="button" className="ops-secondary" onClick={()=>{setReasonAction(null);setReason('');}}>Abbrechen</button>
      </div>
    </Modal>}

    {preview&&<Modal title={`Vorschau: ${preview.name}`} wide onClose={closePreview}>
      <div className="dms-preview-controls">
        <button type="button" className="ops-secondary" disabled={previewZoom<=50} onClick={()=>setPreviewZoom(value=>Math.max(50,value-25))}>Verkleinern</button>
        <span>{previewZoom} %</span>
        <button type="button" className="ops-secondary" disabled={previewZoom>=200} onClick={()=>setPreviewZoom(value=>Math.min(200,value+25))}>Vergrößern</button>
        <button type="button" className="ops-secondary" onClick={()=>setPreviewFullscreen(value=>!value)}>{previewFullscreen?'Vollbild beenden':'Vollbild'}</button>
      </div>
      <div className={`dms-preview-body${previewFullscreen?' fullscreen':''}`}>
        {preview.contentType==='application/pdf'
          ?<iframe className="dms-preview" src={preview.url} title="Dokumentvorschau" style={{width:`${previewZoom}%`}}/>
          :preview.contentType.startsWith('image/')
            ?<img className="dms-preview-image" src={preview.url} alt="Dokumentvorschau" style={{maxWidth:`${previewZoom}%`}}/>
            :preview.contentType==='text/plain'
              ?<pre className="dms-preview-text">{preview.text??''}</pre>
              :<p>Für diesen Dateityp ist keine direkte Vorschau verfügbar. Bitte nutzen Sie den Download.</p>}
      </div>
    </Modal>}
  </section>;
}

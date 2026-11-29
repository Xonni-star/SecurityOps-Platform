import {Router,type Request,type Response} from 'express';
import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import {query,withTransaction} from '../db/pool.js';
import {requireAuth,requireCsrf,requirePermission} from '../middleware/auth.js';
import {recordAudit} from '../services/audit.js';
import {
  changeDocumentState,customerDocumentPermission,dmsApprovalStatuses,dmsDeadlineFilters,
  dmsDocumentForAction,hasTenantOrSystem,loadDmsDocuments,siteAccess,updateDmsDocument,
} from './dms.js';
import {
  dmsEscalationLabels,dmsQualityLabels,dmsQualityStatuses,
  dmsReportKinds,dmsReportLabels,type DmsReportKind,dmsTaskSourceTypes,dmsTaskStatuses,classifyRetention,
} from '../services/dms-stage2.js';
import {classifyDocument} from '../services/dms-document-status.js';
import {controlCenterUser,sourceStillOpen} from '../services/operations-control-center.js';
import {csvCell,reportCsv,reportHeaders,type ReportingRow} from '../services/reporting-domain.js';
import {pdfReportLines} from '../services/pdf.js';
import {xlsxWorkbook} from '../services/xlsx.js';
import {canAccessResource,effectivePermissionScope,normalizePermissionGrants} from '../types/authorization.js';

const uuid=z.string().uuid();
const date=z.string().date();
const pagination={page:z.coerce.number().int().min(1).default(1),page_size:z.coerce.number().int().min(1).max(100).default(25)};
const readScopes=['tenant','site','system'] as const;
const writeScopes=['tenant','site'] as const;
const retentionStatuses=['all','aktiv','archiviert','gesperrt','abgelaufen','loeschvorschlag'] as const;

export const dmsStage2Router=Router();
dmsStage2Router.use((req,res,next)=>/^\/dms/.test(req.path)
  ?requireAuth(req,res,()=>['POST','PATCH','PUT','DELETE'].includes(req.method)?requireCsrf(req,res,next):next())
  :next());

function fail(message:string,status=400,expose=true):never{throw Object.assign(new Error(message),{status,expose});}
function pageResult<T>(rows:T[],total:number,page:number,pageSize:number){
  return {rows,total,page,pages:Math.max(1,Math.ceil(total/pageSize)),page_size:pageSize};
}
function sendPage(res:Response,body:{total:number;page:number;pages:number;page_size:number}){
  res.setHeader('X-Total-Count',String(body.total));
  res.setHeader('X-Page-Count',String(body.pages));
  return res.json(body);
}
function tenant(req:{user?:{tenantId:string}}){return req.user!.tenantId;}
function actor(req:{user?:{id:string}}){return req.user!.id;}
function documentIdParam(req:{params:Record<string,string|string[]>}){
  const parsed=uuid.safeParse(String(req.params.documentId));
  if(!parsed.success)fail('Ungültige Dokument-ID');
  return parsed.data;
}
function scopeFor(req:Request,permission:string){
  return effectivePermissionScope(normalizePermissionGrants(req.user!.permissionGrants,req.user!.permissions),permission,
    {role:req.user!.role,isSystemAdmin:req.user!.isSystemAdmin===true});
}
function authorizedDocumentClauses(req:Request,alias='d'){
  const clauses:[string]=[`${alias}.tenant_id=$1`];
  const values:unknown[]=[tenant(req)];
  const scope=scopeFor(req,'dms:read');
  if(scope==='site'){
    values.push(req.user!.siteIds??[]);
    clauses.push(`${alias}.site_id=ANY($${values.length}::uuid[])`);
  }
  if(!customerDocumentPermission(req,'customer_documents:read'))clauses.push(`${alias}.customer_id IS NULL`);
  return {clauses:clauses as string[],values};
}
async function hasPolicyHold(req:Request,document:Record<string,unknown>):Promise<boolean>{
  // Nicht LIMIT 1: eine neuere typspezifische Richtlinie ohne Sperre darf eine
  // ältere allgemeine Richtlinie mit Sperre nicht verdecken.
  const row=(await query(`SELECT bool_or(p.legal_hold) legal_hold,bool_or(p.deletion_hold) deletion_hold
    FROM dms_retention_policies p
    WHERE p.tenant_id=$1 AND p.enabled=true AND (p.document_type=$2 OR p.document_type IS NULL)`,
    [tenant(req),document.document_type??null])).rows[0] as {legal_hold?:boolean;deletion_hold?:boolean}|undefined;
  return row?.legal_hold===true||row?.deletion_hold===true;
}
function canAccessSite(req:Request,siteId:string|null|undefined){
  const scope=scopeFor(req,'dms:write');
  const user=req.user!;
  if(!scope||!canAccessResource({userId:user.id,tenantId:user.tenantId,role:user.role,
    isSystemAdmin:user.isSystemAdmin===true,siteIds:user.siteIds??[],
    grants:normalizePermissionGrants(user.permissionGrants,user.permissions)},scope,
    {tenantId:user.tenantId,siteId:siteId??null}))fail('Kein Zugriff auf dieses Objekt',403);
}
async function ensureEmployeesAssigned(req:Request,ids:string[],siteId:string|null){
  const unique=[...new Set(ids)];
  if(!unique.length)return;
  const assigned=(await query<{employee_id:string}>(`SELECT DISTINCT employee_id FROM employee_object_assignments
    WHERE tenant_id=$1 AND employee_id=ANY($2::uuid[]) AND site_id=$3`,[tenant(req),unique,siteId])).rows;
  if(assigned.length!==unique.length)fail('Mitarbeiter nicht am Zielobjekt zugeordnet',400);
}
function ensureTenantWrite(req:Request,permission='dms:write'){
  if(!hasTenantOrSystem(req,permission))fail('Unzureichende Berechtigungen',403);
}

// ---------------------------------------------------------------------------
// Fristen
// ---------------------------------------------------------------------------
dmsStage2Router.get('/dms/deadlines/query',requirePermission('dms:read',{allowedScopes:[...readScopes]}),async(req,res,next)=>{
  try{
    const input=z.object({...pagination,deadline:z.enum(['today','within_7d','within_30d','within_60d','overdue','expired','not_yet_valid','unlimited','no_validity','review_pending','no_responsible']).optional(),
      document_id:uuid.optional()}).strict().parse(req.query);
    const result=await loadDmsDocuments(req,{...input},{paginate:true,aggregates:true});
    const rows=result.rows.map(row=>({
      id:row.id,title:row.title,document_number:row.document_number??null,
      valid_until:row.valid_until??null,review_on:row.review_on??null,next_review_on:row.next_review_on??null,
      responsible_employee_id:row.responsible_employee_id??null,responsible_employee_name:row.responsible_employee_name??null,
      deputy_employee_id:row.deputy_employee_id??null,deputy_employee_name:row.deputy_employee_name??null,
      escalation_status:row.escalation_status??'none',escalation_label:dmsEscalationLabels[(row.escalation_status??'none') as keyof typeof dmsEscalationLabels]??'Keine Eskalation',
      next_action:row.next_action??null,days_until_expiry:row.days_until_expiry??null,
      computed_status:row.computed_status,status_label:row.status_label,
    }));
    res.json({...pageResult(rows,result.total,result.page,result.page_size),stats:result.stats});
  }catch(error){next(error);}
});

dmsStage2Router.get('/dms/deadlines/history',requirePermission('dms:read',{allowedScopes:[...readScopes]}),async(req,res,next)=>{
  try{
    const input=z.object({...pagination,document_id:uuid}).strict().parse(req.query);
    await dmsDocumentForAction(req,input.document_id,'dms:read');
    const total=(await query<{total:number}>('SELECT count(*)::integer total FROM dms_deadline_history WHERE tenant_id=$1 AND document_id=$2',
      [tenant(req),input.document_id])).rows[0]?.total??0;
    const rows=(await query(`SELECT h.id,h.document_id,h.field,h.old_due_date,h.new_due_date,h.reason,
      h.processing_status,h.next_action,h.created_at,u.email actor_email
      FROM dms_deadline_history h LEFT JOIN users u ON u.tenant_id=h.tenant_id AND u.id=h.actor_user_id
      WHERE h.tenant_id=$1 AND h.document_id=$2 ORDER BY h.created_at DESC,h.id DESC LIMIT $3 OFFSET $4`,
      [tenant(req),input.document_id,input.page_size,(input.page-1)*input.page_size])).rows;
    sendPage(res,pageResult(rows,total,input.page,input.page_size));
  }catch(error){next(error);}
});

const deadlinePatchSchema=z.object({
  valid_until:date.nullable().optional(),review_on:date.nullable().optional(),next_review_on:date.nullable().optional(),
  next_action:z.string().trim().min(1).max(1000).nullable().optional(),deputy_employee_id:uuid.nullable().optional(),
  reason:z.string().trim().min(1).max(1000),processing_status:z.enum(['open','in_progress','done']).optional(),
}).strict().refine(value=>Object.keys(value).some(key=>!['reason','processing_status'].includes(key)),{message:'Keine Fristenänderung angegeben'});

dmsStage2Router.patch('/dms/documents/:documentId/deadline',requireCsrf,requirePermission('dms:write',{allowedScopes:[...writeScopes]}),async(req,res,next)=>{
  try{
    documentIdParam(req);
    const body=deadlinePatchSchema.parse(req.body);
    const {processing_status,...patch}=body;
    // Die komplette Fachlogik liegt im Basis-PATCH; Stufe 2 ergänzt nur die
    // Pflichtbegründung und den Bearbeitungsstatus der Fristenhistorie.
    res.json(await updateDmsDocument(req,patch,{
      auditEvent:'dms.deadline.changed',
      deadlineProcessingStatus:processing_status??'open',
      requireReason:true,
      auditDetails:{reason:body.reason,processing_status:processing_status??'open'},
    }));
  }catch(error){if(error instanceof z.ZodError)return res.status(400).json({error:'Ungültige Fristenänderung'});next(error);}
});

// ---------------------------------------------------------------------------
// DMS-Aufgaben auf operations_measures
// ---------------------------------------------------------------------------
const taskQuerySchema=z.object({...pagination,
  status:z.enum(dmsTaskStatuses).optional(),document_id:uuid.optional(),
  assigned:unionUuidOrMe().optional(),source_type:z.enum(dmsTaskSourceTypes).optional(),
}).strict();
function unionUuidOrMe(){return z.union([uuid,z.literal('me')]);}

dmsStage2Router.get('/dms/tasks/query',requirePermission('dms:read',{allowedScopes:[...readScopes]}),async(req,res,next)=>{
  try{
    const input=taskQuerySchema.parse(req.query);
    if(input.document_id)await dmsDocumentForAction(req,input.document_id,'dms:read');
    const {clauses:documentClauses,values}=authorizedDocumentClauses(req,'d');
    const where=['m.tenant_id=$1'];
    // Dokumentverknüpfte Aufgaben erben die Dokumentberechtigung. ohne eigene
    // Dokumentzuordnung bleibt die Standortprüfung an der Aufgabe selbst.
    for(const clause of documentClauses){
      // Verwaiste Aufgaben (FK ON DELETE SET NULL) bleiben sichtbar, solange
      // nicht ausdrücklich nach einem Dokument gefiltert wird. Die Standort-
      // einschränkung der Aufgabe selbst bleibt davon unberührt.
      const mayBeUnlinked=!input.document_id&&(clause.startsWith('d.tenant_id=')||clause.startsWith('d.site_id=ANY('));
      where.push(mayBeUnlinked?`(${clause} OR d.id IS NULL)`:clause);
    }
    if(scopeFor(req,'dms:read')==='site'){
      values.push(req.user!.siteIds??[]);
      where.push(`m.site_id=ANY($${values.length}::uuid[])`);
    }
    if(input.status){values.push(input.status);where.push(`m.status=$${values.length}`);}
    if(input.document_id){values.push(input.document_id);where.push(`m.document_id=$${values.length}`);}
    if(input.source_type){values.push(input.source_type);where.push(`m.source_type=$${values.length}`);}
    if(input.assigned){
      let employeeId:string|null=null;
      if(input.assigned==='me'){
        employeeId=(await query<{id:string}>('SELECT id FROM employees WHERE tenant_id=$1 AND user_id=$2',[tenant(req),actor(req)])).rows[0]?.id??null;
      }else employeeId=input.assigned;
      if(!employeeId)return sendPage(res,pageResult([],0,input.page,input.page_size));
      values.push(employeeId);where.push(`m.assigned_employee_id=$${values.length}`);
    }
    const from=`FROM operations_measures m
      LEFT JOIN dms_documents d ON d.tenant_id=m.tenant_id AND d.id=m.document_id
      LEFT JOIN sites s ON s.tenant_id=m.tenant_id AND s.id=m.site_id
      LEFT JOIN employees e ON e.tenant_id=m.tenant_id AND e.id=m.assigned_employee_id`;
    const total=(await query<{total:number}>(`SELECT count(*)::integer total ${from} WHERE ${where.join(' AND ')}`,values)).rows[0]?.total??0;
    values.push(input.page_size,(input.page-1)*input.page_size);
    const rows=(await query(`SELECT m.*,d.title document_title,s.name site_name,e.name assigned_employee_name,
      COALESCE((SELECT json_agg(emp.name ORDER BY emp.name) FROM unnest(m.affected_employee_ids) aid
        JOIN employees emp ON emp.tenant_id=m.tenant_id AND emp.id=aid),'[]'::json) affected_employee_names
      ${from} WHERE ${where.join(' AND ')}
      ORDER BY CASE m.status WHEN 'open' THEN 1 WHEN 'in_progress' THEN 2 WHEN 'waiting_document' THEN 3
        WHEN 'waiting_approval' THEN 4 ELSE 5 END,m.due_at NULLS LAST,m.created_at DESC
      LIMIT $${values.length-1} OFFSET $${values.length}`,values)).rows;
    sendPage(res,pageResult(rows,total,input.page,input.page_size));
  }catch(error){next(error);}
});

const taskCreateSchema=z.object({
  title:z.string().trim().min(1).max(240),description:z.string().trim().max(5000).optional(),
  document_id:uuid,source_type:z.enum(dmsTaskSourceTypes).default('document'),
  due_at:z.coerce.date().optional(),priority:z.enum(['critical','high','medium','low']).default('medium'),
  assigned_employee_id:uuid.optional(),affected_employee_ids:z.array(uuid).max(100).optional(),
  client_mutation_id:uuid.optional(),
}).strict();

type TaskCreateBody=z.infer<typeof taskCreateSchema>;
function taskFingerprint(body:TaskCreateBody,actorId:string){
  // Nur fachlich relevante Felder: gleiche Wiederholung => gleicher Schlüssel,
  // abweichender Titel/Frist/Priorität/Zuordnung => neue Aufgabe.
  const payload=JSON.stringify([
    body.document_id,body.source_type,actorId,body.title,body.description??null,
    body.due_at?.toISOString()??null,body.priority,body.assigned_employee_id??null,
    [...(body.affected_employee_ids??[])].sort(),
  ]);
  return createHash('sha256').update(payload).digest('hex').slice(0,24);
}
function taskMutationPrefix(body:TaskCreateBody,actorId:string){
  return `dms-task:${body.document_id}:${body.source_type}:${actorId}:${body.client_mutation_id}:`;
}
function taskSourceKey(body:TaskCreateBody,actorId:string,fingerprint:string){
  const mutation=body.client_mutation_id?`:${body.client_mutation_id}`:'';
  return `dms-task:${body.document_id}:${body.source_type}:${actorId}${mutation}:${fingerprint}`;
}

dmsStage2Router.post('/dms/tasks',requireCsrf,requirePermission('dms:write',{allowedScopes:[...writeScopes]}),async(req,res,next)=>{
  try{
    const body=taskCreateSchema.parse(req.body);
    const document=await dmsDocumentForAction(req,body.document_id,'dms:write');
    canAccessSite(req,document.site_id??null);
    if(body.assigned_employee_id||body.affected_employee_ids?.length){
      const ids=[...(body.assigned_employee_id?[body.assigned_employee_id]:[]),...(body.affected_employee_ids??[])];
      const found=(await query<{id:string}>('SELECT id FROM employees WHERE tenant_id=$1 AND id=ANY($2::uuid[])',[tenant(req),ids])).rows;
      if(found.length!==new Set(ids).size)fail('Mitarbeiter nicht gefunden',400);
      await ensureEmployeesAssigned(req,ids,document.site_id??null);
    }
    const fingerprint=taskFingerprint(body,actor(req));
    const sourceKey=taskSourceKey(body,actor(req),fingerprint);
    if(body.client_mutation_id){
      const byMutation=(await query<{source_key:string}>(
        'SELECT source_key FROM operations_measures WHERE tenant_id=$1 AND source_key LIKE $2',
        [tenant(req),`${taskMutationPrefix(body,actor(req))}%`])).rows[0];
      if(byMutation&&String(byMutation.source_key??'').split(':').at(-1)!==fingerprint)
        fail('Die client_mutation_id wurde mit abweichenden Aufgabendaten verwendet',409);
    }
    const existing=(await query('SELECT * FROM operations_measures WHERE tenant_id=$1 AND source_key=$2',[tenant(req),sourceKey])).rows[0];
    if(existing)return res.status(200).json(existing);
    const row=await withTransaction(async tx=>{
      const created=(await tx.query(`INSERT INTO operations_measures
        (id,tenant_id,title,description,module,priority,status,assigned_employee_id,site_id,due_at,source_type,source_id,source_key,document_id,affected_employee_ids,created_by,updated_by)
        VALUES($1,$2,$3,$4,'dokument',$5,'open',$6,$7,$8,$9,$10,$11,$12,$13,$14,$14)
        ON CONFLICT (tenant_id,source_key) WHERE source_key IS NOT NULL DO NOTHING RETURNING *`,
        [randomUUID(),tenant(req),body.title,body.description??null,body.priority,body.assigned_employee_id??null,
          document.site_id??null,body.due_at?.toISOString()??null,body.source_type,body.document_id,sourceKey,
          body.document_id,body.affected_employee_ids??null,actor(req)])).rows[0];
      if(!created){
        const concurrent=(await tx.query('SELECT * FROM operations_measures WHERE tenant_id=$1 AND source_key=$2',[tenant(req),sourceKey])).rows[0];
        if(!concurrent)fail('Aufgabe konnte nicht angelegt werden',409);
        return {row:concurrent,replayed:true};
      }
      await tx.query(`INSERT INTO operations_measure_history(tenant_id,measure_id,event_type,to_status,actor_user_id,comment)
        VALUES($1,$2,'created','open',$3,$4)`,[tenant(req),created.id,actor(req),body.description??null]);
      await recordAudit(tenant(req),actor(req),'dms.task.created','operations_measure',created.id,
        {document_id:body.document_id,source_type:body.source_type,source_key:sourceKey,
          fingerprint,client_mutation_id:body.client_mutation_id??null},tx);
      return {row:created,replayed:false};
    });
    if(row.replayed)return res.status(200).json(row.row);
    res.status(201).json(row.row);
  }catch(error){if(error instanceof z.ZodError)return res.status(400).json({error:'Ungültige Aufgabe'});next(error);}
});

const taskPatchSchema=z.object({
  status:z.enum(dmsTaskStatuses).optional(),title:z.string().trim().min(1).max(240).optional(),
  description:z.string().trim().max(5000).nullable().optional(),due_at:z.coerce.date().nullable().optional(),
  priority:z.enum(['critical','high','medium','low']).optional(),assigned_employee_id:uuid.nullable().optional(),
  affected_employee_ids:z.array(uuid).max(100).nullable().optional(),
  completion_comment:z.string().trim().min(1).max(2000).nullable().optional(),
}).strict().refine(value=>Object.keys(value).length>0,{message:'Keine Änderung angegeben'});

// DMS-Aufgaben verweisen unabhängig vom Auslöser immer auf eine Akte. Ohne
// Normalisierung fielen quality/deadline/... auf sourceStillOpen(default:false)
// und ließen einen Abschluss trotz offener Akte zu.
const documentBackedTaskSources=new Set(['document','deadline','qualification','approval','missing_document','quality']);
function taskSourceCheck(row:Record<string,unknown>){
  const sourceId=row.source_id==null?null:String(row.source_id);
  if(!sourceId)return null;
  const sourceType=String(row.source_type??'');
  if(sourceType==='nfc')return {sourceType:'nfc_device',sourceId};
  if(documentBackedTaskSources.has(sourceType))return {sourceType:'document',sourceId};
  return null;
}
async function taskSourceStillOpen(row:Record<string,unknown>,req:Request){
  const check=taskSourceCheck(row);
  return check?sourceStillOpen(controlCenterUser(req),check.sourceType,check.sourceId):false;
}

dmsStage2Router.patch('/dms/tasks/:id',requireCsrf,requirePermission('dms:write',{allowedScopes:[...writeScopes]}),async(req,res,next)=>{
  try{
    const measureId=uuid.parse(String(req.params.id));
    const body=taskPatchSchema.parse(req.body);
    const current=(await query('SELECT * FROM operations_measures WHERE tenant_id=$1 AND id=$2',[tenant(req),measureId])).rows[0];
    if(!current)fail('Aufgabe nicht gefunden',404);
    if(current.document_id)await dmsDocumentForAction(req,String(current.document_id),'dms:write');
    canAccessSite(req,current.site_id??null);
    if(body.status==='done'&&current.status!=='done'){
      if(!body.completion_comment||!String(body.completion_comment).trim())fail('Abschlusskommentar ist erforderlich');
      if(await taskSourceStillOpen(current,req))fail('Die Ursache der Aufgabe besteht weiterhin',409);
    }
    if(body.assigned_employee_id||body.affected_employee_ids?.length){
      const ids=[...(body.assigned_employee_id?[body.assigned_employee_id]:[]),...(body.affected_employee_ids??[])];
      const found=(await query<{id:string}>('SELECT id FROM employees WHERE tenant_id=$1 AND id=ANY($2::uuid[])',[tenant(req),ids])).rows;
      if(found.length!==new Set(ids).size)fail('Mitarbeiter nicht gefunden',400);
      await ensureEmployeesAssigned(req,ids,current.site_id??null);
    }
    const columns:Record<string,string>={title:'title',description:'description',priority:'priority',status:'status',
      assigned_employee_id:'assigned_employee_id',affected_employee_ids:'affected_employee_ids',completion_comment:'completion_comment'};
    const entries=Object.entries(body).filter(([key])=>key in columns) as Array<[keyof typeof columns,unknown]>;
    const values:unknown[]=[];const assignments:string[]=[];
    for(const [key,value] of entries){values.push(value);assignments.push(`${columns[key]}=$${values.length}`);}
    if(body.due_at!==undefined){values.push(body.due_at?body.due_at.toISOString():null);assignments.push(`due_at=$${values.length}`);}
    if(!assignments.length)fail('Keine Änderung angegeben');
    values.push(new Date().toISOString());assignments.push(`updated_at=$${values.length}`);
    values.push(actor(req));assignments.push(`updated_by=$${values.length}`);
    if(body.status){
      values.push(['done','cancelled'].includes(body.status)?new Date().toISOString():null);assignments.push(`completed_at=$${values.length}`);
    }
    const row=await withTransaction(async tx=>{
      // Abschluss und Quellenprüfung müssen gegen denselben gesperrten Datensatz
      // erfolgen; eine parallele Änderung der Ursache darf nicht untergehen.
      const locked=(await tx.query('SELECT * FROM operations_measures WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
        [tenant(req),measureId])).rows[0] as Record<string,unknown>|undefined;
      if(!locked)fail('Aufgabe nicht gefunden',404);
      if(body.status==='done'&&String(locked.status)!=='done'&&await taskSourceStillOpen(locked,req))
        fail('Die Ursache der Aufgabe besteht weiterhin',409);
      const fromStatus=String(locked.status??current.status);
      values.push(tenant(req),measureId);
      const updated=(await tx.query(`UPDATE operations_measures SET ${assignments.join(',')}
        WHERE tenant_id=$${values.length-1} AND id=$${values.length} RETURNING *`,values)).rows[0];
      await tx.query(`INSERT INTO operations_measure_history(tenant_id,measure_id,event_type,from_status,to_status,actor_user_id,comment)
        VALUES($1,$2,$3,$4,$5,$6,$7)`,[tenant(req),measureId,body.status?'status_changed':'updated',fromStatus,
          body.status??fromStatus,actor(req),body.completion_comment??null]);
      await recordAudit(tenant(req),actor(req),body.status?'dms.task.status':'dms.task.updated','operations_measure',measureId,
        {from_status:fromStatus,to_status:body.status??fromStatus,fields:Object.keys(body)},tx);
      return updated;
    });
    res.json(row);
  }catch(error){if(error instanceof z.ZodError)return res.status(400).json({error:'Ungültige Aufgabenänderung'});next(error);}
});

dmsStage2Router.get('/dms/tasks/:id/history',requirePermission('dms:read',{allowedScopes:[...readScopes]}),async(req,res,next)=>{
  try{
    const measureId=uuid.parse(String(req.params.id));
    const current=(await query('SELECT * FROM operations_measures WHERE tenant_id=$1 AND id=$2',[tenant(req),measureId])).rows[0];
    if(!current)fail('Aufgabe nicht gefunden',404);
    if(current.document_id)await dmsDocumentForAction(req,String(current.document_id),'dms:read');
    siteAccess(req,current.site_id??null,'dms:read');
    const rows=(await query(`SELECT h.*,u.email actor_email FROM operations_measure_history h
      LEFT JOIN users u ON u.tenant_id=h.tenant_id AND u.id=h.actor_user_id
      WHERE h.tenant_id=$1 AND h.measure_id=$2 ORDER BY h.created_at DESC LIMIT 200`,[tenant(req),measureId])).rows;
    res.json(rows);
  }catch(error){next(error);}
});

// ---------------------------------------------------------------------------
// Qualität
// ---------------------------------------------------------------------------
dmsStage2Router.get('/dms/quality/query',requirePermission('dms:read',{allowedScopes:[...readScopes]}),async(req,res,next)=>{
  try{
    const input=z.object({...pagination,quality:z.enum(dmsQualityStatuses).optional()}).strict().parse(req.query);
    const result=await loadDmsDocuments(req,{...input},{paginate:true,aggregates:true});
    const rows=result.rows.map(row=>({
      id:row.id,title:row.title,document_number:row.document_number??null,
      quality_status:row.quality_status,quality_label:dmsQualityLabels[row.quality_status as keyof typeof dmsQualityLabels],
      issue_summary:buildIssueSummary(row),approval_status:row.approval_status,scan_status:row.scan_status,
      computed_status:row.computed_status,status_label:row.status_label,
    }));
    res.json({...pageResult(rows,result.total,result.page,result.page_size),stats:result.stats});
  }catch(error){next(error);}
});
function buildIssueSummary(row:Record<string,unknown>){
  const issues:string[]=[];
  if(row.has_available_version!==true)issues.push('Keine geprüfte Fassung');
  if(row.approval_status!=='approved')issues.push('Nicht freigegeben');
  if(row.review_state==='overdue')issues.push('Prüfung überfällig');
  if(typeof row.days_until_expiry==='number'&&row.days_until_expiry<0)issues.push('Gültigkeit abgelaufen');
  if(row.responsible_employee_id==null)issues.push('Kein Verantwortlicher');
  if(row.next_action)issues.push('Nächste Maßnahme offen');
  return issues.join(' · ')||'Keine Auffälligkeit';
}

// ---------------------------------------------------------------------------
// Berichtszentrale
// ---------------------------------------------------------------------------
dmsStage2Router.get('/dms/reports/overview',requirePermission('dms:read',{allowedScopes:[...readScopes]}),async(req,res,next)=>{
  try{
    const result=await loadDmsDocuments(req,{}, {aggregates:true,ids:true});
    res.json({
      kinds:dmsReportKinds.map(kind=>({kind,label:dmsReportLabels[kind],description:reportDescription(kind)})),
      filter_options:result.filter_options,stats:result.stats,
      timezone:'Europe/Berlin',max_rows:5000,
    });
  }catch(error){next(error);}
});
function reportDescription(kind:DmsReportKind){
  return {
    inventory:' Vollständiger, filterbarer Dokumentenbestand inklusive Zuordnungen und Freigabestatus.',
    deadlines:'Gültigkeits- und Prüffristen mit Eskalationsstatus und nächster Maßnahme.',
    quality:'Regelbasierte Qualitätsbewertung ohne Ersatz von Freigabe oder Gültigkeit.',
    activity:'Auditierte DMS-Vorfälle der autorisierten Dokumente.',
  }[kind]??'';
}
const reportExportQuery=z.object({
  format:z.enum(['csv','xlsx','pdf']),from:date.optional(),to:date.optional(),
  site_id:uuid.optional(),customer_id:uuid.optional(),location_id:uuid.optional(),
  employee_id:uuid.optional(),responsible_employee_id:uuid.optional(),
  document_type:z.string().trim().max(160).optional(),
  approval_status:z.enum(dmsApprovalStatuses).optional(),
  deadline:z.enum(dmsDeadlineFilters).optional(),
  quality:z.enum(dmsQualityStatuses).optional(),
}).strict();
dmsStage2Router.get('/dms/reports/:kind/export',requirePermission('dms:read',{allowedScopes:[...readScopes]}),async(req,res,next)=>{
  try{
    const kind=z.enum(dmsReportKinds).parse(String(req.params.kind));
    const input=reportExportQuery.parse(req.query);
    const filters:Record<string,string>={};
    if(input.from)filters.created_from=input.from;
    if(input.to)filters.created_to=input.to;
    if(input.site_id)filters.site_id=input.site_id;
    if(input.customer_id)filters.customer_id=input.customer_id;
    if(input.location_id)filters.location_id=input.location_id;
    if(input.employee_id)filters.employee_id=input.employee_id;
    if(input.responsible_employee_id)filters.responsible_employee_id=input.responsible_employee_id;
    if(input.document_type)filters.document_type=input.document_type;
    if(input.approval_status)filters.approval_status=input.approval_status;
    if(input.deadline)filters.deadline=input.deadline;
    if(input.quality)filters.quality=input.quality;
    const result=await loadDmsDocuments(req,filters,{aggregates:true,ids:true,limit:5000,rows:true});
    const exportLimit=5000;
    let rows:ReportingRow[]=[];
    let auditRowCount=0;
    if(kind==='activity'){
      // loadDmsDocuments liefert die ID-Menge aus den Autorisierungsbedingungen
      // (baseWhere), nicht aus den gesetzten Filtern. Die gefilterte Dokumentseite
      // ist bereits geladen; ihre IDs begrenzen den Audit-Zugriff nachträglich.
      const filteredIds=new Set(result.rows.map(row=>String(row.id)));
      const ids=(result.ids.length?result.ids:[...filteredIds]).filter(id=>filteredIds.has(id));
      // Ein Extra-Row entscheidet über Kürzung; genau 5000 Zeilen sind vollständig.
      const auditRows=ids.length===0?[]:(await query(`SELECT a.id,a.event_type,a.created_at,a.details,a.entity_id,
        u.email actor_email FROM audit_events a LEFT JOIN users u ON u.tenant_id=a.tenant_id AND u.id=a.actor_user_id
        WHERE a.tenant_id=$1 AND a.event_type LIKE 'dms.%'
          AND (a.entity_id=ANY($2::uuid[]) OR a.details->>'document_id'=ANY($2::text[]))
        ORDER BY a.created_at DESC LIMIT $3`,[tenant(req),ids,exportLimit+1])).rows;
      auditRowCount=auditRows.length;
      rows=auditRows.slice(0,exportLimit).map(row=>({
        id:String(row.id),label:`${String(row.event_type)} · ${String(row.entity_id??'—')}`,
        status:String(row.event_type),occurred_at:String(row.created_at),
        site_id:null,customer_id:null,employee_id:null,site_name:null,customer_name:null,employee_name:null,
        details:{Akte:String(row.entity_id??'—'),Benutzer:String(row.actor_email??'System'),Details:JSON.stringify(row.details??{})},
        metric:null,metric_label:null,
      }));
    }else{
      rows=result.rows.slice(0,exportLimit).map(row=>reportRow(kind,row));
    }
    // Aktivitätszeilen sind Auditzeilen, keine Dokumente: 5001 Dokumente mit
    // einer einzigen Auditzeile sind kein gekürzter Bericht.
    const reportTotal=kind==='activity'?rows.length:result.total;
    const truncated=kind==='activity'?auditRowCount>exportLimit:reportTotal>rows.length;
    const createdAt=new Intl.DateTimeFormat('de-DE',{timeZone:'Europe/Berlin',dateStyle:'short',timeStyle:'short'}).format(new Date());
    const filterText=Object.entries(input).filter(([key,value])=>key!=='format'&&value!==undefined).map(([key,value])=>`${key}=${value}`).join(' | ')||'keine';
    const title=`${dmsReportLabels[kind]} · ${createdAt} (Europe/Berlin)`;
    res.setHeader('cache-control','no-store');
    res.setHeader('x-report-row-count',String(rows.length));
    res.setHeader('x-report-total',String(reportTotal));
    res.setHeader('x-report-truncated',String(truncated));
    res.setHeader('content-disposition',`attachment; filename="dms-${kind}-${new Date().toISOString().slice(0,10)}.${input.format}"`);
    let body:Buffer|string;
    if(input.format==='csv'){
      const csv=reportCsv(rows);
      body=`\uFEFF${csvCell(title)}\r\n${csvCell(`Aktive Filter: ${filterText}`)}\r\n${csv.slice(1)}`;
      res.setHeader('content-type','text/csv; charset=utf-8');
    }else if(input.format==='xlsx'){
      const table=[reportHeaders(rows),...rows.map(row=>[
        row.occurred_at,row.label,row.status,row.site_name??row.site_id??'',row.customer_name??row.customer_id??'',
        row.employee_name??row.employee_id??'',row.metric??'',row.metric_label??'',JSON.stringify(row.details),
      ])];
      body=xlsxWorkbook([[title],[`Aktive Filter: ${filterText}`],[`Datensätze: ${rows.length}${truncated?' (gekürzt)':''}`],[],...table]);
      res.setHeader('content-type','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    }else{
      body=await pdfReportLines([
        title,`Aktive Filter: ${filterText}`,`Datensätze: ${rows.length} von ${reportTotal}${truncated?' (gekürzt)':''}`,'',
        ...rows.slice(0,25).flatMap((row,index)=>[
          `${index+1}. ${row.label} — ${row.status}`,
          `   Objekt: ${row.site_name??'—'} | Kunde: ${row.customer_name??'—'} | Verantwortlich: ${row.employee_name??'—'}`,
          `   Zeitpunkt: ${row.occurred_at} | ${row.metric_label??''}: ${row.metric??'—'}`,
        ]),
        ...(rows.length>25?['Hinweis: Die PDF-Druckansicht zeigt 25 Datensätze. CSV/XLSX enthält alle verfügbaren Zeilen.']:[]),
      ]);
      res.setHeader('content-type','application/pdf');
    }
    await recordAudit(tenant(req),actor(req),'dms.report.exported','dms_document',rows[0]?.id??null,
      {kind,format:input.format,count:rows.length,total:reportTotal,truncated,filters:input,document_ids:rows.map(row=>row.id)});
    res.send(body);
  }catch(error){if(error instanceof z.ZodError)return res.status(400).json({error:'Ungültiger Berichtsexport'});next(error);}
});
function reportRow(kind:'inventory'|'deadlines'|'quality'|'activity',row:Record<string,unknown>):ReportingRow{
  const version=(row.current_version??null) as Record<string,unknown>|null;
  const details:Record<string,unknown>={
    Dokumentart:row.document_type??'—',Dokumentnummer:row.document_number??'—',
    Freigabe:row.approval_status??'—',Status:row.status_label??'—',
    GueltigBis:row.valid_until??'—',Pruefung:row.review_state??'—',
  };
  if(kind==='deadlines'){
    details.Eskalation=row.escalation_status??'none';details.NaechsteAktion=row.next_action??'—';
    details.Verantwortlich=row.responsible_employee_name??'—';details.Stellvertreter=row.deputy_employee_name??'—';
  }
  if(kind==='quality'){
    details.Qualitaet=dmsQualityLabels[row.quality_status as keyof typeof dmsQualityLabels]??'—';
    details.Befund=buildIssueSummary(row);details.Scanstatus=row.scan_status??'—';
  }
  if(kind==='inventory')details.Datei=version?.original_filename??'—';
  return {
    id:String(row.id),label:`${String(row.title)}${row.document_number?` (${String(row.document_number)})`:''}`,
    status:`${String(row.status_label??'')} · ${String(row.approval_status??'')}`.trim(),
    occurred_at:String(row.created_at??new Date().toISOString()),site_id:(row.site_id as string|null)??null,
    customer_id:(row.customer_id as string|null)??null,employee_id:(row.responsible_employee_id as string|null)??null,
    site_name:(row.site_name as string|null)??null,customer_name:(row.customer_name as string|null)??null,
    employee_name:(row.responsible_employee_name as string|null)??null,
    details,metric:kind==='deadlines'&&typeof row.days_until_expiry==='number'?row.days_until_expiry:null,
    metric_label:kind==='deadlines'?'Tage bis Ablauf':'',
  };
}

// ---------------------------------------------------------------------------
// Archiv, Aufbewahrung und Löschvorschläge
// ---------------------------------------------------------------------------
// Filter und Anzeige dürfen nicht auseinanderlaufen: dieselbe Frist wird in
// WHERE und im SELECT verwendet, sonst listet "abgelaufen" aktive Akten.
const retentionStartSql=`CASE p.start_basis WHEN 'valid_until' THEN d.valid_until::timestamptz WHEN 'review_on' THEN d.review_on::timestamptz
  ELSE COALESCE(latest.created_at,d.created_at) END`;
const retentionDeadlineSql=`(${retentionStartSql} + make_interval(days => p.retention_days))`;

dmsStage2Router.get('/dms/archive/query',requirePermission('dms:read',{allowedScopes:[...readScopes]}),async(req,res,next)=>{
  try{
    const input=z.object({...pagination,status:z.enum(retentionStatuses).default('all')}).strict().parse(req.query);
    const {clauses,values}=authorizedDocumentClauses(req,'d');
    clauses.push("d.document_status='active'");
    if(input.status==='archiviert')clauses.push("d.approval_status='archived'");
    if(input.status==='aktiv')clauses.push("d.approval_status<>'archived'");
    if(input.status==='gesperrt')clauses.push('(d.legal_hold OR d.deletion_hold OR policy_holds.legal_hold OR policy_holds.deletion_hold)');
    if(input.status==='abgelaufen')clauses.push(`${retentionDeadlineSql}<=now()`);
    if(input.status==='loeschvorschlag')clauses.push(`EXISTS (SELECT 1 FROM dms_deletion_requests dr
      WHERE dr.tenant_id=d.tenant_id AND dr.document_id=d.id AND dr.status='proposed')`);
    const from=`FROM dms_documents d
      LEFT JOIN LATERAL (SELECT v.retention_until,v.created_at,v.lifecycle_state FROM dms_versions v
        WHERE v.tenant_id=d.tenant_id AND v.document_id=d.id AND v.lifecycle_state='available'
        ORDER BY v.version_no DESC LIMIT 1) latest ON TRUE
      LEFT JOIN LATERAL (SELECT p.* FROM dms_retention_policies p
        WHERE p.tenant_id=d.tenant_id AND p.enabled=true
          AND (p.document_type=d.document_type OR p.document_type IS NULL)
        ORDER BY p.document_type NULLS LAST,p.updated_at DESC LIMIT 1) p ON TRUE
      LEFT JOIN LATERAL (SELECT bool_or(p.legal_hold) legal_hold,bool_or(p.deletion_hold) deletion_hold
        FROM dms_retention_policies p
        WHERE p.tenant_id=d.tenant_id AND p.enabled=true
          AND (p.document_type=d.document_type OR p.document_type IS NULL)) policy_holds ON TRUE
      LEFT JOIN employees resp ON resp.tenant_id=d.tenant_id AND resp.id=d.responsible_employee_id`;
    values.push(input.page_size,(input.page-1)*input.page_size);
    const rows=(await query(`SELECT d.*,p.name policy_name,policy_holds.legal_hold policy_legal_hold,policy_holds.deletion_hold policy_deletion_hold,
      p.retention_days,p.start_basis,latest.retention_until,latest.lifecycle_state latest_lifecycle_state,
      resp.name responsible_employee_name,
      ${retentionStartSql} retention_start,
      ${retentionDeadlineSql} retention_planned_end,
      EXISTS (SELECT 1 FROM dms_deletion_requests dr WHERE dr.tenant_id=d.tenant_id
        AND dr.document_id=d.id AND dr.status='proposed') deletion_proposed,
      count(*) OVER()::integer total
      ${from} WHERE ${clauses.join(' AND ')}
      ORDER BY d.archived_at DESC NULLS LAST,d.created_at DESC,d.id DESC
      LIMIT $${values.length-1} OFFSET $${values.length}`,values)).rows;
    const total=rows[0]?Number(rows[0].total??0):0;
    const mapped=rows.map(row=>{
      // Die Fassungslage stammt aus der autorisierten Latest-Version, nicht aus
      // einem Scan-Feld der Akte; sonst werden fehlende Fassungen als gültig gemeldet.
      const versions=row.latest_lifecycle_state?[{lifecycle_state:String(row.latest_lifecycle_state)}]:[];
      const classification=classifyDocument({...row,versions});
      const retention=classifyRetention({...row,
        legal_hold:row.legal_hold===true||row.policy_legal_hold===true,
        deletion_hold:row.deletion_hold===true||row.policy_deletion_hold===true,
        deletion_proposed:row.deletion_proposed===true,
        retention_until:row.retention_planned_end??row.retention_until,
        created_at:row.retention_start??row.created_at,
        policy_name:row.policy_name??null,
      });
      return {
        id:row.id,title:row.title,document_number:row.document_number??null,
        approval_status:row.approval_status,document_status:classification.computed_status,
        retention_status:retention.status,retention_start:retention.start,retention_planned_end:retention.planned_end,
        policy_name:retention.policy,legal_hold:retention.legal_hold,deletion_hold:retention.deletion_hold,
        responsible_employee_name:row.responsible_employee_name??null,archived_at:row.archived_at??null,
      };
    });
    sendPage(res,pageResult(mapped,total,input.page,input.page_size));
  }catch(error){if(error instanceof z.ZodError)return res.status(400).json({error:'Ungültiger Archivfilter'});next(error);}
});

const policySchema=z.object({
  name:z.string().trim().min(1).max(160),retention_days:z.number().int().min(1).max(36500),
  document_type:z.string().trim().max(160).nullable().optional(),
  start_basis:z.enum(['version_created','valid_until','review_on']).default('version_created'),
  legal_hold:z.boolean().default(false),deletion_hold:z.boolean().default(false),
  responsible_employee_id:uuid.nullable().optional(),enabled:z.boolean().default(true),
}).strict();
dmsStage2Router.get('/dms/retention/policies',requirePermission('dms:read',{allowedScopes:['tenant','system']}),async(req,res,next)=>{
  try{
    const rows=(await query(`SELECT p.*,e.name responsible_employee_name FROM dms_retention_policies p
      LEFT JOIN employees e ON e.tenant_id=p.tenant_id AND e.id=p.responsible_employee_id
      WHERE p.tenant_id=$1 ORDER BY p.name,p.document_type NULLS LAST`,[tenant(req)])).rows;
    res.json({rows});
  }catch(error){next(error);}
});
dmsStage2Router.put('/dms/retention/policies',requireCsrf,requirePermission('dms:write',{allowedScopes:['tenant','system']}),async(req,res,next)=>{
  try{
    const body=policySchema.parse(req.body);
    ensureTenantWrite(req);
    if(body.responsible_employee_id&&!(await query('SELECT id FROM employees WHERE tenant_id=$1 AND id=$2',[tenant(req),body.responsible_employee_id])).rows[0])fail('Verantwortlicher Mitarbeiter nicht gefunden',400);
    const row=(await query(`INSERT INTO dms_retention_policies
      (id,tenant_id,name,retention_days,applies_to,enabled,created_by,updated_at,document_type,start_basis,legal_hold,deletion_hold,responsible_employee_id)
      VALUES($1,$2,$3,$4,'dms',$5,$6,now(),$7,$8,$9,$10,$11)
      ON CONFLICT(tenant_id,name) DO UPDATE SET retention_days=EXCLUDED.retention_days,enabled=EXCLUDED.enabled,
        updated_at=now(),document_type=EXCLUDED.document_type,start_basis=EXCLUDED.start_basis,
        legal_hold=EXCLUDED.legal_hold,deletion_hold=EXCLUDED.deletion_hold,
        responsible_employee_id=EXCLUDED.responsible_employee_id RETURNING *`,
      [randomUUID(),tenant(req),body.name,body.retention_days,body.enabled,actor(req),body.document_type??null,
        body.start_basis,body.legal_hold,body.deletion_hold,body.responsible_employee_id??null])).rows[0];
    await recordAudit(tenant(req),actor(req),'dms.retention.policy_saved','dms_retention_policy',row.id,
      {name:body.name,retention_days:body.retention_days,legal_hold:body.legal_hold,deletion_hold:body.deletion_hold});
    res.json(row);
  }catch(error){if(error instanceof z.ZodError)return res.status(400).json({error:'Ungültige Aufbewahrungsrichtlinie'});next(error);}
});

dmsStage2Router.post('/dms/deletion-requests',requireCsrf,requirePermission('dms:write',{allowedScopes:[...writeScopes]}),async(req,res,next)=>{
  try{
    const body=z.object({document_id:uuid,version_id:uuid.optional(),reason:z.string().trim().min(1).max(1000)}).strict().parse(req.body);
    const document=await dmsDocumentForAction(req,body.document_id,'dms:write');
    if(document.legal_hold===true||document.deletion_hold===true||await hasPolicyHold(req,document))fail('Für dieses Dokument besteht eine Rechtssperre',409);
    if(body.version_id&&!(await query('SELECT id FROM dms_versions WHERE tenant_id=$1 AND id=$2 AND document_id=$3',[tenant(req),body.version_id,body.document_id])).rows[0])fail('Version nicht gefunden',400);
    const result=await withTransaction(async tx=>{
      const created=(await tx.query(`INSERT INTO dms_deletion_requests(tenant_id,document_id,version_id,reason,requested_by,legal_hold)
        VALUES($1,$2,$3,$4,$5,false) ON CONFLICT DO NOTHING RETURNING *`,
        [tenant(req),body.document_id,body.version_id??null,body.reason,actor(req)])).rows[0];
      if(!created){
        const existing=(await tx.query(`SELECT * FROM dms_deletion_requests
          WHERE tenant_id=$1 AND document_id=$2
            AND ((version_id IS NULL AND $3::uuid IS NULL) OR version_id=$3::uuid)
          ORDER BY created_at DESC,id DESC LIMIT 1`,
        [tenant(req),body.document_id,body.version_id??null])).rows[0];
        if(!existing)fail('Löschvorschlag konnte nicht angelegt werden',409);
        return {row:existing,replayed:true};
      }
      await recordAudit(tenant(req),actor(req),'dms.deletion.proposed','dms_document',body.document_id,
        {request_id:created.id,version_id:body.version_id??null,reason:body.reason},tx);
      return {row:created,replayed:false};
    });
    if(result.replayed)return res.status(200).json(result.row);
    res.status(201).json(result.row);
  }catch(error){if(error instanceof z.ZodError)return res.status(400).json({error:'Ungültiger Löschvorschlag'});next(error);}
});
dmsStage2Router.post('/dms/deletion-requests/:id/decision',requireCsrf,requirePermission('dms:delete',{allowedScopes:['tenant','system']}),async(req,res,next)=>{
  try{
    const requestId=uuid.parse(String(req.params.id));
    const body=z.object({decision:z.enum(['approved','rejected']),reason:z.string().trim().max(1000).optional()}).strict().parse(req.body);
    ensureTenantWrite(req,'dms:delete');
    const current=(await query('SELECT * FROM dms_deletion_requests WHERE tenant_id=$1 AND id=$2',[tenant(req),requestId])).rows[0];
    if(!current)fail('Löschvorschlag nicht gefunden',404);
    if(current.status!=='proposed')fail('Löschvorschlag wurde bereits entschieden',409);
    const document=(await query('SELECT * FROM dms_documents WHERE tenant_id=$1 AND id=$2',[tenant(req),current.document_id])).rows[0];
    if(document&&(document.legal_hold===true||document.deletion_hold===true||await hasPolicyHold(req,document)))fail('Für dieses Dokument besteht eine Rechtssperre',409);
    const row=(await withTransaction(async tx=>{
      // Sperre und Dokumentzustand werden im selben Transaktionskontext erneut
      // geprüft; eine zwischenzeitliche Rechtssperre darf keine Freigabe erlauben.
      const locked=(await tx.query('SELECT * FROM dms_documents WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
        [tenant(req),String(current.document_id)])).rows[0] as Record<string,unknown>|undefined;
      const holds=locked?(await tx.query(`SELECT bool_or(p.legal_hold) legal_hold,bool_or(p.deletion_hold) deletion_hold
        FROM dms_retention_policies p
        WHERE p.tenant_id=$1 AND p.enabled=true AND (p.document_type=$2 OR p.document_type IS NULL)`,
        [tenant(req),locked.document_type??null])).rows[0] as {legal_hold?:boolean;deletion_hold?:boolean}|undefined:undefined;
      if(locked&&(locked.legal_hold===true||locked.deletion_hold===true
        ||holds?.legal_hold===true||holds?.deletion_hold===true))fail('Für dieses Dokument besteht eine Rechtssperre',409);
      const updated=(await tx.query(`UPDATE dms_deletion_requests SET status=$3,reviewed_by=$4,reviewed_at=now()
        WHERE tenant_id=$1 AND id=$2 AND status='proposed' RETURNING *`,[tenant(req),requestId,body.decision,actor(req)])).rows[0];
      if(!updated)fail('Löschvorschlag wurde zwischenzeitlich geändert',409);
      await recordAudit(tenant(req),actor(req),body.decision==='approved'?'dms.deletion.approved':'dms.deletion.rejected',
        'dms_document',String(current.document_id),{request_id:requestId,reason:body.reason??null,irreversible_deletion:false},tx);
      return updated;
    }));
    res.json(row);
  }catch(error){if(error instanceof z.ZodError)return res.status(400).json({error:'Ungültige Entscheidung'});next(error);}
});

async function archiveStage2(req:Request,res:Response,next:(error:unknown)=>void,target:'archive'|'restore'){
  // Keine zweite Statuslogik: Sperren, Transaktion, Audit und Wiederherstellbarkeit
  // werden ausschließlich von der Basis-Implementierung erzwungen. Stufe 2 macht
  // die Begründung zusätzlich zwingend, damit jeder Archivzugriff auditierbar ist.
  try{
    documentIdParam(req);
    z.object({reason:z.string().trim().min(1).max(1000)}).strict().parse(req.body??{});
    await changeDocumentState(req,res,next,target);
  }catch(error){if(error instanceof z.ZodError)return res.status(400).json({error:'Ungültiger Archivantrag'});next(error);}
}
dmsStage2Router.post('/dms/documents/:documentId/archive-stage2',requireCsrf,requirePermission('dms:write',{allowedScopes:[...writeScopes]}),(req,res,next)=>void archiveStage2(req,res,next,'archive'));
dmsStage2Router.post('/dms/documents/:documentId/restore-stage2',requireCsrf,requirePermission('dms:write',{allowedScopes:[...writeScopes]}),(req,res,next)=>void archiveStage2(req,res,next,'restore'));

// ---------------------------------------------------------------------------
// Rechtssperren und Eskalationsbestätigung
// ---------------------------------------------------------------------------
dmsStage2Router.patch('/dms/documents/:documentId/holds',requirePermission('dms:delete',{allowedScopes:['tenant','system']}),async(req,res,next)=>{
  try{
    const documentId=documentIdParam(req);
    const body=z.object({
      legal_hold:z.boolean(),deletion_hold:z.boolean(),reason:z.string().trim().min(1).max(1000),
    }).strict().parse(req.body);
    const document=await dmsDocumentForAction(req,documentId,'dms:delete');
    canAccessSite(req,document.site_id??null);
    const row=await withTransaction(async tx=>{
      const updated=(await tx.query(`UPDATE dms_documents SET legal_hold=$3,deletion_hold=$4,updated_at=now()
        WHERE tenant_id=$1 AND id=$2 AND document_status='active' RETURNING *`,
        [tenant(req),documentId,body.legal_hold,body.deletion_hold])).rows[0] as Record<string,unknown>;
      const versions=(await tx.query(`SELECT v.lifecycle_state FROM dms_versions v
        WHERE v.tenant_id=$1 AND v.document_id=$2 AND v.lifecycle_state='available'`,
        [tenant(req),documentId])).rows as Array<{lifecycle_state:string}>;
      await recordAudit(tenant(req),actor(req),'dms.document.holds_changed','dms_document',documentId,{
        legal_hold:body.legal_hold,deletion_hold:body.deletion_hold,reason:body.reason,
        previous:{legal_hold:document.legal_hold??false,deletion_hold:document.deletion_hold??false},
      },tx);
      return {...updated,versions};
    });
    res.json({...row,...classifyDocument(row)});
  }catch(error){if(error instanceof z.ZodError)return res.status(400).json({error:'Ungültige Sperre'});next(error);}
});

dmsStage2Router.post('/dms/documents/:documentId/escalation/acknowledge',requirePermission('dms:write',{allowedScopes:[...writeScopes]}),async(req,res,next)=>{
  try{
    const documentId=documentIdParam(req);
    const body=z.object({
      reason:z.string().trim().min(1).max(1000),
      next_action:z.string().trim().min(1).max(1000).optional(),
      next_review_on:date.nullable().optional(),
      resolved:z.boolean().default(false),
    }).strict().parse(req.body);
    const document=await dmsDocumentForAction(req,String(req.params.documentId),'dms:write');
    canAccessSite(req,document.site_id??null);
    const status=body.resolved?'resolved':'acknowledged';
    const patch:Record<string,unknown>={reason:body.reason};
    if(body.next_action!==undefined)patch.next_action=body.next_action;
    if(body.next_review_on!==undefined)patch.next_review_on=body.next_review_on;
    const updated=await updateDmsDocument(req,patch,{
      requireReason:true,
      extraAssignments:[{column:'escalation_status',value:status}],
      auditEvent:body.resolved?'dms.escalation.resolved':'dms.escalation.acknowledged',
      auditDetails:{previous_status:document.escalation_status??'none',reason:body.reason,next_action:body.next_action??null},
      // Status der Eskalationserinnerung und Dokumentänderung gehören in
      // dieselbe Transaktion; sonst bleibt eine bestätigte Eskalation erneut fällig.
      afterUpdate:async(tx)=>{
        await tx.query(`UPDATE dms_reminder_state SET acknowledged_at=now(),
          next_action=COALESCE($3::text,next_action)
          WHERE tenant_id=$1 AND document_id=$2 AND event_type='dms.escalation.raised' AND acknowledged_at IS NULL`,
          [tenant(req),documentId,body.next_action??null]);
      },
    });
    res.json({...updated,escalation_label:dmsEscalationLabels[status]});
  }catch(error){if(error instanceof z.ZodError)return res.status(400).json({error:'Ungültige Eskalationsbestätigung'});next(error);}
});

// ---------------------------------------------------------------------------
// Erinnerungs- und Eskalationshistorie
// ---------------------------------------------------------------------------
dmsStage2Router.get('/dms/reminders/history',requirePermission('dms:read',{allowedScopes:[...readScopes]}),async(req,res,next)=>{
  try{
    const input=z.object({...pagination,document_id:uuid}).strict().parse(req.query);
    await dmsDocumentForAction(req,input.document_id,'dms:read');
    const total=(await query<{total:number}>('SELECT count(*)::integer total FROM dms_reminder_state WHERE tenant_id=$1 AND document_id=$2',
      [tenant(req),input.document_id])).rows[0]?.total??0;
    const rows=(await query(`SELECT s.event_key,s.kind,s.stage,s.due_date,s.days,s.event_type,
      CASE WHEN EXISTS (SELECT 1 FROM notification_deliveries x
        WHERE x.tenant_id=s.tenant_id AND x.event_key=s.event_key AND x.status='sent')
        THEN 'delivered' ELSE COALESCE(d.status,s.delivery_status) END delivery_status,
      d.sent_at delivered_at,s.acknowledged_at,COALESCE(d.attempts,s.attempts) attempts,
      CASE WHEN d.status='sent' THEN NULL ELSE COALESCE(d.last_error,s.last_error) END last_error,s.created_at
      FROM dms_reminder_state s LEFT JOIN LATERAL (
        SELECT sent.status,sent.sent_at,sent.last_error,
          (SELECT max(x.attempts) FROM notification_deliveries x
            WHERE x.tenant_id=sent.tenant_id AND x.event_key=sent.event_key) attempts
        FROM notification_deliveries sent
        WHERE sent.tenant_id=s.tenant_id AND sent.event_key=s.event_key AND sent.status='sent'
        ORDER BY sent.created_at DESC LIMIT 1
      ) d ON TRUE
      WHERE s.tenant_id=$1 AND s.document_id=$2 ORDER BY s.created_at DESC,s.event_key DESC
      LIMIT $3 OFFSET $4`,[tenant(req),input.document_id,input.page_size,(input.page-1)*input.page_size])).rows;
    sendPage(res,pageResult(rows,total,input.page,input.page_size));
  }catch(error){if(error instanceof z.ZodError)return res.status(400).json({error:'Ungültige Erinnerungsabfrage'});next(error);}
});

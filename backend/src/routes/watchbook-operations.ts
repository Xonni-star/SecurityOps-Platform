/**
 * Operativer Wachbuch-Arbeitsbereich (P3).
 *
 * Alle Pfade liegen im selben API-Namensraum und auf denselben Fachobjekten wie
 * das bestehende Wachbuch. Es gibt bewusst kein zweites Maßnahmen-, Vorfall-,
 * Übergabe- oder Benachrichtigungsmodell.
 */
import {Router} from 'express';
import {z} from 'zod';
import {query,withTransaction} from '../db/pool.js';
import {requireAuth,requireCsrf} from '../middleware/auth.js';
import {canAccessResource} from '../types/authorization.js';
import {parseSyncConflictStrategy,runIdempotentMutation} from '../services/offline-sync.js';
import {queueNotificationEvent} from '../services/notifications.js';
import {publish} from '../services/realtime.js';
import {createIncident} from '../services/incident-management.js';
import {incidentAuthUser} from '../services/incident-access.js';
import {escalationReminderInterval,evaluateWatchbookTaskClose,watchbookHandoverOffers} from '../services/watchbook-operations.js';
import {
  auditWatchbookDenial,
  authorizeMeasureAssignee,
  authorizeWatchbookEntryAccess,
  reauthorizeWatchbookMutation,
  requireWatchbookPermission,
  resolveWatchbookScope,
} from '../services/watchbook-access.js';
import {buildEntryFilter,entryFilters,likePattern,measureScopeWhere} from './watchbook.js';

const uuid=z.string().uuid();
const nonempty=z.string().trim().min(1);
const taskStatus=z.enum(['open','in_progress','on_hold','waiting_document','waiting_approval','done','cancelled']);
const incidentStatus=z.enum(['initiated','en_route','on_site','completed','cancelled']);
const incidentScopes=['tenant','site','system'] as const;
const sectionCode=z.enum(['situation','measures','incidents','open_points','questions','decisions','exceptions']);
const sectionState=z.enum(['draft','confirmed','supplemented','answered','exception']);
const pageQuery={page:z.coerce.number().int().min(1).default(1),pageSize:z.coerce.number().int().min(1).max(200).default(25)};

type QueryClient=Parameters<typeof runIdempotentMutation>[0];

export const watchbookOperationsRouter=Router();
watchbookOperationsRouter.use((req,res,next)=>/^\/watchbook/.test(req.path)
  ?requireAuth(req,res,()=>['POST','PATCH','PUT','DELETE'].includes(req.method)?requireCsrf(req,res,next):next())
  :next());

function httpError(status:number,message:string,code?:string){
  return Object.assign(new Error(message),{status,code,reason_code:code});
}

/** Zentrale Autorisierungsfehler auditieren sich selbst mit dem echten Grund. */
function alreadyAudited(error:unknown){
  return typeof (error as {auditReason?:unknown})?.auditReason==='string';
}

function setPaging(res:import('express').Response,total:number,page:number,pageSize:number){
  res.set({'X-Total-Count':String(total),'X-Page-Count':String(Math.max(1,Math.ceil(total/pageSize))),'X-Page':String(page),'X-Page-Size':String(pageSize)});
}

/** PostgreSQL liefert Date-Objekte; String(...).localeCompare würde nach Wochentag sortieren. */
function timestampKey(value:unknown):number{
  if(value instanceof Date)return value.getTime();
  if(typeof value==='string'||typeof value==='number'){
    const parsed=new Date(value).getTime();
    if(Number.isFinite(parsed))return parsed;
  }
  return Number.NEGATIVE_INFINITY;
}

function mutationId(req:import('express').Request,body:{client_mutation_id?:string}){
  const header=req.get('Idempotency-Key');
  const id=header??body.client_mutation_id;
  if(!id)throw httpError(400,'Idempotency-Key oder client_mutation_id ist erforderlich.','WATCHBOOK_MUTATION_ID_REQUIRED');
  if(header&&body.client_mutation_id&&header!==body.client_mutation_id)throw httpError(400,'Idempotency-Key und client_mutation_id müssen übereinstimmen.','WATCHBOOK_MUTATION_ID_MISMATCH');
  return uuid.parse(id);
}

async function assertReceiptOwner(client:QueryClient,req:import('express').Request,id:string,action:string){
  const receipt=(await client.query('SELECT user_id,action FROM sync_receipts WHERE tenant_id=$1 AND mutation_id=$2 FOR UPDATE',[req.user!.tenantId,id])).rows[0];
  if(receipt&&(receipt.user_id!==req.user!.id||receipt.action!==action)){
    throw httpError(403,'Mutation-ID gehört zu einem anderen Benutzer oder einer anderen Aktion.','SYNC_RECEIPT_OWNER_MISMATCH');
  }
}

function incidentScopeWhere(req:import('express').Request,action:'incident:read'|'incident:write'='incident:read'){
  const {user,scope}=resolveWatchbookScope(req,action);
  const params:unknown[]=[user.tenantId];
  const conditions:string[]=['i.tenant_id=$1'];
  if(scope==='site'){
    if((user.siteIds??[]).length===0)conditions.push('FALSE');
    else{
      params.push(user.siteIds);
      conditions.push(`(i.site_id=ANY($${params.length}::uuid[]) OR EXISTS (
        SELECT 1 FROM watchbook_incident_links l JOIN watchbook_entries e
          ON e.tenant_id=l.tenant_id AND e.id=l.entry_id
        WHERE l.tenant_id=i.tenant_id AND l.incident_id=i.id AND e.site_id=ANY($${params.length}::uuid[])))`);
    }
  }
  if(scope==='own'){
    params.push(user.id);
    conditions.push(`EXISTS (SELECT 1 FROM watchbook_incident_links l JOIN watchbook_entries e
      ON e.tenant_id=l.tenant_id AND e.id=l.entry_id
      WHERE l.tenant_id=i.tenant_id AND l.incident_id=i.id AND e.created_by=$${params.length})`);
  }
  return {where:conditions.join(' AND '),params,scope};
}

function sectionScopeWhere(req:import('express').Request){
  const {user,scope}=resolveWatchbookScope(req,'handover:read');
  const params:unknown[]=[user.tenantId];
  const conditions:string[]=['wl.tenant_id=$1'];
  if(scope==='site'){
    if((user.siteIds??[]).length===0)conditions.push('FALSE');
    else{params.push(user.siteIds);conditions.push(`h.site_id=ANY($${params.length}::uuid[])`);}
  }
  if(scope==='own'){params.push(user.id);conditions.push(`e.created_by=$${params.length}`);}
  return {where:conditions.join(' AND '),params};
}

// ---------------------------------------------------------------------------
// Meine Aufgaben / Maßnahmen
// ---------------------------------------------------------------------------
const reportDate=z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const taskQuery=z.object({
  mine:z.enum(['true','false']).optional(),
  assigned_user_id:uuid.optional(),status:taskStatus.optional(),
  overdue:z.enum(['true','false']).optional(),escalated:z.enum(['true','false']).optional(),
  from:reportDate.optional(),to:reportDate.optional(),site_id:uuid.optional(),
  due_from:z.string().datetime().optional(),due_to:z.string().datetime().optional(),
  q:z.string().trim().max(200).optional(),
  sort:z.enum(['due','priority','status','created']).default('due'),
  dir:z.enum(['asc','desc']).default('asc'),...pageQuery,
}).strict();

watchbookOperationsRouter.get('/watchbook/tasks',requireWatchbookPermission('task:read'),async(req,res,next)=>{
  try{
    const filters=taskQuery.parse(req.query);
    const {where,params}=await measureScopeWhere(req,'m');
    const conditions=[where];
    const add=(sql:(p:(offset:number)=>string)=>string,...values:unknown[])=>{
      const start=params.length;values.forEach(value=>params.push(value));
      conditions.push(sql(offset=>`$${start+offset}`));
    };
    const user=req.user!;
    if(filters.mine==='true'||(!filters.assigned_user_id&&filters.mine!=='false'))add(p=>`m.assigned_user_id=${p(1)}`,user.id);
    if(filters.assigned_user_id)add(p=>`m.assigned_user_id=${p(1)}`,filters.assigned_user_id);
    if(filters.status)add(p=>`m.status=${p(1)}`,filters.status);
    if(filters.overdue==='true')conditions.push("m.due_at<now() AND m.status NOT IN ('done','cancelled')");
    if(filters.escalated==='true')conditions.push('m.escalation_level>0');
    if(filters.from)add(p=>`(m.created_at AT TIME ZONE 'Europe/Berlin')::date>=${p(1)}::date`,filters.from);
    if(filters.to)add(p=>`(m.created_at AT TIME ZONE 'Europe/Berlin')::date<=${p(1)}::date`,filters.to);
    if(filters.site_id)add(p=>`e.site_id=${p(1)}`,filters.site_id);
    if(filters.due_from)add(p=>`m.due_at>=${p(1)}`,filters.due_from);
    if(filters.due_to)add(p=>`m.due_at<=${p(1)}`,filters.due_to);
    if(filters.q)add(p=>`(m.title ILIKE ${p(1)} ESCAPE '\\' OR COALESCE(m.description,'') ILIKE ${p(1)} ESCAPE '\\' OR COALESCE(r.subject,'') ILIKE ${p(1)} ESCAPE '\\')`,likePattern(filters.q));
    const sortMap={due:'m.due_at',priority:"CASE m.priority WHEN 'critical' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 ELSE 4 END",status:'m.status',created:'m.created_at'};
    const order=`ORDER BY ${sortMap[filters.sort]} ${filters.dir.toUpperCase()} NULLS LAST,m.id ${filters.dir.toUpperCase()}`;
    const from=`FROM operations_measures m
      JOIN watchbook_entries e ON e.tenant_id=m.tenant_id AND e.id=m.source_id
      JOIN LATERAL (SELECT r0.subject FROM watchbook_revisions r0
        WHERE r0.tenant_id=e.tenant_id AND r0.entry_id=e.id ORDER BY r0.revision_no DESC LIMIT 1) r ON true
      LEFT JOIN sites s ON s.id=e.site_id AND s.tenant_id=e.tenant_id
      LEFT JOIN users a ON a.id=m.assigned_user_id AND a.tenant_id=m.tenant_id`;
    const total=(await query(`SELECT COUNT(*)::int total ${from} WHERE ${conditions.join(' AND ')}`,params)).rows[0].total as number;
    const rows=(await query(`SELECT m.id,m.title,m.description,m.status,m.priority,m.due_at,m.assigned_user_id,
        m.site_id,s.name site_name,a.email assignee_email,e.id entry_id,r.subject entry_subject,
        m.escalation_level,m.escalated_at,m.reminder_count,m.next_reminder_at,m.exception_reason,m.completed_at
      ${from} WHERE ${conditions.join(' AND ')} ${order} LIMIT $${params.length+1} OFFSET $${params.length+2}`,
      [...params,filters.pageSize,(filters.page-1)*filters.pageSize])).rows;
    setPaging(res,total,filters.page,filters.pageSize);
    res.json(rows);
  }catch(error){next(error);}
});

const taskPatch=z.object({
  status:taskStatus.optional(),assigned_user_id:uuid.nullable().optional(),
  due_at:z.string().datetime().nullable().optional(),completion_comment:z.string().trim().max(2000).optional(),
  exception_reason:z.string().trim().min(10).max(2000).optional(),client_mutation_id:uuid.optional(),
}).strict().refine(value=>Object.keys(value).some(key=>key!=='client_mutation_id'),{message:'Keine Änderung angegeben'});

watchbookOperationsRouter.patch('/watchbook/tasks/:id',requireWatchbookPermission('task:write'),async(req,res,next)=>{
  try{
    const body=taskPatch.parse(req.body);
    const id=mutationId(req,body);
    let siteId:string|null=null;
    let result;
    try{
      result=await withTransaction(async client=>{
        await assertReceiptOwner(client,req,id,'watchbook.task.status');
        const current=(await client.query(`SELECT m.*,e.id entry_id,e.site_id FROM operations_measures m
          JOIN watchbook_entries e ON e.tenant_id=m.tenant_id AND e.id=m.source_id
          WHERE m.tenant_id=$1 AND m.id=$2 AND m.source_type='watchbook' FOR UPDATE OF m,e`,[req.user!.tenantId,String(req.params.id)])).rows[0];
        if(!current)throw httpError(404,'Maßnahme nicht gefunden.','WATCHBOOK_TASK_NOT_FOUND');
        siteId=current.site_id??null;
        await reauthorizeWatchbookMutation(req,'watchbook:write',siteId,client);
        await authorizeWatchbookEntryAccess(req,String(current.entry_id),'task:write',client,{lock:true});
        if(body.assigned_user_id!==undefined)await authorizeMeasureAssignee(req,siteId,body.assigned_user_id,client);
        const nextStatus=body.status??String(current.status);
        const terminal=['done','cancelled'].includes(nextStatus);
        const exceptionReason=body.exception_reason??current.exception_reason??null;
        if(terminal){
          const source=(await client.query(`SELECT status FROM watchbook_revisions
            WHERE tenant_id=$1 AND entry_id=$2 ORDER BY revision_no DESC LIMIT 1`,[req.user!.tenantId,String(current.entry_id)])).rows[0];
          const decision=evaluateWatchbookTaskClose({source_status:source?.status,exception_reason:exceptionReason});
          if(!decision.allowed)throw httpError(409,'Der Wachbucheintrag ist noch offen. Eine begründete Ausnahme ist erforderlich.','WATCHBOOK_SOURCE_OPEN');
        }
        const override=body.exception_reason!==undefined;
        // Der Idempotenz-Claim wird vor jeder Zustandsänderung gesetzt. Bei einem
        // Replay läuft der Callback nicht und die gespeicherte Antwort kommt
        // zurück, ohne UPDATE, Historie oder Audit erneut zu schreiben.
        return runIdempotentMutation(client,{tenantId:req.user!.tenantId,userId:req.user!.id,mutationId:id,action:'watchbook.task.status',payload:req.body,conflictStrategy:parseSyncConflictStrategy(undefined)},async tx=>{
          const row=(await tx.query(`UPDATE operations_measures SET
            title=$3,description=$4,assigned_user_id=$5,due_at=$6,priority=$7,status=$8,
            completion_comment=COALESCE($9,completion_comment),
            completed_at=CASE WHEN $8 IN ('done','cancelled') THEN COALESCE(completed_at,now()) ELSE NULL END,
            exception_reason=CASE WHEN $10 THEN $13 ELSE exception_reason END,
            exception_approved_by=CASE WHEN $10 THEN $11 ELSE exception_approved_by END,
            exception_approved_at=CASE WHEN $10 THEN now() ELSE exception_approved_at END,
            updated_by=$12,updated_at=now()
            WHERE tenant_id=$1 AND id=$2 AND source_type='watchbook' RETURNING *`,
            [req.user!.tenantId,String(req.params.id),current.title,current.description,
              body.assigned_user_id===undefined?current.assigned_user_id:body.assigned_user_id,
              body.due_at===undefined?current.due_at:body.due_at,current.priority,nextStatus,
              body.completion_comment??null,override,override?req.user!.id:null,req.user!.id,exceptionReason])).rows[0];
          await tx.query('INSERT INTO operations_measure_history(tenant_id,measure_id,event_type,from_status,to_status,actor_user_id,comment) VALUES($1,$2,$3,$4,$5,$6,$7)',
            [req.user!.tenantId,String(req.params.id),'status_changed',current.status,nextStatus,req.user!.id,body.completion_comment??body.exception_reason??null]);
          await tx.query(`INSERT INTO audit_events(tenant_id,actor_user_id,event_type,entity_type,entity_id,details)
            VALUES($1,$2,'watchbook.task.changed','watchbook_task',$3,$4)`,
            [req.user!.tenantId,req.user!.id,String(req.params.id),{result:'success',entry_id:String(current.entry_id),site_id:siteId,from:current.status,to:nextStatus,exception:override,reason_provided:override,mutation_id:id}]);
          const notification=nextStatus!==current.status||body.assigned_user_id!==undefined
            ?{userId:body.assigned_user_id===undefined?current.assigned_user_id:body.assigned_user_id,title:`Maßnahme aktualisiert: ${row.title}`,body:`Status ${current.status} → ${nextStatus}`}
            :null;
          return {row,notification};
        });
      });
    }catch(error){
      const code=(error as {reason_code?:unknown})?.reason_code;
      if(typeof code==='string'&&code.startsWith('SYNC_'))await auditWatchbookDenial(req,'watchbook.sync.conflict',{action:'task:write',reason:code,siteId,mutationId:id});
      else if(code==='WATCHBOOK_FORBIDDEN'&&!alreadyAudited(error))await auditWatchbookDenial(req,'watchbook.access.denied',{action:'task:write',reason:'reauthorization_denied',siteId,mutationId:id});
      throw error;
    }
    if(!result.replayed&&result.response.notification?.userId){
      await queueNotificationEvent(req.user!.tenantId,'watchbook.task.assigned',`watchbook.task:${id}`,result.response.notification.title,result.response.notification.body,'watchbook_task',result.response.row.id);
    }
    res.json(result.response.row);
  }catch(error){next(error);}
});

watchbookOperationsRouter.get('/watchbook/tasks/:id/history',requireWatchbookPermission('task:read'),async(req,res,next)=>{
  try{
    const current=(await query(`SELECT m.id,e.id entry_id FROM operations_measures m JOIN watchbook_entries e
      ON e.tenant_id=m.tenant_id AND e.id=m.source_id
      WHERE m.tenant_id=$1 AND m.id=$2 AND m.source_type='watchbook'`,[req.user!.tenantId,String(req.params.id)])).rows[0];
    if(!current)throw httpError(404,'Maßnahme nicht gefunden.','WATCHBOOK_TASK_NOT_FOUND');
    await authorizeWatchbookEntryAccess(req,current.entry_id,'task:read');
    res.json((await query(`SELECT h.*,u.email actor_email FROM operations_measure_history h LEFT JOIN users u
      ON u.tenant_id=h.tenant_id AND u.id=h.actor_user_id
      WHERE h.tenant_id=$1 AND h.measure_id=$2 ORDER BY h.created_at,h.id`,[req.user!.tenantId,String(req.params.id)])).rows);
  }catch(error){next(error);}
});

const escalationSchema=z.object({
  level:z.union([z.literal(1),z.literal(2),z.literal(3)]),
  reason:z.string().trim().min(10).max(2000),notify:z.boolean().default(true),
  client_mutation_id:uuid.optional(),
}).strict();

watchbookOperationsRouter.post('/watchbook/tasks/:id/escalate',requireWatchbookPermission('escalation:write'),async(req,res,next)=>{
  try{
    const body=escalationSchema.parse(req.body);
    const id=mutationId(req,body);
    let siteId:string|null=null;
    let result;
    try{
      result=await withTransaction(async client=>{
        await assertReceiptOwner(client,req,id,'watchbook.escalation');
        const current=(await client.query(`SELECT m.*,e.id entry_id,e.site_id FROM operations_measures m
          JOIN watchbook_entries e ON e.tenant_id=m.tenant_id AND e.id=m.source_id
          WHERE m.tenant_id=$1 AND m.id=$2 AND m.source_type='watchbook' FOR UPDATE OF m,e`,[req.user!.tenantId,String(req.params.id)])).rows[0];
        if(!current)throw httpError(404,'Maßnahme nicht gefunden.','WATCHBOOK_TASK_NOT_FOUND');
        siteId=current.site_id??null;
        await reauthorizeWatchbookMutation(req,'operations_measures:write',siteId,client);
        await authorizeWatchbookEntryAccess(req,String(current.entry_id),'task:write',client,{lock:true});
        return runIdempotentMutation(client,{tenantId:req.user!.tenantId,userId:req.user!.id,mutationId:id,action:'watchbook.escalation',payload:req.body,conflictStrategy:parseSyncConflictStrategy(undefined)},async tx=>{
          const nextReminderAt=new Date(Date.now()+escalationReminderInterval(body.level)).toISOString();
          const row=(await tx.query(`UPDATE operations_measures SET escalation_level=$3,escalated_at=now(),
            next_reminder_at=$4,reminder_count=0,updated_by=$5,updated_at=now()
            WHERE tenant_id=$1 AND id=$2 RETURNING *`,
            [req.user!.tenantId,String(req.params.id),body.level,nextReminderAt,req.user!.id])).rows[0];
          await tx.query('INSERT INTO operations_measure_history(tenant_id,measure_id,event_type,from_status,to_status,actor_user_id,comment) VALUES($1,$2,$3,$4,$5,$6,$7)',
            [req.user!.tenantId,String(req.params.id),'escalated',current.status,current.status,req.user!.id,body.reason]);
          await tx.query(`INSERT INTO audit_events(tenant_id,actor_user_id,event_type,entity_type,entity_id,details)
            VALUES($1,$2,'watchbook.task.escalated','watchbook_task',$3,$4)`,
            [req.user!.tenantId,req.user!.id,String(req.params.id),{result:'success',entry_id:String(current.entry_id),site_id:siteId,level:body.level,mutation_id:id,reason_provided:true}]);
          return {row,notify:body.notify};
        });
      });
    }catch(error){
      const code=(error as {reason_code?:unknown})?.reason_code;
      if(typeof code==='string'&&code.startsWith('SYNC_'))await auditWatchbookDenial(req,'watchbook.sync.conflict',{action:'escalation:write',reason:code,siteId,mutationId:id});
      else if(code==='WATCHBOOK_FORBIDDEN'&&!alreadyAudited(error))await auditWatchbookDenial(req,'watchbook.access.denied',{action:'escalation:write',reason:'reauthorization_denied',siteId,mutationId:id});
      throw error;
    }
    if(!result.replayed&&result.response.notify){
      await queueNotificationEvent(req.user!.tenantId,'watchbook.task.escalated',`watchbook.escalation:${id}`,
        `Maßnahme eskaliert (Stufe ${body.level})`,`${result.response.row.title}: ${body.reason}`,'watchbook_task',result.response.row.id);
      publish(req.user!.tenantId,'watchbook.task.escalated',{id:result.response.row.id,level:body.level},'watchbook:read');
    }
    res.json(result.response.row);
  }catch(error){next(error);}
});

// ---------------------------------------------------------------------------
// Vorfälle
// ---------------------------------------------------------------------------
const incidentQuery=z.object({
  entry_id:uuid.optional(),site_id:uuid.optional(),status:incidentStatus.optional(),
  escalated:z.enum(['true','false']).optional(),q:z.string().trim().max(200).optional(),
  from:z.string().datetime().optional(),to:z.string().datetime().optional(),
  sort:z.enum(['created','priority','status','due']).default('created'),dir:z.enum(['asc','desc']).default('desc'),
  ...pageQuery,
}).strict();

watchbookOperationsRouter.get('/watchbook/incident-options',requireWatchbookPermission('incident:write',{allowedScopes:[...incidentScopes]}),async(req,res,next)=>{
  try{
    const [types,priorities]=await Promise.all([
      query('SELECT id,code,name FROM incident_types WHERE tenant_id=$1 AND active=true ORDER BY name',[req.user!.tenantId]),
      query('SELECT id,code,name,rank FROM alarm_priorities WHERE tenant_id=$1 ORDER BY rank,name',[req.user!.tenantId]),
    ]);
    res.json({types:types.rows,priorities:priorities.rows});
  }catch(error){next(error);}
});

watchbookOperationsRouter.get('/watchbook/incidents',requireWatchbookPermission('incident:read',{allowedScopes:[...incidentScopes]}),async(req,res,next)=>{
  try{
    const filters=incidentQuery.parse(req.query);
    const {where,params}=incidentScopeWhere(req,'incident:read');
    const conditions=[where];
    const add=(sql:(p:(offset:number)=>string)=>string,...values:unknown[])=>{
      const start=params.length;values.forEach(value=>params.push(value));
      conditions.push(sql(offset=>`$${start+offset}`));
    };
    if(filters.entry_id)add(p=>`EXISTS (SELECT 1 FROM watchbook_incident_links l WHERE l.tenant_id=i.tenant_id AND l.incident_id=i.id AND l.entry_id=${p(1)})`,filters.entry_id);
    if(filters.site_id)add(p=>`i.site_id=${p(1)}`,filters.site_id);
    if(filters.status)add(p=>`i.status=${p(1)}`,filters.status);
    if(filters.escalated==='true')conditions.push('i.escalation_level>0');
    if(filters.from)add(p=>`i.created_at>=${p(1)}`,filters.from);
    if(filters.to)add(p=>`i.created_at<=${p(1)}`,filters.to);
    if(filters.q)add(p=>`(i.description ILIKE ${p(1)} ESCAPE '\\' OR i.incident_number ILIKE ${p(1)} ESCAPE '\\' OR COALESCE(t.name,'') ILIKE ${p(1)} ESCAPE '\\')`,likePattern(filters.q));
    const sortMap={created:'i.created_at',priority:'COALESCE(p.rank,99)',status:'i.status',due:'i.due_at'};
    const order=`ORDER BY ${sortMap[filters.sort]} ${filters.dir.toUpperCase()} NULLS LAST,i.id ${filters.dir.toUpperCase()}`;
    const from=`FROM incidents i
      LEFT JOIN incident_types t ON t.tenant_id=i.tenant_id AND t.id=i.incident_type_id
      LEFT JOIN alarm_priorities p ON p.tenant_id=i.tenant_id AND p.id=i.priority_id
      LEFT JOIN sites s ON s.tenant_id=i.tenant_id AND s.id=i.site_id`;
    const total=(await query(`SELECT COUNT(DISTINCT i.id)::int total ${from} WHERE ${conditions.join(' AND ')}`,params)).rows[0].total as number;
    const rows=(await query(`SELECT DISTINCT i.id,i.incident_number,i.description,i.status,i.source,i.source_key,
        i.due_at,i.escalation_level,i.escalated_at,i.reminder_count,i.next_reminder_at,i.exception_reason,
        i.site_id,s.name site_name,t.code incident_type_code,t.name incident_type_name,
        p.code priority_code,p.name priority_name,i.created_at
      ${from} WHERE ${conditions.join(' AND ')} ${order} LIMIT $${params.length+1} OFFSET $${params.length+2}`,
      [...params,filters.pageSize,(filters.page-1)*filters.pageSize])).rows;
    setPaging(res,total,filters.page,filters.pageSize);
    res.json(rows);
  }catch(error){next(error);}
});

watchbookOperationsRouter.get('/watchbook/entries/:id/incidents',requireWatchbookPermission('incident:read',{allowedScopes:[...incidentScopes]}),async(req,res,next)=>{
  try{
    await authorizeWatchbookEntryAccess(req,String(req.params.id),'incident:read');
    res.json((await query(`SELECT l.id,l.category,l.note,l.created_at,i.id incident_id,i.incident_number,
      i.description,i.status,i.due_at,i.escalation_level,p.code priority_code,s.name site_name,u.email linked_by_email
      FROM watchbook_incident_links l
      JOIN incidents i ON i.tenant_id=l.tenant_id AND i.id=l.incident_id
      LEFT JOIN alarm_priorities p ON p.tenant_id=i.tenant_id AND p.id=i.priority_id
      LEFT JOIN sites s ON s.tenant_id=i.tenant_id AND s.id=i.site_id
      LEFT JOIN users u ON u.tenant_id=l.tenant_id AND u.id=l.linked_by
      WHERE l.tenant_id=$1 AND l.entry_id=$2 ORDER BY l.created_at DESC`,[req.user!.tenantId,String(req.params.id)])).rows);
  }catch(error){next(error);}
});

const incidentLinkSchema=z.object({
  incident_id:uuid,category:z.enum(['related','caused','resulted_in','evidence']).default('related'),
  note:z.string().trim().max(2000).optional(),client_mutation_id:uuid.optional(),
}).strict();

watchbookOperationsRouter.post('/watchbook/entries/:id/incidents',requireWatchbookPermission('incident:write',{allowedScopes:[...incidentScopes]}),async(req,res,next)=>{
  try{
    const body=incidentLinkSchema.parse(req.body);
    const id=mutationId(req,body);
    let siteId:string|null=null;
    let denialReason='reauthorization_denied';
    let result;
    try{
      result=await withTransaction(async client=>{
        await assertReceiptOwner(client,req,id,'watchbook.incident');
        const access=await authorizeWatchbookEntryAccess(req,String(req.params.id),'incident:write',client,{lock:true});
        siteId=access.entry.site_id??null;
        // Frische Reautorisierung liefert Grants und Standortzuordnung aus der
        // Transaktion; die verknüpfte Ressource darf nicht mit dem Request-Snapshot
        // eines zwischenzeitlich widerrufenen Grants geprüft werden.
        const context=await reauthorizeWatchbookMutation(req,'incidents:write',siteId,client,{allowedScopes:[...incidentScopes]});
        const incident=(await client.query('SELECT id,site_id,created_by FROM incidents WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[req.user!.tenantId,body.incident_id])).rows[0];
        if(!incident)throw httpError(404,'Vorfall nicht gefunden.','WATCHBOOK_INCIDENT_NOT_FOUND');
        if(!canAccessResource(context.authorizationContext,context.scope,{tenantId:req.user!.tenantId,siteId:incident.site_id??null,ownerId:incident.created_by??null})){
          denialReason='linked_resource_scope_denied';
          throw httpError(403,'Kein Zugriff auf Vorfall','WATCHBOOK_FORBIDDEN');
        }
        return runIdempotentMutation(client,{tenantId:req.user!.tenantId,userId:req.user!.id,mutationId:id,action:'watchbook.incident',payload:req.body,conflictStrategy:parseSyncConflictStrategy(undefined)},async tx=>{
          const row=(await tx.query(`INSERT INTO watchbook_incident_links(tenant_id,entry_id,incident_id,linked_by,category,note)
            VALUES($1,$2,$3,$4,$5,$6)
            ON CONFLICT (tenant_id,entry_id,incident_id,category) DO UPDATE SET note=EXCLUDED.note RETURNING *`,
            [req.user!.tenantId,String(req.params.id),body.incident_id,req.user!.id,body.category,body.note??null])).rows[0];
          await tx.query(`INSERT INTO audit_events(tenant_id,actor_user_id,event_type,entity_type,entity_id,details)
            VALUES($1,$2,'watchbook.incident.linked','watchbook_entry',$3,$4)`,
            [req.user!.tenantId,req.user!.id,String(req.params.id),{result:'success',entry_id:String(req.params.id),incident_id:body.incident_id,site_id:siteId,category:body.category,mutation_id:id}]);
          return row;
        });
      });
    }catch(error){
      const code=(error as {reason_code?:unknown})?.reason_code;
      if(typeof code==='string'&&code.startsWith('SYNC_'))await auditWatchbookDenial(req,'watchbook.sync.conflict',{action:'incident:write',reason:code,entryId:String(req.params.id),siteId,mutationId:id});
      else if(code==='WATCHBOOK_FORBIDDEN'&&!alreadyAudited(error))await auditWatchbookDenial(req,'watchbook.access.denied',{action:'incident:write',reason:denialReason,entryId:String(req.params.id),siteId,mutationId:id,scope:resolveWatchbookScope(req,'incident:write').scope});
      throw error;
    }
    res.status(result.replayed?200:201).json(result.response);
  }catch(error){next(error);}
});

const incidentCreateSchema=z.object({
  entry_id:uuid,incident_type_code:nonempty.max(120),priority_id:uuid,description:nonempty.max(5000),
  site_id:uuid.nullable().optional(),employee_id:uuid.nullable().optional(),due_at:z.string().datetime().optional(),
  client_mutation_id:uuid.optional(),
}).strict();

watchbookOperationsRouter.post('/watchbook/incidents',requireWatchbookPermission('incident:write',{allowedScopes:[...incidentScopes]}),async(req,res,next)=>{
  try{
    const body=incidentCreateSchema.parse(req.body);
    const id=mutationId(req,body);
    let siteId:string|null=null;
    let result;
    try{
      result=await withTransaction(async client=>{
        await assertReceiptOwner(client,req,id,'watchbook.incident');
        const access=await authorizeWatchbookEntryAccess(req,body.entry_id,'incident:write',client,{lock:true});
        siteId=body.site_id===undefined?access.entry.site_id:body.site_id;
        await reauthorizeWatchbookMutation(req,'incidents:write',siteId,client,{allowedScopes:[...incidentScopes]});
        return runIdempotentMutation(client,{tenantId:req.user!.tenantId,userId:req.user!.id,mutationId:id,action:'watchbook.incident',payload:req.body,conflictStrategy:parseSyncConflictStrategy(undefined)},async tx=>{
          const incident=await createIncident(incidentAuthUser(req),{
            incident_type_code:body.incident_type_code,priority_id:body.priority_id,description:body.description,
            site_id:siteId??null,employee_id:body.employee_id??null,source:'watchbook',
            source_key:`watchbook:${body.entry_id}:${id}`,client_mutation_id:id,
          });
          await tx.query(`INSERT INTO watchbook_incident_links(tenant_id,entry_id,incident_id,linked_by,category,note)
            VALUES($1,$2,$3,$4,'caused','Aus Wachbucheintrag erstellt')
            ON CONFLICT (tenant_id,entry_id,incident_id,category) DO NOTHING`,
            [req.user!.tenantId,body.entry_id,incident.row.id,req.user!.id]);
          if(body.due_at)await tx.query('UPDATE incidents SET due_at=$3 WHERE tenant_id=$1 AND id=$2',[req.user!.tenantId,incident.row.id,body.due_at]);
          await tx.query(`INSERT INTO audit_events(tenant_id,actor_user_id,event_type,entity_type,entity_id,details)
            VALUES($1,$2,'watchbook.incident.created','watchbook_entry',$3,$4)`,
            [req.user!.tenantId,req.user!.id,body.entry_id,{result:'success',incident_id:incident.row.id,site_id:siteId??null,mutation_id:id}]);
          return incident;
        });
      });
    }catch(error){
      const code=(error as {reason_code?:unknown})?.reason_code;
      if(typeof code==='string'&&code.startsWith('SYNC_'))await auditWatchbookDenial(req,'watchbook.sync.conflict',{action:'incident:write',reason:code,entryId:body.entry_id,siteId,mutationId:id});
      else if(code==='WATCHBOOK_FORBIDDEN'&&!alreadyAudited(error))await auditWatchbookDenial(req,'watchbook.access.denied',{action:'incident:write',reason:'reauthorization_denied',entryId:body.entry_id,siteId,mutationId:id});
      throw error;
    }
    const replayed=result.replayed||result.response.replayed;
    res.status(replayed?200:201).json(result.response.row);
  }catch(error){next(error);}
});

// ---------------------------------------------------------------------------
// Strukturierte Schichtübergaben
// ---------------------------------------------------------------------------
watchbookOperationsRouter.get('/watchbook/handovers',requireWatchbookPermission('handover:read'),async(req,res,next)=>{
  try{
    const filters=z.object({status:z.enum(['open','confirmed','voided']).optional(),site_id:uuid.optional(),entry_id:uuid.optional(),from:reportDate.optional(),to:reportDate.optional(),q:z.string().trim().max(200).optional(),...pageQuery}).strict().parse(req.query);
    const {where,params}=sectionScopeWhere(req);
    const conditions=[where];
    const add=(sql:(p:(offset:number)=>string)=>string,...values:unknown[])=>{
      const start=params.length;values.forEach(value=>params.push(value));
      conditions.push(sql(offset=>`$${start+offset}`));
    };
    if(filters.status)add(p=>`h.status=${p(1)}`,filters.status);
    if(filters.site_id)add(p=>`h.site_id=${p(1)}`,filters.site_id);
    if(filters.entry_id)add(p=>`wl.entry_id=${p(1)}`,filters.entry_id);
    if(filters.from)add(p=>`(h.created_at AT TIME ZONE 'Europe/Berlin')::date>=${p(1)}::date`,filters.from);
    if(filters.to)add(p=>`(h.created_at AT TIME ZONE 'Europe/Berlin')::date<=${p(1)}::date`,filters.to);
    if(filters.q)add(p=>`(h.title ILIKE ${p(1)} ESCAPE '\\' OR COALESCE(s.name,'') ILIKE ${p(1)} ESCAPE '\\')`,likePattern(filters.q));
    const from=`FROM watchbook_handover_links wl
      JOIN handover_records h ON h.tenant_id=wl.tenant_id AND h.id=wl.handover_id
      JOIN watchbook_entries e ON e.tenant_id=wl.tenant_id AND e.id=wl.entry_id
      LEFT JOIN sites s ON s.tenant_id=h.tenant_id AND s.id=h.site_id`;
    const total=(await query(`SELECT COUNT(DISTINCT wl.id)::int total ${from} WHERE ${conditions.join(' AND ')}`,params)).rows[0].total as number;
    const rows=(await query(`SELECT DISTINCT wl.id,wl.entry_id,wl.handover_id,wl.created_at,h.status handover_status,
      h.title,h.shift_id,h.site_id,s.name site_name,
      (SELECT COUNT(*)::int FROM watchbook_handover_sections ws WHERE ws.tenant_id=wl.tenant_id AND ws.handover_id=wl.handover_id) section_count,
      (SELECT COUNT(*)::int FROM watchbook_handover_sections ws WHERE ws.tenant_id=wl.tenant_id AND ws.handover_id=wl.handover_id AND ws.state IN ('draft','answered')) open_questions,
      (SELECT COUNT(*)::int FROM watchbook_handover_sections ws WHERE ws.tenant_id=wl.tenant_id AND ws.handover_id=wl.handover_id AND ws.state='exception') exceptions
      ${from} WHERE ${conditions.join(' AND ')} ORDER BY wl.created_at DESC LIMIT $${params.length+1} OFFSET $${params.length+2}`,
      [...params,filters.pageSize,(filters.page-1)*filters.pageSize])).rows;
    setPaging(res,total,filters.page,filters.pageSize);
    res.json(rows);
  }catch(error){next(error);}
});

async function assertHandoverAccess(req:import('express').Request,handoverId:string,action:'handover:read'|'handover:write',client?:QueryClient){
  const handover=(await (client?client.query.bind(client):query)(
    'SELECT id,site_id,created_by,status,title FROM handover_records WHERE tenant_id=$1 AND id=$2',[req.user!.tenantId,handoverId])).rows[0];
  if(!handover)throw httpError(404,'Schichtübergabe nicht gefunden.','WATCHBOOK_HANDOVER_NOT_FOUND');
  const context=resolveWatchbookScope(req,action);
  if(!canAccessResource(context.authorizationContext,context.scope,{tenantId:context.user.tenantId,siteId:handover.site_id??null,ownerId:handover.created_by??null})){
    await auditWatchbookDenial(req,'watchbook.access.denied',{action,reason:'linked_resource_scope_denied',siteId:handover.site_id??null,scope:context.scope});
    throw Object.assign(httpError(403,'Kein Zugriff auf Schichtübergabe','WATCHBOOK_FORBIDDEN'),{auditReason:'linked_resource_scope_denied'});
  }
  return handover;
}

async function sectionsByHandover(req:import('express').Request,handoverId:string){
  return (await query(`SELECT s.*,u.email confirmed_by_email FROM watchbook_handover_sections s
    LEFT JOIN users u ON u.tenant_id=s.tenant_id AND u.id=s.confirmed_by
    WHERE s.tenant_id=$1 AND s.handover_id=$2 ORDER BY s.section_code,s.revision_no`,[req.user!.tenantId,handoverId])).rows;
}

watchbookOperationsRouter.get('/watchbook/handovers/:id/sections',requireWatchbookPermission('handover:read'),async(req,res,next)=>{
  try{await assertHandoverAccess(req,String(req.params.id),'handover:read');res.json(await sectionsByHandover(req,String(req.params.id)));}
  catch(error){next(error);}
});

watchbookOperationsRouter.get('/watchbook/entries/:id/handover-sections',requireWatchbookPermission('handover:read'),async(req,res,next)=>{
  try{
    await authorizeWatchbookEntryAccess(req,String(req.params.id),'handover:read');
    const rows=(await query(`SELECT DISTINCT s.* FROM watchbook_handover_sections s
      LEFT JOIN watchbook_handover_links wl ON wl.tenant_id=s.tenant_id AND wl.handover_id=s.handover_id
      WHERE s.tenant_id=$1 AND (s.entry_id=$2 OR wl.entry_id=$2)
      ORDER BY s.section_code,s.revision_no`,[req.user!.tenantId,String(req.params.id)])).rows;
    res.json(rows);
  }catch(error){next(error);}
});

const sectionSchema=z.object({
  handover_id:uuid,section_code:sectionCode,state:sectionState.default('draft'),
  content:z.record(z.string(),z.unknown()).default({}),
  offered_measure_ids:z.array(uuid).max(200).default([]),
  offered_incident_ids:z.array(uuid).max(200).default([]),
  question:z.string().trim().min(1).max(2000).optional(),
  answer:z.string().trim().min(1).max(4000).optional(),
  exception_reason:z.string().trim().min(10).max(2000).optional(),
  client_mutation_id:uuid.optional(),
}).strict();

watchbookOperationsRouter.post('/watchbook/entries/:id/handover-sections',requireWatchbookPermission('handover:write'),async(req,res,next)=>{
  try{
    const body=sectionSchema.parse(req.body);
    const id=mutationId(req,body);
    const result=await withTransaction(async client=>{
      await assertReceiptOwner(client,req,id,'watchbook.handover.section');
      const access=await authorizeWatchbookEntryAccess(req,String(req.params.id),'handover:write',client,{lock:true});
      await reauthorizeWatchbookMutation(req,'watchbook:write',access.entry.site_id??null,client);
      await assertHandoverAccess(req,body.handover_id,'handover:write',client);
      const measureIds=watchbookHandoverOffers((body.offered_measure_ids.length
        ?(await client.query(`SELECT id,status FROM operations_measures WHERE tenant_id=$1 AND id=ANY($2::uuid[]) AND source_type='watchbook'`,[req.user!.tenantId,body.offered_measure_ids])).rows
        :[]) as Array<{id:string;status:string}>);
      const incidentIds=watchbookHandoverOffers((body.offered_incident_ids.length
        ?(await client.query(`SELECT id,status FROM incidents WHERE tenant_id=$1 AND id=ANY($2::uuid[])`,[req.user!.tenantId,body.offered_incident_ids])).rows
        :[]) as Array<{id:string;status:string}>);
      if(measureIds.length!==body.offered_measure_ids.length||incidentIds.length!==body.offered_incident_ids.length){
        throw httpError(400,'Angebotene Maßnahmen oder Vorfälle sind nicht gültig oder bereits abgeschlossen.','WATCHBOOK_HANDOVER_OFFER_INVALID');
      }
      const nextRevision=(await client.query(`SELECT COALESCE(MAX(revision_no),0)+1 next FROM watchbook_handover_sections
        WHERE tenant_id=$1 AND handover_id=$2 AND section_code=$3`,[req.user!.tenantId,body.handover_id,body.section_code])).rows[0].next as number;
      return runIdempotentMutation(client,{tenantId:req.user!.tenantId,userId:req.user!.id,mutationId:id,action:'watchbook.handover.section',payload:req.body,conflictStrategy:parseSyncConflictStrategy(undefined)},async tx=>{
        const row=(await tx.query(`INSERT INTO watchbook_handover_sections(tenant_id,handover_id,entry_id,section_code,revision_no,state,content,
          offered_measure_ids,offered_incident_ids,question,answer,exception_reason,confirmed_by,confirmed_at,created_by)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
          [req.user!.tenantId,body.handover_id,String(req.params.id),body.section_code,nextRevision,body.state,JSON.stringify(body.content),
            measureIds,incidentIds,body.question??null,body.answer??null,body.exception_reason??null,
            body.state==='confirmed'?req.user!.id:null,body.state==='confirmed'?new Date().toISOString():null,req.user!.id])).rows[0];
        await tx.query(`INSERT INTO audit_events(tenant_id,actor_user_id,event_type,entity_type,entity_id,details)
          VALUES($1,$2,'watchbook.handover.section','watchbook_handover',$3,$4)`,
          [req.user!.tenantId,req.user!.id,String(req.params.id),{result:'success',handover_id:body.handover_id,section_code:body.section_code,revision_no:nextRevision,state:body.state,mutation_id:id}]);
        return row;
      });
    });
    if(!result.replayed&&(body.state==='answered'||body.state==='exception')){
      await queueNotificationEvent(req.user!.tenantId,'watchbook.handover.question',`watchbook.handover:${id}`,
        `Rückfrage zur Schichtübergabe: ${body.section_code}`,body.question??body.exception_reason??'','watchbook_handover',body.handover_id);
    }
    res.status(result.replayed?200:201).json(result.response);
  }catch(error){next(error);}
});

const confirmationSchema=z.object({
  state:z.enum(['confirmed','answered','supplemented']),
  question:z.string().trim().min(1).max(2000).optional(),
  answer:z.string().trim().min(1).max(4000).optional(),
  exception_reason:z.string().trim().min(10).max(2000).optional(),
  client_mutation_id:uuid.optional(),
}).strict();

watchbookOperationsRouter.post('/watchbook/handover-sections/:id/confirm',requireWatchbookPermission('handover:write'),async(req,res,next)=>{
  try{
    const body=confirmationSchema.parse(req.body);
    const id=mutationId(req,body);
    const result=await withTransaction(async client=>{
      await assertReceiptOwner(client,req,id,'watchbook.handover.section');
      const previous=(await client.query(`SELECT * FROM watchbook_handover_sections WHERE tenant_id=$1 AND id=$2 FOR UPDATE`,[req.user!.tenantId,String(req.params.id)])).rows[0];
      if(!previous)throw httpError(404,'Übergabeabschnitt nicht gefunden.','WATCHBOOK_HANDOVER_SECTION_NOT_FOUND');
      const handover=await assertHandoverAccess(req,String(previous.handover_id),'handover:write',client);
      const entryId=previous.entry_id?(await client.query('SELECT site_id,created_by FROM watchbook_entries WHERE tenant_id=$1 AND id=$2',[req.user!.tenantId,previous.entry_id])).rows[0]:null;
      await reauthorizeWatchbookMutation(req,'watchbook:write',entryId?.site_id??handover.site_id??null,client);
      const nextRevision=Number(previous.revision_no)+1;
      return runIdempotentMutation(client,{tenantId:req.user!.tenantId,userId:req.user!.id,mutationId:id,action:'watchbook.handover.section',payload:{...req.body,section_id:String(req.params.id)},conflictStrategy:parseSyncConflictStrategy(undefined)},async tx=>{
        const row=(await tx.query(`INSERT INTO watchbook_handover_sections(tenant_id,handover_id,entry_id,section_code,revision_no,state,content,
          offered_measure_ids,offered_incident_ids,question,answer,exception_reason,confirmed_by,confirmed_at,created_by)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
          [req.user!.tenantId,previous.handover_id,previous.entry_id,previous.section_code,nextRevision,body.state,previous.content,
            previous.offered_measure_ids,previous.offered_incident_ids,body.question??previous.question,body.answer??previous.answer,
            body.exception_reason??previous.exception_reason,body.state==='confirmed'?req.user!.id:null,
            body.state==='confirmed'?new Date().toISOString():null,req.user!.id])).rows[0];
        await tx.query(`INSERT INTO audit_events(tenant_id,actor_user_id,event_type,entity_type,entity_id,details)
          VALUES($1,$2,'watchbook.handover.confirmed','watchbook_handover',$3,$4)`,
          [req.user!.tenantId,req.user!.id,String(req.params.id),{result:'success',handover_id:String(previous.handover_id),section_code:previous.section_code,revision_no:nextRevision,state:body.state,mutation_id:id}]);
        return row;
      });
    });
    if(!result.replayed&&body.state==='answered'&&body.question){
      await queueNotificationEvent(req.user!.tenantId,'watchbook.handover.question',`watchbook.handover:${id}`,
        'Rückfrage zur Schichtübergabe',body.question,'watchbook_handover',result.response.handover_id);
    }
    res.status(result.replayed?200:201).json(result.response);
  }catch(error){next(error);}
});

// ---------------------------------------------------------------------------
// Fristen, Eskalationen und Auswertungen
// ---------------------------------------------------------------------------
watchbookOperationsRouter.get('/watchbook/due',requireWatchbookPermission('read'),async(req,res,next)=>{
  try{
    const filters=z.object({overdue:z.enum(['true','false']).optional(),escalated:z.enum(['true','false']).optional(),limit:z.coerce.number().int().min(1).max(200).default(100)}).strict().parse(req.query);
    const taskWhere=await measureScopeWhere(req,'m');
    const taskConditions=[taskWhere.where,"m.due_at IS NOT NULL","m.status NOT IN ('done','cancelled')"];
    if(filters.overdue==='true')taskConditions.push('m.due_at<now()');
    if(filters.escalated==='true')taskConditions.push('m.escalation_level>0');
    const tasks=(await query(`SELECT 'measure' type,m.id,m.title,m.status,m.due_at,m.escalation_level,m.reminder_count,
      m.next_reminder_at,m.exception_reason,e.id entry_id,s.name site_name,a.email assignee_email
      FROM operations_measures m JOIN watchbook_entries e ON e.tenant_id=m.tenant_id AND e.id=m.source_id
      LEFT JOIN sites s ON s.id=e.site_id AND s.tenant_id=e.tenant_id
      LEFT JOIN users a ON a.id=m.assigned_user_id AND a.tenant_id=m.tenant_id
      WHERE ${taskConditions.join(' AND ')}`,taskWhere.params)).rows;
    const incidentWhere=incidentScopeWhere(req,'incident:read');
    const incidentConditions=[incidentWhere.where,'i.due_at IS NOT NULL',"i.status NOT IN ('completed','cancelled')"];
    if(filters.overdue==='true')incidentConditions.push('i.due_at<now()');
    if(filters.escalated==='true')incidentConditions.push('i.escalation_level>0');
    const incidents=(await query(`SELECT DISTINCT 'incident' type,i.id,i.description title,i.status,i.due_at,
      i.escalation_level,i.reminder_count,i.next_reminder_at,i.exception_reason,NULL::uuid entry_id,s.name site_name
      FROM incidents i LEFT JOIN sites s ON s.tenant_id=i.tenant_id AND s.id=i.site_id
      WHERE ${incidentConditions.join(' AND ')}`,incidentWhere.params)).rows;
    const items=[...tasks,...incidents].sort((a,b)=>timestampKey(a.due_at)-timestampKey(b.due_at)||String(a.id).localeCompare(String(b.id))).slice(0,filters.limit);
    res.json({items});
  }catch(error){next(error);}
});

watchbookOperationsRouter.get('/watchbook/reports',requireWatchbookPermission('read'),async(req,res,next)=>{
  try{
    const entryFilter=await buildEntryFilter(req,entryFilters.parse({}));
    const entryStats=(await query(`SELECT COUNT(*)::int total,
      COUNT(*) FILTER (WHERE r.status='open')::int open_entries,
      COUNT(*) FILTER (WHERE p.code='critical')::int critical_entries,
      COUNT(*) FILTER (WHERE r.revision_no>1)::int corrected_entries
      FROM watchbook_entries e
      JOIN LATERAL (SELECT * FROM watchbook_revisions r0 WHERE r0.tenant_id=e.tenant_id AND r0.entry_id=e.id ORDER BY r0.revision_no DESC LIMIT 1) r ON true
      JOIN watchbook_categories c ON c.id=r.category_id JOIN watchbook_priorities p ON p.id=r.priority_id
      ${entryFilter.where}`,entryFilter.params)).rows[0];
    const taskWhere=await measureScopeWhere(req,'m');
    const taskStats=(await query(`SELECT COUNT(*)::int total,
      COUNT(*) FILTER (WHERE m.status NOT IN ('done','cancelled'))::int open,
      COUNT(*) FILTER (WHERE m.due_at<now() AND m.status NOT IN ('done','cancelled'))::int overdue,
      COUNT(*) FILTER (WHERE m.escalation_level>0 AND m.status NOT IN ('done','cancelled'))::int escalated,
      COUNT(*) FILTER (WHERE m.exception_reason IS NOT NULL)::int exceptions
      FROM operations_measures m JOIN watchbook_entries e ON e.tenant_id=m.tenant_id AND e.id=m.source_id
      WHERE ${taskWhere.where}`,taskWhere.params)).rows[0];
    const incidentWhere=incidentScopeWhere(req,'incident:read');
    const incidentStats=(await query(`SELECT COUNT(DISTINCT i.id)::int total,
      COUNT(DISTINCT i.id) FILTER (WHERE i.status NOT IN ('completed','cancelled'))::int open,
      COUNT(DISTINCT i.id) FILTER (WHERE i.escalation_level>0)::int escalated
      FROM incidents i WHERE ${incidentWhere.where}`,incidentWhere.params)).rows[0];
    const handoverWhere=sectionScopeWhere(req);
    const handoverStats=(await query(`SELECT COUNT(DISTINCT wl.id)::int total,
      COUNT(DISTINCT wl.id) FILTER (WHERE h.status='open')::int open,
      COUNT(DISTINCT ws.id) FILTER (WHERE ws.state IN ('draft','answered'))::int open_questions,
      COUNT(DISTINCT ws.id) FILTER (WHERE ws.state='exception')::int exceptions
      FROM watchbook_handover_links wl JOIN handover_records h ON h.tenant_id=wl.tenant_id AND h.id=wl.handover_id
      JOIN watchbook_entries e ON e.tenant_id=wl.tenant_id AND e.id=wl.entry_id
      LEFT JOIN watchbook_handover_sections ws ON ws.tenant_id=wl.tenant_id AND ws.handover_id=wl.handover_id
      WHERE ${handoverWhere.where}`,handoverWhere.params)).rows[0];
    const bySite=(await query(`SELECT s.name site_name,COUNT(*)::int entries
      FROM watchbook_entries e LEFT JOIN sites s ON s.tenant_id=e.tenant_id AND s.id=e.site_id
      ${entryFilter.where}
      GROUP BY s.name ORDER BY entries DESC,s.name`,entryFilter.params)).rows;
    res.json({entries:entryStats,tasks:taskStats,incidents:incidentStats,handovers:handoverStats,by_site:bySite});
  }catch(error){next(error);}
});

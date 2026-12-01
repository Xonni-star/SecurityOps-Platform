import {Router} from 'express';
import {z} from 'zod';
import {query} from '../db/pool.js';
import {requireAuth,requireCsrf,requirePermission} from '../middleware/auth.js';
import type {PermissionScope} from '../types/authorization.js';

const router=Router();
const scopes:PermissionScope[]=['tenant','site','system'];
const uuid=z.string().uuid();
const read='communication:read';
const write='communication:write';
const manage='communication:manage';

router.use((req,res,next)=>/^\/communication/.test(req.path)
  ?requireAuth(req,res,()=>['POST','PATCH','PUT','DELETE'].includes(req.method)?requireCsrf(req,res,next):next())
  :next());

router.get('/communication/dashboard',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const tasks=await query<{count:number}>(`SELECT count(*)::int count FROM comm_tasks WHERE tenant_id=$1`,[req.user!.tenantId]);
    const open=await query<{count:number}>(`SELECT count(*)::int count FROM comm_tasks WHERE tenant_id=$1 AND status NOT IN ('completed','cancelled')`,[req.user!.tenantId]);
    const overdue=await query<{count:number}>(`SELECT count(*)::int count FROM comm_tasks WHERE tenant_id=$1 AND status NOT IN ('completed','cancelled') AND due_at < now()`,[req.user!.tenantId]);
    const messages=await query<{count:number}>(`SELECT count(*)::int count FROM comm_messages WHERE tenant_id=$1 AND recipient_user_id=$2 AND read_at IS NULL`,[req.user!.tenantId,req.user!.id]);
    const announcements=await query<{count:number}>(`SELECT count(*)::int count FROM comm_announcements WHERE tenant_id=$1`,[req.user!.tenantId]);
    const escalations=await query<{count:number}>(`SELECT count(*)::int count FROM comm_escalations WHERE tenant_id=$1 AND status='open'`,[req.user!.tenantId]);
    res.json({kpis:{tasks:Number(tasks.rows[0]?.count??0),open_tasks:Number(open.rows[0]?.count??0),overdue_tasks:Number(overdue.rows[0]?.count??0),unread_messages:Number(messages.rows[0]?.count??0),announcements:Number(announcements.rows[0]?.count??0),open_escalations:Number(escalations.rows[0]?.count??0)}});
  }catch(error){next(error);}
});

router.get('/communication/tasks',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(`SELECT * FROM comm_tasks WHERE tenant_id=$1 ORDER BY COALESCE(due_at,created_at)`,[req.user!.tenantId]);
    res.json({tasks:result.rows});
  }catch(error){next(error);}
});

router.post('/communication/tasks',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({title:z.string().min(2).max(200),description:z.string().max(4000).optional(),task_type:z.string().max(80).default('follow_up'),priority:z.enum(['info','normal','important','urgent','critical']).default('normal'),owner_user_id:uuid.nullable().optional(),team_name:z.string().max(120).optional(),site_id:uuid.nullable().optional(),due_at:z.string().optional(),source_type:z.string().max(80).optional(),source_id:uuid.nullable().optional()}).strict().parse(req.body);
    const result=await query(`INSERT INTO comm_tasks(tenant_id,title,description,task_type,priority,owner_user_id,team_name,site_id,due_at,source_type,source_id,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [req.user!.tenantId,body.title,body.description??null,body.task_type,body.priority,body.owner_user_id??null,body.team_name??null,body.site_id??null,body.due_at??null,body.source_type??null,body.source_id??null,req.user!.id]);
    await query(`INSERT INTO comm_task_history(tenant_id,task_id,to_status,actor_id,note) VALUES($1,$2,'new',$3,'Aufgabe angelegt')`,[req.user!.tenantId,result.rows[0].id,req.user!.id]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.post('/communication/tasks/:id/status',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({status:z.string(),note:z.string().max(2000).optional()}).strict().parse(req.body);
    const current=await query(`SELECT status FROM comm_tasks WHERE tenant_id=$1 AND id=$2`,[req.user!.tenantId,req.params.id]);
    if(!current.rows[0]) throw Object.assign(new Error('Aufgabe nicht gefunden'),{status:404});
    const result=await query(`UPDATE comm_tasks SET status=$3,updated_at=now(),completed_at=CASE WHEN $3='completed' THEN now() ELSE completed_at END WHERE tenant_id=$1 AND id=$2 RETURNING *`,[req.user!.tenantId,req.params.id,body.status]);
    await query(`INSERT INTO comm_task_history(tenant_id,task_id,from_status,to_status,actor_id,note) VALUES($1,$2,$3,$4,$5,$6)`,[req.user!.tenantId,req.params.id,current.rows[0].status,body.status,req.user!.id,body.note??null]);
    res.json(result.rows[0]);
  }catch(error){next(error);}
});

router.get('/communication/messages',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(`SELECT * FROM comm_messages WHERE tenant_id=$1 AND (sender_user_id=$2 OR recipient_user_id=$2) ORDER BY created_at DESC LIMIT 200`,[req.user!.tenantId,req.user!.id]);
    res.json({messages:result.rows});
  }catch(error){next(error);}
});

router.post('/communication/messages',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({recipient_user_id:uuid,subject:z.string().max(200).optional(),body:z.string().min(1).max(4000),visibility:z.enum(['internal','external']).default('internal')}).strict().parse(req.body);
    const result=await query(`INSERT INTO comm_messages(tenant_id,sender_user_id,recipient_user_id,subject,body,visibility) VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,
      [req.user!.tenantId,req.user!.id,body.recipient_user_id,body.subject??null,body.body,body.visibility]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.get('/communication/announcements',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(`SELECT * FROM comm_announcements WHERE tenant_id=$1 ORDER BY published_at DESC`,[req.user!.tenantId]);
    res.json({announcements:result.rows});
  }catch(error){next(error);}
});

router.post('/communication/announcements',requirePermission(manage,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({title:z.string().min(3).max(200),body:z.string().min(3).max(10000),target_scope:z.string().max(80).default('all'),priority:z.string().max(40).default('normal'),expires_at:z.string().optional(),requires_acknowledgment:z.boolean().default(false)}).strict().parse(req.body);
    const result=await query(`INSERT INTO comm_announcements(tenant_id,title,body,target_scope,priority,published_by,expires_at,requires_acknowledgment) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [req.user!.tenantId,body.title,body.body,body.target_scope,body.priority,req.user!.id,body.expires_at??null,body.requires_acknowledgment]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.get('/communication/escalations',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(`SELECT * FROM comm_escalations WHERE tenant_id=$1 ORDER BY created_at DESC`,[req.user!.tenantId]);
    res.json({escalations:result.rows});
  }catch(error){next(error);}
});

router.post('/communication/escalations',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({source_type:z.string().min(2).max(80),source_id:uuid,level:z.number().int().positive(),assigned_to:uuid.nullable().optional(),reason:z.string().max(2000).optional()}).strict().parse(req.body);
    const result=await query(`INSERT INTO comm_escalations(tenant_id,source_type,source_id,level,assigned_to,reason) VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,
      [req.user!.tenantId,body.source_type,body.source_id,body.level,body.assigned_to??null,body.reason??null]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

export const communicationRouter=router;

import {Router} from 'express';
import {z} from 'zod';
import {query} from '../db/pool.js';
import {requireAuth,requireCsrf,requirePermission} from '../middleware/auth.js';
import type {PermissionScope} from '../types/authorization.js';

const router=Router();
const scopes:PermissionScope[]=['tenant','site','system'];
const uuid=z.string().uuid();
const read='emergency:read';
const write='emergency:write';
const dispatch='emergency:dispatch';
const manage='emergency:manage';

router.use((req,res,next)=>/^\/emergency/.test(req.path)
  ?requireAuth(req,res,()=>['POST','PATCH','PUT','DELETE'].includes(req.method)?requireCsrf(req,res,next):next())
  :next());

router.get('/emergency/dashboard',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const active=await query<{count:number}>(`SELECT count(*)::int count FROM emergency_events WHERE tenant_id=$1 AND status NOT IN ('closed','cancelled')`,[req.user!.tenantId]);
    const critical=await query<{count:number}>(`SELECT count(*)::int count FROM emergency_events WHERE tenant_id=$1 AND alarm_class IN ('critical','acute_danger') AND status NOT IN ('closed','cancelled')`,[req.user!.tenantId]);
    const openDispatches=await query<{count:number}>(`SELECT count(*)::int count FROM alarm_dispatches WHERE tenant_id=$1 AND status IN ('pending','sent','delivered')`,[req.user!.tenantId]);
    const crises=await query<{count:number}>(`SELECT count(*)::int count FROM crisis_cases WHERE tenant_id=$1 AND status='open'`,[req.user!.tenantId]);
    const exercises=await query<{count:number}>(`SELECT count(*)::int count FROM emergency_exercises WHERE tenant_id=$1`,[req.user!.tenantId]);
    res.json({kpis:{active_events:Number(active.rows[0]?.count??0),critical_events:Number(critical.rows[0]?.count??0),open_dispatches:Number(openDispatches.rows[0]?.count??0),open_crises:Number(crises.rows[0]?.count??0),exercises:Number(exercises.rows[0]?.count??0)}});
  }catch(error){next(error);}
});

router.get('/emergency/events',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(`SELECT * FROM emergency_events WHERE tenant_id=$1 ORDER BY reported_at DESC`,[req.user!.tenantId]);
    res.json({events:result.rows});
  }catch(error){next(error);}
});

router.post('/emergency/events',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({event_number:z.string().min(3).max(80),event_type:z.string().min(2).max(120),alarm_class:z.enum(['info','warning','significant','critical','acute_danger']),title:z.string().min(3).max(200),description:z.string().min(3).max(4000),customer_id:uuid.nullable().optional(),site_id:uuid.nullable().optional(),simulation:z.boolean().default(false)}).strict().parse(req.body);
    const result=await query(`INSERT INTO emergency_events(tenant_id,event_number,event_type,alarm_class,title,description,customer_id,site_id,reported_by,simulation) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [req.user!.tenantId,body.event_number,body.event_type,body.alarm_class,body.title,body.description,body.customer_id??null,body.site_id??null,req.user!.id,body.simulation]);
    await query(`INSERT INTO emergency_event_history(tenant_id,event_id,to_status,actor_id,note) VALUES($1,$2,'open',$3,'Ereignis erfasst')`,[req.user!.tenantId,result.rows[0].id,req.user!.id]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.post('/emergency/events/:id/status',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({status:z.string(),note:z.string().max(2000).optional()}).strict().parse(req.body);
    const current=await query(`SELECT status FROM emergency_events WHERE tenant_id=$1 AND id=$2`,[req.user!.tenantId,req.params.id]);
    if(!current.rows[0]) throw Object.assign(new Error('Ereignis nicht gefunden'),{status:404});
    const result=await query(`UPDATE emergency_events SET status=$3,updated_at=now(),closed_at=CASE WHEN $3='closed' THEN now() ELSE closed_at END,closure_note=COALESCE($4,closure_note) WHERE tenant_id=$1 AND id=$2 RETURNING *`,
      [req.user!.tenantId,req.params.id,body.status,body.note??null]);
    await query(`INSERT INTO emergency_event_history(tenant_id,event_id,from_status,to_status,actor_id,note) VALUES($1,$2,$3,$4,$5,$6)`,
      [req.user!.tenantId,req.params.id,current.rows[0].status,body.status,req.user!.id,body.note??null]);
    res.json(result.rows[0]);
  }catch(error){next(error);}
});

router.get('/emergency/plans',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(`SELECT * FROM emergency_plans WHERE tenant_id=$1 ORDER BY updated_at DESC`,[req.user!.tenantId]);
    res.json({plans:result.rows});
  }catch(error){next(error);}
});

router.post('/emergency/plans',requirePermission(manage,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({title:z.string().min(3).max(200),scope:z.string().max(80).default('company'),customer_id:uuid.nullable().optional(),site_id:uuid.nullable().optional(),event_type:z.string().max(120).optional(),alarm_class:z.string().max(80).optional(),content:z.string().min(3).max(20000)}).strict().parse(req.body);
    const plan=await query(`INSERT INTO emergency_plans(tenant_id,title,scope,customer_id,site_id,event_type,alarm_class,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [req.user!.tenantId,body.title,body.scope,body.customer_id??null,body.site_id??null,body.event_type??null,body.alarm_class??null,req.user!.id]);
    await query(`INSERT INTO emergency_plan_versions(tenant_id,plan_id,version_no,content,created_by) VALUES($1,$2,1,$3,$4)`,[req.user!.tenantId,plan.rows[0].id,body.content,req.user!.id]);
    res.status(201).json(plan.rows[0]);
  }catch(error){next(error);}
});

router.get('/emergency/chains',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(`SELECT c.*, (SELECT count(*)::int FROM alarm_chain_steps s WHERE s.tenant_id=c.tenant_id AND s.chain_id=c.id) AS step_count FROM alarm_chains c WHERE c.tenant_id=$1 ORDER BY c.created_at DESC`,[req.user!.tenantId]);
    res.json({chains:result.rows});
  }catch(error){next(error);}
});

router.post('/emergency/chains',requirePermission(manage,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({name:z.string().min(2).max(160),scope:z.string().max(80).default('company'),customer_id:uuid.nullable().optional(),site_id:uuid.nullable().optional(),event_type:z.string().max(120).optional(),alarm_class:z.string().max(80).optional()}).strict().parse(req.body);
    const result=await query(`INSERT INTO alarm_chains(tenant_id,name,scope,customer_id,site_id,event_type,alarm_class) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [req.user!.tenantId,body.name,body.scope,body.customer_id??null,body.site_id??null,body.event_type??null,body.alarm_class??null]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.post('/emergency/chains/:id/steps',requirePermission(manage,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({step_no:z.number().int().positive(),recipient_user_id:uuid.nullable().optional(),recipient_role:z.string().max(80).optional(),channel:z.string().max(40).default('in_app'),confirmation_timeout_minutes:z.number().int().positive().default(5),escalation_on_timeout:z.boolean().default(true)}).strict().parse(req.body);
    const result=await query(`INSERT INTO alarm_chain_steps(tenant_id,chain_id,step_no,recipient_user_id,recipient_role,channel,confirmation_timeout_minutes,escalation_on_timeout) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [req.user!.tenantId,req.params.id,body.step_no,body.recipient_user_id??null,body.recipient_role??null,body.channel,body.confirmation_timeout_minutes,body.escalation_on_timeout]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.post('/emergency/dispatch',requirePermission(dispatch,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({event_id:uuid,chain_id:uuid,recipient_user_id:uuid.nullable().optional(),channel:z.string().max(40).default('in_app'),simulation:z.boolean().default(false)}).strict().parse(req.body);
    const event=await query(`SELECT simulation FROM emergency_events WHERE tenant_id=$1 AND id=$2`,[req.user!.tenantId,body.event_id]);
    if(!event.rows[0]) throw Object.assign(new Error('Ereignis nicht gefunden'),{status:404});
    if(event.rows[0].simulation && !body.simulation) throw Object.assign(new Error('Simulation darf nicht als Echtalarm versendet werden'),{status:409});
    const result=await query(`INSERT INTO alarm_dispatches(tenant_id,event_id,chain_id,recipient_user_id,channel,status,sent_at) VALUES($1,$2,$3,$4,$5,'sent',now()) RETURNING *`,
      [req.user!.tenantId,body.event_id,body.chain_id,body.recipient_user_id??null,body.channel]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.post('/emergency/dispatches/:id/acknowledge',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(`UPDATE alarm_dispatches SET status='acknowledged',acknowledged_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *`,[req.user!.tenantId,req.params.id]);
    if(!result.rows[0]) throw Object.assign(new Error('Alarmierung nicht gefunden'),{status:404});
    res.json(result.rows[0]);
  }catch(error){next(error);}
});

router.get('/emergency/on-call',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const groups=await query(`SELECT * FROM on_call_groups WHERE tenant_id=$1 ORDER BY name`,[req.user!.tenantId]);
    const assignments=await query(`SELECT * FROM on_call_assignments WHERE tenant_id=$1 ORDER BY starts_at`,[req.user!.tenantId]);
    res.json({groups:groups.rows,assignments:assignments.rows});
  }catch(error){next(error);}
});

router.post('/emergency/on-call/groups',requirePermission(manage,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({name:z.string().min(2).max(160),description:z.string().max(1000).optional()}).strict().parse(req.body);
    const result=await query(`INSERT INTO on_call_groups(tenant_id,name,description) VALUES($1,$2,$3) RETURNING *`,[req.user!.tenantId,body.name,body.description??null]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.post('/emergency/on-call/assignments',requirePermission(manage,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({group_id:uuid,user_id:uuid,starts_at:z.string(),ends_at:z.string(),status:z.enum(['planned','active','completed','cancelled']).default('planned')}).strict().parse(req.body);
    const result=await query(`INSERT INTO on_call_assignments(tenant_id,group_id,user_id,starts_at,ends_at,status) VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,
      [req.user!.tenantId,body.group_id,body.user_id,body.starts_at,body.ends_at,body.status]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.get('/emergency/crises',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(`SELECT * FROM crisis_cases WHERE tenant_id=$1 ORDER BY created_at DESC`,[req.user!.tenantId]);
    res.json({crises:result.rows});
  }catch(error){next(error);}
});

router.post('/emergency/crises',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({title:z.string().min(3).max(200),description:z.string().max(4000).optional(),lead_user_id:uuid.nullable().optional()}).strict().parse(req.body);
    const result=await query(`INSERT INTO crisis_cases(tenant_id,title,description,lead_user_id) VALUES($1,$2,$3,$4) RETURNING *`,
      [req.user!.tenantId,body.title,body.description??null,body.lead_user_id??null]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.post('/emergency/crises/:id/events',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({event_id:uuid.nullable().optional(),note:z.string().max(4000).optional()}).strict().parse(req.body);
    const result=await query(`INSERT INTO crisis_case_events(tenant_id,crisis_case_id,event_id,note) VALUES($1,$2,$3,$4) RETURNING *`,
      [req.user!.tenantId,req.params.id,body.event_id??null,body.note??null]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.get('/emergency/exercises',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(`SELECT * FROM emergency_exercises WHERE tenant_id=$1 ORDER BY COALESCE(planned_at,created_at) DESC`,[req.user!.tenantId]);
    res.json({exercises:result.rows});
  }catch(error){next(error);}
});

router.post('/emergency/exercises',requirePermission(manage,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({title:z.string().min(3).max(200),exercise_type:z.string().min(2).max(120),simulation:z.boolean().default(true),site_id:uuid.nullable().optional(),planned_at:z.string().optional(),lead_user_id:uuid.nullable().optional(),result_summary:z.string().max(4000).optional()}).strict().parse(req.body);
    const result=await query(`INSERT INTO emergency_exercises(tenant_id,title,exercise_type,simulation,site_id,planned_at,lead_user_id,result_summary) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [req.user!.tenantId,body.title,body.exercise_type,body.simulation,body.site_id??null,body.planned_at??null,body.lead_user_id??null,body.result_summary??null]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

export const emergencyRouter=router;

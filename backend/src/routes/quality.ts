import {Router} from 'express';
import {z} from 'zod';
import {query} from '../db/pool.js';
import {requireAuth,requireCsrf,requirePermission} from '../middleware/auth.js';
import {recordAudit} from '../services/audit.js';
import type {PermissionScope} from '../types/authorization.js';

const router=Router();
const scopes:PermissionScope[]=['tenant','site','system'];
const uuid=z.string().uuid();
const read='quality:read';
const write='quality:write';

router.use((req,res,next)=>/^\/quality/.test(req.path)
  ?requireAuth(req,res,()=>['POST','PATCH','PUT','DELETE'].includes(req.method)?requireCsrf(req,res,next):next())
  :next());

router.get('/quality/dashboard',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const cases=await query<{count:number}>(`SELECT count(*)::int count FROM quality_cases WHERE tenant_id=$1`,[req.user!.tenantId]);
    const open=await query<{count:number}>(`SELECT count(*)::int count FROM quality_cases WHERE tenant_id=$1 AND status NOT IN ('closed','archived')`,[req.user!.tenantId]);
    const critical=await query<{count:number}>(`SELECT count(*)::int count FROM quality_cases WHERE tenant_id=$1 AND priority='critical' AND status NOT IN ('closed','archived')`,[req.user!.tenantId]);
    const actions=await query<{count:number}>(`SELECT count(*)::int count FROM quality_actions WHERE tenant_id=$1 AND status NOT IN ('closed','effective')`,[req.user!.tenantId]);
    const audits=await query<{count:number}>(`SELECT count(*)::int count FROM quality_audits WHERE tenant_id=$1`,[req.user!.tenantId]);
    res.json({kpis:{cases:Number(cases.rows[0]?.count??0),open:Number(open.rows[0]?.count??0),critical:Number(critical.rows[0]?.count??0),open_actions:Number(actions.rows[0]?.count??0),audits:Number(audits.rows[0]?.count??0)}});
  }catch(error){next(error);}
});

router.get('/quality/cases',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(`SELECT * FROM quality_cases WHERE tenant_id=$1 ORDER BY created_at DESC`,[req.user!.tenantId]);
    res.json({cases:result.rows});
  }catch(error){next(error);}
});

router.post('/quality/cases',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({
      case_number:z.string().min(3).max(80),title:z.string().min(3).max(200),description:z.string().min(3).max(4000),
      category:z.string().min(2).max(120),priority:z.enum(['low','normal','high','critical']).default('normal'),
      customer_id:uuid.nullable().optional(),site_id:uuid.nullable().optional(),contract_id:uuid.nullable().optional(),
      incident_id:uuid.nullable().optional(),assigned_to:uuid.nullable().optional(),source_channel:z.string().max(80).default('internal'),
      due_at:z.string().optional(),
    }).strict().parse(req.body);
    const result=await query(`INSERT INTO quality_cases(tenant_id,case_number,title,description,category,priority,customer_id,site_id,contract_id,incident_id,assigned_to,source_channel,due_at,created_by)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
      [req.user!.tenantId,body.case_number,body.title,body.description,body.category,body.priority,body.customer_id??null,body.site_id??null,body.contract_id??null,body.incident_id??null,body.assigned_to??null,body.source_channel,body.due_at??null,req.user!.id]);
    await query(`INSERT INTO quality_case_history(tenant_id,case_id,to_status,actor_id,reason) VALUES($1,$2,'new',$3,'Vorgang angelegt')`,[req.user!.tenantId,result.rows[0].id,req.user!.id]);
    await recordAudit(req.user!.tenantId,req.user!.id,'quality.case_created','quality_case',String(result.rows[0].id),{});
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.post('/quality/cases/:id/status',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({status:z.string(),reason:z.string().max(2000).optional()}).strict().parse(req.body);
    const current=await query(`SELECT status FROM quality_cases WHERE tenant_id=$1 AND id=$2`,[req.user!.tenantId,req.params.id]);
    if(!current.rows[0]) throw Object.assign(new Error('Vorgang nicht gefunden'),{status:404});
    const result=await query(`UPDATE quality_cases SET status=$3,updated_at=now(),closed_at=CASE WHEN $3 IN ('closed','archived') THEN now() ELSE closed_at END WHERE tenant_id=$1 AND id=$2 RETURNING *`,
      [req.user!.tenantId,req.params.id,body.status]);
    await query(`INSERT INTO quality_case_history(tenant_id,case_id,from_status,to_status,actor_id,reason) VALUES($1,$2,$3,$4,$5,$6)`,
      [req.user!.tenantId,req.params.id,current.rows[0].status,body.status,req.user!.id,body.reason??null]);
    res.json(result.rows[0]);
  }catch(error){next(error);}
});

router.get('/quality/cases/:id',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const c=await query(`SELECT * FROM quality_cases WHERE tenant_id=$1 AND id=$2`,[req.user!.tenantId,req.params.id]);
    if(!c.rows[0]) throw Object.assign(new Error('Vorgang nicht gefunden'),{status:404});
    const history=await query(`SELECT * FROM quality_case_history WHERE tenant_id=$1 AND case_id=$2 ORDER BY created_at`,[req.user!.tenantId,req.params.id]);
    const actions=await query(`SELECT * FROM quality_actions WHERE tenant_id=$1 AND case_id=$2 ORDER BY created_at`,[req.user!.tenantId,req.params.id]);
    const causes=await query(`SELECT * FROM quality_root_causes WHERE tenant_id=$1 AND case_id=$2 ORDER BY created_at`,[req.user!.tenantId,req.params.id]);
    const escalations=await query(`SELECT * FROM quality_escalations WHERE tenant_id=$1 AND case_id=$2 ORDER BY created_at`,[req.user!.tenantId,req.params.id]);
    res.json({case:c.rows[0],history:history.rows,actions:actions.rows,causes:causes.rows,escalations:escalations.rows});
  }catch(error){next(error);}
});

router.post('/quality/cases/:id/actions',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({action_type:z.string().min(2).max(120),description:z.string().min(3).max(4000),responsible_user_id:uuid.nullable().optional(),priority:z.enum(['low','normal','high','critical']).default('normal'),due_at:z.string().optional()}).strict().parse(req.body);
    const result=await query(`INSERT INTO quality_actions(tenant_id,case_id,action_type,description,responsible_user_id,priority,due_at) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [req.user!.tenantId,req.params.id,body.action_type,body.description,body.responsible_user_id??null,body.priority,body.due_at??null]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.post('/quality/cases/:id/causes',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({method:z.string().min(2).max(80),category:z.string().max(120).optional(),description:z.string().min(3).max(4000),is_confirmed:z.boolean().default(false),evidence:z.string().max(4000).optional()}).strict().parse(req.body);
    const result=await query(`INSERT INTO quality_root_causes(tenant_id,case_id,method,category,description,is_confirmed,evidence,analyzed_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [req.user!.tenantId,req.params.id,body.method,body.category??null,body.description,body.is_confirmed,body.evidence??null,req.user!.id]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.post('/quality/cases/:id/escalate',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({level:z.number().int().positive(),assigned_to:uuid.nullable().optional(),reason:z.string().max(2000).optional()}).strict().parse(req.body);
    const result=await query(`INSERT INTO quality_escalations(tenant_id,case_id,level,assigned_to,reason) VALUES($1,$2,$3,$4,$5) RETURNING *`,
      [req.user!.tenantId,req.params.id,body.level,body.assigned_to??null,body.reason??null]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.get('/quality/audits',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(`SELECT * FROM quality_audits WHERE tenant_id=$1 ORDER BY created_at DESC`,[req.user!.tenantId]);
    res.json({audits:result.rows});
  }catch(error){next(error);}
});

router.post('/quality/audits',requirePermission('quality:audit',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({audit_number:z.string().min(3).max(80),title:z.string().min(3).max(200),audit_type:z.string().min(2).max(120),customer_id:uuid.nullable().optional(),site_id:uuid.nullable().optional(),planned_at:z.string().optional(),result_summary:z.string().max(4000).optional()}).strict().parse(req.body);
    const result=await query(`INSERT INTO quality_audits(tenant_id,audit_number,title,audit_type,customer_id,site_id,planned_at,result_summary,auditor_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [req.user!.tenantId,body.audit_number,body.title,body.audit_type,body.customer_id??null,body.site_id??null,body.planned_at??null,body.result_summary??null,req.user!.id]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.post('/quality/audits/:id/criteria',requirePermission('quality:audit',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({criterion:z.string().min(2).max(500),result:z.enum(['met','not_met','not_applicable','not_checked']),comment:z.string().max(2000).optional()}).strict().parse(req.body);
    const result=await query(`INSERT INTO quality_audit_criteria(tenant_id,audit_id,criterion,result,comment) VALUES($1,$2,$3,$4,$5) RETURNING *`,
      [req.user!.tenantId,req.params.id,body.criterion,body.result,body.comment??null]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

export const qualityRouter=router;

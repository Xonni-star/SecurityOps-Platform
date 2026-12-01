import {Router} from 'express';
import {z} from 'zod';
import {query} from '../db/pool.js';
import {requireAuth,requireCsrf,requirePermission} from '../middleware/auth.js';
import {recordAudit} from '../services/audit.js';
import type {PermissionScope} from '../types/authorization.js';

const router=Router();
const scopes:PermissionScope[]=['tenant','site','system'];
const uuid=z.string().uuid();
const perm='contracts:read';
const write='contracts:write';

router.use((req,res,next)=>/^\/contracts/.test(req.path)
  ?requireAuth(req,res,()=>['POST','PATCH','PUT','DELETE'].includes(req.method)?requireCsrf(req,res,next):next())
  :next());

router.get('/contracts',requirePermission(perm,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(`SELECT c.*,cu.name AS customer_name FROM contracts c JOIN customers cu ON cu.tenant_id=c.tenant_id AND cu.id=c.customer_id WHERE c.tenant_id=$1 ORDER BY c.created_at DESC LIMIT 200`,[req.user!.tenantId]);
    res.json({contracts:result.rows});
  }catch(error){next(error);}
});

router.post('/contracts',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({
      customer_id:uuid,contract_number:z.string().min(3).max(80),title:z.string().min(3).max(200),
      contract_type:z.string().max(80).default('service'),status:z.string().default('draft'),
      starts_on:z.string().optional(),ends_on:z.string().optional(),minimum_term_months:z.number().int().optional(),
      notice_period_days:z.number().int().optional(),renewal_rule:z.string().max(200).optional(),
      contract_value:z.number().optional(),responsible_user_id:uuid.nullable().optional(),signed_on:z.string().optional(),
      internal_notes:z.string().max(4000).optional(),
    }).strict().parse(req.body);
    const result=await query(
      `INSERT INTO contracts(tenant_id,customer_id,contract_number,title,contract_type,status,starts_on,ends_on,minimum_term_months,notice_period_days,renewal_rule,contract_value,responsible_user_id,signed_on,internal_notes,created_by)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
      [req.user!.tenantId,body.customer_id,body.contract_number,body.title,body.contract_type,body.status,
       body.starts_on??null,body.ends_on??null,body.minimum_term_months??null,body.notice_period_days??null,
       body.renewal_rule??null,body.contract_value??null,body.responsible_user_id??null,body.signed_on??null,
       body.internal_notes??null,req.user!.id]);
    await recordAudit(req.user!.tenantId,req.user!.id,'contract.created','contract',String(result.rows[0].id),{customer_id:body.customer_id});
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.get('/contracts/dashboard',requirePermission(perm,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const contracts=await query<{count:number}>(`SELECT count(*)::int count FROM contracts WHERE tenant_id=$1`,[req.user!.tenantId]);
    const active=await query<{count:number}>(`SELECT count(*)::int count FROM contracts WHERE tenant_id=$1 AND status='active'`,[req.user!.tenantId]);
    const expiring=await query<{count:number}>(`SELECT count(*)::int count FROM contracts WHERE tenant_id=$1 AND status='active' AND ends_on <= (current_date + interval '90 days')`,[req.user!.tenantId]);
    const events=await query<{count:number}>(`SELECT count(*)::int count FROM contract_sla_events WHERE tenant_id=$1 AND status IN ('violated','at_risk')`,[req.user!.tenantId]);
    const deadlines=await query(`SELECT * FROM contract_deadlines WHERE tenant_id=$1 AND status='open' ORDER BY due_on LIMIT 20`,[req.user!.tenantId]);
    res.json({kpis:{contracts:Number(contracts.rows[0]?.count??0),active:Number(active.rows[0]?.count??0),expiring:Number(expiring.rows[0]?.count??0),sla_issues:Number(events.rows[0]?.count??0)},deadlines:deadlines.rows});
  }catch(error){next(error);}
});


router.get('/contracts/:id',requirePermission(perm,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const contract=await query(`SELECT c.*,cu.name AS customer_name FROM contracts c JOIN customers cu ON cu.tenant_id=c.tenant_id AND cu.id=c.customer_id WHERE c.tenant_id=$1 AND c.id=$2`,[req.user!.tenantId,req.params.id]);
    if(!contract.rows[0]) throw Object.assign(new Error('Vertrag nicht gefunden'),{status:404});
    const versions=await query(`SELECT * FROM contract_versions WHERE tenant_id=$1 AND contract_id=$2 ORDER BY version_no`,[req.user!.tenantId,req.params.id]);
    const objects=await query(`SELECT a.*,s.name AS site_name FROM contract_object_assignments a LEFT JOIN sites s ON s.tenant_id=a.tenant_id AND s.id=a.site_id WHERE a.tenant_id=$1 AND a.contract_id=$2`,[req.user!.tenantId,req.params.id]);
    const positions=await query(`SELECT * FROM contract_service_positions WHERE tenant_id=$1 AND contract_id=$2 ORDER BY created_at`,[req.user!.tenantId,req.params.id]);
    const slas=await query(`SELECT * FROM contract_sla_definitions WHERE tenant_id=$1 AND contract_id=$2 ORDER BY created_at`,[req.user!.tenantId,req.params.id]);
    const events=await query(`SELECT * FROM contract_sla_events WHERE tenant_id=$1 AND contract_id=$2 ORDER BY calculated_at DESC LIMIT 100`,[req.user!.tenantId,req.params.id]);
    const deadlines=await query(`SELECT * FROM contract_deadlines WHERE tenant_id=$1 AND contract_id=$2 ORDER BY due_on`,[req.user!.tenantId,req.params.id]);
    const changes=await query(`SELECT * FROM contract_changes WHERE tenant_id=$1 AND contract_id=$2 ORDER BY created_at DESC`,[req.user!.tenantId,req.params.id]);
    res.json({contract:contract.rows[0],versions:versions.rows,objects:objects.rows,positions:positions.rows,slas:slas.rows,events:events.rows,deadlines:deadlines.rows,changes:changes.rows});
  }catch(error){next(error);}
});

router.post('/contracts/:id/versions',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({version_no:z.number().int().positive(),valid_from:z.string().optional(),valid_to:z.string().optional(),change_summary:z.string().max(2000).optional(),status:z.string().default('draft')}).strict().parse(req.body??{});
    const result=await query(`INSERT INTO contract_versions(tenant_id,contract_id,version_no,status,valid_from,valid_to,change_summary,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,[req.user!.tenantId,req.params.id,body.version_no,body.status,body.valid_from??null,body.valid_to??null,body.change_summary??null,req.user!.id]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.post('/contracts/:id/objects',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({site_id:uuid,valid_from:z.string().optional(),valid_to:z.string().optional(),service_description:z.string().max(2000).optional(),responsible_contact:z.string().max(200).optional()}).strict().parse(req.body);
    const result=await query(`INSERT INTO contract_object_assignments(tenant_id,contract_id,site_id,valid_from,valid_to,service_description,responsible_contact) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,[req.user!.tenantId,req.params.id,body.site_id,body.valid_from??null,body.valid_to??null,body.service_description??null,body.responsible_contact??null]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.post('/contracts/:id/positions',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({
      position_number:z.string().max(80).optional(),title:z.string().min(2).max(200),description:z.string().max(4000).optional(),
      service_model:z.string().max(80).default('fixed'),unit:z.string().max(40).default('hours'),quantity:z.number().optional(),
      weekday_mask:z.number().int().optional(),service_start:z.string().optional(),service_end:z.string().optional(),
      required_staff_count:z.number().int().optional(),required_qualifications:z.array(z.string()).optional(),
      control_interval_minutes:z.number().int().optional(),reaction_time_minutes:z.number().int().optional(),
      documentation_required:z.boolean().default(false),valid_from:z.string().optional(),valid_to:z.string().optional(),
    }).strict().parse(req.body);
    const result=await query(`INSERT INTO contract_service_positions(tenant_id,contract_id,position_number,title,description,service_model,unit,quantity,weekday_mask,service_start,service_end,required_staff_count,required_qualifications,control_interval_minutes,reaction_time_minutes,documentation_required,valid_from,valid_to)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING *`,
      [req.user!.tenantId,req.params.id,body.position_number??null,body.title,body.description??null,body.service_model,body.unit,
       body.quantity??null,body.weekday_mask??null,body.service_start??null,body.service_end??null,body.required_staff_count??null,
       body.required_qualifications??null,body.control_interval_minutes??null,body.reaction_time_minutes??null,
       body.documentation_required,body.valid_from??null,body.valid_to??null]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.post('/contracts/:id/slas',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({
      name:z.string().min(2).max(160),category:z.string().min(2).max(80),target_value:z.number(),unit:z.string().max(40),
      measurement_method:z.string().min(2).max(120),start_trigger:z.string().min(2).max(120),end_trigger:z.string().min(2).max(120),
      service_calendar:z.string().max(120).optional(),tolerance_value:z.number().optional(),escalation_levels:z.array(z.any()).default([]),
      service_position_id:uuid.nullable().optional(),site_id:uuid.nullable().optional(),active:z.boolean().default(true),
    }).strict().parse(req.body);
    const result=await query(`INSERT INTO contract_sla_definitions(tenant_id,contract_id,service_position_id,site_id,name,category,target_value,unit,measurement_method,start_trigger,end_trigger,service_calendar,tolerance_value,escalation_levels,active)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
      [req.user!.tenantId,req.params.id,body.service_position_id??null,body.site_id??null,body.name,body.category,body.target_value,
       body.unit,body.measurement_method,body.start_trigger,body.end_trigger,body.service_calendar??null,body.tolerance_value??null,
       JSON.stringify(body.escalation_levels),body.active]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.post('/contracts/:id/sla-events',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({
      sla_definition_id:uuid,site_id:uuid.nullable().optional(),period_start:z.string(),period_end:z.string(),
      measured_value:z.number().optional(),target_value:z.number(),deviation:z.number().optional(),
      status:z.enum(['met','at_risk','violated','incomplete_data','not_measurable','suspended','not_applicable']),
      data_basis:z.string().min(2).max(200),source_reference:z.record(z.string(),z.unknown()).default({}),
    }).strict().parse(req.body);
    const result=await query(`INSERT INTO contract_sla_events(tenant_id,contract_id,sla_definition_id,site_id,period_start,period_end,measured_value,target_value,deviation,status,data_basis,source_reference)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [req.user!.tenantId,req.params.id,body.sla_definition_id,body.site_id??null,body.period_start,body.period_end,
       body.measured_value??null,body.target_value,body.deviation??null,body.status,body.data_basis,JSON.stringify(body.source_reference)]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.post('/contracts/:id/changes',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({change_type:z.string().min(2).max(80),description:z.string().min(3).max(4000),from_version_id:uuid.nullable().optional(),to_version_id:uuid.nullable().optional()}).strict().parse(req.body);
    const result=await query(`INSERT INTO contract_changes(tenant_id,contract_id,from_version_id,to_version_id,change_type,description,requested_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [req.user!.tenantId,req.params.id,body.from_version_id??null,body.to_version_id??null,body.change_type,body.description,req.user!.id]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.post('/contracts/:id/deadlines',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({deadline_type:z.string().min(2).max(80),due_on:z.string(),reminder_days:z.array(z.number().int()).default([30,14,7]),responsible_user_id:uuid.nullable().optional()}).strict().parse(req.body);
    const result=await query(`INSERT INTO contract_deadlines(tenant_id,contract_id,deadline_type,due_on,reminder_days,responsible_user_id) VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,
      [req.user!.tenantId,req.params.id,body.deadline_type,body.due_on,body.reminder_days,body.responsible_user_id??null]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

export const contractsRouter=router;

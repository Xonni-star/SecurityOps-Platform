import {Router} from 'express';
import {z} from 'zod';
import {query} from '../db/pool.js';
import {requireAuth,requireCsrf,requirePermission} from '../middleware/auth.js';
import {recordAudit} from '../services/audit.js';
import type {PermissionScope} from '../types/authorization.js';

const router=Router();
const scopes:PermissionScope[]=['tenant','site','system'];
const uuid=z.string().uuid();
const read='billing:read';
const write='billing:write';
const review='billing:review';
const approve='billing:approve';
const exportp='billing:export';

router.use((req,res,next)=>/^\/billing/.test(req.path)
  ?requireAuth(req,res,()=>['POST','PATCH','PUT','DELETE'].includes(req.method)?requireCsrf(req,res,next):next())
  :next());

router.get('/billing/dashboard',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const periods=await query<{count:number}>(`SELECT count(*)::int count FROM billing_periods WHERE tenant_id=$1`,[req.user!.tenantId]);
    const positions=await query<{count:number}>(`SELECT count(*)::int count FROM billing_positions WHERE tenant_id=$1`,[req.user!.tenantId]);
    const billable=await query<{count:number}>(`SELECT count(*)::int count FROM billing_positions WHERE tenant_id=$1 AND status='billable'`,[req.user!.tenantId]);
    const approved=await query<{count:number}>(`SELECT count(*)::int count FROM billing_positions WHERE tenant_id=$1 AND status='approved'`,[req.user!.tenantId]);
    const exported=await query<{count:number}>(`SELECT count(*)::int count FROM billing_positions WHERE tenant_id=$1 AND status='exported'`,[req.user!.tenantId]);
    const amount=await query<{sum:string|null}>(`SELECT COALESCE(sum(amount),0)::text sum FROM billing_positions WHERE tenant_id=$1 AND status IN ('approved','exported')`,[req.user!.tenantId]);
    res.json({kpis:{periods:Number(periods.rows[0]?.count??0),positions:Number(positions.rows[0]?.count??0),billable:Number(billable.rows[0]?.count??0),approved:Number(approved.rows[0]?.count??0),exported:Number(exported.rows[0]?.count??0),approved_amount:amount.rows[0]?.sum??'0'}});
  }catch(error){next(error);}
});

router.get('/billing/periods',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(`SELECT * FROM billing_periods WHERE tenant_id=$1 ORDER BY period_start DESC`,[req.user!.tenantId]);
    res.json({periods:result.rows});
  }catch(error){next(error);}
});

router.post('/billing/periods',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({customer_id:uuid,contract_id:uuid.nullable().optional(),period_start:z.string(),period_end:z.string()}).strict().parse(req.body);
    const result=await query(`INSERT INTO billing_periods(tenant_id,customer_id,contract_id,period_start,period_end) VALUES($1,$2,$3,$4,$5) RETURNING *`,
      [req.user!.tenantId,body.customer_id,body.contract_id??null,body.period_start,body.period_end]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.get('/billing/positions',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const periodId=typeof req.query.period_id==='string'?req.query.period_id:null;
    const values=[req.user!.tenantId];
    let where='tenant_id=$1';
    if(periodId){values.push(periodId);where+=' AND billing_period_id=$2';}
    const result=await query(`SELECT * FROM billing_positions WHERE ${where} ORDER BY created_at DESC`,values);
    res.json({positions:result.rows});
  }catch(error){next(error);}
});

router.post('/billing/positions',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({
      billing_period_id:uuid,customer_id:uuid,site_id:uuid.nullable().optional(),contract_id:uuid.nullable().optional(),
      service_type:z.string().min(2).max(120),description:z.string().min(3).max(4000),quantity:z.number(),unit:z.string().max(40),
      rate:z.number(),amount:z.number(),status:z.string().default('documented'),source_type:z.string().min(2).max(80),source_id:uuid.nullable().optional(),
    }).strict().parse(req.body);
    const result=await query(`INSERT INTO billing_positions(tenant_id,billing_period_id,customer_id,site_id,contract_id,service_type,description,quantity,unit,rate,amount,status,source_type,source_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
      [req.user!.tenantId,body.billing_period_id,body.customer_id,body.site_id??null,body.contract_id??null,body.service_type,body.description,
       body.quantity,body.unit,body.rate,body.amount,body.status,body.source_type,body.source_id??null]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.post('/billing/positions/:id/review',requirePermission(review,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(`UPDATE billing_positions SET status='reviewed',review_note=COALESCE($3,review_note),updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *`,[req.user!.tenantId,req.params.id,req.body?.note??null]);
    if(!result.rows[0]) throw Object.assign(new Error('Position nicht gefunden'),{status:404});
    res.json(result.rows[0]);
  }catch(error){next(error);}
});

router.post('/billing/positions/:id/approve',requirePermission(approve,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(`UPDATE billing_positions SET status='approved',approved_by=$3,approved_at=now(),updated_at=now() WHERE tenant_id=$1 AND id=$2 AND status IN ('reviewed','billable','documented') RETURNING *`,[req.user!.tenantId,req.params.id,req.user!.id]);
    if(!result.rows[0]) throw Object.assign(new Error('Position nicht freigabefähig'),{status:409});
    await recordAudit(req.user!.tenantId,req.user!.id,'billing.position_approved','billing_position',String(req.params.id),{});
    res.json(result.rows[0]);
  }catch(error){next(error);}
});

router.post('/billing/corrections',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({billing_position_id:uuid,correction_type:z.enum(['quantity','price','cancellation','credit','supplement']),reason:z.string().min(3).max(2000),original_value:z.number().optional(),corrected_value:z.number().optional()}).strict().parse(req.body);
    const result=await query(`INSERT INTO billing_corrections(tenant_id,billing_position_id,correction_type,reason,original_value,corrected_value,requested_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [req.user!.tenantId,body.billing_position_id,body.correction_type,body.reason,body.original_value??null,body.corrected_value??null,req.user!.id]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.get('/billing/rates',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(`SELECT * FROM billing_rate_rules WHERE tenant_id=$1 ORDER BY valid_from DESC`,[req.user!.tenantId]);
    res.json({rates:result.rows});
  }catch(error){next(error);}
});

router.post('/billing/rates',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({customer_id:uuid,contract_id:uuid.nullable().optional(),site_id:uuid.nullable().optional(),service_type:z.string().min(2).max(120),billing_model:z.enum(['hourly','flat','shift','unit','additional']),rate:z.number(),unit:z.string().max(40),currency:z.string().max(8).default('EUR'),valid_from:z.string(),valid_to:z.string().optional(),rounding_rule:z.string().max(120).optional(),active:z.boolean().default(true)}).strict().parse(req.body);
    const result=await query(`INSERT INTO billing_rate_rules(tenant_id,customer_id,contract_id,site_id,service_type,billing_model,rate,unit,currency,valid_from,valid_to,rounding_rule,active)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [req.user!.tenantId,body.customer_id,body.contract_id??null,body.site_id??null,body.service_type,body.billing_model,body.rate,body.unit,body.currency,body.valid_from,body.valid_to??null,body.rounding_rule??null,body.active]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.post('/billing/exports',requirePermission(exportp,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({billing_period_id:uuid,export_format:z.string().min(2).max(40)}).strict().parse(req.body);
    const period=await query(`SELECT id FROM billing_periods WHERE tenant_id=$1 AND id=$2`,[req.user!.tenantId,body.billing_period_id]);
    if(!period.rows[0]) throw Object.assign(new Error('Periode nicht gefunden'),{status:404});
    const positions=await query(`SELECT count(*)::int count FROM billing_positions WHERE tenant_id=$1 AND billing_period_id=$2 AND status='approved'`,[req.user!.tenantId,body.billing_period_id]);
    const result=await query(`INSERT INTO billing_exports(tenant_id,billing_period_id,export_format,position_count,created_by) VALUES($1,$2,$3,$4,$5) RETURNING *`,
      [req.user!.tenantId,body.billing_period_id,body.export_format,Number(positions.rows[0]?.count??0),req.user!.id]);
    await query(`UPDATE billing_positions SET status='exported',updated_at=now() WHERE tenant_id=$1 AND billing_period_id=$2 AND status='approved'`,[req.user!.tenantId,body.billing_period_id]);
    await query(`UPDATE billing_periods SET status='exported',exported_at=now() WHERE tenant_id=$1 AND id=$2`,[req.user!.tenantId,body.billing_period_id]);
    await recordAudit(req.user!.tenantId,req.user!.id,'billing.exported','billing_export',String(result.rows[0].id),{period_id:body.billing_period_id});
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

export const billingRouter=router;

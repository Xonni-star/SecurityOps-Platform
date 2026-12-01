import {Router} from 'express';
import {z} from 'zod';
import {query} from '../db/pool.js';
import {requireAuth,requireCsrf,requirePermission} from '../middleware/auth.js';
import {recordAudit} from '../services/audit.js';
import type {PermissionScope} from '../types/authorization.js';

const router=Router();
const scopes:PermissionScope[]=['tenant','site','system'];
const uuid=z.string().uuid();
const read='workforce:read';
const write='workforce:write';

router.use((req,res,next)=>/^\/workforce/.test(req.path)
  ?requireAuth(req,res,()=>['POST','PATCH','PUT','DELETE'].includes(req.method)?requireCsrf(req,res,next):next())
  :next());

router.get('/workforce/dashboard',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const employees=await query<{count:number}>(`SELECT count(*)::int count FROM employees WHERE tenant_id=$1`,[req.user!.tenantId]);
    const absences=await query<{count:number}>(`SELECT count(*)::int count FROM employee_absences WHERE tenant_id=$1 AND starts_at <= now() AND ends_at >= now()`,[req.user!.tenantId]);
    const shifts=await query<{count:number}>(`SELECT count(*)::int count FROM schedule_shifts WHERE tenant_id=$1 AND starts_at >= now() AND starts_at <= now() + interval '7 days'`,[req.user!.tenantId]);
    const assignments=await query<{count:number}>(`SELECT count(*)::int count FROM schedule_assignments sa JOIN schedule_shifts ss ON ss.tenant_id=sa.tenant_id AND ss.id=sa.shift_id WHERE sa.tenant_id=$1 AND ss.starts_at >= now() AND ss.starts_at <= now() + interval '7 days'`,[req.user!.tenantId]);
    const demands=await query<{count:number}>(`SELECT count(*)::int count FROM workforce_demands WHERE tenant_id=$1 AND status NOT IN ('filled','closed')`,[req.user!.tenantId]);
    const risks=await query<{count:number}>(`SELECT count(*)::int count FROM workforce_risk_events WHERE tenant_id=$1 AND status='open'`,[req.user!.tenantId]);
    const quals=await query<{count:number}>(`SELECT count(*)::int count FROM employee_qualifications WHERE tenant_id=$1 AND valid_until IS NOT NULL AND valid_until <= (current_date + interval '30 days')`,[req.user!.tenantId]);
    res.json({kpis:{employees:Number(employees.rows[0]?.count??0),absences:Number(absences.rows[0]?.count??0),shifts_7d:Number(shifts.rows[0]?.count??0),assignments_7d:Number(assignments.rows[0]?.count??0),open_demands:Number(demands.rows[0]?.count??0),open_risks:Number(risks.rows[0]?.count??0),expiring_qualifications:Number(quals.rows[0]?.count??0)}});
  }catch(error){next(error);}
});

router.get('/workforce/availability',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(
      `SELECT e.id,e.name,e.title,
        (SELECT count(*)::int FROM employee_absences a WHERE a.tenant_id=e.tenant_id AND a.employee_id=e.id AND a.starts_at <= now() AND a.ends_at >= now()) AS absent_now,
        (SELECT count(*)::int FROM schedule_assignments sa JOIN schedule_shifts ss ON ss.tenant_id=sa.tenant_id AND ss.id=sa.shift_id WHERE sa.tenant_id=e.tenant_id AND sa.employee_id=e.id AND ss.starts_at >= now() AND ss.starts_at <= now() + interval '7 days') AS shifts_7d
       FROM employees e WHERE e.tenant_id=$1 ORDER BY e.name LIMIT 500`,
      [req.user!.tenantId]);
    res.json({employees:result.rows});
  }catch(error){next(error);}
});

router.get('/workforce/demands',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(`SELECT * FROM workforce_demands WHERE tenant_id=$1 ORDER BY created_at DESC`,[req.user!.tenantId]);
    res.json({demands:result.rows});
  }catch(error){next(error);}
});

router.post('/workforce/demands',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({
      title:z.string().min(2).max(200),required_staff_count:z.number().int().positive().default(1),
      required_qualifications:z.array(z.string()).default([]),starts_at:z.string(),ends_at:z.string(),
      customer_id:uuid.nullable().optional(),site_id:uuid.nullable().optional(),contract_id:uuid.nullable().optional(),
      priority:z.enum(['low','normal','high','critical']).default('normal'),
    }).strict().parse(req.body);
    const result=await query(`INSERT INTO workforce_demands(tenant_id,title,required_staff_count,required_qualifications,starts_at,ends_at,customer_id,site_id,contract_id,priority,created_by)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [req.user!.tenantId,body.title,body.required_staff_count,body.required_qualifications,body.starts_at,body.ends_at,
       body.customer_id??null,body.site_id??null,body.contract_id??null,body.priority,req.user!.id]);
    await recordAudit(req.user!.tenantId,req.user!.id,'workforce.demand_created','workforce_demand',String(result.rows[0].id),{});
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.get('/workforce/risks',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(`SELECT * FROM workforce_risk_events WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 200`,[req.user!.tenantId]);
    res.json({risks:result.rows});
  }catch(error){next(error);}
});

router.post('/workforce/risks',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({risk_type:z.string().min(2).max(120),severity:z.enum(['info','observation','elevated','critical']),site_id:uuid.nullable().optional(),details:z.record(z.string(),z.unknown()).default({})}).strict().parse(req.body);
    const result=await query(`INSERT INTO workforce_risk_events(tenant_id,risk_type,severity,site_id,details) VALUES($1,$2,$3,$4,$5) RETURNING *`,
      [req.user!.tenantId,body.risk_type,body.severity,body.site_id??null,JSON.stringify(body.details)]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

export const workforceRouter=router;

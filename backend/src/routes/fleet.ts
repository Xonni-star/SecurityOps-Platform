import {Router} from 'express';
import {z} from 'zod';
import {query} from '../db/pool.js';
import {requireAuth,requireCsrf,requirePermission} from '../middleware/auth.js';
import type {PermissionScope} from '../types/authorization.js';

const router=Router();
const scopes:PermissionScope[]=['tenant','site','system'];
const uuid=z.string().uuid();
const read='fleet:read';
const write='fleet:write';
const assign='fleet:assign';
const maint='fleet:maintenance';

router.use((req,res,next)=>/^\/fleet/.test(req.path)
  ?requireAuth(req,res,()=>['POST','PATCH','PUT','DELETE'].includes(req.method)?requireCsrf(req,res,next):next())
  :next());

router.get('/fleet/dashboard',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const vehicles=await query<{count:number}>(`SELECT count(*)::int count FROM fleet_vehicles WHERE tenant_id=$1`,[req.user!.tenantId]);
    const available=await query<{count:number}>(`SELECT count(*)::int count FROM fleet_vehicles WHERE tenant_id=$1 AND status='available'`,[req.user!.tenantId]);
    const assigned=await query<{count:number}>(`SELECT count(*)::int count FROM fleet_vehicles WHERE tenant_id=$1 AND status='assigned'`,[req.user!.tenantId]);
    const maintenance=await query<{count:number}>(`SELECT count(*)::int count FROM fleet_vehicles WHERE tenant_id=$1 AND status='maintenance'`,[req.user!.tenantId]);
    const defects=await query<{count:number}>(`SELECT count(*)::int count FROM fleet_vehicle_defects WHERE tenant_id=$1 AND status NOT IN ('resolved','closed')`,[req.user!.tenantId]);
    const inspections=await query<{count:number}>(`SELECT count(*)::int count FROM fleet_vehicle_inspections WHERE tenant_id=$1 AND due_at <= current_date AND completed_at IS NULL`,[req.user!.tenantId]);
    const equipment=await query<{count:number}>(`SELECT count(*)::int count FROM fleet_equipment WHERE tenant_id=$1`,[req.user!.tenantId]);
    res.json({kpis:{vehicles:Number(vehicles.rows[0]?.count??0),available:Number(available.rows[0]?.count??0),assigned:Number(assigned.rows[0]?.count??0),maintenance:Number(maintenance.rows[0]?.count??0),open_defects:Number(defects.rows[0]?.count??0),due_inspections:Number(inspections.rows[0]?.count??0),equipment:Number(equipment.rows[0]?.count??0)}});
  }catch(error){next(error);}
});

router.get('/fleet/vehicles',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(`SELECT * FROM fleet_vehicles WHERE tenant_id=$1 ORDER BY internal_number`,[req.user!.tenantId]);
    res.json({vehicles:result.rows});
  }catch(error){next(error);}
});

router.post('/fleet/vehicles',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({internal_number:z.string().min(2).max(80),license_plate:z.string().max(40).optional(),manufacturer:z.string().max(120).optional(),model:z.string().max(120).optional(),vehicle_type:z.string().max(80).default('car'),mileage:z.number().int().optional(),location:z.string().max(160).optional(),owner_type:z.string().max(40).default('owned'),responsible_user_id:uuid.nullable().optional(),notes:z.string().max(4000).optional()}).strict().parse(req.body);
    const result=await query(`INSERT INTO fleet_vehicles(tenant_id,internal_number,license_plate,manufacturer,model,vehicle_type,mileage,location,owner_type,responsible_user_id,notes) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [req.user!.tenantId,body.internal_number,body.license_plate??null,body.manufacturer??null,body.model??null,body.vehicle_type,body.mileage??null,body.location??null,body.owner_type,body.responsible_user_id??null,body.notes??null]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.post('/fleet/vehicles/:id/status',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({status:z.enum(['available','assigned','reserved','maintenance','repair_required','locked','out_of_service','retired'])}).strict().parse(req.body);
    const result=await query(`UPDATE fleet_vehicles SET status=$3,updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *`,[req.user!.tenantId,req.params.id,body.status]);
    if(!result.rows[0]) throw Object.assign(new Error('Fahrzeug nicht gefunden'),{status:404});
    res.json(result.rows[0]);
  }catch(error){next(error);}
});

router.get('/fleet/assignments',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(`SELECT * FROM fleet_vehicle_assignments WHERE tenant_id=$1 ORDER BY starts_at DESC`,[req.user!.tenantId]);
    res.json({assignments:result.rows});
  }catch(error){next(error);}
});

router.post('/fleet/assignments',requirePermission(assign,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({vehicle_id:uuid,employee_id:uuid.nullable().optional(),site_id:uuid.nullable().optional(),starts_at:z.string(),ends_at:z.string().optional(),mileage_start:z.number().int().optional(),handover_note:z.string().max(2000).optional()}).strict().parse(req.body);
    const result=await query(`INSERT INTO fleet_vehicle_assignments(tenant_id,vehicle_id,employee_id,site_id,starts_at,ends_at,mileage_start,handover_note) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [req.user!.tenantId,body.vehicle_id,body.employee_id??null,body.site_id??null,body.starts_at,body.ends_at??null,body.mileage_start??null,body.handover_note??null]);
    await query(`UPDATE fleet_vehicles SET status='assigned',updated_at=now() WHERE tenant_id=$1 AND id=$2`,[req.user!.tenantId,body.vehicle_id]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.get('/fleet/bookings',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(`SELECT * FROM fleet_vehicle_bookings WHERE tenant_id=$1 ORDER BY starts_at DESC`,[req.user!.tenantId]);
    res.json({bookings:result.rows});
  }catch(error){next(error);}
});

router.post('/fleet/bookings',requirePermission(assign,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({vehicle_id:uuid,employee_id:uuid.nullable().optional(),site_id:uuid.nullable().optional(),starts_at:z.string(),ends_at:z.string(),purpose:z.string().max(500).optional()}).strict().parse(req.body);
    const result=await query(`INSERT INTO fleet_vehicle_bookings(tenant_id,vehicle_id,employee_id,site_id,starts_at,ends_at,purpose) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [req.user!.tenantId,body.vehicle_id,body.employee_id??null,body.site_id??null,body.starts_at,body.ends_at,body.purpose??null]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.post('/fleet/handovers',requirePermission(assign,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({vehicle_id:uuid,employee_id:uuid.nullable().optional(),handover_type:z.enum(['handover','return']),mileage:z.number().int().optional(),fuel_level:z.number().optional(),condition_note:z.string().max(2000).optional(),damage_note:z.string().max(2000).optional()}).strict().parse(req.body);
    const result=await query(`INSERT INTO fleet_vehicle_handovers(tenant_id,vehicle_id,employee_id,handover_type,mileage,fuel_level,condition_note,damage_note,confirmed_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [req.user!.tenantId,body.vehicle_id,body.employee_id??null,body.handover_type,body.mileage??null,body.fuel_level??null,body.condition_note??null,body.damage_note??null,req.user!.id]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.get('/fleet/maintenance',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(`SELECT * FROM fleet_vehicle_maintenance WHERE tenant_id=$1 ORDER BY COALESCE(planned_at,created_at) DESC`,[req.user!.tenantId]);
    res.json({maintenance:result.rows});
  }catch(error){next(error);}
});

router.post('/fleet/maintenance',requirePermission(maint,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({vehicle_id:uuid,maintenance_type:z.string().min(2).max(120),planned_at:z.string().optional(),mileage:z.number().int().optional(),workshop:z.string().max(160).optional(),note:z.string().max(2000).optional(),cost:z.number().optional()}).strict().parse(req.body);
    const result=await query(`INSERT INTO fleet_vehicle_maintenance(tenant_id,vehicle_id,maintenance_type,planned_at,mileage,workshop,note,cost) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [req.user!.tenantId,body.vehicle_id,body.maintenance_type,body.planned_at??null,body.mileage??null,body.workshop??null,body.note??null,body.cost??null]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.get('/fleet/inspections',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(`SELECT * FROM fleet_vehicle_inspections WHERE tenant_id=$1 ORDER BY due_at`,[req.user!.tenantId]);
    res.json({inspections:result.rows});
  }catch(error){next(error);}
});

router.post('/fleet/inspections',requirePermission(maint,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({vehicle_id:uuid,inspection_type:z.string().min(2).max(120),due_at:z.string(),completed_at:z.string().optional(),result:z.enum(['passed','failed','pending']).optional(),evidence_reference:z.string().max(500).optional()}).strict().parse(req.body);
    const result=await query(`INSERT INTO fleet_vehicle_inspections(tenant_id,vehicle_id,inspection_type,due_at,completed_at,result,evidence_reference) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [req.user!.tenantId,body.vehicle_id,body.inspection_type,body.due_at,body.completed_at??null,body.result??null,body.evidence_reference??null]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.get('/fleet/defects',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(`SELECT * FROM fleet_vehicle_defects WHERE tenant_id=$1 ORDER BY reported_at DESC`,[req.user!.tenantId]);
    res.json({defects:result.rows});
  }catch(error){next(error);}
});

router.post('/fleet/defects',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({vehicle_id:uuid,defect_type:z.string().min(2).max(120),severity:z.enum(['low','medium','high','critical']),description:z.string().min(3).max(4000),safety_relevant:z.boolean().default(false)}).strict().parse(req.body);
    const result=await query(`INSERT INTO fleet_vehicle_defects(tenant_id,vehicle_id,defect_type,severity,description,safety_relevant,reported_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [req.user!.tenantId,body.vehicle_id,body.defect_type,body.severity,body.description,body.safety_relevant,req.user!.id]);
    if(body.safety_relevant){
      await query(`UPDATE fleet_vehicles SET status='locked',updated_at=now() WHERE tenant_id=$1 AND id=$2`,[req.user!.tenantId,body.vehicle_id]);
    }
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.get('/fleet/equipment',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(`SELECT * FROM fleet_equipment WHERE tenant_id=$1 ORDER BY inventory_number`,[req.user!.tenantId]);
    res.json({equipment:result.rows});
  }catch(error){next(error);}
});

router.post('/fleet/equipment',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({inventory_number:z.string().min(2).max(80),name:z.string().min(2).max(200),category:z.string().min(2).max(120),manufacturer:z.string().max(120).optional(),model:z.string().max(120).optional(),serial_number:z.string().max(160).optional(),location:z.string().max(160).optional(),site_id:uuid.nullable().optional()}).strict().parse(req.body);
    const result=await query(`INSERT INTO fleet_equipment(tenant_id,inventory_number,name,category,manufacturer,model,serial_number,location,site_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [req.user!.tenantId,body.inventory_number,body.name,body.category,body.manufacturer??null,body.model??null,body.serial_number??null,body.location??null,body.site_id??null]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.post('/fleet/equipment/assignments',requirePermission(assign,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({equipment_id:uuid,employee_id:uuid.nullable().optional(),site_id:uuid.nullable().optional(),starts_at:z.string().optional(),ends_at:z.string().optional()}).strict().parse(req.body);
    const result=await query(`INSERT INTO fleet_equipment_assignments(tenant_id,equipment_id,employee_id,site_id,starts_at,ends_at) VALUES($1,$2,$3,$4,COALESCE($5,now()),$6) RETURNING *`,
      [req.user!.tenantId,body.equipment_id,body.employee_id??null,body.site_id??null,body.starts_at??null,body.ends_at??null]);
    await query(`UPDATE fleet_equipment SET status='assigned',updated_at=now() WHERE tenant_id=$1 AND id=$2`,[req.user!.tenantId,body.equipment_id]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

export const fleetRouter=router;

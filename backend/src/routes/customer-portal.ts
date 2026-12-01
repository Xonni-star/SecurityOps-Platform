import {Router,Request} from 'express';
import {z} from 'zod';
import {query} from '../db/pool.js';
import {requireAuth,requireCsrf,requirePermission} from '../middleware/auth.js';
import type {PermissionScope} from '../types/authorization.js';
import {recordAudit} from '../services/audit.js';
import {portalIdentities} from './customer-report-center.js';
import {dmsStorage} from './dms.js';

const router=Router();
const scopes:PermissionScope[]=["tenant","site","system"];
const uuidSchema=z.string().uuid();

router.use((req,res,next)=>/^\/customer-portal/.test(req.path)
  ?requireAuth(req,res,()=>['POST','PATCH','PUT','DELETE'].includes(req.method)?requireCsrf(req,res,next):next())
  :next());

async function portalCustomerIds(req:Request):Promise<string[]>{
  const identities=await portalIdentities(req);
  if(identities.some(i=>i.internal)) {
    const requested=req.query.customer_id;
    return typeof requested==='string'&&uuidSchema.safeParse(requested).success?[requested]:[];
  }
  return identities.map(i=>i.customerId!).filter(Boolean);
}
async function portalSiteIds(req:Request):Promise<string[]>{
  const identities=await portalIdentities(req);
  if(identities.some(i=>i.internal)) return [];
  const allowed=new Set<string>();
  for(const id of identities) for(const site of id.siteIds) allowed.add(site);
  return Array.from(allowed);
}

router.get('/customer-portal/dashboard',requirePermission('customer_portal:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const customerIds=await portalCustomerIds(req);
    if(!customerIds.length){res.json({kpis:{},recent:[],activities:[]});return;}
    const siteIds=await portalSiteIds(req);
    const reports=await query<{count:number}>(
      `SELECT count(*)::int AS count FROM customer_report_releases WHERE tenant_id=$1 AND customer_id=ANY($2::uuid[]) AND status IN ('approved','sent')`,
      [req.user!.tenantId,customerIds]);
    const docs=await query<{count:number}>(
      `SELECT count(*)::int AS count FROM dms_documents WHERE tenant_id=$1 AND customer_id=ANY($2::uuid[]) AND approval_status='approved'`,
      [req.user!.tenantId,customerIds]);
    const incidents=await query<{count:number}>(
      `SELECT count(*)::int AS count FROM incidents WHERE tenant_id=$1 AND customer_id=ANY($2::uuid[]) AND status='completed'`,
      [req.user!.tenantId,customerIds]);
    const measures=await query<{count:number}>(
      `SELECT count(*)::int AS count FROM operations_measures WHERE tenant_id=$1 AND customer_id=ANY($2::uuid[]) AND status NOT IN ('completed','cancelled')`,
      [req.user!.tenantId,customerIds]);
    const tickets=await query<{count:number}>(
      `SELECT count(*)::int AS count FROM customer_portal_tickets WHERE tenant_id=$1 AND customer_id=ANY($2::uuid[]) AND status NOT IN ('completed','closed')`,
      [req.user!.tenantId,customerIds]);
    const unread=await query<{count:number}>(
      `SELECT count(*)::int AS count FROM notifications WHERE tenant_id=$1 AND user_id=$2 AND read_at IS NULL`,
      [req.user!.tenantId,req.user!.id]);
    const recentReports=await query(
      `SELECT id,title,report_number,approved_at FROM customer_report_releases WHERE tenant_id=$1 AND customer_id=ANY($2::uuid[]) AND status IN ('approved','sent') ORDER BY approved_at DESC LIMIT 5`,
      [req.user!.tenantId,customerIds]);
    const recentDocs=await query(
      `SELECT id,title,customer_document_category,updated_at FROM dms_documents WHERE tenant_id=$1 AND customer_id=ANY($2::uuid[]) AND approval_status='approved' ORDER BY updated_at DESC LIMIT 5`,
      [req.user!.tenantId,customerIds]);
    const recentIncidents=await query(
      `SELECT id,incident_number,description,status,created_at FROM incidents WHERE tenant_id=$1 AND customer_id=ANY($2::uuid[]) AND status='completed' ORDER BY created_at DESC LIMIT 5`,
      [req.user!.tenantId,customerIds]);
    res.json({
      kpis:{
        objects:siteIds.length,reports:Number(reports.rows[0]?.count??0),documents:Number(docs.rows[0]?.count??0),
        incidents:Number(incidents.rows[0]?.count??0),measures:Number(measures.rows[0]?.count??0),
        tickets:Number(tickets.rows[0]?.count??0),unread:Number(unread.rows[0]?.count??0),
      },
      recent_reports:recentReports.rows,
      recent_documents:recentDocs.rows,
      recent_incidents:recentIncidents.rows,
    });
  }catch(error){next(error);}
});

router.get('/customer-portal/profile',requirePermission('customer_portal:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const customerIds=await portalCustomerIds(req);
    const customers=await query(
      `SELECT id,name,street,house_number,postal_code,city,contact_person FROM customers WHERE tenant_id=$1 AND id=ANY($2::uuid[])`,
      [req.user!.tenantId,customerIds]);
    res.json({customers:customers.rows});
  }catch(error){next(error);}
});

router.get('/customer-portal/sites',requirePermission('customer_portal:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const siteIds=await portalSiteIds(req);
    const result=await query(
      `SELECT id,name,site_number,address,street,house_number,postal_code,city,status,contact_person FROM sites WHERE tenant_id=$1 AND id=ANY($2::uuid[]) ORDER BY name`,
      [req.user!.tenantId,siteIds.length?siteIds:['00000000-0000-0000-0000-000000000000']]);
    res.json({sites:result.rows});
  }catch(error){next(error);}
});

router.get('/customer-portal/documents',requirePermission('customer_portal:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const customerIds=await portalCustomerIds(req);
    const result=await query(
      `SELECT id,title,description,document_number,document_type,customer_document_category,approval_status,updated_at FROM dms_documents
       WHERE tenant_id=$1 AND customer_id=ANY($2::uuid[]) AND approval_status='approved'
       ORDER BY updated_at DESC LIMIT 200`,
      [req.user!.tenantId,customerIds]);
    res.json({documents:result.rows});
  }catch(error){next(error);}
});

router.get('/customer-portal/documents/:id/download',requirePermission('customer_portal:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const customerIds=await portalCustomerIds(req);
    const id=req.params.id;
    const doc=await query(
      `SELECT d.*, (SELECT v.object_key FROM dms_versions v WHERE v.tenant_id=d.tenant_id AND v.document_id=d.id ORDER BY v.version_no DESC LIMIT 1) AS object_key,
        (SELECT v.content_type FROM dms_versions v WHERE v.tenant_id=d.tenant_id AND v.document_id=d.id ORDER BY v.version_no DESC LIMIT 1) AS content_type,
        (SELECT v.original_filename FROM dms_versions v WHERE v.tenant_id=d.tenant_id AND v.document_id=d.id ORDER BY v.version_no DESC LIMIT 1) AS original_filename
       FROM dms_documents d WHERE tenant_id=$1 AND id=$2 AND customer_id=ANY($3::uuid[]) AND approval_status='approved'`,
      [req.user!.tenantId,id,customerIds]);
    const row=doc.rows[0];
    if(!row||!row.object_key) throw Object.assign(new Error('Dokument nicht gefunden'),{status:404});
    const blob=await dmsStorage.get(String(row.object_key));
    res.type(String(row.content_type??'application/octet-stream'))
      .set('content-disposition',`attachment; filename="${String(row.original_filename??row.title??'dokument')}"`)
      .send(blob);
  }catch(error){next(error);}
});

router.get('/customer-portal/published-incidents',requirePermission('customer_portal:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const requested=typeof req.query.customer_id==='string'?req.query.customer_id:null;
    const identities=await portalIdentities(req,requested);
    const internal=identities.some(i=>i.internal);
    if(!internal && requested && !identities.some(i=>i.customerId===requested))
      throw Object.assign(new Error('Kein Zugriff auf diesen Kunden'),{status:403});
    const customerIds=internal
      ?(requested?[requested]:await portalCustomerIds(req))
      :identities.map(i=>i.customerId!).filter(Boolean);
    const result=await query(
      `SELECT id,incident_number,description,status,created_at,closed_at FROM incidents
       WHERE tenant_id=$1 AND customer_id=ANY($2::uuid[]) AND status='completed'
       ORDER BY created_at DESC LIMIT 200`,
      [req.user!.tenantId,customerIds]);
    res.json({incidents:result.rows});
  }catch(error){next(error);}
});

router.get('/customer-portal/measures',requirePermission('customer_portal:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const customerIds=await portalCustomerIds(req);
    const result=await query(
      `SELECT id,title,description,status,priority,created_at,due_date FROM operations_measures
       WHERE tenant_id=$1 AND customer_id=ANY($2::uuid[]) ORDER BY created_at DESC LIMIT 200`,
      [req.user!.tenantId,customerIds]);
    res.json({measures:result.rows});
  }catch(error){next(error);}
});

router.get('/customer-portal/tickets',requirePermission('customer_portal:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const customerIds=await portalCustomerIds(req);
    const result=await query(
      `SELECT * FROM customer_portal_tickets WHERE tenant_id=$1 AND customer_id=ANY($2::uuid[]) ORDER BY created_at DESC`,
      [req.user!.tenantId,customerIds]);
    res.json({tickets:result.rows});
  }catch(error){next(error);}
});

router.post('/customer-portal/tickets',requirePermission('customer_portal:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({
      customer_id:uuidSchema,title:z.string().min(3).max(160),description:z.string().min(3).max(4000),
      category:z.string().max(80).default('general'),priority:z.enum(['low','normal','high','urgent']).default('normal'),
      site_id:uuidSchema.nullable().optional(),
    }).strict().parse(req.body);
    const customerIds=await portalCustomerIds(req);
    if(!customerIds.includes(body.customer_id)) throw Object.assign(new Error('Kein Zugriff auf diesen Kunden'),{status:403});
    const result=await query(
      `INSERT INTO customer_portal_tickets(tenant_id,customer_id,site_id,created_by_user_id,title,description,category,priority)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [req.user!.tenantId,body.customer_id,body.site_id??null,req.user!.id,body.title,body.description,body.category,body.priority]);
    await recordAudit(req.user!.tenantId,req.user!.id,'customer_portal.ticket_created','customer_portal_ticket',String(result.rows[0].id),{customer_id:body.customer_id});
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.get('/customer-portal/tickets/:id/messages',requirePermission('customer_portal:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const customerIds=await portalCustomerIds(req);
    const ticket=await query(`SELECT id FROM customer_portal_tickets WHERE tenant_id=$1 AND id=$2 AND customer_id=ANY($3::uuid[])`,
      [req.user!.tenantId,req.params.id,customerIds]);
    if(!ticket.rows[0]) throw Object.assign(new Error('Ticket nicht gefunden'),{status:404});
    const result=await query(
      `SELECT m.*,u.email AS sender_email FROM customer_portal_ticket_messages m JOIN users u ON u.tenant_id=m.tenant_id AND u.id=m.sender_user_id
       WHERE m.tenant_id=$1 AND m.ticket_id=$2 AND m.is_internal=false ORDER BY m.created_at`,
      [req.user!.tenantId,req.params.id]);
    res.json({messages:result.rows});
  }catch(error){next(error);}
});

router.post('/customer-portal/tickets/:id/messages',requirePermission('customer_portal:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({body:z.string().min(1).max(4000)}).strict().parse(req.body);
    const customerIds=await portalCustomerIds(req);
    const ticket=await query(`SELECT id FROM customer_portal_tickets WHERE tenant_id=$1 AND id=$2 AND customer_id=ANY($3::uuid[])`,
      [req.user!.tenantId,req.params.id,customerIds]);
    if(!ticket.rows[0]) throw Object.assign(new Error('Ticket nicht gefunden'),{status:404});
    const result=await query(
      `INSERT INTO customer_portal_ticket_messages(tenant_id,ticket_id,sender_user_id,body,is_internal)
       VALUES($1,$2,$3,$4,false) RETURNING *`,
      [req.user!.tenantId,req.params.id,req.user!.id,body.body]);
    await query(`UPDATE customer_portal_tickets SET updated_at=now() WHERE tenant_id=$1 AND id=$2`,[req.user!.tenantId,req.params.id]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.get('/customer-portal/notifications',requirePermission('customer_portal:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(
      `SELECT * FROM notifications WHERE tenant_id=$1 AND user_id=$2 ORDER BY created_at DESC LIMIT 100`,
      [req.user!.tenantId,req.user!.id]);
    res.json({notifications:result.rows});
  }catch(error){next(error);}
});

router.patch('/customer-portal/notifications/:id/read',requirePermission('customer_portal:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    await query(`UPDATE notifications SET read_at=now() WHERE tenant_id=$1 AND id=$2 AND user_id=$3`,
      [req.user!.tenantId,req.params.id,req.user!.id]);
    res.json({ok:true});
  }catch(error){next(error);}
});

router.get('/customer-portal/contacts',requirePermission('customer_portal:read',{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const customerIds=await portalCustomerIds(req);
    const result=await query(
      `SELECT id,name,contact_person,street,house_number,postal_code,city FROM customers WHERE tenant_id=$1 AND id=ANY($2::uuid[])`,
      [req.user!.tenantId,customerIds]);
    res.json({contacts:result.rows});
  }catch(error){next(error);}
});

export const customerPortalRouter=router;

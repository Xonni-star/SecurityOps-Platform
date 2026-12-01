import {Router} from 'express';
import {z} from 'zod';
import {query} from '../db/pool.js';
import {requireAuth,requireCsrf,requirePermission} from '../middleware/auth.js';
import {recordAudit} from '../services/audit.js';
import type {PermissionScope} from '../types/authorization.js';

const router=Router();
const scopes:PermissionScope[]=['tenant','site','system'];
const uuid=z.string().uuid();
const read='knowledge:read';
const write='knowledge:write';
const publish='knowledge:publish';
const ack='knowledge:acknowledge';

router.use((req,res,next)=>/^\/knowledge/.test(req.path)
  ?requireAuth(req,res,()=>['POST','PATCH','PUT','DELETE'].includes(req.method)?requireCsrf(req,res,next):next())
  :next());

router.get('/knowledge/dashboard',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const docs=await query<{count:number}>(`SELECT count(*)::int count FROM knowledge_documents WHERE tenant_id=$1`,[req.user!.tenantId]);
    const published=await query<{count:number}>(`SELECT count(*)::int count FROM knowledge_documents WHERE tenant_id=$1 AND status='published'`,[req.user!.tenantId]);
    const pending=await query<{count:number}>(`SELECT count(*)::int count FROM knowledge_acknowledgments WHERE tenant_id=$1 AND status IN ('assigned','opened','overdue')`,[req.user!.tenantId]);
    const overdue=await query<{count:number}>(`SELECT count(*)::int count FROM knowledge_acknowledgments WHERE tenant_id=$1 AND status='overdue'`,[req.user!.tenantId]);
    const articles=await query<{count:number}>(`SELECT count(*)::int count FROM knowledge_articles WHERE tenant_id=$1`,[req.user!.tenantId]);
    res.json({kpis:{documents:Number(docs.rows[0]?.count??0),published:Number(published.rows[0]?.count??0),pending_acknowledgments:Number(pending.rows[0]?.count??0),overdue:Number(overdue.rows[0]?.count??0),articles:Number(articles.rows[0]?.count??0)}});
  }catch(error){next(error);}
});

router.get('/knowledge/documents',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(`SELECT * FROM knowledge_documents WHERE tenant_id=$1 ORDER BY updated_at DESC`,[req.user!.tenantId]);
    res.json({documents:result.rows});
  }catch(error){next(error);}
});

router.post('/knowledge/documents',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({document_number:z.string().min(2).max(80),title:z.string().min(3).max(200),description:z.string().max(4000).optional(),category:z.string().min(2).max(120),document_type:z.string().max(80).default('instruction'),department:z.string().max(120).optional(),confidentiality:z.enum(['public','internal','confidential','restricted']).default('internal'),valid_from:z.string().optional(),valid_until:z.string().optional(),review_interval_days:z.number().int().optional()}).strict().parse(req.body);
    const result=await query(`INSERT INTO knowledge_documents(tenant_id,document_number,title,description,category,document_type,department,confidentiality,valid_from,valid_until,review_interval_days,created_by)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [req.user!.tenantId,body.document_number,body.title,body.description??null,body.category,body.document_type,body.department??null,body.confidentiality,body.valid_from??null,body.valid_until??null,body.review_interval_days??null,req.user!.id]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.post('/knowledge/documents/:id/versions',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({version_no:z.number().int().positive(),change_summary:z.string().max(2000).optional(),file_reference:z.string().max(500).optional(),checksum:z.string().max(128).optional()}).strict().parse(req.body);
    const result=await query(`INSERT INTO knowledge_versions(tenant_id,document_id,version_no,change_summary,file_reference,checksum,created_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [req.user!.tenantId,req.params.id,body.version_no,body.change_summary??null,body.file_reference??null,body.checksum??null,req.user!.id]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

router.post('/knowledge/documents/:id/publish',requirePermission(publish,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({version_id:uuid,requires_acknowledgment:z.boolean().default(true),acknowledgment_due_days:z.number().int().positive().default(14),target_scope:z.string().max(80).default('all')}).strict().parse(req.body);
    const pub=await query(`INSERT INTO knowledge_publications(tenant_id,document_id,version_id,published_by,requires_acknowledgment,acknowledgment_due_days,target_scope) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [req.user!.tenantId,req.params.id,body.version_id,req.user!.id,body.requires_acknowledgment,body.acknowledgment_due_days,body.target_scope]);
    await query(`UPDATE knowledge_documents SET status='published',published_version_id=$3,updated_at=now() WHERE tenant_id=$1 AND id=$2`,[req.user!.tenantId,req.params.id,body.version_id]);
    await recordAudit(req.user!.tenantId,req.user!.id,'knowledge.published','knowledge_document',String(req.params.id),{version_id:body.version_id});
    res.status(201).json(pub.rows[0]);
  }catch(error){next(error);}
});

router.get('/knowledge/acknowledgments',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(`SELECT a.*,d.title,d.document_number,v.version_no FROM knowledge_acknowledgments a JOIN knowledge_publications p ON p.tenant_id=a.tenant_id AND p.id=a.publication_id JOIN knowledge_documents d ON d.tenant_id=a.tenant_id AND d.id=p.document_id JOIN knowledge_versions v ON v.tenant_id=a.tenant_id AND v.id=a.version_id WHERE a.tenant_id=$1 AND a.user_id=$2 ORDER BY a.due_at`,[req.user!.tenantId,req.user!.id]);
    res.json({acknowledgments:result.rows});
  }catch(error){next(error);}
});

router.post('/knowledge/acknowledgments/:id/confirm',requirePermission(ack,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const result=await query(`UPDATE knowledge_acknowledgments SET status='acknowledged',acknowledged_at=now(),opened_at=COALESCE(opened_at,now()) WHERE tenant_id=$1 AND id=$2 AND user_id=$3 RETURNING *`,[req.user!.tenantId,req.params.id,req.user!.id]);
    if(!result.rows[0]) throw Object.assign(new Error('Kenntnisnahme nicht gefunden'),{status:404});
    res.json(result.rows[0]);
  }catch(error){next(error);}
});

router.get('/knowledge/articles',requirePermission(read,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const q=typeof req.query.q==='string'?req.query.q.trim():'';
    const values=[req.user!.tenantId];
    let where='tenant_id=$1';
    if(q){values.push(`%${q}%`);where+=' AND (title ILIKE $2 OR content ILIKE $2 OR summary ILIKE $2)';}
    const result=await query(`SELECT * FROM knowledge_articles WHERE ${where} ORDER BY updated_at DESC LIMIT 100`,values);
    res.json({articles:result.rows});
  }catch(error){next(error);}
});

router.post('/knowledge/articles',requirePermission(write,{allowedScopes:scopes}),async(req,res,next)=>{
  try{
    const body=z.object({title:z.string().min(3).max(200),summary:z.string().max(500).optional(),content:z.string().min(3).max(20000),category:z.string().min(2).max(120),tags:z.array(z.string()).default([]),status:z.enum(['draft','published','archived']).default('draft')}).strict().parse(req.body);
    const result=await query(`INSERT INTO knowledge_articles(tenant_id,title,summary,content,category,tags,status,author_id,responsible_id,published_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$8,$9) RETURNING *`,
      [req.user!.tenantId,body.title,body.summary??null,body.content,body.category,body.tags,body.status,req.user!.id,body.status==='published'?new Date().toISOString():null]);
    res.status(201).json(result.rows[0]);
  }catch(error){next(error);}
});

export const knowledgeRouter=router;

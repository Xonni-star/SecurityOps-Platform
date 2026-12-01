import {Router} from 'express';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {query,withTransaction} from '../db/pool.js';
import {requireAuth,requireCsrf} from '../middleware/auth.js';
import {recordAudit} from '../services/audit.js';
import {mergeCorrection} from '../services/watchbook.js';
import {parseSyncConflictStrategy,runIdempotentMutation} from '../services/offline-sync.js';
import {
  authorizeWatchbookCreate,
  authorizeWatchbookEntryAccess,
  auditWatchbookDenial,
  authorizeMeasureAssignee,
  reauthorizeWatchbookCreate,
  requireWatchbookPermission,
  resolveWatchbookScope,
} from '../services/watchbook-access.js';
import {
  checkWatchbookIntegrity,
  computeRevisionIntegrity,
  hashChain,
  watchbookHmacKeyId,
  type IntegrityEntryRow,
  type IntegrityRevisionRow,
} from '../services/watchbook-integrity.js';
import {pdfReportLines} from '../services/pdf.js';
import {csvCell} from '../services/reporting-domain.js';
import {canAccessResource} from '../types/authorization.js';

const uuid=z.string().uuid();
const nonempty=z.string().trim().min(1);
const priorityCode=z.enum(['critical','high','medium','low']);
const dateString=z.string().regex(/^\d{4}-\d{2}-\d{2}$/,'Datum muss JJJJ-MM-TT sein');
const revisionInput=z.object({
  category_id:uuid,
  priority_code:priorityCode,
  subject:z.string().trim().min(1).max(200).optional(),
  content:nonempty.max(10000),
  status:z.enum(['open','closed']).optional(),
}).strict();
type CreateEntryBody=z.infer<typeof revisionInput>&{site_id?:string|null;client_entry_id?:string};

export const entryFilters=z.object({
  from:dateString.optional(),
  to:dateString.optional(),
  site_id:uuid.optional(),
  category_id:uuid.optional(),
  priority_code:priorityCode.optional(),
  status:z.enum(['open','closed']).optional(),
  critical:z.enum(['true','false']).optional(),
  created_by:uuid.optional(),
  corrected:z.enum(['true','false']).optional(),
  q:z.string().trim().max(200).optional(),
  sort:z.enum(['date','priority','category','status','site','updated']).default('date'),
  dir:z.enum(['asc','desc']).default('desc'),
  page:z.coerce.number().int().min(1).default(1),
  pageSize:z.coerce.number().int().min(1).max(200).default(25),
}).strict();

export function likePattern(value:string){return `%${value.replace(/[\\%_]/g,'\\$&')}%`;}

function berlinToday(){return new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Berlin',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());}
function startOfWeek(date:string){const value=new Date(`${date}T00:00:00Z`);const monday=(value.getUTCDay()+6)%7;value.setUTCDate(value.getUTCDate()-monday);return value.toISOString().slice(0,10);}
function startOfMonth(date:string){return `${date.slice(0,7)}-01`;}

const watchbookEntryFrom=`FROM watchbook_entries e
  JOIN LATERAL (SELECT * FROM watchbook_revisions r0 WHERE r0.tenant_id=e.tenant_id AND r0.entry_id=e.id ORDER BY r0.revision_no DESC LIMIT 1) r ON true
  JOIN watchbook_categories c ON c.id=r.category_id
  JOIN watchbook_priorities p ON p.id=r.priority_id
  JOIN users u ON u.id=r.authored_by
  LEFT JOIN sites s ON s.id=e.site_id AND s.tenant_id=e.tenant_id
  LEFT JOIN LATERAL (SELECT ae.created_at corrected_at
    FROM audit_events ae WHERE ae.tenant_id=e.tenant_id AND ae.entity_type='watchbook_entry'
      AND ae.entity_id=e.id AND ae.event_type='watchbook.entry.corrected'
    ORDER BY ae.created_at DESC LIMIT 1) correction ON true`;

export async function buildEntryFilter(req:Express.Request,filters:z.infer<typeof entryFilters>){
  const {user,scope}=resolveWatchbookScope(req,'read');
  if(!scope)throw Object.assign(new Error('Unzureichende Berechtigungen'),{status:403});
  const params:unknown[]=[user.tenantId];
  const conditions:string[]=['e.tenant_id=$1'];
  const add=(sql:(placeholder:(offset:number)=>string)=>string,...values:unknown[])=>{
    const start=params.length;
    values.forEach(value=>params.push(value));
    conditions.push(sql(offset=>`$${start+offset}`));
  };
  if(filters.from)add(p=>`(e.created_at AT TIME ZONE 'Europe/Berlin')::date >= ${p(1)}::date`,filters.from);
  if(filters.to)add(p=>`(e.created_at AT TIME ZONE 'Europe/Berlin')::date <= ${p(1)}::date`,filters.to);
  if(filters.site_id)add(p=>`e.site_id=${p(1)}`,filters.site_id);
  if(filters.category_id)add(p=>`r.category_id=${p(1)}`,filters.category_id);
  if(filters.priority_code)add(p=>`p.code=${p(1)}`,filters.priority_code);
  if(filters.status)add(p=>`r.status=${p(1)}`,filters.status);
  if(filters.critical==='true')conditions.push("p.code='critical'");
  if(filters.critical==='false')conditions.push("p.code<>'critical'");
  if(filters.created_by)add(p=>`r.authored_by=${p(1)}`,filters.created_by);
  if(filters.corrected==='true')conditions.push('(r.revision_no>1 OR correction.corrected_at IS NOT NULL)');
  if(filters.corrected==='false')conditions.push('(r.revision_no=1 AND correction.corrected_at IS NULL)');
  if(filters.q)add(p=>`(r.subject ILIKE ${p(1)} ESCAPE '\\' OR r.content ILIKE ${p(1)} ESCAPE '\\' OR COALESCE(r.revision_reason,'') ILIKE ${p(1)} ESCAPE '\\' OR c.name ILIKE ${p(1)} ESCAPE '\\' OR p.name ILIKE ${p(1)} ESCAPE '\\' OR u.email ILIKE ${p(1)} ESCAPE '\\' OR COALESCE(s.name,'') ILIKE ${p(1)} ESCAPE '\\')`,likePattern(filters.q));
  if(scope==='site'){
    if((user.siteIds??[]).length===0)conditions.push('FALSE');
    else add(p=>`e.site_id=ANY(${p(1)}::uuid[])`,user.siteIds??[]);
  }
  if(scope==='own')add(p=>`e.created_by=${p(1)}`,user.id);
  // Mitarbeiter sehen nur Einträge von Objekten, denen sie tatsächlich
  // zugeordnet waren; historische Zuordnungen bleiben zeitbezogen gültig.
  if(user.role!=='admin'&&user.role!=='superadmin'){
    const isUuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(user.id) && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(user.tenantId);
    const employee=isUuid?(await query('SELECT id FROM employees WHERE tenant_id=$1 AND user_id=$2',[user.tenantId,user.id])).rows[0] as {id:string}|undefined:undefined;
    if(employee){
      add(p=>`EXISTS (
        SELECT 1 FROM employee_object_assignments oa
        WHERE oa.tenant_id=${p(1)} AND oa.employee_id=${p(2)} AND oa.site_id=e.site_id
          AND oa.starts_on <= (e.created_at AT TIME ZONE 'Europe/Berlin')::date
          AND (oa.ends_on IS NULL OR oa.ends_on >= (e.created_at AT TIME ZONE 'Europe/Berlin')::date)
        UNION ALL
        SELECT 1 FROM schedule_assignments sa
        JOIN schedule_shifts sh ON sh.tenant_id=sa.tenant_id AND sh.id=sa.shift_id
        JOIN schedule_periods sp ON sp.tenant_id=sh.tenant_id AND sp.id=sh.period_id
        WHERE sa.tenant_id=${p(1)} AND sa.employee_id=${p(2)} AND sh.site_id=e.site_id
          AND sa.status='assigned' AND sp.status IN ('published','closed')
          AND sh.starts_at <= e.created_at AND sh.ends_at > e.created_at
      )`,user.tenantId,employee.id);
    }
  }
  // Sortierspalten stammen ausschließlich aus der zod-Enum; niemals aus rohen
  // Request-Parametern. e.id ist immer der eindeutige zweite Schlüssel.
  const sortColumns:Record<typeof filters.sort,string>={
    date:'e.created_at',priority:'p.rank',category:'c.name',status:'r.status',site:'s.name',updated:'GREATEST(e.created_at,r.created_at)',
  };
  const nullsLast=filters.sort==='site'?' NULLS LAST':'';
  const direction=filters.dir.toUpperCase();
  const orderBy=`ORDER BY ${sortColumns[filters.sort]} ${direction}${nullsLast}, e.id ${direction}`;
  return {where:`WHERE ${conditions.join(' AND ')}`,params,orderBy};
}

export const watchbookRouter=Router();
watchbookRouter.use((req,res,next)=>/^\/watchbook/.test(req.path)
  ?requireAuth(req,res,()=>['POST','PATCH','PUT','DELETE'].includes(req.method)?requireCsrf(req,res,next):next())
  :next());

watchbookRouter.get('/watchbook/categories',requireWatchbookPermission('read',{allowedScopes:['tenant','site','system']}),async(req,res,next)=>{
  try{res.json((await query('SELECT id,code,name,created_at FROM watchbook_categories WHERE tenant_id=$1 ORDER BY name',[req.user!.tenantId])).rows);}
  catch(error){next(error);}
});
watchbookRouter.post('/watchbook/categories',requireWatchbookPermission('category:write'),async(req,res,next)=>{
  try{
    const body=z.object({code:nonempty.max(64).regex(/^[a-z0-9_-]+$/),name:nonempty.max(120)}).strict().parse(req.body);
    const row=(await query('INSERT INTO watchbook_categories(tenant_id,code,name) VALUES($1,$2,$3) RETURNING id,code,name,created_at',[req.user!.tenantId,body.code,body.name])).rows[0];
    await recordAudit(req.user!.tenantId,req.user!.id,'watchbook.category.created','watchbook_category',row.id,{code:body.code});
    res.status(201).json(row);
  }catch(error){next(error);}
});
watchbookRouter.get('/watchbook/priorities',requireWatchbookPermission('read',{allowedScopes:['tenant','site','system']}),async(req,res,next)=>{
  try{res.json((await query('SELECT id,code,name,rank,color,created_at FROM watchbook_priorities WHERE tenant_id=$1 ORDER BY rank',[req.user!.tenantId])).rows);}
  catch(error){next(error);}
});
watchbookRouter.post('/watchbook/priorities',requireWatchbookPermission('priority:write'),async(req,res,next)=>{
  try{
    const body=z.object({code:priorityCode,name:nonempty.max(120),rank:z.number().int().positive(),color:z.string().regex(/^#[0-9a-f]{6}$/i)}).strict().parse(req.body);
    const row=(await query('INSERT INTO watchbook_priorities(tenant_id,code,name,rank,color) VALUES($1,$2,$3,$4,$5) RETURNING id,code,name,rank,color,created_at',[req.user!.tenantId,body.code,body.name,body.rank,body.color])).rows[0];
    await recordAudit(req.user!.tenantId,req.user!.id,'watchbook.priority.created','watchbook_priority',row.id,{code:body.code});
    res.status(201).json(row);
  }catch(error){next(error);}
});

async function createEntry(req:Express.Request,body:CreateEntryBody,client?:import('pg').PoolClient){
  const run=client?client.query.bind(client):query;
  const audit=(eventType:string,entityId:string,details:Record<string,unknown>)=>client
    ?client.query('INSERT INTO audit_events(tenant_id,actor_user_id,event_type,entity_type,entity_id,details) VALUES($1,$2,$3,$4,$5,$6)',[req.user!.tenantId,req.user!.id,eventType,'watchbook_entry',entityId,details]).then(()=>undefined)
    :recordAudit(req.user!.tenantId,req.user!.id,eventType,'watchbook_entry',entityId,details);
  if(body.site_id&&!(await run('SELECT id FROM sites WHERE tenant_id=$1 AND id=$2',[req.user!.tenantId,body.site_id])).rows[0])throw Object.assign(new Error('Objekt nicht gefunden.'),{status:404});
  const category=(await run('SELECT id FROM watchbook_categories WHERE tenant_id=$1 AND id=$2',[req.user!.tenantId,body.category_id])).rows[0];
  const priority=(await run('SELECT id FROM watchbook_priorities WHERE tenant_id=$1 AND code=$2',[req.user!.tenantId,body.priority_code])).rows[0];
  if(!category||!priority)throw Object.assign(new Error('Kategorie oder Priorität nicht gefunden.'),{status:404});
  if(!req.sessionDbId)throw Object.assign(new Error('Session-Identität fehlt.'),{status:401});
  await run('SELECT pg_advisory_xact_lock(hashtext($1))',[req.user!.tenantId]);
  const previousEntry=(await run('SELECT entry_hash FROM watchbook_entries WHERE tenant_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1 FOR UPDATE',[req.user!.tenantId])).rows[0]?.entry_hash??null;
  const entryCreatedAt=new Date().toISOString();
  const entryIntegrity=hashChain({site_id:body.site_id??null,created_by:req.user!.id,created_session_id:req.sessionDbId,created_at:entryCreatedAt},previousEntry);
  const entryHmacKeyId=watchbookHmacKeyId(process.env.WATCHBOOK_HASH_SECRET??null);
  const entry=(await run(`INSERT INTO watchbook_entries(tenant_id,site_id,created_by,created_session_id,client_entry_id,created_at,previous_entry_hash,entry_content_hash,entry_hash,entry_hmac,entry_hmac_key_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id,tenant_id,site_id,created_by,created_at,client_entry_id,entry_hash`,
    [req.user!.tenantId,body.site_id??null,req.user!.id,req.sessionDbId,body.client_entry_id??null,entryCreatedAt,previousEntry,entryIntegrity.contentHash,entryIntegrity.chainHash,entryIntegrity.integrityHmac,entryHmacKeyId])).rows[0];
  const revisionId=randomUUID();const revisionCreatedAt=new Date().toISOString();
  const revisionIntegrity=hashChain({entry_id:entry.id,revision_no:1,category_id:category.id,priority_id:priority.id,content:body.content,status:body.status??'open',authored_by:req.user!.id,authored_session_id:req.sessionDbId,created_at:revisionCreatedAt},entry.entry_hash);
  const canonicalRevision=computeRevisionIntegrity({tenant_id:req.user!.tenantId,entry_id:entry.id,revision_id:revisionId,revision_no:1,created_at:revisionCreatedAt,canonical_payload:{subject:body.subject??null,reason:null,category_id:category.id,priority_id:priority.id,content:body.content,status:body.status??'open',authored_by:req.user!.id,authored_session_id:req.sessionDbId},previous_revision_hash:null},'sha256-v2');
  const revisionHmacKeyId=watchbookHmacKeyId(process.env.WATCHBOOK_HASH_SECRET??null);
  const revision=(await run(`INSERT INTO watchbook_revisions(id,tenant_id,entry_id,revision_no,category_id,priority_id,subject,content,status,authored_by,authored_session_id,authored_device_id,created_at,previous_hash,content_hash,chain_hash,integrity_hmac,integrity_hmac_key_id,canonical_payload_hash,previous_revision_hash,revision_hash,hash_algorithm_version,hmac_version)
    VALUES($1,$2,$3,1,$4,$5,$6,$7,$8,$9,$10,(SELECT device_id FROM sessions WHERE id=$10),$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
    RETURNING *`,[revisionId,req.user!.tenantId,entry.id,category.id,priority.id,body.subject??null,body.content,body.status??'open',req.user!.id,req.sessionDbId,revisionCreatedAt,entry.entry_hash,revisionIntegrity.contentHash,revisionIntegrity.chainHash,revisionIntegrity.integrityHmac,revisionHmacKeyId,canonicalRevision.canonicalPayloadHash,null,canonicalRevision.revisionHash,'sha256-v2',canonicalRevision.hmacVersion])).rows[0];
  await audit('watchbook.entry.created',entry.id,{result:'success',action:'create',site_id:body.site_id??null,entry_id:entry.id,revision_id:revision.id,revision_no:1});
  return {entry,revision};
}

watchbookRouter.get('/watchbook/summary',requireWatchbookPermission('read'),async(req,res,next)=>{
  try{
    const {where,params}=await buildEntryFilter(req,entryFilters.parse({}));
    const row=(await query(`SELECT
      COUNT(*)::int AS total_entries,
      COUNT(*) FILTER (WHERE (e.created_at AT TIME ZONE 'Europe/Berlin')::date=(now() AT TIME ZONE 'Europe/Berlin')::date)::int AS entries_today,
      COUNT(*) FILTER (WHERE (e.created_at AT TIME ZONE 'Europe/Berlin')::date>=date_trunc('week',now() AT TIME ZONE 'Europe/Berlin')::date)::int AS entries_week,
      COUNT(*) FILTER (WHERE r.status='open')::int AS open_entries,
      COUNT(*) FILTER (WHERE r.status='closed')::int AS closed_entries,
      COUNT(*) FILTER (WHERE p.code='critical')::int AS critical_entries,
      COUNT(*) FILTER (WHERE p.code='high')::int AS high_entries,
      COUNT(*) FILTER (WHERE r.revision_no>1)::int AS corrected_entries,
      COUNT(*) FILTER (WHERE r.status='open' AND r.revision_no=1)::int AS unprocessed_entries,
      COUNT(*) FILTER (WHERE r.revision_hash IS NULL)::int AS entries_without_hash,
      MAX(GREATEST(e.created_at,r.created_at)) AS last_change,
      COALESCE(SUM((SELECT COUNT(*) FROM operations_measures m WHERE m.tenant_id=e.tenant_id AND m.source_type='watchbook' AND m.source_id=e.id AND m.status NOT IN ('done','cancelled'))),0)::int AS open_actions,
      COALESCE(SUM((SELECT COUNT(*) FROM watchbook_handover_links wl JOIN handover_records h ON h.tenant_id=wl.tenant_id AND h.id=wl.handover_id WHERE wl.tenant_id=e.tenant_id AND wl.entry_id=e.id AND h.status='open')),0)::int AS pending_handovers,
      (SELECT MAX(created_at) FROM audit_events ae WHERE ae.tenant_id=$1 AND ae.event_type='watchbook.integrity.checked') AS integrity_last_check
      ${watchbookEntryFrom} ${where}`,params)).rows[0];
    res.json(row??{});
  }catch(error){next(error);}
});

watchbookRouter.get('/watchbook/export',requireWatchbookPermission('read'),async(req,res,next)=>{
  try{
    const parsed=z.object({
      from:dateString.optional(),to:dateString.optional(),site_id:uuid.optional(),category_id:uuid.optional(),
      priority_code:priorityCode.optional(),status:z.enum(['open','closed']).optional(),
      critical:z.enum(['true','false']).optional(),created_by:uuid.optional(),corrected:z.enum(['true','false']).optional(),q:z.string().trim().max(200).optional(),
      report:z.enum(['day','week','month','object','shift','critical','open','history']).default('day'),
      format:z.enum(['pdf','csv']).default('pdf'),
    }).strict().parse(req.query);
    const today=berlinToday();
    const range=parsed.report==='week'?{from:startOfWeek(today),to:today}
      :parsed.report==='month'?{from:startOfMonth(today),to:today}
      :parsed.report==='day'?{from:today,to:today}:{};
    const {report,format:_format,...filterInput}=parsed;
    const filters=entryFilters.parse({...range,...filterInput,critical:report==='critical'?'true':filterInput.critical,status:report==='open'?'open':filterInput.status,page:1,pageSize:200,sort:'date',dir:'asc'});
    if(parsed.report==='object'&&!filters.site_id)throw Object.assign(new Error('Für den Objektbericht ist ein Objekt erforderlich.'),{status:400});
    const {where,params,orderBy}=await buildEntryFilter(req,filters);
    const rows=(await query(`SELECT e.id,e.created_at,s.name site_name,c.name category_name,p.name priority_name,r.subject,r.content,r.status,r.revision_no,u.email author_email,
      correction.corrected_at corrected_at
      ${watchbookEntryFrom} ${where} ${orderBy}`,params)).rows;
    await recordAudit(req.user!.tenantId,req.user!.id,'watchbook.report.exported','watchbook_report',rows[0]?.id??null,{result:'success',action:'read',timestamp:new Date().toISOString(),report:parsed.report,format:parsed.format,site_id:filters.site_id??null,from:filters.from??null,to:filters.to??null,count:rows.length});
    if(parsed.format==='csv'){
      const lines=['Zeitpunkt;Objekt;Kategorie;Priorität;Status;Betreff;Eintrag;Autor;Revision;Korrektur',
        ...rows.map(row=>[row.created_at,row.site_name,row.category_name,row.priority_name,row.status,row.subject??'',row.content,row.author_email,row.revision_no,row.corrected_at?'korrigiert':''].map(csvCell).join(';'))];
      res.set({'Content-Type':'text/csv; charset=utf-8','Content-Disposition':`attachment; filename="wachbuch-${parsed.report}-${today}.csv"`});
      return res.send(`\uFEFF${lines.join('\r\n')}`);
    }
    const lines=[`Wachbuchbericht – ${parsed.report}`,`Zeitraum: ${filters.from??'gesamter Zeitraum'} bis ${filters.to??'heute'}`,'',
      ...rows.flatMap(row=>[`${row.created_at} · ${row.site_name??'Ohne Objekt'} · ${row.category_name} · ${row.priority_name} · ${row.status}${row.subject?` · ${row.subject}`:''}`,`  ${row.content}`,`  Autor: ${row.author_email} · Revision ${row.revision_no}${row.corrected_at?` · korrigiert am ${row.corrected_at}`:''}`,''])];
    const pdf=await pdfReportLines(lines);
    res.set({'Content-Type':'application/pdf','Content-Disposition':`attachment; filename="wachbuch-${parsed.report}-${today}.pdf"`});
    return res.send(pdf);
  }catch(error){next(error);}
});

watchbookRouter.get('/watchbook/users',requireWatchbookPermission('read'),async(req,res,next)=>{
  try{
    const {user,scope}=resolveWatchbookScope(req,'read');
    if(scope==='tenant'||scope==='system'){
      res.json((await query('SELECT id,email FROM users WHERE tenant_id=$1 ORDER BY email',[user.tenantId])).rows);
      return;
    }
    if(scope==='site'&&(user.siteIds??[]).length>0){
      res.json((await query(`SELECT DISTINCT u.id,u.email FROM users u JOIN user_sites us ON us.tenant_id=u.tenant_id AND us.user_id=u.id
        WHERE u.tenant_id=$1 AND us.site_id=ANY($2::uuid[]) ORDER BY u.email`,[user.tenantId,user.siteIds])).rows);
      return;
    }
    res.json((await query('SELECT id,email FROM users WHERE tenant_id=$1 AND id=$2',[user.tenantId,user.id])).rows);
  }catch(error){next(error);}
});

const measureStatus=z.enum(['open','in_progress','on_hold','waiting_document','waiting_approval','done','cancelled']);
const measureCreate=z.object({
  entry_id:uuid,title:nonempty.max(240),description:z.string().trim().max(4000).optional(),
  assigned_user_id:uuid.optional(),due_at:z.string().datetime().optional(),
  priority:priorityCode.default('medium'),status:measureStatus.default('open'),
}).strict();
const measurePatch=z.object({
  title:nonempty.max(240).optional(),description:z.string().trim().max(4000).optional(),
  assigned_user_id:uuid.nullable().optional(),due_at:z.string().datetime().nullable().optional(),
  priority:priorityCode.optional(),status:measureStatus.optional(),completion_comment:z.string().trim().max(2000).optional(),
}).strict();

export async function measureScopeWhere(req:Express.Request,alias='m'){
  const {user,scope}=resolveWatchbookScope(req,'read');
  const params:unknown[]=[user.tenantId];const conditions:string[]=[`${alias}.tenant_id=$1`,`${alias}.source_type='watchbook'`];
  if(scope==='site'){
    if((user.siteIds??[]).length===0)conditions.push('FALSE');
    else{params.push(user.siteIds??[]);conditions.push(`e.site_id=ANY($${params.length}::uuid[])`);}
  }
  if(scope==='own'){params.push(user.id);conditions.push(`e.created_by=$${params.length}`);}
  const isUuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(user.id) && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(user.tenantId);
  if(isUuid && user.role!=='admin' && user.role!=='superadmin'){
    const employee=(await query('SELECT id FROM employees WHERE tenant_id=$1 AND user_id=$2',[user.tenantId,user.id])).rows[0] as {id:string}|undefined;
    if(employee){
      params.push(user.tenantId,employee.id);
      const tenantParam=params.length-1; const employeeParam=params.length;
      conditions.push(`EXISTS (
        SELECT 1 FROM employee_object_assignments oa
        WHERE oa.tenant_id=$${tenantParam} AND oa.employee_id=$${employeeParam} AND oa.site_id=e.site_id
          AND oa.starts_on <= (e.created_at AT TIME ZONE 'Europe/Berlin')::date
          AND (oa.ends_on IS NULL OR oa.ends_on >= (e.created_at AT TIME ZONE 'Europe/Berlin')::date)
        UNION ALL
        SELECT 1 FROM schedule_assignments sa
        JOIN schedule_shifts sh ON sh.tenant_id=sa.tenant_id AND sh.id=sa.shift_id
        JOIN schedule_periods sp ON sp.tenant_id=sh.tenant_id AND sp.id=sh.period_id
        WHERE sa.tenant_id=$${tenantParam} AND sa.employee_id=$${employeeParam} AND sh.site_id=e.site_id
          AND sa.status='assigned' AND sp.status IN ('published','closed')
          AND sh.starts_at <= e.created_at AND sh.ends_at > e.created_at
      )`);
    }
  }
  return {where:conditions.join(' AND '),params};
}

watchbookRouter.get('/watchbook/measures',requireWatchbookPermission('read'),async(req,res,next)=>{
  try{
    const filters=z.object({entry_id:uuid.optional(),site_id:uuid.optional(),status:measureStatus.optional(),assigned_user_id:uuid.optional(),overdue:z.enum(['true','false']).optional(),q:z.string().trim().max(200).optional()}).strict().parse(req.query);
    const {where,params}=await measureScopeWhere(req);
    const conditions:string[]=[where];const add=(sql:(p:(offset:number)=>string)=>string,...values:unknown[])=>{const start=params.length;values.forEach(value=>params.push(value));conditions.push(sql(offset=>`$${start+offset}`));};
    if(filters.entry_id)add(p=>`m.source_id=${p(1)}`,filters.entry_id);
    if(filters.site_id)add(p=>`e.site_id=${p(1)}`,filters.site_id);
    if(filters.status)add(p=>`m.status=${p(1)}`,filters.status);
    if(filters.assigned_user_id)add(p=>`m.assigned_user_id=${p(1)}`,filters.assigned_user_id);
    if(filters.overdue==='true')conditions.push('m.due_at<now() AND m.status NOT IN (\'done\',\'cancelled\')');
    if(filters.q)add(p=>`(m.title ILIKE ${p(1)} ESCAPE '\\' OR COALESCE(m.description,'') ILIKE ${p(1)} ESCAPE '\\')`,likePattern(filters.q));
    const rows=(await query(`SELECT m.*,e.site_id,s.name site_name,u.email assignee_email
      FROM operations_measures m
      JOIN watchbook_entries e ON e.tenant_id=m.tenant_id AND e.id=m.source_id
      JOIN LATERAL (SELECT authored_by FROM watchbook_revisions r0 WHERE r0.tenant_id=e.tenant_id AND r0.entry_id=e.id ORDER BY r0.revision_no DESC LIMIT 1) r ON true
      LEFT JOIN sites s ON s.id=e.site_id AND s.tenant_id=e.tenant_id
      LEFT JOIN users u ON u.id=m.assigned_user_id AND u.tenant_id=m.tenant_id
      WHERE ${conditions.join(' AND ')} ORDER BY m.due_at NULLS LAST,m.created_at DESC`,params)).rows;
    res.json(rows);
  }catch(error){next(error);}
});

watchbookRouter.post('/watchbook/measures',requireWatchbookPermission('measure'),async(req,res,next)=>{
  try{
    const body=measureCreate.parse(req.body);
    const id=randomUUID();
    const result=await withTransaction(async client=>{
      const access=await authorizeWatchbookEntryAccess(req,body.entry_id,'measure',client,{lock:true});
      await authorizeMeasureAssignee(req,access.entry.site_id??null,body.assigned_user_id,client);
      const row=(await client.query(`INSERT INTO operations_measures(id,tenant_id,title,description,module,priority,status,assigned_user_id,site_id,due_at,source_type,source_id,source_key,created_by,updated_by)
        VALUES($1,$2,$3,$4,'watchbook',$5,$6,$7,$8,$9,'watchbook',$10,$11,$12,$12) RETURNING *`,
        [id,req.user!.tenantId,body.title,body.description??null,body.priority,body.status,body.assigned_user_id??null,access.entry.site_id??null,body.due_at??null,body.entry_id,`watchbook:${body.entry_id}:${id}`,req.user!.id])).rows[0];
      await client.query('INSERT INTO operations_measure_history(tenant_id,measure_id,event_type,from_status,to_status,actor_user_id,comment) VALUES($1,$2,$3,NULL,$4,$5,$6)',
        [req.user!.tenantId,id,'created',body.status,req.user!.id,'Aus Wachbucheintrag erstellt']);
      await client.query('INSERT INTO audit_events(tenant_id,actor_user_id,event_type,entity_type,entity_id,details) VALUES($1,$2,$3,$4,$5,$6)',
        [req.user!.tenantId,req.user!.id,'watchbook.measure.created','watchbook_measure',id,{result:'success',action:'measure',timestamp:new Date().toISOString(),entry_id:body.entry_id,site_id:access.entry.site_id??null,status:body.status}]);
      return row;
    });
    res.status(201).json(result);
  }catch(error){next(error);}
});

watchbookRouter.patch('/watchbook/measures/:id',requireWatchbookPermission('measure'),async(req,res,next)=>{
  try{
    const body=measurePatch.parse(req.body);
    const result=await withTransaction(async client=>{
      const current=(await client.query(`SELECT m.*,e.id entry_id,e.site_id FROM operations_measures m JOIN watchbook_entries e ON e.tenant_id=m.tenant_id AND e.id=m.source_id
        WHERE m.tenant_id=$1 AND m.id=$2 AND m.source_type='watchbook' FOR UPDATE OF m,e`,[req.user!.tenantId,String(req.params.id)])).rows[0];
      if(!current)throw Object.assign(new Error('Maßnahme nicht gefunden.'),{status:404});
      const access=await authorizeWatchbookEntryAccess(req,String(current.entry_id),'measure',client,{lock:true});
      await authorizeMeasureAssignee(req,access.entry.site_id??null,body.assigned_user_id,client);
      const nextStatus=body.status??current.status;
      const row=(await client.query(`UPDATE operations_measures SET title=$3,description=$4,assigned_user_id=$5,due_at=$6,priority=$7,status=$8,
        completion_comment=COALESCE($9,completion_comment),completed_at=CASE WHEN $8 IN ('done','cancelled') THEN COALESCE(completed_at,now()) ELSE NULL END,updated_by=$10,updated_at=now()
        WHERE tenant_id=$1 AND id=$2 AND source_type='watchbook' RETURNING *`,
        [req.user!.tenantId,String(req.params.id),body.title??current.title,body.description??current.description,
          body.assigned_user_id===undefined?current.assigned_user_id:body.assigned_user_id,
          body.due_at===undefined?current.due_at:body.due_at,body.priority??current.priority,nextStatus,
          body.completion_comment??null,req.user!.id])).rows[0];
      await client.query('INSERT INTO operations_measure_history(tenant_id,measure_id,event_type,from_status,to_status,actor_user_id,comment) VALUES($1,$2,$3,$4,$5,$6,$7)',
        [req.user!.tenantId,String(req.params.id),'status_changed',current.status,nextStatus,req.user!.id,body.completion_comment??null]);
      await client.query('INSERT INTO audit_events(tenant_id,actor_user_id,event_type,entity_type,entity_id,details) VALUES($1,$2,$3,$4,$5,$6)',
        [req.user!.tenantId,req.user!.id,'watchbook.measure.changed','watchbook_measure',String(req.params.id),{result:'success',action:'measure',timestamp:new Date().toISOString(),entry_id:String(current.entry_id),site_id:access.entry.site_id??null,from:current.status,to:nextStatus}]);
      return row;
    });
    res.json(result);
  }catch(error){next(error);}
});

watchbookRouter.get('/watchbook/measures/:id/history',requireWatchbookPermission('read'),async(req,res,next)=>{
  try{
    const current=(await query(`SELECT m.id,e.id entry_id FROM operations_measures m JOIN watchbook_entries e ON e.tenant_id=m.tenant_id AND e.id=m.source_id
      WHERE m.tenant_id=$1 AND m.id=$2 AND m.source_type='watchbook'`,[req.user!.tenantId,String(req.params.id)])).rows[0];
    if(!current)throw Object.assign(new Error('Maßnahme nicht gefunden.'),{status:404});
    await authorizeWatchbookEntryAccess(req,current.entry_id,'read');
    res.json((await query('SELECT * FROM operations_measure_history WHERE tenant_id=$1 AND measure_id=$2 ORDER BY created_at,id',[req.user!.tenantId,String(req.params.id)])).rows);
  }catch(error){next(error);}
});

watchbookRouter.get('/watchbook/entries/:id/documents',requireWatchbookPermission('read'),async(req,res,next)=>{
  try{
    await authorizeWatchbookEntryAccess(req,String(req.params.id),'read');
    res.json((await query(`SELECT wd.id,wd.document_id,wd.category,wd.note,wd.created_at,u.email linked_by_email
      FROM watchbook_documents wd LEFT JOIN users u ON u.id=wd.linked_by AND u.tenant_id=wd.tenant_id
      WHERE wd.tenant_id=$1 AND wd.entry_id=$2 ORDER BY wd.created_at DESC`,[req.user!.tenantId,String(req.params.id)])).rows);
  }catch(error){next(error);}
});

watchbookRouter.post('/watchbook/entries/:id/documents',requireWatchbookPermission('attach:write'),async(req,res,next)=>{
  try{
    const body=z.object({document_id:uuid,category:z.enum(['attachment','photo','report','evidence']).default('attachment'),note:z.string().trim().max(1000).optional()}).strict().parse(req.body);
    const access=await authorizeWatchbookEntryAccess(req,String(req.params.id),'attach:write');
    const available=(await query(`SELECT d.id FROM dms_documents d JOIN dms_versions v ON v.tenant_id=d.tenant_id AND v.document_id=d.id AND v.lifecycle_state='available'
      WHERE d.tenant_id=$1 AND d.id=$2 LIMIT 1`,[req.user!.tenantId,body.document_id])).rows[0];
    if(!available)throw Object.assign(new Error('Dokument nicht gefunden oder nicht freigegeben.'),{status:404});
    const row=(await query(`INSERT INTO watchbook_documents(tenant_id,entry_id,document_id,linked_by,category,note)
      VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,[req.user!.tenantId,String(req.params.id),body.document_id,req.user!.id,body.category,body.note??null])).rows[0];
    await recordAudit(req.user!.tenantId,req.user!.id,'watchbook.document.linked','watchbook_entry',String(req.params.id),{result:'success',action:'attach:write',timestamp:new Date().toISOString(),entry_id:String(req.params.id),site_id:access.entry.site_id??null,document_id:body.document_id,category:body.category});
    res.status(201).json(row);
  }catch(error){next(error);}
});

watchbookRouter.get('/watchbook/entries/:id/handover-links',requireWatchbookPermission('link:read'),async(req,res,next)=>{
  try{
    await authorizeWatchbookEntryAccess(req,String(req.params.id),'link:read');
    res.json((await query(`SELECT wl.id,wl.handover_id,wl.created_at,h.status handover_status,h.shift_id,h.created_at handover_created_at
      FROM watchbook_handover_links wl JOIN handover_records h ON h.tenant_id=wl.tenant_id AND h.id=wl.handover_id
      WHERE wl.tenant_id=$1 AND wl.entry_id=$2 ORDER BY wl.created_at DESC`,[req.user!.tenantId,String(req.params.id)])).rows);
  }catch(error){next(error);}
});

watchbookRouter.post('/watchbook/entries/:id/handover-links',requireWatchbookPermission('link:write'),async(req,res,next)=>{
  try{
    const body=z.object({handover_id:uuid}).strict().parse(req.body);
    const access=await authorizeWatchbookEntryAccess(req,String(req.params.id),'link:write');
    const handover=(await query('SELECT id,site_id,created_by FROM handover_records WHERE tenant_id=$1 AND id=$2',[req.user!.tenantId,body.handover_id])).rows[0];
    if(!handover)throw Object.assign(new Error('Schichtübergabe nicht gefunden.'),{status:404});
    const context=resolveWatchbookScope(req,'link:write');
    const allowed=canAccessResource(context.authorizationContext,context.scope,{tenantId:context.user.tenantId,siteId:handover.site_id,ownerId:handover.created_by});
    if(!allowed){
      await auditWatchbookDenial(req,'watchbook.access.denied',{action:'link:write',reason:'linked_resource_scope_denied',entryId:String(req.params.id),siteId:handover.site_id,scope:context.scope});
      throw Object.assign(new Error('Kein Zugriff auf Schichtübergabe'),{status:403,reason_code:'WATCHBOOK_FORBIDDEN'});
    }
    const row=(await query(`INSERT INTO watchbook_handover_links(tenant_id,entry_id,handover_id,linked_by)
      VALUES($1,$2,$3,$4) RETURNING *`,[req.user!.tenantId,String(req.params.id),body.handover_id,req.user!.id])).rows[0];
    await recordAudit(req.user!.tenantId,req.user!.id,'watchbook.handover.linked','watchbook_entry',String(req.params.id),{result:'success',action:'link:write',timestamp:new Date().toISOString(),entry_id:String(req.params.id),site_id:access.entry.site_id??null,handover_id:body.handover_id});
    res.status(201).json(row);
  }catch(error){next(error);}
});

watchbookRouter.get('/watchbook/entries',requireWatchbookPermission('read'),async(req,res,next)=>{
  try{
    const filters=entryFilters.parse(req.query);
    const {where,params,orderBy}=await buildEntryFilter(req,filters);
    const total=(await query(`SELECT COUNT(*)::int AS total ${watchbookEntryFrom} ${where}`,params)).rows[0].total as number;
    const pages=Math.max(1,Math.ceil(total/filters.pageSize));
    const offset=(filters.page-1)*filters.pageSize;
    const rows=(await query(`SELECT e.id,e.site_id,s.name site_name,e.created_by,e.created_at,e.client_entry_id,
      r.id revision_id,r.revision_no,r.subject,r.content,r.status,r.created_at revision_created_at,(r.revision_hash IS NOT NULL) AS hash_present,
      c.id category_id,c.code category_code,c.name category_name,
      p.id priority_id,p.code priority_code,p.name priority_name,p.rank priority_rank,
      u.email author_email,
      correction.corrected_at corrected_at
      ${watchbookEntryFrom} ${where} ${orderBy} LIMIT $${params.length+1} OFFSET $${params.length+2}`,[...params,filters.pageSize,offset])).rows;
    res.set({'X-Total-Count':String(total),'X-Page-Count':String(pages),'X-Page':String(filters.page),'X-Page-Size':String(filters.pageSize)});
    res.json(rows);
  }catch(error){next(error);}
});
watchbookRouter.get('/watchbook/entries/:id',requireWatchbookPermission('read'),async(req,res,next)=>{
  try{
    const entryId=uuid.parse(String(req.params.id));
    await authorizeWatchbookEntryAccess(req,entryId,'read');
    const {where,params}=await buildEntryFilter(req,entryFilters.parse({}));
    params.push(entryId);
    const rows=(await query(`SELECT e.id,e.site_id,s.name site_name,e.created_by,e.created_at,e.client_entry_id,
      r.id revision_id,r.revision_no,r.subject,r.content,r.status,r.created_at revision_created_at,(r.revision_hash IS NOT NULL) AS hash_present,
      c.id category_id,c.code category_code,c.name category_name,
      p.id priority_id,p.code priority_code,p.name priority_name,p.rank priority_rank,
      u.email author_email,correction.corrected_at corrected_at
      ${watchbookEntryFrom} ${where} AND e.id=$${params.length}`,params)).rows;
    if(!rows[0])throw Object.assign(new Error('Wachbucheintrag nicht gefunden.'),{status:404,reason_code:'WATCHBOOK_ENTRY_NOT_FOUND'});
    res.json(rows[0]);
  }catch(error){next(error);}
});
watchbookRouter.get('/watchbook/entries/:id/history',requireWatchbookPermission('history'),async(req,res,next)=>{
  try{
    await authorizeWatchbookEntryAccess(req,String(req.params.id),'history');
    res.json((await query(`SELECT r.id,r.entry_id,r.revision_no,r.subject,r.content,r.status,r.revision_reason,r.created_at,
      (r.revision_hash IS NOT NULL) AS hash_present,r.hash_algorithm_version,r.hmac_version,
      c.code category_code,c.name category_name,p.code priority_code,p.name priority_name,u.email author_email
      FROM watchbook_revisions r JOIN watchbook_categories c ON c.id=r.category_id JOIN watchbook_priorities p ON p.id=r.priority_id
      JOIN users u ON u.id=r.authored_by WHERE r.tenant_id=$1 AND r.entry_id=$2 ORDER BY r.revision_no`,[req.user!.tenantId,String(req.params.id)])).rows);
  }catch(error){next(error);}
});
watchbookRouter.get('/watchbook/integrity',requireWatchbookPermission('integrity'),async(req,res,next)=>{
  try{
    const {user,scope}=resolveWatchbookScope(req,'integrity');
    const params:unknown[]=[user.tenantId];const conditions=['tenant_id=$1'];
    if(scope==='site'){
      if((user.siteIds??[]).length===0)conditions.push('FALSE');
      else{params.push(user.siteIds);conditions.push('site_id=ANY($2::uuid[])');}
    }
    if(scope==='own'){params.push(user.id);conditions.push('created_by=$2');}
    const entries=(await query(`SELECT * FROM watchbook_entries WHERE ${conditions.join(' AND ')} ORDER BY created_at,id`,params)).rows as IntegrityEntryRow[];
    const entryIds=new Set(entries.map(entry=>String(entry.id)));
    const allRevisions=entryIds.size===0?[]:(await query(`SELECT * FROM watchbook_revisions WHERE tenant_id=$1 AND entry_id=ANY($2::uuid[]) ORDER BY entry_id,revision_no`,[user.tenantId,[...entryIds]])).rows as IntegrityRevisionRow[];
    const fullChain=scope==='tenant'||scope==='system';
    const summary=checkWatchbookIntegrity(entries,allRevisions,{tenantId:user.tenantId,fullChain});
    await recordAudit(user.tenantId,user.id,'watchbook.integrity.checked','watchbook_integrity_check',entries[0]?.id??null,{result:summary.valid?'success':'violation',action:'integrity',timestamp:new Date().toISOString(),valid:summary.valid,checked_entries:summary.checked_entries,checked_revisions:summary.checked_revisions,invalid_count:summary.invalid.length,status_counts:summary.status_counts,hmac_available:summary.hmacAvailable});
    if(!summary.valid)await recordAudit(user.tenantId,user.id,'watchbook.integrity.violation','watchbook_integrity_check',entries[0]?.id??null,{result:'violation',action:'integrity',timestamp:new Date().toISOString(),invalid_count:summary.invalid.length,status_counts:summary.status_counts,sample:summary.invalid.slice(0,20)});
    res.json({...summary,scope:fullChain?'tenant':'restricted'});
  }catch(error){next(error);}
});
watchbookRouter.get('/watchbook/entries/:id/integrity',requireWatchbookPermission('integrity'),async(req,res,next)=>{
  try{
    await authorizeWatchbookEntryAccess(req,String(req.params.id),'integrity');
    const entry=(await query(`SELECT id,created_at,site_id,created_by,created_session_id,previous_entry_hash,entry_content_hash,entry_hash,entry_hmac,entry_hmac_key_id
      FROM watchbook_entries WHERE tenant_id=$1 AND id=$2`,[req.user!.tenantId,String(req.params.id)])).rows[0] as IntegrityEntryRow|undefined;
    if(!entry)throw Object.assign(new Error('Wachbucheintrag nicht gefunden.'),{status:404});
    const revisions=(await query(`SELECT * FROM watchbook_revisions WHERE tenant_id=$1 AND entry_id=$2 ORDER BY revision_no`,[req.user!.tenantId,String(req.params.id)])).rows as IntegrityRevisionRow[];
    const summary=checkWatchbookIntegrity([entry],revisions,{tenantId:req.user!.tenantId,fullChain:false});
    const issues=[...summary.issues];
    if(revisions.length===0)issues.push({kind:'entry',id:String(entry.id),status:'unverifiable',reason:'no_revisions'});
    const first=issues[0];
    const firstFailure=first?{kind:first.kind,revision_id:first.id,revision_no:first.revision_no??null,status:first.status,reason:first.reason,expected_hash:null,actual_hash:null}:null;
    const statusCounts={...summary.status_counts};
    if(revisions.length===0)statusCounts.unverifiable++;
    await recordAudit(req.user!.tenantId,req.user!.id,'watchbook.integrity.checked','watchbook_entry',String(entry.id),{result:issues.length===0?'success':'violation',action:'integrity',timestamp:new Date().toISOString(),entry_id:String(entry.id),site_id:entry.site_id??null,checked_revisions:revisions.length,status_counts:statusCounts,hmac_available:summary.hmacAvailable});
    if(issues.length>0)await recordAudit(req.user!.tenantId,req.user!.id,'watchbook.integrity.violation','watchbook_entry',String(entry.id),{result:'violation',action:'integrity',timestamp:new Date().toISOString(),entry_id:String(entry.id),site_id:entry.site_id??null,status_counts:statusCounts,sample:[first?.reason??'no_revisions']});
    res.json({
      valid:issues.length===0,
      checked_revisions:revisions.length,
      first_failure:firstFailure,
      status_counts:statusCounts,
      hmac_available:summary.hmacAvailable,
      authenticated:summary.authenticated&&issues.length===0,
    });
  }catch(error){next(error);}
});
watchbookRouter.post('/watchbook/entries',requireWatchbookPermission('create'),async(req,res,next)=>{
  try{
    const body=revisionInput.extend({site_id:uuid.nullable().optional(),client_entry_id:uuid.optional(),conflict_strategy:z.enum(['USE_LOCAL','USE_SERVER','RECORD_AS_EXCEPTION']).optional()}).strict().parse(req.body);
    const user=req.user!;
    await authorizeWatchbookCreate(req,body.site_id??null);
    const mutationId=req.get('Idempotency-Key')??body.client_entry_id;
    if(req.get('Idempotency-Key')&&body.client_entry_id&&req.get('Idempotency-Key')!==body.client_entry_id)return res.status(400).json({error:'Idempotency-Key und client_entry_id müssen übereinstimmen.'});
    if(!mutationId)return res.status(400).json({error:'client_entry_id oder Idempotency-Key ist erforderlich.'});
    const mutationUuid=uuid.parse(mutationId);
    let result;
    try{
      result=await withTransaction(async client=>{
        // Auch Replays werden erneut autorisiert: ein anderer Benutzer oder
        // eine inzwischen entzogene Standortberechtigung darf keinen gespeicherten
        // Sync-Erfolg ohne neue Prüfung zurückerhalten.
        const receipt=(await client.query('SELECT user_id,action FROM sync_receipts WHERE tenant_id=$1 AND mutation_id=$2 FOR UPDATE',[user.tenantId,mutationUuid])).rows[0];
        if(receipt&&(receipt.user_id!==user.id||receipt.action!=='watchbook.entry'))throw Object.assign(new Error('Mutation-ID gehört zu einem anderen Benutzer oder einer anderen Aktion.'),{status:403,reason_code:'SYNC_RECEIPT_OWNER_MISMATCH'});
        await reauthorizeWatchbookCreate(req,body.site_id??null,client);
        return runIdempotentMutation(client,{tenantId:user.tenantId,userId:user.id,mutationId:mutationUuid,action:'watchbook.entry',payload:req.body,conflictStrategy:parseSyncConflictStrategy(body.conflict_strategy)},tx=>createEntry(req,body,tx));
      });
    }catch(error){
      const code=(error as {reason_code?:unknown})?.reason_code;
      if(typeof code==='string'&&code.startsWith('SYNC_'))await auditWatchbookDenial(req,'watchbook.sync.conflict',{action:'create',reason:code,siteId:body.site_id??null,mutationId});
      else if(code==='WATCHBOOK_FORBIDDEN')await auditWatchbookDenial(req,'watchbook.access.denied',{action:'create',reason:'reauthorization_denied',siteId:body.site_id??null,mutationId});
      throw error;
    }
    res.status(result.replayed?200:201).json(result.response);
  }catch(error){next(error);}
});
function watchbookConflict(message:string,reason='WATCHBOOK_REVISION_CONFLICT'){
  return Object.assign(new Error(message),{status:409,reason_code:reason,code:reason});
}
function isWatchbookCorrectionConflict(error:unknown){
  const candidate=error as {status?:unknown;code?:unknown;reason_code?:unknown};
  return candidate?.status===409||candidate?.code==='23505'||candidate?.reason_code==='WATCHBOOK_REVISION_CONFLICT';
}
watchbookRouter.post('/watchbook/entries/:id/corrections',requireWatchbookPermission('correct'),async(req,res,next)=>{
  try{
    const body=z.object({
      category_id:uuid.optional(),priority_code:priorityCode.optional(),subject:z.string().trim().min(1).max(200).optional(),
      content:nonempty.max(10000).optional(),status:z.enum(['open','closed']).optional(),reason:nonempty.max(2000),
      expected_revision_no:z.number().int().positive().optional(),
    }).strict().parse(req.body);
    let result;
    let correctionSiteId:string|null=null;
    try{
      result=await withTransaction(async client=>{
        // Parent first: FOR UPDATE serialisiert parallele Korrekturen desselben
        // Eintrags, bevor die letzte Revision gelesen und eine neue Nummer
        // vergeben wird. Die Autorisierung läuft in derselben Transaktion.
        const access=await authorizeWatchbookEntryAccess(req,String(req.params.id),'correct',client,{lock:true});
        correctionSiteId=access.entry.site_id??null;
        const current=(await client.query(`SELECT r.* FROM watchbook_revisions r WHERE r.tenant_id=$1 AND r.entry_id=$2 ORDER BY r.revision_no DESC LIMIT 1 FOR SHARE`,[req.user!.tenantId,String(req.params.id)])).rows[0];
        if(!current)throw Object.assign(new Error('Wachbucheintrag nicht gefunden.'),{status:404,reason_code:'WATCHBOOK_ENTRY_NOT_FOUND'});
        if(body.expected_revision_no!==undefined&&Number(current.revision_no)!==body.expected_revision_no)throw watchbookConflict('Der Wachbucheintrag wurde inzwischen korrigiert.');
        const categoryId=body.category_id??current.category_id;
        const priorityId=body.priority_code?(await client.query('SELECT id FROM watchbook_priorities WHERE tenant_id=$1 AND code=$2',[req.user!.tenantId,body.priority_code])).rows[0]?.id:current.priority_id;
        if(!priorityId||(body.category_id&&(await client.query('SELECT id FROM watchbook_categories WHERE tenant_id=$1 AND id=$2',[req.user!.tenantId,body.category_id])).rowCount===0))throw Object.assign(new Error('Kategorie oder Priorität nicht gefunden.'),{status:404});
        const next=mergeCorrection({categoryId:current.category_id,priorityId:current.priority_id,content:current.content,status:current.status},{
          categoryId,priorityId,content:body.content,status:body.status,
        });
        if(!req.sessionDbId)throw Object.assign(new Error('Session-Identität fehlt.'),{status:401});
        const createdAt=new Date().toISOString();const revisionId=randomUUID();
        const nextSubject=body.subject??current.subject??null;
        const integrity=hashChain({entry_id:String(req.params.id),revision_no:Number(current.revision_no)+1,subject:nextSubject,reason:body.reason,category_id:next.categoryId,priority_id:next.priorityId,content:next.content,status:next.status,authored_by:req.user!.id,authored_session_id:req.sessionDbId,created_at:createdAt},current.chain_hash);
        const canonicalRevision=computeRevisionIntegrity({tenant_id:req.user!.tenantId,entry_id:String(req.params.id),revision_id:revisionId,revision_no:Number(current.revision_no)+1,created_at:createdAt,canonical_payload:{subject:nextSubject,reason:body.reason,category_id:next.categoryId,priority_id:next.priorityId,content:next.content,status:next.status,authored_by:req.user!.id,authored_session_id:req.sessionDbId},previous_revision_hash:current.revision_hash??null},'sha256-v2');
        let revision;
        try{
          revision=(await client.query(`INSERT INTO watchbook_revisions(id,tenant_id,entry_id,revision_no,category_id,priority_id,subject,content,status,correction_of_revision_id,authored_by,authored_session_id,authored_device_id,created_at,previous_hash,content_hash,chain_hash,integrity_hmac,integrity_hmac_key_id,canonical_payload_hash,previous_revision_hash,revision_hash,hash_algorithm_version,hmac_version,revision_reason)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,(SELECT device_id FROM sessions WHERE id=$12),$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24) RETURNING *`,
            [revisionId,req.user!.tenantId,String(req.params.id),Number(current.revision_no)+1,next.categoryId,next.priorityId,nextSubject,next.content,next.status,current.id,req.user!.id,req.sessionDbId,createdAt,current.chain_hash,integrity.contentHash,integrity.chainHash,integrity.integrityHmac,watchbookHmacKeyId(process.env.WATCHBOOK_HASH_SECRET??null),canonicalRevision.canonicalPayloadHash,current.revision_hash??null,canonicalRevision.revisionHash,'sha256-v2',canonicalRevision.hmacVersion,body.reason])).rows[0];
        }catch(error){
          if((error as {code?:unknown})?.code==='23505')throw watchbookConflict('Der Wachbucheintrag wurde inzwischen korrigiert.');
          throw error;
        }
        await client.query('INSERT INTO audit_events(tenant_id,actor_user_id,event_type,entity_type,entity_id,details) VALUES($1,$2,$3,$4,$5,$6)',[
          req.user!.tenantId,req.user!.id,'watchbook.entry.corrected','watchbook_entry',String(req.params.id),
          {
            result:'success',action:'correct',entry_id:String(req.params.id),site_id:access.entry.site_id??null,
            revision_id:revision.id,revision_no:revision.revision_no,expected_revision_no:body.expected_revision_no??null,
            from_status:current.status,to_status:next.status,reason_provided:true,timestamp:new Date().toISOString(),
          },
        ]);
        return revision;
      });
    }catch(error){
      if(isWatchbookCorrectionConflict(error))await auditWatchbookDenial(req,'watchbook.correction.rejected',{action:'correct',reason:String((error as {reason_code?:unknown})?.reason_code??'WATCHBOOK_CONFLICT'),entryId:String(req.params.id),siteId:correctionSiteId});
      throw error;
    }
    res.status(201).json(result);
  }catch(error){next(error);}
});

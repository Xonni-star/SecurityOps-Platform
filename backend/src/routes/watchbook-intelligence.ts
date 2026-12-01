/**
 * Wachbuch Intelligence & Management Center (P4).
 *
 * Der Router liegt im selben API-Namensraum wie das bestehende Wachbuch und
 * greift ausschließlich auf vorhandene Fachobjekte zu. Neue Persistenz gibt es
 * nur für Berichtsvorlagen und berechtigungsgefilterte Snapshots.
 */
import {randomUUID} from 'node:crypto';
import {Router,type NextFunction,type Request,type Response} from 'express';
import {z} from 'zod';
import {query} from '../db/pool.js';
import {requireAuth,requireCsrf,requirePermission} from '../middleware/auth.js';
import {recordAudit} from '../services/audit.js';
import {pdfReportLines} from '../services/pdf.js';
import {
  auditWatchbookDenial,
  requireWatchbookPermission,
  resolveWatchbookScope,
  type WatchbookAction,
} from '../services/watchbook-access.js';
import {
  REPORT_TYPE_LABELS,
  buildReportSnapshot,
  getActionAnalysis,
  getAnomalies,
  getEscalationMonitor,
  getIncidentAnalysis,
  getIntegrityMonitor,
  getHandoverAnalysis,
  getOverview,
  getSiteComparison,
  getWorkload,
  intelligenceQuery,
  resolveIntelligenceScope,
  runBody,
  snapshotToCsv,
  snapshotToPdfLines,
  templateBody,
  type IntelligenceFilter,
  type ReportType,
} from '../services/watchbook-intelligence.js';
import {
  canUsePermission,
  normalizePermissionGrants,
} from '../types/authorization.js';

type Row=Record<string,unknown>;
type Handler=(req:Request,res:Response)=>Promise<void>;

const handle=(handler:Handler)=>(req:Request,res:Response,next:NextFunction)=>{
  handler(req,res).catch(next);
};

function httpError(status:number,message:string,code?:string){
  return Object.assign(new Error(message),{status,code,reason_code:code});
}

const text=(value:unknown)=>String(value??'');
const reportRead=[
  requirePermission('reports:read',{allowedScopes:['tenant','site','system']}),
  requirePermission('reporting_intelligence:read',{allowedScopes:['tenant','site','system']}),
];
const reportWrite=[...reportRead,requirePermission('reporting_intelligence:write')];

export const watchbookIntelligenceRouter=Router();

// Nur Intelligence-Pfade erhalten die zusätzliche Auth/CSRF-Prüfung; andere
// /api/v1-Routen bleiben von dieser Router-Middleware unberührt.
watchbookIntelligenceRouter.use((req,res,next)=>/^\/watchbook\/intelligence/.test(req.path)
  ?requireAuth(req,res,()=>['POST','PATCH','PUT','DELETE'].includes(req.method)
    ?requireCsrf(req,res,next):next())
  :next());

function parseFilters(raw:unknown):IntelligenceFilter{
  const parsed=intelligenceQuery.safeParse(raw??{});
  if(!parsed.success)throw httpError(400,'Ungültige Intelligence-Filter','WATCHBOOK_INTELLIGENCE_FILTER_INVALID');
  return parsed.data;
}

async function assertSiteAccess(req:Request,siteId:string|null){
  if(!siteId)return;
  const {scope,user}=resolveWatchbookScope(req,'read');
  const siteIds=user.siteIds??[];
  if(scope==='site'&&!siteIds.includes(siteId)){
    await auditWatchbookDenial(req,'watchbook.access.denied',{
      action:'read',reason:'site_out_of_scope',siteId,scope,
    }).catch(()=>undefined);
    throw httpError(403,'Objekt liegt außerhalb des Berechtigungsbereichs','WATCHBOOK_SITE_FORBIDDEN');
  }
  const found=await query<{id:string}>('SELECT id FROM public.sites WHERE tenant_id=$1 AND id=$2',
    [req.user!.tenantId,siteId]);
  if(found.rows.length===0)throw httpError(400,'Objekt gehört nicht zum Mandanten','WATCHBOOK_SITE_INVALID');
}

function requireActions(req:Request,actions:WatchbookAction[]){
  const scope=resolveIntelligenceScope(req,actions);
  const missing=actions.filter(action=>!scope.actions.includes(action));
  if(missing.length){
    throw httpError(403,
      `Für diese Auswertung fehlen Berechtigungen: ${missing.join(', ')}`,
      'WATCHBOOK_INTELLIGENCE_FORBIDDEN');
  }
  return scope;
}

function reportActions(reportType:ReportType):WatchbookAction[]{
  if(reportType==='incident')return ['read','incident:read'];
  if(reportType==='actions')return ['read','task:read'];
  if(reportType==='handover')return ['read','handover:read'];
  if(reportType==='escalation')return ['read','task:read','incident:read'];
  if(reportType==='integrity')return ['read','integrity'];
  return ['read'];
}

function hasAction(req:Request,action:WatchbookAction){
  try{resolveWatchbookScope(req,action);return true;}
  catch(error){if((error as {status?:number})?.status===403)return false;throw error;}
}

function authorizationContext(req:Request){
  const user=req.user!;
  return {
    userId:user.id,tenantId:user.tenantId,role:user.role,
    isSystemAdmin:user.isSystemAdmin===true,siteIds:user.siteIds??[],
    grants:normalizePermissionGrants(user.permissionGrants,user.permissions),
  };
}

function canReports(req:Request){
  const context=authorizationContext(req);
  return canUsePermission(context,'reports:read',['tenant','site','system'])
    &&canUsePermission(context,'reporting_intelligence:read',['tenant','site','system']);
}

async function audit(req:Request,eventType:string,entityType:string,entityId:string|undefined,details:Record<string,unknown>){
  await recordAudit(req.user!.tenantId,req.user!.id,eventType,entityType,entityId,details);
}

async function loadTemplate(req:Request,id:string){
  const found=await query<Row>(
    'SELECT * FROM public.watchbook_report_templates WHERE tenant_id=$1 AND id=$2',
    [req.user!.tenantId,id],
  );
  const template=found.rows[0];
  if(!template)throw httpError(404,'Berichtsvorlage nicht gefunden','WATCHBOOK_TEMPLATE_NOT_FOUND');
  const {scope}=resolveWatchbookScope(req,'read');
  const owner=text(template.created_by)===req.user!.id;
  if(!(scope==='tenant'||scope==='system'||owner)){
    await auditWatchbookDenial(req,'watchbook.access.denied',{
      action:'read',reason:'template_owner_mismatch',scope,
    }).catch(()=>undefined);
    throw httpError(403,'Berichtsvorlage gehört zu einem anderen Benutzer','WATCHBOOK_TEMPLATE_FORBIDDEN');
  }
  return template;
}

function reportAccessible(req:Request,row:Row){
  const {scope,user}=resolveWatchbookScope(req,'read');
  const siteIds=user.siteIds??[];
  if(scope==='tenant'||scope==='system')return true;
  if(scope==='own')return text(row.created_by)===req.user!.id;
  const snapshot=(row.snapshot??{}) as {site_id?:string|null};
  return typeof snapshot.site_id==='string'&&siteIds.includes(snapshot.site_id);
}

async function loadReport(req:Request,id:string){
  const found=await query<Row>(
    'SELECT * FROM public.watchbook_report_runs WHERE tenant_id=$1 AND id=$2',
    [req.user!.tenantId,id],
  );
  const row=found.rows[0];
  if(!row)throw httpError(404,'Bericht nicht gefunden','WATCHBOOK_REPORT_NOT_FOUND');
  if(!reportAccessible(req,row)){
    await auditWatchbookDenial(req,'watchbook.access.denied',{
      action:'read',reason:'report_out_of_scope',scope:resolveWatchbookScope(req,'read').scope,
    }).catch(()=>undefined);
    throw httpError(403,'Bericht liegt außerhalb des Berechtigungsbereichs','WATCHBOOK_REPORT_FORBIDDEN');
  }
  return row;
}

function exportFilename(row:Row,format:'pdf'|'csv'){
  const reportType=text(row.report_type).replace(/[^a-z0-9-]/gi,'').slice(0,30)||'bericht';
  const snapshot=(row.snapshot??{}) as {period?:{to?:string}};
  const date=String(snapshot.period?.to??'').replace(/[^0-9-]/g,'').slice(0,10)||'bericht';
  return `watchbook-${reportType}-${date}.${format}`;
}

function setDownload(res:Response,fileName:string,format:'pdf'|'csv'){
  const safe=fileName.replace(/[^a-zA-Z0-9._-]/g,'_');
  res.set('Content-Disposition',`attachment; filename="${safe}"`);
  if(format==='pdf')res.type('application/pdf');
  else res.set('Content-Type','text/csv; charset=utf-8');
}

// ---------------------------------------------------------------------------
// Berechtigungs- und Filterinformationen für die Navigation
// ---------------------------------------------------------------------------
watchbookIntelligenceRouter.get('/watchbook/intelligence/access',
  requireWatchbookPermission('read'),handle(async(req,res)=>{
    const actions:WatchbookAction[]=['read','incident:read','task:read','handover:read','integrity'];
    const available=Object.fromEntries(actions.map(action=>[action,hasAction(req,action)]));
    const reports=canReports(req);
    const context=authorizationContext(req);
    res.json({
      generated_at:new Date().toISOString(),
      actions:available,
      sections:{
        management_dashboard:true,
        security_situation:available['read']&&(available['incident:read']||available['task:read']),
        incident_analysis:available['incident:read'],
        action_controlling:available['task:read'],
        object_comparison:available['read'],
        team_overview:available['task:read'],
        handover_analysis:available['handover:read'],
        deadlines_escalations:available['task:read']&&available['incident:read'],
        integrity_monitoring:available['integrity'],
        reports_exports:reports,
      },
      can_write_reports:canUsePermission(context,'reporting_intelligence:write'),
      can_read_reports:reports,
    });
  }));

watchbookIntelligenceRouter.get('/watchbook/intelligence/filters',
  requireWatchbookPermission('read'),handle(async(req,res)=>{
    const filter=parseFilters(req.query);
    await assertSiteAccess(req,filter.site_id??null);
    const scope=requireActions(req,['read']);
    const params:unknown[]=[scope.tenantId];
    const conditions=['e.tenant_id=$1'];
    const scoped=scope.scope==='site'
      ?(scope.siteIds.length?`e.site_id=ANY($${params.push(scope.siteIds)}::uuid[])`:'FALSE')
      :scope.scope==='own'?`e.created_by=$${params.push(scope.userId)}`:null;
    if(scoped)conditions.push(scoped);
    const [sites,categories,priorities,statuses]=await Promise.all([
      query<{id:string;name:string}>(`SELECT id,name FROM public.sites WHERE tenant_id=$1 ORDER BY name LIMIT 200`,
        [scope.tenantId]),
      query<{code:string;name:string}>(`SELECT DISTINCT c.code,c.name FROM public.watchbook_categories c
        JOIN public.watchbook_entries e ON e.tenant_id=c.tenant_id
        JOIN LATERAL (SELECT category_id FROM public.watchbook_revisions r
          WHERE r.tenant_id=e.tenant_id AND r.entry_id=e.id ORDER BY r.revision_no DESC LIMIT 1) r ON true
        WHERE c.tenant_id=$1 ORDER BY c.name`,[scope.tenantId]),
      query<{code:string;name:string}>(`SELECT DISTINCT p.code,p.name FROM public.watchbook_priorities p
        JOIN public.watchbook_entries e ON e.tenant_id=p.tenant_id
        JOIN LATERAL (SELECT priority_id FROM public.watchbook_revisions r
          WHERE r.tenant_id=e.tenant_id AND r.entry_id=e.id ORDER BY r.revision_no DESC LIMIT 1) r ON true
        WHERE p.tenant_id=$1 ORDER BY p.name`,[scope.tenantId]),
      query<{status:string}>(`SELECT DISTINCT r.status FROM public.watchbook_revisions r
        JOIN public.watchbook_entries e ON e.tenant_id=r.tenant_id AND e.id=r.entry_id
        WHERE ${conditions.join(' AND ')} ORDER BY r.status`,params),
    ]);
    res.json({
      generated_at:new Date().toISOString(),
      sites:sites.rows,
      categories:categories.rows,
      priorities:priorities.rows,
      statuses:statuses.rows.map(row=>row.status),
      presets:[{key:'7d',label:'Letzte 7 Tage'},{key:'30d',label:'Letzte 30 Tage'},
        {key:'90d',label:'Letzte 90 Tage'},{key:'year',label:'Letzte 365 Tage'},
        {key:'custom',label:'Zeitraum wählen'}],
      note:'Filterwerte stammen ausschließlich aus sichtbaren Mandantendaten.',
    });
  }));

// ---------------------------------------------------------------------------
// Auswertungen
// ---------------------------------------------------------------------------
watchbookIntelligenceRouter.get('/watchbook/intelligence/overview',
  requireWatchbookPermission('read'),handle(async(req,res)=>{
    const filter=parseFilters(req.query);
    await assertSiteAccess(req,filter.site_id??null);
    const scope=resolveIntelligenceScope(req,
      ['read','incident:read','task:read','handover:read','integrity']);
    res.json(await getOverview(scope,filter));
  }));

watchbookIntelligenceRouter.get('/watchbook/intelligence/security',
  requireWatchbookPermission('read'),handle(async(req,res)=>{
    const filter=parseFilters(req.query);
    await assertSiteAccess(req,filter.site_id??null);
    const scope=resolveIntelligenceScope(req,
      ['read','incident:read','task:read','handover:read','integrity']);
    const overview=await getOverview(scope,filter);
    res.json({
      generated_at:overview.generated_at,period:overview.period,scope:scope.scope,
      status:overview.security,sources:overview.sources,integrity:overview.integrity,
      drilldown:overview.drilldown,
    });
  }));

watchbookIntelligenceRouter.get('/watchbook/intelligence/incidents',
  requireWatchbookPermission('read'),requireWatchbookPermission('incident:read'),
  handle(async(req,res)=>{
    const filter=parseFilters(req.query);
    await assertSiteAccess(req,filter.site_id??null);
    const scope=requireActions(req,['read','incident:read']);
    res.json(await getIncidentAnalysis(scope,filter));
  }));

watchbookIntelligenceRouter.get('/watchbook/intelligence/actions',
  requireWatchbookPermission('read'),requireWatchbookPermission('task:read'),
  handle(async(req,res)=>{
    const filter=parseFilters(req.query);
    await assertSiteAccess(req,filter.site_id??null);
    const scope=requireActions(req,['read','task:read']);
    res.json(await getActionAnalysis(scope,filter));
  }));

watchbookIntelligenceRouter.get('/watchbook/intelligence/sites',
  requireWatchbookPermission('read'),handle(async(req,res)=>{
    const filter=parseFilters(req.query);
    await assertSiteAccess(req,filter.site_id??null);
    const scope=resolveIntelligenceScope(req,
      ['read','incident:read','task:read','handover:read']);
    res.json(await getSiteComparison(scope,filter));
  }));

watchbookIntelligenceRouter.get('/watchbook/intelligence/workload',
  requireWatchbookPermission('read'),requireWatchbookPermission('task:read'),
  handle(async(req,res)=>{
    const filter=parseFilters(req.query);
    await assertSiteAccess(req,filter.site_id??null);
    const scope=requireActions(req,['read','task:read']);
    res.json(await getWorkload(scope,filter));
  }));

watchbookIntelligenceRouter.get('/watchbook/intelligence/handovers',
  requireWatchbookPermission('read'),requireWatchbookPermission('handover:read'),
  handle(async(req,res)=>{
    const filter=parseFilters(req.query);
    await assertSiteAccess(req,filter.site_id??null);
    const scope=requireActions(req,['read','handover:read']);
    res.json(await getHandoverAnalysis(scope,filter));
  }));

watchbookIntelligenceRouter.get('/watchbook/intelligence/escalations',
  requireWatchbookPermission('read'),requireWatchbookPermission('task:read'),
  requireWatchbookPermission('incident:read'),handle(async(req,res)=>{
    const filter=parseFilters(req.query);
    await assertSiteAccess(req,filter.site_id??null);
    const scope=requireActions(req,['read','task:read','incident:read']);
    res.json(await getEscalationMonitor(scope,filter));
  }));

watchbookIntelligenceRouter.get('/watchbook/intelligence/integrity',
  requireWatchbookPermission('read'),requireWatchbookPermission('integrity'),
  handle(async(req,res)=>{
    const filter=parseFilters(req.query);
    await assertSiteAccess(req,filter.site_id??null);
    const scope=requireActions(req,['read','integrity']);
    res.json(await getIntegrityMonitor(scope,filter));
  }));

watchbookIntelligenceRouter.get('/watchbook/intelligence/anomalies',
  requireWatchbookPermission('read'),handle(async(req,res)=>{
    const filter=parseFilters(req.query);
    await assertSiteAccess(req,filter.site_id??null);
    const scope=resolveIntelligenceScope(req,
      ['read','incident:read','task:read','handover:read']);
    res.json(await getAnomalies(scope,filter));
  }));

// ---------------------------------------------------------------------------
// Zentrale Berichtsvorlagen
// ---------------------------------------------------------------------------
watchbookIntelligenceRouter.get('/watchbook/intelligence/templates',
  requireWatchbookPermission('read'),...reportRead,handle(async(req,res)=>{
    const rows=(await query<Row>(`SELECT id,name,report_type,sections,filters,options,
      created_by,created_at,updated_at
      FROM public.watchbook_report_templates WHERE tenant_id=$1 ORDER BY name LIMIT 200`,
      [req.user!.tenantId])).rows;
    const {scope}=resolveWatchbookScope(req,'read');
    const items=rows.filter(row=>scope==='tenant'||scope==='system'
      ||text(row.created_by)===req.user!.id)
      .map(({created_by:_createdBy,...template})=>template);
    res.json({generated_at:new Date().toISOString(),items});
  }));

watchbookIntelligenceRouter.post('/watchbook/intelligence/templates',
  requireWatchbookPermission('read'),...reportWrite,handle(async(req,res)=>{
    const body=templateBody.parse(req.body);
    const id=randomUUID();
    const created=(await query<Row>(`INSERT INTO public.watchbook_report_templates
      (id,tenant_id,created_by,name,report_type,sections,filters,options)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      RETURNING id,name,report_type,sections,filters,options,created_at,updated_at`,
      [id,req.user!.tenantId,req.user!.id,body.name,body.report_type,
        JSON.stringify(body.sections),JSON.stringify(body.filters),JSON.stringify(body.options)])).rows[0];
    await audit(req,'watchbook.intelligence.template.created','watchbook_report_template',id,
      {report_type:body.report_type});
    res.status(201).json(created);
  }));

const templatePatch=templateBody.partial().strict();
watchbookIntelligenceRouter.patch('/watchbook/intelligence/templates/:id',
  requireWatchbookPermission('read'),...reportWrite,handle(async(req,res)=>{
    const id=text(req.params.id);
    await loadTemplate(req,id);
    const body=templatePatch.parse(req.body);
    if(Object.keys(body).length===0)throw httpError(400,'Keine Änderung angegeben','WATCHBOOK_TEMPLATE_EMPTY');
    const updated=(await query<Row>(`UPDATE public.watchbook_report_templates SET
      name=COALESCE($3,name),report_type=COALESCE($4,report_type),
      sections=COALESCE($5,sections),filters=COALESCE($6,filters),options=COALESCE($7,options),
      updated_at=now()
      WHERE tenant_id=$1 AND id=$2
      RETURNING id,name,report_type,sections,filters,options,created_at,updated_at`,
      [req.user!.tenantId,id,body.name??null,body.report_type??null,
        body.sections?JSON.stringify(body.sections):null,
        body.filters?JSON.stringify(body.filters):null,
        body.options?JSON.stringify(body.options):null])).rows[0];
    await audit(req,'watchbook.intelligence.template.updated','watchbook_report_template',id,
      {fields:Object.keys(body)});
    res.json(updated);
  }));

watchbookIntelligenceRouter.delete('/watchbook/intelligence/templates/:id',
  requireWatchbookPermission('read'),...reportWrite,handle(async(req,res)=>{
    const id=text(req.params.id);
    await loadTemplate(req,id);
    await query('DELETE FROM public.watchbook_report_templates WHERE tenant_id=$1 AND id=$2',
      [req.user!.tenantId,id]);
    await audit(req,'watchbook.intelligence.template.deleted','watchbook_report_template',id,{});
    res.status(204).end();
  }));

// ---------------------------------------------------------------------------
// Erzeugte Berichte und Exporte
// ---------------------------------------------------------------------------
watchbookIntelligenceRouter.get('/watchbook/intelligence/reports',
  requireWatchbookPermission('read'),...reportRead,handle(async(req,res)=>{
    const rows=(await query<Row>(`SELECT id,template_id,report_type,title,filters,status,file_name,
      created_at,completed_at,created_by,snapshot FROM public.watchbook_report_runs
      WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 200`,[req.user!.tenantId])).rows;
    const items=rows.filter(row=>reportAccessible(req,row)).map(({snapshot:_snapshot,...row})=>row);
    res.json({generated_at:new Date().toISOString(),items});
  }));

watchbookIntelligenceRouter.post('/watchbook/intelligence/reports',
  requireWatchbookPermission('read'),...reportWrite,handle(async(req,res)=>{
    const body=runBody.parse(req.body);
    let storedFilters:Record<string,unknown>={};
    if(body.template_id){
      const template=await loadTemplate(req,body.template_id);
      storedFilters=(template.filters??{}) as Record<string,unknown>;
    }
    const filter=parseFilters({...storedFilters,...body.filters});
    await assertSiteAccess(req,filter.site_id??null);
    const scope=requireActions(req,reportActions(body.report_type));
    const snapshot=await buildReportSnapshot(scope,filter,body.report_type);
    const period=(snapshot.period??{}) as {from:string;to:string};
    const title=body.title??`${REPORT_TYPE_LABELS[body.report_type]} ${period.from} – ${period.to}`;
    const id=randomUUID();
    const fileName=exportFilename({report_type:body.report_type,snapshot},'pdf');
    const created=(await query<Row>(`INSERT INTO public.watchbook_report_runs
      (id,tenant_id,template_id,report_type,created_by,title,filters,snapshot,status,file_name,completed_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'ready',$9,now())
      RETURNING id,template_id,report_type,title,filters,status,file_name,created_at,completed_at`,
      [id,req.user!.tenantId,body.template_id??null,body.report_type,req.user!.id,title,
        JSON.stringify(filter),JSON.stringify(snapshot),fileName])).rows[0];
    await audit(req,'watchbook.intelligence.report.generated','watchbook_report_run',id,
      {report_type:body.report_type,template_id:body.template_id??null,
        from:period.from,to:period.to,scope:scope.scope});
    res.status(201).json({...created,snapshot});
  }));

watchbookIntelligenceRouter.get('/watchbook/intelligence/reports/:id',
  requireWatchbookPermission('read'),...reportRead,handle(async(req,res)=>{
    const row=await loadReport(req,text(req.params.id));
    res.json(row);
  }));

watchbookIntelligenceRouter.get('/watchbook/intelligence/reports/:id/export',
  requireWatchbookPermission('read'),...reportRead,handle(async(req,res)=>{
    const format=z.enum(['pdf','csv']).safeParse(req.query.format);
    if(!format.success)throw httpError(400,'format muss pdf oder csv sein','WATCHBOOK_EXPORT_FORMAT_INVALID');
    const row=await loadReport(req,text(req.params.id));
    const snapshot=(row.snapshot??{}) as Record<string,unknown>;
    const title=text(row.title)||'Wachbuchbericht';
    const fileName=exportFilename(row,format.data);
    setDownload(res,fileName,format.data);
    if(format.data==='csv'){
      const body=snapshotToCsv(snapshot);
      await audit(req,'watchbook.intelligence.report.exported','watchbook_report_run',text(row.id),
        {format:'csv'});
      res.send(body);
      return;
    }
    const pdf=await pdfReportLines(snapshotToPdfLines(title,snapshot));
    await audit(req,'watchbook.intelligence.report.exported','watchbook_report_run',text(row.id),
      {format:'pdf'});
    res.send(pdf);
  }));

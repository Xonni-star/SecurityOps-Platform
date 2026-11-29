import {randomUUID} from 'node:crypto';
import {Router,Request,Response,NextFunction} from 'express';
import {z} from 'zod';
import {query} from '../db/pool.js';
import {requireAuth,requireCsrf,requirePermission} from '../middleware/auth.js';
import {recordAudit} from '../services/audit.js';
import {
  DASHBOARD_KPIS,
} from '../services/reporting-dashboard.js';
import {
  REPORTING_MODULES,REPORTING_MODULE_PERMISSIONS,REPORTING_MODULE_SCOPES,isReportingModuleSlug,
  parseReportingFilters,reportingSiteScope,type ReportingModuleSlug,
} from '../services/reporting-domain.js';
import {
  INTELLIGENCE_KPI_IDS,INTELLIGENCE_SEVERITIES,benchmark,createMeasureFromSource,createSchedule,
  deleteSchedule,detectAnomalies,listAnomalies,listIntelligenceMeasures,listQualityFindings,
  listScheduleRuns,listSchedules,loadThresholds,managementAmpel,runSchedule,
  scanDataQuality,schedulePeriod,setThresholdEnabled,trendAnalysis,updateAnomalyStatus,
  updateQualityStatus,updateSchedule,upsertThreshold,validateTimeZone,visibleModules,jobHistory,
  type ScheduleInput,
} from '../services/reporting-intelligence.js';
import {canUsePermission,normalizePermissionGrants} from '../types/authorization.js';

type Row=Record<string,unknown>;
const uuid=z.string().uuid();
const text=(value:unknown)=>String(value??'');
const param=(req:Request,name:string)=>String(req.params[name]??'');

export const reportingIntelligenceRouter=Router();

// Die Middleware darf nur für Intelligence-Pfade greifen. Ein globales
// router.use() würde sonst jede andere /api/v1-Route ein zweites Mal auth-
// prüfen und damit bestehende Verträge und Zählungen verändern.
const readPermission=[
  requireAuth,requireCsrf,
  requirePermission('reports:read',{allowedScopes:['tenant','site','system']}),
  requirePermission('reporting_intelligence:read',{allowedScopes:['tenant','site','system']}),
];
const writePermission=[
  requireAuth,requireCsrf,
  requirePermission('reports:read',{allowedScopes:['tenant','site','system']}),
  requirePermission('reporting_intelligence:read',{allowedScopes:['tenant','site','system']}),
  requirePermission('reporting_intelligence:write'),
];

type Handler=(req:Request,res:Response)=>Promise<void>;
const handle=(handler:Handler)=>(req:Request,res:Response,next:NextFunction)=>{
  handler(req,res).catch(next);
};

async function audit(req:Request,eventType:string,entityType:string,entityId:string|undefined,details:Record<string,unknown>){
  await recordAudit(req.user!.tenantId,req.user!.id,eventType,entityType,entityId,details);
}

function visibleSlugs(req:Request):ReportingModuleSlug[]{
  return visibleModules(req.user!);
}

function requireModule(req:Request,value:unknown):ReportingModuleSlug{
  if(!isReportingModuleSlug(value))throw Object.assign(new Error('Unbekanntes Reporting-Modul'),{status:400});
  if(!visibleSlugs(req).includes(value))throw Object.assign(new Error('Unzureichende Berechtigungen für dieses Modul'),{status:403});
  return value;
}

function allowedKpis(req:Request):string[]{
  const modules=new Set(visibleSlugs(req));
  return DASHBOARD_KPIS.filter(kpi=>modules.has(kpi.module)).map(kpi=>kpi.id);
}

function intelligenceSiteScope(req:Request):string[]|null{
  return reportingSiteScope(req.user!,'reporting_intelligence:read');
}

function assertSiteAccess(req:Request,siteId:string|null){
  const scope=intelligenceSiteScope(req);
  if(scope&&(!siteId||!scope.includes(siteId))){
    throw Object.assign(new Error('Objekt liegt außerhalb des Berechtigungsbereichs'),{status:403});
  }
}

async function assertTenantSite(req:Request,siteId:string|null){
  if(!siteId)return;
  const found=await query<{id:string}>('SELECT id FROM sites WHERE tenant_id=$1 AND id=$2',
    [req.user!.tenantId,siteId]);
  if(found.rows.length===0)throw Object.assign(new Error('Objekt gehört nicht zum Mandanten'),{status:400});
}

function canWrite(req:Request){
  const grants=normalizePermissionGrants(req.user!.permissionGrants,req.user!.permissions);
  return canUsePermission({
    userId:req.user!.id,tenantId:req.user!.tenantId,role:req.user!.role,
    isSystemAdmin:req.user!.isSystemAdmin===true,siteIds:req.user!.siteIds??[],grants,
  },'reporting_intelligence:write');
}

function parseFilters(req:Request){
  return parseReportingFilters(req.query as Record<string,unknown>);
}

const pagination=z.object({
  status:z.string().trim().max(80).optional(),
  severity:z.enum(INTELLIGENCE_SEVERITIES).optional(),
  kpi_id:z.string().trim().max(120).optional(),
  page:z.coerce.number().int().min(1).max(100000).default(1),
  page_size:z.coerce.number().int().min(1).max(100).default(25),
});

const thresholdBody=z.object({
  kpi_id:z.string().trim().min(1).max(120),
  mode:z.enum(['absolute','change']),
  operator:z.enum(['gt','lt']),
  threshold:z.number().finite().positive().max(1000000000),
  severity:z.enum(INTELLIGENCE_SEVERITIES),
  enabled:z.boolean().default(true),
}).strict();

const scheduleBody=z.object({
  name:z.string().trim().min(1).max(200),
  modules:z.array(z.string().trim().min(1)).min(1).max(13),
  format:z.literal('pdf'),
  frequency:z.enum(['daily','weekly','monthly']),
  hour:z.number().int().min(0).max(23),
  minute:z.number().int().min(0).max(59),
  weekday:z.number().int().min(1).max(7).nullable().optional(),
  day_of_month:z.number().int().min(1).max(28).nullable().optional(),
  timezone:z.string().trim().min(1).max(80).default('Europe/Berlin'),
  filters:z.record(z.string(),z.unknown()).default({}),
  recipient_user_ids:z.array(uuid).max(50).default([]),
  site_id:uuid.nullable().optional(),
  enabled:z.boolean().default(true),
}).strict();

async function normalizeScheduleInput(req:Request,raw:unknown):Promise<ScheduleInput>{
  const parsed=scheduleBody.safeParse(raw);
  if(!parsed.success)throw Object.assign(new Error('Ungültiger Berichtsplan'),{status:400});
  const body=parsed.data;
  if(!validateTimeZone(body.timezone))throw Object.assign(new Error('Unbekannte Zeitzone'),{status:400});
  const allowed=new Set(visibleSlugs(req));
  const modules=[...new Set(body.modules)];
  if(modules.length!==body.modules.length)throw Object.assign(new Error('Module dürfen nicht doppelt vorkommen'),{status:400});
  for(const slug of modules){
    if(!isReportingModuleSlug(slug))throw Object.assign(new Error('Unbekanntes Reporting-Modul'),{status:400});
    if(!allowed.has(slug))throw Object.assign(new Error('Unzureichende Berechtigungen für dieses Modul'),{status:403});
  }
  if(body.frequency==='weekly'&&body.weekday===null)throw Object.assign(new Error('Wöchentliche Pläne benötigen einen Wochentag'),{status:400});
  if(body.frequency==='monthly'&&body.day_of_month===null)throw Object.assign(new Error('Monatliche Pläne benötigen einen Kalendertag'),{status:400});
  parseReportingFilters(body.filters);
  const siteId=body.site_id??null;
  assertSiteAccess(req,siteId);
  await assertTenantSite(req,siteId);
  const recipients=[...new Set(body.recipient_user_ids)];
  if(recipients.length){
    const found=await query<{count:number}>(
      'SELECT COUNT(*)::integer AS count FROM users WHERE tenant_id=$1 AND id=ANY($2::uuid[])',
      [req.user!.tenantId,recipients],
    );
    if(Number(found.rows[0]?.count??0)!==recipients.length){
      throw Object.assign(new Error('Empfänger gehören nicht zum Mandanten'),{status:400});
    }
  }
  return {
    name:body.name,modules,format:body.format,frequency:body.frequency,hour:body.hour,minute:body.minute,
    weekday:body.frequency==='weekly'?body.weekday??null:null,
    day_of_month:body.frequency==='monthly'?body.day_of_month??null:null,
    timezone:body.timezone,filters:body.filters,recipient_user_ids:recipients,site_id:siteId,enabled:body.enabled,
  };
}

async function loadSchedule(req:Request,id:string):Promise<Row>{
  const found=await query<Row>('SELECT * FROM reporting_schedules WHERE tenant_id=$1 AND id=$2',
    [req.user!.tenantId,id]);
  const row=found.rows[0];
  if(!row)throw Object.assign(new Error('Berichtsplan nicht gefunden'),{status:404});
  assertSiteAccess(req,row.site_id?text(row.site_id):null);
  return row;
}

reportingIntelligenceRouter.get('/reports/intelligence/modules',...readPermission,handle(async(req,res)=>{
  const modules=visibleSlugs(req);
  res.json({
    generated_at:new Date().toISOString(),timezone:'Europe/Berlin',
    can_write:canWrite(req),
    modules:REPORTING_MODULES.filter(module=>modules.includes(module.slug)).map(module=>({
      ...module,
      permission:REPORTING_MODULE_PERMISSIONS[module.slug],
      allowed_scopes:REPORTING_MODULE_SCOPES[module.slug],
      kpis:DASHBOARD_KPIS.filter(kpi=>kpi.module===module.slug)
        .map(kpi=>({id:kpi.id,label:kpi.label,unit:kpi.unit})),
    })),
  });
}));

reportingIntelligenceRouter.get('/reports/intelligence/management',...readPermission,handle(async(req,res)=>{
  const filters=parseFilters(req);
  const ampel=await managementAmpel(req.user!.tenantId,filters,req.user!,visibleSlugs(req));
  res.json(ampel);
}));

reportingIntelligenceRouter.get('/reports/intelligence/thresholds',...readPermission,handle(async(req,res)=>{
  const allowed=new Set(allowedKpis(req));
  const thresholds=(await loadThresholds(req.user!.tenantId)).filter(threshold=>allowed.has(threshold.kpi_id));
  res.json({thresholds,available_kpis:DASHBOARD_KPIS
    .filter(kpi=>allowed.has(kpi.id)).map(kpi=>({id:kpi.id,label:kpi.label,module:kpi.module}))});
}));

reportingIntelligenceRouter.post('/reports/intelligence/thresholds',...writePermission,handle(async(req,res)=>{
  const parsed=thresholdBody.safeParse(req.body);
  if(!parsed.success)throw Object.assign(new Error('Ungültiger Schwellenwert'),{status:400});
  if(!INTELLIGENCE_KPI_IDS.includes(parsed.data.kpi_id))throw Object.assign(new Error('Unbekannte Kennzahl'),{status:400});
  if(!allowedKpis(req).includes(parsed.data.kpi_id))throw Object.assign(new Error('Unzureichende Berechtigungen für diese Kennzahl'),{status:403});
  const threshold=await upsertThreshold(req.user!.tenantId,req.user!.id,parsed.data);
  await audit(req,'reporting.threshold.upserted','reporting_threshold',threshold.id,
    {kpi_id:threshold.kpi_id,mode:threshold.mode,operator:threshold.operator,
      threshold:threshold.threshold,severity:threshold.severity,enabled:threshold.enabled});
  res.status(201).json(threshold);
}));

reportingIntelligenceRouter.patch('/reports/intelligence/thresholds/:id',...writePermission,handle(async(req,res)=>{
  const parsed=z.object({enabled:z.boolean()}).strict().safeParse(req.body);
  if(!parsed.success)throw Object.assign(new Error('Ungültiger Schwellenwert'),{status:400});
  const threshold=await setThresholdEnabled(req.user!.tenantId,req.user!.id,param(req,'id'),parsed.data.enabled);
  if(!threshold)throw Object.assign(new Error('Schwellenwert nicht gefunden'),{status:404});
  await audit(req,'reporting.threshold.updated','reporting_threshold',threshold.id,{enabled:threshold.enabled});
  res.json(threshold);
}));

reportingIntelligenceRouter.post('/reports/intelligence/anomalies/detect',...writePermission,handle(async(req,res)=>{
  const filters=parseFilters(req);
  const detected=await detectAnomalies(req.user!.tenantId,filters,req.user!,visibleSlugs(req));
  await audit(req,'reporting.anomaly.detected','reporting_module',undefined,
    {count:detected.length,from:filters.from,to:filters.to,kpi_ids:detected.map(row=>text(row.kpi_id))});
  res.status(201).json({detected:detected.length,rows:detected});
}));

reportingIntelligenceRouter.get('/reports/intelligence/anomalies',...readPermission,handle(async(req,res)=>{
  const parsed=pagination.safeParse(req.query);
  if(!parsed.success)throw Object.assign(new Error('Ungültige Filter'),{status:400});
  const result=await listAnomalies(req.user!.tenantId,{
    status:parsed.data.status,severity:parsed.data.severity,kpi_id:parsed.data.kpi_id,
    kpi_ids:allowedKpis(req),from_page:parsed.data.page,page_size:parsed.data.page_size,
    site_scope:intelligenceSiteScope(req),
  });
  res.json(result);
}));

reportingIntelligenceRouter.patch('/reports/intelligence/anomalies/:id',...writePermission,handle(async(req,res)=>{
  const parsed=z.object({
    status:z.enum(['acknowledged','resolved']),
    note:z.string().trim().max(500).optional(),
  }).strict().safeParse(req.body);
  if(!parsed.success)throw Object.assign(new Error('Ungültiger Status'),{status:400});
  const scope=intelligenceSiteScope(req);
  const accessible=await query<Row>(`SELECT id FROM reporting_intelligence_anomalies
    WHERE tenant_id=$1 AND id=$2 AND ($3::uuid[] IS NULL OR site_id IS NULL OR site_id=ANY($3::uuid[]))`,
    [req.user!.tenantId,param(req,'id'),scope]);
  if(accessible.rows.length===0)throw Object.assign(new Error('Anomalie nicht gefunden'),{status:404});
  const row=await updateAnomalyStatus(req.user!.tenantId,req.user!.id,param(req,'id'),
    parsed.data.status,parsed.data.note);
  if(!row)throw Object.assign(new Error('Anomalie ist bereits abgeschlossen'),{status:409});
  await audit(req,'reporting.anomaly.status_changed','reporting_anomaly',param(req,'id'),
    {status:parsed.data.status,kpi_id:text(row.kpi_id)});
  res.json(row);
}));

reportingIntelligenceRouter.get('/reports/intelligence/trends',...readPermission,handle(async(req,res)=>{
  const slug=requireModule(req,String(req.query.module??''));
  const result=await trendAnalysis(req.user!.tenantId,slug,parseFilters(req),req.user!);
  res.json(result);
}));

reportingIntelligenceRouter.get('/reports/intelligence/benchmark',...readPermission,handle(async(req,res)=>{
  const slug=requireModule(req,String(req.query.module??''));
  const dimension=z.enum(['site','customer']).safeParse(req.query.dimension);
  if(!dimension.success)throw Object.assign(new Error('Ungültige Vergleichsdimension'),{status:400});
  const result=await benchmark(req.user!.tenantId,slug,dimension.data,parseFilters(req),req.user!);
  res.json(result);
}));

reportingIntelligenceRouter.post('/reports/intelligence/quality/scan',...writePermission,handle(async(req,res)=>{
  const findings=await scanDataQuality(req.user!.tenantId);
  await audit(req,'reporting.quality.scanned','tenant',req.user!.tenantId,{findings:findings.length});
  res.status(201).json({findings:findings.length,rows:findings});
}));

reportingIntelligenceRouter.get('/reports/intelligence/quality',...readPermission,handle(async(req,res)=>{
  const parsed=z.object({
    status:z.string().trim().max(80).optional(),
    severity:z.enum(INTELLIGENCE_SEVERITIES).optional(),
    check_key:z.string().trim().max(120).optional(),
    page:z.coerce.number().int().min(1).max(100000).default(1),
    page_size:z.coerce.number().int().min(1).max(100).default(25),
  }).safeParse(req.query);
  if(!parsed.success)throw Object.assign(new Error('Ungültige Filter'),{status:400});
  const result=await listQualityFindings(req.user!.tenantId,{...parsed.data,
    site_scope:intelligenceSiteScope(req)});
  res.json(result);
}));

reportingIntelligenceRouter.patch('/reports/intelligence/quality/:id',...writePermission,handle(async(req,res)=>{
  const parsed=z.object({
    status:z.enum(['acknowledged','resolved']),
    measure_id:uuid.optional(),
  }).strict().safeParse(req.body);
  if(!parsed.success)throw Object.assign(new Error('Ungültiger Status'),{status:400});
  const scope=intelligenceSiteScope(req);
  const accessible=await query<Row>(`SELECT id FROM reporting_data_quality_findings
    WHERE tenant_id=$1 AND id=$2 AND ($3::uuid[] IS NULL OR site_id IS NULL OR site_id=ANY($3::uuid[]))`,
    [req.user!.tenantId,param(req,'id'),scope]);
  if(accessible.rows.length===0)throw Object.assign(new Error('Befund nicht gefunden'),{status:404});
  const row=await updateQualityStatus(req.user!.tenantId,req.user!.id,param(req,'id'),
    parsed.data.status,parsed.data.measure_id);
  if(!row)throw Object.assign(new Error('Befund ist bereits abgeschlossen'),{status:409});
  await audit(req,'reporting.quality.status_changed','reporting_quality_finding',param(req,'id'),
    {status:parsed.data.status,check_key:text(row.check_key),measure_id:parsed.data.measure_id??null});
  res.json(row);
}));

reportingIntelligenceRouter.get('/reports/intelligence/measures',...readPermission,handle(async(req,res)=>{
  const parsed=z.object({
    status:z.string().trim().max(80).optional(),
    page:z.coerce.number().int().min(1).max(100000).default(1),
    page_size:z.coerce.number().int().min(1).max(100).default(25),
  }).safeParse(req.query);
  if(!parsed.success)throw Object.assign(new Error('Ungültige Filter'),{status:400});
  const result=await listIntelligenceMeasures(req.user!.tenantId,{...parsed.data,
    site_scope:intelligenceSiteScope(req)});
  res.json(result);
}));

reportingIntelligenceRouter.post('/reports/intelligence/measures',
  ...writePermission,requirePermission('operations_measures:write'),handle(async(req,res)=>{
  const parsed=z.object({
    title:z.string().trim().min(1).max(240),
    description:z.string().trim().max(2000).optional(),
    module:z.enum(['leitstelle','einsatz','schicht','objekt','mitarbeiter','qualifikation',
      'dokument','nfc','schluessel','kunde','system']),
    priority:z.enum(['critical','high','medium','low']),
    due_at:z.string().trim().max(40).optional(),
    site_id:uuid.nullable().optional(),
    source_type:z.enum(['reporting_anomaly','reporting_quality']),
    source_id:uuid,
  }).strict().safeParse(req.body);
  if(!parsed.success)throw Object.assign(new Error('Ungültige Maßnahme'),{status:400});
  if(parsed.data.due_at&&Number.isNaN(Date.parse(parsed.data.due_at))){
    throw Object.assign(new Error('Ungültiges Fälligkeitsdatum'),{status:400});
  }
  const table=parsed.data.source_type==='reporting_anomaly'
    ?'reporting_intelligence_anomalies':'reporting_data_quality_findings';
  const source=(await query<Row>(`SELECT site_id,status FROM ${table} WHERE tenant_id=$1 AND id=$2`,
    [req.user!.tenantId,parsed.data.source_id])).rows[0];
  if(!source)throw Object.assign(new Error('Quelle nicht gefunden'),{status:404});
  const siteId=parsed.data.site_id??(source.site_id?text(source.site_id):null);
  assertSiteAccess(req,siteId);
  await assertTenantSite(req,siteId);
  const measure=await createMeasureFromSource(req.user!.tenantId,req.user!.id,{
    ...parsed.data,site_id:siteId,due_at:parsed.data.due_at?new Date(parsed.data.due_at).toISOString():undefined,
  });
  await audit(req,'reporting.measure.created_from_source','operations_measure',text(measure.id),
    {source_type:parsed.data.source_type,source_id:parsed.data.source_id,module:parsed.data.module,
      priority:parsed.data.priority,site_id:siteId});
  res.status(201).json(measure);
}));

reportingIntelligenceRouter.get('/reports/intelligence/schedules',...readPermission,handle(async(req,res)=>{
  const schedules=await listSchedules(req.user!.tenantId);
  const scope=intelligenceSiteScope(req);
  res.json({schedules:scope?schedules.filter(row=>row.site_id&&scope.includes(text(row.site_id))):schedules});
}));

reportingIntelligenceRouter.post('/reports/intelligence/schedules',...writePermission,handle(async(req,res)=>{
  const input=await normalizeScheduleInput(req,req.body);
  const sessionId=req.sessionDbId;
  if(!sessionId)throw Object.assign(new Error('Session-Identität fehlt'),{status:401});
  const schedule=await createSchedule(req.user!.tenantId,req.user!.id,sessionId,input);
  await audit(req,'reporting.schedule.created','reporting_schedule',text(schedule.id),
    {name:input.name,modules:input.modules,format:input.format,frequency:input.frequency,site_id:input.site_id,
      recipients:input.recipient_user_ids.length});
  res.status(201).json(schedule);
}));

reportingIntelligenceRouter.patch('/reports/intelligence/schedules/:id',...writePermission,handle(async(req,res)=>{
  await loadSchedule(req,param(req,'id'));
  const input=await normalizeScheduleInput(req,req.body);
  const schedule=await updateSchedule(req.user!.tenantId,req.user!.id,param(req,'id'),input);
  if(!schedule)throw Object.assign(new Error('Berichtsplan nicht gefunden'),{status:404});
  await audit(req,'reporting.schedule.updated','reporting_schedule',param(req,'id'),
    {name:input.name,modules:input.modules,format:input.format,frequency:input.frequency,enabled:input.enabled});
  res.json(schedule);
}));

reportingIntelligenceRouter.delete('/reports/intelligence/schedules/:id',...writePermission,handle(async(req,res)=>{
  await loadSchedule(req,param(req,'id'));
  const removed=await deleteSchedule(req.user!.tenantId,param(req,'id'));
  if(!removed)throw Object.assign(new Error('Berichtsplan nicht gefunden'),{status:404});
  await audit(req,'reporting.schedule.deleted','reporting_schedule',param(req,'id'),{});
  res.status(204).end();
}));

reportingIntelligenceRouter.post('/reports/intelligence/schedules/:id/run',...writePermission,handle(async(req,res)=>{
  const schedule=await loadSchedule(req,param(req,'id'));
  const parsed=z.object({idempotency_key:z.string().trim().min(1).max(160).optional()}).strict()
    .safeParse(req.body??{});
  if(!parsed.success)throw Object.assign(new Error('Ungültiger Ausführungsschlüssel'),{status:400});
  const period=schedulePeriod(schedule);
  const stamp=new Date().toISOString().slice(0,16);
  const key=parsed.data.idempotency_key
    ?`manual:${text(schedule.id)}:${parsed.data.idempotency_key}`
    :`manual:${text(schedule.id)}:${period.from}:${period.to}:${stamp}`;
  const existing=(await query<Row>(`SELECT * FROM reporting_schedule_runs
    WHERE tenant_id=$1 AND idempotency_key=$2`,[req.user!.tenantId,key])).rows[0];
  if(existing){
    res.json({...existing,reused:true});
    return;
  }
  const queued=await query<Row>(`INSERT INTO reporting_schedule_runs
      (id,tenant_id,schedule_id,idempotency_key,status,period_from,period_to,details)
    VALUES ($1,$2,$3,$4,'queued',$5,$6,$7::jsonb) RETURNING *`,
    [randomUUID(),req.user!.tenantId,param(req,'id'),key,period.from,period.to,
      JSON.stringify({manual_by:req.user!.id,created_at:new Date().toISOString()})]);
  await query(`UPDATE reporting_schedules SET last_status='queued',updated_at=now()
    WHERE tenant_id=$1 AND id=$2`,[req.user!.tenantId,param(req,'id')]);
  await audit(req,'reporting.schedule.run_requested','reporting_schedule',param(req,'id'),
    {period_from:period.from,period_to:period.to,idempotency_key:key});
  res.status(201).json(await runSchedule(req.user!.tenantId,text(queued.rows[0].id)));
}));

reportingIntelligenceRouter.get('/reports/intelligence/schedules/:id/runs',...readPermission,handle(async(req,res)=>{
  await loadSchedule(req,param(req,'id'));
  const parsed=z.object({limit:z.coerce.number().int().min(1).max(500).default(100)}).safeParse(req.query);
  if(!parsed.success)throw Object.assign(new Error('Ungültiges Limit'),{status:400});
  res.json({runs:await listScheduleRuns(req.user!.tenantId,param(req,'id'),parsed.data.limit)});
}));

reportingIntelligenceRouter.get('/reports/intelligence/jobs',...readPermission,handle(async(req,res)=>{
  const parsed=z.object({
    job_type:z.enum(['anomaly_detection','data_quality_scan','schedule_dispatch']).optional(),
    limit:z.coerce.number().int().min(1).max(500).default(100),
  }).safeParse(req.query);
  if(!parsed.success)throw Object.assign(new Error('Ungültige Filter'),{status:400});
  res.json({jobs:await jobHistory(req.user!.tenantId,parsed.data.job_type,parsed.data.limit)});
}));

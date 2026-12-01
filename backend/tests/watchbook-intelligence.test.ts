import request from 'supertest';
import type {QueryResult} from 'pg';
import {beforeEach,describe,expect,it,jest} from '@jest/globals';

/*
 * Watchbook Intelligence P4 – reine Logik, Service-Auswertungen und Router.
 * Es wird ausschließlich der Datenbank-Pool gemockt; RBAC, Zod-Schemas,
 * Integritätsprüfung, CSV-Härtung und PDF-Erzeugung laufen real.
 */
const queryMock=jest.fn();
jest.unstable_mockModule('../src/db/pool.js',()=>({
  query:queryMock,
  withTransaction:async(work:(client:unknown)=>Promise<unknown>)=>work({query:queryMock}),
  withLoginContext:async(_value:string,work:()=>Promise<unknown>)=>work(),
  withSessionContext:async(_value:string,work:()=>Promise<unknown>)=>work(),
  withTenantContext:async(_value:string,work:()=>Promise<unknown>)=>work(),
}));

const {app}=await import('../src/app.js');
const {csvCell}=await import('../src/services/reporting-domain.js');
const {hashChain}=await import('../src/services/watchbook-integrity.js');
const {
  MAX_RANGE_DAYS,REPORT_SECTIONS,REPORT_TYPES,SECURITY_THRESHOLDS,
  buildAnomalies,buildReportSnapshot,compareMetric,dayShift,daysBetween,
  getActionAnalysis,getEscalationMonitor,getHandoverAnalysis,
  getIncidentAnalysis,getIntegrityMonitor,getOverview,getSecurityStatus,
  getSiteComparison,getWorkload,intelligenceQuery,periodCondition,resolveIntelligenceScope,
  resolvePeriod,scopeCondition,snapshotToCsv,snapshotToPdfLines,sqlParams,
}=await import('../src/services/watchbook-intelligence.js');

const tenant='00000000-0000-4000-8000-00000000000a';
const userId='00000000-0000-4000-8000-000000000001';
const otherUserId='00000000-0000-4000-8000-000000000002';
const siteId='00000000-0000-4000-8000-0000000000aa';
const otherSite='00000000-0000-4000-8000-0000000000bb';
const entryId='00000000-0000-4000-8000-0000000000cc';
const templateId='00000000-0000-4000-8000-0000000000dd';
const reportId='00000000-0000-4000-8000-0000000000ee';

const REPORT_CODES=['reports:read','reporting_intelligence:read','reporting_intelligence:write'];
const ALL_CODES=[
  'watchbook:read','watchbook:integrity:read','watchbook:link:read','incidents:read',
  'operations_measures:read',...REPORT_CODES,
];
type Scope='own'|'site'|'tenant'|'system';
function session(overrides:Record<string,unknown>={}){
  const codes=(overrides.permissions as string[]|undefined)??ALL_CODES;
  const scopes=(overrides.scopes as Record<string,Scope>|undefined)??{};
  const grants=(overrides.permission_grants as Array<{code:string;scope:Scope}>|undefined)
    ??codes.map(code=>({code,scope:scopes[code]??'tenant'}));
  const siteIds=(overrides.site_ids as string[]|undefined)??[siteId];
  return {
    session_id:'00000000-0000-4000-8000-0000000000f1',
    device_id:'00000000-0000-4000-8000-0000000000f2',
    csrf_token:'csrf-value',expires_at:'2099-01-01',
    id:userId,tenantId:tenant,email:'manager@example.invalid',role:'admin',is_system_admin:false,
    permissions:codes,permission_grants:grants,site_ids:siteIds,
    // requireAuth mapped die Datenbankzeile auf camelCase; die Service-Logik
    // liest ausschließlich diese Felder.
    isSystemAdmin:false,permissionGrants:grants,siteIds,
    ...overrides,
  };
}
let activeUser:Record<string,unknown>=session();
const headers={Cookie:['securityops_session=opaque','securityops_csrf=csrf-value'],'x-csrf-token':'csrf-value'};
const cookies=['securityops_session=opaque','securityops_csrf=csrf-value'];
const result=(rows:unknown[])=>({rows,rowCount:rows.length}) as unknown as QueryResult;

type Handler={match:(sql:string)=>boolean;rows:(sql:string,values:unknown[])=>unknown[]};
let handlers:Handler[]=[];
function on(match:string,rows:unknown[]|((sql:string,values:unknown[])=>unknown[])){
  handlers.push({match:sql=>sql.includes(match),rows:typeof rows==='function'?rows:()=>rows});
}
function onFirst(match:string,rows:unknown[]|((sql:string,values:unknown[])=>unknown[])){
  handlers.unshift({match:sql=>sql.includes(match),rows:typeof rows==='function'?rows:()=>rows});
}
function dispatch(sql:string,values:unknown[]=[]){
  if(sql.includes('FROM sessions s JOIN users u'))return result([activeUser]);
  const handler=handlers.find(candidate=>candidate.match(sql));
  return result(handler?handler.rows(sql,values):[]);
}
function calls(match:string){
  return queryMock.mock.calls.filter(([sql])=>String(sql).includes(match));
}
function audits(event:string){
  return calls('INSERT INTO audit_events')
    .map(call=>(call[1] as unknown[])??[])
    .filter(values=>values[2]===event);
}
const fresh=()=>new Date().toISOString();
const filter=(overrides:Record<string,unknown>={})=>({
  preset:'custom',from:'2026-11-24',to:'2026-11-30',compare:'true',
  granularity:'day',page:1,pageSize:25,...overrides,
}) as never;
function scope(actions:Array<'read'|'incident:read'|'task:read'|'handover:read'|'integrity'>,overrides:Record<string,unknown>={}){
  return {
    tenantId:(overrides.tenantId as string|undefined)??tenant,
    userId:(overrides.userId as string|undefined)??userId,
    siteIds:(overrides.siteIds as string[]|undefined)??[siteId],
    scope:(overrides.scope as Scope|undefined)??'tenant',
    actions,
  } as never;
}
const fullActions=['read','incident:read','task:read','handover:read','integrity'] as const;

function entryRow(overrides:Record<string,unknown>={}){
  return {total:10,open:4,closed:6,critical:1,corrected:2,last_change:fresh(),...overrides};
}
function measureRow(overrides:Record<string,unknown>={}){
  return {total:8,open:3,in_progress:1,done:4,cancelled:1,overdue:2,escalated:1,
    control_approved:1,last_change:fresh(),...overrides};
}
function incidentRow(overrides:Record<string,unknown>={}){
  return {total:5,open:2,closed:3,critical:1,escalated:1,overdue:1,last_change:fresh(),...overrides};
}
function handoverRow(overrides:Record<string,unknown>={}){
  return {total:4,confirmed:2,open:2,voided:0,open_questions:2,exceptions:1,
    confirmed_sections:2,incomplete:2,last_change:fresh(),...overrides};
}
function statHandlers(current:{entry?:unknown[];measure?:unknown[];incident?:unknown[];handover?:unknown[]}={},
  previous:{entry?:unknown[];measure?:unknown[];incident?:unknown[]}={}){
  on('MAX(e.created_at) last_change',(_sql,values)=>values[1]==='2026-11-17'?(previous.entry??[entryRow({total:7})]):(current.entry??[entryRow()]));
  on('MAX(m.created_at) last_change',(_sql,values)=>values[1]==='2026-11-17'?(previous.measure??[measureRow({total:6,open:5,done:2})]):(current.measure??[measureRow()]));
  on('MAX(i.created_at) last_change',(_sql,values)=>values[1]==='2026-11-17'?(previous.incident??[incidentRow({total:3,critical:0})]):(current.incident??[incidentRow()]));
  on('MAX(h.created_at) last_change',()=>current.handover??[handoverRow()]);
}

beforeEach(()=>{
  queryMock.mockReset();
  queryMock.mockImplementation(async(sql:string,values:unknown[]=[])=>dispatch(String(sql),values));
  handlers=[];
  activeUser=session();
  on('SELECT id FROM public.sites WHERE tenant_id=$1 AND id=$2',()=>[{id:siteId}]);
});

describe('P4 Filter-, Zeitraum- und Vergleichslogik',()=>{
  it('begrenzt den Zeitraum serverseitig und validiert alle Filter',()=>{
    expect(MAX_RANGE_DAYS).toBe(366);
    expect(intelligenceQuery.parse({})).toEqual(expect.objectContaining({preset:'30d',granularity:'day',compare:'true',page:1,pageSize:25}));
    expect(intelligenceQuery.safeParse({preset:'custom'}).success).toBe(false);
    expect(intelligenceQuery.safeParse({preset:'custom',from:'2026-11-01',to:'2026-10-31'}).success).toBe(false);
    expect(intelligenceQuery.safeParse({preset:'custom',from:'2025-01-01',to:'2026-11-30'}).success).toBe(false);
    expect(intelligenceQuery.safeParse({site_id:'not-a-uuid'}).success).toBe(false);
    expect(intelligenceQuery.safeParse({pageSize:201}).success).toBe(false);
    expect(intelligenceQuery.safeParse({evil:'drop table'}).success).toBe(false);
    expect(intelligenceQuery.parse({preset:'custom',from:'2026-11-01',to:'2026-11-30',site_id:siteId}).site_id).toBe(siteId);
  });

  it('löst 7d/30d/90d/year/custom mit Berlin-Tag und Vorzeitraum auf',()=>{
    const to='2026-11-30';
    expect(resolvePeriod(filter({preset:'7d',from:undefined,to}))).toMatchObject({from:'2026-11-24',to,days:7,previousFrom:'2026-11-17',previousTo:'2026-11-23'});
    expect(resolvePeriod(filter({preset:'30d',from:undefined,to}))).toMatchObject({from:'2026-11-01',days:30,previousFrom:'2026-10-02',previousTo:'2026-10-31'});
    expect(resolvePeriod(filter({preset:'90d',from:undefined,to}))).toMatchObject({from:dayShift(to,-89),days:90});
    expect(resolvePeriod(filter({preset:'year',from:undefined,to}))).toMatchObject({from:dayShift(to,-364),days:365});
    expect(resolvePeriod(filter({from:'2026-11-01',to}))).toMatchObject({from:'2026-11-01',days:30,previousFrom:'2026-10-02'});
    expect(resolvePeriod(filter({from:'2026-11-01',to,compare:'false'}))).toMatchObject({previousFrom:null,previousTo:null});
  });

  it('behandelt Schaltjahre, Monatswechsel und ungültige Parameter sicher',()=>{
    expect(dayShift('2024-03-01',-1)).toBe('2024-02-29');
    expect(dayShift('2026-01-01',-1)).toBe('2025-12-31');
    expect(daysBetween('2024-02-29','2024-03-01')).toBe(1);
    const {params,p}=sqlParams([tenant]);
    expect(p(siteId)).toBe('$2');
    expect(params).toEqual([tenant,siteId]);
    const period=periodCondition(p,'(e.created_at AT TIME ZONE \'Europe/Berlin\')::date',{from:'2026-11-24',to:'2026-11-30'});
    expect(period).toContain('AT TIME ZONE \'Europe/Berlin\'');
    expect(params).toEqual([tenant,siteId,'2026-11-24','2026-11-30']);
  });

  it('bildet_delta_und_Trend_nur bei vorhandenem Vorwert',()=>{
    expect(compareMetric(8,5,'higher_is_worse')).toEqual({current:8,previous:5,delta:3,percent:60,
      direction:'up',trend:'negative',available:true});
    expect(compareMetric(2,5,'lower_is_worse')).toMatchObject({delta:-3,percent:-60,direction:'down',trend:'negative'});
    expect(compareMetric(3,3,'higher_is_worse')).toMatchObject({delta:0,percent:0,direction:'flat',trend:'neutral'});
    expect(compareMetric(4,0,'higher_is_worse')).toMatchObject({delta:4,percent:null,trend:'negative',available:true});
    expect(compareMetric(4,null,'higher_is_worse')).toMatchObject({delta:null,percent:null,trend:'neutral',available:false});
  });

  it('bildet alle Granularitäten in to_char ab',async()=>{
    const buckets:{[key:string]:string}={day:'YYYY-MM-DD',week:'IYYY-IW',month:'YYYY-MM',
      quarter:'YYYY-Q',year:'YYYY',hour:'HH24',weekday:'ID'};
    on('GROUP BY bucket ORDER BY bucket',[{bucket:'2026-11-24',count:2}]);
    for(const [granularity,pattern] of Object.entries(buckets)){
      queryMock.mockClear();
      await getIncidentAnalysis(scope(['read','incident:read']),filter({granularity}) as never);
      const call=calls('GROUP BY bucket ORDER BY bucket')[0];
      expect(call?.[1]?.[0]).toBe(pattern);
    }
  });
});

describe('P4 Scope-Auflösung und Quellen-Gating',()=>{
  it('verwendet den engsten Scope aller gewährten Quellen',()=>{
    const req={user:session({permission_grants:[
      {code:'watchbook:read',scope:'tenant'},{code:'incidents:read',scope:'site'},
      {code:'watchbook:link:read',scope:'own'},
    ]})} as never;
    const resolved=resolveIntelligenceScope(req,['read','incident:read','handover:read']);
    expect(resolved.scope).toBe('own');
    expect(resolved.actions).toEqual(['read','incident:read','handover:read']);
    expect(resolved.tenantId).toBe(tenant);
    expect(resolved.userId).toBe(userId);
  });

  it('blendet nicht gewährte Quellen aus und verweigert ohne jede Quelle',()=>{
    const req={user:session({permissions:[],permission_grants:[{code:'reports:read',scope:'tenant'}]})} as never;
    expect(()=>resolveIntelligenceScope(req,['read','incident:read'])).toThrow('Unzureichende Berechtigungen');
    const partial={user:session({permissions:['watchbook:read'],permission_grants:[]})} as never;
    expect(resolveIntelligenceScope(partial,['read','incident:read','integrity']).actions).toEqual(['read']);
  });

  it('setzt site_id=NULL und own-Owner korrekt in SQL-Bedingungen um',()=>{
    const {params,p}=sqlParams();
    expect(scopeCondition(p,scope(['read'],{scope:'tenant'}),'e.site_id','e.created_by')).toBeNull();
    expect(scopeCondition(p,scope(['read'],{scope:'site',siteIds:[siteId]}),'e.site_id','e.created_by'))
      .toBe('e.site_id=ANY($1::uuid[])');
    expect(params[0]).toEqual([siteId]);
    const {params:ownParams,p:ownP}=sqlParams();
    expect(scopeCondition(ownP,scope(['read'],{scope:'own'}),'e.site_id','e.created_by')).toBe('e.created_by=$1');
    expect(ownParams).toEqual([userId]);
    const {p:emptyP}=sqlParams();
    expect(scopeCondition(emptyP,scope(['read'],{scope:'site',siteIds:[]}),'e.site_id','e.created_by')).toBe('FALSE');
  });

  it('fragt bei fehlenden Rechten keine fremden Domänen ab',async()=>{
    statHandlers();
    const overview=await getOverview(scope(['read','incident:read']),filter() as never);
    expect(overview.sources).toMatchObject({entries:true,incidents:true,measures:false,
      handovers:false,integrity:false,complete:false,stale:false});
    expect(calls('MAX(m.created_at)')).toHaveLength(0);
    expect(calls('MAX(h.created_at)')).toHaveLength(0);
    expect(calls('FROM public.audit_events')).toHaveLength(0);
    expect(overview.security.status).toBe('Datenlage unvollständig');
    expect(overview.kpis.open_measures.available).toBe(false);
  });

  it('bindet Mandant, Zeitraum und Filter ausschließlich als Parameter',async()=>{
    statHandlers();
    await getOverview(scope(fullActions as unknown as typeof fullActions[number][]),filter({
      site_id:siteId,category:'patrol',priority:'critical',status:'open',
    }) as never);
    expect(calls('FROM public.watchbook_entries e').length).toBeGreaterThan(0);
    for(const [sql] of calls('FROM public.watchbook_entries e')){
      expect(String(sql)).not.toContain(tenant);
      expect(String(sql)).not.toContain(siteId);
      expect(String(sql)).toContain('e.site_id=$');
      expect(String(sql)).toContain('c.code=$');
      expect(String(sql)).toContain('pr.code=$');
      expect(String(sql)).toContain('r.status=$');
    }
    const values=calls('FROM public.watchbook_entries e')[0]?.[1] as unknown[];
    expect(values[0]).toBe(tenant);
    expect(values).toEqual(expect.arrayContaining([siteId,'patrol','critical','open','2026-11-24','2026-11-30']));
  });
});

describe('P4 KPIs, Sicherheitslage und Auswertungen',()=>{
  it('vergleicht KPIs mit dem vorherigen gleich langen Zeitraum',async()=>{
    statHandlers();
    const overview=await getOverview(scope(fullActions as unknown as typeof fullActions[number][]),filter() as never);
    expect(overview.period).toMatchObject({from:'2026-11-24',to:'2026-11-30',previousFrom:'2026-11-17',
      previousTo:'2026-11-23',days:7,previousAvailable:true});
    expect(overview.kpis.entries).toMatchObject({current:10,previous:7,delta:3,percent:42.9,trend:'neutral'});
    expect(overview.kpis.incidents).toMatchObject({current:5,previous:3,delta:2,trend:'negative'});
    expect(overview.kpis.critical_incidents).toMatchObject({current:1,previous:0,delta:1,available:true});
    expect(overview.kpis.open_measures).toMatchObject({current:3,previous:5,delta:-2,trend:'positive'});
    expect(overview.kpis.completed_measures).toMatchObject({current:4,previous:2,delta:2,trend:'positive'});
    expect(overview.kpis.open_handovers.available).toBe(false);
    expect(overview.kpis.escalated_items.current).toBe(2);
    expect(overview.entries).toMatchObject({total:10,corrected:2});
    expect(overview.sources).toMatchObject({complete:true,stale:false});
  });

  it('unterdrückt den Vergleich bei compare=false',async()=>{
    statHandlers();
    const overview=await getOverview(scope(fullActions as unknown as typeof fullActions[number][]),filter({compare:'false'}) as never);
    expect(overview.period.previousAvailable).toBe(false);
    expect(overview.kpis.entries).toMatchObject({previous:null,delta:null,percent:null,available:false});
    expect(calls('MAX(e.created_at)')).toHaveLength(1);
  });

  it('wendet die dokumentierten Schwellenwerte in der richtigen Reihenfolge an',()=>{
    const metrics={criticalIncidents:0,overdueItems:0,escalatedItems:0,
      unconfirmedHandovers:0,openMeasures:0,integrityViolations:0};
    const sources={entries:true,incidents:true,measures:true,handovers:true,integrity:true,complete:true};
    const status=(values:Partial<typeof metrics>,stale=false,complete=true)=>getSecurityStatus({
      metrics:{...metrics,...values},sources:{...sources,complete},stale,
    }).status;
    expect(SECURITY_THRESHOLDS).toMatchObject({acuteCriticalIncidents:3,acuteEscalatedItems:5,
      acuteIntegrityViolations:1,criticalCriticalIncidents:1,criticalOverdueItems:5,
      criticalUnconfirmedHandovers:3,elevatedOpenMeasures:5,elevatedOverdueItems:1,maxDataAgeHours:24});
    expect(status({})).toBe('Normal');
    expect(status({criticalIncidents:3})).toBe('Akuter Handlungsbedarf');
    expect(status({escalatedItems:5})).toBe('Akuter Handlungsbedarf');
    expect(status({integrityViolations:1})).toBe('Akuter Handlungsbedarf');
    expect(status({criticalIncidents:1})).toBe('Kritische Lage');
    expect(status({overdueItems:5})).toBe('Kritische Lage');
    expect(status({unconfirmedHandovers:3})).toBe('Kritische Lage');
    expect(status({openMeasures:5})).toBe('Erhöhte Aufmerksamkeit');
    expect(status({overdueItems:1})).toBe('Erhöhte Aufmerksamkeit');
    expect(status({criticalIncidents:3},true)).toBe('Datenlage unvollständig');
    expect(status({criticalIncidents:3},false,false)).toBe('Datenlage unvollständig');
    const incomplete=getSecurityStatus({metrics,
      sources:{...sources,complete:false},stale:false});
    expect(incomplete).toMatchObject({complete:false,status:'Datenlage unvollständig'});
    expect(incomplete.reasons[0]).toContain('Nicht alle Datenquellen');
  });

  it('markiert fehlende und veraltete Datenquellen als unvollständige Datenlage',async()=>{
    const old='2020-01-01T00:00:00.000Z';
    statHandlers({
      entry:[entryRow({last_change:old})],measure:[measureRow({last_change:old})],
      incident:[incidentRow({last_change:old})],handover:[handoverRow({last_change:old})],
    },{});
    const stale=await getOverview(scope(fullActions as unknown as typeof fullActions[number][]),filter() as never);
    expect(stale.sources.stale).toBe(true);
    expect(stale.sources.last_data_at).toBe(old);
    expect(stale.security.status).toBe('Datenlage unvollständig');
    handlers=[];
    queryMock.mockClear();
    statHandlers({entry:[],measure:[],incident:[],handover:[]},{});
    const noData=await getOverview(scope(fullActions as unknown as typeof fullActions[number][]),filter() as never);
    expect(noData.sources.last_data_at).toBeNull();
    expect(noData.sources.stale).toBe(true);
  });

  it('weist nicht überprüfbare Integrität nicht als Erfolg aus',async()=>{
    statHandlers({},{});
    const createdAt=fresh();
    const chain=hashChain({site_id:siteId,created_by:userId,created_session_id:'session-1',created_at:createdAt},null);
    on('SELECT * FROM public.watchbook_entries WHERE',[{
      id:entryId,created_at:createdAt,site_id:siteId,created_by:userId,created_session_id:'session-1',
      previous_entry_hash:null,entry_content_hash:chain.contentHash,entry_hash:`tampered-${chain.chainHash}`,entry_hmac:null,
    }]);
    on('SELECT * FROM public.watchbook_revisions WHERE',[]);
    const overview=await getOverview(scope(fullActions as unknown as typeof fullActions[number][]),filter() as never);
    expect(overview.integrity).toMatchObject({valid:false,checked_entries:1,scope:'tenant',
      status_counts:{invalid:1},available:true});
    expect(overview.security.status).toBe('Akuter Handlungsbedarf');
    const monitor=await getIntegrityMonitor(scope(fullActions as unknown as typeof fullActions[number][]),filter() as never);
    expect(monitor).toMatchObject({valid:false,hash_chain_valid:false,invalid_count:1,checked_entries:1});
    expect(monitor.note).toContain('nie als erfolgreich geprüft');
  });

  it('aggregiert Vorfälle inklusive Trends, Kategorien, Schweregrad und Wiederholungen',async()=>{
    statHandlers();
    // Alle vier Abfragen enthalten denselben FROM-Teil; daher auf die
    // unterscheidenden GROUP BY-/HAVING-Klauseln matchen.
    onFirst('GROUP BY label ORDER BY count DESC,label',()=>[{label:'critical',count:1}]);
    onFirst('GROUP BY label ORDER BY count DESC,label LIMIT 50',()=>[{label:'Technischer Defekt',count:3}]);
    onFirst('GROUP BY bucket ORDER BY bucket',()=>[{bucket:'2026-11-24',count:2}]);
    onFirst('HAVING COUNT(DISTINCT i.id)>=2',()=>[{label:'Technischer Defekt',site:'Nord',count:3}]);
    const analysis=await getIncidentAnalysis(scope(['read','incident:read']),filter() as never);
    expect(analysis.stats.total).toBe(5);
    expect(analysis.comparisons?.total).toMatchObject({current:5,previous:3,delta:2,trend:'neutral'});
    expect(analysis.trends).toEqual([{bucket:'2026-11-24',count:2}]);
    expect(analysis.categories[0]).toMatchObject({label:'Technischer Defekt',count:3});
    expect(analysis.severities[0].label).toBe('critical');
    expect(analysis.recurring[0]).toMatchObject({count:3,site:'Nord'});
    expect(analysis.recurring[0].hint).toContain('keine Aussage über Ursache');
  });

  it('berechnet Maßnahmen-Dauer, Median, Verzögerung und Startzeit serverseitig',async()=>{
    statHandlers();
    on('avg_start_hours',()=>[{avg_hours:'2.50',median_hours:'1.75',longest_open_hours:'30.00',
      avg_delay_hours:'0.00',avg_start_hours:'4.25'}]);
    on('GROUP BY label ORDER BY total DESC,label LIMIT 100',()=>[{label:'Nord',total:3,open:1,overdue:1,done:1,critical:0}]);
    on('GROUP BY m.assigned_user_id,a.email',()=>[{assigned_user_id:userId,label:'guard@example.invalid',total:3,open:1,overdue:1,done:1,avg_hours:'2.50'}]);
    const analysis=await getActionAnalysis(scope(['read','task:read']),filter() as never);
    expect(analysis.durations).toMatchObject({avg_hours:2.5,median_hours:1.75,longest_open_hours:30,
      avg_delay_hours:0,avg_start_hours:4.25});
    expect(analysis.durations.definitions.started_at).toContain('operations_measure_history');
    expect(analysis.by_site[0]).toMatchObject({label:'Nord',total:3});
    expect(analysis.by_assignee[0].label).toBe('guard@example.invalid');
    expect(analysis.note).toContain('nicht der Bewertung von Personen');
  });

  it('vergleicht Objekte nur mit vorhandener Bezugsgröße und ohne standortlose Einträge',async()=>{
    on('SELECT DISTINCT s.id,s.name',()=>[{id:siteId,name:'Nord'},{id:otherSite,name:'Süd'}]);
    on("COUNT(*) FILTER (WHERE pr.code='critical')::int critical",()=>[{site_id:siteId,total:4,critical:1}]);
    on('COUNT(*) FILTER (WHERE m.due_at<now()',()=>[{site_id:siteId,open:2,overdue:1,done:1}]);
    on("COUNT(DISTINCT i.id) FILTER (WHERE ap.code='critical')",()=>[{site_id:siteId,total:6,critical:2,open:1}]);
    on("t.code='technical_fault'",()=>[{site_id:siteId,total:3}]);
    on("FILTER (WHERE h.status='open')::int unconfirmed",()=>[{site_id:siteId,total:2,unconfirmed:1}]);
    on('COUNT(*)::int shifts FROM public.schedule_shifts',()=>[{site_id:siteId,shifts:4}]);
    const comparison=await getSiteComparison(scope(fullActions as unknown as typeof fullActions[number][]),filter() as never);
    expect(comparison.items).toHaveLength(2);
    expect(comparison.items[0]).toMatchObject({site_id:siteId,entries:4,critical_entries:1,
      incidents:6,critical_incidents:2,technical_incidents:3,open_measures:2,overdue_measures:1,
      done_measures:1,handovers:2,pending_confirmations:1,shifts:4,incidents_per_100_shifts:150,
      relative_basis:'shifts'});
    expect(comparison.items[1]).toMatchObject({site_id:otherSite,incidents:0,shifts:0,
      incidents_per_100_shifts:null,relative_basis:'absolute'});
    const siteSql=calls('SELECT DISTINCT s.id,s.name')[0]?.[0];
    expect(String(siteSql)).toContain('e.site_id IS NOT NULL');
    expect(String(siteSql)).not.toContain('e.site_id IS NULL');
  });

  it('liefert Arbeitsplanung ohne Team- oder Qualitätsbewertung',async()=>{
    on('pending_feedback',()=>[{assigned_user_id:userId,label:'guard@example.invalid',assigned:3,
      open:1,overdue:1,done:1,pending_feedback:1,avg_hours:'2.50'}]);
    const workload=await getWorkload(scope(['read','task:read']),filter() as never);
    expect(workload.items[0]).toMatchObject({assigned:3,pending_feedback:1,avg_hours:'2.50',
      team:null,team_available:false});
    expect(workload.note).toContain('ohne Leistungsbewertung');
  });

  it('trennt offene Übergaben von nicht erfolgter Übergabe',async()=>{
    statHandlers();
    on('GROUP BY label ORDER BY total DESC,label LIMIT 100',()=>[{label:'Nord',total:4,confirmed:2,unconfirmed:2}]);
    on('GROUP BY bucket ORDER BY bucket',()=>[{bucket:'2026-11-24',count:4}]);
    on('avg_confirmation_hours',()=>[{avg_confirmation_hours:'12.50',late_confirmations:3}]);
    on('cardinality(ws.offered_measure_ids)',()=>[{with_measures:2,with_incidents:1,exceptions:1}]);
    const analysis=await getHandoverAnalysis(scope(['read','handover:read']),filter() as never);
    expect(analysis.stats).toMatchObject({total:4,confirmed:2,open:2,incomplete:2});
    expect(analysis.avg_confirmation_hours).toBe(12.5);
    expect(analysis.open_measure_items).toBe(2);
    expect(analysis.problems).toMatchObject({repeated_incomplete:true,critical_without_confirmation:true});
    expect(analysis.distinction).toContain('getrennt');
  });

  it('zählt zwei Bestätigungen >24 h als wiederholte Verspätung (Regression)',async()=>{
    statHandlers();
    on('GROUP BY label ORDER BY total DESC,label LIMIT 100',()=>[]);
    on('GROUP BY bucket ORDER BY bucket',()=>[]);
    // Zwei Bestätigungen später als 24 h: die Aggregation liefert den Wert
    // im confirmation-Ergebnis; das openItems-Ergebnis enthält bewusst 0.
    on('avg_confirmation_hours',()=>[{avg_confirmation_hours:'26.50',late_confirmations:2}]);
    on('cardinality(ws.offered_measure_ids)',()=>[{with_measures:0,with_incidents:0,exceptions:0,late_confirmations:0}]);
    const analysis=await getHandoverAnalysis(scope(['read','handover:read']),filter() as never);
    expect(analysis.late_confirmations).toBe(2);
    expect(analysis.problems.repeated_late_confirmations).toBe(true);
    expect(analysis.avg_confirmation_hours).toBe(26.5);
    expect(analysis.open_measure_items).toBe(0);
    const confirmationSql=calls('avg_confirmation_hours')[0]?.[0];
    expect(String(confirmationSql)).toContain("ws.confirmed_at>ws.created_at+interval '24 hours'");
  });

  it('überwacht Fristen mit Pagination, Summen und Quellen-Gating',async()=>{
    const pageFilter=filter({page:2,pageSize:5}) as never;
    on("SELECT 'measure' type",()=>[{type:'measure',id:'m1',due_at:'2026-11-27T00:00:00Z'}]);
    on("SELECT 'incident' type",()=>[{type:'incident',id:'i1',due_at:'2026-11-26T00:00:00Z'}]);
    on('due_today',(sql)=>sql.includes('m.escalation_level')
      ?[{total:4,escalated:1,overdue:2,due_today:1,due_soon:3,unanswered:1}]
      :[{total:2,escalated:1,overdue:1,due_today:1,due_soon:2,unanswered:0}]);
    const monitor=await getEscalationMonitor(scope(['read','task:read','incident:read']),pageFilter);
    expect(monitor.items.map(row=>row.id)).toEqual(['i1','m1']);
    expect(monitor.totals).toEqual({total:6,escalated:2,overdue:3,due_today:2,due_soon:5,unanswered:1});
    expect(monitor.page).toBe(2);
    expect(monitor.page_size).toBe(5);
    const measureCall=calls("SELECT 'measure' type")[0];
    expect((measureCall?.[1] as unknown[])?.slice(-2)).toEqual([5,5]);
    expect(monitor.note).toContain('P3-Eskalationslogik');
    queryMock.mockClear();
    const restricted=await getEscalationMonitor(scope(['read','incident:read']),filter() as never);
    expect(calls("SELECT 'measure' type")).toHaveLength(0);
    expect(restricted.totals.total).toBe(2);
  });

  it('zählt due_today nach Fälligkeits- statt Erstellungsdatum',async()=>{
    await getEscalationMonitor(scope(['read','task:read','incident:read']),filter() as never);
    const taskCount=calls('due_today').find(([sql])=>String(sql).includes('m.due_at'));
    const incidentCount=calls('due_today').find(([sql])=>String(sql).includes('i.due_at'));
    expect(String(taskCount?.[0])).toMatch(/m\.due_at[^)]*\)::date=\(\(now\(\) AT TIME ZONE 'Europe\/Berlin'\)\)::date/);
    expect(String(incidentCount?.[0])).toMatch(/i\.due_at[^)]*\)::date=\(\(now\(\) AT TIME ZONE 'Europe\/Berlin'\)\)::date/);
  });

  it('gibt bei fehlender Integritätsberechtigung keine Prüfung aus',async()=>{
    const monitor=await getIntegrityMonitor(scope(['read']),filter() as never);
    expect(monitor).toMatchObject({valid:false,hash_chain_valid:false,authenticated:false,
      checked_entries:0,checked_revisions:0,invalid_count:0});
    expect(calls('SELECT * FROM public.watchbook_entries WHERE')).toHaveLength(0);
  });
});

describe('P4 Auffälligkeiten und Berichtssnapshots',()=>{
  const period={from:'2026-11-24',to:'2026-11-30',previousFrom:'2026-11-17',previousTo:'2026-11-23',days:7} as never;
  const input=()=>({scope:scope(['read']),period,
    overview:{entries:5,incidents:6,critical:1,escalated:2,openMeasures:3,openHandovers:2},
    previous:{incidents:4,critical:1},recurring:[{label:'Technischer Defekt',site:'Nord',count:4}],
    technical:3,overdue:3});

  it('begründet jeden Hinweis mit Regel, Zeitraum, Grundlage und Prüfauftrag',()=>{
    const items=buildAnomalies(input());
    expect(items.map(item=>item.title)).toEqual(expect.arrayContaining([
      'Anstieg der Vorfallzahl','Wiederkehrende Kategorie: Technischer Defekt',
      'Gehäufte überfällige Vorgänge','Gehäufte technische Störungen',
      'Wiederholt nicht bestätigte Schichtübergaben','Offene eskalierte Vorgänge',
    ]));
    for(const item of items){
      expect(item.period).toEqual({from:'2026-11-24',to:'2026-11-30'});
      expect(item.basis).toBeTruthy();
      expect(item.rule).toBeTruthy();
      expect(item.recommended_check).toBeTruthy();
      expect(item.link).toBeTruthy();
      expect(['critical','high','medium']).toContain(item.severity);
    }
    expect(items[0]).toMatchObject({severity:'high',area:'incidents',link:'incidents'});
    expect(buildAnomalies({...input(),previous:null}).some(item=>item.title==='Anstieg der Vorfallzahl')).toBe(false);
    expect(buildAnomalies({...input(),overview:{...input().overview,incidents:5}})
      .some(item=>item.title==='Anstieg der Vorfallzahl')).toBe(false);
  });

  it('erzeugt für alle zehn Berichtstypen berechtigungsgefilterte Snapshots',async()=>{
    expect(REPORT_TYPES).toHaveLength(10);
    expect(REPORT_SECTIONS).toContain('anomalies');
    const sections:Record<string,string>={incident:'incidents',actions:'actions',object:'sites',
      handover:'handovers',escalation:'escalations',integrity:'integrity',management:'anomalies'};
    for(const reportType of REPORT_TYPES){
      queryMock.mockClear();
      const snapshot=await buildReportSnapshot(scope(fullActions as unknown as typeof fullActions[number][]),filter() as never,reportType);
      expect(snapshot).toMatchObject({report_type:reportType,scope:'tenant',period:{from:'2026-11-24'}});
      expect(snapshot.overview).toMatchObject({sources:{complete:true}});
      if(sections[reportType])expect(snapshot).toHaveProperty(sections[reportType]);
    }
  });

  it('schreibt CSV mit BOM, CRLF, Semikolon und sicherem Fallback',()=>{
    const csv=snapshotToCsv({report_type:'management',period:{from:'2026-11-24',to:'2026-11-30'},
      generated_at:'2026-11-30T09:00:00Z',scope:'tenant'});
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('\r\n');
    expect(csv).toContain('"Bericht";"Managementbericht"');
    expect(csv).toContain('"Zeitraum";"2026-11-24 bis 2026-11-30"');
    expect(csv).toContain('"Sicherheitslage";"Datenlage unvollständig"');
    expect(csv.endsWith('\r\n')).toBe(true);
  });

  it('neutralisiert Formelpräfixe, Steuerzeichen und unsichtbare Zeichen in CSV-Zellen',()=>{
    const csv=snapshotToCsv({report_type:'day',period:{from:'=1+1',to:'@SUM(A1)'},
      generated_at:'+cmd',scope:'tenant'});
    // Ein führendes Apostroph neutralisiert die gesamte Zelle, auch wenn ein
    // weiteres Formelzeichen im verketteten Zeitraum erscheint.
    expect(csv).toContain('"\'=1+1 bis @SUM(A1)"');
    expect(csv).toContain('"\'+cmd"');
    expect(csv).not.toMatch(/(^|;)"[=+@-]/);
    for(const value of ['=1+1','+cmd','-cmd','@SUM(A1)','\u0000=1+1','\r=1+1']){
      const cell=csvCell(value);
      expect(cell.startsWith('"\'')).toBe(true);
      expect(cell).not.toContain('\u0000');
      expect(cell).not.toContain('\r');
    }
  });

  it('neutralisiert bidi-Steuerzeichen vor Formelpräfixen in CSV-Zellen',()=>{
    // Das unsichtbare bidi-Zeichen darf weder in der Zelle bleiben noch die
    // Erkennung des Formelpräfixes verhindern.
    const cell=csvCell('\u202e@SUM(A1)');
    expect(cell).not.toContain('\u202e');
    expect(cell.startsWith('"\'')).toBe(true);
  });

  it('erzeugt PDF-Zeilen mit Vergleich, Yen/Unicode und Anomalie-Hinweisen',()=>{
    const lines=snapshotToPdfLines('Sicherheitslage – Nord',{
      report_type:'management',scope:'tenant',generated_at:'2026-11-30T09:00:00Z',
      period:{from:'2026-11-24',to:'2026-11-30'},
      overview:{kpis:{entries:{current:4,previous:3,percent:33.3,available:true},
        incidents:{current:2,previous:null,percent:null,available:false}},
        security:{status:'Erhöhte Aufmerksamkeit'},sources:{complete:true},
        integrity:{available:true,last_check_at:'2026-11-30T08:00:00Z'}},
      anomalies:{items:[{title:'Technischer Defekt',rule:'Mindestens drei Vorfälle gleicher Kategorie.'}]},
    });
    expect(lines[0]).toBe('Sicherheitslage – Nord');
    expect(lines).toContain('Berichtszeitraum: 2026-11-24 bis 2026-11-30 (Europe/Berlin)');
    expect(lines).toContain('Datenquellen vollständig: ja');
    expect(lines).toContain('Sicherheitslage: Erhöhte Aufmerksamkeit');
    expect(lines).toContain('Integrität verfügbar: ja');
    expect(lines.join('\n')).toContain('(Vorzeitraum: 3, 33.3 %)');
    expect(lines.join('\n')).toContain('(kein Vergleichszeitraum vorhanden)');
    expect(lines.join('\n')).toContain('Auffälligkeiten (Hinweise, keine Ursachenaussage)');
  });
});

describe('P4 Router: Authentifizierung, Berechtigungen und CSRF',()=>{
  const paths=[
    ['access','watchbook:read'],['filters','watchbook:read'],['overview','watchbook:read'],
    ['security','watchbook:read'],['incidents','incidents:read'],['actions','operations_measures:read'],
    ['sites','watchbook:read'],['workload','operations_measures:read'],
    ['handovers','watchbook:link:read'],['escalations','incidents:read'],
    ['integrity','watchbook:integrity:read'],['anomalies','watchbook:read'],
    ['templates','watchbook:read'],['reports','watchbook:read'],
  ] as const;

  it('verlangt für alle Intelligence-Pfade eine Sitzung',async()=>{
    activeUser={};
    for(const [path] of paths){
      const response=await request(app).get(`/api/v1/watchbook/intelligence/${path}`);
      expect(response.status).toBe(401);
    }
  });

  it('verweigert fehlende Berechtigungen mit 403 und Audit',async()=>{
    activeUser=session({permissions:[],permission_grants:[]});
    for(const [path] of paths){
      const response=await request(app).get(`/api/v1/watchbook/intelligence/${path}`).set('Cookie',cookies);
      expect(response.status).toBe(403);
    }
    expect(audits('watchbook.access.denied').length).toBeGreaterThan(0);
  });

  it('schaltet Sections ausschließlich nach gewährten Aktionen frei',async()=>{
    activeUser=session({permissions:['watchbook:read'],permission_grants:[]});
    let response=await request(app).get('/api/v1/watchbook/intelligence/access').set('Cookie',cookies);
    expect(response.status).toBe(200);
    expect(response.body.sections).toMatchObject({management_dashboard:true,incident_analysis:false,
      handover_analysis:false,integrity_monitoring:false,reports_exports:false});
    expect(response.body.can_write_reports).toBe(false);
    activeUser=session({permissions:['watchbook:read','watchbook:integrity:read','incidents:read'],permission_grants:[]});
    response=await request(app).get('/api/v1/watchbook/intelligence/access').set('Cookie',cookies);
    expect(response.body.sections).toMatchObject({incident_analysis:true,deadlines_escalations:true,
      integrity_monitoring:true,reports_exports:false});
    activeUser=session();
    response=await request(app).get('/api/v1/watchbook/intelligence/access').set('Cookie',cookies);
    expect(response.body.sections).toMatchObject({incident_analysis:true,action_controlling:true,
      team_overview:true,handover_analysis:true,deadlines_escalations:true,
      integrity_monitoring:true,reports_exports:true});
    expect(response.body.can_read_reports).toBe(true);
    expect(response.body.can_write_reports).toBe(true);
  });

  it('verlangt reports:read und reporting_intelligence:read für Berichtslisten',async()=>{
    activeUser=session({permissions:ALL_CODES.filter(code=>code!=='reporting_intelligence:read'),permission_grants:[]});
    expect((await request(app).get('/api/v1/watchbook/intelligence/templates').set('Cookie',cookies)).status).toBe(403);
    expect((await request(app).get('/api/v1/watchbook/intelligence/reports').set('Cookie',cookies)).status).toBe(403);
    activeUser=session({permissions:ALL_CODES.filter(code=>code!=='reports:read'),permission_grants:[]});
    expect((await request(app).get('/api/v1/watchbook/intelligence/reports').set('Cookie',cookies)).status).toBe(403);
  });

  it('schützt Mutationen durch CSRF und schreibt nur mit reporting_intelligence:write',async()=>{
    const body={name:'Kontrollbericht',report_type:'day',sections:['summary']};
    const noCsrf=await request(app).post('/api/v1/watchbook/intelligence/templates').set('Cookie',cookies).send(body);
    expect(noCsrf.status).toBe(403);
    const created=await request(app).post('/api/v1/watchbook/intelligence/templates').set(headers).send(body);
    expect(created.status).toBe(201);
    expect(audits('watchbook.intelligence.template.created')).toHaveLength(1);
    const patch=await request(app).patch(`/api/v1/watchbook/intelligence/templates/${templateId}`).set('Cookie',cookies).send({name:'Neuer Name'});
    expect(patch.status).toBe(403);
    const remove=await request(app).delete(`/api/v1/watchbook/intelligence/templates/${templateId}`).set('Cookie',cookies);
    expect(remove.status).toBe(403);
  });

  it('verlangt für POST /reports zusätzlich reporting_intelligence:write',async()=>{
    activeUser=session({permissions:ALL_CODES.filter(code=>code!=='reporting_intelligence:write'),permission_grants:[]});
    const response=await request(app).post('/api/v1/watchbook/intelligence/reports').set(headers)
      .send({report_type:'day'});
    expect(response.status).toBe(403);
  });

  it('weist Objekte außerhalb des Standort-Scopes zurück und auditiert die Ablehnung',async()=>{
    activeUser=session({permissions:['watchbook:read'],permission_grants:[{code:'watchbook:read',scope:'site'}]});
    const response=await request(app).get(`/api/v1/watchbook/intelligence/overview?site_id=${otherSite}`).set('Cookie',cookies);
    expect(response.status).toBe(403);
    expect(response.body.error).toContain('Objekt liegt außerhalb');
    expect(audits('watchbook.access.denied').some(values=>values[5]&&
      String((values[5] as Record<string,unknown>).reason)==='site_out_of_scope')).toBe(true);
    expect(calls('COUNT(*)::int total')).toHaveLength(0);
  });

  it('verhindert die Aggregation standortloser Daten im site- und own-Scope',async()=>{
    activeUser=session({permissions:['watchbook:read'],permission_grants:[{code:'watchbook:read',scope:'site'}]});
    expect((await request(app).get('/api/v1/watchbook/intelligence/overview').set('Cookie',cookies)).status).toBe(200);
    const entrySql=calls('FROM public.watchbook_entries e').map(([sql])=>String(sql));
    expect(entrySql.length).toBeGreaterThan(0);
    expect(entrySql.every(sql=>sql.includes('e.site_id=ANY('))).toBe(true);
    expect(entrySql.some(sql=>sql.includes('e.site_id IS NULL'))).toBe(false);
    queryMock.mockClear();
    activeUser=session({permissions:['watchbook:read'],permission_grants:[{code:'watchbook:read',scope:'own'}]});
    expect((await request(app).get('/api/v1/watchbook/intelligence/overview').set('Cookie',cookies)).status).toBe(200);
    expect(calls('FROM public.watchbook_entries e').map(([sql])=>String(sql))
      .every(sql=>sql.includes('e.created_by=$'))).toBe(true);
  });

  it('verlangt ein Objekt des eigenen Mandanten',async()=>{
    activeUser=session({permissions:['watchbook:read'],permission_grants:[]});
    onFirst('SELECT id FROM public.sites WHERE tenant_id=$1 AND id=$2',()=>[]);
    const response=await request(app).get(`/api/v1/watchbook/intelligence/overview?site_id=${otherSite}`).set('Cookie',cookies);
    expect(response.status).toBe(400);
    expect(response.body.error).toContain('nicht zum Mandanten');
  });

  it('schränkt Vorlagen auf den Ersteller ein und auditiert fremde Vorlagen',async()=>{
    on('FROM public.watchbook_report_templates WHERE tenant_id=$1 ORDER BY name LIMIT 200',()=>[
      {id:templateId,name:'Eigene Vorlage',report_type:'day',sections:[],filters:{},options:{},created_by:userId},
      {id:reportId,name:'Fremde Vorlage',report_type:'day',sections:[],filters:{},options:{},created_by:otherUserId},
    ]);
    on('SELECT * FROM public.watchbook_report_templates WHERE tenant_id=$1 AND id=$2',()=>[
      {id:reportId,name:'Fremde Vorlage',report_type:'day',created_by:otherUserId},
    ]);
    activeUser=session({permissions:['watchbook:read',...REPORT_CODES],permission_grants:[
      {code:'watchbook:read',scope:'own'},
      ...REPORT_CODES.map(code=>({code,scope:'tenant' as const})),
    ]});
    const list=await request(app).get('/api/v1/watchbook/intelligence/templates').set('Cookie',cookies);
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0].name).toBe('Eigene Vorlage');
    expect(list.body.items[0].created_by).toBeUndefined();
    const denied=await request(app).patch(`/api/v1/watchbook/intelligence/templates/${reportId}`).set(headers).send({name:'Change'});
    expect(denied.status).toBe(403);
    expect(audits('watchbook.access.denied').some(values=>(values[5] as Record<string,unknown>)?.reason==='template_owner_mismatch')).toBe(true);
  });

  it('filtert Berichte nach created_by beziehungsweise Snapshot-Standort',async()=>{
    const snapshot={period:{from:'2026-11-24',to:'2026-11-30'},site_id:siteId};
    on('FROM public.watchbook_report_runs\n      WHERE tenant_id',()=>[
      {id:reportId,report_type:'day',title:'Eigener Bericht',created_by:userId,snapshot},
      {id:templateId,report_type:'day',title:'Fremder Bericht',created_by:otherUserId,snapshot},
    ]);
    activeUser=session({permissions:['watchbook:read',...REPORT_CODES],permission_grants:[
      {code:'watchbook:read',scope:'own'},
      ...REPORT_CODES.map(code=>({code,scope:'tenant' as const})),
    ]});
    const list=await request(app).get('/api/v1/watchbook/intelligence/reports').set('Cookie',cookies);
    expect(list.status).toBe(200);
    expect(list.body.items.map((row:{title:string})=>row.title)).toEqual(['Eigener Bericht']);
    expect(list.body.items[0].snapshot).toBeUndefined();
    activeUser=session({permissions:['watchbook:read',...REPORT_CODES],permission_grants:[
      {code:'watchbook:read',scope:'site'},
      ...REPORT_CODES.map(code=>({code,scope:'tenant' as const})),
    ]});
    on('SELECT * FROM public.watchbook_report_runs WHERE tenant_id=$1 AND id=$2',()=>[
      {id:templateId,report_type:'day',title:'Fremder Bericht',created_by:otherUserId,snapshot:{site_id:otherSite}},
    ]);
    expect((await request(app).get(`/api/v1/watchbook/intelligence/reports/${templateId}`).set('Cookie',cookies)).status).toBe(403);
    expect(audits('watchbook.access.denied').some(values=>(values[5] as Record<string,unknown>)?.reason==='report_out_of_scope')).toBe(true);
  });

  it('erzeugt Berichtsläufe mit validierten Filtern und Audit',async()=>{
    on('INSERT INTO public.watchbook_report_runs',()=>[{id:reportId,report_type:'management',
      title:'Managementbericht',status:'ready',file_name:'watchbook-management-2026-11-30.pdf',
      created_at:fresh(),completed_at:fresh()}]);
    const response=await request(app).post('/api/v1/watchbook/intelligence/reports').set(headers)
      .send({report_type:'management',title:'Managementbericht',filters:{preset:'7d'}});
    expect(response.status).toBe(201);
    expect(response.body.snapshot.report_type).toBe('management');
    expect(audits('watchbook.intelligence.report.generated')).toHaveLength(1);
    const insert=calls('INSERT INTO public.watchbook_report_runs')[0];
    expect((insert?.[1] as unknown[])?.[4]).toBe(userId);
    expect(String((insert?.[1] as unknown[])?.[6])).toContain('"preset":"7d"');
  });

  it('lehnt unbekannte Formate ab, exportiert CSV sicher und auditiert den Export',async()=>{
    const snapshot={period:{from:'2026-11-24',to:'2026-11-30'},generated_at:'2026-11-30T09:00:00Z',
      scope:'tenant',report_type:'day',overview:{kpis:{evil:{current:'=1+1'}},
        security:{status:'Datenlage unvollständig'}}};
    on('SELECT * FROM public.watchbook_report_runs WHERE tenant_id=$1 AND id=$2',()=>[
      {id:reportId,report_type:'day',title:'Bericht',snapshot},
    ]);
    expect((await request(app).get(`/api/v1/watchbook/intelligence/reports/${reportId}/export?format=exe`).set('Cookie',cookies)).status).toBe(400);
    const csv=await request(app).get(`/api/v1/watchbook/intelligence/reports/${reportId}/export?format=csv`).set('Cookie',cookies);
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv; charset=utf-8');
    expect(csv.headers['content-disposition']).toContain('watchbook-day-2026-11-30.csv');
    expect(csv.text.startsWith('\uFEFF')).toBe(true);
    expect(csv.text).toContain('"\'=1+1"');
    expect(csv.text).toContain('"Sicherheitslage";"Datenlage unvollständig"');
    expect(audits('watchbook.intelligence.report.exported').some(values=>values[5]?.format==='csv')).toBe(true);
    const pdf=await request(app).get(`/api/v1/watchbook/intelligence/reports/${reportId}/export?format=pdf`).set('Cookie',cookies);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect(pdf.body.subarray(0,4).toString()).toBe('%PDF');
    expect(audits('watchbook.intelligence.report.exported').some(values=>values[5]?.format==='pdf')).toBe(true);
  });
});

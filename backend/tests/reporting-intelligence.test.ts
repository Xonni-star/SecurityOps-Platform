import {describe,expect,it} from '@jest/globals';
import {parseReportingFilters} from '../src/services/reporting-domain.js';
import type {DashboardKpi} from '../src/services/reporting-dashboard.js';
import {
  buildManagementAmpel,evaluateThresholds,nextScheduleRun,schedulePeriod as period,
  trendAnalysis,benchmark,validateTimeZone,type Threshold,
} from '../src/services/reporting-intelligence.js';

const filters=parseReportingFilters({from:'2026-11-01',to:'2026-11-30',view:'zeitraum'});
const tenantId='11111111-1111-4111-8111-111111111111';

function kpi(overrides:Partial<DashboardKpi>):DashboardKpi{
  return {
    id:'alarme_offen',label:'Offene Alarme',definition:'Echte Alarme',unit:'Alarme',module:'alarms',
    module_title:'Alarm- und Leitstellenlage',basis:'zeitraum',value:10,previous_value:8,delta:2,
    delta_percent:25,bewertung:'verschlechterung',trend:'up',gut_bei:'niedrig',
    bezugszeitraum:'Zeitraum',datenbereich:'Mandant',einschraenkung:null,
    drilldown:'/api/v1/reports/center/modules/alarms',
    ...overrides,
  } as DashboardKpi;
}

function threshold(overrides:Partial<Threshold>):Threshold{
  return {id:'22222222-2222-4222-8222-222222222222',tenant_id:tenantId,kpi_id:'alarme_offen',
    mode:'absolute',operator:'gt',threshold:12,severity:'warning',enabled:true,
    created_at:'2026-11-01T00:00:00.000Z',updated_at:'2026-11-01T00:00:00.000Z',...overrides};
}

describe('Reporting Intelligence reine Auswertung',()=>{
  it('legt Pläne in der lokalen Wandzeit unabhängig von Sommer-/Winterzeit fest',()=>{
    const summer=nextScheduleRun({frequency:'daily',timezone:'Europe/Berlin',hour:8,minute:30},
      new Date('2026-07-15T06:00:00.000Z'));
    expect(summer.toISOString()).toBe('2026-07-15T06:30:00.000Z');
    const winter=nextScheduleRun({frequency:'daily',timezone:'Europe/Berlin',hour:8,minute:30},
      new Date('2026-01-15T07:00:00.000Z'));
    expect(winter.toISOString()).toBe('2026-01-15T07:30:00.000Z');
    const weekly=nextScheduleRun({frequency:'weekly',timezone:'Europe/Berlin',hour:7,minute:0,weekday:1},
      new Date('2026-11-15T10:00:00.000Z'));
    expect(weekly.toISOString()).toBe('2026-11-16T06:00:00.000Z');
    const monthly=nextScheduleRun({frequency:'monthly',timezone:'Europe/Berlin',hour:7,minute:0,day_of_month:28},
      new Date('2026-11-15T10:00:00.000Z'));
    expect(monthly.toISOString()).toBe('2026-11-28T06:00:00.000Z');
    expect(validateTimeZone('Europe/Berlin')).toBe(true);
    expect(validateTimeZone('Nicht/Zeitzone')).toBe(false);
  });

  it('beschreibt abgeschlossene Planungsintervalle ohne Überlappung',()=>{
    expect(period({frequency:'daily',timezone:'Europe/Berlin'},new Date('2026-11-15T10:00:00Z')))
      .toEqual({from:'2026-11-14',to:'2026-11-14'});
    expect(period({frequency:'weekly',timezone:'Europe/Berlin'},new Date('2026-11-18T10:00:00Z')))
      .toEqual({from:'2026-11-09',to:'2026-11-15'});
    expect(period({frequency:'monthly',timezone:'Europe/Berlin'},new Date('2026-11-18T10:00:00Z')))
      .toEqual({from:'2026-10-01',to:'2026-10-31'});
  });

  it('wertet absolute und relative Regeln gegen echte KPI-Werte aus',()=>{
    const value=kpi({});
    const absolute=evaluateThresholds([value],[threshold({threshold:12})]);
    expect(absolute[0]).toMatchObject({breached:false,deviation:-2,severity:'warning'});
    expect(absolute[0].description).toContain('größer oder gleich');
    const change=evaluateThresholds([value],[threshold({mode:'change',operator:'gt',threshold:20})]);
    expect(change[0]).toMatchObject({breached:true,delta_percent:25,deviation:5});
    expect(change[0].description).toContain('Vorperiode');
    const disabled=evaluateThresholds([value],[threshold({enabled:false})]);
    expect(disabled).toHaveLength(0);
    expect(evaluateThresholds([value],[threshold({kpi_id:'unbekannt'})])).toHaveLength(0);
  });

  it('leitet Ampelstufen aus Vorperiode, Regeln und offenen Anomalien ab',()=>{
    const dashboard={filters,kpis:[kpi({}),kpi({id:'schluessel_verfuegbar',label:'Verfügbare Schlüssel',
      bewertung:'unveraendert',delta:0,delta_percent:0,value:15,previous_value:15})]};
    const green=buildManagementAmpel(dashboard,[],[]);
    expect(green.overall).toBe('amber');
    expect(green.counts).toEqual({green:1,amber:1,red:0});
    const withBreach=buildManagementAmpel(dashboard,[threshold({severity:'critical',threshold:5})],[]);
    expect(withBreach.overall).toBe('red');
    expect(withBreach.items[0].reasons.join(' ')).toContain('Grenzwert');
    const acknowledged=buildManagementAmpel(dashboard,[],[]);
    expect(acknowledged.counts).toEqual(green.counts);
  });

  it('erzeugt erst ab sieben echten Kalendertagen eine Prognose',async()=>{
    const run=async()=>({rows:Array.from({length:5},(_unused,index)=>({
      label:`2026-11-0${index+1}`,value:10+index,
    }))});
    const insufficient=await trendAnalysis(tenantId,'alarms',filters,null,run);
    expect(insufficient.analysis.forecast).toEqual([]);
    expect(insufficient.analysis.message).toContain('mindestens sieben');
    const fullRun=async()=>({rows:Array.from({length:10},(_unused,index)=>({
      label:`2026-11-${String(index+1).padStart(2,'0')}`,value:10+index*2,
    }))});
    const trend=await trendAnalysis(tenantId,'alarms',filters,null,fullRun);
    expect(trend.analysis).toMatchObject({data_points:10,trend:'steigend'});
    expect(trend.analysis.forecast).toHaveLength(7);
    expect(trend.analysis.forecast[0]).toMatchObject({label:'2026-11-11'});
    expect(trend.analysis.forecast[0].lower).toBeLessThanOrEqual(trend.analysis.forecast[0].value);
    expect(trend.analysis.message).toContain('keine zugesicherten Zukunftswerte');
  });

  it('vergleicht Gruppen ausschließlich aus dem berechtigten reportingQuery-Aggregat',async()=>{
    const seen:Array<{sql:string;values:unknown[]}>=[];
    const run=async(sql:string,values:unknown[])=>{
      seen.push({sql,values});
      return {rows:[{key:'site-a',label:'Objekt A',value:12},{key:'site-b',label:'Objekt B',value:8}]};
    };
    const result=await benchmark(tenantId,'alarms','site',filters,null,run);
    expect(result.summary).toMatchObject({total:20,groups:2,average:10,median:10});
    expect(result.rows[0]).toMatchObject({key:'site-a',rank:1,share:60,delta_percent:20});
    expect(result.rows[0].drilldown).toContain('/api/v1/reports/center/modules/alarms');
    expect(result.rows[0].drilldown).toContain('site_id=site-a');
    expect(seen[0].values).toContain(tenantId);
    const siteId='00000000-0000-4000-8000-0000000000aa';
    const filtered=parseReportingFilters({...filters,site_id:siteId});
    await benchmark(tenantId,'alarms','site',filtered,null,async(_sql,values)=>{
      expect(values).toContain(siteId);
      return {rows:[]};
    });
  });
});

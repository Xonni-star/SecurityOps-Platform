/** @vitest-environment jsdom */
import {beforeEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,within} from '@testing-library/react';

const apiMock=vi.hoisted(()=>vi.fn());
const permissionMock=vi.hoisted(()=>vi.fn<(code:string)=>boolean>(()=>true));
vi.mock('../src/lib/api',()=>({api:apiMock,hasPermission:permissionMock}));
import {Reports} from '../src/pages/Reports';

const module={
  key:'A',slug:'alarms',title:'Alarme und Vorfälle',description:'Offene Alarme',source:'alarms',
  filters:['from','to'],time_field:'triggered_at',permission:'alarms:read',allowed_scopes:['tenant','site','system'],
  kpis:[{id:'alarme_offen',label:'Offene Alarme',unit:null}],
};
const modules={generated_at:'2026-11-29T10:00:00Z',timezone:'Europe/Berlin',can_write:true,modules:[module]};
const filters={from:'2026-11-01',to:'2026-11-30',view:'zeitraum',as_of:'',site_id:null,customer_id:null,
  employee_id:null,q:null,status:null,status_zusatz:null,kategorie:null,merkmal:null,merkmal_zusatz:null,
  ohne_objekt:false,sort:'occurred_at',order:'desc',page:1,page_size:25,tag:'',woche:''};
const ampel={generated_at:'2026-11-29T10:00:00Z',timezone:'Europe/Berlin',filters,overall:'amber',
  counts:{green:0,amber:1,red:0},items:[{
    kpi_id:'alarme_offen',label:'Offene Alarme',value:4,previous_value:2,delta:2,delta_percent:100,
    bewertung:'verschlechterung',level:'amber',reasons:['Schwellenwert überschritten.'],
    module:'alarms',module_title:'Alarme und Vorfälle',
    drilldown:'/api/v1/reports/center/modules/alarms?from=2026-11-01&to=2026-11-30&view=zeitraum',
  }]};
const thresholds={thresholds:[{id:'th-1',tenant_id:'tenant-1',kpi_id:'alarme_offen',mode:'absolute',
  operator:'gt',threshold:3,severity:'warning',enabled:true,created_at:'2026-11-01T00:00:00Z',
  updated_at:'2026-11-01T00:00:00Z'}],available_kpis:[{id:'alarme_offen',label:'Offene Alarme',module:'alarms'}]};
const anomaly={id:'00000000-0000-4000-8000-000000000001',tenant_id:'tenant-1',kpi_id:'alarme_offen',
  module:'alarms',severity:'warning',title:'Auffälligkeit: Offene Alarme',description:'Wert über Grenzwert',
  value:4,previous_value:2,threshold:3,mode:'absolute',operator:'gt',delta_percent:100,
  period_from:'2026-11-01',period_to:'2026-11-30',status:'open',source_key:'anomaly:1',
  last_detected_at:'2026-11-29T09:00:00Z',details:{},site_id:null};
const quality={id:'00000000-0000-4000-8000-000000000002',tenant_id:'tenant-1',check_key:'employee_without_site',
  entity_type:'employee',entity_id:'employee-1',severity:'warning',title:'Person ohne Objekt',
  description:'Keine gültige Objektzuordnung',status:'open',source_key:'quality:1',site_id:null,
  details:{},last_detected_at:'2026-11-29T08:00:00Z',measure_id:null};
const schedule={id:'00000000-0000-4000-8000-000000000003',tenant_id:'tenant-1',name:'Monatsbericht',
  modules:['alarms'],format:'pdf',frequency:'daily',hour:8,minute:0,weekday:null,day_of_month:null,
  timezone:'Europe/Berlin',filters,recipient_user_ids:[],site_id:null,enabled:true,
  next_run_at:'2026-11-30T07:00:00Z',last_run_at:null,last_status:null,created_by:'user-1',
  created_session_id:'session-1',run_count:0};
const run={id:'00000000-0000-4000-8000-000000000004',tenant_id:'tenant-1',schedule_id:schedule.id,
  status:'completed',period_from:'2026-11-01',period_to:'2026-11-30',attempts:1,error_message:null,
  next_retry_at:null,finished_at:'2026-11-29T10:00:00Z',document_id:'00000000-0000-4000-8000-000000000005',
  file_sha256:'abc',size_bytes:2048,created_at:'2026-11-29T09:59:00Z'};
const page=<T,>(rows:T[])=>({rows,total:rows.length,page:1,page_size:25,page_count:1});
const trend={module:'alarms',filters,series:[
  {label:'2026-11-20',value:1},{label:'2026-11-21',value:2},{label:'2026-11-22',value:3},
  {label:'2026-11-23',value:2},{label:'2026-11-24',value:4},{label:'2026-11-25',value:3},
  {label:'2026-11-26',value:5}],analysis:{data_points:7,trend:'steigend',slope:0.5,intercept:1,
  r_squared:0.6,forecast:[{label:'2026-11-27',value:5,lower:4,upper:6}],message:'Prognose aus 7 Tagen.'}};
const benchmark={module:'alarms',dimension:'site',filters,rows:[{key:'site-1',label:'Nord',value:4,
  share:100,average:4,median:4,rank:1,delta_percent:0,
  drilldown:'/api/v1/reports/center/modules/alarms?from=2026-11-01&to=2026-11-30&site_id=site-1'}],
  summary:{total:4,groups:1,average:4,median:4}};

function callPath(prefix:string){
  const calls=apiMock.mock.calls.filter(([path])=>String(path).startsWith(prefix));
  return String(calls[calls.length-1]?.[0]??'');
}
function callOptions(prefix:string,method?:string){
  const calls=apiMock.mock.calls.filter(([path,options])=>String(path).startsWith(prefix)
    &&(!method||String((options as RequestInit|undefined)?.method??'GET')===method));
  return calls[calls.length-1]?.[1] as RequestInit|undefined;
}

beforeEach(()=>{
  cleanup();apiMock.mockReset();permissionMock.mockReset();permissionMock.mockReturnValue(true);
  window.history.replaceState(null,'','/reports?ansicht=intelligence&von=2026-11-01&bis=2026-11-30');
  vi.spyOn(window,'open').mockImplementation(()=>null);
  apiMock.mockImplementation(async(path:string)=>{
    if(path.startsWith('/reports/center'))throw new Error('Center darf in der Intelligence-Ansicht nicht geladen werden');
    if(path.startsWith('/reports/intelligence/modules'))return modules;
    if(path.startsWith('/reports/intelligence/management'))return ampel;
    if(path.startsWith('/reports/intelligence/thresholds'))return thresholds;
    if(path.startsWith('/reports/intelligence/anomalies/detect'))return {detected:1,rows:[anomaly]};
    if(path.startsWith('/reports/intelligence/anomalies'))return page([anomaly]);
    if(path.startsWith('/reports/intelligence/quality/scan'))return {findings:1,rows:[quality]};
    if(path.startsWith('/reports/intelligence/quality'))return page([quality]);
    if(path.startsWith('/reports/intelligence/measures'))return page([]);
    if(path.startsWith(`/reports/intelligence/schedules/${schedule.id}/runs`))return {runs:[run]};
    if(path.startsWith('/reports/intelligence/schedules'))return {schedules:[schedule]};
    if(path.startsWith('/reports/intelligence/jobs'))return {jobs:[{id:'job-1',tenant_id:'tenant-1',
      job_type:'anomaly_detection',job_key:'2026-11-29',status:'completed',attempts:1,
      started_at:'2026-11-29T08:00:00Z',finished_at:'2026-11-29T08:01:00Z',error_message:null}]};
    if(path.startsWith('/reports/intelligence/trends'))return trend;
    if(path.startsWith('/reports/intelligence/benchmark'))return benchmark;
    if(path==='/sites')return [{id:'site-1',name:'Nord'}];
    if(path==='/customers')return [{id:'customer-1',name:'Beispielkunde'}];
    if(path==='/employees')return [{id:'employee-1',name:'A. Schmidt'}];
    return [];
  });
});

describe('Reporting Intelligence Ansicht',()=>{
  it('zeigt Ampel, Prognose und Vergleich aus den echter API-Antworten',async()=>{
    render(<Reports/>);
    expect(await screen.findByRole('heading',{name:'Reporting-Zentrum'})).toBeTruthy();
    expect(await screen.findByRole('heading',{name:/Management-Ampel/})).toBeTruthy();
    expect((await screen.findAllByText('Gelb')).length).toBeGreaterThan(0);
    expect(await screen.findByRole('heading',{name:/Trends und Prognosen/})).toBeTruthy();
    expect(screen.getByText(/Prognose aus 7 Tagen/)).toBeTruthy();
    expect(await screen.findByRole('heading',{name:/Kunden- und Objektvergleich/})).toBeTruthy();
    expect(screen.getByRole('table',{name:'Vergleich nach Objekt'})).toBeTruthy();
    expect(apiMock.mock.calls.some(([path])=>String(path).includes('/reports/center/overview'))).toBe(false);
    expect(callPath('/reports/intelligence/management')).toContain('from=2026-11-01');
  });

  it('bleibt bei fehlender Vergleichssumme ohne erfundene Kennzahlen bedienbar',async()=>{
    apiMock.mockImplementation(async(path:string)=>{
      if(path.startsWith('/reports/intelligence/modules'))return modules;
      if(path.startsWith('/reports/intelligence/management'))return ampel;
      if(path.startsWith('/reports/intelligence/benchmark'))return {module:'alarms',dimension:'site',filters,rows:[]};
      if(path.startsWith('/reports/intelligence/'))return page([]);
      return [];
    });
    render(<Reports/>);
    expect(await screen.findByText('Keine Vergleichssumme verfügbar.')).toBeTruthy();
  });

  it('speichert Schwellenwerte über die geprüfte Schreib-API',async()=>{
    render(<Reports/>);
    const form=await screen.findByRole('form',{name:'Schwellenwert konfigurieren'});
    fireEvent.change(within(form).getByLabelText('Grenzwert'),{target:{value:'5'}});
    fireEvent.click(within(form).getByRole('button',{name:'Regel speichern'}));
    await vi.waitFor(()=>{
      const options=callOptions('/reports/intelligence/thresholds','POST');
      expect(options?.method).toBe('POST');
      expect(JSON.parse(String(options?.body))).toMatchObject({kpi_id:'alarme_offen',
        mode:'absolute',operator:'gt',threshold:5,severity:'warning',enabled:true});
    });
    expect(await screen.findByText(/Schwellenwert wurde gespeichert/)).toBeTruthy();
  });

  it('ändert Anomalie-Status, erkennt Regeln und erstellt eine verknüpfte Maßnahme',async()=>{
    render(<Reports/>);
    const table=await screen.findByRole('table',{name:'Erkannte Auffälligkeiten'});
    fireEvent.click(within(table).getByRole('button',{name:'Bestätigen'}));
    await vi.waitFor(()=>expect(callOptions('/reports/intelligence/anomalies/00000000','PATCH')?.method).toBe('PATCH'));
    fireEvent.click(await screen.findByRole('button',{name:'Auffälligkeiten jetzt erkennen'}));
    await vi.waitFor(()=>expect(callOptions('/reports/intelligence/anomalies/detect','POST')?.method).toBe('POST'));
    const anomalySection=await screen.findByRole('heading',{name:'Auffälligkeiten'});
    fireEvent.click(within(anomalySection.closest('section')!).getByRole('button',{name:'Maßnahme'}));
    const dialog=await screen.findByRole('dialog',{name:'Maßnahme aus Reporting erstellen'});
    fireEvent.change(within(dialog).getByLabelText('Titel'),{target:{value:'Alarme prüfen'}});
    fireEvent.click(within(dialog).getByRole('button',{name:'Maßnahme anlegen'}));
    await vi.waitFor(()=>{
      const options=callOptions('/reports/intelligence/measures','POST');
      expect(options?.method).toBe('POST');
      expect(JSON.parse(String(options?.body))).toMatchObject({title:'Alarme prüfen',
        source_type:'reporting_anomaly',source_id:anomaly.id});
    });
  });

  it('legt einen Plan mit echtem Filterkontext an und öffnet das generierte Dokument',async()=>{
    render(<Reports/>);
    const form=await screen.findByRole('form',{name:'Berichtsplan anlegen'});
    fireEvent.change(within(form).getByLabelText('Name'),{target:{value:'Monatsbericht'}});
    const moduleSelect=within(form).getByLabelText('Module');
    fireEvent.change(moduleSelect,{target:{value:'alarms'}});
    fireEvent.click(within(form).getByRole('button',{name:'Plan anlegen'}));
    await vi.waitFor(()=>{
      const options=callOptions('/reports/intelligence/schedules','POST');
      expect(options?.method).toBe('POST');
      expect(JSON.parse(String(options?.body))).toMatchObject({name:'Monatsbericht',
        modules:['alarms'],format:'pdf',filters:{from:'2026-11-01',to:'2026-11-30',view:'zeitraum'}});
    });
    const documentButton=await screen.findByRole('button',{name:'Dokument öffnen'});
    fireEvent.click(documentButton);
    expect(window.open).toHaveBeenCalledWith(expect.stringContaining('bereich=berichte'),'_blank',
      'noopener,noreferrer');
  });

  it('wechselt über die Ampel mit identischem Filter zurück ins Reporting-Zentrum',async()=>{
    apiMock.mockImplementation(async(path:string)=>{
      if(path.startsWith('/reports/center/overview'))return {generated_at:'2026-11-29T10:00:00Z',
        timezone:'Europe/Berlin',filters,scope:'tenant',modules:[{...module,total:1}]};
      if(path.startsWith('/reports/center/dashboard'))return {generated_at:'2026-11-29T10:00:00Z',
        timezone:'Europe/Berlin',filters,comparison:{...filters,label:'Vorperiode'},
        config:{soon_days:30,timezone:'Europe/Berlin'},scope:'tenant',kpis:[]};
      if(path.startsWith('/reports/center/modules/alarms'))return {module,filters,total:0,page:1,
        page_size:25,page_count:1,rows:[]};
      if(path.startsWith('/reports/center/analytics'))return {module,filters,time_field:'triggered_at',charts:[]};
      if(path.startsWith('/reports/intelligence/modules'))return modules;
      if(path.startsWith('/reports/intelligence/management'))return ampel;
      if(path.startsWith('/reports/intelligence/'))return page([]);
      return [];
    });
    render(<Reports/>);
    fireEvent.click(await screen.findByRole('button',{name:'Im Reporting-Zentrum öffnen'}));
    await vi.waitFor(()=>expect(window.location.search).not.toContain('ansicht=intelligence'));
    expect(await screen.findByRole('heading',{name:'Alarme und Vorfälle'})).toBeTruthy();
    expect(callPath('/reports/center/modules/alarms')).toContain('from=2026-11-01');
  });

  it('zeigt Leer- und Fehlerzustände ohne Ersatzdaten',async()=>{
    apiMock.mockImplementation(async(path:string)=>{
      if(path.startsWith('/reports/intelligence/modules'))return modules;
      if(path.startsWith('/reports/intelligence/management'))return {...ampel,items:[],overall:'keine_daten',counts:{green:0,amber:0,red:0}};
      if(path.startsWith('/reports/intelligence/trends'))return {...trend,series:[],analysis:{...trend.analysis,
        data_points:0,trend:'unzureichend',forecast:[],message:'Zu wenige Daten.'}};
      if(path.startsWith('/reports/intelligence/benchmark'))return {...benchmark,rows:[]};
      if(path.startsWith('/reports/intelligence/'))return page([]);
      if(path==='/sites')return [];
      return [];
    });
    render(<Reports/>);
    expect(await screen.findByText('Für Ihre Berechtigungen liegen keine auswertbaren Kennzahlen vor.')).toBeTruthy();
    expect(screen.getByText('Keine Daten')).toBeTruthy();

    cleanup();
    apiMock.mockImplementation(async(path:string)=>{
      if(path.startsWith('/reports/intelligence/modules'))throw new Error('Intelligence-Dienst nicht erreichbar');
      return [];
    });
    render(<Reports/>);
    expect(await screen.findByText(/Intelligence-Dienst nicht erreichbar/)).toBeTruthy();
    expect(screen.getByRole('button',{name:'Erneut laden'})).toBeTruthy();
  });

  it('verlangt die gesonderte Intelligence-Berechtigung ohne Intelligence-Requests',()=>{
    permissionMock.mockImplementation((code:string)=>code==='reports:read');
    render(<Reports/>);
    expect(screen.getByText(/zusätzliche Berechtigung reporting_intelligence:read/)).toBeTruthy();
    expect(apiMock.mock.calls.some(([path])=>String(path).startsWith('/reports/intelligence'))).toBe(false);
  });
});

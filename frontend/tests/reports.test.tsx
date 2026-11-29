/** @vitest-environment jsdom */
import {beforeEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,within} from '@testing-library/react';

const apiMock=vi.hoisted(()=>vi.fn());
const permissionMock=vi.hoisted(()=>vi.fn(()=>true));
vi.mock('../src/lib/api',()=>({api:apiMock,hasPermission:permissionMock}));
import {Reports} from '../src/pages/Reports';

const module={
  key:'C',slug:'documents',title:'Dokumentenmanagement',description:'Dokumente und Freigabestatus',
  source:'dms_documents',filters:['from','to'],
};
const row={
  id:'doc-1',label:'Prüfprotokoll',status:'approved',occurred_at:'2026-11-20T10:00:00Z',
  site_id:null,customer_id:null,employee_id:null,site_name:'Nordgebäude',customer_name:'Beispielkunde',
  employee_name:'A. Schmidt',details:{Dokumentart:'Prüfprotokoll',Version:2},metric:12.5,metric_label:'KiB',total:1,
};
const filters={
  from:'2026-11-01',to:'2026-11-30',view:'zeitraum',as_of:'2026-11-30',tag:'',woche:'',
  kategorie:'',ohne_objekt:false,merkmal:null,site_id:null,customer_id:null,employee_id:null,
  q:null,status:null,status_zusatz:null,merkmal_zusatz:null,
  sort:'occurred_at',order:'desc',page:1,page_size:25,
};
const overview={
  generated_at:'2026-11-28T10:00:00Z',timezone:'Europe/Berlin',filters,
  scope:'tenant',modules:[{...module,total:1,time_field:'Erstellungsdatum'}],
};
const detail={module,filters,total:1,page:1,page_size:25,page_count:1,rows:[row]};
const kpi={
  id:'dokumente_gesamt',label:'Dokumente gesamt',definition:'Aktive Dokumente im gewählten Zeitraum.',
  unit:'Dokumente',calculation:'Aggregation aus dms_documents für den Kalenderzeitraum.',
  reference:'Bezugszeitraum 2026-11-01 bis 2026-11-30',data_scope:'Dokumentenmanagement · Quelle dms_documents · Zeitfeld Erstellungsdatum',
  permission_note:'Zusätzlich zu reports:read wird dms:read benötigt.',soon_days:null,
  basis:'zeitraum',value:1,previous_value:2,delta:-1,delta_percent:-50,trend:'down',
  bewertung:'unveraendert',module:'documents',module_key:'C',module_title:'Dokumentenmanagement',
  drilldown:'/api/v1/reports/center/modules/documents?from=2026-11-01&to=2026-11-30&view=zeitraum&status_zusatz=approved',
  drilldown_hinweis:null,
};
const dashboard={
  generated_at:'2026-11-28T10:00:00Z',timezone:'Europe/Berlin',filters,
  comparison:{...filters,from:'2026-10-02',to:'2026-10-31',label:'Vorperiode'},
  stichtag_comparison:{...filters,as_of:'2026-10-31',label:'Stichtag am Ende der Vorperiode'},
  config:{soon_days:30,timezone:'Europe/Berlin'},scope:'tenant',kpis:[kpi],
};
const chart=(id:string,title:string,label:string,drilldown_filter:Record<string,unknown>)=>({
  id,title,definition:'Anzahl Datensätze je Fachmerkmal im gewählten Zeitraum.',
  data:[{label,value:1,drilldown_filter}],
});
const analytics={
  module,filters,time_field:'Erstellungsdatum',soon_days:30,
  charts:[
    chart('status','Statusverteilung','approved',{status:'approved'}),
    chart('day','Tagesverlauf','2026-11-20',{from:'2026-11-20',to:'2026-11-20'}),
    chart('week','Wochenverlauf','2026-I47',{from:'2026-11-16',to:'2026-11-22'}),
    chart('site','Objektverteilung','Nordgebäude',{site_id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'}),
    chart('category','Kategorien','Prüfprotokoll',{kategorie:'Prüfprotokoll'}),
  ],
};

function setUrl(query:string){
  window.history.replaceState(null,'',`${window.location.pathname}${query}`);
}

function latestCall(prefix:string){
  const calls=apiMock.mock.calls.filter(([path])=>String(path).startsWith(prefix));
  return String(calls[calls.length-1]?.[0]??'');
}

beforeEach(()=>{
  cleanup();
  apiMock.mockReset();
  permissionMock.mockReset();
  permissionMock.mockReturnValue(true);
  setUrl('');
  apiMock.mockImplementation(async(path:string)=>{
    if(path.startsWith('/reports/center/overview'))return overview;
    if(path.startsWith('/reports/center/dashboard'))return dashboard;
    if(path.startsWith('/reports/center/analytics'))return analytics;
    if(path.startsWith('/reports/center/modules/documents'))return detail;
    if(path==='/sites')return [{id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',name:'Nordgebäude'}];
    if(path==='/customers')return [{id:'customer-1',name:'Beispielkunde'}];
    if(path==='/employees')return [{id:'employee-1',name:'A. Schmidt'}];
    return [];
  });
});

describe('Reporting-Zentrum',()=>{
  it('zeigt Live-Module, KPI-Transparenz und die gefilterte Detailtabelle',async()=>{
    render(<Reports/>);
    expect(await screen.findByRole('heading',{name:'Reporting-Zentrum'})).toBeTruthy();
    expect(await screen.findByRole('table',{name:/Gefilterte Datensätze aus Dokumentenmanagement/})).toBeTruthy();
    const table=screen.getByRole('table',{name:/Gefilterte Datensätze aus Dokumentenmanagement/});
    expect(within(table).getByText('Prüfprotokoll')).toBeTruthy();
    expect(within(table).queryByText(/Beispieldaten/)).toBeNull();
    const kpi=await screen.findByRole('button',{name:/Dokumente gesamt 1 Dokument/});
    expect(within(kpi).getByText(/Vorperiode/)).toBeTruthy();
    expect(within(kpi).getByText(/Aktive Dokumente/)).toBeTruthy();
    expect(within(kpi).getByText(/Berechtigung: Zusätzlich zu reports:read/)).toBeTruthy();
    expect(within(kpi).getByText(/Zeitfeld Erstellungsdatum/)).toBeTruthy();
  });

  it('übernimmt beim KPI-Drilldown den vollständigen Filterkontext',async()=>{
    setUrl('?von=2026-11-01&bis=2026-11-30&objekt=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    render(<Reports/>);
    const kpi=await screen.findByRole('button',{name:/Dokumente gesamt 1 Dokument/});
    fireEvent.click(kpi);
    await vi.waitFor(()=>{
      const path=latestCall('/reports/center/modules/documents?');
      expect(path).toContain('from=2026-11-01');
      expect(path).toContain('to=2026-11-30');
      expect(path).toContain('view=zeitraum');
      expect(path).toContain('status_zusatz=approved');
    });
    await vi.waitFor(()=>expect(window.location.search).toContain('modul=documents'));
    expect(window.location.search).toContain('status_zusatz=approved');
    expect(window.location.search).toContain('objekt=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  });

  it.each([
    ['Statusverteilung','Genehmigt','status=approved'],
    ['Tagesverlauf','2026-11-20','tag=2026-11-20'],
    ['Wochenverlauf','2026-I47','woche=2026-I47'],
    ['Objektverteilung','Nordgebäude','objekt=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'],
    ['Kategorien','Prüfprotokoll','kategorie=Pr%C3%BCfprotokoll'],
  ])('öffnet Drilldowns für %s unter Beibehaltung globaler Filter',async(title,label,expected)=>{
    setUrl('?von=2026-11-01&bis=2026-11-30&kunde=customer-1');
    render(<Reports/>);
    await screen.findByRole('table');
    const group=await screen.findByRole('group',{name:title});
    const button=within(group).getByRole('button',{name:new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'))});
    fireEvent.click(button);
    const expectedRange=title==='Tagesverlauf'?'from=2026-11-20'
      :title==='Wochenverlauf'?'from=2026-11-16':'from=2026-11-01';
    await vi.waitFor(()=>{
      const path=latestCall('/reports/center/modules/documents?');
      expect(path).toContain(expected.replace('objekt=','site_id=').replace('kunde=','customer_id='));
      expect(path).toContain(expectedRange);
      expect(path).toContain('customer_id=customer-1');
    });
    expect(window.location.search).toContain(expected);
    expect(window.location.search).toContain('kunde=customer-1');
  });

  it('wendet zentrale Filter an und bietet alle Exportformate',async()=>{
    render(<Reports/>);
    const table=await screen.findByRole('table');
    expect(within(table).getByText('Prüfprotokoll')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Von'),{target:{value:'2026-11-01'}});
    fireEvent.change(screen.getByLabelText('Bis'),{target:{value:'2026-11-30'}});
    fireEvent.click(screen.getByRole('button',{name:'Filter anwenden'}));
    await vi.waitFor(()=>{
      const path=latestCall('/reports/center/overview?');
      expect(path).toContain('from=2026-11-01');
      expect(path).toContain('to=2026-11-30');
    });
    expect(screen.getByRole('button',{name:'CSV exportieren'})).toBeTruthy();
    expect(screen.getByRole('button',{name:'PDF exportieren'})).toBeTruthy();
    expect(screen.getByRole('button',{name:'XLSX exportieren'})).toBeTruthy();
  });

  it('öffnet die Berichtsdetails mit deutscher Statusanzeige',async()=>{
    render(<Reports/>);
    const table=await screen.findByRole('table');
    fireEvent.click(within(table).getByRole('button',{name:'Ansehen'}));
    const dialog=await screen.findByRole('dialog',{name:'Berichtsdetails'});
    expect(within(dialog).getByText('Genehmigt')).toBeTruthy();
    expect(within(dialog).getByText('Nordgebäude')).toBeTruthy();
    expect(within(dialog).getByText('Beispielkunde')).toBeTruthy();
  });

  it('verwendet ungültige Modul-Deep-Links nicht als ausgewähltes Modul',async()=>{
    setUrl('?modul=unbekannt');
    render(<Reports/>);
    await screen.findByRole('table',{name:/Dokumentenmanagement/});
    await vi.waitFor(()=>expect(window.location.search).toContain('modul=documents'));
  });

  it('folgt Browser-Zurück und -Vorwärts',async()=>{
    const pushState=vi.spyOn(window.history,'pushState');
    setUrl('?von=2026-11-01&bis=2026-11-30&modul=documents');
    render(<Reports/>);
    await screen.findByRole('table');
    fireEvent.change(screen.getByLabelText('Von'),{target:{value:'2026-10-01'}});
    fireEvent.click(screen.getByRole('button',{name:'Filter anwenden'}));
    await vi.waitFor(()=>expect(pushState).toHaveBeenCalled());
    const calls=pushState.mock.calls;
    const pushed=String(calls[calls.length-1]?.[2]);
    expect(pushed).toContain('von=2026-10-01');
    setUrl('?von=2026-09-01&bis=2026-09-30&modul=documents');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await vi.waitFor(()=>expect(latestCall('/reports/center/overview?')).toContain('from=2026-09-01'));
    expect((screen.getByLabelText('Von') as HTMLInputElement).value).toBe('2026-09-01');
    pushState.mockRestore();
  });

  it('zeigt Leer-, Lade- und Fehlerzustände ohne veraltete Daten',async()=>{
    setUrl('?modul=documents');
    apiMock.mockImplementation(async(path:string)=>{
      if(path.startsWith('/reports/center/overview'))return overview;
      if(path.startsWith('/reports/center/dashboard'))return {...dashboard,kpis:[]};
      if(path.startsWith('/reports/center/analytics'))return {...analytics,charts:[]};
      if(path.startsWith('/reports/center/modules/documents')){
        await new Promise(resolve=>setTimeout(resolve,80));
        return {...detail,rows:[],total:0};
      }
      return [];
    });
    render(<Reports/>);
    expect((await screen.findAllByRole('status',{name:'Daten werden geladen …'})).length).toBeGreaterThan(0);
    expect(await screen.findByText('Für Ihre Berechtigungen sind keine Kennzahlen verfügbar.')).toBeTruthy();
    expect(await screen.findByText('Für diesen Filter und dieses Modul wurden keine Datensätze gefunden.')).toBeTruthy();

    cleanup();
    apiMock.mockImplementation(async(path:string)=>{
      if(path.startsWith('/reports/center/overview'))throw new Error('Dienst nicht erreichbar');
      return [];
    });
    render(<Reports/>);
    expect(await screen.findByText(/Dienst nicht erreichbar/)).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByRole('button',{name:'Erneut laden'})).toBeTruthy();
  });

  it('verhindert Zugriff ohne reports:read vollständig',()=>{
    permissionMock.mockReturnValue(false);
    render(<Reports/>);
    expect(screen.getByText('Keine Berechtigung.')).toBeTruthy();
    expect(apiMock).not.toHaveBeenCalled();
  });
});

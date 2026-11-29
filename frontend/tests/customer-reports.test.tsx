/** @vitest-environment jsdom */
import {beforeEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {MemoryRouter,Route,Routes} from 'react-router-dom';

const apiMock=vi.hoisted(()=>vi.fn());
const hasPermissionMock=vi.hoisted(()=>vi.fn<(code:string)=>boolean>());
const confirmMock=vi.hoisted(()=>vi.fn());
vi.mock('../src/lib/api',()=>({api:apiMock,hasPermission:hasPermissionMock}));
import {CustomerReports} from '../src/pages/CustomerReports';

const siteId='00000000-0000-4000-8000-0000000000cc';
const customerId='00000000-0000-4000-8000-0000000000bb';
const otherCustomerId='00000000-0000-4000-8000-0000000000dd';
const row={
  id:'row-1',occurred_at:'2026-11-05T10:00:00.000Z',site_id:siteId,site_name:'Nordgebäude',
  category:'Einsatz',label:'Tor 1',status:'Abgeschlossen',metric:1,
};
const filter={
  from:'2026-11-01',to:'2026-11-28',site_id:siteId,customer_id:customerId,q:'Tor',
  sort:'occurred_at',order:'desc',page:1,page_size:25,total:1,page_count:1,timezone:'Europe/Berlin',
};
const summary={
  total:1,closed:1,open:0,notable:0,by_status:{Abgeschlossen:1},by_category:{Einsatz:1},
  by_site:{Nordgebäude:1},completeness_percent:100,completeness_note:null,
};
const comparison={available:true,current_total:1,previous_total:2,change_percent:-50,
  direction:'down' as const,note:null};
const preview={kind:'incidents',kind_label:'Einsätze',metric_label:'Einsätze',rows:[row],filter,summary,comparison};
const release={
  id:'release-1',title:'Nachweisbericht November',kind:'incidents',kind_label:'Einsätze',
  status:'in_review',customer_id:customerId,customer_name:'Nordlicht GmbH',row_count:1,
  fingerprint:'a'.repeat(64),from:'2026-11-01',to:'2026-11-28',site_id:siteId,
  created_by:'author',created_at:'2026-11-28T09:00:00.000Z',approved_by:null,approved_at:null,
  rejected_reason:null,revoked_reason:null,filters:filter,
  snapshot_at:'2026-11-27T12:00:00.000Z',data_version:'v2',
};
const portalCustomers=[
  {id:customerId,name:'Nordlicht GmbH',site_ids:[siteId]},
  {id:otherCustomerId,name:'Südlicht GmbH',site_ids:[siteId]},
];
const integrity:{
  status:string;checked:number;unchecked:number;failed:number;outdated:number;complete:boolean;
  started_at:string|null;checked_at:string|null;last_success_at:string|null;run_id:string|null;
}={status:'not_started',checked:0,unchecked:1,failed:0,outdated:0,complete:false,
  started_at:null,checked_at:null,last_success_at:null,run_id:null};
const baseOverview={
  total:1,by_status:{in_review:1},by_kind:{incidents:1},row_total:1,customer_count:1,
  pending_review:1,integrity_issues:0,outdated_snapshots:0,open_cases:2,notable_snapshots:3,
  integrity,
  metric_definitions:{
    offene_berichtsprozesse:'Berichte im Status Entwurf, In Prüfung oder Zurückgegeben.',
    nicht_abgeschlossene_nachweise:'Nachweise, deren Status nicht zu den abgeschlossenen Statuswerten zählt.',
    abgeschlossene_nachweise:'Nachweise mit abgeschlossenen Statuswerten; unabhängig vom Freigabestatus des Berichts.',
    auffällig:'Nachweise mit auffälligem Status.',
  },
  completeness_label:'Datenfeld-Vollständigkeit = Anteil der Datensätzen, bei denen alle definierten Pflichtfelder vorhanden sind.',
  recent:[{...release,status:'approved',integrity_valid:true,data_basis_current:true,data_version:'v3'}],
};
const allPermissions=[
  'customer_reports:read','customer_reports:write','customer_reports:approve',
  'customer_reports:export','customer_portal:read','account_security:manage',
];
const portalAccess={
  access:[{
    id:'access-1',user_id:'user-1',customer_id:customerId,status:'active',
    allowed_site_ids:[siteId],created_at:'2026-11-01T10:00:00.000Z',
    updated_at:'2026-11-28T10:00:00.000Z',email:'portal@example.invalid',customer_name:'Nordlicht GmbH',
  }],
  total:1,page:1,limit:25,pages:1,page_count:1,search:'',status:null,
};

function renderPage(path='/customer-reports'){
  return render(<MemoryRouter initialEntries={[path]}>
    <Routes><Route path="/customer-reports" element={<CustomerReports/>}/></Routes>
  </MemoryRouter>);
}

let detailStatus:string;
let detailIntegrity:string;
let overviewData:typeof baseOverview;
let portalInternal:boolean;
let integrityFails:boolean;

beforeEach(()=>{
  cleanup();apiMock.mockReset();hasPermissionMock.mockReset();confirmMock.mockReset();
  confirmMock.mockReturnValue(true);
  vi.stubGlobal('confirm',confirmMock);
  window.confirm=confirmMock;
  detailStatus='in_review';detailIntegrity='gueltig';
  overviewData={...baseOverview,integrity:{...integrity}};
  portalInternal=false;integrityFails=false;
  hasPermissionMock.mockImplementation((code:string)=>allPermissions.includes(code));
  apiMock.mockImplementation(async(path:string)=>{
    if(path.startsWith('/customer-reports/kinds'))return {kinds:[
      {slug:'incidents',label:'Einsätze',description:'',metricLabel:'Einsätze'},
    ]};
    if(path.startsWith('/customers?'))return [{id:customerId,name:'Nordlicht GmbH'}];
    if(path==='/sites')return [{id:siteId,name:'Nordgebäude'}];
    if(path.startsWith('/customer-reports/preview'))return preview;
    if(path==='/customer-reports/releases')return {releases:[release]};
    if(path==='/customer-reports/releases/release-1')return {
      ...release,status:detailStatus,rows:[row],allowed_site_ids:[siteId],current_row_count:1,
      data_basis_current:true,integrity_status:detailIntegrity,summary,comparison,
    };
    if(path==='/customer-reports/releases/release-1/history')return {history:[{
      version:1,from_status:null,to_status:'draft',actor_id:'author',reason:null,note:null,
      fingerprint:'a'.repeat(64),created_at:'2026-11-28T09:00:00.000Z',
    }]};
    if(path==='/customer-reports/releases/release-1/submit'){
      detailStatus='in_review';return {id:'release-1',status:'in_review'};
    }
    if(path==='/customer-reports/releases/release-1/reject'){
      detailStatus='rejected';return {id:'release-1',status:'rejected'};
    }
    if(path==='/customer-reports/releases/release-1/revoke'){
      detailStatus='revoked';return {id:'release-1',status:'revoked'};
    }
    if(path.includes('/approve')){
      detailStatus='approved';
      return {id:'release-1',status:'approved'};
    }
    if(path==='/customer-reports/management/overview')return overviewData;
    if(path==='/customer-reports/management/integrity/check?wait=false'){
      if(integrityFails)throw new Error('Prüfung konnte nicht gestartet werden');
      return {run:{id:'run-2',status:'running'}};
    }
    if(path.startsWith('/customer-portal/access'))return portalAccess;
    if(path==='/customer-portal/customers')return {internal:portalInternal,customers:portalCustomers};
    if(path==='/customer-portal/releases'||path.startsWith('/customer-portal/releases?'))
      return {releases:[{...release,status:'approved'}],read_only:true,export_allowed:false};
    if(path==='/customer-portal/releases/release-1')return {
      ...release,status:'approved',rows:[row],read_only:true,export_allowed:false,
    };
    if(path.includes('/releases'))return {id:'release-1',status:'draft',row_count:1};
    return {};
  });
});

describe('Customer reports page',()=>{
  it('preselects the object supplied by the object file',async()=>{
    renderPage(`/customer-reports?site_id=${siteId}`);
    const site=await screen.findByLabelText('Objekt') as HTMLSelectElement;
    expect(site.value).toBe(siteId);
    expect(screen.getByRole('option',{name:'Nordgebäude'})).toBeTruthy();
  });

  it('loads a server-side preview and passes the preview search filter into the draft',async()=>{
    renderPage(`/customer-reports?customer_id=${customerId}`);
    fireEvent.change(await screen.findByLabelText('Titel'),{target:{value:'Nachweisbericht November'}});
    fireEvent.change(screen.getByLabelText('Von'),{target:{value:'2026-11-01'}});
    fireEvent.change(screen.getByLabelText('Bis'),{target:{value:'2026-11-28'}});
    fireEvent.change(screen.getByLabelText('Suche'),{target:{value:'Tor'}});
    fireEvent.click(screen.getByRole('button',{name:'Vorschau laden'}));
    expect(await screen.findByText('Tor 1')).toBeTruthy();
    expect(screen.getByText(/1 Einsätze im gewählten Zeitraum/)).toBeTruthy();
    expect(apiMock.mock.calls.some(([path])=>String(path).startsWith('/customer-reports/preview/incidents?'))).toBe(true);

    fireEvent.click(screen.getByRole('button',{name:'Entwurf anlegen'}));
    await waitFor(()=>expect(apiMock.mock.calls.some(([path,options])=>
      path==='/customer-reports/releases'&&options?.method==='POST')).toBe(true));
    const draft=apiMock.mock.calls.find(([path,options])=>
      path==='/customer-reports/releases'&&options?.method==='POST');
    expect(JSON.parse(String(draft?.[1]?.body)).filters.q).toBe('Tor');
    expect(await screen.findByText(/Eine Freigabe steht noch aus/)).toBeTruthy();
  });

  it('offers read-only portal data without any export action for customer_portal:read',async()=>{
    hasPermissionMock.mockImplementation((code:string)=>code==='customer_portal:read');
    renderPage(`/customer-reports?customer_id=${customerId}`);
    expect(screen.queryByRole('button',{name:'Bericht erstellen'})).toBeNull();
    expect(await screen.findByText('Nachweisbericht November')).toBeTruthy();
    expect(screen.getByText(/Schreibgeschützte Ansicht ausschließlich freigegebener eigener Berichte/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button',{name:'Öffnen'}));
    expect(await screen.findByText(/Exportfunktionen sind im Kundenportal nicht enthalten/)).toBeTruthy();
    expect(await screen.findByText(/Export ist für diesen Bericht nicht freigegeben/)).toBeTruthy();
    expect(screen.queryByRole('button',{name:/exportieren/})).toBeNull();
    expect(apiMock.mock.calls.some(([path])=>String(path).includes('/customer-reports/releases/'))).toBe(false);
  });

  it('shows real management figures, comparison values and immutable history',async()=>{
    renderPage('/customer-reports');
    fireEvent.click(screen.getByRole('button',{name:'Übersicht'}));
    expect(await screen.findByText('Integritätsabweichungen')).toBeTruthy();
    expect(screen.getByText('Veraltete Snapshots')).toBeTruthy();
    expect(screen.getByText('Offene Berichtsprozesse')).toBeTruthy();
    expect(screen.getByText('Auffällige Snapshots')).toBeTruthy();
    expect(screen.getByText(/Datenfeld-Vollständigkeit/)).toBeTruthy();
    expect(screen.getAllByText('In Prüfung').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button',{name:'Bericht erstellen'}));
    fireEvent.click(await screen.findByRole('button',{name:'Vorschau laden'}));
    expect(await screen.findByText(/Vorperiodenvergleich/)).toBeTruthy();
    expect(document.body.textContent).toContain('2 → 1 Nachweise');

    fireEvent.click(screen.getByRole('button',{name:'Entwürfe und Freigaben'}));
    fireEvent.click(await screen.findByRole('button',{name:'Details'}));
    expect(await screen.findByText('Statushistorie')).toBeTruthy();
    expect(screen.getAllByText(/Version 1/).length).toBeGreaterThan(0);
  });

  it('runs the approval workflow only after confirmation',async()=>{
    renderPage('/customer-reports');
    fireEvent.click(screen.getByRole('button',{name:'Entwürfe und Freigaben'}));
    fireEvent.click(await screen.findByRole('button',{name:'Details'}));
    const approve=await screen.findByRole('button',{name:'Freigeben'});
    fireEvent.click(approve);
    await waitFor(()=>expect(apiMock.mock.calls.some(([path,options])=>
      String(path).includes('/approve')&&options?.method==='POST')).toBe(true));
    expect(confirmMock).toHaveBeenCalledWith(expect.stringContaining('Nachweisbericht November'));
    expect(await screen.findByText(/Der Kundenbericht ist freigegeben/)).toBeTruthy();
    expect(screen.getByRole('button',{name:'CSV exportieren'})).toBeTruthy();
    expect(screen.getByRole('button',{name:'PDF exportieren'})).toBeTruthy();
    expect(screen.getByRole('button',{name:'XLSX exportieren'})).toBeTruthy();
  });

  it.each([
    ['submit','draft','Zur Freigabe einreichen','zur Freigabe einreichen',''],
    ['approve','in_review','Freigeben','freigeben',''],
    ['reject','in_review','Zurückgeben','zurückgeben','Snapshot veraltet'],
    ['revoke','approved','Freigabe widerrufen','widerrufen','Freigabe zurückgezogen'],
  ])('confirms %s with the report title before posting',async(name,status,button,phrase,reasonText)=>{
    detailStatus=String(status);
    renderPage('/customer-reports');
    fireEvent.click(screen.getByRole('button',{name:'Entwürfe und Freigaben'}));
    fireEvent.click(await screen.findByRole('button',{name:'Details'}));
    if(reasonText)fireEvent.change(await screen.findByLabelText(/Begründung für Rückgabe/),
      {target:{value:reasonText}});
    fireEvent.click(await screen.findByRole('button',{name:String(button)}));
    await waitFor(()=>expect(apiMock.mock.calls.some(([path,options])=>
      String(path).endsWith(`/releases/release-1/${name}`)&&options?.method==='POST')).toBe(true));
    expect(confirmMock.mock.calls[0]?.[0]).toContain('Nachweisbericht November');
    expect(String(confirmMock.mock.calls[0]?.[0])).toContain(String(phrase));
    expect(screen.queryByText(/Bitte eine Begründung/)).toBeNull();
  });

  it('does not post a cancelled approval',async()=>{
    confirmMock.mockReturnValue(false);
    renderPage('/customer-reports');
    fireEvent.click(screen.getByRole('button',{name:'Entwürfe und Freigaben'}));
    fireEvent.click(await screen.findByRole('button',{name:'Details'}));
    fireEvent.click(await screen.findByRole('button',{name:'Freigeben'}));
    await waitFor(()=>expect(confirmMock).toHaveBeenCalled());
    expect(apiMock.mock.calls.some(([path,options])=>
      String(path).includes('/approve')&&options?.method==='POST')).toBe(false);
    expect(screen.queryByText(/Der Kundenbericht ist freigegeben/)).toBeNull();
  });

  it('shows integrity progress and starts an audited check with one reload',async()=>{
    overviewData={...baseOverview,integrity:{...integrity,status:'running',checked:1,unchecked:1,
      started_at:'2026-11-28T08:00:00.000Z',run_id:'run-1'}};
    renderPage('/customer-reports');
    fireEvent.click(screen.getByRole('button',{name:'Übersicht'}));
    expect(await screen.findByText('Geprüft: 1 / 1')).toBeTruthy();
    expect(screen.getByText('Läuft')).toBeTruthy();
    expect(screen.getByText(/Letzter erfolgreicher Lauf/)).toBeTruthy();
    const before=apiMock.mock.calls.filter(([path])=>path==='/customer-reports/management/overview').length;
    fireEvent.click(screen.getByRole('button',{name:'Integritätsprüfung starten'}));
    await waitFor(()=>expect(apiMock.mock.calls.some(([path,options])=>
      String(path).includes('/integrity/check?wait=false')&&options?.method==='POST')).toBe(true));
    expect(await screen.findByText(/Integritätsprüfung gestartet/)).toBeTruthy();
    const after=apiMock.mock.calls.filter(([path])=>path==='/customer-reports/management/overview').length;
    expect(after).toBe(before+1);
  });

  it('labels a missing integrity run as unchecked instead of showing green',async()=>{
    renderPage('/customer-reports');
    fireEvent.click(screen.getByRole('button',{name:'Übersicht'}));
    const badge=await screen.findByText('Nicht geprüft');
    expect(badge.className).not.toContain('ops-badge-good');
    expect(screen.getByText(/Kein erfolgreicher Lauf/)).toBeTruthy();
  });

  it('reports a failed integrity start without a success message',async()=>{
    integrityFails=true;
    renderPage('/customer-reports');
    fireEvent.click(screen.getByRole('button',{name:'Übersicht'}));
    fireEvent.click(await screen.findByRole('button',{name:'Integritätsprüfung starten'}));
    expect(await screen.findByText(/Integritätsprüfung konnte nicht gestartet werden/)).toBeTruthy();
    expect(screen.queryByText(/Integritätsprüfung gestartet/)).toBeNull();
  });

  it('lets a portal user switch between own customers without using the draft selection',async()=>{
    hasPermissionMock.mockImplementation((code:string)=>code==='customer_portal:read');
    renderPage('/customer-reports?customer_id=external-customer');
    const selector=await screen.findByLabelText('Kundenauswahl (Kundenportal)') as HTMLSelectElement;
    expect(selector.value).toBe('');
    expect(screen.getByRole('option',{name:'Südlicht GmbH'})).toBeTruthy();
    expect(screen.queryByLabelText('Kunde')).toBeNull();
    fireEvent.click(screen.getAllByRole('button',{name:'Öffnen'})[0]);
    expect(await screen.findByText(/Export ist für diesen Bericht nicht freigegeben/)).toBeTruthy();
    fireEvent.change(selector,{target:{value:otherCustomerId}});
    expect(screen.queryByText(/Export ist für diesen Bericht nicht freigegeben/)).toBeNull();
    await waitFor(()=>expect(apiMock.mock.calls.some(([path])=>
      String(path)===`/customer-portal/releases?customer_id=${otherCustomerId}`)).toBe(true));
    expect(apiMock.mock.calls.some(([path])=>String(path).includes('external-customer'))).toBe(false);
  });

  it('hides the customer selector for internal portal access',async()=>{
    portalInternal=true;
    renderPage('/customer-reports');
    fireEvent.click(screen.getByRole('button',{name:'Kundenportal'}));
    expect(await screen.findByText(/Interne Ansicht/)).toBeTruthy();
    expect(screen.queryByLabelText('Kundenauswahl (Kundenportal)')).toBeNull();
  });

  it('shows the snapshot data basis in the overview and the detail',async()=>{
    renderPage('/customer-reports');
    fireEvent.click(screen.getByRole('button',{name:'Übersicht'}));
    expect(await screen.findByText('v3')).toBeTruthy();
    expect(screen.getAllByText(/27\.11\.2026/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button',{name:'Entwürfe und Freigaben'}));
    fireEvent.click(await screen.findByRole('button',{name:'Details'}));
    expect(await screen.findByText('Datenstand')).toBeTruthy();
    expect(screen.getByText(/Datenversion v2/)).toBeTruthy();
  });

  it('withholds internal export when the snapshot integrity is invalid',async()=>{
    detailStatus='approved';detailIntegrity='abweichung';
    renderPage('/customer-reports');
    fireEvent.click(screen.getByRole('button',{name:'Entwürfe und Freigaben'}));
    fireEvent.click(await screen.findByRole('button',{name:'Details'}));
    expect(await screen.findByText(/Export nicht verfügbar/)).toBeTruthy();
    expect(screen.queryByRole('button',{name:/exportieren/})).toBeNull();
  });

  it('lists portal access server-side with search, status filter and pagination',async()=>{
    renderPage('/customer-reports');
    fireEvent.click(screen.getByRole('button',{name:'Portalzugriff'}));
    expect(await screen.findByText('portal@example.invalid')).toBeTruthy();
    expect(screen.getByText('1 Zuordnungen · Seite 1 von 1')).toBeTruthy();
    expect(apiMock.mock.calls.some(([path])=>
      String(path)==='/customer-portal/access?page=1&limit=25')).toBe(true);
    fireEvent.change(screen.getByLabelText('Zugriffe durchsuchen'),{target:{value:'portal'}});
    fireEvent.change(screen.getByLabelText('Statusfilter'),{target:{value:'active'}});
    await waitFor(()=>expect(apiMock.mock.calls.some(([path])=>
      String(path)==='/customer-portal/access?page=1&limit=25&search=portal&status=active')).toBe(true));
  });

  it('shows portal access for manage permission only and renders empty and error states',async()=>{
    hasPermissionMock.mockImplementation((code:string)=>code==='account_security:manage');
    renderPage('/customer-reports');
    expect(await screen.findByText('portal@example.invalid')).toBeTruthy();
    expect(screen.queryByRole('button',{name:'Bericht erstellen'})).toBeNull();

    apiMock.mockImplementation(async(path:string)=>{
      if(path.startsWith('/customer-portal/access'))return {...portalAccess,access:[],total:0,pages:1};
      return {};
    });
    fireEvent.change(screen.getByLabelText('Zugriffe durchsuchen'),{target:{value:'none'}});
    expect(await screen.findByText('Keine Zugriffszuordnungen für diese Suche.')).toBeTruthy();

    apiMock.mockImplementation(async(path:string)=>{
      if(path.startsWith('/customer-portal/access'))throw new Error('Zugriffe nicht verfügbar');
      return {};
    });
    fireEvent.change(screen.getByLabelText('Zugriffe durchsuchen'),{target:{value:'error'}});
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('Zugriffe nicht verfügbar')).toBeTruthy();
  });
});

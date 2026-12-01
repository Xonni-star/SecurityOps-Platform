/** @vitest-environment jsdom */
import {beforeEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {MemoryRouter,Route,Routes} from 'react-router-dom';

const apiMock=vi.hoisted(()=>vi.fn());
const hasPermissionMock=vi.hoisted(()=>vi.fn<(code:string)=>boolean>());
const confirmMock=vi.hoisted(()=>vi.fn());
vi.mock('../src/lib/api',()=>({api:apiMock,hasPermission:hasPermissionMock,csrf:()=>''}));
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
const preview={kind:'combined',kind_label:'Nachweise',metric_label:'Nachweise',rows:[row],
  filter,summary,comparison};
const release={
  id:'release-1',title:'Monatsbericht November',kind:'incidents',kind_label:'Einsätze',
  report_type:'monthly',report_type_label:'Monatsbericht',status:'draft',
  customer_id:customerId,customer_name:'Nordlicht GmbH',report_number:'KB-2026-0001',version_no:1,
  row_count:1,fingerprint:'a'.repeat(64),from:'2026-11-01',to:'2026-11-28',site_id:siteId,
  created_by:'author',created_at:'2026-11-28T09:00:00.000Z',approved_by:null,approved_at:null,
  rejected_reason:null,revoked_reason:null,filters:filter,
  snapshot_at:'2026-11-27T12:00:00.000Z',data_version:'v2',sent_at:null,archived_at:null,
  document_id:null,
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
    offene_berichtsprozesse:'Berichte im Status Entwurf, In Prüfung oder Abgelehnt.',
    nicht_abgeschlossene_nachweise:'Nachweise, deren Status nicht zu den abgeschlossenen Statuswerten zählt.',
    abgeschlossene_nachweise:'Nachweise mit abgeschlossenen Statuswerten; unabhängig vom Freigabestatus des Berichts.',
    auffällig:'Nachweise mit auffälligem Status.',
  },
  completeness_label:'Datenfeld-Vollständigkeit = Anteil der Datensätze mit allen Pflichtfeldern.',
  recent:[{...release,status:'approved',integrity_valid:true,data_basis_current:true,data_version:'v3'}],
};
const reportTypes={timezone:'Europe/Berlin',types:[
  {slug:'daily',code:'A',label:'Tagesbericht',description:'Nachweise des letzten Kalendertags.',
    source_kind:'combined',default_period:'previous_day',
    default_sections:['summary','distribution','evidence','handover']},
  {slug:'monthly',code:'C',label:'Monatsbericht',description:'Monatsauswertung.',
    source_kind:'combined',default_period:'previous_month',
    default_sections:['summary','distribution','evidence','measures','site']},
],sections:[
  {key:'summary',label:'Management-Zusammenfassung'},
  {key:'distribution',label:'Verteilungen'},
  {key:'evidence',label:'Nachweise und Vorfälle'},
  {key:'measures',label:'Maßnahmen'},
]};
const branding={
  company_name:'Nordlicht Sicherheit',primary_color:'#123b5d',accent_color:'#0e7c78',
  header_text:'Kundenbericht',footer_text:'Vertraulich',contact_name:'A. Kontakt',
  contact_email:'kontakt@example.invalid',logo_data_url:null,
};
const template={
  id:'template-1',name:'Kundenlayout Nordlicht',customer_id:customerId,report_type:'monthly',
  status:'active',version:2,is_default:true,branding,sections:['summary','evidence'],
  config:{branding,sections:['summary','evidence']},
  created_at:'2026-11-20T09:00:00.000Z',updated_at:'2026-11-25T09:00:00.000Z',
};
const schedule={
  id:'schedule-1',name:'Monatsbericht automatisch',customer_id:customerId,customer_name:'Nordlicht GmbH',
  site_id:null,site_name:null,report_type:'monthly',template_id:null,
  title_template:'Kundenbericht {zeitraum}',frequency:'monthly',hour:8,minute:0,
  weekday:null,day_of_month:1,timezone:'Europe/Berlin',period_mode:'previous_month',
  responsible_user_id:null,requires_approval:true,auto_send:false,delivery_channel:'portal',
  delivery_recipient:null,enabled:true,next_run_at:'2026-12-01T07:00:00.000Z',last_run_at:null,
  last_status:null,last_error:null,run_count:1,created_at:'2026-11-01T09:00:00.000Z',
};
const scheduleRun={
  id:'run-1',status:'completed',period_from:'2026-11-01',period_to:'2026-11-30',
  release_id:'release-1',attempts:1,error_message:null,started_at:'2026-12-01T07:00:00.000Z',
  finished_at:'2026-12-01T07:00:02.000Z',created_at:'2026-12-01T07:00:00.000Z',
};
const delivery={
  id:'delivery-1',release_id:'release-1',channel:'email',recipient:'kunde@example.invalid',
  status:'failed',error_message:'SMTP_HOST ist nicht konfiguriert',metadata:{},
  created_at:'2026-11-29T08:00:00.000Z',sent_at:null,title:'Monatsbericht November',
  report_number:'KB-2026-0001',customer_id:customerId,customer_name:'Nordlicht GmbH',
};
const testDashboard={
  total:5,drafts:1,in_review:2,approved:1,sent:1,archived:1,failed:1,scheduled:2,overdue:1,
  last_created_at:'2026-11-28T09:00:00.000Z',
  by_status:{draft:1,in_review:2,approved:1,sent:1},by_type:{monthly:3,daily:2},
  templates_active:1,recent:[release],
  metric_definitions:{entwurf:'Angelegte Entwürfe.',in_pruefung:'Zur Freigabe eingereicht.',
    freigegeben:'Freigegeben.',versendet:'Versendet.',fehlgeschlagen:'Fehlgeschlagene Zustellungen.',
    geplant:'Aktive Zeitpläne.',ueberfaellig:'Überfällige Zeitpläne.'},
};
const allPermissions=[
  'customer_reports:read','customer_reports:write','customer_reports:approve',
  'customer_reports:export','customer_reports:templates','customer_reports:send',
  'customer_reports:archive','customer_reports:automate','customer_reports:delivery',
  'customer_portal:read','account_security:manage',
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
let dashboardFails:boolean;
let portalInternal:boolean;

beforeEach(()=>{
  cleanup();apiMock.mockReset();hasPermissionMock.mockReset();confirmMock.mockReset();
  confirmMock.mockReturnValue(true);
  vi.stubGlobal('confirm',confirmMock);
  window.confirm=confirmMock;
  detailStatus='in_review';detailIntegrity='gueltig';
  dashboardFails=false;portalInternal=false;
  hasPermissionMock.mockImplementation((code:string)=>allPermissions.includes(code));
  apiMock.mockImplementation(async(path:string)=>{
    if(path==='/customer-reports/dashboard'){
      if(dashboardFails)throw new Error('Übersicht nicht verfügbar');
      return testDashboard;
    }
    if(path==='/customer-reports/types')return reportTypes;
    if(path.startsWith('/customer-reports/kinds'))return {kinds:[
      {slug:'incidents',label:'Einsätze',description:'',metricLabel:'Einsätze'},
    ]};
    if(path.startsWith('/customers?'))return [{id:customerId,name:'Nordlicht GmbH'}];
    if(path.endsWith('/profile'))return {customer:{name:'Nordlicht GmbH'},
      sites:[{site_id:siteId,site_name:'Nordgebäude'}]};
    if(path==='/sites')return [{id:siteId,name:'Nordgebäude'}];
    if(path.startsWith('/customer-reports/preview'))return preview;
    if(path==='/customer-reports/releases/pdf-preview')return new Blob(['%PDF'],{type:'application/pdf'});
    if(path==='/customer-reports/releases/generate')return {
      id:'release-2',status:'draft',row_count:1,report_number:'KB-2026-0002',version_no:1,
      series_id:'series-1',template_id:null,template_version:null,summary,
    };
    if(path.startsWith('/customer-reports/templates?'))return {
      templates:[template],total:1,page:1,page_size:25,page_count:1,
    };
    if(path.startsWith('/customer-reports/templates/')&&path.endsWith('/preview'))
      return new Blob(['%PDF'],{type:'application/pdf'});
    if(path.startsWith('/customer-reports/templates/')){
      const action=path.split('/').pop();
      return action==='duplicate'?{...template,id:'template-2',name:'Kundenlayout Nordlicht (Kopie)'}
        :action==='archive'?{...template,status:'archived'}
        :action==='default'?{...template,is_default:true}
        :{...template,...JSON.parse('{}')};
    }
    if(path==='/customer-reports/releases/release-1'){
      return {...release,status:detailStatus,rows:[row],allowed_site_ids:[siteId],
        current_row_count:1,data_basis_current:true,integrity_status:detailIntegrity,summary,comparison};
    }
    if(path==='/customer-reports/releases/release-1/history')return {history:[{
      version:1,from_status:null,to_status:'draft',actor_id:'author',reason:null,note:null,
      fingerprint:'a'.repeat(64),created_at:'2026-11-28T09:00:00.000Z',
    }]};
    if(path==='/customer-reports/releases/release-1/deliveries')return {deliveries:[delivery]};
    if(path==='/customer-reports/releases/release-1/new-version')return {
      id:'release-2',report_number:'KB-2026-0001',version_no:2,status:'draft',
    };
    if(path==='/customer-reports/releases/release-1/archive')return {id:'release-1',status:'archived'};
    if(path==='/customer-reports/releases/release-1/send')return {
      release_status:'sent',delivery:{...delivery,status:'sent',error_message:null},
    };
    if(path.endsWith('/submit')){detailStatus='in_review';return {id:'release-1',status:'in_review'};}
    if(path.endsWith('/reject')){detailStatus='rejected';return {id:'release-1',status:'rejected'};}
    if(path.endsWith('/revoke')){detailStatus='revoked';return {id:'release-1',status:'revoked'};}
    if(path.endsWith('/approve')){detailStatus='approved';return {id:'release-1',status:'approved'};}
    if(path==='/customer-reports/releases'||path.startsWith('/customer-reports/releases?')){
      const status=new URLSearchParams(path.split('?')[1]??'').get('status');
      const rows=status==='approved'?[{...release,status:'approved',approved_at:'2026-11-29T09:00:00.000Z'}]
        :status==='sent'?[{...release,status:'sent',sent_at:'2026-11-30T09:00:00.000Z'}]
        :[{...release,status:release.status}];
      return {releases:rows,total:rows.length,page:1,page_count:1};
    }
    if(path==='/customer-reports/deliveries'||path.startsWith('/customer-reports/deliveries?'))
      return {deliveries:[delivery],total:1,page:1,page_count:1};
    if(path==='/customer-reports/archive')return {releases:[{
      ...release,status:'archived',archived_at:'2026-11-30T10:00:00.000Z',document_id:'doc-1',
    }]};
    if(path==='/customer-reports/schedules')return {schedules:[schedule]};
    if(path==='/customer-reports/schedules/schedule-1/runs')return {runs:[scheduleRun]};
    if(path==='/customer-reports/schedules/schedule-1/run')return {
      status:'completed',release_id:'release-1',report_number:'KB-2026-0003',
    };
    if(path==='/customer-reports/schedules/schedule-1')return {id:'schedule-1',enabled:false};
    if(path==='/customer-reports/schedules')return {schedules:[schedule]};
    if(path==='/customer-reports/management/overview')return baseOverview;
    if(path==='/customer-reports/management/integrity/check?wait=false')
      return {run:{id:'run-2',status:'running'}};
    if(path.startsWith('/customer-portal/access'))return portalAccess;
    if(path==='/customer-portal/customers')return {internal:portalInternal,customers:portalCustomers};
    if(path==='/customer-portal/releases'||path.startsWith('/customer-portal/releases?'))
      return {releases:[{...release,status:'approved'}],read_only:true,export_allowed:false};
    if(path==='/customer-portal/releases/release-1')return {
      ...release,status:'approved',rows:[row],read_only:true,export_allowed:false,
    };
    return {};
  });
});

describe('Customer reports reporting center',()=>{
  it('shows P5 dashboard KPIs from real data and keeps snapshot integrity internal',async()=>{
    renderPage('/customer-reports');
    expect(await screen.findByText('Berichte gesamt')).toBeTruthy();
    expect(screen.getByText('Überfällig')).toBeTruthy();
    expect(screen.getByText('Fehlgeschlagen')).toBeTruthy();
    expect(screen.getByText('Letzte Erstellung')).toBeTruthy();
    expect(screen.getByText('Snapshot-Integrität (intern)')).toBeTruthy();
    expect(screen.getByText('Nicht geprüft')).toBeTruthy();
    expect(screen.getByText('Geprüft: 0 / 1')).toBeTruthy();
    expect(screen.getByText('Monatsbericht November')).toBeTruthy();
    expect(apiMock.mock.calls.some(([path])=>path==='/customer-reports/dashboard')).toBe(true);
  });

  it('loads a server-side preview and creates a versioned draft through the generator',async()=>{
    renderPage(`/customer-reports?customer_id=${customerId}&site_id=${siteId}`);
    fireEvent.click(screen.getByRole('button',{name:'Bericht erstellen'}));
    const title=await screen.findByLabelText('Titel');
    fireEvent.change(title,{target:{value:'Kundenbericht November'}});
    fireEvent.change(screen.getByLabelText('Von'),{target:{value:'2026-11-01'}});
    fireEvent.change(screen.getByLabelText('Bis'),{target:{value:'2026-11-28'}});
    fireEvent.change(screen.getByLabelText('Suche'),{target:{value:'Tor'}});
    fireEvent.click(screen.getByRole('button',{name:'Vorschau laden'}));

    expect(await screen.findByText('Tor 1')).toBeTruthy();
    expect(screen.getByText(/1 kundenfähige Nachweise im gewählten Zeitraum/)).toBeTruthy();
    expect(screen.getByText(/Vorperiodenvergleich/)).toBeTruthy();
    expect(document.body.textContent).toContain('2 → 1 Nachweise');
    expect(apiMock.mock.calls.some(([path])=>
      String(path).startsWith('/customer-reports/preview/'))).toBe(true);

    fireEvent.click(screen.getByRole('button',{name:'Bericht erstellen und archivieren'}));
    await waitFor(()=>expect(apiMock.mock.calls.some(([path,options])=>
      path==='/customer-reports/releases/generate'&&options?.method==='POST')).toBe(true));
    const call=apiMock.mock.calls.find(([path])=>path==='/customer-reports/releases/generate');
    const body=JSON.parse(String(call?.[1]?.body));
    expect(body).toMatchObject({customer_id:customerId,site_id:siteId,report_type:'daily',
      title:'Kundenbericht November',q:'Tor'});
    expect(await screen.findByText(/Eine Freigabe steht noch aus/)).toBeTruthy();
  });

  it('requires a selected customer and title before a draft can be created',async()=>{
    renderPage('/customer-reports');
    fireEvent.click(screen.getByRole('button',{name:'Bericht erstellen'}));
    fireEvent.click(screen.getByRole('button',{name:'Vorschau laden'}));
    expect(await screen.findByText('Tor 1')).toBeTruthy();
    const create=screen.getByRole('button',{name:'Bericht erstellen und archivieren'}) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
  });

  it('lists all reports with server-side filters and pagination',async()=>{
    renderPage('/customer-reports');
    fireEvent.click(screen.getByRole('button',{name:'Alle Berichte'}));
    expect(await screen.findByText('Monatsbericht November')).toBeTruthy();
    expect(screen.getByText('KB-2026-0001')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Berichte durchsuchen'),{target:{value:'November'}});
    fireEvent.change(screen.getByLabelText('Status'),{target:{value:'approved'}});
    await waitFor(()=>expect(apiMock.mock.calls.some(([path])=>{
      const value=String(path);
      return value.startsWith('/customer-reports/releases?')&&value.includes('q=November')
        &&value.includes('status=approved');
    })).toBe(true));
  });

  it('runs the approval workflow only after confirmation and reveals exports afterwards',async()=>{
    renderPage('/customer-reports');
    fireEvent.click(screen.getByRole('button',{name:'Alle Berichte'}));
    fireEvent.click(await screen.findByRole('button',{name:'Details'}));
    fireEvent.click(await screen.findByRole('button',{name:'Freigeben'}));
    await waitFor(()=>expect(apiMock.mock.calls.some(([path,options])=>
      String(path).endsWith('/releases/release-1/approve')&&options?.method==='POST')).toBe(true));
    expect(confirmMock).toHaveBeenCalledWith(expect.stringContaining('Monatsbericht November'));
    expect(await screen.findByText(/Der Kundenbericht ist freigegeben/)).toBeTruthy();
    expect(await screen.findByRole('button',{name:'CSV exportieren'})).toBeTruthy();
    expect(screen.getByRole('button',{name:'PDF exportieren'})).toBeTruthy();
    expect(screen.getByRole('button',{name:'XLSX exportieren'})).toBeTruthy();
  });

  it('does not approve when the confirmation is cancelled',async()=>{
    confirmMock.mockReturnValue(false);
    renderPage('/customer-reports');
    fireEvent.click(screen.getByRole('button',{name:'Alle Berichte'}));
    fireEvent.click(await screen.findByRole('button',{name:'Details'}));
    fireEvent.click(await screen.findByRole('button',{name:'Freigeben'}));
    await waitFor(()=>expect(confirmMock).toHaveBeenCalled());
    expect(apiMock.mock.calls.some(([path,options])=>
      String(path).includes('/approve')&&options?.method==='POST')).toBe(false);
  });

  it('rejects a report only with a reason and documents the decision',async()=>{
    renderPage('/customer-reports');
    fireEvent.click(screen.getByRole('button',{name:'Alle Berichte'}));
    fireEvent.click(await screen.findByRole('button',{name:'Details'}));
    fireEvent.change(await screen.findByLabelText(/Begründung für Rückgabe/),
      {target:{value:'Daten unvollständig'}});
    fireEvent.click(screen.getByRole('button',{name:'Ablehnen'}));
    await waitFor(()=>expect(apiMock.mock.calls.some(([path,options])=>{
      if(!String(path).endsWith('/releases/release-1/reject')||options?.method!=='POST')return false;
      return JSON.parse(String(options?.body)).reason==='Daten unvollständig';
    })).toBe(true));
    expect(confirmMock.mock.calls[0]?.[0]).toContain('ablehnen');
    expect(await screen.findByText(/Der Bericht wurde abgelehnt/)).toBeTruthy();
  });

  it('withholds export for an invalid snapshot and explains why',async()=>{
    detailStatus='approved';detailIntegrity='abweichung';
    renderPage('/customer-reports');
    fireEvent.click(screen.getByRole('button',{name:'Alle Berichte'}));
    fireEvent.click(await screen.findByRole('button',{name:'Details'}));
    expect(await screen.findByText(/Export nicht verfügbar/)).toBeTruthy();
    expect(screen.queryByRole('button',{name:/exportieren/})).toBeNull();
  });

  it('creates a new version and archives a released snapshot',async()=>{
    detailStatus='approved';
    renderPage('/customer-reports');
    fireEvent.click(screen.getByRole('button',{name:'Alle Berichte'}));
    fireEvent.click(await screen.findByRole('button',{name:'Details'}));
    fireEvent.click(await screen.findByRole('button',{name:'Neue Version'}));
    await waitFor(()=>expect(apiMock.mock.calls.some(([path,options])=>
      String(path).endsWith('/new-version')&&options?.method==='POST')).toBe(true));
    expect(await screen.findByText(/Neue Version 2/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button',{name:'Archivieren'}));
    await waitFor(()=>expect(apiMock.mock.calls.some(([path,options])=>
      String(path).endsWith('/releases/release-1/archive')&&options?.method==='POST')).toBe(true));
    expect(await screen.findByText(/Der Bericht wurde archiviert/)).toBeTruthy();
  });

  it('documents delivery channel, recipient, status and error',async()=>{
    renderPage('/customer-reports');
    fireEvent.click(screen.getByRole('button',{name:'Versandhistorie'}));
    expect(await screen.findByText('kunde@example.invalid')).toBeTruthy();
    expect(screen.getByText('SMTP_HOST ist nicht konfiguriert')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Kanal'),{target:{value:'email'}});
    fireEvent.change(screen.getByLabelText('Status'),{target:{value:'failed'}});
    await waitFor(()=>expect(apiMock.mock.calls.some(([path])=>{
      const value=String(path);
      return value.startsWith('/customer-reports/deliveries?')&&value.includes('channel=email')
        &&value.includes('status=failed');
    })).toBe(true));
  });

  it('lists archived reports with their DMS reference',async()=>{
    renderPage('/customer-reports');
    fireEvent.click(screen.getByRole('button',{name:'Archiv'}));
    expect(await screen.findByText('Monatsbericht November')).toBeTruthy();
    expect(screen.getByText('Abgelegt')).toBeTruthy();
  });

  it('creates a customer-specific template with branding and sections',async()=>{
    renderPage(`/customer-reports?customer_id=${customerId}`);
    fireEvent.click(screen.getByRole('button',{name:'Berichtsvorlagen'}));
    fireEvent.click(await screen.findByRole('button',{name:'Vorlage anlegen'}));
    const dialog=await screen.findByRole('dialog',{name:'Neue Berichtsvorlage'});
    fireEvent.change(screen.getByLabelText('Name'),{target:{value:'Layout Südlicht'}});
    fireEvent.change(screen.getByLabelText('Firmenname'),{target:{value:'Südlicht Sicherheit'}});
    fireEvent.click(screen.getByLabelText('Maßnahmen'));
    fireEvent.click(screen.getByRole('button',{name:'Vorlage speichern'}));
    await waitFor(()=>expect(apiMock.mock.calls.some(([path,options])=>
      path==='/customer-reports/templates'&&options?.method==='POST')).toBe(true));
    const call=apiMock.mock.calls.find(([path,options])=>
      path==='/customer-reports/templates'&&options?.method==='POST');
    const body=JSON.parse(String(call?.[1]?.body));
    expect(body.name).toBe('Layout Südlicht');
    expect(body.branding.company_name).toBe('Südlicht Sicherheit');
    expect(body.sections).toContain('measures');
    expect(dialog).toBeTruthy();
    expect(await screen.findByText('Vorlage angelegt.')).toBeTruthy();
  });

  it('creates an automated report that only produces drafts',async()=>{
    renderPage(`/customer-reports?customer_id=${customerId}`);
    fireEvent.click(screen.getByRole('button',{name:'Automatisierte Berichte'}));
    expect(await screen.findByText('Monatsbericht automatisch')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Zeitplan anlegen'}));
    const dialog=await screen.findByRole('dialog',{name:'Neuen automatisierten Bericht anlegen'});
    fireEvent.change(screen.getByLabelText('Name'),{target:{value:'Wochenbericht automatisch'}});
    fireEvent.click(screen.getByRole('button',{name:'Zeitplan speichern'}));
    await waitFor(()=>expect(apiMock.mock.calls.some(([path,options])=>
      path==='/customer-reports/schedules'&&options?.method==='POST')).toBe(true));
    const call=apiMock.mock.calls.find(([path,options])=>
      path==='/customer-reports/schedules'&&options?.method==='POST');
    const body=JSON.parse(String(call?.[1]?.body));
    expect(body.customer_id).toBe(customerId);
    expect(body.requires_approval).toBe(true);
    expect(body.auto_send).toBe(false);
    expect(dialog).toBeTruthy();
    expect(await screen.findByText(/Automatisierter Bericht angelegt/)).toBeTruthy();
  });

  it('opens schedule runs and exposes retry and error history',async()=>{
    renderPage('/customer-reports');
    fireEvent.click(screen.getByRole('button',{name:'Automatisierte Berichte'}));
    fireEvent.click(await screen.findByRole('button',{name:'Läufe'}));
    expect(await screen.findByRole('dialog',{name:/Läufe/})).toBeTruthy();
    expect(screen.getByText('release-1')).toBeTruthy();
    expect(screen.getByText('completed')).toBeTruthy();
  });

  it('offers read-only portal data without any export action for customer_portal:read',async()=>{
    hasPermissionMock.mockImplementation((code:string)=>code==='customer_portal:read');
    renderPage(`/customer-reports?customer_id=${customerId}`);
    expect(screen.queryByRole('button',{name:'Bericht erstellen'})).toBeNull();
    expect(await screen.findByText('Monatsbericht November')).toBeTruthy();
    expect(screen.getByText(/Schreibgeschützte Ansicht ausschließlich freigegebener eigener Berichte/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button',{name:'Öffnen'}));
    expect(await screen.findByText(/Exportfunktionen sind im Kundenportal nicht enthalten/)).toBeTruthy();
    expect(await screen.findByText(/Export ist für diesen Bericht nicht freigegeben/)).toBeTruthy();
    expect(screen.queryByRole('button',{name:/exportieren/})).toBeNull();
    expect(apiMock.mock.calls.some(([path])=>String(path).includes('/customer-reports/'))).toBe(false);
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
    hasPermissionMock.mockImplementation((code:string)=>code==='customer_portal:read');
    renderPage('/customer-reports');
    expect(await screen.findByText(/Interne Ansicht/)).toBeTruthy();
    expect(screen.queryByLabelText('Kundenauswahl (Kundenportal)')).toBeNull();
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

  it('shows portal access for manage permission only',async()=>{
    hasPermissionMock.mockImplementation((code:string)=>code==='account_security:manage');
    renderPage('/customer-reports');
    expect(await screen.findByText('portal@example.invalid')).toBeTruthy();
    expect(screen.queryByRole('button',{name:'Bericht erstellen'})).toBeNull();
  });

  it('shows an error state and retries loading the dashboard',async()=>{
    dashboardFails=true;
    renderPage('/customer-reports');
    expect(await screen.findByText('Übersicht nicht verfügbar')).toBeTruthy();
    dashboardFails=false;
    fireEvent.click(screen.getByRole('button',{name:'Erneut laden'}));
    expect(await screen.findByText('Berichte gesamt')).toBeTruthy();
  });

  it('denies access without any reporting or portal permission',async()=>{
    hasPermissionMock.mockReturnValue(false);
    renderPage('/customer-reports');
    expect(await screen.findByText('Keine Berechtigung.')).toBeTruthy();
    expect(apiMock).not.toHaveBeenCalled();
  });
});

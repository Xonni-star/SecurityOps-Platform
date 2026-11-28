/** @vitest-environment jsdom */
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter} from 'react-router-dom';

const apiMock=vi.hoisted(()=>vi.fn());
const permissionMock=vi.hoisted(()=>vi.fn((_code:string)=>true));
const userMock=vi.hoisted(()=>vi.fn(()=>({
  id:'pruefer-id',email:'pruefer@example.invalid',role:'admin',permissions:[],
} as {id?:string;email:string;role:string;permissions:string[]})));
vi.mock('../src/lib/api',()=>({
  ApiError:class ApiError extends Error{
    constructor(message:string,public status:number,public fields:Record<string,string>={}){super(message);}
  },
  api:(path:string,options?:RequestInit)=>apiMock(path,options),
  hasPermission:(code:string)=>permissionMock(code),
  storedUser:()=>userMock(),
  csrf:()=>'csrf-token',
}));

import {Dms} from '../src/pages/Dms';

const documentId='00000000-0000-4000-8000-0000000000b1';
const taskId='00000000-0000-4000-8000-0000000000a1';
const employeeId='00000000-0000-4000-8000-0000000000e1';
const siteId='00000000-0000-4000-8000-0000000000aa';

const stats={total:2,approved:1,draft:1,pending_approval:0,returned:0,archived:0,expired:0,expiring_30d:1,missing_file:0,scan_pending:0,scan_error:0,quarantined:0,review_due:0,review_overdue:0,frist_today:1,frist_7d:2,frist_30d:5,frist_60d:6,frist_overdue:0,frist_expired:0,frist_not_yet_valid:0,frist_unlimited:1,frist_no_validity:0,review_pending:2,review_due_soon:0,review_none:0,responsibility_missing:1};
const documentRow={
  id:documentId,title:'Sicherheitskonzept 2026',description:null,site_id:siteId,location_id:null,
  customer_id:null,employee_id:null,responsible_employee_id:null,device_id:null,nfc_device_id:null,
  customer_document_category:null,employee_document_category:null,document_number:'DMS-1',document_type:'Konzept',
  document_status:'active',approval_status:'approved',created_at:'2026-01-01T10:00:00Z',updated_at:null,
  valid_from:'2026-01-01',valid_until:'2027-01-01',review_on:'2027-01-01',approved_at:null,reviewed_at:null,
  approval_feedback:null,rejection_reason:null,versions:[],current_version:null,site_name:null,customer_name:null,
  employee_name:null,responsible_employee_name:null,created_by:null,created_by_email:null,submitted_at:null,
  submitted_by:null,submitted_by_email:null,approved_by:null,approved_by_email:null,approved_version_id:null,
  approved_version_no:null,location_name:null,device_name:null,nfc_device_name:null,
  computed_status:'gueltig',status_label:'Gültig',expiry_bucket:'within_31_60_days',days_until_expiry:40,
  review_state:'none',has_available_version:false,is_approved:true,is_currently_valid:true,is_reviewed:false,
  scan_status:'available',
};
const queryResponse={rows:[documentRow],total:1,page:1,pages:1,page_size:25,stats,filter_options:{
  sites:[],customers:[],employees:[],responsible_employees:[],locations:[],devices:[],nfc_devices:[],
  employee_categories:[],customer_categories:[],types:[],document_numbers:[],
}};
const deadlineRow={
  id:documentId,title:'Sicherheitskonzept 2026',document_number:'DMS-1',valid_until:'2026-12-01',
  review_on:'2026-12-15',next_review_on:'2027-06-15',responsible_employee_name:'Prüferin',
  deputy_employee_name:'Vertretung',escalation_status:'reminded',next_action:'Nachweis anfordern',
  days_until_expiry:3,computed_status:'lauf_bald_ab',status_label:'Läuft bald ab',
};
const deadlineQuery={rows:[deadlineRow],total:3,page:1,pages:2,page_size:25,stats};
const taskRow={
  id:taskId,title:'Frist prüfen',description:'Nachweis prüfen',module:'dokument',source_type:'deadline',
  source_key:'deadline:DMS-1',document_id:documentId,document_title:'Sicherheitskonzept 2026',
  priority:'high',status:'open',assigned_employee_id:employeeId,assigned_employee_name:'Prüferin',
  due_at:'2026-12-01T10:00:00Z',affected_employee_names:['Prüferin'],completion_comment:null,
  created_at:'2026-11-01T10:00:00Z',updated_at:'2026-11-02T10:00:00Z',
};
const tasksQuery={rows:[taskRow],total:1,page:1,pages:1,page_size:25};
const qualityRow={id:documentId,title:'Sicherheitskonzept 2026',document_number:'DMS-1',quality_status:'handlungsbedarf',quality_label:'Handlungsbedarf',issue_summary:'Prüfung fällig',approval_status:'approved',scan_status:'available'};
const qualityQuery={rows:[qualityRow],total:1,page:1,pages:1,page_size:25,stats:{handlungsbedarf:1}};
const archiveRow={
  id:documentId,title:'Sicherheitskonzept 2026',document_number:'DMS-1',approval_status:'approved',
  document_status:'active',retention_status:'abgelaufen',retention_start:'2020-01-01T00:00:00Z',
  retention_planned_end:'2025-01-01T00:00:00Z',policy_name:'Konzepte',legal_hold:false,deletion_hold:false,
  responsible_employee_name:'Prüferin',archived_at:null,
};
const archiveQuery={rows:[archiveRow],total:1,page:1,pages:1,page_size:25};
const reportOverview={kinds:[
  {kind:'inventory',label:'Bestandsbericht',description:'Alle autorisierten Dokumente'},
  {kind:'deadlines',label:'Fristenbericht',description:'Fristen und Prüfungen'},
],filter_options:{}};

function defaultApi(path:string,options?:RequestInit){
  const text=String(path);
  const method=String(options?.method??'GET').toUpperCase();
  if(text.startsWith('/dms/documents/query'))return Promise.resolve(queryResponse);
  if(text.startsWith('/dms/overview'))return Promise.resolve({approvals:[],stats,activities:[]});
  if(text.startsWith('/dms/deadlines/history')||text.startsWith('/dms/reminders/history'))return Promise.resolve({rows:[],total:0,page:1,pages:1,page_size:25});
  if(text.startsWith('/dms/deadlines/query'))return Promise.resolve(deadlineQuery);
  if(text==='/dms/tasks'&&method==='POST')return Promise.resolve(taskRow);
  if(text.startsWith('/dms/tasks/')&&method==='PATCH')return Promise.resolve(taskRow);
  if(text.startsWith('/dms/tasks/query'))return Promise.resolve(tasksQuery);
  if(text.startsWith('/dms/quality/query'))return Promise.resolve(qualityQuery);
  if(text.startsWith('/dms/reports/overview'))return Promise.resolve(reportOverview);
  if(text.startsWith('/dms/archive/query'))return Promise.resolve(archiveQuery);
  if(text.startsWith('/dms/retention/policies'))return Promise.resolve({rows:[]});
  if(text.startsWith('/dms/deletion-requests/'))return Promise.resolve({id:'request-1',status:'approved'});
  if(text.startsWith('/dms/deletion-requests')&&method==='POST')return Promise.resolve({id:'request-1',document_id:documentId,reason:'Frist abgelaufen',status:'pending'});
  if(text.includes('/archive-stage2')||text.includes('/restore-stage2')||text.includes('/deadline'))return Promise.resolve(documentRow);
  if(text.startsWith('/dms/documents?page_size'))return Promise.resolve([{id:documentId,title:documentRow.title,document_number:'DMS-1'}]);
  if(text===`/dms/documents/${documentId}`)return Promise.resolve(documentRow);
  if(text.endsWith('/history'))return Promise.resolve([]);
  if(text.startsWith('/employees'))return Promise.resolve([{id:employeeId,name:'Prüferin'}]);
  if(text.startsWith('/sites'))return Promise.resolve([{id:siteId,name:'Objekt Nord'}]);
  if(text.startsWith('/customers'))return Promise.resolve([{id:'customer-1',name:'Kunde Nord'}]);
  return Promise.resolve(null);
}

function renderDms(path='/dms'){
  render(<MemoryRouter initialEntries={[path]}><Dms/></MemoryRouter>);
}

beforeEach(()=>{
  cleanup();apiMock.mockReset();permissionMock.mockReset();userMock.mockReset();
  permissionMock.mockReturnValue(true);
  userMock.mockReturnValue({id:'pruefer-id',email:'pruefer@example.invalid',role:'admin',permissions:[]});
  apiMock.mockImplementation(defaultApi);
});
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});

describe('DMS-Ausbaustufe 2 – Arbeitsbereiche',()=>{
  it('schaltet zwischen Dokumenten und den fünf Arbeitsbereichen um',async()=>{
    renderDms();
    expect(await screen.findByRole('table',{name:'Gefilterte Dokumente'})).toBeTruthy();
    fireEvent.click(screen.getByTestId('dms2-tab-fristen'));
    expect(await screen.findByTestId('dms2-fristen-root')).toBeTruthy();
    expect(screen.queryByRole('table',{name:'Gefilterte Dokumente'})).toBeNull();
    fireEvent.click(screen.getByTestId('dms2-tab-aufgaben'));
    expect(await screen.findByTestId('dms2-aufgaben-root')).toBeTruthy();
    fireEvent.click(screen.getByTestId('dms2-tab-berichte'));
    expect(await screen.findByTestId('dms2-berichte-root')).toBeTruthy();
    fireEvent.click(screen.getByTestId('dms2-tab-qualitaet'));
    expect(await screen.findByTestId('dms2-qualitaet-root')).toBeTruthy();
    fireEvent.click(screen.getByTestId('dms2-tab-archiv'));
    expect(await screen.findByTestId('dms2-archiv-root')).toBeTruthy();
    fireEvent.click(screen.getByTestId('dms2-tab-dokumente'));
    expect(await screen.findByRole('table',{name:'Gefilterte Dokumente'})).toBeTruthy();
  });

  it('setzt eine angeklickte Fristen-Kennzahl als Filter und beginnt auf Seite 1',async()=>{
    renderDms('/dms?bereich=fristen');
    await screen.findByTestId('dms2-fristen-table');
    expect(screen.getByTestId('dms2-fristen-kpi-frist_30d').textContent).toContain('5');
    fireEvent.click(screen.getByRole('button',{name:'Weiter'}));
    await waitFor(()=>{
      expect(apiMock.mock.calls.some(([path])=>String(path).includes('/dms/deadlines/query?')&&String(path).includes('page=2'))).toBe(true);
    });
    fireEvent.click(screen.getByRole('button',{name:'Fristen-Kennzahl Innerhalb 30 Tage'}));
    await waitFor(()=>{
      const call=apiMock.mock.calls.find(([path])=>String(path).includes('/dms/deadlines/query?')&&String(path).includes('deadline=within_30d'));
      expect(call).toBeTruthy();
      expect(String(call?.[0])).toContain('page=1');
    });
  });

  it('legt Aufgaben mit CSRF an und verlangt zum Abschluss einen Kommentar',async()=>{
    renderDms('/dms?bereich=aufgaben');
    await screen.findByTestId('dms2-aufgaben-table');
    fireEvent.click(screen.getByRole('button',{name:'Aufgabe erstellen'}));
    const createDialog=await screen.findByRole('dialog',{name:'Aufgabe erstellen'});
    fireEvent.change(within(createDialog).getByLabelText('Titel'),{target:{value:'Frist prüfen'}});
    await userEvent.selectOptions(within(createDialog).getByLabelText('Dokument'),documentId);
    await userEvent.selectOptions(within(createDialog).getByLabelText('Betroffene Mitarbeitende'),employeeId);
    fireEvent.click(within(createDialog).getByRole('button',{name:'Aufgabe anlegen'}));
    await waitFor(()=>{
      const call=apiMock.mock.calls.find(([path,options])=>String(path)==='/dms/tasks'&&String(options?.method)==='POST');
      expect(call).toBeTruthy();
      const body=JSON.parse(String(call?.[1]?.body));
      expect(body).toMatchObject({title:'Frist prüfen',document_id:documentId,source_type:'document',priority:'medium'});
      expect(body.affected_employee_ids).toContain(employeeId);
      expect((call?.[1] as RequestInit).headers).toMatchObject({'x-csrf-token':'csrf-token'});
    });

    fireEvent.click(within(screen.getByTestId('dms2-aufgaben-table')).getByRole('button',{name:'Bearbeiten'}));
    const editDialog=await screen.findByRole('dialog',{name:'Aufgabe bearbeiten'});
    await userEvent.selectOptions(within(editDialog).getByLabelText('Status'),'done');
    const save=within(editDialog).getByRole('button',{name:'Änderungen speichern'}) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(within(editDialog).getByText('Zum Abschluss ist ein Abschlusskommentar erforderlich.')).toBeTruthy();
    fireEvent.change(within(editDialog).getByLabelText('Abschlusskommentar'),{target:{value:'Erledigt und dokumentiert'}});
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(()=>{
      const call=apiMock.mock.calls.find(([path,options])=>String(path)===`/dms/tasks/${taskId}`&&String(options?.method)==='PATCH');
      expect(call).toBeTruthy();
      const body=JSON.parse(String(call?.[1]?.body));
      expect(body.status).toBe('done');
      expect(body.completion_comment).toBe('Erledigt und dokumentiert');
      expect((call?.[1] as RequestInit).headers).toMatchObject({'x-csrf-token':'csrf-token'});
    });
  });

  it('verlangt bei Friständerungen eine Begründung und sendet sie per PATCH',async()=>{
    renderDms('/dms?bereich=fristen');
    await screen.findByTestId('dms2-fristen-table');
    fireEvent.click(within(screen.getByTestId('dms2-fristen-table')).getByRole('button',{name:'Frist ändern'}));
    const dialog=await screen.findByRole('dialog',{name:'Frist ändern'});
    const submit=within(dialog).getByRole('button',{name:'Änderung speichern'}) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Begründung (pflicht)'),{target:{value:'Frist verschoben'}});
    fireEvent.change(within(dialog).getByLabelText('Gültig bis'),{target:{value:'2027-01-01'}});
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    await waitFor(()=>{
      const call=apiMock.mock.calls.find(([path,options])=>String(path)===`/dms/documents/${documentId}/deadline`&&String(options?.method)==='PATCH');
      expect(call).toBeTruthy();
      const body=JSON.parse(String(call?.[1]?.body));
      expect(body.reason).toBe('Frist verschoben');
      expect(body.valid_until).toBe('2027-01-01');
      expect((call?.[1] as RequestInit).headers).toMatchObject({'x-csrf-token':'csrf-token'});
    });
  });

  it('exportiert Berichte mit identischen Filtern als geschützten Blob-Download',async()=>{
    const createObjectURL=vi.fn(()=>'blob:report');
    const revokeObjectURL=vi.fn();
    const urlClass=URL;
    vi.stubGlobal('URL',class extends urlClass{
      static createObjectURL=createObjectURL;
      static revokeObjectURL=revokeObjectURL;
    });
    const clickSpy=vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{});
    const fetchMock=vi.fn(async(_url:string,_init?:RequestInit)=>({
      ok:true,
      blob:async()=>new Blob(['a,b'],{type:'text/csv'}),
      headers:{get:(name:string)=>name==='x-report-total'?'12':name==='x-report-truncated'?'false':null},
    } as unknown as Response));
    vi.stubGlobal('fetch',fetchMock);

    renderDms('/dms?bereich=berichte');
    await screen.findByTestId('dms2-berichte-table');
    fireEvent.change(screen.getByLabelText('Von'),{target:{value:'2026-01-01'}});
    fireEvent.change(screen.getByLabelText('Bis'),{target:{value:'2026-12-31'}});
    await userEvent.selectOptions(screen.getByLabelText('Objekt'),siteId);
    await userEvent.selectOptions(screen.getByLabelText('Kunde'),'customer-1');
    await userEvent.selectOptions(screen.getByLabelText('Verantwortlicher'),employeeId);
    await userEvent.selectOptions(screen.getByLabelText('Qualität'),'kritisch');
    fireEvent.click(screen.getByRole('button',{name:'CSV exportieren'}));

    await waitFor(()=>expect(fetchMock.mock.calls.length).toBeGreaterThan(0));
    const [url,init]=fetchMock.mock.calls[0] as [string,RequestInit];
    expect(url).toContain('/api/v1/dms/reports/inventory/export?');
    expect(url).toContain('from=2026-01-01');
    expect(url).toContain('to=2026-12-31');
    expect(url).toContain(`site_id=${siteId}`);
    expect(url).toContain('customer_id=customer-1');
    expect(url).toContain(`responsible_employee_id=${employeeId}`);
    expect(url).toContain('quality=kritisch');
    expect(url).toContain('format=csv');
    expect(init.headers).toMatchObject({'x-csrf-token':'csrf-token'});
    expect(createObjectURL).toHaveBeenCalled();
    expect(clickSpy).toHaveBeenCalled();
    expect(await screen.findByTestId('dms2-berichte-success')).toBeTruthy();
  });

  it('erstellt einen Löschvorschlag erst nach Bestätigung mit Begründung',async()=>{
    renderDms('/dms?bereich=archiv');
    await screen.findByTestId('dms2-archiv-table');
    fireEvent.click(within(screen.getByTestId('dms2-archiv-table')).getByRole('button',{name:'Löschvorschlag'}));
    const dialog=await screen.findByRole('dialog',{name:'Löschvorschlag einreichen'});
    const submit=within(dialog).getByRole('button',{name:'Vorschlag erstellen'}) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Begründung (pflicht)'),{target:{value:'Aufbewahrungsfrist abgelaufen'}});
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    await waitFor(()=>{
      const call=apiMock.mock.calls.find(([path,options])=>String(path)==='/dms/deletion-requests'&&String(options?.method)==='POST');
      expect(call).toBeTruthy();
      const body=JSON.parse(String(call?.[1]?.body));
      expect(body.document_id).toBe(documentId);
      expect(body.reason).toBe('Aufbewahrungsfrist abgelaufen');
      expect((call?.[1] as RequestInit).headers).toMatchObject({'x-csrf-token':'csrf-token'});
    });
  });

  it('blendet schreibende Aktionen ohne Berechtigung aus',async()=>{
    permissionMock.mockImplementation(code=>code==='dms:read');
    renderDms('/dms?bereich=aufgaben');
    await screen.findByTestId('dms2-aufgaben-root');
    expect(screen.queryByRole('button',{name:'Aufgabe erstellen'})).toBeNull();
    expect(screen.queryByRole('button',{name:'Bearbeiten'})).toBeNull();
    expect(screen.getByText(/Berechtigung „Dokumente schreiben“/)).toBeTruthy();
    cleanup();
    renderDms('/dms?bereich=fristen');
    await screen.findByTestId('dms2-fristen-table');
    expect(screen.queryByRole('button',{name:'Frist ändern'})).toBeNull();
    expect(screen.getByText(/Verlauf und Erinnerungen bleiben lesbar/)).toBeTruthy();
    cleanup();
    renderDms('/dms?bereich=archiv');
    await screen.findByTestId('dms2-archiv-table');
    expect(screen.queryByRole('button',{name:'Löschvorschlag'})).toBeNull();
    expect(screen.queryByRole('button',{name:'Archivieren'})).toBeNull();
  });

  it('zeigt einen eigenen Ladezustand pro Arbeitsbereich',()=>{
    apiMock.mockImplementation((path:string,options?:RequestInit)=>{
      if(String(path).startsWith('/dms/deadlines/query'))return new Promise(()=>{});
      return defaultApi(path,options);
    });
    renderDms('/dms?bereich=fristen');
    expect(screen.getByTestId('dms2-fristen-loading')).toBeTruthy();
  });

  it('zeigt einen Fehlerzustand mit funktionierender Wiederholung',async()=>{
    apiMock.mockImplementation((path:string,options?:RequestInit)=>{
      if(String(path).startsWith('/dms/deadlines/query'))return Promise.reject(new Error('Fristen nicht verfügbar'));
      return defaultApi(path,options);
    });
    renderDms('/dms?bereich=fristen');
    expect(await screen.findByTestId('dms2-fristen-error')).toBeTruthy();
    expect(screen.getByText('Fristen nicht verfügbar')).toBeTruthy();
    apiMock.mockImplementation(defaultApi);
    fireEvent.click(screen.getByRole('button',{name:'Erneut laden'}));
    expect(await screen.findByTestId('dms2-fristen-table')).toBeTruthy();
  });

  it('zeigt einen eigenen Leerzustand ohne leere Tabelle',async()=>{
    apiMock.mockImplementation((path:string,options?:RequestInit)=>{
      if(String(path).startsWith('/dms/deadlines/query'))return Promise.resolve({...deadlineQuery,rows:[],total:0,pages:1});
      return defaultApi(path,options);
    });
    renderDms('/dms?bereich=fristen');
    expect(await screen.findByTestId('dms2-fristen-empty')).toBeTruthy();
    expect(screen.queryByTestId('dms2-fristen-table')).toBeNull();
  });

  it('öffnet die Akte über den document-Deep-Link auch in einem Arbeitsbereich',async()=>{
    renderDms(`/dms?bereich=fristen&document=${documentId}`);
    expect(await screen.findByTestId('dms2-fristen-root')).toBeTruthy();
    expect(await screen.findByRole('dialog',{name:documentRow.title})).toBeTruthy();
  });
});

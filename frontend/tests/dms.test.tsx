/** @vitest-environment jsdom */
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter} from 'react-router-dom';

const apiMock=vi.hoisted(()=>vi.fn());
const permissionMock=vi.hoisted(()=>vi.fn((_code:string)=>true));
const currentUserMock=vi.hoisted(()=>vi.fn(()=>({id:'pruefer-id',email:'pruefer@example.invalid',role:'admin',permissions:[]} as {id?:string;email:string;role:string;permissions:string[]})));
vi.mock('../src/lib/api',()=>({
  ApiError:class ApiError extends Error{
    constructor(message:string,public status:number,public fields:Record<string,string>={}){super(message);}
  },
  api:(path:string,options?:RequestInit)=>apiMock(path,options),
  hasPermission:(code:string)=>permissionMock(code),
  storedUser:()=>currentUserMock(),
  csrf:()=>'csrf-token',
}));

import {Dms} from '../src/pages/Dms';
import {ApiError} from '../src/lib/api';

const documentId='00000000-0000-4000-8000-0000000000b1';
const versionId='00000000-0000-4000-8000-0000000000c1';
const siteId='00000000-0000-4000-8000-0000000000aa';
const row={
  id:documentId,title:'Sicherheitskonzept 2026',description:'Beschreibung',site_id:siteId,location_id:null,
  customer_id:null,employee_id:null,responsible_employee_id:null,device_id:null,nfc_device_id:null,
  customer_document_category:null,employee_document_category:null,document_number:'DMS-1',document_type:'Konzept',
  document_status:'active',approval_status:'approved',created_at:'2026-01-01T10:00:00Z',updated_at:'2026-01-02T10:00:00Z',
  valid_from:'2026-01-01',valid_until:'2027-01-01',review_on:'2027-01-01',approved_at:'2026-01-03T10:00:00Z',
  reviewed_at:'2026-01-03T10:00:00Z',approval_feedback:null,rejection_reason:null,
  versions:[{id:versionId,version_no:2,size_bytes:1024,content_type:'application/pdf',lifecycle_state:'available',rejection_reason:null,created_at:'2026-01-02T10:00:00Z',scanned_at:'2026-01-02T10:05:00Z',retention_until:null}],
  current_version:{id:versionId,version_no:2,size_bytes:1024,content_type:'application/pdf',lifecycle_state:'available',rejection_reason:null,created_at:'2026-01-02T10:00:00Z',scanned_at:'2026-01-02T10:05:00Z',retention_until:null},
  site_name:'Objekt Nord',customer_name:null,employee_name:null,responsible_employee_name:null,created_by_email:'autor@example.invalid',
  computed_status:'gueltig',status_label:'Gültig',expiry_bucket:'more_than_60_days',days_until_expiry:200,
  review_state:'none',has_available_version:true,is_approved:true,is_currently_valid:true,is_reviewed:true,scan_status:'available',
};
const stats={total:4,approved:2,draft:1,pending_approval:1,returned:0,archived:0,expired:0,expiring_30d:1,missing_file:0,scan_pending:0,scan_error:0,quarantined:0,review_due:1,review_overdue:0,frist_today:1,frist_7d:2,frist_30d:1,frist_overdue:0,frist_not_yet_valid:0,frist_unlimited:0,frist_no_validity:0,review_pending:1,review_due_soon:1,review_none:2,responsibility_missing:0};
const queryResponse={
  rows:[row],total:1,page:1,pages:1,page_size:25,stats,
  filter_options:{sites:[{id:siteId,name:'Objekt Nord'}],customers:[],employees:[{id:'employee-1',name:'Prüferin'}],responsible_employees:[{id:'employee-1',name:'Prüferin'}],locations:[],devices:[],nfc_devices:[],employee_categories:[],customer_categories:[],types:['Konzept'],document_numbers:['DMS-1']},
};
const approval={id:documentId,title:row.title,document_number:'DMS-1',document_type:'Konzept',created_by:'autor-id',created_by_email:'autor@example.invalid',site_name:'Objekt Nord',customer_name:null,created_at:row.created_at,submitted_at:row.created_at,current_version:row.current_version,scan_status:'available'};

function defaultApi(path:string,_options?:RequestInit){
  if(path.startsWith('/dms/documents/query'))return Promise.resolve(queryResponse);
  if(path.startsWith('/dms/overview'))return Promise.resolve({approvals:[approval],stats,activities:[{id:'a1',event_type:'dms.document.approved',entity_type:'dms_document',entity_id:documentId,details:{},created_at:row.created_at,actor_email:'autor@example.invalid'}]});
  if(path.endsWith('/history'))return Promise.resolve([]);
  if(path.includes('/return-for-revision')||path.includes('/approve')||path.includes('/request-review'))return Promise.resolve({...row,approval_status:'pending_approval'});
  if(path===`/sites/${siteId}/object-context`)return Promise.resolve({locations:[{id:'location-1',name:'Empfang'}]});
  if(path.startsWith('/sites'))return Promise.resolve([{id:siteId,name:'Objekt Nord'}]);
  if(path===`/devices/locations/${siteId}`)return Promise.resolve([{id:'location-1',name:'Empfang'}]);
  if(path.startsWith('/devices/inventory'))return Promise.resolve({rows:[{id:'device-1',name:'Toranlage'}]});
  if(path.startsWith('/nfc-devices/filter-options'))return Promise.resolve({devices:[{id:'nfc-1',identifier:'NFC-1',site_id:siteId}]});
  if(path.startsWith('/customers'))return Promise.resolve([]);
  if(path.startsWith('/employees'))return Promise.resolve([{id:'employee-1',name:'Prüferin'}]);
  return Promise.resolve(row);
}

function renderDms(){
  render(<MemoryRouter><Dms/></MemoryRouter>);
}

beforeEach(()=>{
  cleanup();apiMock.mockReset();permissionMock.mockReset();currentUserMock.mockReset();
  permissionMock.mockReturnValue(true);
  currentUserMock.mockReturnValue({id:'pruefer-id',email:'pruefer@example.invalid',role:'admin',permissions:[]});
  apiMock.mockImplementation(defaultApi);
});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();});

describe('Dokumentenmanagement-Oberfläche',()=>{
  it('zeigt echte Kennzahlen und serverseitig gelieferte Dokumente',async()=>{
    renderDms();
    const table=await screen.findByRole('table',{name:'Gefilterte Dokumente'});
    const kpis=await screen.findByRole('button',{name:'Nach Freigegeben filtern'});
    expect(kpis.textContent).toContain('2');
    expect(screen.getByRole('button',{name:'Nach In Prüfung filtern'}).textContent).toContain('1');
    expect(within(table).getByText('Sicherheitskonzept 2026')).toBeTruthy();
    expect(within(table).getByText('Gültig')).toBeTruthy();
    expect(within(table).getByText('Freigegeben')).toBeTruthy();
    expect(within(table).getByText('Objekt Nord')).toBeTruthy();
    expect(screen.getByText('1 Dokumente · Seite 1 von 1')).toBeTruthy();
  });

  it('sendet kombinierbare Filter und Sortierung als Querystring an den Server',async()=>{
    renderDms();
    await screen.findByRole('table',{name:'Gefilterte Dokumente'});
    fireEvent.change(screen.getByPlaceholderText('Titel, Nummer, Art, Objekt …'),{target:{value:'Konzept'}});
    await userEvent.selectOptions(screen.getByLabelText('Freigabestatus'),'approved');
    await userEvent.selectOptions(screen.getByLabelText('Gültigkeit'),'valid');
    await userEvent.selectOptions(screen.getByLabelText('Sortierung'),'valid_until');
    await userEvent.selectOptions(screen.getByLabelText('Seitengröße'),'50');
    fireEvent.click(screen.getByRole('button',{name:'Filter anwenden'}));
    await waitFor(()=>{
      const urls=apiMock.mock.calls.map(([path])=>String(path)).filter(path=>path.startsWith('/dms/documents/query?q='));
      const url=urls[urls.length-1];
      expect(url).toBeTruthy();
      expect(url).toContain('q=Konzept');
      expect(url).toContain('approval_status=approved');
      expect(url).toContain('validity=valid');
      expect(url).toContain('sort=valid_until');
      expect(url).toContain('page_size=50');
    });
  });

  it('filtert die Liste beim Klick auf eine Kennzahl',async()=>{
    renderDms();
    await screen.findByRole('table',{name:'Gefilterte Dokumente'});
    fireEvent.click(screen.getByRole('button',{name:'Nach Zurückgegeben filtern'}));
    await waitFor(()=>{
      const url=apiMock.mock.calls.map(([path])=>String(path)).find(path=>path.startsWith('/dms/documents/query?approval_status=rejected'));
      expect(url).toBeTruthy();
    });
  });

  it('öffnet Details inklusive Fassungen und protokolliert eine Rückgabe mit Begründung',async()=>{
    renderDms();
    await screen.findByRole('table',{name:'Gefilterte Dokumente'});
    fireEvent.click(within(screen.getByRole('table',{name:'Gefilterte Dokumente'})).getByRole('button',{name:'Details'}));
    const dialog=await screen.findByRole('dialog',{name:row.title});
    expect(within(dialog).getByText('Fassungen')).toBeTruthy();
    expect(within(dialog).getByText('Änderungshistorie')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button',{name:'Zur Überarbeitung zurückgeben'}));
    const reasonDialog=await screen.findByRole('dialog',{name:'Zur Überarbeitung zurückgeben'});
    fireEvent.change(within(reasonDialog).getByLabelText('Begründung'),{target:{value:'Nachweis unvollständig'}});
    fireEvent.click(within(reasonDialog).getByRole('button',{name:'Zurückgeben'}));
    await waitFor(()=>{
      const call=apiMock.mock.calls.find(([path])=>String(path)===`/dms/documents/${documentId}/return-for-revision`);
      expect(call).toBeTruthy();
      expect(JSON.parse(String((call?.[1] as RequestInit).body)).reason).toBe('Nachweis unvollständig');
    });
  });

  it('bietet schreibenden Rollen den Upload und lesenden Rollen keine Workflow-Aktionen',async()=>{
    permissionMock.mockImplementation(code=>code==='dms:read');
    renderDms();
    await screen.findByRole('table',{name:'Gefilterte Dokumente'});
    expect(screen.getByText('Für das Hochladen von Dokumenten ist die Berechtigung „Dokumente schreiben“ erforderlich.')).toBeTruthy();
    fireEvent.click(within(screen.getByRole('table',{name:'Gefilterte Dokumente'})).getByRole('button',{name:'Details'}));
    const dialog=await screen.findByRole('dialog',{name:row.title});
    expect(within(dialog).queryByText('Freigabeworkflow')).toBeNull();
    expect(within(dialog).queryByRole('button',{name:'Dokument löschen'})).toBeNull();
    expect(screen.queryByText('Keine offenen Freigaben.')).toBeNull();
  });

  it('zeigt offene Freigaben aus der Übersicht',async()=>{
    renderDms();
    expect((await screen.findAllByText(row.title)).length).toBeGreaterThan(0);
    expect(screen.getByText(/Dokumente warten derzeit auf Prüfung und Freigabe/)).toBeTruthy();
  });

  it('setzt über die Prüf-Kennzahlen die korrekten Review-Filter',async()=>{
    renderDms();
    await screen.findByRole('table',{name:'Gefilterte Dokumente'});
    fireEvent.click(screen.getByRole('button',{name:'Nach Prüfung fällig filtern'}));
    await waitFor(()=>{
      const url=apiMock.mock.calls.map(([path])=>String(path)).find(path=>path.startsWith('/dms/documents/query?review_status=due'));
      expect(url).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button',{name:'Nach Prüfung überfällig filtern'}));
    await waitFor(()=>{
      const url=apiMock.mock.calls.map(([path])=>String(path)).find(path=>path.startsWith('/dms/documents/query?review_status=overdue'));
      expect(url).toBeTruthy();
    });
  });

  it('lädt eine offene Freigabe direkt per ID, auch wenn sie nicht in der Tabelle steht',async()=>{
    apiMock.mockImplementation((path:string,options?:RequestInit)=>{
      if(path.startsWith('/dms/overview'))return Promise.resolve({approvals:[{...approval,id:'00000000-0000-4000-8000-0000000000f9',title:'Freigabe außerhalb der Seite'}],stats,activities:[]});
      return defaultApi(path,options);
    });
    renderDms();
    const button=await screen.findByRole('button',{name:'Freigabe außerhalb der Seite'});
    fireEvent.click(button);
    const dialog=await screen.findByRole('dialog',{name:row.title});
    expect(within(dialog).getByText('Änderungshistorie')).toBeTruthy();
    expect(apiMock.mock.calls.some(([path])=>String(path)==='/dms/documents/00000000-0000-4000-8000-0000000000f9')).toBe(true);
  });

  it('blendet die Selbstfreigabe aus und verweist auf die unabhängige Prüfung',async()=>{
    const ownRow={...row,created_by:'pruefer-id'};
    apiMock.mockImplementation((path:string,options?:RequestInit)=>{
      if(path.startsWith('/dms/overview'))return Promise.resolve({approvals:[{...approval,created_by:'pruefer-id'}],stats,activities:[]});
      if(path===`/dms/documents/${documentId}`)return Promise.resolve(ownRow);
      return defaultApi(path,options);
    });
    renderDms();
    const button=await screen.findByRole('button',{name:'Akte öffnen'});
    fireEvent.click(button);
    const dialog=await screen.findByRole('dialog',{name:row.title});
    expect(within(dialog).queryByRole('button',{name:'Freigeben'})).toBeNull();
    expect(within(dialog).getByText(/unabhängige Prüfperson/)).toBeTruthy();
  });

  it('entprellt die Suche und ignoriert verspätete Antworten vorheriger Filter',async()=>{
    let resolveStale:((value:unknown)=>void)|undefined;
    const staleResponse={...queryResponse,rows:[{...row,id:'stale-row',title:'Altes Dokument'}]};
    const freshResponse={...queryResponse,rows:[{...row,id:'fresh-row',title:'Neues Dokument'}]};
    apiMock.mockImplementation((path:string,options?:RequestInit)=>{
      const text=String(path);
      if(text.startsWith('/dms/documents/query')&&text.includes('approval_status=draft'))return Promise.resolve(freshResponse);
      if(text.startsWith('/dms/documents/query')&&text.includes('q=Alt'))return new Promise(resolve=>{resolveStale=resolve;});
      return defaultApi(path,options);
    });
    renderDms();
    await screen.findByRole('table',{name:'Gefilterte Dokumente'});
    fireEvent.change(screen.getByPlaceholderText('Titel, Nummer, Art, Objekt …'),{target:{value:'Alt'}});
    // Unmittelbar nach der Eingabe darf noch keine Suchanfrage stattfinden.
    expect(apiMock.mock.calls.filter(([path])=>String(path).includes('q=Alt'))).toHaveLength(0);
    fireEvent.click(screen.getByRole('button',{name:'Filter anwenden'}));
    await waitFor(()=>expect(resolveStale).toBeTruthy());
    await userEvent.selectOptions(screen.getByLabelText('Freigabestatus'),'draft');
    await waitFor(()=>expect(screen.getByText('Neues Dokument')).toBeTruthy());
    resolveStale?.(staleResponse);
    await waitFor(()=>expect(screen.queryByText('Altes Dokument')).toBeNull());
    expect(screen.getByText('Neues Dokument')).toBeTruthy();
  });

  it('bearbeitet die vollständige Akte mit abhängigen Zuordnungen',async()=>{
    renderDms();
    await screen.findByRole('table',{name:'Gefilterte Dokumente'});
    fireEvent.click(within(screen.getByRole('table',{name:'Gefilterte Dokumente'})).getByRole('button',{name:'Details'}));
    const dialog=await screen.findByRole('dialog',{name:row.title});
    expect(within(dialog).getAllByText('Stammdaten').length).toBeGreaterThan(0);
    expect(within(dialog).getAllByText('Zuordnungen').length).toBeGreaterThan(0);
    expect(within(dialog).getAllByText('Gültigkeit und Prüfpflichten').length).toBeGreaterThan(0);
    expect(within(dialog).getAllByText('Freigabe').length).toBeGreaterThan(0);
    expect(within(dialog).getAllByText('Dateiinformationen').length).toBeGreaterThan(0);
    await userEvent.selectOptions(within(dialog).getByLabelText('Objektbereich'),'location-1');
    await userEvent.selectOptions(within(dialog).getByLabelText('Verantwortlicher'),'employee-1');
    await userEvent.selectOptions(within(dialog).getByLabelText('NFC-Gerät'),'nfc-1');
    fireEvent.change(within(dialog).getByLabelText('Titel'),{target:{value:'Sicherheitskonzept überarbeitet'}});
    fireEvent.change(within(dialog).getByLabelText('Gültig bis'),{target:{value:'2028-01-01'}});
    fireEvent.click(within(dialog).getByRole('button',{name:'Änderungen speichern'}));
    await waitFor(()=>{
      const call=apiMock.mock.calls.find(([path,options])=>String(path)===`/dms/documents/${documentId}`&&String((options as RequestInit)?.method)==='PATCH');
      expect(call).toBeTruthy();
      const body=JSON.parse(String((call?.[1] as RequestInit).body));
      expect(body).toMatchObject({
        title:'Sicherheitskonzept überarbeitet',site_id:siteId,location_id:'location-1',
        responsible_employee_id:'employee-1',nfc_device_id:'nfc-1',valid_until:'2028-01-01',
      });
    });
    expect(apiMock.mock.calls.some(([path])=>String(path)===`/sites/${siteId}/object-context`)).toBe(true);
    expect(apiMock.mock.calls.some(([path])=>String(path).startsWith('/devices/inventory'))).toBe(true);
  });

  it('zeigt serverseitige Feldfehler direkt an den Eingabefeldern',async()=>{
    apiMock.mockImplementation((path:string,options?:RequestInit)=>{
      if(String(path)===`/dms/documents/${documentId}`&&String((options as RequestInit)?.method)==='PATCH'){
        return Promise.reject(new ApiError('Ungültige Metadaten',400,{valid_until:'Gültig bis darf nicht vor gültig ab liegen'}));
      }
      return defaultApi(path,options);
    });
    renderDms();
    await screen.findByRole('table',{name:'Gefilterte Dokumente'});
    fireEvent.click(within(screen.getByRole('table',{name:'Gefilterte Dokumente'})).getByRole('button',{name:'Details'}));
    const dialog=await screen.findByRole('dialog',{name:row.title});
    fireEvent.change(within(dialog).getByLabelText('Gültig bis'),{target:{value:'2020-01-01'}});
    fireEvent.click(within(dialog).getByRole('button',{name:'Änderungen speichern'}));
    expect(await within(dialog).findByText('Gültig bis darf nicht vor gültig ab liegen')).toBeTruthy();
  });

  it('lädt eine neue Fassung und weist auf den Entzug der Freigabe hin',async()=>{
    renderDms();
    await screen.findByRole('table',{name:'Gefilterte Dokumente'});
    fireEvent.click(within(screen.getByRole('table',{name:'Gefilterte Dokumente'})).getByRole('button',{name:'Details'}));
    const dialog=await screen.findByRole('dialog',{name:row.title});
    expect(within(dialog).getByText(/Eine neue Fassung entzieht die aktuelle Freigabe sofort/)).toBeTruthy();
    const file=new File(['neu'],'neue-fassung.pdf',{type:'application/pdf'});
    vi.stubGlobal('FileReader',class{
      result='data:application/pdf;base64,YQ==';
      onload:((event:unknown)=>void)|null=null;
      onerror:((event:unknown)=>void)|null=null;
      onabort:((event:unknown)=>void)|null=null;
      onprogress:((event:unknown)=>void)|null=null;
      readAsDataURL(){this.onload?.({} as unknown);}
      abort(){this.onabort?.({} as unknown);}
    });
    const input=within(dialog).getByLabelText('Datei');
    await userEvent.upload(input,file);
    expect((input as HTMLInputElement).files?.[0]?.name).toBe('neue-fassung.pdf');
    const submit=within(dialog).getByRole('button',{name:'Fassung hochladen'}) as HTMLButtonElement;
    expect(submit.disabled).toBe(false);
    fireEvent.submit(submit.closest('form')!);
    await waitFor(()=>expect(apiMock.mock.calls.some(([path])=>String(path)===`/dms/documents/${documentId}/versions`)).toBe(true));
  });

  it('stellt Fristen-KPIs als klickbare Filter und Exporte als echte Downloads bereit',async()=>{
    const fetchMock=vi.fn(async(_url:string,_init?:RequestInit)=>({ok:true,blob:async()=>new Blob(['a,b'],{type:'text/csv'})} as unknown as Response));
    vi.stubGlobal('fetch',fetchMock);
    renderDms();
    await screen.findByRole('table',{name:'Gefilterte Dokumente'});
    fireEvent.click(screen.getByRole('button',{name:'Nach Heute fällig filtern'}));
    await waitFor(()=>{
      const url=apiMock.mock.calls.map(([path])=>String(path)).find(path=>path.startsWith('/dms/documents/query?deadline=today'));
      expect(url).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button',{name:'CSV exportieren'}));
    await waitFor(()=>expect(fetchMock.mock.calls[0]?.[0]).toContain('/api/v1/dms/documents/export?'));
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('format=csv');
    vi.unstubAllGlobals();
  });

  it('zeigt Lade- und Fehlerzustände ohne funktionslose Meldungen',async()=>{
    apiMock.mockImplementation((path:string,options?:RequestInit)=>{
      if(path.startsWith('/dms/documents/query'))return Promise.resolve(null);
      return defaultApi(path,options);
    });
    renderDms();
    expect(await screen.findByText('Die Dokumentliste konnte nicht geladen werden.')).toBeTruthy();
    expect(screen.getByRole('button',{name:'Erneut laden'})).toBeTruthy();
  });
});

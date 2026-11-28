/** @vitest-environment jsdom */
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter} from 'react-router-dom';

const apiMock=vi.hoisted(()=>vi.fn());
const permissionMock=vi.hoisted(()=>vi.fn((_code:string)=>true));
const userMock=vi.hoisted(()=>vi.fn(()=>({id:'pruefer-id',email:'pruefer@example.invalid',role:'admin',permissions:[]} as {id?:string;email:string;role:string;permissions:string[]})));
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
const employeeId='00000000-0000-4000-8000-0000000000e1';
const versionId='00000000-0000-4000-8000-0000000000c1';
const siteId='00000000-0000-4000-8000-0000000000aa';
const version={
  id:versionId,version_no:2,size_bytes:1024,content_type:'application/pdf',lifecycle_state:'available',
  rejection_reason:null,created_at:'2026-01-02T10:00:00Z',scanned_at:'2026-01-02T10:05:00Z',retention_until:null,
  original_filename:'konzept.pdf',
};
const row={
  id:documentId,title:'Sicherheitskonzept 2026',description:null,site_id:siteId,location_id:null,
  customer_id:null,employee_id:null,responsible_employee_id:null,device_id:null,nfc_device_id:null,
  customer_document_category:null,employee_document_category:null,document_number:'DMS-1',document_type:'Konzept',
  document_status:'active',approval_status:'approved',created_at:'2026-01-01T10:00:00Z',updated_at:'2026-01-02T10:00:00Z',
  valid_from:'2026-01-01',valid_until:'2027-01-01',review_on:'2027-01-01',approved_at:'2026-01-03T10:00:00Z',
  reviewed_at:'2026-01-03T10:00:00Z',approval_feedback:null,rejection_reason:null,
  versions:[version],current_version:version,approved_version_id:null,
  site_name:'Objekt Nord',customer_name:null,employee_name:null,responsible_employee_name:null,created_by:'autor-id',created_by_email:'autor@example.invalid',
  computed_status:'gueltig',status_label:'Gültig',expiry_bucket:'more_than_60_days',days_until_expiry:200,
  review_state:'none',has_available_version:true,is_approved:true,is_currently_valid:true,is_reviewed:true,scan_status:'available',
};
const stats={total:1,approved:1,draft:0,pending_approval:0,returned:0,archived:0,expired:0,expiring_30d:0,missing_file:0,scan_pending:0,scan_error:0,quarantined:0,review_due:0,review_overdue:0,frist_today:0,frist_7d:0,frist_30d:0,frist_overdue:0,frist_not_yet_valid:0,frist_unlimited:0,frist_no_validity:0,review_pending:0,review_due_soon:0,review_none:1,responsibility_missing:0};
const queryResponse={
  rows:[row],total:1,page:1,pages:1,page_size:25,stats,
  filter_options:{sites:[{id:siteId,name:'Objekt Nord'}],customers:[],employees:[{id:employeeId,name:'Prüferin'}],responsible_employees:[],locations:[],devices:[],nfc_devices:[],employee_categories:[],customer_categories:[],types:[],document_numbers:[]},
};

function defaultApi(path:string,_options?:RequestInit){
  if(String(path).startsWith('/dms/documents/query'))return Promise.resolve(queryResponse);
  if(String(path).startsWith('/dms/overview'))return Promise.resolve({approvals:[],stats,activities:[]});
  if(String(path).endsWith('/history'))return Promise.resolve([]);
  if(String(path)===`/sites/${siteId}/object-context`)return Promise.resolve({locations:[]});
  if(String(path).startsWith('/sites'))return Promise.resolve([{id:siteId,name:'Objekt Nord'}]);
  if(String(path).startsWith('/devices'))return Promise.resolve({rows:[]});
  if(String(path).startsWith('/nfc-devices'))return Promise.resolve({devices:[]});
  if(String(path).startsWith('/customers'))return Promise.resolve([]);
  if(String(path).startsWith('/employees'))return Promise.resolve([{id:employeeId,name:'Prüferin'}]);
  if(String(path)===`/dms/documents/${documentId}`)return Promise.resolve(row);
  return Promise.resolve(row);
}

function renderDms(){
  render(<MemoryRouter><Dms/></MemoryRouter>);
}

function fileWithSize(name:string,type:string,size:number){
  const file=new File(['x'],name,{type});
  Object.defineProperty(file,'size',{value:size,configurable:true});
  return file;
}

function stubFileReader(){
  const readAsDataURL=vi.fn();
  vi.stubGlobal('FileReader',class{
    result='data:application/pdf;base64,YQ==';
    onload:((event:unknown)=>void)|null=null;
    onerror:((event:unknown)=>void)|null=null;
    onabort:((event:unknown)=>void)|null=null;
    onprogress:((event:unknown)=>void)|null=null;
    readAsDataURL(){readAsDataURL();this.onload?.({} as unknown);}
    abort(){this.onabort?.({} as unknown);}
  });
  return readAsDataURL;
}

function stubBlobDownload(){
  const createObjectURL=vi.fn(()=>'blob:dms');
  const revokeObjectURL=vi.fn();
  const urlClass=URL;
  vi.stubGlobal('URL',class extends urlClass{
    static createObjectURL=createObjectURL;
    static revokeObjectURL=revokeObjectURL;
  });
  const clickedDownloads:string[]=[];
  const clickSpy=vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(function(this:HTMLAnchorElement){
    clickedDownloads.push(this.download);
  });
  return {clickedDownloads,createObjectURL,revokeObjectURL,clickSpy};
}

function stubFetch(contentDisposition:string|null){
  const fetchMock=vi.fn(async(_url:string,_init?:RequestInit)=>({
    ok:true,
    blob:async()=>new Blob(['pdf'],{type:'application/pdf'}),
    text:async()=>'Inhalt',
    json:async()=>({}),
    headers:{get:(name:string)=>name.toLowerCase()==='content-disposition'?contentDisposition:null},
  } as unknown as Response));
  vi.stubGlobal('fetch',fetchMock);
  return fetchMock;
}

async function openDetails(){
  await screen.findByRole('table',{name:'Gefilterte Dokumente'});
  fireEvent.click(within(screen.getByRole('table',{name:'Gefilterte Dokumente'})).getByRole('button',{name:'Details'}));
  return await screen.findByRole('dialog',{name:row.title});
}

function postCalls(path:string){
  return apiMock.mock.calls.filter(([requestPath,options])=>String(requestPath)===path&&String(options?.method??'GET').toUpperCase()==='POST');
}

beforeEach(()=>{
  cleanup();apiMock.mockReset();permissionMock.mockReset();userMock.mockReset();
  permissionMock.mockReturnValue(true);
  userMock.mockReturnValue({id:'pruefer-id',email:'pruefer@example.invalid',role:'admin',permissions:[]});
  apiMock.mockImplementation(defaultApi);
});
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});

describe('DMS-Upload-Härtung und Downloadnamen',()=>{
  it('lehnt Dateien über 50 MiB und unerlaubte MIME-Typen im Helper ab',async()=>{
    const module=await import('../src/pages/Dms') as unknown as Record<string,unknown>;
    const validate=module.validateDmsUploadFile as ((file:File)=>string|null)|undefined;
    expect(typeof validate).toBe('function');
    expect(validate!(new File(['x'],'konzept.pdf',{type:'application/pdf'}))).toBeNull();
    expect(validate!(fileWithSize('gross.pdf','application/pdf',52_428_801))).toMatch(/zu groß/i);
    expect(validate!(fileWithSize('genau.pdf','application/pdf',52_428_800))).toBeNull();
    expect(validate!(new File(['x'],'script.exe',{type:'application/x-msdownload'}))).toMatch(/nicht erlaubt/i);
  });

  it('liest den Downloadnamen aus Content-Disposition und bleibt ohne Header sauber',async()=>{
    const module=await import('../src/pages/Dms') as unknown as Record<string,unknown>;
    const filename=module.downloadNameFromContentDisposition as ((header:string|null,fallback:string,contentType?:string)=>string)|undefined;
    expect(typeof filename).toBe('function');
    expect(filename!('attachment; filename="Dokument-v2.pdf"','konzept.pdf','application/pdf')).toBe('Dokument-v2.pdf');
    expect(filename!(null,'konzept.pdf','application/pdf')).toBe('konzept.pdf');
    expect(filename!(null,'Sicherheitskonzept 2026','application/pdf')).toBe('Sicherheitskonzept 2026.pdf');
  });

  it('bietet beiden Datei-Inputs genau die serverseitig erlaubten Typen an',async()=>{
    renderDms();
    await screen.findByRole('table',{name:'Gefilterte Dokumente'});
    const expected='application/pdf,image/jpeg,image/png,image/webp,text/plain';
    const uploadInput=screen.getByLabelText('Datei') as HTMLInputElement;
    expect(uploadInput.getAttribute('accept')).toBe(expected);
    await openDetails();
    const inputs=Array.from(document.querySelectorAll('input[type="file"]')) as HTMLInputElement[];
    expect(inputs).toHaveLength(2);
    expect(inputs.every(input=>input.getAttribute('accept')===expected)).toBe(true);
  });

  it('meldet eine zu große Datei sofort und konvertiert oder sendet sie nicht',async()=>{
    const readAsDataURL=stubFileReader();
    renderDms();
    await screen.findByRole('table',{name:'Gefilterte Dokumente'});
    apiMock.mockClear();
    const file=fileWithSize('gross.pdf','application/pdf',52_428_801);
    await userEvent.upload(screen.getByLabelText('Datei'),file,{applyAccept:false});
    expect((await screen.findByRole('alert')).textContent).toMatch(/zu groß/i);
    fireEvent.submit(screen.getByRole('button',{name:'Hochladen und prüfen'}).closest('form')!);
    expect(readAsDataURL).not.toHaveBeenCalled();
    expect(postCalls('/dms/documents')).toHaveLength(0);
  });

  it('meldet einen unerlaubten Dateityp sofort und ruft die API nicht auf',async()=>{
    const readAsDataURL=stubFileReader();
    renderDms();
    await screen.findByRole('table',{name:'Gefilterte Dokumente'});
    apiMock.mockClear();
    const file=new File(['x'],'script.exe',{type:'application/x-msdownload'});
    await userEvent.upload(screen.getByLabelText('Datei'),file,{applyAccept:false});
    expect((await screen.findByRole('alert')).textContent).toMatch(/nicht erlaubt/i);
    fireEvent.submit(screen.getByRole('button',{name:'Hochladen und prüfen'}).closest('form')!);
    expect(readAsDataURL).not.toHaveBeenCalled();
    expect(postCalls('/dms/documents')).toHaveLength(0);
  });

  it('prüft auch den Fassungs-Upload vor der Base64-Konvertierung',async()=>{
    const readAsDataURL=stubFileReader();
    renderDms();
    const dialog=await openDetails();
    apiMock.mockClear();
    const file=fileWithSize('gross.pdf','application/pdf',52_428_801);
    await userEvent.upload(within(dialog).getByLabelText('Datei'),file,{applyAccept:false});
    expect((await screen.findByRole('alert')).textContent).toMatch(/zu groß/i);
    fireEvent.submit(within(dialog).getByRole('button',{name:'Fassung hochladen'}).closest('form')!);
    expect(readAsDataURL).not.toHaveBeenCalled();
    expect(postCalls(`/dms/documents/${documentId}/versions`)).toHaveLength(0);
  });

  it('lässt eine erlaubte Datei unverändert zu und sendet sie als Base64',async()=>{
    stubFileReader();
    renderDms();
    await screen.findByRole('table',{name:'Gefilterte Dokumente'});
    const uploadForm=screen.getByRole('button',{name:'Hochladen und prüfen'}).closest('form')!;
    fireEvent.change(within(uploadForm).getByLabelText('Titel'),{target:{value:'Neues Konzept'}});
    await userEvent.selectOptions(within(uploadForm).getByLabelText('Mitarbeiter'),employeeId);
    await userEvent.upload(screen.getByLabelText('Datei'),new File(['a'],'erlaubt.pdf',{type:'application/pdf'}));
    expect(screen.queryByRole('alert')).toBeNull();
    apiMock.mockClear();
    fireEvent.submit(screen.getByRole('button',{name:'Hochladen und prüfen'}).closest('form')!);
    await waitFor(()=>expect(postCalls('/dms/documents')).toHaveLength(1));
    const body=JSON.parse(String(postCalls('/dms/documents')[0]?.[1]?.body));
    expect(body).toMatchObject({content_type:'application/pdf',file_name:'erlaubt.pdf',content_base64:'YQ=='});
  });

  it('verwendet den Content-Disposition-Namen exakt für den Download-Link',async()=>{
    stubFetch('attachment; filename="Dokument-v2.pdf"');
    const {clickedDownloads}=stubBlobDownload();
    renderDms();
    const dialog=await openDetails();
    fireEvent.click(within(dialog).getByRole('button',{name:'Download'}));
    await waitFor(()=>expect(clickedDownloads).toHaveLength(1));
    expect(clickedDownloads[0]).toBe('Dokument-v2.pdf');
  });

  it('verwendet den Content-Disposition-Namen auch als Vorschautitel',async()=>{
    stubFetch('attachment; filename="Dokument-v2.pdf"');
    stubBlobDownload();
    renderDms();
    const dialog=await openDetails();
    fireEvent.click(within(dialog).getByRole('button',{name:'Vorschau'}));
    expect(await screen.findByRole('dialog',{name:'Vorschau: Dokument-v2.pdf'})).toBeTruthy();
  });

  it('fällt ohne Content-Disposition auf den Originaldateinamen ohne Versionssuffix zurück',async()=>{
    stubFetch(null);
    const {clickedDownloads}=stubBlobDownload();
    renderDms();
    const dialog=await openDetails();
    fireEvent.click(within(dialog).getByRole('button',{name:'Download'}));
    await waitFor(()=>expect(clickedDownloads).toHaveLength(1));
    expect(clickedDownloads[0]).toBe('konzept.pdf');
  });
});

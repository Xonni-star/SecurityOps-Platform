/** @vitest-environment jsdom */
import {beforeEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {MemoryRouter} from 'react-router-dom';

const apiMock=vi.hoisted(()=>vi.fn());
const pagedMock=vi.hoisted(()=>vi.fn());
const requestedPaths=vi.hoisted(()=>vi.fn());
const permissionMock=vi.hoisted(()=>vi.fn((_code:string)=>true));
vi.mock('../src/lib/api',()=>({
  api:(path:string,options?:RequestInit)=>{requestedPaths(path);return apiMock(path,options);},
  apiPaged:(path:string)=>{requestedPaths(path);return pagedMock(path);},
  hasPermission:(code:string)=>permissionMock(code),
}));
import {Watchbook} from '../src/pages/Watchbook';

const categories=[{id:'cat-1',code:'patrol',name:'Kontrollgang'},{id:'cat-2',code:'incident',name:'Sicherheitsvorfall'}];
const priorities=[{id:'pri-1',code:'low',name:'Niedrig',rank:4,color:'#16a34a'},{id:'pri-2',code:'critical',name:'Kritisch',rank:1,color:'#dc2626'}];
const sites=[{id:'site-1',name:'Objekt Nord'},{id:'site-2',name:'Objekt Süd'}];
const entry={
  id:'entry-1',revision_id:'rev-1',revision_no:1,content:'Tor geprüft\n\nKeine Besonderheiten',status:'open',
  category_id:'cat-1',category_code:'patrol',category_name:'Kontrollgang',
  priority_id:'pri-1',priority_code:'low',priority_name:'Niedrig',priority_rank:4,
  site_id:'site-1',site_name:'Objekt Nord',author_email:'guard@example.test',
  created_at:'2026-11-29T08:15:00Z',correction_reason:null,corrected_at:null,revision_hash:'abc',
};
const summary={
  total_entries:1,entries_today:1,entries_week:1,open_entries:1,critical_entries:0,high_entries:0,
  corrected_entries:0,entries_without_hash:0,last_change:'2026-11-29T08:15:00Z',
  open_actions:null,pending_handovers:null,integrity_last_check:null,
};
const integrity={valid:true,checked_entries:1,checked_revisions:1,invalid:[]};
const renderPage=(path='/watchbook')=>render(<MemoryRouter initialEntries={[path]}><Watchbook/></MemoryRouter>);

beforeEach(()=>{
  cleanup();apiMock.mockReset();pagedMock.mockReset();requestedPaths.mockReset();permissionMock.mockReset();permissionMock.mockReturnValue(true);
  apiMock.mockImplementation(async(path:string,options?:RequestInit)=>{
    if(options?.method==='POST'&&path==='/watchbook/entries')return {};
    if(options?.method==='POST'&&String(path).endsWith('/corrections'))return {};
    if(path==='/watchbook/categories')return categories;
    if(path==='/watchbook/priorities')return priorities;
    if(path==='/sites')return sites;
    if(path==='/watchbook/summary')return summary;
    if(path==='/watchbook/integrity')return integrity;
    if(String(path).endsWith('/history'))return [{...entry,priority_code:'low',correction_of_revision_id:null}];
    if(String(path).endsWith('/integrity'))return {valid:true,checked_revisions:1,first_failure:null};
    return [];
  });
  pagedMock.mockResolvedValue({data:[entry],total:1,pages:1});
});

describe('professionelles Wachbuch',()=>{
  it('zeigt echte Kennzahlen, Objektbezug und serverseitig gefilterte Einträge',async()=>{
    renderPage('/watchbook?site=site-1');
    expect(await screen.findByText(/Tor geprüft/)).toBeTruthy();
    expect(screen.getByText(/Keine Besonderheiten/)).toBeTruthy();
    expect(screen.getAllByText('Objekt Nord').some(element=>element.tagName==='TD')).toBe(true);
    expect(screen.getByText('Integrität erfolgreich geprüft')).toBeTruthy();
    expect(screen.queryByText('Historisch ohne Hash')).toBeNull();
    expect(requestedPaths).toHaveBeenCalledWith('/watchbook/summary');
    expect(pagedMock.mock.calls[0][0]).toContain('site_id=site-1');
    const pdfHref=screen.getByText('Tagesbericht als PDF').getAttribute('href')??'';
    expect(pdfHref).toContain('site_id=site-1');
    expect(pdfHref).toContain('report=day');
    expect(pdfHref).not.toContain('pageSize=');
    fireEvent.change(screen.getByLabelText('Status'),{target:{value:'closed'}});
    await waitFor(()=>expect(pagedMock.mock.calls[pagedMock.mock.calls.length-1]?.[0]).toContain('status=closed'));
  });

  it('erfasst Betreff, Beschreibung und freigegebenes Objekt mit serverseitigem Kontext',async()=>{
    renderPage();
    await screen.findByText(/Tor geprüft/);
    fireEvent.change(screen.getByLabelText('Betreff'),{target:{value:'Tor defekt'}});
    fireEvent.change(screen.getByLabelText('Ausführliche Beschreibung'),{target:{value:'Scharnier gebrochen, Objekt absichern.'}});
    fireEvent.click(screen.getByRole('button',{name:'Eintrag revisionssicher speichern'}));
    await waitFor(()=>{
      const call=apiMock.mock.calls.find(([path,options])=>path==='/watchbook/entries'&&options?.method==='POST');
      expect(call).toBeTruthy();
      const body=JSON.parse(String(call?.[1]?.body));
      expect(body).toMatchObject({category_id:'cat-1',priority_code:'low',subject:'Tor defekt'});
      expect(body.content).toBe('Scharnier gebrochen, Objekt absichern.');
      expect(body.client_entry_id).toBeTruthy();
    });
    expect(await screen.findByText('Der Eintrag wurde revisionssicher gespeichert.')).toBeTruthy();
  });

  it('speichert Korrekturen nur mit Begründung als neue Revision',async()=>{
    renderPage();
    await screen.findByRole('button',{name:'Korrigieren'});
    fireEvent.click(screen.getByRole('button',{name:'Korrigieren'}));
    const dialog=await screen.findByRole('dialog',{name:'Wachbucheintrag korrigieren'});
    const confirm=screen.getByRole('button',{name:'Korrektur speichern'});
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Begründung der Korrektur'),{target:{value:'Tippfehler korrigiert'}});
    expect((confirm as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(confirm);
    await waitFor(()=>{
      const call=apiMock.mock.calls.find(([path,options])=>String(path).endsWith('/corrections')&&options?.method==='POST');
      expect(call).toBeTruthy();
      expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({reason:'Tippfehler korrigiert',status:'open',content:'Tor geprüft\n\nKeine Besonderheiten'});
    });
    expect(dialog).toBeTruthy();
  });

  it('zeigt Revisionshistorie und Eintragsprüfung ohne Hash-Schlüssel',async()=>{
    renderPage();
    await screen.findByRole('button',{name:'Historie'});
    fireEvent.click(screen.getByRole('button',{name:'Historie'}));
    expect(await screen.findByText(/Revision 1/)).toBeTruthy();
    expect(screen.getByText('Originaleintrag')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Dialog schließen'}));
    fireEvent.click(screen.getByRole('button',{name:'Prüfen'}));
    expect(await screen.findByText('Geprüft – keine Abweichung')).toBeTruthy();
    expect(screen.getByText('Nie im Frontend verfügbar')).toBeTruthy();
    expect(screen.queryByText(/abc/)).toBeNull();
  });

  it('verknüpft Maßnahmen, Dokumente und Übergaben aus dem Eintragsdialog',async()=>{
    renderPage();
    await screen.findByRole('button',{name:'Details'});
    fireEvent.click(screen.getByRole('button',{name:'Details'}));
    expect(await screen.findByText('Maßnahmen')).toBeTruthy();
    expect(screen.getByText('Anhänge aus dem DMS')).toBeTruthy();
    expect(screen.getByText('Schichtübergaben')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Titel'),{target:{value:'Tor sichern'}});
    fireEvent.click(screen.getByRole('button',{name:'Maßnahme anlegen'}));
    await waitFor(()=>{
      const call=apiMock.mock.calls.find(([path,options])=>path==='/watchbook/measures'&&options?.method==='POST');
      expect(call).toBeTruthy();
      expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({entry_id:'entry-1',title:'Tor sichern',status:'open'});
    });
  });
});

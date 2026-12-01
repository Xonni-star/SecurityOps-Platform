/** @vitest-environment jsdom */
import {beforeEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {MemoryRouter} from 'react-router-dom';

const apiMock=vi.hoisted(()=>vi.fn());
const pagedMock=vi.hoisted(()=>vi.fn());
const requestedPaths=vi.hoisted(()=>vi.fn());
const permissionMock=vi.hoisted(()=>vi.fn((_code:string)=>true));
const storedUserMock=vi.hoisted(()=>vi.fn(()=>({email:'guard@example.test',role:'employee',permissions:[]})));
const ApiErrorMock=vi.hoisted(()=>class ApiError extends Error{
  constructor(message:string,public status:number,public fields:Record<string,string>={},public reasonCode?:string,public details?:unknown){super(message);this.name='ApiError';}
});
vi.mock('../src/lib/api',()=>({
  ApiError:ApiErrorMock,
  api:(path:string,options?:RequestInit)=>{requestedPaths(path);return apiMock(path,options);},
  apiPaged:(path:string)=>{requestedPaths(path);return pagedMock(path);},
  hasPermission:(code:string)=>permissionMock(code),
  storedUser:()=>storedUserMock(),
}));
import {Watchbook} from '../src/pages/Watchbook';

const categories=[{id:'cat-1',code:'patrol',name:'Kontrollgang'},{id:'cat-2',code:'incident',name:'Sicherheitsvorfall'}];
const priorities=[{id:'pri-1',code:'low',name:'Niedrig',rank:4,color:'#16a34a'},{id:'pri-2',code:'critical',name:'Kritisch',rank:1,color:'#dc2626'}];
const sites=[{id:'site-1',name:'Objekt Nord'},{id:'site-2',name:'Objekt Süd'}];
const users=[{id:'guard-1',email:'guard@example.test'},{id:'chief-1',email:'chief@example.test'}];
const entry={
  id:'entry-1',revision_id:'rev-1',revision_no:1,content:'Tor geprüft\n\nKeine Besonderheiten',status:'open',
  category_id:'cat-1',category_code:'patrol',category_name:'Kontrollgang',
  priority_id:'pri-1',priority_code:'low',priority_name:'Niedrig',priority_rank:4,
  site_id:'site-1',site_name:'Objekt Nord',author_email:'guard@example.test',
  created_at:'2026-11-29T08:15:00Z',correction_reason:null,corrected_at:null,hash_present:true,
};
const measures=[{id:'measure-1',title:'Tor sichern',description:'Scharnier prüfen',status:'open',priority:'high',due_at:null,assignee_email:'guard@example.test',site_name:'Objekt Nord',created_at:'2026-11-29T08:20:00Z'}];
const measureHistory=[{id:'hist-1',measure_id:'measure-1',event_type:'created',from_status:null,to_status:'open',comment:'Aus Wachbucheintrag erstellt',actor_user_id:'guard-1',created_at:'2026-11-29T08:20:00Z'}];
const summary={
  total_entries:1,entries_today:1,entries_week:1,open_entries:1,closed_entries:0,critical_entries:0,high_entries:0,
  unprocessed_entries:1,corrected_entries:0,entries_without_hash:0,last_change:'2026-11-29T08:15:00Z',
  open_actions:null,pending_handovers:null,integrity_last_check:null,
};
const integrity={
  valid:true,hashChainValid:true,authenticated:true,hmacAvailable:true,checked_entries:1,checked_revisions:1,
  invalid:[],issues:[],status_counts:{valid:2,invalid:0,unverifiable:0,missing_hash:0,hmac_unavailable:0},scope:'tenant',
};
const task={
  id:'task-1',title:'Tor schließen',description:'Scharnier prüfen',status:'open',priority:'high',
  due_at:'2026-12-01T10:00:00.000Z',assigned_user_id:'guard-1',assignee_email:'guard@example.test',
  site_name:'Objekt Nord',entry_id:'entry-1',entry_subject:'Tor geprüft',escalation_level:0,
  reminder_count:0,exception_reason:null,completed_at:null,
};
const taskHistory=[{id:'task-hist-1',measure_id:'task-1',event_type:'created',from_status:null,to_status:'open',comment:'E2E Maßnahme aus Wachbucheintrag',actor_user_id:'guard-1',created_at:'2026-11-29T08:20:00Z'}];
const incident={
  id:'incident-1',incident_number:'INC-2026-0001',description:'Einbruchsversuch am Tor',status:'initiated',
  priority_code:'high',priority_name:'Hoch',incident_type_name:'Einbruch',site_id:'site-1',site_name:'Objekt Nord',
  due_at:'2026-12-02T10:00:00.000Z',escalation_level:0,created_at:'2026-11-29T09:00:00Z',
};
const incidentOptions={types:[{id:'type-1',code:'intrusion',name:'Einbruch'}],priorities:[{id:'pri-1',code:'high',name:'Hoch',rank:2}]};
const handover={
  id:'link-1',entry_id:'entry-1',handover_id:'handover-1',handover_status:'open',title:'Nachtschicht 29.11.',
  site_name:'Objekt Nord',section_count:2,open_questions:1,exceptions:0,created_at:'2026-11-29T22:00:00Z',
};
const handoverSections=[
  {id:'section-1',section_code:'situation',revision_no:2,state:'draft',question:null,answer:null,exception_reason:null,confirmed_at:null,content:{text:'Lage ruhig'},created_at:'2026-11-29T22:05:00Z'},
  {id:'section-2',section_code:'measures',revision_no:1,state:'confirmed',question:null,answer:null,exception_reason:null,confirmed_at:'2026-11-29T22:10:00Z',content:{text:'Tor kontrolliert'},created_at:'2026-11-29T22:10:00Z'},
];
// Die Reihenfolge entspricht der serverseitigen Timestamp-Sortierung über Mitternacht.
const dueItems=[
  {type:'measure',id:'task-1',title:'E2E Frist Maßnahme 23:00 UTC',due_at:'2026-11-29T23:00:00.000Z',status:'open',escalation_level:1,entry_id:'entry-1',site_name:'Objekt Nord',assignee_email:'guard@example.test',exception_reason:null},
  {type:'incident',id:'incident-1',title:'E2E Frist Vorfall 00:00 UTC',due_at:'2026-11-30T00:00:00.000Z',status:'initiated',escalation_level:0,entry_id:null,site_name:'Objekt Nord',assignee_email:null,exception_reason:null},
];
const report={
  entries:{total:137,open_entries:12,critical_entries:3,corrected_entries:4},
  tasks:{total:29,open:9,overdue:5,escalated:2,exceptions:1},
  incidents:{total:7,open:4,escalated:1},
  handovers:{total:11,open:6,open_questions:2,exceptions:1},
  by_site:[{site_name:'Objekt Nord',entries:91},{site_name:'Objekt Süd',entries:46}],
};
const intelligencePeriod={from:'2026-11-01',to:'2026-11-30',previousFrom:'2026-10-02',previousTo:'2026-10-31',previousAvailable:true};
const intelligenceAccess={
  generated_at:'2026-11-30T10:00:00Z',
  actions:{read:true,'incident:read':true,'task:read':true,'handover:read':true,integrity:true},
  sections:{management_dashboard:true,security_situation:true,incident_analysis:true,action_controlling:true,
    object_comparison:true,team_overview:true,handover_analysis:true,deadlines_escalations:true,
    integrity_monitoring:true,reports_exports:true},
  can_write_reports:true,can_read_reports:true,
};
const metric=(current:number,previous:number|null,trend:'positive'|'negative'|'neutral'='neutral')=>({
  current,previous,delta:previous===null?null:current-previous,
  percent:previous?((current-previous)/previous)*100:null,direction:'up',trend,available:previous!==null,
});
const intelligenceOverview={
  generated_at:'2026-11-30T10:00:00Z',period:intelligencePeriod,scope:'tenant',
  sources:{entries:true,incidents:false,measures:true,handovers:true,integrity:false,complete:false,stale:false,last_data_at:null},
  kpis:{
    entries:metric(12,9),incidents:metric(2,4,'positive'),critical_incidents:metric(1,0),
    open_measures:metric(9,7,'negative'),overdue_measures:metric(1,0,'negative'),
    completed_measures:metric(3,2,'positive'),open_handovers:metric(4,null),
    pending_handover_confirmations:metric(2,null),escalated_items:metric(1,0,'negative'),
  },
  entries:{total:12,open:5,closed:7,critical:1,corrected:2},
  incidents:{total:2,open:1,closed:1,critical:1,escalated:0,overdue:0},
  measures:{total:9,open:4,done:3,overdue:1,escalated:1},
  handovers:{total:4,open:2,confirmed:2,open_questions:1,exceptions:0},
  integrity:{valid:true,available:true,scope:'tenant',checked_entries:12,invalid_count:0,last_check_at:'2026-11-30T09:00:00Z'},
  security:{status:'Datenlage unvollständig',reasons:['Vorfallsdaten nicht freigegeben'],complete:false,thresholds:{critical_incidents:1,overdue_measures:0}},
  drilldown:{entries:'entries',incidents:'incidents'},
};
const intelligenceAnomalies={
  generated_at:'2026-11-30T10:00:00Z',period:intelligencePeriod,scope:'tenant',
  items:[{title:'Wiederholte Vorfälle am Nordtor',area:'incidents',basis:'7 Tage',rule:'Häufung',severity:'critical',recommended_check:'Einsatzprotokolle prüfen'}],
};
const intelligenceAnalysis={
  generated_at:'2026-11-30T10:00:00Z',period:intelligencePeriod,scope:'tenant',
  stats:{total:12,open:5},
  trends:[{bucket:'2026-11-01',count:3}],
  categories:[{label:'Sicherheitsvorfall',count:2}],
  recurring:[{label:'Sicherheitsvorfall',site:'Objekt Nord',count:2,hint:'Prüfauftrag'}],
  by_site:[{label:'Objekt Nord',site_name:'Objekt Nord',total:12,open:5,overdue:1,done:3,confirmed:2,unconfirmed:1,
    entries:12,incidents:2,critical_incidents:1,open_measures:5,overdue_measures:1,handovers:2,shifts:8,incidents_per_100_shifts:25}],
  by_assignee:[{label:'guard@example.test',assigned:5,open:2,overdue:1,done:1,avg_hours:3.5}],
  items:[{label:'guard@example.test',type:'task',title:'Fristüberschreitung',status:'overdue',due_at:'2026-11-29T10:00:00Z',
    escalation_level:1,site_name:'Objekt Nord',assignee_email:'guard@example.test',assigned:5,open:2,overdue:1,done:1}],
  totals:{overdue:1,escalated:1},
  note:'Durchlaufzeiten aus echten Maßnahmen',distinction:'Nicht bestätigt ist nicht gleich nicht durchgeführt.',
};
const intelligenceTemplates=[{id:'template-1',name:'Standard-Management',report_type:'management',sections:['summary','kpis'],
  filters:{preset:'30d'},options:{},created_at:'2026-11-01T10:00:00Z'}];
const intelligenceReports=[{id:'report-1',template_id:'template-1',report_type:'management',title:'E2E Bericht',
  status:'ready',file_name:'watchbook-management-2026-11-30.pdf',created_at:'2026-11-30T10:00:00Z'}];
const renderPage=(path='/watchbook')=>render(<MemoryRouter initialEntries={[path]}><Watchbook/></MemoryRouter>);
const setPermissions=(...allowed:string[])=>permissionMock.mockImplementation(code=>allowed.includes(code));
// Ein reiner watchbook:read-Nutzer erhält nur die vom Backend freigegebenen
// Bereiche; alle übrigen Area-Tabs bleiben deaktiviert.
const restrictedIntelligenceAccess={
  ...intelligenceAccess,
  actions:{read:true,'incident:read':false,'task:read':false,'handover:read':false,integrity:false},
  sections:{
    management_dashboard:true,security_situation:false,incident_analysis:false,action_controlling:false,
    object_comparison:true,team_overview:false,handover_analysis:false,deadlines_escalations:false,
    integrity_monitoring:false,reports_exports:false,
  },
  can_write_reports:false,can_read_reports:false,
};
const mockIntelligenceAccess=(value:typeof intelligenceAccess)=>{
  const base=apiMock.getMockImplementation() as (path:string,options?:RequestInit)=>Promise<unknown>;
  apiMock.mockImplementation((path:string,options?:RequestInit)=>path==='/watchbook/intelligence/access'
    ?Promise.resolve(value)
    :base(path,options));
};

beforeEach(()=>{
  cleanup();sessionStorage.clear();apiMock.mockReset();pagedMock.mockReset();requestedPaths.mockReset();permissionMock.mockReset();storedUserMock.mockReset();
  permissionMock.mockReturnValue(true);storedUserMock.mockReturnValue({email:'guard@example.test',role:'employee',permissions:[]});
  apiMock.mockImplementation(async(path:string,options?:RequestInit)=>{
    if(options?.method==='POST'&&path==='/watchbook/entries')return {};
    if(options?.method==='POST'&&String(path).endsWith('/corrections'))return {};
    if(options?.method==='POST'&&path==='/watchbook/intelligence/templates')return {id:'template-2'};
    if(options?.method==='POST'&&path==='/watchbook/intelligence/reports')return {id:'report-2'};
    if(path==='/watchbook/intelligence/access')return intelligenceAccess;
    if(String(path).startsWith('/watchbook/intelligence/overview?'))return intelligenceOverview;
    if(String(path).startsWith('/watchbook/intelligence/anomalies?'))return intelligenceAnomalies;
    if(path==='/watchbook/intelligence/templates')return {items:intelligenceTemplates};
    if(path==='/watchbook/intelligence/reports')return {items:intelligenceReports};
    if(String(path).startsWith('/watchbook/intelligence/'))return intelligenceAnalysis;
    if(path==='/watchbook/categories')return categories;
    if(path==='/watchbook/priorities')return priorities;
    if(path==='/sites')return sites;
    if(path==='/watchbook/users')return users;
    if(path==='/watchbook/summary')return summary;
    if(path==='/watchbook/integrity')return integrity;
    if(path===`/watchbook/entries/${entry.id}`)return entry;
    if(String(path).startsWith('/watchbook/measures?entry_id='))return measures;
    if(String(path).endsWith('/history')&&String(path).includes('/watchbook/measures/'))return measureHistory;
    if(String(path).endsWith('/history')&&String(path).includes('/watchbook/tasks/'))return taskHistory;
    if(String(path).endsWith('/history'))return [{...entry,priority_code:'low',correction_of_revision_id:null}];
    if(String(path).startsWith('/watchbook/due'))return {items:dueItems};
    if(path==='/watchbook/reports')return report;
    if(path==='/watchbook/incident-options')return incidentOptions;
    if(path===`/watchbook/handovers/${handover.handover_id}/sections`)return handoverSections;
    if(path==='/handover-protocols')return [{id:handover.handover_id,title:handover.title,status:'open'}];
    if(String(path).endsWith('/integrity'))return {
      valid:true,checked_revisions:1,first_failure:null,
      status_counts:{valid:1,invalid:0,unverifiable:0,missing_hash:0,hmac_unavailable:0},hmac_available:true,authenticated:true,
    };
    return [];
  });
  pagedMock.mockImplementation((path:string)=>{
    if(String(path).startsWith('/watchbook/tasks?'))return Promise.resolve({data:[task],total:1,pages:1});
    if(String(path).startsWith('/watchbook/incidents?'))return Promise.resolve({data:[incident],total:1,pages:1});
    if(String(path).startsWith('/watchbook/handovers?'))return Promise.resolve({data:[handover],total:1,pages:1});
    return Promise.resolve({data:[entry],total:1,pages:1});
  });
});

describe('professionelles Wachbuch',()=>{
  it('zeigt echte Kennzahlen, Objektbezug und serverseitig gefilterte Einträge',async()=>{
    renderPage('/watchbook?site=site-1');
    expect(await screen.findByText(/Tor geprüft/)).toBeTruthy();
    expect(screen.getByText(/Keine Besonderheiten/)).toBeTruthy();
    expect(screen.getAllByText('Objekt Nord').some(element=>element.tagName==='TD')).toBe(true);
    expect(screen.getByText('Integrität erfolgreich geprüft')).toBeTruthy();
    expect(screen.queryByText('Historisch ohne Prüfdaten')).toBeNull();
    expect(screen.getByText(/Angemeldet: guard@example.test/)).toBeTruthy();
    expect(requestedPaths).toHaveBeenCalledWith('/watchbook/summary');
    expect(pagedMock.mock.calls[0][0]).toContain('site_id=site-1');
    const pdfHref=screen.getByText('Tagesbericht als PDF').getAttribute('href')??'';
    expect(pdfHref).toContain('site_id=site-1');
    expect(pdfHref).toContain('report=day');
    expect(pdfHref).not.toContain('pageSize=');
    fireEvent.change(screen.getByLabelText('Status'),{target:{value:'closed'}});
    await waitFor(()=>expect(pagedMock.mock.calls[pagedMock.mock.calls.length-1]?.[0]).toContain('status=closed'));
  });

  it('bietet Tabelle und chronologische Ereignisansicht mit erhaltener Auswahl',async()=>{
    renderPage();
    await screen.findByRole('table');
    fireEvent.click(screen.getByRole('tab',{name:'Ereignisverlauf'}));
    expect((await screen.findByRole('tab',{name:'Ereignisverlauf'})).getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByText('29.11.2026')).toBeTruthy();
    expect(pagedMock.mock.calls[pagedMock.mock.calls.length-1]?.[0]).toContain('sort=date');
    fireEvent.click(screen.getByRole('tab',{name:'Tabelle'}));
    expect(await screen.findByRole('table')).toBeTruthy();
  });

  it('setzt Klickfilter auf echte Kennzahlen und zeigt aktive Filter',async()=>{
    renderPage();
    await screen.findByText(/Tor geprüft/);
    fireEvent.click(screen.getByRole('button',{name:/Einträge heute/}));
    await waitFor(()=>expect(pagedMock.mock.calls[pagedMock.mock.calls.length-1]?.[0]).toContain('from=2026-'));
    expect(pagedMock.mock.calls[pagedMock.mock.calls.length-1]?.[0]).toContain('to=2026-');
    fireEvent.click(screen.getByRole('button',{name:/Noch nicht bearbeitete Ereignisse/}));
    await waitFor(()=>{
      const query=pagedMock.mock.calls[pagedMock.mock.calls.length-1]?.[0]??'';
      expect(query).toContain('status=open');
      expect(query).toContain('corrected=false');
    });
    expect(screen.getByRole('button',{name:'Filter entfernen: Status: Offen'})).toBeTruthy();
    expect(screen.getByRole('button',{name:'Filter entfernen: Nur nicht korrigierte Einträge'})).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Filter entfernen: Nur nicht korrigierte Einträge'}));
    await waitFor(()=>expect(pagedMock.mock.calls[pagedMock.mock.calls.length-1]?.[0]).not.toContain('corrected='));
  });

  it('kombiniert Mitarbeiter-, Korrektur-, Sortier- und Seitengrößenfilter',async()=>{
    renderPage();
    await screen.findByText(/Tor geprüft/);
    fireEvent.change(screen.getByLabelText('Mitarbeiter'),{target:{value:'guard-1'}});
    fireEvent.click(screen.getByLabelText('Nur korrigierte Einträge'));
    fireEvent.change(screen.getByLabelText('Sortierung'),{target:{value:'updated'}});
    fireEvent.change(screen.getByLabelText('Seitengröße'),{target:{value:'100'}});
    await waitFor(()=>{
      const query=pagedMock.mock.calls[pagedMock.mock.calls.length-1]?.[0]??'';
      expect(query).toContain('created_by=guard-1');
      expect(query).toContain('corrected=true');
      expect(query).toContain('sort=updated');
      expect(query).toContain('pageSize=100');
    });
  });

  it('bietet serverseitige Seitennavigation mit Seitennummern',async()=>{
    pagedMock.mockResolvedValue({data:[entry],total:100,pages:4});
    renderPage();
    await screen.findAllByText(/100 Einträge/);
    fireEvent.click(screen.getByRole('button',{name:'Seite 2'}));
    await waitFor(()=>expect(pagedMock.mock.calls[pagedMock.mock.calls.length-1]?.[0]).toContain('page=2'));
  });

  it('öffnet einen Eintrag direkt über den ?entry-Deep-Link',async()=>{
    renderPage('/watchbook?entry=entry-1');
    expect(await screen.findByRole('dialog',{name:'Eintragsdetails'})).toBeTruthy();
    expect(requestedPaths).toHaveBeenCalledWith('/watchbook/entries/entry-1');
    expect(screen.getByText('Änderungen und Revisionen')).toBeTruthy();
  });

  it('erfasst Betreff, Beschreibung und freigegebenes Objekt mit serverseitigem Kontext',async()=>{
    renderPage();
    await screen.findByText(/Tor geprüft/);
    fireEvent.change(screen.getByLabelText('Betreff'),{target:{value:'Tor defekt'}});
    fireEvent.change(screen.getByLabelText('Ausführliche Beschreibung'),{target:{value:'Scharnier gebrochen, Objekt absichern.'}});
    fireEvent.click(screen.getByRole('button',{name:'Eintrag speichern'}));
    await waitFor(()=>{
      const call=apiMock.mock.calls.find(([path,options])=>path==='/watchbook/entries'&&options?.method==='POST');
      expect(call).toBeTruthy();
      const body=JSON.parse(String(call?.[1]?.body));
      expect(body).toMatchObject({category_id:'cat-1',priority_code:'low',subject:'Tor defekt'});
      expect(body.content).toBe('Scharnier gebrochen, Objekt absichern.');
      expect(body.client_entry_id).toBeTruthy();
    });
    expect(await screen.findByText(/Der Eintrag wurde gespeichert und in der Historie nachvollziehbar erfasst/)).toBeTruthy();
  });

  it('behält Eingaben bei Feldfehlern und verhindert Doppelübermittlung',async()=>{
    renderPage();
    await screen.findByText(/Tor geprüft/);
    fireEvent.click(screen.getByRole('button',{name:'Eintrag speichern'}));
    expect(await screen.findByText(/Bitte einen Betreff angeben/)).toBeTruthy();
    expect(apiMock.mock.calls.some(([path,options])=>path==='/watchbook/entries'&&options?.method==='POST')).toBe(false);
    fireEvent.change(screen.getByLabelText('Betreff'),{target:{value:'Tor defekt'}});
    fireEvent.change(screen.getByLabelText('Ausführliche Beschreibung'),{target:{value:'Scharnier gebrochen.'}});
    fireEvent.click(screen.getByRole('button',{name:'Eintrag speichern'}));
    expect(screen.getByLabelText('Betreff')).toBeTruthy();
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
      expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({
        reason:'Tippfehler korrigiert',status:'open',content:'Tor geprüft\n\nKeine Besonderheiten',expected_revision_no:1,
      });
    });
    expect(await screen.findByText(/Korrektur als Revision 2 vom/)).toBeTruthy();
    expect(dialog).toBeTruthy();
  });

  it('erlaubt Korrekturen an geschlossenen Einträgen ohne Wiedereröffnung',async()=>{
    const closed={...entry,status:'closed' as const,revision_no:4};
    pagedMock.mockResolvedValue({data:[closed],total:1,pages:1});
    renderPage();
    await screen.findByRole('button',{name:'Korrigieren'});
    fireEvent.click(screen.getByRole('button',{name:'Korrigieren'}));
    const status=screen.getByLabelText('Status der Korrektur') as HTMLSelectElement;
    expect(status.disabled).toBe(true);
    expect(status.value).toBe('closed');
    fireEvent.change(screen.getByLabelText('Begründung der Korrektur'),{target:{value:'Ergänzung'}});
    fireEvent.click(screen.getByRole('button',{name:'Korrektur speichern'}));
    await waitFor(()=>{
      const call=apiMock.mock.calls.find(([path,options])=>String(path).endsWith('/corrections')&&options?.method==='POST');
      expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({status:'closed',expected_revision_no:4});
    });
  });

  it('zeigt Revisionshistorie mit Vorher-/Nachher-Inhalt und Eintragsprüfung ohne Hash-Schlüssel',async()=>{
    renderPage();
    await screen.findByRole('button',{name:'Historie'});
    fireEvent.click(screen.getByRole('button',{name:'Historie'}));
    expect(await screen.findByText(/Revision 1/)).toBeTruthy();
    expect(screen.getByText('Originaleintrag')).toBeTruthy();
    expect(screen.getByText('Vorher')).toBeTruthy();
    expect(screen.getByText('Nach dieser Revision')).toBeTruthy();
    expect(screen.getByText(/Hashwerte werden nicht angezeigt/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Dialog schließen'}));
    fireEvent.click(screen.getByRole('button',{name:'Prüfen'}));
    expect(await screen.findByText('Geprüft – keine Abweichung')).toBeTruthy();
    expect(screen.getByText('Nie im Frontend verfügbar')).toBeTruthy();
    expect(screen.queryByText(/abc/)).toBeNull();
  });

  it('verknüpft Maßnahmen inklusive Historie, Dokumente und Übergaben aus dem Eintragsdialog',async()=>{
    renderPage();
    await screen.findByRole('button',{name:'Details'});
    fireEvent.click(screen.getByRole('button',{name:'Details'}));
    expect(await screen.findByText('Maßnahmen')).toBeTruthy();
    expect(screen.getByText('Anhänge aus dem DMS')).toBeTruthy();
    // Der Begriff steht inzwischen auch als Navigationsbutton; geprüft ist die Detailüberschrift.
    expect(screen.getAllByText('Schichtübergaben').some(element=>element.tagName==='H4'&&element.closest('.watchbook-drawer')!==null)).toBe(true);
    fireEvent.click(screen.getByRole('button',{name:'Maßnahmenhistorie für Tor sichern'}));
    expect(await screen.findByText(/Aus Wachbucheintrag erstellt/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Titel'),{target:{value:'Tor sichern 2'}});
    fireEvent.click(screen.getByRole('button',{name:'Maßnahme anlegen'}));
    await waitFor(()=>{
      const call=apiMock.mock.calls.find(([path,options])=>path==='/watchbook/measures'&&options?.method==='POST');
      expect(call).toBeTruthy();
      expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({entry_id:'entry-1',title:'Tor sichern 2',status:'open'});
    });
  });

  it('ruft nicht freigegebene Verknüpfungsdaten nicht ab',async()=>{
    permissionMock.mockImplementation(code=>code!=='watchbook:attach:read'&&code!=='watchbook:link:read');
    renderPage();
    await screen.findByRole('button',{name:'Details'});
    fireEvent.click(screen.getByRole('button',{name:'Details'}));
    await screen.findByText(/Dokumentverknüpfungen sind für Ihre Rolle nicht freigegeben/);
    expect(screen.getByText(/Schichtübergaben sind für Ihre Rolle nicht freigegeben/)).toBeTruthy();
    expect(requestedPaths).not.toHaveBeenCalledWith(`/watchbook/entries/${entry.id}/documents`);
    expect(requestedPaths).not.toHaveBeenCalledWith(`/watchbook/entries/${entry.id}/handover-links`);
  });

  it('legt Kategorien und Prioritäten nur mit Verwaltungsberechtigung an',async()=>{
    renderPage();
    await screen.findByText(/Tor geprüft/);
    fireEvent.click(screen.getByText('Kategorien und Prioritäten verwalten'));
    fireEvent.change(screen.getByLabelText('Neue Kategorie'),{target:{value:'maintenance'}});
    fireEvent.change(screen.getByLabelText('Name der Kategorie'),{target:{value:'Wartung'}});
    fireEvent.click(screen.getByRole('button',{name:'Kategorie anlegen'}));
    await waitFor(()=>{
      const call=apiMock.mock.calls.find(([path,options])=>path==='/watchbook/categories'&&options?.method==='POST');
      expect(JSON.parse(String(call?.[1]?.body))).toEqual({code:'maintenance',name:'Wartung'});
    });
  });

  it('bietet alle vorgesehenen Exportvarianten',async()=>{
    renderPage();
    await screen.findByText(/Tor geprüft/);
    for(const label of ['Wochenbericht (CSV)','Monatsbericht (PDF)','Schichtbericht (PDF)','Offene Einträge (PDF)','Historie (CSV)']){
      expect(screen.getByText(label).getAttribute('href')).toContain('report=');
    }
    expect(screen.queryByText('Objektbericht (CSV)')).toBeNull();
    fireEvent.change(screen.getByLabelText('Objektfilter'),{target:{value:'site-1'}});
    await waitFor(()=>expect(screen.getByText('Objektbericht (CSV)').getAttribute('href')).toContain('report=object'));
  });

  it('blendet Aktionen ohne Berechtigung aus und ruft keine Integritäts-API auf',async()=>{
    permissionMock.mockImplementation(code=>code!=='watchbook:correct'&&code!=='watchbook:integrity:read');
    renderPage();
    await screen.findByText(/Tor geprüft/);
    expect(screen.queryByRole('button',{name:'Korrigieren'})).toBeNull();
    expect(screen.queryByRole('button',{name:'Prüfen'})).toBeNull();
    expect(screen.getAllByText('Nicht freigegeben').length).toBeGreaterThan(0);
    expect(requestedPaths).not.toHaveBeenCalledWith('/watchbook/integrity');
  });

  it('zeigt abgelehnte Korrekturen als verständliche 403- und 409-Meldungen',async()=>{
    const base=apiMock.getMockImplementation() as (path:string,options?:RequestInit)=>Promise<unknown>;
    apiMock.mockImplementation((path:string,options?:RequestInit)=>{
      if(options?.method==='POST'&&String(path).endsWith('/corrections')){
        return Promise.reject(new ApiErrorMock('Serverseitig abgelehnt',403));
      }
      return base(path,options);
    });
    renderPage();
    await screen.findByRole('button',{name:'Korrigieren'});
    fireEvent.click(screen.getByRole('button',{name:'Korrigieren'}));
    fireEvent.change(await screen.findByLabelText('Begründung der Korrektur'),{target:{value:'Korrektur'}});
    fireEvent.click(screen.getByRole('button',{name:'Korrektur speichern'}));
    expect(await screen.findByText(/Keine Berechtigung für diese Aktion/)).toBeTruthy();

    apiMock.mockImplementation((path:string,options?:RequestInit)=>{
      if(options?.method==='POST'&&String(path).endsWith('/corrections')){
        return Promise.reject(new ApiErrorMock('Konflikt',409,{},'WATCHBOOK_REVISION_CONFLICT'));
      }
      return base(path,options);
    });
    fireEvent.click(screen.getByRole('button',{name:'Korrektur speichern'}));
    expect(await screen.findByText(/inzwischen korrigiert/)).toBeTruthy();
  });

  it('kennzeichnet eine eingeschränkte Integritätsprüfung nicht als vollständig bestätigt',async()=>{
    const base=apiMock.getMockImplementation() as (path:string,options?:RequestInit)=>Promise<unknown>;
    apiMock.mockImplementation((path:string,options?:RequestInit)=>path==='/watchbook/integrity'
      ? Promise.resolve({...integrity,scope:'restricted'})
      : base(path,options));
    renderPage();
    expect(await screen.findByText('Eingeschränkt geprüft (sichtbare Einträge)')).toBeTruthy();
    expect(screen.getByText(/nur die sichtbaren Einträge/)).toBeTruthy();
  });

  it('blendet Leseaktionen ohne watchbook:read aus',async()=>{
    permissionMock.mockImplementation(code=>code!=='watchbook:read');
    renderPage();
    await waitFor(()=>expect(requestedPaths).not.toHaveBeenCalledWith('/watchbook/summary'));
    expect(screen.queryByRole('button',{name:'Details'})).toBeNull();
    expect(screen.queryByRole('button',{name:'Historie'})).toBeNull();
    expect(screen.queryByText('Tagesbericht als PDF')).toBeNull();
    expect(requestedPaths.mock.calls.some(([path])=>String(path).startsWith('/watchbook/entries?'))).toBe(false);
  });

  it('zeigt Netzwerkfehler als verständliche Meldung mit erneutem Laden',async()=>{
    pagedMock.mockRejectedValue(new Error('netzwerk'));
    renderPage();
    expect(await screen.findByText(/Die Einträge konnten nicht geladen werden/)).toBeTruthy();
    expect(screen.getByRole('button',{name:'Erneut laden'})).toBeTruthy();
  });

  it('zeigt abweichende, nicht verifizierbare und ohne HMAC geprüfte Zustände klar getrennt an',async()=>{
    const base=apiMock.getMockImplementation() as (path:string,options?:RequestInit)=>Promise<unknown>;
    apiMock.mockImplementation((path:string,options?:RequestInit)=>{
      if(path==='/watchbook/integrity')return Promise.resolve({
        ...integrity,valid:false,authenticated:false,hmacAvailable:false,
        invalid:['revision:rev-3'],
        status_counts:{valid:0,invalid:1,unverifiable:1,missing_hash:1,hmac_unavailable:1},
      });
      if(String(path).endsWith('/integrity'))return Promise.resolve({
        valid:false,checked_revisions:3,
        first_failure:{kind:'revision',revision_id:'rev-3',revision_no:3,status:'invalid',reason:'predecessor_mismatch'},
        status_counts:{valid:1,invalid:1,unverifiable:1,missing_hash:0,hmac_unavailable:0},hmac_available:false,authenticated:false,
      });
      return base(path,options);
    });
    renderPage();
    expect(await screen.findByText('Abweichungen: 1 · invalid: 1 · unverifiable: 1 · missing_hash: 1')).toBeTruthy();
    expect(screen.getByText(/HMAC-Nachweis nicht verfügbar/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Prüfen'}));
    expect((await screen.findAllByText('Abweichung festgestellt')).length).toBeGreaterThan(0);
    expect(screen.getByText(/predecessor_mismatch · Revision 3/)).toBeTruthy();
    expect(screen.getByText('Nicht verfügbar')).toBeTruthy();
    expect(screen.getByText('Nicht bestätigt')).toBeTruthy();
  });
});

describe('operativer Wachbuch-Arbeitsbereich',()=>{
  it('blendet Übersicht, Vorfälle und Auswertungen ohne incidents:read aus',async()=>{
    permissionMock.mockImplementation(code=>code!=='incidents:read');
    renderPage();
    await screen.findByText(/Tor geprüft/);
    const nav=screen.getByRole('navigation',{name:'Wachbuchbereiche'});
    for(const label of ['Übersicht','Vorfälle','Auswertungen'])expect(within(nav).queryByRole('button',{name:label})).toBeNull();
    for(const label of ['Einträge','Maßnahmen','Schichtübergaben','Meine Aufgaben'])expect(within(nav).getByRole('button',{name:label})).toBeTruthy();
    expect(requestedPaths).not.toHaveBeenCalledWith('/watchbook/due?limit=200');
    expect(requestedPaths).not.toHaveBeenCalledWith('/watchbook/reports');
  });

  it('zeigt alle Bereiche mit watchbook:read und incidents:read',async()=>{
    renderPage();
    await screen.findByText(/Tor geprüft/);
    const nav=screen.getByRole('navigation',{name:'Wachbuchbereiche'});
    for(const label of ['Übersicht','Einträge','Maßnahmen','Vorfälle','Schichtübergaben','Meine Aufgaben','Auswertungen']){
      expect(within(nav).getByRole('button',{name:label})).toBeTruthy();
    }
  });

  it.each([
    ['tasks','Maßnahmen','/watchbook/tasks?mine=false&page=1&pageSize=25&sort=due&dir=asc'],
    ['mine','Meine Aufgaben','/watchbook/tasks?mine=true&page=1&pageSize=25&sort=due&dir=asc'],
    ['incidents','Vorfälle','/watchbook/incidents?page=1&pageSize=25'],
    ['handovers','Schichtübergaben','/watchbook/handovers?page=1&pageSize=25'],
    ['analytics','Auswertungen','/watchbook/reports'],
    ['overview','Fristen und Eskalationen','/watchbook/due?limit=200'],
  ])('öffnet den Deep-Link ?section=%s und lädt die zugehörige API',async(section,heading,apiPath)=>{
    renderPage(`/watchbook?section=${section}`);
    expect(await screen.findByRole('heading',{name:heading,level:3})).toBeTruthy();
    expect(requestedPaths).toHaveBeenCalledWith(apiPath);
  });

  it('fällt bei unbekanntem Bereich auf Einträge zurück',async()=>{
    renderPage('/watchbook?section=unbekannt');
    expect(await screen.findByText(/Tor geprüft/)).toBeTruthy();
    expect(screen.getByRole('table',{name:'Wachbucheinträge'})).toBeTruthy();
    expect(requestedPaths.mock.calls.some(([path])=>{
      const value=String(path);
      return value.startsWith('/watchbook/tasks?')||value.startsWith('/watchbook/incidents?')
        ||value.startsWith('/watchbook/handovers?')||value==='/watchbook/reports'||value==='/watchbook/due?limit=200';
    })).toBe(false);
  });

  it('filtert, durchsucht und blättert Maßnahmen serverseitig',async()=>{
    pagedMock.mockImplementation((path:string)=>String(path).startsWith('/watchbook/tasks?')
      ?Promise.resolve({data:[task],total:75,pages:3})
      :Promise.resolve({data:[entry],total:1,pages:1}));
    renderPage('/watchbook?section=tasks');
    expect(await screen.findByRole('heading',{name:'Maßnahmen',level:3})).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Status'),{target:{value:'in_progress'}});
    fireEvent.click(screen.getByLabelText('Überfällig'));
    fireEvent.click(screen.getByLabelText('Eskaliert'));
    fireEvent.change(screen.getByLabelText('Suche'),{target:{value:'Tor'}});
    await waitFor(()=>{
      const query=pagedMock.mock.calls[pagedMock.mock.calls.length-1]?.[0]??'';
      expect(query).toContain('status=in_progress');
      expect(query).toContain('overdue=true');
      expect(query).toContain('escalated=true');
      expect(query).toContain('q=Tor');
    });
    fireEvent.click(screen.getByRole('button',{name:'Seite 2'}));
    await waitFor(()=>expect(pagedMock.mock.calls[pagedMock.mock.calls.length-1]?.[0]).toContain('page=2'));
  });

  it('sendet einen Statuswechsel inklusive client_mutation_id',async()=>{
    renderPage('/watchbook?section=tasks');
    await screen.findByRole('heading',{name:'Maßnahmen',level:3});
    fireEvent.change(await screen.findByLabelText('Status für Tor schließen'),{target:{value:'in_progress'}});
    await waitFor(()=>{
      const call=apiMock.mock.calls.find(([path,options])=>path==='/watchbook/tasks/task-1'&&options?.method==='PATCH');
      expect(call).toBeTruthy();
      const body=JSON.parse(String(call?.[1]?.body));
      expect(body).toMatchObject({status:'in_progress'});
      expect(String(body.client_mutation_id).length).toBeGreaterThanOrEqual(32);
    });
    expect(await screen.findByText('Maßnahmenstatus wurde aktualisiert.')).toBeTruthy();
  });

  it('lädt die Maßnahmenhistorie über /history',async()=>{
    renderPage('/watchbook?section=tasks');
    fireEvent.click(await screen.findByRole('button',{name:'Historie'}));
    expect(await screen.findByText(/E2E Maßnahme aus Wachbucheintrag/)).toBeTruthy();
    expect(requestedPaths).toHaveBeenCalledWith('/watchbook/tasks/task-1/history');
  });

  it('sendet den Eskalationsdialog mit level, reason und notify',async()=>{
    renderPage('/watchbook?section=tasks');
    await screen.findByRole('heading',{name:'Maßnahmen',level:3});
    fireEvent.click(await screen.findByRole('button',{name:/Eskalation/i}));
    const dialog=await screen.findByRole('dialog',{name:/Maßnahme eskalieren/});
    fireEvent.change(within(dialog).getByLabelText('Stufe'),{target:{value:'2'}});
    fireEvent.change(within(dialog).getByLabelText('Grund der Eskalation'),{target:{value:'Frist mehrfach verstreicht'}});
    fireEvent.click(within(dialog).getByRole('button',{name:'Eskalation auslösen'}));
    await waitFor(()=>{
      const call=apiMock.mock.calls.find(([path,options])=>path==='/watchbook/tasks/task-1/escalate'&&options?.method==='POST');
      expect(call).toBeTruthy();
      expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({level:2,reason:'Frist mehrfach verstreicht',notify:true});
    });
    expect(await screen.findByText('Eskalation und Benachrichtigung wurden ausgelöst.')).toBeTruthy();
  });

  it('zeigt bei 409 den Hinweis und sendet die Ausnahme nach Begründung erneut',async()=>{
    let attempts=0;
    const base=apiMock.getMockImplementation() as (path:string,options?:RequestInit)=>Promise<unknown>;
    apiMock.mockImplementation((path:string,options?:RequestInit)=>{
      if(path==='/watchbook/tasks/task-1'&&options?.method==='PATCH'){
        attempts+=1;
        if(attempts===1)return Promise.reject(new ApiErrorMock('Konflikt',409,{},'WATCHBOOK_SOURCE_OPEN'));
      }
      return base(path,options);
    });
    renderPage('/watchbook?section=tasks');
    await screen.findByRole('heading',{name:'Maßnahmen',level:3});
    fireEvent.change(await screen.findByLabelText('Status für Tor schließen'),{target:{value:'done'}});
    expect((await screen.findByRole('alert')).textContent).toContain('noch offen');
    const dialog=await screen.findByRole('dialog',{name:'Ausnahme bei offenen Wachbucheintrag'});
    const confirm=within(dialog).getByRole('button',{name:'Ausnahme speichern'}) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Begründung der Ausnahme'),{target:{value:'Eintrag nach Prüfung abgeschlossen'}});
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    await waitFor(()=>{
      expect(attempts).toBe(2);
      const calls=apiMock.mock.calls.filter(([path,options])=>path==='/watchbook/tasks/task-1'&&options?.method==='PATCH');
      const body=JSON.parse(String(calls[calls.length-1]?.[1]?.body));
      expect(body).toMatchObject({status:'done',exception_reason:'Eintrag nach Prüfung abgeschlossen'});
      expect(String(body.client_mutation_id).length).toBeGreaterThanOrEqual(32);
    });
    expect(await screen.findByText('Ausnahme begründet und gespeichert.')).toBeTruthy();
  });

  it('lädt Vorfälle aus der echten API und filtert serverseitig',async()=>{
    renderPage('/watchbook?section=incidents');
    expect(await screen.findByText('INC-2026-0001')).toBeTruthy();
    expect(screen.getByText('Einbruchsversuch am Tor')).toBeTruthy();
    expect(requestedPaths).toHaveBeenCalledWith('/watchbook/incidents?page=1&pageSize=25');
    fireEvent.change(screen.getByLabelText('Status'),{target:{value:'on_site'}});
    fireEvent.change(screen.getByLabelText('Suche'),{target:{value:'Einbruch'}});
    await waitFor(()=>{
      const query=pagedMock.mock.calls[pagedMock.mock.calls.length-1]?.[0]??'';
      expect(query).toContain('status=on_site');
      expect(query).toContain('q=Einbruch');
    });
  });

  it('verknüpft einen Vorfall mit dem Wachbucheintrag',async()=>{
    renderPage('/watchbook?section=incidents');
    fireEvent.click(await screen.findByRole('button',{name:'Verknüpfen'}));
    const dialog=await screen.findByRole('dialog',{name:'Vorfall verknüpfen'});
    fireEvent.change(within(dialog).getByLabelText('Wachbucheintrag'),{target:{value:'entry-1'}});
    fireEvent.click(within(dialog).getByRole('button',{name:'Verknüpfung speichern'}));
    await waitFor(()=>{
      const call=apiMock.mock.calls.find(([path,options])=>path==='/watchbook/entries/entry-1/incidents'&&options?.method==='POST');
      expect(call).toBeTruthy();
      const body=JSON.parse(String(call?.[1]?.body));
      expect(body).toMatchObject({incident_id:'incident-1',category:'related'});
      expect(String(body.client_mutation_id).length).toBeGreaterThanOrEqual(32);
    });
    expect(await screen.findByText('Vorfall mit dem Wachbucheintrag verknüpft.')).toBeTruthy();
  });

  it('legt einen Vorfall aus dem Eintrag mit Art, Priorität und Frist an',async()=>{
    renderPage('/watchbook?section=incidents');
    fireEvent.click(await screen.findByRole('button',{name:'Aus Eintrag anlegen'}));
    const dialog=await screen.findByRole('dialog',{name:'Vorfall aus Wachbucheintrag anlegen'});
    fireEvent.change(within(dialog).getByLabelText('Art'),{target:{value:'intrusion'}});
    fireEvent.change(within(dialog).getByLabelText('Priorität'),{target:{value:'pri-1'}});
    fireEvent.change(within(dialog).getByLabelText('Frist'),{target:{value:'2026-11-30T08:30'}});
    fireEvent.change(within(dialog).getByLabelText('Beschreibung'),{target:{value:'E2E Vorfall aus Eintrag'}});
    fireEvent.click(within(dialog).getByRole('button',{name:'Vorfall anlegen'}));
    await waitFor(()=>{
      const call=apiMock.mock.calls.find(([path,options])=>path==='/watchbook/incidents'&&options?.method==='POST');
      expect(call).toBeTruthy();
      const body=JSON.parse(String(call?.[1]?.body));
      expect(body).toMatchObject({entry_id:'entry-1',incident_type_code:'intrusion',priority_id:'pri-1',description:'E2E Vorfall aus Eintrag'});
      expect(body.due_at).toBe(new Date('2026-11-30T08:30').toISOString());
      expect(String(body.client_mutation_id).length).toBeGreaterThanOrEqual(32);
    });
    expect(await screen.findByText('Vorfall aus dem Wachbucheintrag erstellt und verknüpft.')).toBeTruthy();
  });

  it('lädt Abschnitte und offene Angebote einer Schichtübergabe',async()=>{
    renderPage('/watchbook?section=handovers');
    expect(await screen.findByRole('heading',{name:'Schichtübergaben',level:3})).toBeTruthy();
    fireEvent.click(await screen.findByRole('button',{name:'Abschnitte öffnen'}));
    expect(await screen.findByText('Lage ruhig')).toBeTruthy();
    expect(requestedPaths).toHaveBeenCalledWith('/watchbook/handovers/handover-1/sections');
    expect(screen.getAllByText(/Revision 2/).length).toBeGreaterThan(0);
    expect(screen.getByRole('checkbox',{name:'task-1'})).toBeTruthy();
    expect(screen.getByRole('checkbox',{name:'incident'})).toBeTruthy();
  });

  it('speichert einen Übergabeabschnitt als neue Fassung',async()=>{
    renderPage('/watchbook?section=handovers');
    fireEvent.click(await screen.findByRole('button',{name:'Abschnitte öffnen'}));
    await screen.findByText('Lage ruhig');
    fireEvent.change(screen.getByLabelText('Inhalt'),{target:{value:'Neue Fassung der Lage'}});
    fireEvent.click(screen.getByRole('button',{name:'Abschnitt speichern'}));
    await waitFor(()=>{
      const call=apiMock.mock.calls.find(([path,options])=>path==='/watchbook/entries/entry-1/handover-sections'&&options?.method==='POST');
      expect(call).toBeTruthy();
      const body=JSON.parse(String(call?.[1]?.body));
      expect(body).toMatchObject({handover_id:'handover-1',section_code:'situation',state:'draft'});
      expect(body.content).toEqual({text:'Neue Fassung der Lage'});
      expect(body.offered_measure_ids).toContain('task-1');
      expect(body.offered_incident_ids).toContain('incident-1');
      expect(String(body.client_mutation_id).length).toBeGreaterThanOrEqual(32);
    });
    expect(await screen.findByText('Übergabeabschnitt als neue Fassung gespeichert.')).toBeTruthy();
  });

  it('sendet die Bestätigung eines Abschnitts an /confirm',async()=>{
    renderPage('/watchbook?section=handovers');
    fireEvent.click(await screen.findByRole('button',{name:'Abschnitte öffnen'}));
    await screen.findByText('Lage ruhig');
    fireEvent.click(screen.getByRole('button',{name:'Bestätigen'}));
    await waitFor(()=>{
      const call=apiMock.mock.calls.find(([path,options])=>path==='/watchbook/handover-sections/section-1/confirm'&&options?.method==='POST');
      expect(call).toBeTruthy();
      const body=JSON.parse(String(call?.[1]?.body));
      expect(body).toMatchObject({state:'confirmed'});
      expect(String(body.client_mutation_id).length).toBeGreaterThanOrEqual(32);
    });
    expect(await screen.findByText('Bestätigung als neue Revision der Schichtübergabe gespeichert.')).toBeTruthy();
  });

  it('bietet nur offene Angebote an und zeigt abgelehnte Angebote als Fehler',async()=>{
    pagedMock.mockImplementation((path:string)=>{
      if(String(path).startsWith('/watchbook/tasks?'))return Promise.resolve({data:[task],total:1,pages:1});
      if(String(path).startsWith('/watchbook/incidents?'))return Promise.resolve({data:[],total:0,pages:1});
      return Promise.resolve({data:[handover],total:1,pages:1});
    });
    const base=apiMock.getMockImplementation() as (path:string,options?:RequestInit)=>Promise<unknown>;
    apiMock.mockImplementation((path:string,options?:RequestInit)=>path==='/watchbook/entries/entry-1/handover-sections'&&options?.method==='POST'
      ?Promise.reject(new ApiErrorMock('Angebotene Maßnahmen oder Vorfälle sind nicht gültig oder bereits abgeschlossen.',400,{},'WATCHBOOK_HANDOVER_OFFER_INVALID'))
      :base(path,options));
    renderPage('/watchbook?section=handovers');
    fireEvent.click(await screen.findByRole('button',{name:'Abschnitte öffnen'}));
    await screen.findByText('Lage ruhig');
    expect(screen.getByRole('checkbox',{name:'task-1'})).toBeTruthy();
    expect(screen.queryByRole('checkbox',{name:'done-task'})).toBeNull();
    expect(screen.getByText('Keine offenen Vorfälle')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Abschnitt speichern'}));
    expect((await screen.findByRole('alert')).textContent).toContain('Angebotene Maßnahmen oder Vorfälle sind nicht gültig oder bereits abgeschlossen.');
  });

  it('zeigt Fristen mit echter Sortierung über Mitternacht ohne Demo-Werte',async()=>{
    expect(new Date(dueItems[0].due_at).getTime()).toBeLessThan(new Date(dueItems[1].due_at).getTime());
    renderPage('/watchbook?section=overview');
    expect(await screen.findByText(dueItems[0].title)).toBeTruthy();
    expect(requestedPaths).toHaveBeenCalledWith('/watchbook/due?limit=200');
    const table=screen.getByRole('table',{name:'Fristen'});
    const rows=within(table).getAllByRole('row');
    expect(rows[1]?.textContent).toContain(dueItems[0].title);
    expect(rows[2]?.textContent).toContain(dueItems[1].title);
    expect(within(table).queryByText(/Demo|Beispiel/i)).toBeNull();
  });

  it('zeigt Auswertungen mit echten Zahlen ohne Demo-Werte',async()=>{
    renderPage('/watchbook?section=analytics');
    expect(await screen.findByRole('heading',{name:'Auswertungen',level:3})).toBeTruthy();
    expect(requestedPaths).toHaveBeenCalledWith('/watchbook/reports');
    expect(screen.getByText('137')).toBeTruthy();
    expect(screen.getByText('29')).toBeTruthy();
    const table=screen.getByRole('table',{name:'Einträge nach Objekt'});
    expect(within(table).getByText('91')).toBeTruthy();
    expect(within(table).queryByText(/Demo|Beispiel/i)).toBeNull();
  });

  it('zeigt eine serverseitige 403 als klare Meldung trotz sichtbarem Bereich',async()=>{
    const base=pagedMock.getMockImplementation() as (path:string)=>Promise<unknown>;
    pagedMock.mockImplementation((path:string)=>String(path).startsWith('/watchbook/incidents?')
      ?Promise.reject(new ApiErrorMock('Serverseitig abgelehnt',403))
      :base(path));
    renderPage('/watchbook?section=incidents');
    expect((await screen.findByRole('alert')).textContent).toBe('Die Aktion wurde serverseitig wegen fehlender Berechtigung abgelehnt.');
    expect(requestedPaths.mock.calls.some(([path])=>String(path).startsWith('/watchbook/incidents?'))).toBe(true);
  });
});

describe('Wachbuch Intelligence & Reporting',()=>{
  it('zeigt die Navigation bereits mit watchbook:read',async()=>{
    setPermissions('watchbook:read');
    renderPage();
    const nav=await screen.findByRole('navigation',{name:'Wachbuchbereiche'});
    expect(within(nav).getByRole('button',{name:'Intelligence & Reporting'})).toBeTruthy();
  });

  it('blendet die Navigation ohne watchbook:read aus',async()=>{
    setPermissions('reporting_intelligence:read','reports:read');
    renderPage();
    const nav=await screen.findByRole('navigation',{name:'Wachbuchbereiche'});
    await waitFor(()=>expect(within(nav).queryByRole('button',{name:'Intelligence & Reporting'})).toBeNull());
    expect(requestedPaths).not.toHaveBeenCalledWith('/watchbook/intelligence/access');
  });

  it('zeigt mit reinem watchbook:read das Management-Dashboard und deaktiviert gesperrte Area-Tabs',async()=>{
    setPermissions('watchbook:read');
    mockIntelligenceAccess(restrictedIntelligenceAccess);
    renderPage('/watchbook?section=intelligence');
    const nav=await screen.findByRole('navigation',{name:'Wachbuchbereiche'});
    expect(within(nav).getByRole('button',{name:'Intelligence & Reporting'})).toBeTruthy();
    expect(await screen.findByRole('heading',{name:'Zentrale Kennzahlen',level:3})).toBeTruthy();
    const tabs=screen.getByRole('navigation',{name:'Bereiche von Intelligence & Reporting'});
    await waitFor(()=>expect((within(tabs).getByRole('button',{name:'Management-Dashboard'}) as HTMLButtonElement).disabled).toBe(false));
    for(const label of ['Sicherheitslage','Vorfallanalyse','Maßnahmencontrolling','Mitarbeiter-/Teamübersicht',
      'Schichtübergabeanalyse','Fristen/Eskalationen','Integritätsmonitoring','Berichte/Exporte']){
      expect((within(tabs).getByRole('button',{name:label}) as HTMLButtonElement).disabled,`Tab ${label}`).toBe(true);
    }
    expect(requestedPaths).toHaveBeenCalledWith('/watchbook/intelligence/access');
    expect(requestedPaths.mock.calls.some(([path])=>String(path).startsWith('/watchbook/intelligence/overview?'))).toBe(true);
  });

  it('fällt von einem gesperrten Area-Deep-Link auf das Management-Dashboard zurück',async()=>{
    setPermissions('watchbook:read');
    mockIntelligenceAccess(restrictedIntelligenceAccess);
    renderPage('/watchbook?section=intelligence&area=reports');
    const nav=await screen.findByRole('navigation',{name:'Wachbuchbereiche'});
    expect(within(nav).getByRole('button',{name:'Intelligence & Reporting'})).toBeTruthy();
    expect(await screen.findByRole('heading',{name:'Zentrale Kennzahlen',level:3})).toBeTruthy();
    const tabs=screen.getByRole('navigation',{name:'Bereiche von Intelligence & Reporting'});
    expect((within(tabs).getByRole('button',{name:'Berichte/Exporte'}) as HTMLButtonElement).disabled).toBe(true);
    expect(requestedPaths).toHaveBeenCalledWith('/watchbook/intelligence/access');
  });

  it('zeigt zehn Bereiche und lädt den Area-Deep-Link inklusive Filter an der passenden API',async()=>{
    const {container}=renderPage('/watchbook?section=intelligence&area=incidents&intel_preset=custom&intel_from=2026-11-01&intel_to=2026-11-30&intel_site=site-1&intel_category=incident&intel_priority=high&intel_status=open&intel_granularity=week&intel_compare=false');
    expect(await screen.findByRole('heading',{name:'Vorfallanalyse',level:3})).toBeTruthy();
    const tabs=screen.getByRole('navigation',{name:'Bereiche von Intelligence & Reporting'});
    const buttons=within(tabs).getAllByRole('button');
    expect(buttons).toHaveLength(10);
    expect(buttons.map(button=>button.textContent)).toEqual([
      'Management-Dashboard','Sicherheitslage','Vorfallanalyse','Maßnahmencontrolling','Objektvergleich',
      'Mitarbeiter-/Teamübersicht','Schichtübergabeanalyse','Fristen/Eskalationen','Integritätsmonitoring','Berichte/Exporte',
    ]);
    expect(requestedPaths).toHaveBeenCalledWith('/watchbook/intelligence/access');
    await waitFor(()=>{
      const path=String(requestedPaths.mock.calls.find(([value])=>String(value).startsWith('/watchbook/intelligence/incidents?'))?.[0]??'');
      for(const part of ['preset=custom','from=2026-11-01','to=2026-11-30','site_id=site-1','category=incident',
        'priority=high','status=open','granularity=week','compare=false'])expect(path).toContain(part);
    });
    expect(screen.getByText(/Aktiver Filterkontext:/).textContent).toContain('preset=custom');
    expect(container.querySelector('canvas,svg')).toBeNull();
  });

  it('kennzeichnet unvollständige Datenquellen und zeigt Kennzahlen ohne Chart-Bibliothek',async()=>{
    const {container}=renderPage('/watchbook?section=intelligence');
    expect(await screen.findByRole('heading',{name:'Zentrale Kennzahlen',level:3})).toBeTruthy();
    expect(screen.getByText('Datenlage unvollständig')).toBeTruthy();
    expect(screen.getByText(/Nicht freigegeben: incidents, integrity/)).toBeTruthy();
    expect(screen.getByText(/Unvollständige Datenlage/)).toBeTruthy();
    expect(screen.getByRole('button',{name:/open measures/})).toBeTruthy();
    expect(screen.getByRole('img',{name:'Offene Maßnahmen: 4'})).toBeTruthy();
    expect(container.querySelector('canvas,svg')).toBeNull();
  });

  it('übernimmt Zeitraum und Objekt beim Drilldown in die gefilterte Ansicht',async()=>{
    renderPage('/watchbook?section=intelligence&area=management&intel_preset=custom&intel_from=2026-11-01&intel_to=2026-11-30&intel_site=site-1&intel_category=incident&intel_priority=high&intel_status=open');
    expect(await screen.findByRole('heading',{name:'Zentrale Kennzahlen',level:3})).toBeTruthy();
    await waitFor(()=>expect((screen.getByLabelText('Kategorie') as HTMLSelectElement).querySelector('option[value="incident"]')).toBeTruthy());
    fireEvent.click(screen.getByRole('button',{name:/^incidents/}));
    expect(await screen.findByRole('heading',{name:'Vorfälle',level:3})).toBeTruthy();
    await waitFor(()=>{
      const calls=pagedMock.mock.calls.filter(([value])=>String(value).startsWith('/watchbook/incidents?'));
      const path=String(calls[calls.length-1]?.[0]??'');
      const query=new URLSearchParams(path.split('?')[1]??'');
      expect(query.get('from')).toBe('2026-11-01T00:00:00.000Z');
      expect(query.get('to')).toBe('2026-11-30T23:59:59.999Z');
      expect(query.get('site_id')).toBe('site-1');
    });
  });

  it('zeigt Berichtsvorlagen und Berichte, erzeugt einen Bericht und bietet PDF/CSV-Exporte',async()=>{
    renderPage('/watchbook?section=intelligence&area=reports');
    expect(await screen.findByRole('heading',{name:'Bericht erzeugen',level:3})).toBeTruthy();
    const templates=screen.getByRole('table',{name:'Berichtsvorlagen'});
    expect(within(templates).getByText('Standard-Management')).toBeTruthy();
    const reports=screen.getByRole('table',{name:'Erzeugte Berichte'});
    expect(within(reports).getByText('E2E Bericht')).toBeTruthy();
    const hrefs=within(reports).getAllByRole('link').map(link=>link.getAttribute('href'));
    expect(hrefs).toContain('/api/v1/watchbook/intelligence/reports/report-1/export?format=pdf');
    expect(hrefs).toContain('/api/v1/watchbook/intelligence/reports/report-1/export?format=csv');
    fireEvent.change(screen.getByLabelText('Name'),{target:{value:'E2E Vorlage'}});
    fireEvent.click(screen.getByRole('button',{name:'Vorlage speichern'}));
    await waitFor(()=>{
      const call=apiMock.mock.calls.find(([path,options])=>path==='/watchbook/intelligence/templates'&&options?.method==='POST');
      expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({name:'E2E Vorlage',report_type:'management',sections:['summary','kpis']});
    });
    expect(await screen.findByText(/Die Berichtsvorlage wurde zentral gespeichert/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Titel (optional)'),{target:{value:'E2E Bericht neu'}});
    fireEvent.click(screen.getByRole('button',{name:'Bericht erzeugen'}));
    await waitFor(()=>{
      const call=apiMock.mock.calls.find(([path,options])=>path==='/watchbook/intelligence/reports'&&options?.method==='POST');
      expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({report_type:'management',title:'E2E Bericht neu'});
    });
    expect(await screen.findByText(/Der Bericht wurde aus dem berechtigten Datenbestand erzeugt/)).toBeTruthy();
  });

  it('deaktiviert gesperrte Bereiche und verlässt einen gesperrten Deep-Link',async()=>{
    const base=apiMock.getMockImplementation() as (path:string,options?:RequestInit)=>Promise<unknown>;
    apiMock.mockImplementation((path:string,options?:RequestInit)=>path==='/watchbook/intelligence/access'
      ?Promise.resolve({...intelligenceAccess,sections:{...intelligenceAccess.sections,incident_analysis:false,reports_exports:false}})
      :base(path,options));
    renderPage('/watchbook?section=intelligence&area=reports');
    const tabs=await screen.findByRole('navigation',{name:'Bereiche von Intelligence & Reporting'});
    await waitFor(()=>{
      expect((within(tabs).getByRole('button',{name:'Berichte/Exporte'}) as HTMLButtonElement).disabled).toBe(true);
      expect((within(tabs).getByRole('button',{name:'Vorfallanalyse'}) as HTMLButtonElement).disabled).toBe(true);
    });
    expect(await screen.findByRole('heading',{name:'Zentrale Kennzahlen',level:3})).toBeTruthy();
  });
});

import type {QueryResult} from 'pg';
import {afterEach,beforeEach,describe,expect,it,jest} from '@jest/globals';

const queryMock=jest.fn();
const withTenantContextMock=jest.fn(async(_tenantId:string,work:()=>Promise<unknown>)=>work());
const queueNotificationEventMock=jest.fn(async(..._args:unknown[])=>{});
const recordAuditMock=jest.fn(async(..._args:unknown[])=>{});

jest.unstable_mockModule('../src/db/pool.js',()=>({
  query:queryMock,
  withTransaction:async(work:(client:unknown)=>Promise<unknown>)=>work({query:queryMock}),
  withLoginContext:async(_value:string,work:()=>Promise<unknown>)=>work(),
  withSessionContext:async(_value:string,work:()=>Promise<unknown>)=>work(),
  withTenantContext:withTenantContextMock,
}));
jest.unstable_mockModule('../src/services/notifications.js',()=>({queueNotificationEvent:queueNotificationEventMock}));
jest.unstable_mockModule('../src/services/audit.js',()=>({recordAudit:recordAuditMock}));

const {processDmsReminders,startDmsReminderWorker,stopDmsReminderWorker}=await import('../src/services/dms-reminders.js');
const {tryAcquireWorkerLease,releaseWorkerLease}=await import('../src/services/worker-lease.js');

const tenant='00000000-0000-4000-8000-00000000000a';
const documentId='00000000-0000-4000-8000-0000000000b1';
const otherDocumentId='00000000-0000-4000-8000-0000000000b2';
const userId='00000000-0000-4000-8000-000000000002';
const now=new Date('2026-03-01T23:30:00Z'); // Berlin: 2026-03-02
const result=(rows:unknown[],rowCount=rows.length)=>({rows,rowCount}) as unknown as QueryResult;
const sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));

type Handler={match:string;rows:(sql:string,params:unknown[])=>unknown[]|Promise<unknown[]>};
let handlers:Handler[]=[];
let documentRows:unknown[]=[];
let gate:Promise<void>|undefined;
const seenKeys=new Set<string>();

function on(match:string,rows:Handler['rows']){handlers.push({match,rows});}
function documentRow(overrides:Record<string,unknown>={}){
  return {tenant_id:tenant,id:documentId,title:'Sicherheitskonzept',document_number:'DMS-1',
    valid_until:null,review_on:null,responsible_user_id:userId,escalation_status:'none',...overrides};
}
function calls(match:string){
  return queryMock.mock.calls.filter(([sql])=>String(sql).includes(match));
}
function events(){
  return queueNotificationEventMock.mock.calls.map(call=>({
    eventType:String(call[1]),eventKey:String(call[2]),title:String(call[3]),body:String(call[4]),
  }));
}
function leaseInserts(){return calls('INSERT INTO worker_leases');}
function leaseDeletes(){return calls('DELETE FROM worker_leases');}

beforeEach(()=>{
  handlers=[];documentRows=[];gate=undefined;seenKeys.clear();
  queryMock.mockReset();
  withTenantContextMock.mockClear();queueNotificationEventMock.mockClear();recordAuditMock.mockClear();
  on('SELECT id FROM tenants',()=>[{id:tenant}]);
  on('FROM dms_documents d',async()=>{if(gate)await gate;return documentRows;});
  on('INSERT INTO dms_reminder_state',(_sql,params)=>{
    const key=String(params[1]);
    if(seenKeys.has(key))return [];
    seenKeys.add(key);
    return [{event_key:key}];
  });
  queryMock.mockImplementation(async(sql:string,values:unknown[]=[])=>{
    const text=String(sql);
    if(text.includes('INSERT INTO worker_leases'))return result([{holder_id:values[1]}]);
    const handler=handlers.find(candidate=>text.includes(candidate.match));
    return result(await (handler?handler.rows(text,values):[]));
  });
});
afterEach(()=>{stopDmsReminderWorker();gate=undefined;});

describe('DMS-Härtung: getrennte Fristen und Worker-Lease',()=>{
  it('eskaliert Gültigkeit und Prüfung getrennt mit jeweiliger Frist im Schlüssel und Text',async()=>{
    documentRows=[
      documentRow({id:documentId,valid_until:'2026-02-24'}), // 6 Tage überfällig
      documentRow({id:otherDocumentId,review_on:'2026-02-25'}), // 5 Tage überfällig
    ];
    expect((await processDmsReminders(now)).queued).toBe(2);
    const raised=events().filter(event=>event.eventType==='dms.escalation.raised');
    expect(raised).toHaveLength(2);
    expect(raised.map(event=>event.eventKey)).toEqual([
      `dms-escalation:${documentId}:s7:validity:3:2026-02-24`,
      `dms-escalation:${otherDocumentId}:s7:review:3:2026-02-25`,
    ]);
    expect(raised[0].body).toContain('Gültigkeit vom 2026-02-24 ist seit 6 Tagen überfällig');
    expect(raised[1].body).toContain('Prüfung vom 2026-02-25 ist seit 5 Tagen überfällig');
    expect(raised[0].body).not.toContain('2026-02-25');
    expect(raised[1].body).not.toContain('2026-02-24');
    const claims=calls('INSERT INTO dms_reminder_state').map(call=>call[1]);
    expect(claims).toEqual(expect.arrayContaining([
      [tenant,`dms-escalation:${documentId}:s7:validity:3:2026-02-24`,documentId,'validity',7,-6,'2026-02-24',
        'dms.escalation.raised','DMS-Frist eskaliert',expect.any(String),'Eskalation prüfen'],
      [tenant,`dms-escalation:${otherDocumentId}:s7:review:3:2026-02-25`,otherDocumentId,'review',7,-5,'2026-02-25',
        'dms.escalation.raised','DMS-Frist eskaliert',expect.any(String),'Eskalation prüfen'],
    ]));
  });

  it('setzt bestätigte und gelöste Eskalationen nicht erneut auf escalated',async()=>{
    documentRows=[
      documentRow({id:documentId,review_on:'2026-02-25',escalation_status:'acknowledged'}),
      documentRow({id:otherDocumentId,valid_until:'2026-02-24',escalation_status:'resolved'}),
    ];
    expect(await processDmsReminders(now)).toEqual({queued:0});
    expect(calls("escalation_status='escalated'")).toEqual([]);
    expect(calls('INSERT INTO escalation_log')).toEqual([]);
    expect(events()).toEqual([]);
  });

  it('verwendet übergebene Lease-Token für Acquisition und Release',async()=>{
    expect(await tryAcquireWorkerLease('dms-reminders-worker',60000,'token-a')).toBe(true);
    await releaseWorkerLease('dms-reminders-worker','token-b');
    expect(leaseInserts().at(-1)?.[1]).toEqual(['dms-reminders-worker','token-a',60000]);
    const release=leaseDeletes().at(-1);
    expect(release?.[1]).toEqual(['dms-reminders-worker','token-b']);
    expect(String(release?.[0])).toContain('holder_id=$2');
  });

  it('überspringt überlappende Ticks und gibt nur die eigene Lease frei',async()=>{
    let open!:()=>void;
    gate=new Promise<void>(resolve=>{open=resolve;});
    documentRows=[documentRow({review_on:'2026-03-01'})];
    startDmsReminderWorker(5);
    await sleep(30);
    const first=leaseInserts();
    expect(first).toHaveLength(1); // der überlappende Tick darf nicht erneut acquirieren
    stopDmsReminderWorker();
    gate=undefined;
    open();
    await sleep(20);
    expect(leaseDeletes()).toHaveLength(1);
    expect(leaseDeletes()[0]?.[1]).toEqual(['dms-reminders-worker',first[0]?.[1]?.[1]]);
    // Ein späterer Tick erhält ein neues Token.
    startDmsReminderWorker(5);
    await sleep(10);
    expect(leaseInserts()[1]?.[1]?.[1]).not.toBe(first[0]?.[1]?.[1]);
    stopDmsReminderWorker();
    await sleep(10);
  });
});

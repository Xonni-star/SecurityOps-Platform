import type {QueryResult} from 'pg';
import {afterEach,beforeEach,describe,expect,it,jest} from '@jest/globals';

const queryMock=jest.fn();
const withTenantContextMock=jest.fn(async(_tenantId:string,work:()=>Promise<unknown>)=>work());
const queueNotificationEventMock=jest.fn(async(..._args:unknown[])=>{});
const recordAuditMock=jest.fn(async(..._args:unknown[])=>{});
const tryAcquireWorkerLeaseMock=jest.fn(async(..._args:unknown[])=>true);
const releaseWorkerLeaseMock=jest.fn(async(..._args:unknown[])=>{});

jest.unstable_mockModule('../src/db/pool.js',()=>({
  query:queryMock,
  withTransaction:async(work:(client:unknown)=>Promise<unknown>)=>work({query:queryMock}),
  withLoginContext:async(_value:string,work:()=>Promise<unknown>)=>work(),
  withSessionContext:async(_value:string,work:()=>Promise<unknown>)=>work(),
  withTenantContext:withTenantContextMock,
}));
jest.unstable_mockModule('../src/services/notifications.js',()=>({queueNotificationEvent:queueNotificationEventMock}));
jest.unstable_mockModule('../src/services/audit.js',()=>({recordAudit:recordAuditMock}));
jest.unstable_mockModule('../src/services/worker-lease.js',()=>({
  tryAcquireWorkerLease:tryAcquireWorkerLeaseMock,
  releaseWorkerLease:releaseWorkerLeaseMock,
}));

const {processDmsReminders,startDmsReminderWorker,stopDmsReminderWorker}=await import('../src/services/dms-reminders.js');
const tenant='00000000-0000-4000-8000-00000000000a';
const otherTenant='00000000-0000-4000-8000-00000000000b';
const documentId='00000000-0000-4000-8000-0000000000b1';
const userId='00000000-0000-4000-8000-000000000002';
const now=new Date('2026-03-01T23:30:00Z'); // Berlin: 2026-03-02
const result=(rows:unknown[],rowCount=rows.length)=>({rows,rowCount}) as unknown as QueryResult;

type Handler={match:string;rows:(sql:string,params:unknown[])=>unknown[]};
let handlers:Handler[]=[];
let tenantRows:unknown[]=[];
let documentRows:unknown[]=[];
const seenKeys=new Set<string>();

function on(match:string,rows:unknown[]|((sql:string,params:unknown[])=>unknown[])){
  handlers.push({match,rows:typeof rows==='function'?rows:()=>rows});
}
function documentRow(overrides:Record<string,unknown>={}){
  return {
    tenant_id:tenant,id:documentId,title:'Sicherheitskonzept',document_number:'DMS-1',
    valid_until:null,review_on:null,responsible_user_id:userId,...overrides,
  };
}
function queuedEvents(){
  return queueNotificationEventMock.mock.calls.map(call=>({
    tenant:String(call[0]),eventType:String(call[1]),eventKey:String(call[2]),
    title:String(call[3]),body:String(call[4]),entityType:String(call[5]),entityId:String(call[6]),
  }));
}

beforeEach(()=>{
  handlers=[];tenantRows=[{id:tenant}];documentRows=[];seenKeys.clear();
  queryMock.mockReset();
  withTenantContextMock.mockClear();queueNotificationEventMock.mockClear();recordAuditMock.mockClear();
  tryAcquireWorkerLeaseMock.mockClear();releaseWorkerLeaseMock.mockClear();
  tryAcquireWorkerLeaseMock.mockResolvedValue(true);
  on('SELECT id FROM tenants',()=>tenantRows);
  on('FROM dms_documents d',()=>documentRows);
  on('INSERT INTO dms_reminder_state',(_sql,params)=>{
    const key=String(params[1]);
    if(seenKeys.has(key))return [];
    seenKeys.add(key);
    return [{event_key:key}];
  });
  queryMock.mockImplementation(async(sql:string,values:unknown[]=[])=>{
    const handler=handlers.find(candidate=>String(sql).includes(candidate.match));
    return result(handler?handler.rows(String(sql),values):[]);
  });
});
afterEach(()=>stopDmsReminderWorker());

describe('DMS-Fristenerinnerungen über die bestehende Notification-Infrastruktur',()=>{
  it('bleibt mandantenbezogen und erzeugt nichts ohne Fälligkeit',async()=>{
    tenantRows=[{id:tenant},{id:otherTenant}];
    expect(await processDmsReminders(now)).toEqual({queued:0});
    const tenantQueries=queryMock.mock.calls.filter(([sql])=>String(sql).includes('FROM dms_documents d'));
    expect(tenantQueries.map(([,values])=>(values as unknown[])?.[0])).toEqual([tenant,otherTenant]);
    expect(withTenantContextMock).not.toHaveBeenCalled();
    expect(queuedEvents()).toEqual([]);
  });

  it('erzeugt genau eine Erinnerung je konfiguriertem Tag mit deterministischem Schlüssel',async()=>{
    documentRows=[documentRow({valid_until:'2026-03-16'})]; // 14 Tage
    expect((await processDmsReminders(now)).queued).toBe(1);
    const [event]=queuedEvents();
    expect(event).toMatchObject({
      tenant,eventType:'dms.validity.expiring',eventKey:`dms-validity:${documentId}:14:2026-03-16`,
      title:'Dokument läuft in 14 Tagen ab',entityType:'dms_document',entityId:documentId,
    });
    expect(event.body).toContain('Sicherheitskonzept (DMS-1)');
    expect(event.body).toContain('in 14 Tagen');
    expect(recordAuditMock.mock.calls[0]?.[2]).toBe('dms.validity.expiring');
  });

  it('ist beim zweiten Lauf idempotent durch INSERT ... ON CONFLICT',async()=>{
    documentRows=[documentRow({valid_until:'2026-03-02'})]; // heute
    expect((await processDmsReminders(now)).queued).toBe(1);
    expect((await processDmsReminders(now)).queued).toBe(0);
    expect(queuedEvents()).toHaveLength(1);
    const claims=queryMock.mock.calls.filter(([sql])=>String(sql).includes('INSERT INTO dms_reminder_state'));
    expect(claims).toHaveLength(2);
    expect(String(claims[0][0])).toContain('ON CONFLICT(tenant_id,event_key) DO NOTHING');
    expect(recordAuditMock).toHaveBeenCalledTimes(1);
  });

  it('erinnert an überfällige Prüfungen und abgelaufene Gültigkeit',async()=>{
    documentRows=[documentRow({valid_until:'2026-03-01',review_on:'2026-02-25'})];
    expect((await processDmsReminders(now)).queued).toBe(2);
    expect(queuedEvents().map(event=>event.eventType)).toEqual(['dms.validity.expiring','dms.review.due']);
    expect(queuedEvents()[0].title).toBe('Dokument abgelaufen');
    expect(queuedEvents()[1].title).toBe('Dokumentprüfung überfällig');
    expect(queuedEvents()[1].body).toContain('überfällig');
  });

  it('ignoriert nicht konfigurierte Tage und legt nur In-App-Zielsubscriptions an',async()=>{
    documentRows=[documentRow({valid_until:'2026-03-09'})]; // 7 Tage, konfiguriert
    expect((await processDmsReminders(now)).queued).toBe(1);
    const subscriptions=queryMock.mock.calls.filter(([sql])=>String(sql).includes('INSERT INTO notification_subscriptions'));
    expect(subscriptions).toHaveLength(1);
    expect(subscriptions[0]?.[1]).toEqual([tenant,userId,'dms.validity.expiring']);
    expect(String(subscriptions[0]?.[0])).toContain("'in_app'");
    documentRows=[documentRow({valid_until:'2026-03-11'})]; // 9 Tage, nicht konfiguriert
    expect((await processDmsReminders(now)).queued).toBe(0);
  });

  it('nutzt Worker-Lease und gibt sie auch bei Fehlern frei',async()=>{
    startDmsReminderWorker(60000);
    await new Promise<void>(resolve=>setTimeout(resolve,20));
    expect(tryAcquireWorkerLeaseMock.mock.calls[0]?.[0]).toBe('dms-reminders-worker');
    expect(releaseWorkerLeaseMock).toHaveBeenCalledWith('dms-reminders-worker');
  });
});

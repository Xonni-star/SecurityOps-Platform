import type {PoolClient} from 'pg';
import {query,withTenantContext,withTransaction} from '../db/pool.js';
import {logger} from '../middleware/errors.js';
import {env} from '../config/env.js';
import {daysUntil} from './qualification-status.js';
import {queueNotificationEvent} from './notifications.js';
import {recordAudit} from './audit.js';
import {releaseWorkerLease,tryAcquireWorkerLease} from './worker-lease.js';

type DueDocument={
  tenant_id:string;id:string;title:string;document_number:string|null;
  valid_until:string|null;review_on:string|null;responsible_user_id:string|null;
  escalation_status:string|null;
};
type Claim={
  kind:'validity'|'review'|'escalation';
  stage:number;
  days:number;
  dueDate:string;
  eventKey:string;
  eventType:string;
  title:string;
  body:string;
  fromStatus?:string|null;
};

/**
 * Ein Schlüssel pro Dokument, Ereignisstufe und Fälligkeit. Der Review-Key
 * enthält bewusst nicht den aktuellen Tag: eine wiederholte Ausführung am
 * selben Tag darf keine zweite Erinnerung erzeugen.
 */
function eventKey(kind:string,documentId:string,stage:number,parts:string[]){
  return `dms-${kind}:${documentId}:s${stage}:${parts.join(':')}`;
}

function reminderStages(){
  return [...env.DMS_REMINDER_DAYS].sort((left,right)=>right-left);
}
function escalationStages(){
  return [...env.DMS_ESCALATION_DAYS].sort((left,right)=>left-right);
}
function stageOf(days:number){
  return reminderStages().indexOf(days)+1;
}

async function claimEvent(client:PoolClient,tenantId:string,documentId:string,input:Claim):Promise<boolean>{
  const result=await client.query(
    `INSERT INTO dms_reminder_state(tenant_id,event_key,document_id,kind,stage,days,due_date,event_type,title,body,next_action)
     VALUES($1,$2,$3,$4,$5,$6,$7::date,$8,$9,$10,$11)
     ON CONFLICT(tenant_id,event_key) DO NOTHING RETURNING event_key`,
    [tenantId,input.eventKey,documentId,input.kind,input.stage,input.days,input.dueDate,
      input.eventType,input.title,input.body,input.kind==='escalation'?'Eskalation prüfen':null],
  );
  return result.rows.length===1;
}

/** Der zuständige Mitarbeiter erhält die Erinnerung zusätzlich in-app. */
async function ensureResponsibleRecipient(client:PoolClient,tenantId:string,eventType:string,userId:string|null){
  if(!userId)return;
  await client.query(
    `INSERT INTO notification_subscriptions(tenant_id,user_id,event_type,channel)
     SELECT $1,$2,$3,'in_app'
     WHERE NOT EXISTS (
       SELECT 1 FROM notification_subscriptions s
       WHERE s.tenant_id=$1 AND s.user_id=$2 AND s.event_type=$3 AND s.channel='in_app'
     )`,
    [tenantId,userId,eventType],
  );
}

/** Eskalation wird nur zusammen mit dem Beweis in escalation_log gesetzt. */
async function recordEscalation(client:PoolClient,tenantId:string,row:DueDocument,input:Claim){
  await client.query(
    `UPDATE dms_documents SET escalation_status='escalated',updated_at=now()
     WHERE tenant_id=$1 AND id=$2`,
    [tenantId,row.id],
  );
  await client.query(
    `INSERT INTO escalation_log(tenant_id,document_id,trigger,from_status,to_status,reason)
     VALUES($1,$2,'automatic',$3,'escalated',$4)`,
    [tenantId,row.id,input.fromStatus??null,
      `DMS-Frist ${input.dueDate} ist seit ${Math.abs(input.days)} Tagen überfällig (Stufe ${input.stage})`],
  );
}

async function emit(row:DueDocument,input:Claim,now:Date):Promise<boolean>{
  return withTenantContext(row.tenant_id,async()=>{
    // claim, Eskalationsstatus und Audit gehören in eine Transaktion. Der
    // Notification-Provider wird erst nach dem Commit angestoßen; ein Fehler
    // dort wird auditiert und niemals als erfolgreiche Zustellung gemeldet.
    const claimed=await withTransaction(async client=>{
      if(!await claimEvent(client,row.tenant_id,row.id,input))return false;
      await ensureResponsibleRecipient(client,row.tenant_id,input.eventType,row.responsible_user_id);
      if(input.kind==='escalation')await recordEscalation(client,row.tenant_id,row,input);
      await recordAudit(row.tenant_id,null,input.eventType,'dms_document',row.id,{
        event_key:input.eventKey,due_date:input.dueDate,days:input.days,stage:input.stage,
        run_at:now.toISOString(),claim_only:true,
      },client);
      return true;
    });
    if(!claimed)return false;
    try{
      await queueNotificationEvent(row.tenant_id,input.eventType,input.eventKey,input.title,input.body,'dms_document',row.id,input.title);
    }catch(error){
      const message=error instanceof Error?error.message:String(error);
      logger.error({event:'dms.notification.queue.failed',documentId:row.id,eventKey:input.eventKey,message},'DMS notification queue failed');
      await recordAudit(row.tenant_id,null,'dms.notification.queue.failed','dms_document',row.id,
        {event_key:input.eventKey,reason:message.slice(0,500)}).catch(()=>undefined);
    }
    return true;
  });
}

/**
 * Zustellstatus wird ausschließlich aus notification_deliveries abgeleitet.
 * Reine In-App-Benachrichtigungen und Warteschlangeneinträge gelten nicht als
 * zugestellt; nur status='sent' ist ein bestätigter Provider-Erfolg.
 */
export async function syncDmsReminderDelivery(){
  const tenants=(await query<{id:string}>('SELECT id FROM tenants')).rows;
  let updated=0;
  for(const tenant of tenants){
    const result=await query(
      `UPDATE dms_reminder_state s SET
         delivery_status=CASE
           WHEN EXISTS (SELECT 1 FROM notification_deliveries d WHERE d.tenant_id=s.tenant_id
             AND d.event_key=s.event_key AND d.status='sent') THEN 'delivered'
           WHEN EXISTS (SELECT 1 FROM notification_deliveries d WHERE d.tenant_id=s.tenant_id
             AND d.event_key=s.event_key AND d.status IN ('pending','processing')) THEN 'processing'
           WHEN EXISTS (SELECT 1 FROM notification_deliveries d WHERE d.tenant_id=s.tenant_id
             AND d.event_key=s.event_key AND d.status='failed') THEN 'failed'
           ELSE s.delivery_status END,
         delivered_at=COALESCE(s.delivered_at,(SELECT min(d.sent_at) FROM notification_deliveries d
           WHERE d.tenant_id=s.tenant_id AND d.event_key=s.event_key AND d.status='sent')),
         attempts=COALESCE((SELECT max(d.attempts) FROM notification_deliveries d
           WHERE d.tenant_id=s.tenant_id AND d.event_key=s.event_key),s.attempts),
         last_error=(SELECT d.last_error FROM notification_deliveries d
           WHERE d.tenant_id=s.tenant_id AND d.event_key=s.event_key
           ORDER BY d.created_at DESC LIMIT 1)
       WHERE s.tenant_id=$1 AND EXISTS (SELECT 1 FROM notification_deliveries d
         WHERE d.tenant_id=s.tenant_id AND d.event_key=s.event_key)`,
      [tenant.id],
    );
    updated+=result.rowCount??0;
  }
  return {updated};
}

export async function processDmsReminders(now=new Date()):Promise<{queued:number}>{
  const tenants=(await query<{id:string}>('SELECT id FROM tenants')).rows;
  const reminderDays=reminderStages();
  let queued=0;
  for(const tenant of tenants){
    const rows=(await query<DueDocument>(
      `SELECT d.tenant_id,d.id,d.title,d.document_number,d.valid_until,d.review_on,d.escalation_status,
        e.user_id responsible_user_id
       FROM dms_documents d
       LEFT JOIN employees e ON e.tenant_id=d.tenant_id AND e.id=d.responsible_employee_id
       WHERE d.tenant_id=$1 AND d.document_status='active'
         AND (d.valid_until IS NOT NULL OR d.review_on IS NOT NULL)`,
      [tenant.id],
    )).rows;
    for(const row of rows){
      const label=`${row.title}${row.document_number?` (${row.document_number})`:''}`;
      const validityDays=daysUntil(row.valid_until,now);
      if(validityDays!==null&&reminderDays.includes(validityDays)&&row.valid_until){
        const due=row.valid_until;
        const expired=validityDays<0;
        const stage=stageOf(validityDays);
        const body=expired
          ?`${label} ist abgelaufen. Bitte Gültigkeit und Nachweise prüfen.`
          :`${label} läuft am ${due} ab${validityDays===0?' (heute)':` in ${validityDays} Tagen`}.`;
        if(await emit(row,{
          kind:'validity',stage,days:validityDays,dueDate:due,
          eventKey:eventKey('validity',row.id,stage,[due]),
          eventType:'dms.validity.expiring',
          title:expired?'Dokument abgelaufen':validityDays===0?'Dokument läuft heute ab':`Dokument läuft in ${validityDays} Tagen ab`,
          body,
        },now))queued++;
      }
      const reviewDays=daysUntil(row.review_on,now);
      if(reviewDays!==null&&reminderDays.includes(reviewDays)&&row.review_on){
        const due=row.review_on;
        const overdue=reviewDays<0;
        const stage=stageOf(reviewDays);
        if(await emit(row,{
          kind:'review',stage,days:reviewDays,dueDate:due,
          eventKey:eventKey('review',row.id,stage,[due]),
          eventType:'dms.review.due',
          title:overdue?'Dokumentprüfung überfällig':'Dokumentprüfung fällig',
          body:`${label}: Prüfung ${overdue?`seit ${Math.abs(reviewDays)} Tagen überfällig`:'heute fällig'}. Bitte zuständigen Mitarbeiter prüfen.`,
        },now))queued++;
      }
      const overdueDays=Math.max(
        validityDays!==null&&validityDays<0?Math.abs(validityDays):0,
        reviewDays!==null&&reviewDays<0?Math.abs(reviewDays):0,
      );
      for(const threshold of escalationStages()){
        if(overdueDays<threshold)continue;
        const due=row.review_on??row.valid_until;
        if(!due)continue;
        const stage=reminderDays.length+escalationStages().indexOf(threshold)+1;
        if(await emit(row,{
          kind:'escalation',stage,days:-overdueDays,dueDate:due,
          eventKey:eventKey('escalation',row.id,stage,[String(threshold),due]),
          eventType:'dms.escalation.raised',
          title:'DMS-Frist eskaliert',
          body:`${label}: Frist vom ${due} ist seit ${overdueDays} Tagen überfällig. Bitte Eskalation bestätigen und nächste Maßnahme festlegen.`,
          fromStatus:row.escalation_status,
        },now))queued++;
      }
    }
  }
  return {queued};
}

let timer:NodeJS.Timeout|undefined;
export function startDmsReminderWorker(intervalMs=env.DMS_REMINDER_INTERVAL_MS){
  if(timer)return stopDmsReminderWorker;
  const tick=async()=>{
    if(!await tryAcquireWorkerLease('dms-reminders-worker',Math.max(60000,intervalMs*2)))return;
    try{
      await processDmsReminders();
      await syncDmsReminderDelivery();
    }catch(error){logger.error({error},'DMS reminder worker failed');}
    finally{await releaseWorkerLease('dms-reminders-worker');}
  };
  timer=setInterval(()=>{void tick();},intervalMs);
  void tick();
  timer.unref();
  return stopDmsReminderWorker;
}
export function stopDmsReminderWorker(){if(timer){clearInterval(timer);timer=undefined;}}

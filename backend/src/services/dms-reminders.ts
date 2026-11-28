import {query,withTenantContext} from '../db/pool.js';
import {logger} from '../middleware/errors.js';
import {env} from '../config/env.js';
import {daysUntil,qualificationLocalDate} from './qualification-status.js';
import {queueNotificationEvent} from './notifications.js';
import {recordAudit} from './audit.js';
import {releaseWorkerLease,tryAcquireWorkerLease} from './worker-lease.js';

type DueDocument={
  tenant_id:string;id:string;title:string;document_number:string|null;
  valid_until:string|null;review_on:string|null;responsible_user_id:string|null;
};
type Claim={
  kind:'validity'|'review';days:number;dueDate:string;eventKey:string;eventType:string;title:string;body:string;
};

/** Erzeugt genau einen Schlüssel pro Dokument, Ereignis und Fälligkeit. */
function eventKey(kind:string,documentId:string,parts:string[]){
  return `dms-${kind}:${documentId}:${parts.join(':')}`;
}

async function claimEvent(tenantId:string,documentId:string,input:Claim):Promise<boolean>{
  const result=await query(
    `INSERT INTO dms_reminder_state(tenant_id,event_key,document_id,kind,days,due_date,event_type,title,body)
     VALUES($1,$2,$3,$4,$5,$6::date,$7,$8,$9)
     ON CONFLICT(tenant_id,event_key) DO NOTHING RETURNING event_key`,
    [tenantId,input.eventKey,documentId,input.kind,input.days,input.dueDate,input.eventType,input.title,input.body],
  );
  return result.rows.length===1;
}

/** Der zuständige Mitarbeiter erhält die Erinnerung zusätzlich in-app. */
async function ensureResponsibleRecipient(tenantId:string,eventType:string,userId:string|null){
  if(!userId)return;
  await query(
    `INSERT INTO notification_subscriptions(tenant_id,user_id,event_type,channel)
     SELECT $1,$2,$3,'in_app'
     WHERE NOT EXISTS (
       SELECT 1 FROM notification_subscriptions s
       WHERE s.tenant_id=$1 AND s.user_id=$2 AND s.event_type=$3 AND s.channel='in_app'
     )`,
    [tenantId,userId,eventType],
  );
}

async function emit(row:DueDocument,input:Claim,now:Date):Promise<boolean>{
  return withTenantContext(row.tenant_id,async()=>{
    if(!await claimEvent(row.tenant_id,row.id,input))return false;
    await ensureResponsibleRecipient(row.tenant_id,input.eventType,row.responsible_user_id);
    await queueNotificationEvent(row.tenant_id,input.eventType,input.eventKey,input.title,input.body,'dms_document',row.id,input.title);
    await recordAudit(row.tenant_id,null,input.eventType,'dms_document',row.id,{
      event_key:input.eventKey,due_date:input.dueDate,days:input.days,run_at:now.toISOString(),
    });
    return true;
  });
}

export async function processDmsReminders(now=new Date()):Promise<{queued:number}>{
  const today=qualificationLocalDate(now);
  const tenants=(await query<{id:string}>('SELECT id FROM tenants')).rows;
  let queued=0;
  for(const tenant of tenants){
    const rows=(await query<DueDocument>(
      `SELECT d.tenant_id,d.id,d.title,d.document_number,d.valid_until,d.review_on,e.user_id responsible_user_id
       FROM dms_documents d
       LEFT JOIN employees e ON e.tenant_id=d.tenant_id AND e.id=d.responsible_employee_id
       WHERE d.tenant_id=$1 AND d.document_status='active'
         AND (d.valid_until IS NOT NULL OR d.review_on IS NOT NULL)`,
      [tenant.id],
    )).rows;
    for(const row of rows){
      const label=`${row.title}${row.document_number?` (${row.document_number})`:''}`;
      const validityDays=daysUntil(row.valid_until,now);
      if(validityDays!==null&&env.DMS_REMINDER_DAYS.includes(validityDays)&&row.valid_until){
        const due=row.valid_until;
        const expired=validityDays<0;
        const body=expired
          ?`${label} ist abgelaufen. Bitte Gültigkeit und Nachweise prüfen.`
          :`${label} läuft am ${due} ab${validityDays===0?' (heute)':` in ${validityDays} Tagen`}.`;
        if(await emit(row,{
          kind:'validity',days:validityDays,dueDate:due,
          eventKey:eventKey('validity',row.id,[String(validityDays),due]),
          eventType:'dms.validity.expiring',
          title:expired?'Dokument abgelaufen':validityDays===0?'Dokument läuft heute ab':`Dokument läuft in ${validityDays} Tagen ab`,
          body,
        },now))queued++;
      }
      const reviewDays=daysUntil(row.review_on,now);
      if(reviewDays!==null&&reviewDays<=0&&row.review_on){
        const due=row.review_on;
        const overdue=reviewDays<0;
        if(await emit(row,{
          kind:'review',days:reviewDays,dueDate:due,
          eventKey:eventKey('review',row.id,[due,today]),
          eventType:'dms.review.due',
          title:overdue?'Dokumentprüfung überfällig':'Dokumentprüfung fällig',
          body:`${label}: Prüfung ${overdue?`seit ${Math.abs(reviewDays)} Tagen überfällig`:'heute fällig'}. Bitte zuständigen Mitarbeiter prüfen.`,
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
    try{await processDmsReminders();}
    catch(error){logger.error({error},'DMS reminder worker failed');}
    finally{await releaseWorkerLease('dms-reminders-worker');}
  };
  timer=setInterval(()=>{void tick();},intervalMs);
  void tick();
  timer.unref();
  return stopDmsReminderWorker;
}
export function stopDmsReminderWorker(){if(timer){clearInterval(timer);timer=undefined;}}

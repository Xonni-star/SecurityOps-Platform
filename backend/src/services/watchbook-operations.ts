/**
 * Geschäftslogik des operativen Wachbuch-Arbeitsbereichs.
 *
 * Die Zustände liegen in den bestehenden Fachobjekten: operations_measures und
 * incidents. Diese Datei ergänzt nur die fachlichen Entscheidungen rund um
 * Abschlussbedingungen, Fristen, Erinnerungen und Eskalationsstufen.
 */
import {randomUUID} from 'node:crypto';
import type {PoolClient} from 'pg';
import {query,withTenantContext,withTransaction} from '../db/pool.js';
import {env} from '../config/env.js';
import {logger} from '../middleware/errors.js';
import {queueNotificationEvent} from './notifications.js';
import {releaseWorkerLease,tryAcquireWorkerLease} from './worker-lease.js';

export type WatchbookTaskSourceState={
  source_status:string|null|undefined;
  exception_reason:string|null|undefined;
};

export type WatchbookTaskCloseDecision={
  allowed:boolean;
  exceptionRequired:boolean;
  reason:'source_open'|'exception_reason_required'|null;
};

/**
 * Eine Watchbuch-Maßnahme darf nur abgeschlossen werden, wenn der zugrunde
 * liegende Eintrag nicht mehr offen ist. Eine Ausnahme muss begründet sein
 * und wird auditiert; sie schließt nie stillschweigend die Fachquelle.
 */
export function evaluateWatchbookTaskClose(input:WatchbookTaskSourceState):WatchbookTaskCloseDecision{
  const sourceOpen=input.source_status==='open'||input.source_status===null||input.source_status===undefined;
  if(!sourceOpen)return {allowed:true,exceptionRequired:false,reason:null};
  if(typeof input.exception_reason!=='string'||input.exception_reason.trim().length<10){
    return {allowed:false,exceptionRequired:true,reason:'exception_reason_required'};
  }
  return {allowed:true,exceptionRequired:true,reason:'source_open'};
}

export function escalationReminderInterval(level:number){
  if(level<=0)return 24*60*60*1000;
  if(level===1)return 12*60*60*1000;
  if(level===2)return 4*60*60*1000;
  return 60*60*1000;
}

export function nextEscalationLevel(level:number,reminderCount:number){
  return reminderCount>=3&&level<3?level+1:level;
}

export type WatchbookOfferInput={id:string;status:string;due_at?:string|null};

/** Schichtübergaben bieten nur tatsächlich offene Maßnahmen und Vorfälle an. */
export function watchbookHandoverOffers<T extends WatchbookOfferInput>(items:T[]){
  return items.filter(item=>!['done','cancelled','completed'].includes(item.status)).map(item=>String(item.id));
}

function reminderBucket(value:Date){
  return value.toISOString().slice(0,16).replace(/[-:T]/g,'');
}

function isDue(row:{next_reminder_at:string|Date|null;due_at:string|Date|null},now:Date){
  const next=row.next_reminder_at?new Date(row.next_reminder_at).getTime():null;
  if(next!==null&&next<=now.getTime())return true;
  if(next!==null)return false;
  const due=row.due_at?new Date(row.due_at).getTime():null;
  return due!==null&&due<=now.getTime();
}

async function notificationAlreadyQueued(client:PoolClient,tenantId:string,eventKey:string,entityType:string,entityId:string,bucket:string){
  const delivery=(await client.query(
    'SELECT 1 FROM notification_deliveries WHERE tenant_id=$1 AND event_key=$2 LIMIT 1',
    [tenantId,eventKey],
  )).rows[0];
  if(delivery)return true;
  const notification=(await client.query(
    `SELECT 1 FROM notifications WHERE tenant_id=$1 AND event_type=$2 AND entity_type=$3 AND entity_id=$4
       AND created_at>=now() - interval '1 day' AND body LIKE $5 LIMIT 1`,
    [tenantId,'watchbook.reminder',entityType,entityId,`%${bucket}%`],
  )).rows[0];
  return Boolean(notification);
}

export async function processWatchbookReminders(now=new Date()){
  const tenants=(await query('SELECT id FROM tenants ORDER BY id')).rows as Array<{id:string}>;
  let notified=0;
  for(const tenant of tenants){
    await withTenantContext(tenant.id,async()=>{
      await withTransaction(async client=>{
        // Sperren und Update gehören in dieselbe Transaktion: sonst könnten zwei
        // Worker dieselbe Frist parallel verarbeiten und doppelt benachrichtigen.
        const tasks=(await client.query(
          `SELECT m.id,m.title,m.due_at,m.next_reminder_at,m.reminder_count,m.escalation_level
             FROM operations_measures m
            WHERE m.tenant_id=$1 AND m.source_type='watchbook'
              AND m.status NOT IN ('done','cancelled')
              AND (m.next_reminder_at<=$2 OR (m.next_reminder_at IS NULL AND m.due_at<=$2))
            ORDER BY m.due_at NULLS LAST, m.id LIMIT 200 FOR UPDATE SKIP LOCKED`,
          [tenant.id,now.toISOString()],
        )).rows as Array<{id:string;title:string;due_at:string|null;next_reminder_at:string|null;reminder_count:number;escalation_level:number}>;
        for(const task of tasks){
          if(!isDue(task,now))continue;
          const level=Number(task.escalation_level??0);
          const reminderCount=Number(task.reminder_count??0)+1;
          const escalatedLevel=nextEscalationLevel(level,reminderCount);
          const bucket=reminderBucket(new Date(task.next_reminder_at??task.due_at??now));
          const eventKey=`watchbook.task.reminder:${tenant.id}:${task.id}:${bucket}`;
          if(!await notificationAlreadyQueued(client,tenant.id,eventKey,'watchbook_task',task.id,bucket)){
            await queueNotificationEvent(
              tenant.id,
              'watchbook.reminder',
              eventKey,
              `Überfällige Maßnahme: ${task.title}`,
              `Frist ${task.due_at?new Date(task.due_at).toISOString():'unbekannt'} · Erinnerung ${reminderCount} · Eskalationsstufe ${escalatedLevel} (${bucket})`,
              'watchbook_task',
              task.id,
            );
            notified++;
          }
          await client.query(
            `UPDATE operations_measures SET reminder_count=$3,next_reminder_at=$4,
               escalation_level=$5,escalated_at=CASE WHEN $5>escalation_level THEN $2 ELSE escalated_at END,
               updated_at=now()
             WHERE tenant_id=$1 AND id=$2`,
            [tenant.id,task.id,reminderCount===3?0:reminderCount,new Date(now.getTime()+escalationReminderInterval(escalatedLevel)).toISOString(),escalatedLevel],
          );
        }
        const incidents=(await client.query(
          `SELECT i.id,i.description,i.due_at,i.next_reminder_at,i.reminder_count,i.escalation_level
             FROM incidents i
            WHERE i.tenant_id=$1 AND i.due_at IS NOT NULL AND i.status NOT IN ('completed','cancelled')
              AND (i.next_reminder_at<=$2 OR (i.next_reminder_at IS NULL AND i.due_at<=$2))
            ORDER BY i.due_at,i.id LIMIT 200 FOR UPDATE SKIP LOCKED`,
          [tenant.id,now.toISOString()],
        )).rows as Array<{id:string;description:string;due_at:string|null;next_reminder_at:string|null;reminder_count:number;escalation_level:number}>;
        for(const incident of incidents){
          if(!isDue(incident,now))continue;
          const level=Number(incident.escalation_level??0);
          const reminderCount=Number(incident.reminder_count??0)+1;
          const escalatedLevel=nextEscalationLevel(level,reminderCount);
          const bucket=reminderBucket(new Date(incident.next_reminder_at??incident.due_at??now));
          const eventKey=`watchbook.incident.reminder:${tenant.id}:${incident.id}:${bucket}`;
          if(!await notificationAlreadyQueued(client,tenant.id,eventKey,'incident',incident.id,bucket)){
            await queueNotificationEvent(
              tenant.id,
              'watchbook.reminder',
              eventKey,
              'Überfälliger Vorfall',
              `Frist ${incident.due_at?new Date(incident.due_at).toISOString():'unbekannt'} · Erinnerung ${reminderCount} · Eskalationsstufe ${escalatedLevel} (${bucket})`,
              'incident',
              incident.id,
            );
            notified++;
          }
          await client.query(
            `UPDATE incidents SET reminder_count=$3,next_reminder_at=$4,
               escalation_level=$5,escalated_at=CASE WHEN $5>escalation_level THEN $2 ELSE escalated_at END,
               updated_at=now()
             WHERE tenant_id=$1 AND id=$2`,
            [tenant.id,incident.id,reminderCount===3?0:reminderCount,new Date(now.getTime()+escalationReminderInterval(escalatedLevel)).toISOString(),escalatedLevel],
          );
        }
      });
    });
  }
  return {notified};
}

export function startWatchbookReminderWorker(intervalMs=env.WATCHBOOK_REMINDER_INTERVAL_MS){
  const holderId=randomUUID();
  const tick=async()=>{
    if(!await tryAcquireWorkerLease('watchbook-reminders-worker',Math.max(60000,intervalMs*2),holderId))return;
    try{await processWatchbookReminders();}
    catch(error){logger.error({error},'Watchbook reminder worker failed');}
    finally{await releaseWorkerLease('watchbook-reminders-worker',holderId).catch(()=>undefined);}
  };
  const timer=setInterval(()=>{void tick();},intervalMs);
  timer.unref();
  return timer;
}

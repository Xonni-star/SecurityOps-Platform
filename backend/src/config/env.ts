import 'dotenv/config';
import crypto from 'node:crypto';
import { z } from 'zod';
const optionalString=z.preprocess(value=>value===''?undefined:value,z.string().min(1).optional());
const optionalUrl=z.preprocess(value=>value===''?undefined:value,z.string().url().optional());
const supportedReminderDays=[0,1,3,7];
const reminderDays=z.string().default('7,3,1,0').transform(value=>[...new Set(value.split(',')
  .map(part=>Number(part.trim())).filter(Number.isInteger))])
  .refine(values=>values.length>0&&values.every(value=>supportedReminderDays.includes(value)),{
    message:'KEY_REMINDER_DAYS must contain at least one of 0,1,3,7',
  });
const knownWeakQrSecrets=new Set([
  'securityops-dev-key-qr-secret','test-key-qr-secret','super-secret-signing-key',
  'changeme','change-me','secret','development','password','key-qr-secret',
]);
function shannonEntropy(value:string):number{
  const counts=new Map<string,number>();
  for(const char of value)counts.set(char,(counts.get(char)??0)+1);
  return [...counts.values()].reduce((sum,count)=>{
    const probability=count/value.length;
    return sum-probability*Math.log2(probability);
  },0);
}
function assertStrongSecret(value:string,label:string,otherSecrets:string[]=[]){
  const weak=value.length<32||value.length>512
    ||Array.from(value).some(character=>/\s/.test(character)||character.charCodeAt(0)<=31||character.charCodeAt(0)===127)
    ||new Set(value).size<12||/(.)\1{5,}/.test(value)
    ||shannonEntropy(value)<3.5
    ||knownWeakQrSecrets.has(value.toLowerCase())
    ||otherSecrets.some(secret=>secret&&secret===value);
  if(weak)throw new Error(`${label} must be a strong random secret (at least 32 characters, high entropy, no whitespace or repeated patterns, distinct from all other secrets)`);
}
const isPersistentRuntime=(nodeEnv:string)=>nodeEnv!=='development'&&nodeEnv!=='test';
/**
 * QR signing secrets are never taken from other secrets and never fall back to
 * a compiled-in value outside purely local development/test. A missing secret
 * only gets a cryptographically random, per-process secret in those environments.
 */
export function parseKeyQrSecret(nodeEnv:string,configured:string|undefined,otherSecrets:string[]=[]):{secret:string;source:'configured'|'ephemeral'}{
  if(configured!==undefined){
    assertStrongSecret(configured,'KEY_QR_SECRET',otherSecrets);
    return {secret:configured,source:'configured'};
  }
  if(isPersistentRuntime(nodeEnv))throw new Error(nodeEnv==='production'
    ?'KEY_QR_SECRET is required in production; generate one with: openssl rand -hex 32'
    :`KEY_QR_SECRET is required in ${nodeEnv}; generate one with: openssl rand -hex 32`);
  return {secret:crypto.randomBytes(32).toString('base64url'),source:'ephemeral'};
}
/**
 * The active secret signs new QR references. Previous secrets are accepted for
 * verification only, so already issued references survive a rolling restart for
 * their remaining 15-minute lifetime. Reissuing a QR still revokes the old
 * reference immediately via the database hash check.
 */
export function parseKeyQrSecrets(
  nodeEnv:string,
  configured:string|undefined,
  _previousConfigured:string|undefined,
  otherSecrets:string[]=[],
):{secrets:string[];previous:string[];source:'configured'|'ephemeral'}{
  const active=parseKeyQrSecret(nodeEnv,configured,otherSecrets);
  const previous=(_previousConfigured??'').split(',').map(value=>value.trim()).filter(Boolean);
  for(const value of previous){
    assertStrongSecret(value,'KEY_QR_SECRET_PREVIOUS',[active.secret,...otherSecrets,...previous.filter(other=>other!==value)]);
  }
  return {secrets:[active.secret,...previous],previous,source:active.source};
}
/**
 * Watchbook-HMAC-Secrets werden nur serverseitig verwendet. In persistenten
 * Umgebungen ist ein starkes Secret Pflicht; in Entwicklung/Test darf es fehlen.
 * Dann bleiben SHA-256-Hashketten prüfbar, ein HMAC-Nachweis ist jedoch nicht
 * verfügbar und wird von der Integritätsprüfung ausdrücklich ausgewiesen.
 */
export function parseWatchbookHashSecret(
  nodeEnv:string,
  configured:string|undefined,
  otherSecrets:string[]=[],
  _previousConfigured:string|undefined=undefined,
):{secret:string|null;source:'configured'|'unconfigured'}{
  if(configured!==undefined){
    assertStrongSecret(configured,'WATCHBOOK_HASH_SECRET',otherSecrets);
    return {secret:configured,source:'configured'};
  }
  if(isPersistentRuntime(nodeEnv))throw new Error(nodeEnv==='production'
    ?'WATCHBOOK_HASH_SECRET is required in production; generate one with: openssl rand -hex 32'
    :`WATCHBOOK_HASH_SECRET is required in ${nodeEnv}; generate one with: openssl rand -hex 32`);
  return {secret:null,source:'unconfigured'};
}

export function parseWatchbookHashSecrets(
  nodeEnv:string,
  configured:string|undefined,
  _previousConfigured:string|undefined,
  otherSecrets:string[]=[],
):{secrets:string[];previous:string[];source:'configured'|'unconfigured'}{
  const active=parseWatchbookHashSecret(nodeEnv,configured,otherSecrets,_previousConfigured);
  const previous=(_previousConfigured??'').split(',').map(value=>value.trim()).filter(Boolean);
  for(const value of previous){
    assertStrongSecret(value,'WATCHBOOK_HASH_SECRET_PREVIOUS',[active.secret,...otherSecrets,...previous.filter(other=>other!==value)].filter((item):item is string=>Boolean(item)));
  }
  const secrets=active.secret?[active.secret,...previous]:[];
  return {secrets,previous,source:active.source};
}
const schema=z.object({
  NODE_ENV:z.string().default('development'),
  PORT:z.coerce.number().default(3000),
  DATABASE_URL:z.string().default('postgres://securityops:securityops@localhost:5432/securityops'),
  CORS_ORIGIN:z.preprocess(value=>value===''?undefined:value,z.string().optional()),
  SESSION_TTL_HOURS:z.coerce.number().int().positive().max(168).default(8),
  API_RATE_LIMIT_MAX:z.coerce.number().int().positive().default(120),
  LOGIN_RATE_LIMIT_MAX:z.coerce.number().int().positive().default(10),
  LOGIN_MAX_FAILURES:z.coerce.number().int().positive().max(20).default(5),
  LOGIN_LOCK_MINUTES:z.coerce.number().int().positive().max(1440).default(15),
  PASSWORD_MIN_LENGTH:z.coerce.number().int().min(12).max(256).default(12),
  MFA_ENCRYPTION_KEY:optionalString,
  DEV_SEED_ENABLED:z.enum(['true','false']).default('false').transform(value=>value==='true'),
  DEV_SEED_EMAIL:z.preprocess(value=>value===''?undefined:value,z.string().email().optional()),
  DEV_SEED_PASSWORD:z.preprocess(value=>value===''?undefined:value,z.string().min(12).optional()),
  DEV_SEED_TENANT_NAME:optionalString,
  SMTP_HOST:z.string().optional(),
  SMTP_PORT:z.coerce.number().default(587),
  SMTP_USER:z.string().optional(),
  SMTP_PASSWORD:z.string().optional(),
  NOTIFICATION_FROM:z.string().email().default('notifications@securityops.local'),
  SMS_GATEWAY_URL:optionalUrl,
  SMS_GATEWAY_HEALTH_URL:optionalUrl,
  SMS_GATEWAY_TOKEN:z.string().optional(),
  BACKUP_DIRECTORY:z.string().default('./backups'),
  BACKUP_SECRET_KEY:optionalString,
  WATCHBOOK_HASH_SECRET:optionalString,
  WATCHBOOK_HASH_SECRET_PREVIOUS:optionalString,
  WATCHBOOK_REMINDER_INTERVAL_MS:z.coerce.number().int().min(60000).max(604800000).default(3600000),
  KEY_QR_SECRET:optionalString,
  KEY_QR_SECRET_PREVIOUS:optionalString,
  KEY_REMINDER_DAYS:reminderDays,
  KEY_REMINDER_INTERVAL_MS:z.coerce.number().int().min(60000).max(604800000).default(3600000),
  DMS_STORAGE_PROVIDER:z.enum(['minio']).default('minio'),
  DMS_MAX_BYTES:z.coerce.number().int().positive().max(1073741824).default(52428800),
  DMS_ALLOWED_CONTENT_TYPES:z.string().default('application/pdf,image/jpeg,image/png,image/webp,text/plain'),
  DMS_REMINDER_DAYS:z.string().default('30,14,7,3,0,-1').transform(value=>[...new Set(value.split(',')
    .map(part=>Number(part.trim())).filter(Number.isInteger))])
    .refine(values=>values.length>0&&values.every(value=>[30,14,7,3,0,-1].includes(value)),{
      message:'DMS_REMINDER_DAYS darf nur 30,14,7,3,0 und -1 enthalten',
    }),
  DMS_ESCALATION_DAYS:z.string().default('3,7').transform(value=>[...new Set(value.split(',')
    .map(part=>Number(part.trim())).filter(Number.isInteger).filter(value=>value>0))])
    .refine(values=>values.every(value=>value<=365),{message:'DMS_ESCALATION_DAYS muss zwischen 1 und 365 liegen'}),
  DMS_REMINDER_INTERVAL_MS:z.coerce.number().int().min(60000).max(604800000).default(3600000),
  MINIO_ENDPOINT:z.string().url().default('http://localhost:9000'),
  MINIO_BUCKET:z.string().min(1).default('securityops-dms'),
  MINIO_ACCESS_KEY:z.string().default(''),
  MINIO_SECRET_KEY:z.string().default(''),
  CLAMAV_HOST:z.string().default('localhost'),
  CLAMAV_PORT:z.coerce.number().int().positive().default(3310),
  CLAMAV_TIMEOUT_MS:z.coerce.number().int().positive().default(15000),
  CLAMAV_CHUNK_BYTES:z.coerce.number().int().positive().default(1048576),
  DMS_BLOB_BACKUP_PROVIDER:z.string().min(1).default('not-configured'),
  DMS_BLOB_BACKUP_STATUS:z.enum(['unknown','healthy','degraded','failed']).default('unknown'),
  LOG_LEVEL:z.string().default('info'),
});
const parsedEnv=schema.parse(process.env);
// Die QR-Konfiguration bleibt die erste harte Produktivprüfung; danach wird das
// Wachbuch-HMAC-Secret gegen alle bereits feststehenden Secrets validiert.
const otherQrSecrets=[parsedEnv.MFA_ENCRYPTION_KEY,parsedEnv.BACKUP_SECRET_KEY]
  .filter((value):value is string=>Boolean(value));
const keyQrConfig=parseKeyQrSecrets(parsedEnv.NODE_ENV,parsedEnv.KEY_QR_SECRET,parsedEnv.KEY_QR_SECRET_PREVIOUS,otherQrSecrets);
const watchbookSecretConfig=parseWatchbookHashSecrets(parsedEnv.NODE_ENV,parsedEnv.WATCHBOOK_HASH_SECRET,parsedEnv.WATCHBOOK_HASH_SECRET_PREVIOUS,[
  ...otherQrSecrets,
  keyQrConfig.secrets[0],
  parsedEnv.KEY_QR_SECRET_PREVIOUS,
].filter((value):value is string=>Boolean(value)));
if(keyQrConfig.source==='ephemeral'){
  console.warn('KEY_QR_SECRET is not configured; an ephemeral development-only QR secret is in use. Issued QR references will be invalid after a restart.');
}
export const keyQrSecret=keyQrConfig.secrets[0];
/** Active secret first, then retired secrets still accepted during rotation. */
export const keyQrSecrets=keyQrConfig.secrets;
export const keyQrSecretSource=keyQrConfig.source;
/** Nur serverseitig; niemals in API-Antworten, Logs oder das Frontend übernehmen. */
export const watchbookHashSecret=watchbookSecretConfig.secrets[0]??null;
export const watchbookHashSecrets=watchbookSecretConfig.secrets;
export const watchbookHashSecretSource=watchbookSecretConfig.source;

export function parseAllowedOrigins(nodeEnv:string,configuredOrigin:string|undefined):string[]{
  if(nodeEnv==='production'&&!configuredOrigin)throw new Error('Production CORS_ORIGIN is required and must list explicit external origins');
  const rawOrigins=(configuredOrigin??'http://localhost:5173').split(',').map(origin=>origin.trim()).filter(Boolean);
  if(rawOrigins.length===0)throw new Error('CORS_ORIGIN must contain at least one origin');
  return rawOrigins.map(origin=>{
    if(origin==='*'||origin.includes('*'))throw new Error('CORS_ORIGIN must not contain wildcards');
    let parsed:URL;
    try{parsed=new URL(origin);}catch{throw new Error(`CORS_ORIGIN contains an invalid origin: ${origin}`);}
    if(!['http:','https:'].includes(parsed.protocol)||parsed.username||parsed.password||parsed.pathname!=='/'||parsed.search||parsed.hash){
      throw new Error(`CORS_ORIGIN must contain origins only: ${origin}`);
    }
    if(nodeEnv==='production'&&['localhost','127.0.0.1','::1','0.0.0.0'].includes(parsed.hostname)){
      throw new Error('Production CORS_ORIGIN must not allow localhost or loopback');
    }
    return parsed.origin;
  });
}

export const allowedOrigins=parseAllowedOrigins(parsedEnv.NODE_ENV,parsedEnv.CORS_ORIGIN);
export const env={...parsedEnv,CORS_ORIGIN:allowedOrigins.join(',')};

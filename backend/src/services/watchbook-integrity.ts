import crypto from 'node:crypto';
import {watchbookHashSecret,watchbookHashSecrets} from '../config/env.js';
export function watchbookHmacKeyId(secret:string|null):string|null{return secret?crypto.createHash('sha256').update(secret).digest('hex').slice(0,12):null;}
export function watchbookHmacSecretsForKey(keyId:string|null):string[]{if(keyId===null)return watchbookHashSecrets;if(!keyId)return [];const matching=watchbookHashSecrets.filter(secret=>watchbookHmacKeyId(secret)===keyId);return matching.length?matching:[];}

export type HashInput=Record<string,unknown>;
export type RevisionHashVersion='sha256-v1'|'sha256-v2';
export type WatchbookIntegrityStatus='valid'|'invalid'|'unverifiable'|'missing_hash'|'hmac_unavailable';

export interface WatchbookIntegrityIssue {
  kind:'entry'|'revision';
  id:string;
  status:Exclude<WatchbookIntegrityStatus,'valid'|'hmac_unavailable'>;
  reason:string;
  revision_no?:number|null;
}

export interface WatchbookIntegritySummary {
  valid:boolean;
  hashChainValid:boolean;
  authenticated:boolean;
  hmacAvailable:boolean;
  checked_entries:number;
  checked_revisions:number;
  invalid:string[];
  issues:WatchbookIntegrityIssue[];
  status_counts:Record<WatchbookIntegrityStatus,number>;
}

function canonical(value:unknown):unknown{
  if(Array.isArray(value))return value.map(canonical);
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value as Record<string,unknown>).sort(([a],[b])=>a.localeCompare(b)).map(([key,item])=>[key,canonical(item)]));
  return value;
}
export function canonicalJson(value:HashInput){return JSON.stringify(canonical(value));}
export function sha256(value:string){return crypto.createHash('sha256').update(value,'utf8').digest('hex');}
export function hmacFor(hash:string,keyId:string|null=watchbookHmacKeyId(watchbookHashSecret)){const secrets=watchbookHmacSecretsForKey(keyId);return secrets.length?crypto.createHmac('sha256',secrets[0]).update(hash).digest('hex'):null;}
export function hashChain(value:HashInput,previous:string|null,keyId:string|null=watchbookHmacKeyId(watchbookHashSecret)){
  const contentHash=sha256(canonicalJson(value));
  const chainHash=sha256(`${contentHash}:${previous??''}`);
  return {contentHash,chainHash,integrityHmac:hmacFor(chainHash,keyId)};
}
export function verifyHash(value:HashInput,previous:string|null,contentHash:string|null,chainHashValue:string|null,hmac:string|null,keyId:string|null=null){
  if(!contentHash||!chainHashValue)return false;
  const expected=hashChain(value,previous,keyId);
  if(expected.contentHash!==contentHash||expected.chainHash!==chainHashValue)return false;
  const secrets=keyId===null?watchbookHashSecrets:watchbookHmacSecretsForKey(keyId);
  if(secrets.length===0)return watchbookHashSecrets.length===0;
  if(hmac===null)return false;
  return secrets.some(secret=>crypto.createHmac('sha256',secret).update(expected.chainHash).digest('hex')===hmac);
}

export type RevisionIntegrityInput={
  tenant_id:string;entry_id:string;revision_id:string;revision_no:number;created_at:string;canonical_payload:HashInput;previous_revision_hash:string|null;
};
function legacyPayload(payload:HashInput){
  const {subject:_,reason:__,...legacy}=payload;
  return legacy;
}
/** v1 bleibt für Bestandsrevisionen unverändert. v2 bindet zusätzlich
 *  Betreff und Korrekturbegründung in Nutzlast und Hashmaterial ein. */
export function computeRevisionIntegrity(input:RevisionIntegrityInput,version:RevisionHashVersion='sha256-v1',keyId:string|null=watchbookHmacKeyId(watchbookHashSecret)){
  const payload=version==='sha256-v1'?legacyPayload(input.canonical_payload):input.canonical_payload;
  const canonicalPayload=canonicalJson(payload);
  const canonicalPayloadHash=sha256(canonicalPayload);
  const material=`${version}|${input.tenant_id}|${input.entry_id}|${input.revision_id}|${input.revision_no}|${input.created_at}|${canonicalPayload}|${input.previous_revision_hash??''}`;
  const revisionHash=sha256(material);
  return {canonicalPayload,canonicalPayloadHash,revisionHash,hmac:hmacFor(revisionHash,keyId),hmacVersion:watchbookHmacSecretsForKey(keyId).length?`hmac-${version}`:null};
}
export function verifyRevisionIntegrity(input:RevisionIntegrityInput,stored:{
  canonical_payload_hash:string|null;revision_hash:string|null;hmac:string|null;hmac_version:string|null;hash_algorithm_version?:string|null;hmac_key_id?:string|null;
}){
  const version:RevisionHashVersion=stored.hash_algorithm_version==='sha256-v2'?'sha256-v2':'sha256-v1';
  const expected=computeRevisionIntegrity(input,version);
  if(expected.canonicalPayloadHash!==stored.canonical_payload_hash||expected.revisionHash!==stored.revision_hash)return {valid:false,reason:'hash_mismatch' as const,expected,actual:stored.revision_hash};
  const keyId=(stored.hmac_key_id??null) as string|null;
  const secrets=keyId===null?watchbookHashSecrets:watchbookHmacSecretsForKey(keyId);
  if(secrets.length>0){
    const hmacValid=secrets.some(secret=>crypto.createHmac('sha256',secret).update(expected.revisionHash).digest('hex')===stored.hmac);
    if(!hmacValid||stored.hmac===null)return {valid:false,reason:'hmac_mismatch' as const,expected,actual:stored.hmac};
  } else if(keyId!==null){
    return {valid:false,reason:'hmac_mismatch' as const,expected,actual:stored.hmac};
  }
  return {valid:true,reason:null,expected,actual:stored.revision_hash};
}

export type IntegrityEntryRow={
  id:string;created_at:string;site_id:string|null;created_by:string;created_session_id:string;
  previous_entry_hash:string|null;entry_content_hash:string|null;entry_hash:string|null;entry_hmac:string|null;entry_hmac_key_id?:string|null;
};
export type IntegrityRevisionRow={
  id:string;entry_id:string;revision_no:number;created_at:string;canonical_payload_hash:string|null;
  revision_hash:string|null;integrity_hmac:string|null;hmac_version:string|null;hash_algorithm_version:string|null;
} & Record<string,unknown>;

/** pg liefert timestamp-Spalten als Date; String(date) würde Millisekunden verlieren
 *  und damit jede gespeicherte Revisionshash-Prüfung ungültig machen. */
function isoTimestamp(value:unknown):string{
  return value instanceof Date?value.toISOString():new Date(String(value)).toISOString();
}
/** Sortierschlüssel für PostgreSQL-Zeitstempel: Date-Objekte und ISO-Strings
 *  müssen zeitlich verglichen werden, nicht über ihre Stringdarstellung. */
function timestampKey(value:unknown):number{
  const time=value instanceof Date?value.getTime():new Date(String(value)).getTime();
  return Number.isFinite(time)?time:0;
}

function revisionInput(tenantId:string,revision:IntegrityRevisionRow):RevisionIntegrityInput{
  return {
    tenant_id:tenantId,
    entry_id:String(revision.entry_id),
    revision_id:String(revision.id),
    revision_no:Number(revision.revision_no),
    created_at:isoTimestamp(revision.created_at),
    canonical_payload:{
      subject:revision.subject??null,
      reason:revision.revision_reason??null,
      category_id:revision.category_id,
      priority_id:revision.priority_id,
      content:revision.content,
      status:revision.status,
      authored_by:revision.authored_by,
      authored_session_id:revision.authored_session_id,
    },
    previous_revision_hash:revision.previous_revision_hash==null?null:String(revision.previous_revision_hash),
  };
}

function increment(counts:Record<WatchbookIntegrityStatus,number>,status:WatchbookIntegrityStatus){counts[status]++;}

/**
 * Prüft Entry- und Revisionshashketten in einem Durchlauf. Revisionen werden
 * einmalig nach Eintrag gruppiert und deterministisch sortiert; fehlerhafte
 * Revisionen werden nicht übersprungen oder durch spätere gültige verdeckt.
 */
export function checkWatchbookIntegrity(entries:IntegrityEntryRow[],revisions:IntegrityRevisionRow[],options:{tenantId:string;fullChain:boolean}){
  const counts:Record<WatchbookIntegrityStatus,number>={valid:0,invalid:0,unverifiable:0,missing_hash:0,hmac_unavailable:0};
  const issues:WatchbookIntegrityIssue[]=[];
  const byEntry=new Map<string,IntegrityRevisionRow[]>();
  for(const revision of revisions){
    const key=String(revision.entry_id);
    const list=byEntry.get(key)??[];
    list.push(revision);
    byEntry.set(key,list);
  }
  for(const list of byEntry.values())list.sort((a,b)=>Number(a.revision_no)-Number(b.revision_no)||timestampKey(a.created_at)-timestampKey(b.created_at)||String(a.id).localeCompare(String(b.id)));
  const orderedEntries=[...entries].sort((a,b)=>timestampKey(a.created_at)-timestampKey(b.created_at)||String(a.id).localeCompare(String(b.id)));
  const add=(kind:'entry'|'revision',id:string,status:Exclude<WatchbookIntegrityStatus,'valid'|'hmac_unavailable'>,reason:string,revisionNo?:number|null)=>{
    issues.push(kind==='revision'?{kind,id,status,reason,revision_no:revisionNo??null}:{kind,id,status,reason});
  };
  let previousEntry:string|null=null;
  for(const [entryIndex,entry] of orderedEntries.entries()){
    const value={site_id:entry.site_id,created_by:entry.created_by,created_session_id:entry.created_session_id,created_at:isoTimestamp(entry.created_at)};
    let status:WatchbookIntegrityStatus='valid';
    let reason:string|null=null;
    if(!entry.entry_hash||!entry.entry_content_hash){
      status='missing_hash';reason='missing_entry_hash';
    }else{
      const expected=hashChain(value,entry.previous_entry_hash??null,entry.entry_hmac_key_id??null);
      if(expected.contentHash!==entry.entry_content_hash||expected.chainHash!==entry.entry_hash){
        status='invalid';reason='hash_mismatch';
      }else if(options.fullChain&&entry.previous_entry_hash!==previousEntry){
        status='invalid';reason='chain_predecessor_mismatch';
      }else if(entry.previous_entry_hash===null&&options.fullChain&&entryIndex>0){
        status='unverifiable';reason='missing_historical_hash';
      }else if(!watchbookHashSecret){
        status='hmac_unavailable';reason='hmac_secret_unavailable';
      }else if(entry.entry_hmac===null){
        status='unverifiable';reason='missing_historical_hmac';
      }else if(expected.integrityHmac!==entry.entry_hmac){
        status='invalid';reason='hmac_mismatch';
      }
    }
    increment(counts,status);
    if(status!=='valid'&&status!=='hmac_unavailable')add('entry',String(entry.id),status,reason??status);
    if(options.fullChain)previousEntry=entry.entry_hash;
    let previousRevision:string|null=null;
    let expectedRevisionNo=1;
    for(const revision of byEntry.get(String(entry.id))??[]){
      let revStatus:WatchbookIntegrityStatus='valid';
      let revReason:string|null=null;
      if(!revision.revision_hash||!revision.canonical_payload_hash){
        revStatus='missing_hash';revReason='missing_revision_hash';
      }else{
        const result=verifyRevisionIntegrity(revisionInput(options.tenantId,revision),{
          canonical_payload_hash:revision.canonical_payload_hash,
          revision_hash:revision.revision_hash,
          hmac:revision.integrity_hmac,
          hmac_version:revision.hmac_version,
          hash_algorithm_version:revision.hash_algorithm_version,
          hmac_key_id:(revision.integrity_hmac_key_id??null) as string|null,
        });
        const hashesValid=result.expected.canonicalPayloadHash===revision.canonical_payload_hash
          && result.expected.revisionHash===revision.revision_hash;
        if(!result.valid&&hashesValid&&revision.integrity_hmac===null){
          revStatus='unverifiable';revReason='missing_historical_hmac';
        }else if(!result.valid){revStatus='invalid';revReason=result.reason??'hash_mismatch';}
        else if(Number(revision.revision_no)!==expectedRevisionNo){revStatus='invalid';revReason='revision_no_gap';}
        else if((revision.previous_revision_hash??null)!==previousRevision){
          revStatus=previousRevision===null&&Number(revision.revision_no)>1?'unverifiable':'invalid';
          revReason=revStatus==='unverifiable'?'missing_historical_revision_hash':'predecessor_mismatch';
        }else if(!watchbookHashSecret){
          revStatus='hmac_unavailable';revReason='hmac_secret_unavailable';
        }else if(revision.integrity_hmac===null){
          revStatus='unverifiable';revReason='missing_historical_hmac';
        }
      }
      increment(counts,revStatus);
      if(revStatus!=='valid'&&revStatus!=='hmac_unavailable')add('revision',String(revision.id),revStatus,revReason??revStatus,Number(revision.revision_no));
      expectedRevisionNo=Number(revision.revision_no)+1;
      previousRevision=revision.revision_hash??null;
    }
  }
  const blocking=issues.length>0;
  return {
    valid:!blocking,
    hashChainValid:!issues.some(issue=>issue.status==='invalid'||issue.status==='missing_hash'),
    authenticated:watchbookHashSecrets.length>0&&!blocking&&counts.hmac_unavailable===0&&counts.unverifiable===0,
    hmacAvailable:watchbookHashSecrets.length>0,
    checked_entries:orderedEntries.length,
    checked_revisions:revisions.length,
    invalid:issues.map(issue=>`${issue.kind}:${issue.id}`),
    issues,
    status_counts:counts,
  } satisfies WatchbookIntegritySummary;
}

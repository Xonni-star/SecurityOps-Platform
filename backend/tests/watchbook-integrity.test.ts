import {checkWatchbookIntegrity,computeRevisionIntegrity,hashChain,verifyHash,verifyRevisionIntegrity} from '../src/services/watchbook-integrity.js';

describe('watchbook integrity hashing',()=>{
  const value={entry_id:'entry',revision_no:1,content:'test',status:'open'};
  it('is deterministic and detects content changes',()=>{
    const first=hashChain(value,null);
    expect(verifyHash(value,null,first.contentHash,first.chainHash,first.integrityHmac)).toBe(true);
    expect(verifyHash({...value,content:'changed'},null,first.contentHash,first.chainHash,first.integrityHmac)).toBe(false);
  });
  it('binds each revision to its predecessor',()=>{
    const first=hashChain(value,null);
    const second=hashChain({...value,revision_no:2},first.chainHash);
    expect(second.chainHash).not.toBe(first.chainHash);
    expect(verifyHash({...value,revision_no:2},first.chainHash,second.contentHash,second.chainHash,second.integrityHmac)).toBe(true);
    expect(verifyHash({...value,revision_no:2},null,second.contentHash,second.chainHash,second.integrityHmac)).toBe(false);
  });
  it('keeps legacy hashes verifiable while v2 binds subject and reason',()=>{
    const input={tenant_id:'tenant',entry_id:'entry',revision_id:'revision',revision_no:1,created_at:'2026-11-29T00:00:00.000Z',canonical_payload:{category_id:'category',priority_id:'priority',content:'Tor geprüft',status:'open' as const,authored_by:'user',authored_session_id:'session',subject:'Tor',reason:'Korrektur'},previous_revision_hash:null};
    const legacy=computeRevisionIntegrity(input,'sha256-v1');
    const v2=computeRevisionIntegrity(input,'sha256-v2');
    expect(v2.revisionHash).not.toBe(legacy.revisionHash);
    expect(verifyRevisionIntegrity(input,{canonical_payload_hash:legacy.canonicalPayloadHash,revision_hash:legacy.revisionHash,hmac:legacy.hmac,hmac_version:legacy.hmacVersion,hash_algorithm_version:'sha256-v1'}).valid).toBe(true);
    expect(verifyRevisionIntegrity(input,{canonical_payload_hash:v2.canonicalPayloadHash,revision_hash:v2.revisionHash,hmac:v2.hmac,hmac_version:v2.hmacVersion,hash_algorithm_version:'sha256-v2'}).valid).toBe(true);
    expect(verifyRevisionIntegrity({...input,canonical_payload:{...input.canonical_payload,reason:'andere Korrektur'}},{canonical_payload_hash:v2.canonicalPayloadHash,revision_hash:v2.revisionHash,hmac:v2.hmac,hmac_version:v2.hmacVersion,hash_algorithm_version:'sha256-v2'}).valid).toBe(false);
  });
});

describe('gruppierte Integritätsprüfung',()=>{
  const tenantId='tenant';
  function makeEntry(index:number,previous:string|null,createdAt:string){
    const value={site_id:null,created_by:'user',created_session_id:'session',created_at:createdAt};
    const hash=hashChain(value,previous);
    return {
      id:`entry-${index}`,created_at:createdAt,site_id:null,created_by:'user',created_session_id:'session',
      previous_entry_hash:previous,entry_content_hash:hash.contentHash,entry_hash:hash.chainHash,entry_hmac:hash.integrityHmac,
    };
  }
  function makeRevision(entryId:string,revisionNo:number,previous:string|null,createdAt:string,content='Tor geprüft'){
    const input={
      tenant_id:tenantId,entry_id:entryId,revision_id:`revision-${entryId}-${revisionNo}`,revision_no:revisionNo,
      created_at:createdAt,
      canonical_payload:{subject:'Tor',reason:null,category_id:'category',priority_id:'priority',content,status:'open' as const,authored_by:'user',authored_session_id:'session'},
      previous_revision_hash:previous,
    };
    const integrity=computeRevisionIntegrity(input,'sha256-v2');
    return {
      ...input.canonical_payload,
      id:input.revision_id,entry_id:entryId,revision_no:revisionNo,created_at:createdAt,
      canonical_payload_hash:integrity.canonicalPayloadHash,revision_hash:integrity.revisionHash,
      integrity_hmac:integrity.hmac,hmac_version:integrity.hmacVersion,hash_algorithm_version:'sha256-v2',
      previous_revision_hash:previous,
    };
  }

  it('weist fehlende HMAC-Konfiguration aus statt eine Hashkette als HMAC auszugeben',()=>{
    const entry=makeEntry(1,null,'2026-11-29T10:00:00.000Z');
    const revision=makeRevision(entry.id,1,null,'2026-11-29T10:00:01.000Z');
    const result=checkWatchbookIntegrity([entry],[revision],{tenantId,fullChain:false});
    expect(result).toMatchObject({valid:true,hashChainValid:true,authenticated:false,hmacAvailable:false,checked_entries:1,checked_revisions:1});
    expect(result.status_counts.hmac_unavailable).toBe(2);
    expect(result.issues).toEqual([]);
  });

  it('verifiziert Hashes auch bei PostgreSQL-Date-Werten mit Millisekunden',()=>{
    const createdAt='2026-11-29T10:00:00.423Z';
    const entry=makeEntry(1,null,createdAt);
    const revision=makeRevision(entry.id,1,null,createdAt);
    const result=checkWatchbookIntegrity(
      [{...entry,created_at:new Date(createdAt)}],
      [{...revision,created_at:new Date(createdAt)}],
      {tenantId,fullChain:false},
    );
    expect(result).toMatchObject({valid:true,hashChainValid:true,checked_entries:1,checked_revisions:1});
    expect(result.issues).toEqual([]);
  });

  it('prüft die vollständige Kette bei PostgreSQL-Date-Werten chronologisch statt nach Wochentagsnamen',()=>{
    const firstAt='2026-11-29T23:00:00.000Z';
    const secondAt='2026-11-30T00:00:00.000Z';
    const first=makeEntry(1,null,firstAt);
    const second=makeEntry(2,first.entry_hash,secondAt);
    const result=checkWatchbookIntegrity(
      [{...second,created_at:new Date(secondAt)},{...first,created_at:new Date(firstAt)}],
      [],
      {tenantId,fullChain:true},
    );
    expect(result).toMatchObject({valid:true,hashChainValid:true,checked_entries:2,checked_revisions:0});
    expect(result.issues).toEqual([]);
  });

  it('meldet fehlende und abweichende Hashes deterministisch statt sie zu überspringen',()=>{
    const first=makeEntry(1,null,'2026-11-29T10:00:00.000Z');
    const second=makeEntry(2,first.entry_hash,'2026-11-29T11:00:00.000Z');
    const badEntry={...second,entry_hash:'tampered'};
    const revisions=[
      makeRevision(first.id,1,null,'2026-11-29T10:00:01.000Z'),
      makeRevision(badEntry.id,1,null,'2026-11-29T11:00:01.000Z'),
      makeRevision(badEntry.id,2,'missing','2026-11-29T11:00:02.000Z'),
      {...makeRevision(badEntry.id,3,'previous-hash','2026-11-29T11:00:03.000Z'),revision_hash:null,canonical_payload_hash:null},
    ];
    const result=checkWatchbookIntegrity([first,badEntry],revisions,{tenantId,fullChain:false});
    expect(result.valid).toBe(false);
    expect(result.hashChainValid).toBe(false);
    expect(result.issues.map(issue=>`${issue.kind}:${issue.status}:${issue.reason}`)).toEqual([
      'entry:invalid:hash_mismatch',
      'revision:invalid:predecessor_mismatch',
      'revision:missing_hash:missing_revision_hash',
    ]);
    expect(result.invalid).toEqual(['entry:entry-2','revision:revision-entry-2-2','revision:revision-entry-2-3']);
    expect(result.issues.map(issue=>`${issue.kind}:${'revision_no' in issue?issue.revision_no:'-'}:${issue.reason}`)).toEqual([
      'entry:-:hash_mismatch',
      'revision:2:predecessor_mismatch',
      'revision:3:missing_revision_hash',
    ]);
  });

  it('prüft einen größeren Bestand in einem Durchlauf ohne Revisionsverluste',()=>{
    const entries=[];const revisions=[];let previous:string|null=null;
    for(let index=1;index<=500;index++){
      const createdAt=new Date(Date.UTC(2026,10,29,0,index)).toISOString();
      const entry=makeEntry(index,previous,createdAt);
      entries.push(entry);
      revisions.push(makeRevision(entry.id,1,null,createdAt));
      previous=entry.entry_hash;
    }
    const result=checkWatchbookIntegrity(entries,revisions,{tenantId,fullChain:true});
    expect(result.checked_entries).toBe(500);
    expect(result.checked_revisions).toBe(500);
    expect(result.valid).toBe(true);
    expect(result.status_counts.hmac_unavailable).toBe(1000);
  });
});

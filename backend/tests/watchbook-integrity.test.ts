import {computeRevisionIntegrity,hashChain,verifyHash,verifyRevisionIntegrity} from '../src/services/watchbook-integrity.js';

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

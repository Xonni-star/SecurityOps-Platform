
process.env.NODE_ENV = 'test';
process.env.WATCHBOOK_HASH_SECRET = 'rotation-secret-a-0123456789abcdefghijklmnopqrstuvwxyz';
process.env.WATCHBOOK_HASH_SECRET_PREVIOUS = 'rotation-secret-b-0123456789abcdefghijklmnopqrstuvwxyz';

let watchbookHmacKeyId: any;
let hashChain: any;
let verifyHash: any;
let computeRevisionIntegrity: any;
let verifyRevisionIntegrity: any;

beforeAll(async () => {
  const mod = await import('../src/services/watchbook-integrity.js');
  watchbookHmacKeyId = mod.watchbookHmacKeyId;
  hashChain = mod.hashChain;
  verifyHash = mod.verifyHash;
  computeRevisionIntegrity = mod.computeRevisionIntegrity;
  verifyRevisionIntegrity = mod.verifyRevisionIntegrity;
});

describe('watchbook HMAC key rotation', () => {
  const secretA = process.env.WATCHBOOK_HASH_SECRET!;
  const secretB = process.env.WATCHBOOK_HASH_SECRET_PREVIOUS!;
  let keyIdA: string;
  let keyIdB: string;
  const value = {entry_id: 'entry', revision_no: 1, content: 'test', status: 'open'};

  beforeAll(() => {
    keyIdA = watchbookHmacKeyId(secretA)!;
    keyIdB = watchbookHmacKeyId(secretB)!;
  });

  it('uses the active key for new entries and revisions', () => {
    const entry = hashChain(value, null);
    expect(entry.integrityHmac).not.toBeNull();
    expect(verifyHash(value, null, entry.contentHash, entry.chainHash, entry.integrityHmac, keyIdA)).toBe(true);
    const revision = computeRevisionIntegrity({
      tenant_id: 'tenant', entry_id: 'entry', revision_id: 'revision', revision_no: 1,
      created_at: '2026-12-01T00:00:00.000Z', canonical_payload: {content: 'test'}, previous_revision_hash: null,
    }, 'sha256-v2', keyIdA);
    expect(verifyRevisionIntegrity({
      tenant_id: 'tenant', entry_id: 'entry', revision_id: 'revision', revision_no: 1,
      created_at: '2026-12-01T00:00:00.000Z', canonical_payload: {content: 'test'}, previous_revision_hash: null,
    }, {
      canonical_payload_hash: revision.canonicalPayloadHash, revision_hash: revision.revisionHash,
      hmac: revision.hmac, hmac_version: revision.hmacVersion, hash_algorithm_version: 'sha256-v2',
      hmac_key_id: keyIdA,
    }).valid).toBe(true);
  });

  it('keeps historical entries verifiable with their original key', () => {
    const historicalEntry = hashChain(value, null, keyIdB);
    expect(verifyHash(value, null, historicalEntry.contentHash, historicalEntry.chainHash, historicalEntry.integrityHmac, keyIdB)).toBe(true);
    expect(verifyHash(value, null, historicalEntry.contentHash, historicalEntry.chainHash, historicalEntry.integrityHmac, keyIdA)).toBe(false);
  });

  it('rejects unknown, missing and manipulated keys', () => {
    const entry = hashChain(value, null, keyIdA);
    expect(verifyHash(value, null, entry.contentHash, entry.chainHash, entry.integrityHmac, 'unknown-key')).toBe(false);
    expect(verifyHash(value, null, entry.contentHash, entry.chainHash, entry.integrityHmac, null)).toBe(false);
    expect(verifyHash(value, null, entry.contentHash, entry.chainHash, '0'.repeat(64), keyIdA)).toBe(false);
    expect(verifyHash({...value, content: 'changed'}, null, entry.contentHash, entry.chainHash, entry.integrityHmac, keyIdA)).toBe(false);
  });
});

import {describe,expect,it} from '@jest/globals';
import {mergeCorrection} from '../src/services/watchbook.js';
import {buildEntryFilter,entryFilters,likePattern} from '../src/routes/watchbook.js';

const userId='11111111-1111-4111-8111-111111111111';
const siteId='22222222-2222-4222-8222-222222222222';
const categoryId='33333333-3333-4333-8333-333333333333';
function request(permissions:string[],siteIds:string[]=[],permissionGrants?:unknown[]){
  return {user:{id:userId,tenantId:'tenant-1',email:'test@example.test',role:'employee',permissions,permissionGrants,siteIds,isSystemAdmin:false}} as never;
}

describe('watchbook append-only contracts',()=>{
  const current={categoryId:'category-1',priorityId:'priority-1',content:'Tor geprüft',status:'open' as const};
  it('merges a correction without mutating the prior revision',()=>{
    const next=mergeCorrection(current,{content:'Tor und Zaun geprüft',status:'closed'});
    expect(next).toEqual({...current,content:'Tor und Zaun geprüft',status:'closed'});
    expect(current).toEqual({categoryId:'category-1',priorityId:'priority-1',content:'Tor geprüft',status:'open'});
  });
  it('rejects reopening a closed revision',()=>{
    expect(()=>mergeCorrection({...current,status:'closed'},{status:'open'})).toThrow('nicht wieder geöffnet');
  });
  it('rejects empty corrected content',()=>{
    expect(()=>mergeCorrection(current,{content:'   '})).toThrow('darf nicht leer sein');
  });
  it('exposes an invalid state transition reason code to clients',()=>{
    try{mergeCorrection({...current,status:'closed'},{status:'open'});throw new Error('expected error');}
    catch(error){expect((error as {reason_code?:string}).reason_code).toBe('WATCHBOOK_INVALID_STATE_TRANSITION');}
  });
});

describe('watchbook query contracts',()=>{
  it('parses defaults and rejects manipulated pagination',()=>{
    expect(entryFilters.parse({})).toMatchObject({sort:'date',dir:'desc',page:1,pageSize:25});
    expect(()=>entryFilters.parse({page:0})).toThrow();
    expect(()=>entryFilters.parse({pageSize:201})).toThrow();
  });
  it('escapes wildcard characters in free-text searches',()=>{
    expect(likePattern('50%_Tor')).toBe('%50\\%\\_Tor%');
  });
  it('combines all tenant filters with parameterised SQL',()=>{
    const filters=entryFilters.parse({from:'2026-11-01',to:'2026-11-28',site_id:siteId,category_id:categoryId,priority_code:'critical',status:'open',q:'Tor'});
    const result=buildEntryFilter(request(['watchbook:read']),filters);
    expect(result.where).toContain("(e.created_at AT TIME ZONE 'Europe/Berlin')::date >= $2::date");
    expect(result.where).toContain('e.site_id=$4');
    expect(result.where).toContain('r.category_id=$5');
    expect(result.where).toContain('p.code=$6');
    expect(result.where).toContain('r.status=$7');
    expect(result.where).toContain('r.subject ILIKE');
    expect(result.where).toContain('r.content ILIKE');
    expect(result.where).toContain("COALESCE(r.revision_reason,'') ILIKE");
    expect(result.params).toContain('%Tor%');
  });
  it('restricts site-scoped readers to assigned objects',()=>{
    const result=buildEntryFilter(request([], [siteId],[{code:'watchbook:read',scope:'site'}]),entryFilters.parse({}));
    expect(result.where).toContain('e.site_id=ANY($2::uuid[])');
    expect(result.params[1]).toEqual([siteId]);
  });
  it('restricts own-scoped readers to their own entries',()=>{
    const result=buildEntryFilter(request([], [],[{code:'watchbook:read',scope:'own'}]),entryFilters.parse({}));
    expect(result.where).toContain('e.created_by=$2');
    expect(result.params).toContain(userId);
  });
});

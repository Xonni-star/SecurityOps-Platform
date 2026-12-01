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
  it('validates the professional filter and sort set',()=>{
    expect(entryFilters.parse({corrected:'true',sort:'updated',pageSize:100})).toMatchObject({corrected:'true',sort:'updated',pageSize:100});
    expect(()=>entryFilters.parse({sort:'created_at;DROP TABLE users'})).toThrow();
    expect(()=>entryFilters.parse({corrected:'maybe'})).toThrow();
  });
  it('filters corrected entries and keeps a stable second sort key',async()=>{
    const corrected=await buildEntryFilter(request(['watchbook:read']),entryFilters.parse({corrected:'true',created_by:userId,sort:'updated',dir:'asc'}));
    expect(corrected.where).toContain('(r.revision_no>1 OR correction.corrected_at IS NOT NULL)');
    expect(corrected.where).toContain('r.authored_by=$2');
    expect(corrected.orderBy).toBe('ORDER BY GREATEST(e.created_at,r.created_at) ASC, e.id ASC');
    const uncorrected=await buildEntryFilter(request(['watchbook:read']),entryFilters.parse({corrected:'false'}));
    expect(uncorrected.where).toContain('(r.revision_no=1 AND correction.corrected_at IS NULL)');
    const sites=await buildEntryFilter(request(['watchbook:read']),entryFilters.parse({sort:'site',dir:'desc'}));
    expect(sites.orderBy).toBe('ORDER BY s.name DESC NULLS LAST, e.id DESC');
  });
  it('escapes wildcard characters in free-text searches',()=>{
    expect(likePattern('50%_Tor')).toBe('%50\\%\\_Tor%');
  });
  it('combines all tenant filters with parameterised SQL',async()=>{
    const filters=entryFilters.parse({from:'2026-11-01',to:'2026-11-28',site_id:siteId,category_id:categoryId,priority_code:'critical',status:'open',q:'Tor'});
    const result=await buildEntryFilter(request(['watchbook:read']),filters);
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
  it('restricts site-scoped readers to assigned objects',async()=>{
    const result=await buildEntryFilter(request([], [siteId],[{code:'watchbook:read',scope:'site'}]),entryFilters.parse({}));
    expect(result.where).toContain('e.site_id=ANY($2::uuid[])');
    expect(result.params[1]).toEqual([siteId]);
  });
  it('restricts own-scoped readers to their own entries',async()=>{
    const result=await buildEntryFilter(request([], [],[{code:'watchbook:read',scope:'own'}]),entryFilters.parse({}));
    expect(result.where).toContain('e.created_by=$2');
    expect(result.params).toContain(userId);
  });
});

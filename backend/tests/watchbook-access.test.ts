import {beforeEach,describe,expect,it,jest} from '@jest/globals';

const queryMock=jest.fn();
jest.unstable_mockModule('../src/db/pool.js',()=>({
  query:queryMock,
}));

const {
  authorizeMeasureAssignee,
  authorizeWatchbookCreate,
  authorizeWatchbookEntryAccess,
  resolveWatchbookScope,
} = await import('../src/services/watchbook-access.js');

const tenant='00000000-0000-4000-8000-00000000000a';
const userId='00000000-0000-4000-8000-000000000001';
const siteId='00000000-0000-4000-8000-0000000000aa';
const entryId='00000000-0000-4000-8000-0000000000cc';

function request(grants:{code:string;scope:string}[]){
  return {
    user:{
      id:userId,tenantId:tenant,email:'guard@example.invalid',role:'admin',
      permissions:[],permissionGrants:grants,siteIds:[siteId],isSystemAdmin:false,
    },
  } as never;
}

function clientReturning(rows:unknown[]){
  const query=jest.fn().mockResolvedValue({rows,rowCount:rows.length});
  return {query};
}

function entryRow(overrides:Record<string,unknown>={}){
  return {
    id:entryId,tenant_id:tenant,site_id:null,created_by:userId,last_authored_by:null,revision_no:1,
    ...overrides,
  };
}

function denies(){
  return queryMock.mock.calls.some(call=>String(call[0]).includes('INSERT INTO audit_events')
    && JSON.stringify(call[1]??[]).includes('denied'));
}

beforeEach(()=>{queryMock.mockReset();});

describe('zentrale Wachbuch-Autorisierung',()=>{
  it('verweigert reinen Standortberechtigungen Einträge ohne Objekt',async()=>{
    const client=clientReturning([entryRow({site_id:null,created_by:'other-user'})]);
    await expect(authorizeWatchbookEntryAccess(
      request([{code:'watchbook:read',scope:'site'}]),entryId,'read',client,
    )).rejects.toMatchObject({status:403,reason_code:'WATCHBOOK_FORBIDDEN'});
    expect(denies()).toBe(true);
  });

  it('erlaubt Mandantenberechtigungen Einträge ohne Objekt',async()=>{
    const client=clientReturning([entryRow({site_id:null,created_by:'other-user'})]);
    const result=await authorizeWatchbookEntryAccess(
      request([{code:'watchbook:read',scope:'tenant'}]),entryId,'read',client,
    );
    expect(result.entry.id).toBe(entryId);
  });

  it('verweigert own-Zugriff auf fremde Einträge, auch ohne Objekt',async()=>{
    const client=clientReturning([entryRow({created_by:'other-user'})]);
    await expect(authorizeWatchbookEntryAccess(
      request([{code:'watchbook:read',scope:'own'}]),entryId,'read',client,
    )).rejects.toMatchObject({status:403});
  });

  it('erlaubt own-Zugriff auf den eigenen Eintrag ohne Objekt',async()=>{
    const client=clientReturning([entryRow({created_by:userId})]);
    const result=await authorizeWatchbookEntryAccess(
      request([{code:'watchbook:read',scope:'own'}]),entryId,'read',client,
    );
    expect(result.scope).toBe('own');
  });

  it('behandelt die letzte Autorin nicht als Ownership-Ersatz',async()=>{
    const client=clientReturning([entryRow({created_by:'other-user',last_authored_by:userId})]);
    await expect(authorizeWatchbookEntryAccess(
      request([{code:'watchbook:read',scope:'own'}]),entryId,'read',client,
    )).rejects.toMatchObject({status:403});
  });

  it('verwendet für Korrekturen eine sperrende Eintragsabfrage',async()=>{
    const client=clientReturning([entryRow()]);
    await authorizeWatchbookEntryAccess(
      request([{code:'watchbook:correct',scope:'tenant'}]),entryId,'correct',client,{lock:true},
    );
    expect(String(client.query.mock.calls[0]?.[0])).toContain('FOR UPDATE OF e');
  });

  it('behandelt fremde oder nicht vorhandene Einträge als 404',async()=>{
    const client=clientReturning([]);
    await expect(authorizeWatchbookEntryAccess(
      request([{code:'watchbook:read',scope:'tenant'}]),entryId,'read',client,
    )).rejects.toMatchObject({status:404,reason_code:'WATCHBOOK_ENTRY_NOT_FOUND'});
  });

  it('erlaubt keine Neuanlage ohne Objekt mit reiner Standortberechtigung',async()=>{
    await expect(authorizeWatchbookCreate(
      request([{code:'watchbook:write',scope:'site'}]),null,
    )).rejects.toMatchObject({status:403,reason_code:'WATCHBOOK_FORBIDDEN'});
    expect(denies()).toBe(true);
  });

  it('erlaubt Neuanlage ohne Objekt mit Mandantenberechtigung',async()=>{
    await expect(authorizeWatchbookCreate(
      request([{code:'watchbook:write',scope:'tenant'}]),null,
    )).resolves.toMatchObject({scope:'tenant'});
  });

  it('verwendet die dedizierte Integritätsberechtigung',async()=>{
    expect(()=>resolveWatchbookScope(
      request([{code:'watchbook:read',scope:'tenant'}]),'integrity',
    )).toThrow('Unzureichende Berechtigungen');
    expect(resolveWatchbookScope(
      request([{code:'watchbook:integrity:read',scope:'tenant'}]),'integrity',
    ).scope).toBe('tenant');
  });

  it('erlaubt Maßnahmen-Zuweisungen nur an Benutzer desselben Mandanten',async()=>{
    const client=clientReturning([{id:'other-user'}]);
    await expect(authorizeMeasureAssignee(
      request([{code:'watchbook:write',scope:'tenant'}]),siteId,'other-user',client,
    )).resolves.toBeUndefined();
    expect(String(client.query.mock.calls[0]?.[0])).toContain('FROM users WHERE tenant_id=$1 AND id=$2');
    expect(client.query.mock.calls[0]?.[1]).toEqual([tenant,'other-user']);
  });

  it('verweigert Maßnahmen-Zuweisungen außerhalb des Standortes',async()=>{
    const client=clientReturning([]);
    await expect(authorizeMeasureAssignee(
      request([{code:'watchbook:write',scope:'site'}]),siteId,'other-user',client,
    )).rejects.toMatchObject({status:403,reason_code:'WATCHBOOK_FORBIDDEN'});
    expect(denies()).toBe(true);
  });

  it('erlaubt im own-Scope nur die Selbstzuweisung',async()=>{
    const client=clientReturning([]);
    await expect(authorizeMeasureAssignee(
      request([{code:'watchbook:write',scope:'own'}]),siteId,userId,client,
    )).resolves.toBeUndefined();
    await expect(authorizeMeasureAssignee(
      request([{code:'watchbook:write',scope:'own'}]),siteId,'other-user',client,
    )).rejects.toMatchObject({status:403});
  });
});

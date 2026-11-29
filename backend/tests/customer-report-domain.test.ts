import {describe,expect,it,jest} from '@jest/globals';

const queryMock=jest.fn();
jest.unstable_mockModule('../src/db/pool.js',()=>({
  query:queryMock,
  withTransaction:async(work:(client:unknown)=>Promise<unknown>)=>work({query:queryMock}),
  withLoginContext:async(_value:string,work:()=>Promise<unknown>)=>work(),
  withSessionContext:async(_value:string,work:()=>Promise<unknown>)=>work(),
  withTenantContext:async(_value:string,work:()=>Promise<unknown>)=>work(),
}));

const {
  MAX_CUSTOMER_REPORT_ROWS,customerReportBerlinDateTime,customerReportCsvLines,
  customerReportDayRange,customerReportFilterResponse,
  customerReportFingerprint,customerReportSnapshotFingerprint,customerReportSummary,
  customerReportTextLines,checkCustomerReportIntegrity,isCustomerReportKind,
}=await import('../src/services/customer-report-domain.js');

const row={
  id:'row-1',occurred_at:'2026-11-05T10:00:00.000Z',site_id:'site-1',site_name:'Nordgebäude',
  category:'Einsatz',label:'Tor 1',status:'Abgeschlossen',metric:1,
};

describe('customer-report-domain',()=>{
  it('bildet Kalendertagsgrenzen in Europe/Berlin auch über die Sommerzeitumstellung',()=>{
    const winter=customerReportDayRange({from:'2026-01-15',to:'2026-01-15'});
    expect(winter.from.toISOString()).toBe('2026-01-14T23:00:00.000Z');
    expect(winter.to.toISOString()).toBe('2026-01-15T22:59:59.000Z');

    const summer=customerReportDayRange({from:'2026-07-15',to:'2026-07-15'});
    expect(summer.from.toISOString()).toBe('2026-07-14T22:00:00.000Z');
    expect(summer.to.toISOString()).toBe('2026-07-15T21:59:59.000Z');
  });

  it('kennt genau die vier zulässigen Nachweisarten',()=>{
    for(const kind of ['control-walks','watchbook','alarms','incidents'])expect(isCustomerReportKind(kind)).toBe(true);
    expect(isCustomerReportKind('dms')).toBe(false);
  });

  it('liefert Filter durchgehend in snake_case mit Berliner Zeitzone',()=>{
    const filter=customerReportFilterResponse(
      {from:'2026-11-01',to:'2026-11-28',q:'Tor',sort:'label',order:'asc'},
      {fromDay:'2026-11-01',toDay:'2026-11-28'},2,25,51,
    );
    expect(filter).toEqual(expect.objectContaining({
      page:2,page_size:25,page_count:3,total:51,sort:'label',order:'asc',
      timezone:'Europe/Berlin',
    }));
    expect(filter).not.toHaveProperty('pageSize');
  });

  it('bildet einen deterministischen Fingerprint aus Filtern und freigegebener Datenbasis',()=>{
    const filters={from:'2026-11-01',to:'2026-11-28',site_id:'site-1'};
    const first=customerReportFingerprint('incidents',filters,[row]);
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(customerReportFingerprint('incidents',filters,[row])).toBe(first);
    expect(customerReportFingerprint('incidents',filters,[{...row,status:'Offen'}])).not.toBe(first);
  });

  it('bleibt der Fingerprint nach jsonb-Speicherung mit umsortierten Schlüsseln stabil',()=>{
    const filters={from:'2026-11-01',to:'2026-11-28',site_id:'site-1'};
    const meta={snapshotAt:'2026-11-28T10:00:00.000Z',dataVersion:'2026-11-28T09:00:00.000Z',
      allowedSiteIds:['site-1'],exportVersion:2,
      comparison:{available:true,current_total:1,previous_total:2,change_percent:-50,direction:'down',note:null}};
    const fingerprint=customerReportSnapshotFingerprint('incidents',filters,[row],meta);
    const reorderedRow=Object.fromEntries(Object.entries(row).reverse());
    const reorderedComparison=Object.fromEntries(Object.entries(meta.comparison).reverse());
    expect(customerReportSnapshotFingerprint('incidents',filters,[reorderedRow],{
      ...meta,comparison:reorderedComparison,
    })).toBe(fingerprint);
    expect(checkCustomerReportIntegrity({
      kind:'incidents',filters,rows:[reorderedRow],row_count:1,fingerprint,
      fingerprint_version:2,snapshot_at:new Date(meta.snapshotAt),data_version:meta.dataVersion,
      allowed_site_ids:meta.allowedSiteIds,comparison:JSON.stringify(reorderedComparison),
    })).toEqual(expect.objectContaining({valid:true}));
  });

  it('exportiert Deutsch mit Semikolon und ohne vertrauliche Felder',()=>{
    const csv=customerReportCsvLines([row]);
    expect(csv[0]).toBe('"Referenz";"Zeitpunkt (Europe/Berlin)";"Objekt";"Kategorie";"Bezeichnung";"Status";"Kennzahl"');
    expect(csv[1]).toContain('05.11.2026');
    expect(csv.join('\n')).not.toContain('author_email');
    const text=customerReportTextLines('Nachweisbericht','incidents',{from:'2026-11-01',to:'2026-11-28'},[row]);
    expect(text.join('\n')).toContain('keine Zertifizierungs- oder Rechtsaussage');
    expect(text.join('\n')).not.toContain('description');
  });

  it('formatiert Tabellenzeitpunkte in Europe/Berlin',()=>{
    expect(customerReportBerlinDateTime('2026-11-05T23:30:00.000Z')).toBe('06.11.2026, 00:30 Uhr');
  });

  it('zählt nur vollständig zugeordnete Nachweise zur Vollständigkeit',()=>{
    expect(customerReportSummary([row]).completeness_percent).toBe(100);
    expect(customerReportSummary([{...row,site_id:null}]).completeness_percent).toBe(0);
    expect(customerReportSummary([row,{...row,id:'row-2',site_id:null}])).toEqual(expect.objectContaining({
      total:2,completeness_percent:50,
    }));
  });

  it('erkennt doppelte Datensatz-IDs als Integritätsverletzung',()=>{
    const rows=[row,{...row,id:'row-1',status:'Offen'}];
    const fingerprint=customerReportFingerprint('incidents',{},rows);
    expect(checkCustomerReportIntegrity({kind:'incidents',filters:{},rows,row_count:2,fingerprint}))
      .toEqual(expect.objectContaining({valid:false,reason:expect.stringContaining('doppelte Datensatz-IDs')}));
  });

  it('verwirft Snapshots oberhalb der Grenze von 5.000 Datensätzen ohne Kürzung',()=>{
    const rows=Array.from({length:MAX_CUSTOMER_REPORT_ROWS+1},(_,index)=>({...row,id:`row-${index}`}));
    const fingerprint=customerReportSnapshotFingerprint('incidents',{},rows);
    const integrity=checkCustomerReportIntegrity({kind:'incidents',filters:{},rows,
      row_count:rows.length,fingerprint,fingerprint_version:2});
    expect(integrity).toEqual(expect.objectContaining({
      valid:false,row_count:MAX_CUSTOMER_REPORT_ROWS+1,
      reason:expect.stringContaining('5.000'),
    }));
  });
});

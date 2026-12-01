import type {QueryResult} from 'pg';
import {beforeEach,describe,expect,it,jest} from '@jest/globals';

/*
 * P5 – Reporting Center: reine Serviceregeln ohne Datenbank.
 * Geprüft werden Typen A–H, Vorlagen-Normalisierung, Kunden-Allowlist,
 * DST-korrekte Zeitplanung, Idempotenz und der Dashboard-SQL-Vertrag.
 */
const queryMock=jest.fn();
jest.unstable_mockModule('../src/db/pool.js',()=>({
  query:queryMock,
  withTransaction:async(work:(client:unknown)=>Promise<unknown>)=>work({query:queryMock}),
  withLoginContext:async(_value:string,work:()=>Promise<unknown>)=>work(),
  withSessionContext:async(_value:string,work:()=>Promise<unknown>)=>work(),
  withTenantContext:async(_value:string,work:()=>Promise<unknown>)=>work(),
}));

const {
  CUSTOMER_REPORT_SECTION_KEYS,CUSTOMER_REPORT_TYPES,CUSTOMER_REPORT_TYPE_SLUGS,
  customerReportContentHash,customerReportDashboard,customerReportIdempotencyKey,
  customerReportNumber,customerReportPayloadIsSafe,customerReportPeriod,
  customerReportSafeRelease,customerReportSafeRow,customerReportTemplateSnapshot,
  customerReportType,customerReportTypeLabel,defaultCustomerReportTemplate,
  isCustomerReportType,nextCustomerReportRun,normalizeCustomerReportTemplate,
  recordCustomerReportDelivery,zonedInstant,
}=await import('../src/services/customer-reporting-center.js');

const tenant='00000000-0000-4000-8000-00000000000a';
const siteId='00000000-0000-4000-8000-0000000000aa';
const releaseId='00000000-0000-4000-8000-0000000000bb';
const summary={
  total:2,closed:1,open:1,notable:0,by_status:{Abgeschlossen:1},by_category:{Einsatz:1},
  by_site:{Nordgebäude:2},completeness_percent:100,completeness_note:null,
};

function result<T extends Record<string,unknown>>(rows:T[]):QueryResult<Record<string,unknown>>{
  return {rows,rowCount:rows.length,command:'SELECT',oid:0,fields:[]} as unknown as QueryResult<Record<string,unknown>>;
}

beforeEach(()=>{queryMock.mockReset();});

describe('P5 Berichtstypen A–H',()=>{
  it('kennt genau die acht dokumentierten Typen mit stabilen Codes',()=>{
    expect(CUSTOMER_REPORT_TYPE_SLUGS).toHaveLength(8);
    expect(CUSTOMER_REPORT_TYPES.map(type=>type.code)).toEqual(['A','B','C','D','E','F','G','H']);
    expect(CUSTOMER_REPORT_TYPES.map(type=>type.slug)).toEqual([...CUSTOMER_REPORT_TYPE_SLUGS]);
  });

  it('nutzt ausschließlich belegte Datenquellen',()=>{
    for(const type of CUSTOMER_REPORT_TYPES){
      expect(['combined','incidents','measures','handovers']).toContain(type.source_kind);
      expect(type.default_sections.every(section=>CUSTOMER_REPORT_SECTION_KEYS.includes(section))).toBe(true);
    }
  });

  it('liefert deutsche Labels und fällt bei unbekanntem Typ nicht auf erfundene Inhalte zurück',()=>{
    expect(isCustomerReportType('daily')).toBe(true);
    expect(isCustomerReportType('unknown')).toBe(false);
    expect(customerReportTypeLabel('shift_handover')).toBe('Schichtübergabebericht');
    expect(customerReportType('unknown').slug).toBe('daily');
  });
});

describe('P5 Vorlagen',()=>{
  it('normalisiert Branding, Farben, Kontakt und begrenzt Logos auf PNG',()=>{
    const config=normalizeCustomerReportTemplate({
      branding:{
        company_name:'  Nordlicht GmbH  ',primary_color:'#ABCDEF',accent_color:'rot',
        header_text:'Kopf',footer_text:'',contact_name:'Erika Muster',
        contact_email:'nicht-gueltig',logo_data_url:'data:image/jpeg;base64,AAA',
      },
      sections:['summary','summary','evidence','unbekannt'],
    });
    expect(config.branding.company_name).toBe('Nordlicht GmbH');
    expect(config.branding.primary_color).toBe('#abcdef');
    expect(config.branding.accent_color).toBe('#0e7c78');
    expect(config.branding.footer_text.length).toBeGreaterThan(0);
    expect(config.branding.contact_email).toBe('');
    expect(config.branding.logo_data_url).toBeNull();
    expect(config.sections).toEqual(['summary','evidence']);
  });

  it('akzeptiert ein begrenztes PNG-Logo als Data-URL',()=>{
    const logo='data:image/png;base64,iVBORw0KGgo=';
    const config=normalizeCustomerReportTemplate({branding:{logo_data_url:logo}});
    expect(config.branding.logo_data_url).toBe(logo);
  });

  it('erstellt Standardabschnitte je Typ ohne geteilte Referenzen',()=>{
    const first=defaultCustomerReportTemplate('monthly');
    const second=defaultCustomerReportTemplate('monthly');
    first.sections.push('signature');
    expect(second.sections).not.toContain('signature');
    expect(second.sections).toEqual(customerReportType('monthly').default_sections);
  });

  it('friert eine Vorlagenkopie mit Version und Typ ein',()=>{
    const snapshot=customerReportTemplateSnapshot({
      id:'tpl-1',name:' Monatsbericht ',version:4,report_type:'monthly',
      branding:{company_name:'Nordlicht'},sections:['summary','site'],
    });
    expect(snapshot).toEqual(expect.objectContaining({
      id:'tpl-1',name:'Monatsbericht',version:4,report_type:'monthly',sections:['summary','site'],
    }));
  });
});

describe('P5 Kunden-Allowlist',()=>{
  const row={
    id:'secret-id',occurred_at:'2026-11-05T10:00:00.000Z',site_id:siteId,site_name:'Nordgebäude',
    category:'Einsatz',label:'Tor 1',status:'Abgeschlossen',metric:1,
    employee_name:'Max Muster',internal_note:'intern',fingerprint:'abc',
  };

  it('reduziert Zeilen auf die kundenfähigen Felder',()=>{
    const safe=customerReportSafeRow(row as never);
    expect(Object.keys(safe).sort()).toEqual(['category','label','metric','occurred_at','site_name','status']);
    expect(JSON.stringify(safe)).not.toContain('Max Muster');
    expect(JSON.stringify(safe)).not.toContain('fingerprint');
  });

  it('liefert für Kunden nur Whitelist-Felder ohne technische Integrität',()=>{
    const safe=customerReportSafeRelease({
      ...row,id:releaseId,title:'Tagesbericht',report_type:'daily',kind:'combined',
      customer_id:'cust-1',customer_name:'Nordlicht GmbH',report_number:'KB-20261130-A-001',
      version_no:2,from:'2026-11-29',to:'2026-11-29',status:'approved',
      fingerprint:'geheim',integrity_status:'gueltig',approved_by:'user-1',tenant_id:tenant,
    },[row as never],summary);
    expect(safe).toEqual(expect.objectContaining({
      id:releaseId,report_type:'daily',report_type_label:'Tagesbericht',
      customer_name:'Nordlicht GmbH',version_no:2,status:'approved',row_count:1,
    }));
    expect(safe).not.toHaveProperty('fingerprint');
    expect(safe).not.toHaveProperty('integrity_status');
    expect(safe).not.toHaveProperty('tenant_id');
    expect(customerReportPayloadIsSafe(safe)).toBe(true);
  });

  it('erkennt verbotene interne Schlüssel rekursiv',()=>{
    expect(customerReportPayloadIsSafe({rows:[{label:'ok'}]})).toBe(true);
    expect(customerReportPayloadIsSafe({meta:{fingerprint:'x'}})).toBe(false);
    expect(customerReportPayloadIsSafe({list:[{employee_name:'X'}]})).toBe(false);
    expect(customerReportPayloadIsSafe({document_id:'x'})).toBe(false);
  });
});

describe('P5 Zeiträume und Zeitzonen',()=>{
  it('berechnet den Vortag in Europe/Berlin',()=>{
    expect(customerReportPeriod('previous_day',new Date('2026-11-30T23:30:00.000Z')))
      .toEqual({from:'2026-11-30',to:'2026-11-30'});
  });

  it('berechnet Vorwoche, Vormonat und laufenden Monat korrekt',()=>{
    const reference=new Date('2026-01-05T12:00:00.000Z');
    expect(customerReportPeriod('previous_week',reference)).toEqual({from:'2025-12-29',to:'2026-01-04'});
    expect(customerReportPeriod('previous_month',reference)).toEqual({from:'2025-12-01',to:'2025-12-31'});
    expect(customerReportPeriod('current_period',reference)).toEqual({from:'2026-01-01',to:'2026-01-05'});
    expect(customerReportPeriod('rolling_30d',new Date('2026-11-30T12:00:00.000Z')))
      .toEqual({from:'2026-11-01',to:'2026-11-30'});
  });

  it('wandelt Wandzeit in einen exakten Zeitpunkt um',()=>{
    expect(zonedInstant(2026,11,30,9,0).toISOString()).toBe('2026-11-30T08:00:00.000Z');
    expect(zonedInstant(2026,7,1,9,0).toISOString()).toBe('2026-07-01T07:00:00.000Z');
  });

  it('plant den nächsten Lauf strikt nach dem Referenzzeitpunkt',()=>{
    const daily=nextCustomerReportRun({frequency:'daily',hour:8,minute:0},new Date('2026-11-30T06:00:00.000Z'));
    expect(daily.toISOString()).toBe('2026-11-30T07:00:00.000Z');
    const later=nextCustomerReportRun({frequency:'daily',hour:8,minute:0},new Date('2026-11-30T08:00:00.000Z'));
    expect(later.toISOString()).toBe('2026-12-01T07:00:00.000Z');
  });

  it('bleibt über die Sommerzeitumstellung DST-korrekt',()=>{
    // 29.03.2026: 02:00 → 03:00 Europe/Berlin.
    const spring=nextCustomerReportRun({frequency:'daily',hour:9,minute:0},new Date('2026-03-28T12:00:00.000Z'));
    expect(spring.toISOString()).toBe('2026-03-29T07:00:00.000Z');
    const autumn=nextCustomerReportRun({frequency:'daily',hour:9,minute:0},new Date('2026-10-24T12:00:00.000Z'));
    expect(autumn.toISOString()).toBe('2026-10-25T08:00:00.000Z');
  });

  it('plant wöchentliche und monatliche Läufe',()=>{
    const weekly=nextCustomerReportRun({frequency:'weekly',weekday:1,hour:8,minute:0},
      new Date('2026-11-30T12:00:00.000Z'));
    expect(weekly.toISOString()).toBe('2026-12-07T07:00:00.000Z');
    const monthly=nextCustomerReportRun({frequency:'monthly',day_of_month:31,hour:8,minute:0},
      new Date('2026-02-10T12:00:00.000Z'));
    expect(monthly.toISOString()).toBe('2026-02-28T07:00:00.000Z');
  });
});

describe('P5 Idempotenz, Nummern und Inhaltshash',()=>{
  it('erzeugt einen eindeutigen Laufschlüssel je Zeitraum',()=>{
    const key=customerReportIdempotencyKey('sched-1',{from:'2026-11-01',to:'2026-11-30'});
    expect(key).toBe('sched-1:2026-11-01:2026-11-30');
    expect(customerReportIdempotencyKey('sched-1',{from:'2026-12-01',to:'2026-12-31'})).not.toBe(key);
  });

  it('formatiert die Berichtsnummer aus Typ, Version und Datum',()=>{
    expect(customerReportNumber('daily',3,new Date('2026-11-30T12:00:00.000Z')))
      .toBe('KB-20261130-A-003');
    expect(customerReportNumber('monthly',1,new Date('2026-11-30T12:00:00.000Z')))
      .toBe('KB-20261130-C-001');
  });

  it('hasht PDF-Inhalte stabil',()=>{
    expect(customerReportContentHash(Buffer.from('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('P5 Dashboard',()=>{
  it('aggregiert ausschließlich echte Zähler und Scope',async()=>{
    queryMock
      .mockResolvedValueOnce(result([{
        total:12,drafts:3,in_review:2,approved:4,sent:2,archived:1,
        last_created_at:'2026-11-30T08:00:00.000Z',
      }]))
      .mockResolvedValueOnce(result([{status:'draft',total:3},{status:'approved',total:4}]))
      .mockResolvedValueOnce(result([{report_type:'daily',total:7},{report_type:'monthly',total:5}]))
      .mockResolvedValueOnce(result([{scheduled:5,overdue:1}]))
      .mockResolvedValueOnce(result([{total:2}]));
    const dashboard=await customerReportDashboard(tenant,[siteId]);
    expect(dashboard).toEqual(expect.objectContaining({
      total:12,drafts:3,in_review:2,approved:4,sent:2,archived:1,
      failed:2,scheduled:5,overdue:1,last_created_at:'2026-11-30T08:00:00.000Z',
      by_status:{draft:3,approved:4},by_type:{daily:7,monthly:5},
    }));
    const firstSql=String(queryMock.mock.calls[0][0]);
    expect(firstSql).toContain("status='sent'");
    expect(firstSql).toContain('allowed_site_ids && $2::uuid[]');
    expect(queryMock.mock.calls[0][1]).toEqual([tenant,[siteId]]);
  });

  it('liefert bei leerem Mandanten keine erfundenen Kennzahlen',async()=>{
    queryMock
      .mockResolvedValueOnce(result([]))
      .mockResolvedValueOnce(result([]))
      .mockResolvedValueOnce(result([]))
      .mockResolvedValueOnce(result([]))
      .mockResolvedValueOnce(result([]));
    const dashboard=await customerReportDashboard(tenant,null);
    expect(dashboard.total).toBe(0);
    expect(dashboard.last_created_at).toBeNull();
    expect(dashboard.by_status).toEqual({});
  });
});

describe('P5 Versandhistorie',()=>{
  it('speichert Kanal, Empfänger, Status und Fehler gekürzt',async()=>{
    queryMock.mockResolvedValueOnce(result([{
      id:'delivery-1',status:'failed',channel:'email',created_at:'2026-11-30T08:00:00.000Z',sent_at:null,
    }]));
    const delivery=await recordCustomerReportDelivery({
      tenantId:tenant,releaseId,channel:'email',recipient:'kunde@example.invalid',
      status:'failed',error:'x'.repeat(600),requestedBy:'user-1',metadata:{attempt:1},
    });
    expect(delivery).toEqual(expect.objectContaining({id:'delivery-1',status:'failed',channel:'email'}));
    const values=queryMock.mock.calls[0][1] as unknown[];
    expect(values[3]).toBe('kunde@example.invalid');
    expect(String(values[5])).toHaveLength(500);
    expect(values[7]).toBe(JSON.stringify({attempt:1}));
  });
});

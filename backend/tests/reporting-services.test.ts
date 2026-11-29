import {describe,expect,it} from '@jest/globals';
import {csvCell,parseReportingFilters,reportCsv,reportingDayRange,reportingQuery,safeReportFilename} from '../src/services/reporting-domain.js';
import {reportingDashboard} from '../src/services/reporting-dashboard.js';
import {pdfCustomerReport,pdfReportLines} from '../src/services/pdf.js';
import {xlsxWorkbook} from '../src/services/xlsx.js';
import {extractPdfText} from './helpers/pdf-text.js';

describe('reporting services',()=>{
  it('uses Berlin calendar bounds including daylight saving time',()=>{
    const winter=reportingDayRange({from:'2026-01-15',to:'2026-01-15'});
    expect(winter.from.toISOString()).toBe('2026-01-14T23:00:00.000Z');
    expect(winter.to.toISOString()).toBe('2026-01-15T22:59:59.999Z');
    const summer=reportingDayRange({from:'2026-07-15',to:'2026-07-15'});
    expect(summer.from.toISOString()).toBe('2026-07-14T22:00:00.000Z');
    expect(summer.to.toISOString()).toBe('2026-07-15T21:59:59.999Z');
    expect(()=>reportingDayRange({from:'2026-02-30'})).toThrow('Ungültiger Zeitraum');
  });

  it('normalizes filters and file names',()=>{
    const filters=parseReportingFilters({from:'2026-11-01',to:'2026-11-30',q:'  Prüfung  ',page:'3',page_size:'50',sort:'status',order:'asc'});
    expect(filters).toMatchObject({from:'2026-11-01',to:'2026-11-30',search:'Prüfung',page:3,pageSize:50,sort:'status',order:'asc'});
    expect(safeReportFilename('documents/../',filters,'xlsx')).toBe('reporting-documents-2026-11-01-bis-2026-11-30.xlsx');
    expect(()=>parseReportingFilters({page_size:'501'})).toThrow('Ungültiger Filter page_size');
  });

  it('writes an escaped semicolon CSV with BOM',()=>{
    const csv=reportCsv([{
      id:'1',label:'Test "A"; B',status:'ok',occurred_at:'2026-11-01T10:00:00Z',
      site_id:null,customer_id:null,employee_id:null,site_name:null,customer_name:null,employee_name:null,
      details:{Hinweis:'Zeile\nZwei'},metric:2,metric_label:'KiB',
    }]);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('"Test ""A""; B"');
    expect(csv).not.toContain('\nZeile');
  });

  it('neutralisiert Formelzeichen am Anfang von CSV-Zellen',()=>{
    const csv=reportCsv([{
      id:'2',label:'=SUM(1+1)',status:'+cmd|/c calc',occurred_at:'2026-11-01T10:00:00Z',
      site_id:null,customer_id:null,employee_id:null,site_name:'@SUM(A1)',customer_name:null,employee_name:null,
      details:{},metric:null,metric_label:null,
    }]);
    expect(csv).toContain('"\'=SUM(1+1)"');
    expect(csv).toContain('"\'+cmd|/c calc"');
    expect(csv).toContain('"\'@SUM(A1)"');
  });

  it('neutralisiert auch Formeln nach Leerzeichen, Tabulator und Zeilenumbruch',()=>{
    expect(csvCell('\t=SUM(A1:A2)')).toBe('"\' =SUM(A1:A2)"');
    expect(csvCell('  +cmd')).toBe('"\' +cmd"');
    expect(csvCell('-2+3')).toBe('"\'-2+3"');
    expect(csvCell('Zeile\r\n@SUM(A1)')).toBe('"Zeile @SUM(A1)"');
  });

  it('neutralisiert unsichtbare Formelpräfixe auch nach der Bereinigung',()=>{
    expect(csvCell('\u2060=SUM(A1)')).toBe('"\' =SUM(A1)"');
    expect(csvCell('\u200B@SUM(A1)')).toBe('"\' @SUM(A1)"');
    expect(csvCell('\u0000+cmd')).toBe('"\' +cmd"');
    expect(csvCell('\u200D-2+3')).toBe('"\' -2+3"');
  });

  it('betett Unicode-Zeichen verlustfrei und mit ToUnicode ein',async()=>{
    const source='Euro €, Apostroph ’, Gedankenstrich –, Anführungszeichen „ “, Ü Ö Ä ß';
    const pdf=await extractPdfText(await pdfReportLines([source]));
    for(const character of Array.from(source))expect(pdf.text).toContain(character);
    expect(pdf.text).not.toContain('Euro ?');
    expect(pdf.text).not.toContain('[U+');
  });

  it('erzeugt einen mehrseitigen, technisch gültigen PDF-Bericht mit wiederholter Überschrift',async()=>{
    const lines=Array.from({length:400},(_,index)=>`Zeile ${index+1} – Prüfung mit Ümlauten`);
    const buffer=await pdfReportLines(lines);
    const pdf=await extractPdfText(buffer);
    expect(pdf.pageCount).toBeGreaterThanOrEqual(6);
    expect(pdf.pages.every(page=>page.includes(lines[0]))).toBe(true);
    expect(pdf.pages[0]).toContain(`Seite 1 von ${pdf.pageCount}`);
    expect(pdf.pages.at(-1)).toContain('Zeile 400 – Prüfung mit Ümlauten');
    expect(pdf.text).toContain(`Seite ${pdf.pageCount} von ${pdf.pageCount}`);
    const offset=Number(buffer.toString('latin1').match(/startxref\s+(\d+)/)?.[1]);
    expect(buffer.subarray(offset,offset+4).toString()).toBe('xref');
  });

  it('schreibt Kundenbericht-Metadaten, vollständige Zeiten und lange Zellen ohne Kürzung in die PDF',async()=>{
    const longLabel=`Sehr lange Bezeichnung ${'A'.repeat(400)} Ümlaut-Ende`;
    const pdf=await extractPdfText(await pdfCustomerReport({
      title:'Nachweisbericht November',kind_label:'Einsätze und Vorfälle',
      customer_name:'Nordlicht GmbH',from:'2026-11-01',to:'2026-11-28',
      rows:[{occurred_at:'2026-11-05T10:00:00Z',site_name:'Nordgebäude',
        category:'Einsatz',label:longLabel,status:'Abgeschlossen',metric:1}],
      summary:{total:1,closed:1,open:0,notable:0,by_status:{Abgeschlossen:1},
        by_category:{Einsatz:1},by_site:{'Nordgebäude':1},completeness_percent:100,
        completeness_note:'Anteil der Datensätze, bei denen alle definierten Pflichtfelder vorhanden sind.'},
      fingerprint:'a'.repeat(64),report_number:'BER-2026-001',release_status:'approved',
      report_version:2,snapshot_at:'2026-11-28T09:00:00.000Z',export_version:2,
    }));
    expect(pdf.text).toContain('Berichtsnummer: BER-2026-001');
    expect(pdf.text).toContain('Snapshot-Version: 2');
    expect(pdf.text).toContain('Freigegeben');
    expect(pdf.text).toContain('Datenstand 28.11.2026, 10:00 Uhr');
    expect(pdf.text).toContain('05.11.2026, 11:00 Uhr');
    expect(pdf.text).toContain('Datenfeld-Vollständigkeit: 100 %');
    expect(pdf.text).toContain('Anteil der Datensätze, bei denen alle definierten Pflichtfelder vorhanden sind.');
    expect(pdf.text).toContain('A'.repeat(400));
    expect(pdf.text).toContain('Ümlaut-Ende');
    expect(pdf.text).not.toContain('…');
  });

  it('hält lange Berichtstitel vollständig in der Kopfzeile und getrennt von der Seitenzahl',async()=>{
    const title='Sicherheitsnachweis über ausgewählte Kontrollgänge und Einsatzereignisse mit erweiterter Dokumentation der mandantenübergreifenden Prüfergebnisse für das vierte Quartal 2026 inklusive Sonderzeichen ÄÖÜ ß €';
    const pdf=await extractPdfText(await pdfCustomerReport({
      title,kind_label:'Einsätze',customer_name:'Nordlicht GmbH',
      from:'2026-11-01',to:'2026-11-28',
      rows:[{occurred_at:'2026-11-05T10:00:00Z',site_name:'Objekt',category:'Einsatz',
        label:'Prüfung',status:'Abgeschlossen',metric:1}],
      summary:{total:1,closed:1,open:0,notable:0,by_status:{Abgeschlossen:1},
        by_category:{Einsatz:1},by_site:{Objekt:1},completeness_percent:100,completeness_note:null},
      fingerprint:'a'.repeat(64),
    }));
    // Der Titel steht im Body und zusätzlich in der Kopfzeile; jede Folgeseite
    // behält eine Kopfzeile (mit dem Titel des jeweiligen Abschnitts).
    const header=pdf.segments.filter(segment=>segment.y>770&&segment.font.includes('DejaVuSans-Bold')
      &&segment.size<=9&&!/^Seite \d+ von \d+$/.test(segment.text));
    for(let page=1;page<=pdf.pageCount;page++)
      expect(header.some(segment=>segment.page===page)).toBe(true);
    const titleHeader=header.filter(segment=>segment.text.startsWith('Sicherheitsnachweis'));
    expect(titleHeader.length).toBeGreaterThan(0);
    expect(pdf.pages[0]).toContain('mandantenübergreifenden');
    expect(pdf.pages[0]).toContain('ÄÖÜ ß €');
    const maxTitleRight=Math.max(...titleHeader.map(segment=>segment.x+segment.width));
    const minPageNumberX=Math.min(...pdf.segments
      .filter(segment=>/^Seite \d+ von \d+$/.test(segment.text)).map(segment=>segment.x));
    expect(maxTitleRight).toBeLessThan(minPageNumberX);
    const lowestHeaderY=Math.min(...header.map(segment=>segment.y));
    const highestBodyY=Math.max(...pdf.segments
      .filter(segment=>segment.page===1&&segment.y<770).map(segment=>segment.y));
    expect(highestBodyY).toBeLessThan(lowestHeaderY);
  });

  it('verteilt außergewöhnliche Titelzeichen sichtbar und ohne Datenverlust',async()=>{
    const source='Prüfung Å É Ð Ł Þ Ş Č Ž µ † ‡ • … 漢字 😀 ÄÖÜ äöü ß €';
    const pdf=await extractPdfText(await pdfReportLines([source]));
    for(const character of Array.from(source)){
      if(character==='漢'||character==='字')continue;
      expect(pdf.text).toContain(character);
    }
    // Nicht in DejaVu enthaltene Zeichen bleiben als sichtbare Codepunkte erhalten.
    expect(pdf.text).toContain('[U+6F22][U+5B57]');
    expect(pdf.text).not.toContain('??');
  });

  it('zeichnet lange KPI-Texte und große Werte vollständig ohne Linienkollision',async()=>{
    const pdf=await extractPdfText(await pdfCustomerReport({
      title:'KPI-Prüfung',kind_label:'Einsätze',customer_name:'Nordlicht GmbH',
      from:'2026-11-01',to:'2026-11-28',
      rows:[{occurred_at:'2026-11-05T10:00:00Z',site_name:'Objekt',category:'Einsatz',
        label:'Prüfung',status:'Abgeschlossen',metric:1}],
      summary:{total:1234567890,closed:123456789,open:12345678901,notable:1,
        by_status:{Abgeschlossen:1},by_category:{Einsatz:1},by_site:{Objekt:1},
        completeness_percent:100,completeness_note:null},
      fingerprint:'a'.repeat(64),release_status:'Vier Augen geprüft und freigegeben',
    }));
    for(const token of ['Nicht','abgeschlossene','Nachweise','12345678901',
      'Datenfeld-Vollständigkeit','1234567890','123456789','Freigabestatus',
      'Vier Augen geprüft und freigegeben'])
      expect(pdf.text).toContain(token);
    expect(pdf.text).not.toContain('[U+');
    const dividerY=Math.max(...pdf.lines.filter(line=>line.page===2&&line.y>550&&line.y<760)
      .map(line=>line.y));
    const kpiSegments=pdf.segments.filter(segment=>segment.page===2&&[
      'Nachweise gesamt','Abgeschlossene','Nachweise','Nicht','abgeschlossene',
      '1234567890','123456789','12345678901','Auffällige',
    ].includes(segment.text));
    expect(kpiSegments.length).toBeGreaterThan(0);
    expect(Math.min(...kpiSegments.map(segment=>segment.y))).toBeGreaterThan(dividerY);
  });

  it('liefert die Gesamtzahl auch für eine leere Seite',()=>{
    const filters=parseReportingFilters({from:'2026-11-01',to:'2026-11-30',page:'500'});
    const {countText,countValues}=reportingQuery('alarms','11111111-1111-4111-8111-111111111111',filters,null);
    expect(countText).toContain('SELECT COUNT(*)::integer AS total');
    expect(countValues).toEqual(expect.arrayContaining([filters.from,filters.to]));
  });

  it('builds a ZIP-based XLSX workbook with well-formed XML parts',()=>{
    const buffer=xlsxWorkbook([['Zeitpunkt','Bezeichnung','Kennzahl'],['2026-11-01','Prüfung & <Test>',12.5]]);
    expect(buffer.subarray(0,2).toString()).toBe('PK');
    const xml=buffer.toString('utf8');
    expect(xml).toContain('Prüfung &amp; &lt;Test&gt;');
    expect(xml).toContain('<c r="C2"><v>12.5</v></c>');
    expect(xml).toContain('<dimension ref="A1:C2"/>');
  });

  it('entfernt XML-illegale Steuerzeichen aus XLSX-Zellen',()=>{
    const buffer=xlsxWorkbook([['Bezeichnung'],['Sauber\u0001SB\u0008']]);
    const container=buffer.toString('utf8');
    const sheet=container.slice(container.indexOf('<worksheet'),container.indexOf('</worksheet>'));
    expect(sheet.split('').some(character=>{
      const code=character.codePointAt(0)??0;
      return code<=8||code===11||code===12||(code>=14&&code<=31);
    })).toBe(false);
    expect(sheet).toContain('Sauber SB');
  });

  it('lagert XLSX-Langtexte verlustfrei in ein referenziertes Blatt aus',()=>{
    const longLabel='X'.repeat(33000);
    const container=xlsxWorkbook([['Bezeichnung'],[longLabel]]).toString('utf8');
    expect(container).toContain('Bericht!A2');
    expect(container).toContain('[Volltext im Blatt „Langtexte“: Bericht!A2, 2 Teile]');
    expect(container).toContain('<sheet name="Langtexte"');
    expect(container).toContain('<autoFilter ref="A1:F3"');
    expect(container).not.toContain('…');
    const longSheet=[...container.matchAll(/<worksheet[\s\S]*?<\/worksheet>/g)]
      .map(match=>match[0])
      .find(sheet=>sheet.includes('<t xml:space="preserve">Referenz</t>'))??'';
    const chunks=[...longSheet.matchAll(/<t xml:space="preserve">(.*?)<\/t>/gs)].map(match=>match[1]);
    expect(chunks.every(chunk=>chunk.length<=32767)).toBe(true);
    const parts=chunks.filter(chunk=>/^X+$/.test(chunk));
    expect(parts).toHaveLength(2);
    expect(parts.join('')).toBe(longLabel);
  });

  it('liefert definierte Dashboard-KPIs mit Vorperiode und Drilldowns',async()=>{
    const filters=parseReportingFilters({from:'2026-11-01',to:'2026-11-30'});
    const run=async()=>({rows:[{
      total:10,metric_sum:480,metric_soon:2,assignments:8,staffed:8,
      statuses:{unbesetzt:2,besetzt:8,approved:10,open:3,gueltig:10,done:4},
    }]});
    const dashboard=await reportingDashboard(filters,'11111111-1111-4111-8111-111111111111',null,false,run);
    expect(dashboard.kpis).toHaveLength(27);
    expect(dashboard.comparison).toMatchObject({from:'2026-10-02',to:'2026-10-31',label:'Vorperiode'});
    const staffQuote=dashboard.kpis.find(kpi=>kpi.id==='besetzungsquote');
    expect(staffQuote).toMatchObject({value:80,unit:'%',module:'schedule',trend:'flat'});
    expect(staffQuote?.drilldown).toContain('/reports/center/modules/schedule');
    expect(staffQuote?.drilldown_hinweis).toContain('Verhältnis');
    expect(dashboard.kpis.every(kpi=>kpi.definition.length>20&&Boolean(kpi.module_title))).toBe(true);
  });

  it('hält Stichtags-Fristen unabhängig vom historischen Berichtszeitraum und überträgt vollständige Drilldowns',async()=>{
    const run=async(sql:string)=>({rows:[
      sql.includes("'2026-11-30'::date")&&sql.includes('FROM employee_qualifications')
        ?{total:20,metric_soon:3,statuses:{gueltig:12,bald_faellig:3}}
        :sql.includes("'2026-10-31'::date")&&sql.includes('FROM employee_qualifications')
          ?{total:20,metric_soon:4,statuses:{gueltig:12,bald_faellig:4}}
          :sql.includes("'2026-11-30'::date")&&sql.includes('FROM dms_documents')
            ?{total:9,metric_soon:2,statuses:{aktiv:7,bald_faellig:2}}
            :sql.includes("'2026-11-30'::date")&&sql.includes('FROM keys')
              ?{total:11,statuses:{issued:3,overdue:1,available:5,blocked:1,deactivated:1},flag_vermisst:1}
              :{total:50,metric_sum:60,statuses:{open:2,acknowledged:1,escalated:1,issued:3,overdue:1}},
    ]});
    const current=parseReportingFilters({from:'2026-11-01',to:'2026-11-30',as_of:'2026-11-30'});
    const historical=parseReportingFilters({from:'2020-01-01',to:'2020-01-31',as_of:'2026-11-30'});
    const tenant='11111111-1111-4111-8111-111111111111';
    const [now,then]=await Promise.all([
      reportingDashboard(current,tenant,null,false,run),
      reportingDashboard(historical,tenant,null,false,run),
    ]);
    const ids=['qualifikationen_30_tage','fristen_30_tage','schluessel_gesamt','schluessel_ausgegeben','schluessel_ueberfaellig','schluessel_vermisst'];
    for(const id of ids){
      const a=now.kpis.find(kpi=>kpi.id===id);
      const b=then.kpis.find(kpi=>kpi.id===id);
      expect(a?.value).toBe(b?.value);
      expect(a?.basis).toBe('stichtag');
      const drilldown=new URLSearchParams((a?.drilldown??'').split('?')[1]);
      expect(drilldown.get('view')).toBe('stichtag');
      expect(drilldown.get('as_of')).toBe('2026-11-30');
    }
    const issued=now.kpis.find(kpi=>kpi.id==='schluessel_ausgegeben');
    expect(new URLSearchParams((issued?.drilldown??'').split('?')[1]).get('status_zusatz')).toBe('issued,overdue');
    const alarms=now.kpis.find(kpi=>kpi.id==='alarme_offen');
    expect(new URLSearchParams((alarms?.drilldown??'').split('?')[1]).get('status_zusatz')).toBe('open,acknowledged,escalated');
    const deadline=now.kpis.find(kpi=>kpi.id==='qualifikationen_30_tage');
    expect(deadline).toMatchObject({value:3,previous_value:4,soon_days:30,trend:'down',bewertung:'verbesserung'});
    expect(deadline?.drilldown).toContain('status=bald+faellig');
  });

  it('validiert und übernimmt erweiterte Drilldown-Filter',()=>{
    expect(parseReportingFilters({view:'stichtag',as_of:'2026-11-30',status:'approved',status_zusatz:'issued,overdue',
      kategorie:'Hauptschlüssel',tag:'2026-11-20',woche:'2026-I48',merkmal:'vermisst',ohne_objekt:'true'}))
      .toMatchObject({view:'stichtag',asOf:'2026-11-30',secondaryStatus:'issued,overdue',category:'Hauptschlüssel',
        day:'2026-11-20',week:'2026-I48',flag:'vermisst',withoutSite:true});
    expect(()=>parseReportingFilters({view:'unbekannt'})).toThrow('Ungültige Betrachtung');
    expect(()=>parseReportingFilters({as_of:'2026-02-30'})).toThrow('Ungültiger Stichtag');
    expect(parseReportingFilters({woche:'2026-I01'})).toMatchObject({week:'2026-I01'});
    expect(()=>parseReportingFilters({woche:'2026-I99'})).toThrow('Ungültiger Filter woche');
    expect(()=>parseReportingFilters({woche:'2027-I53'})).toThrow('Ungültiger Filter woche');
    expect(()=>parseReportingFilters({status_zusatz:'open,,closed'})).toThrow('Ungültiger Filter status_zusatz');
    expect(()=>parseReportingFilters({site_id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',ohne_objekt:'true'}))
      .toThrow('schließen sich aus');
  });

  it('benutzt für Stichtagsansichten nur echte Bestandsabfragen',()=>{
    const filters=parseReportingFilters({from:'2026-11-01',to:'2026-11-30',view:'stichtag',as_of:'2026-11-30'});
    for(const slug of ['qualifications','retention','keys'] as const){
      const dataset=reportingQuery(slug,'11111111-1111-4111-8111-111111111111',filters,null);
      expect(dataset.view).toBe('stichtag');
      expect(dataset.text).toContain("'2026-11-30'::date");
    }
    const periodOnly=reportingQuery('documents','11111111-1111-4111-8111-111111111111',filters,null);
    expect(periodOnly.view).toBe('zeitraum');
    expect(periodOnly.text).not.toContain("'2026-11-30'::date");
  });
});

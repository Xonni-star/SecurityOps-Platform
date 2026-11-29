/**
 * Abhängigkeitsfreier PDF-Berichtsgenerator.
 *
 * Es werden echte Seitenschreibarten und xref-Offsets aus den finalen Bytes
 * berechnet. Texte werden in WinAnsi codiert, damit Umlaute und deutsche
 * Sonderzeichen in Tabellenprogrammen und PDF-Readern korrekt erscheinen.
 * Darüber hinaus enthält dieses Modul ein gestaltetes Kundenbericht-Layout
 * mit Deckblatt, Management-Kennzahlen, Balkendiagramm und Tabellen.
 */
const PAGE_WIDTH=595;
const PAGE_HEIGHT=842;
const MARGIN=44;
const LEADING=11;
const BODY_TOP=PAGE_HEIGHT-92;
const BODY_BOTTOM=54;
const LINES_PER_PAGE=Math.floor((BODY_TOP-BODY_BOTTOM)/LEADING)+1;

const SPECIAL_CHARS:Record<string,string>={
  '\u20ac':'\u0080','\u201a':'\u0082','\u0192':'\u0083','\u201e':'\u0084','\u2026':'\u0085',
  '\u2020':'\u0086','\u2021':'\u0087','\u02c6':'\u0088','\u2030':'\u0089','\u0160':'\u008a',
  '\u2039':'\u008b','\u0152':'\u008c','\u017d':'\u008e','\u2018':'\u0091','\u2019':'\u0092',
  '\u201c':'\u0093','\u201d':'\u0094','\u2022':'\u0095','\u2013':'\u0096','\u2014':'\u0097',
  '\u02dc':'\u0098','\u2122':'\u0099','\u0161':'\u009a','\u203a':'\u009b','\u0153':'\u009c',
  '\u017e':'\u009e','\u0178':'\u009f',
};

type Rgb=[number,number,number];
const COLORS:{
  navy:Rgb;blue:Rgb;teal:Rgb;light:Rgb;line:Rgb;muted:Rgb;white:Rgb;dark:Rgb;amber:Rgb;
}={
  navy:[0.08,0.16,0.25],blue:[0.10,0.31,0.48],teal:[0.05,0.45,0.43],
  light:[0.94,0.96,0.98],line:[0.80,0.85,0.90],muted:[0.42,0.48,0.55],
  white:[1,1,1],dark:[0.11,0.15,0.20],amber:[0.68,0.43,0.10],
};

function winAnsi(value:string){
  let result='';
  for(const character of String(value??'')){
    if(SPECIAL_CHARS[character])result+=SPECIAL_CHARS[character];
    else{
      const code=character.codePointAt(0)??63;
      result+=code>=0x20&&code<=0x7e||code>=0xa0&&code<=0xff?character:'?';
    }
  }
  return result;
}

function escapeText(value:string){
  return winAnsi(value).replaceAll('\\','\\\\').replaceAll('(','\\(').replaceAll(')','\\)');
}

function wrapLine(value:string,maxCharacters=104){
  // Kein winAnsi() hier: escapeText() führt die Kodierung genau einmal aus.
  // Eine zweite Konvertierung würde 0x80–0x9F-Zeichen zu '?' zerstören.
  const text=String(value??'').replaceAll('\r',' ').replaceAll('\n',' ').replaceAll('\t',' ');
  if(text.length<=maxCharacters)return [text];
  const wrapped:string[]=[];
  let current='';
  for(const word of text.split(/\s+/)){
    if(current&&`${current} ${word}`.length>maxCharacters){
      wrapped.push(current);
      current=word;
    }else current=current?`${current} ${word}`:word;
  }
  if(current)wrapped.push(current);
  return wrapped.length?wrapped:[''];
}

function berlinDay(value:Date){
  const parts=new Intl.DateTimeFormat('en-CA',{
    timeZone:'Europe/Berlin',year:'numeric',month:'2-digit',day:'2-digit',
  }).formatToParts(value);
  const part=(type:string)=>parts.find(entry=>entry.type===type)?.value??'';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function rgb(color:Rgb):string{
  return `${color[0].toFixed(3)} ${color[1].toFixed(3)} ${color[2].toFixed(3)}`;
}
function pdfText(value:string,x:number,y:number,size=9,font:'F1'|'F2'='F1',color:Rgb=COLORS.dark){
  return `BT ${rgb(color)} /${font} ${size} Tf ${x} ${y} Td (${escapeText(value)}) Tj ET`;
}
function pdfRect(x:number,y:number,width:number,height:number,color:Rgb){
  return `${rgb(color)} ${x} ${y} ${width} ${height} re f`;
}
function pdfLine(x1:number,y1:number,x2:number,y2:number,color:Rgb=COLORS.line,width=0.6){
  return `${rgb(color)} ${width} w ${x1} ${y1} m ${x2} ${y2} l S`;
}

/** Gemeinsamer, strukturell gültiger PDF-Container für alle Layouts. */
function pdfDocument(pages:Buffer[],fonts:{id:number;resource:string;baseFont:string;encoding?:string}[]):Buffer{
  const fontId=3;
  const firstPageId=fontId+fonts.length;
  const objectCount=fonts.length+pages.length*2+2;
  const pageIds=pages.map((_,index)=>firstPageId+index*2);
  const objects:string[]=[];
  objects[1]='<< /Type /Catalog /Pages 2 0 R>>';
  objects[2]=`<< /Type /Pages /Kids [${pageIds.map(id=>`${id} 0 R`).join(' ')}] /Count ${pages.length}>>`;
  for(let index=0;index<fonts.length;index++){
    const font=fonts[index];
    objects[font.id]=`<< /Type /Font /Subtype /Type1 /BaseFont /${font.baseFont}${font.encoding?` /Encoding /${font.encoding}`:''}>>`;
  }
  const resources=`<< /Font<< ${fonts.map(font=>`/${font.resource} ${font.id} 0 R`).join(' ')} >>>>`;
  pages.forEach((content,index)=>{
    const pageId=firstPageId+index*2;
    const contentId=pageId+1;
    objects[pageId]=`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Contents ${contentId} 0 R /Resources${resources}>>`;
    objects[contentId]=`<< /Length ${content.length}>>\nstream\n`;
  });

  const chunks:Buffer[]=[];
  const offsets:number[]=[0];
  let offset=0;
  const append=(value:string|Buffer)=>{
    const buffer=typeof value==='string'?Buffer.from(value,'latin1'):value;
    chunks.push(buffer);
    offset+=buffer.length;
  };
  append('%PDF-1.4\n');
  for(let id=1;id<objectCount+1;id++){
    offsets[id]=offset;
    append(`${id} 0 obj\n`);
    if(id>=firstPageId&&id%2===1){
      const pageIndex=Math.floor((id-firstPageId)/2);
      append(objects[id]);
      append(pages[pageIndex]);
      append(`\nendstream\nendobj\n`);
    }else append(`${objects[id]}\nendobj\n`);
  }
  const xrefOffset=offset;
  append(`xref\n0 ${objectCount+1}\n0000000000 65535 f \n`);
  for(let id=1;id<objectCount+1;id++)append(`${String(offsets[id]).padStart(10,'0')} 00000 n \n`);
  append(`trailer\n<< /Size ${objectCount+1} /Root 1 0 R /Producer (SecurityOps) >>\nstartxref\n${xrefOffset}\n%%EOF\n`);
  return Buffer.concat(chunks);
}

function pageContent(lines:string[],pageNumber:number,pageCount:number,runningTitle:string){
  const parts=[`BT /F1 13 Tf ${MARGIN} ${PAGE_HEIGHT-MARGIN} Td (${escapeText(runningTitle)}) Tj ET`];
  parts.push(`BT /F1 8 Tf ${MARGIN} ${PAGE_HEIGHT-MARGIN-15} Td (Bericht erstellt am ${escapeText(berlinDay(new Date()))} · Europe/Berlin) Tj ET`);
  const body=lines.map((line,index)=>
    `${index===0?`${MARGIN} ${BODY_TOP} Td`:'0 -11 Td'} (${escapeText(line)}) Tj`,
  ).join('\n');
  parts.push(`BT /F1 9 Tf 11 TL\n${body}\nET`);
  parts.push(`BT /F1 8 Tf ${MARGIN} 30 Td (Seite ${pageNumber} von ${pageCount}) Tj ET`);
  return Buffer.from(parts.join('\n'),'latin1');
}

/** Vollständiger, mehrseitiger PDF-Bericht im klassischen Textlayout. */
export function pdfReportLines(lines:string[]){
  const wrapped=lines.flatMap(line=>String(line).split(/\r?\n/).flatMap(part=>wrapLine(part)));
  const pageCount=Math.max(1,Math.ceil(wrapped.length/LINES_PER_PAGE));
  const runningTitle=wrapped[0]??'Reporting-Zentrum';
  const pages=Array.from({length:pageCount},(_,index)=>
    pageContent(wrapped.slice(index*LINES_PER_PAGE,(index+1)*LINES_PER_PAGE),index+1,pageCount,runningTitle),
  );
  return pdfDocument(pages,[{id:3,resource:'F1',baseFont:'Helvetica',encoding:'WinAnsiEncoding'}]);
}

export type CustomerReportPdfRow={
  occurred_at:string;site_name:string|null;category:string;label:string;status:string;metric:number;
};
export type CustomerReportPdfSummary={
  total:number;closed:number;open:number;notable:number;
  by_status:Record<string,number>;by_category:Record<string,number>;by_site:Record<string,number>;
  completeness_percent:number|null;completeness_note:string|null;
};
export type CustomerReportPdfComparison={
  available:boolean;current_total:number;previous_total:number;change_percent:number|null;
  direction:'up'|'down'|'unchanged'|'unknown';note:string|null;
};
export type CustomerReportPdfInput={
  title:string;kind_label:string;customer_name:string|null;from:string;to:string;
  rows:CustomerReportPdfRow[];summary:CustomerReportPdfSummary;
  comparison?:CustomerReportPdfComparison|null;fingerprint:string;
  snapshot_at?:string|Date|null;export_version?:number;documentation_profile?:string|null;
};

function reportHeader(title:string,pageNumber:number,pageCount:number):string[]{
  return [
    pdfRect(0,PAGE_HEIGHT-58,PAGE_WIDTH,58,COLORS.navy),
    pdfText('SECURITYOPS',MARGIN,PAGE_HEIGHT-25,13,'F2',COLORS.white),
    pdfText(title,MARGIN,PAGE_HEIGHT-43,9,'F1',COLORS.light),
    pdfText(`Seite ${pageNumber} von ${pageCount}`,PAGE_WIDTH-MARGIN-72,PAGE_HEIGHT-27,8,'F1',COLORS.light),
    pdfLine(MARGIN,48,PAGE_WIDTH-MARGIN,48),
    pdfText(`Vertraulich · Nur für den benannten Kunden · Erstellt am ${berlinDay(new Date())} (Europe/Berlin)`,
      MARGIN,32,7.5,'F1',COLORS.muted),
  ];
}

function coverPage(input:CustomerReportPdfInput):Buffer{
  const generated=berlinDay(new Date());
  // node-postgres liefert timestamptz als Date-Objekt; der PDF-Generator
  // akzeptiert bewusst beide Formen, damit Exporte unabhängig vom Treiber
  // denselben Datenstand ausweisen.
  const snapshotDay=input.snapshot_at
    ?new Date(input.snapshot_at).toISOString().slice(0,10)
    :null;
  const parts=[
    pdfRect(0,0,PAGE_WIDTH,PAGE_HEIGHT,COLORS.light),
    pdfRect(0,PAGE_HEIGHT-260,PAGE_WIDTH,260,COLORS.navy),
    pdfRect(MARGIN,PAGE_HEIGHT-318,60,5,COLORS.teal),
    pdfText('KUNDENBERICHT',MARGIN,PAGE_HEIGHT-100,11,'F2',COLORS.teal),
    ...wrapLine(input.title,34).slice(0,3).map((line,index)=>
      pdfText(line,MARGIN,PAGE_HEIGHT-145-index*28,25,'F2',COLORS.white)),
    pdfText(`${input.kind_label} · Zeitraum ${input.from} bis ${input.to}`,MARGIN,PAGE_HEIGHT-238,10,'F1',COLORS.light),
    pdfText('Auftraggeber',MARGIN,PAGE_HEIGHT-365,9,'F2',COLORS.muted),
    pdfText(input.customer_name??'Ohne Kundenbezeichnung',MARGIN,PAGE_HEIGHT-388,15,'F2',COLORS.dark),
    pdfRect(MARGIN,PAGE_HEIGHT-440,PAGE_WIDTH-MARGIN*2,1,COLORS.line),
    pdfText(' Nachweise',MARGIN,PAGE_HEIGHT-472,10,'F2',COLORS.blue),
    pdfText(String(input.summary.total),MARGIN,PAGE_HEIGHT-505,28,'F2',COLORS.dark),
    pdfText(' Vollständigkeit',MARGIN+180,PAGE_HEIGHT-472,10,'F2',COLORS.blue),
    pdfText(input.summary.completeness_percent===null?'–':`${input.summary.completeness_percent} %`,
      MARGIN+180,PAGE_HEIGHT-505,28,'F2',COLORS.dark),
    pdfText(' Freigabestatus',MARGIN+360,PAGE_HEIGHT-472,10,'F2',COLORS.blue),
    pdfText('Freigegeben',MARGIN+360,PAGE_HEIGHT-505,16,'F2',COLORS.teal),
    pdfRect(MARGIN,120,PAGE_WIDTH-MARGIN*2,112,COLORS.white),
    pdfText('Integritätsnachweis',MARGIN+14,212,10,'F2',COLORS.blue),
    pdfText(`SHA-256: ${input.fingerprint}`,MARGIN+14,188,8,'F1',COLORS.dark),
    pdfText(`Snapshotschutz: Exportversion ${input.export_version??2}`+
      `${snapshotDay?` · Datenstand ${snapshotDay}`:''}`,MARGIN+14,168,8,'F1',COLORS.muted),
    ...wrapLine(input.documentation_profile??'DIN 77200 – Dokumentationsprofil, keine Zertifizierung',76)
      .map((line,index)=>pdfText(line,MARGIN+14,146-index*11,7.5,'F1',COLORS.muted)),
    pdfText(`Erstellt am ${generated} · Europe/Berlin`,MARGIN,80,8,'F1',COLORS.muted),
    pdfText('Alle Werte stammen aus freigegebenen, unveränderlichen Snapshots.',MARGIN,62,8,'F1',COLORS.muted),
  ];
  return Buffer.from(parts.join('\n'),'latin1');
}

function kpiCard(label:string,value:string,x:number,y:number,width:number,color:Rgb):string[]{
  return [
    pdfRect(x,y,width,74,COLORS.white),
    pdfRect(x,y,width,4,color),
    pdfText(label,x+12,y+54,8.5,'F2',COLORS.muted),
    pdfText(value,x+12,y+24,21,'F2',color),
    pdfLine(x+12,y+12,x+width-12,y+12,COLORS.line,0.4),
  ];
}

function summaryPage(input:CustomerReportPdfInput):Buffer{
  const parts:string[]=[
    pdfText('Management-Zusammenfassung',MARGIN,PAGE_HEIGHT-92,17,'F2',COLORS.dark),
    pdfText('Kennzahlen und Vergleichswerte basieren ausschließlich auf dem gespeicherten Snapshot.',
      MARGIN,PAGE_HEIGHT-112,8.5,'F1',COLORS.muted),
    ...kpiCard('Nachweise gesamt',String(input.summary.total),MARGIN,PAGE_HEIGHT-208,118,COLORS.blue),
    ...kpiCard('Abgeschlossen',String(input.summary.closed),MARGIN+128,PAGE_HEIGHT-208,118,COLORS.teal),
    ...kpiCard('Offen',String(input.summary.open),MARGIN+256,PAGE_HEIGHT-208,118,COLORS.amber),
    ...kpiCard('Auffällig',String(input.summary.notable),MARGIN+384,PAGE_HEIGHT-208,118,COLORS.navy),
  ];
  const comparison=input.comparison;
  if(comparison?.available){
    const change=comparison.change_percent===null?'–':`${comparison.change_percent>0?'+':''}${comparison.change_percent} %`;
    parts.push(pdfRect(MARGIN,PAGE_HEIGHT-252,PAGE_WIDTH-MARGIN*2,32,COLORS.light));
    parts.push(pdfText(`Vorperiodenvergleich: ${comparison.previous_total} → ${comparison.current_total} Nachweise (${change})`,
      MARGIN+12,PAGE_HEIGHT-233,10,'F2',COLORS.blue));
  }else{
    parts.push(pdfRect(MARGIN,PAGE_HEIGHT-252,PAGE_WIDTH-MARGIN*2,32,COLORS.light));
    parts.push(pdfText(comparison?.note??'Kein Vergleichswert im gespeicherten Snapshot vorhanden.',
      MARGIN+12,PAGE_HEIGHT-233,9,'F1',COLORS.muted));
  }

  parts.push(pdfText('Statusverteilung',MARGIN,PAGE_HEIGHT-292,12,'F2',COLORS.dark));
  const statuses=Object.entries(input.summary.by_status).sort((a,b)=>b[1]-a[1]).slice(0,6);
  const max=Math.max(1,...statuses.map(([,value])=>value));
  let y=PAGE_HEIGHT-322;
  if(!statuses.length)parts.push(pdfText('Keine Daten im Berichtszeitraum.',MARGIN,y,9,'F1',COLORS.muted));
  for(const [label,value] of statuses){
    parts.push(pdfText(label,MARGIN,y,9,'F1',COLORS.dark));
    parts.push(pdfRect(155,y-7,300,10,COLORS.light));
    parts.push(pdfRect(155,y-7,Math.max(2,(value/max)*300),10,COLORS.blue));
    parts.push(pdfText(String(value),465,y,9,'F2',COLORS.dark));
    y-=25;
  }

  const tableY=Math.min(y-16,430);
  parts.push(pdfText('Verteilung nach Bezeichnung',MARGIN,tableY,12,'F2',COLORS.dark));
  const categories=Object.entries(input.summary.by_category).sort((a,b)=>b[1]-a[1]).slice(0,6);
  parts.push(pdfRect(MARGIN,tableY-24,PAGE_WIDTH-MARGIN*2,20,COLORS.blue));
  parts.push(pdfText('Bezeichnung',MARGIN+10,tableY-17,8.5,'F2',COLORS.white));
  parts.push(pdfText('Anteil',PAGE_WIDTH-MARGIN-70,tableY-17,8.5,'F2',COLORS.white));
  let rowY=tableY-48;
  categories.forEach(([label,value],index)=>{
    if(index%2===0)parts.push(pdfRect(MARGIN,rowY-7,PAGE_WIDTH-MARGIN*2,22,COLORS.light));
    parts.push(pdfText(wrapLine(label,52)[0],MARGIN+10,rowY,8.5,'F1',COLORS.dark));
    parts.push(pdfText(`${value} / ${input.summary.total}`,PAGE_WIDTH-MARGIN-70,rowY,8.5,'F1',COLORS.dark));
    rowY-=22;
  });
  return Buffer.from(parts.join('\n'),'latin1');
}

function detailPages(input:CustomerReportPdfInput):Buffer[]{
  const columns=[
    {label:'Zeitpunkt',width:80},
    {label:'Objekt',width:105},
    {label:'Kategorie',width:70},
    {label:'Bezeichnung',width:135},
    {label:'Status',width:75},
    {label:'Kennzahl',width:40},
  ];
  const perPage=20;
  const pages:Buffer[]=[];
  for(let start=0;start<input.rows.length||(!pages.length&&start===0);start+=perPage){
    const slice=input.rows.slice(start,start+perPage);
    const parts=[
      pdfText('Nachweisdetails',MARGIN,PAGE_HEIGHT-92,16,'F2',COLORS.dark),
      pdfText(`${input.rows.length} Nachweise · Zeitraum ${input.from} bis ${input.to} (Europe/Berlin)`,
        MARGIN,PAGE_HEIGHT-111,8.5,'F1',COLORS.muted),
      pdfRect(MARGIN,PAGE_HEIGHT-140,PAGE_WIDTH-MARGIN*2,22,COLORS.blue),
    ];
    let x=MARGIN;
    for(const column of columns){
      parts.push(pdfText(column.label,x+6,PAGE_HEIGHT-133,8,'F2',COLORS.white));
      x+=column.width;
    }
    let y=PAGE_HEIGHT-166;
    slice.forEach((row,index)=>{
      if(index%2===0)parts.push(pdfRect(MARGIN,y-8,PAGE_WIDTH-MARGIN*2,29,COLORS.light));
      const values=[
        new Date(row.occurred_at).toISOString().slice(0,10),
        row.site_name??'Ohne Objektzuordnung',row.category,row.label,row.status,String(row.metric),
      ];
      x=MARGIN;
      columns.forEach((column,columnIndex)=>{
        parts.push(pdfText(wrapLine(values[columnIndex],Math.floor(column.width/5.2))[0],
          x+6,y,7.6,'F1',COLORS.dark));
        x+=column.width;
      });
      parts.push(pdfLine(MARGIN,y-12,PAGE_WIDTH-MARGIN,y-12,COLORS.line,0.3));
      y-=29;
    });
    if(!slice.length)parts.push(pdfText('Keine Nachweise im gewählten Zeitraum.',MARGIN,y,9,'F1',COLORS.muted));
    pages.push(Buffer.from(parts.join('\n'),'latin1'));
  }
  return pages;
}

/**
 * Gestalteter Kundenbericht: Deckblatt, Management-Kennzahlen,
 * Vorperiodenvergleich, Balkendiagramm und vollständige Nachweistabelle.
 */
export function pdfCustomerReport(input:CustomerReportPdfInput){
  // Die Seitenzahl steht erst nach Erzeugung der Detailseiten fest; deshalb
  // werden Deckblatt, Zusammenfassung und Details vor dem Kopfzeilendruck
  // gesammelt und anschließend mit der endgültigen Gesamtzahl versehen.
  const bases=[coverPage(input),summaryPage(input),...detailPages(input)];
  const titles=[input.title,'Management-Zusammenfassung',...bases.slice(2).map(()=> 'Nachweisdetails')];
  const total=bases.length;
  const withHeaders=bases.map((page,index)=>Buffer.from([
    ...reportHeader(titles[index],index+1,total),page.toString('latin1'),
  ].join('\n'),'latin1'));
  return pdfDocument(withHeaders,[
    {id:3,resource:'F1',baseFont:'Helvetica',encoding:'WinAnsiEncoding'},
    {id:4,resource:'F2',baseFont:'Helvetica-Bold',encoding:'WinAnsiEncoding'},
  ]);
}

/** Rückwärtskompatibler Einstieg für ältere Berichtsrouten. */
export function pdfReport(text:string){
  return pdfReportLines(String(text??'').split('\n'));
}

/**
 * PDF-Berichtsgenerator mit eingebetteter Unicode-Schrift.
 *
 * Die layouts werden mit pdf-lib und DejaVu Sans 2.37 erzeugt. Die Fonts
 * liegen als geprüfte Lokaldateien unter backend/assets/fonts (Lizenz und
 * SHA-256 dort dokumentiert) und werden in jedes Dokument eingebettet.
 * Dadurch bleiben Umlaute, Eurozeichen, typografische Zeichen und weitere
 * Unicode-Codepoints verlustfrei und ohne Base-14-Ersatzzeichen erhalten.
 */
import {readFileSync} from 'node:fs';
import fontkit, {type Font as FontkitFont} from '@pdf-lib/fontkit';
import {PDFDocument,type PDFPage,type PDFFont,rgb,type Color} from 'pdf-lib';

const PAGE_WIDTH=595;
const PAGE_HEIGHT=842;
const MARGIN=44;
const CONTENT_WIDTH=PAGE_WIDTH-MARGIN*2;
const HEADER_HEIGHT=58;
const BODY_TOP=PAGE_HEIGHT-HEADER_HEIGHT-14;
const BODY_BOTTOM=52;
const LEADING=11;
/** Kopfzeile: fester Bereich für die Seitenzahl, variabler Bereich für den Titel. */
const PAGE_NUMBER_RESERVE=120;
const TITLE_PAGE_NUMBER_GAP=16;
const TITLE_AREA_WIDTH=CONTENT_WIDTH-PAGE_NUMBER_RESERVE-TITLE_PAGE_NUMBER_GAP;
const HEADER_TITLE_TOP=20;
const MAX_HEADER_TITLE_LINES=4;
const MIN_HEADER_TITLE_SIZE=7;

const FONT_REGULAR=readFileSync(new URL('../../assets/fonts/DejaVuSans.ttf',import.meta.url));
const FONT_BOLD=readFileSync(new URL('../../assets/fonts/DejaVuSans-Bold.ttf',import.meta.url));
const KIT_REGULAR=fontkit.create(FONT_REGULAR);
const KIT_BOLD=fontkit.create(FONT_BOLD);

type Rgb=[number,number,number];
const COLORS:{
  navy:Rgb;blue:Rgb;teal:Rgb;light:Rgb;line:Rgb;muted:Rgb;white:Rgb;dark:Rgb;amber:Rgb;
}={
  navy:[0.08,0.16,0.25],blue:[0.10,0.31,0.48],teal:[0.05,0.45,0.43],
  light:[0.94,0.96,0.98],line:[0.80,0.85,0.90],muted:[0.42,0.48,0.55],
  white:[1,1,1],dark:[0.11,0.15,0.20],amber:[0.68,0.43,0.10],
};
const color=(value:Rgb):Color=>rgb(value[0],value[1],value[2]);

const DATE_TIME=new Intl.DateTimeFormat('de-DE',{
  timeZone:'Europe/Berlin',day:'2-digit',month:'2-digit',year:'numeric',
  hour:'2-digit',minute:'2-digit',hour12:false,
});
/** Vollständiger Zeitstempel in der ausgewiesenen Berichtszone. */
export function berlinDateTime(value:string|Date|null|undefined):string{
  if(value===null||value===undefined)return '–';
  const date=new Date(value);
  if(Number.isNaN(date.valueOf()))return '–';
  return DATE_TIME.format(date).replace(/[\u00a0\u202f]/g,' ')+' Uhr';
}
/** Ersetzt nur nicht darstellbare Zeichen sichtbar; nie durch '?' oder Auslassung. */
function sanitize(value:unknown,kit:FontkitFont):string{
  let result='';
  for(const character of String(value??'')){
    const code=character.codePointAt(0)??0;
    if(character==='\n'||character==='\r'||character==='\t'){result+=character;continue;}
    if(code<0x20||code===0x7f){result+=' ';continue;}
    result+=kit.hasGlyphForCodePoint(code)
      ?character
      :`[U+${code.toString(16).toUpperCase().padStart(4,'0')}]`;
  }
  return result;
}

function wrapParagraph(value:string,font:PDFFont,kit:FontkitFont,size:number,maxWidth:number):string[]{
  const text=sanitize(value,kit).replace(/\s+/g,' ').trim();
  if(!text)return [''];
  const width=(candidate:string)=>font.widthOfTextAtSize(candidate,size);
  if(width(text)<=maxWidth)return [text];
  const lines:string[]=[];
  let current='';
  const push=()=>{if(current){lines.push(current);current='';}};
  for(const word of text.split(' ')){
    if(!word)continue;
    const candidate=current?`${current} ${word}`:word;
    if(width(candidate)<=maxWidth){current=candidate;continue;}
    push();
    if(width(word)<=maxWidth){current=word;continue;}
    let chunk='';
    for(const character of Array.from(word)){
      if(chunk&&width(chunk+character)>maxWidth){lines.push(chunk);chunk='';}
      chunk+=character;
    }
    current=chunk;
  }
  push();
  return lines.length?lines:[''];
}
/** Vollständiger, zeichenerhaltender Umbruch ohne maxLines oder Ellipsen. */
function wrapText(value:string,font:PDFFont,kit:FontkitFont,size:number,maxWidth:number):string[]{
  return String(value??'').split(/\r\n|\r|\n/).flatMap(part=>
    wrapParagraph(part,font,kit,size,maxWidth));
}

type TextOptions={
  font?:PDFFont;size?:number;leading?:number;color?:Rgb;x?:number;maxWidth?:number;
};

type HeaderGeometry={
  lines:string[];
  size:number;
  leading:number;
  height:number;
  bodyTop:number;
};

/** Titel und Seitenzahl erhalten getrennte Bereiche; der Titel wird nie gekürzt. */
function headerGeometry(title:string,bold:PDFFont):HeaderGeometry{
  let size=9;
  let lines=wrapText(title,bold,KIT_BOLD,size,TITLE_AREA_WIDTH);
  while(lines.length>MAX_HEADER_TITLE_LINES&&size>MIN_HEADER_TITLE_SIZE){
    size-=0.5;
    lines=wrapText(title,bold,KIT_BOLD,size,TITLE_AREA_WIDTH);
  }
  const leading=size+3;
  const height=Math.max(HEADER_HEIGHT,HEADER_TITLE_TOP+lines.length*leading+8);
  return {lines,size,leading,height,bodyTop:PAGE_HEIGHT-height-14};
}

class PdfLayout{
  readonly doc:PDFDocument;
  readonly pages:PDFPage[]=[];
  readonly titles:string[]=[];
  readonly headers:HeaderGeometry[]=[];
  readonly regular:PDFFont;
  readonly bold:PDFFont;
  page!:PDFPage;
  header!:HeaderGeometry;
  y=BODY_TOP;
  currentTitle='Reporting-Zentrum';

  constructor(doc:PDFDocument,regular:PDFFont,bold:PDFFont){
    this.doc=doc;this.regular=regular;this.bold=bold;
  }
  newPage(title:string){
    this.currentTitle=title;
    this.page=this.doc.addPage([PAGE_WIDTH,PAGE_HEIGHT]);
    this.pages.push(this.page);
    this.titles.push(title);
    this.header=headerGeometry(title,this.bold);
    this.headers.push(this.header);
    this.y=this.header.bodyTop;
  }
  need(height:number){
    if(this.y-height<BODY_BOTTOM)this.newPage(this.currentTitle);
  }
  rect(x:number,bottom:number,width:number,height:number,fill:Rgb,page=this.page){
    page.drawRectangle({x,y:bottom,width,height,color:color(fill)});
  }
  line(x1:number,y1:number,x2:number,y2:number,fill:Rgb=COLORS.line,thickness=0.6){
    this.page.drawLine({start:{x:x1,y:y1},end:{x:x2,y:y2},color:color(fill),thickness});
  }
  text(value:string,options:TextOptions={}){
    const font=options.font??this.regular;
    const kit=font===this.bold?KIT_BOLD:KIT_REGULAR;
    const size=options.size??9;
    const leading=options.leading??Math.max(size+2,11);
    const x=options.x??MARGIN;
    const maxWidth=options.maxWidth??PAGE_WIDTH-MARGIN-x;
    const lines=wrapText(value,font,kit,size,maxWidth);
    for(const line of lines){
      this.need(leading);
      this.page.drawText(line,{x,y:this.y- size,size,font,color:color(options.color??COLORS.dark)});
      this.y-=leading;
    }
    return lines;
  }
  space(height:number){
    this.need(height);
    this.y-=height;
  }
  finalize(runningTitle:string){
    const total=this.pages.length;
    const generated=berlinDateTime(new Date());
    this.pages.forEach((page,index)=>{
      const title=this.titles[index]??runningTitle;
      const geometry=this.headers[index]??headerGeometry(title,this.bold);
      this.rect(0,PAGE_HEIGHT-geometry.height,PAGE_WIDTH,geometry.height,COLORS.navy,page);
      geometry.lines.forEach((line,lineIndex)=>page.drawText(line,{
        x:MARGIN,y:PAGE_HEIGHT-HEADER_TITLE_TOP-lineIndex*geometry.leading,
        size:geometry.size,font:this.bold,color:color(COLORS.light),
      }));
      const pageNumber=`Seite ${index+1} von ${total}`;
      const pageNumberWidth=this.regular.widthOfTextAtSize(pageNumber,8);
      page.drawText(pageNumber,{
        x:PAGE_WIDTH-MARGIN-pageNumberWidth,y:PAGE_HEIGHT-25,size:8,
        font:this.regular,color:color(COLORS.white),
      });
      page.drawLine({
        start:{x:MARGIN,y:48},end:{x:PAGE_WIDTH-MARGIN,y:48},
        color:color(COLORS.line),thickness:0.6,
      });
      page.drawText(`Vertraulich · Nur für den benannten Kunden · Erstellt am ${generated} (Europe/Berlin)`,{
        x:MARGIN,y:32,size:7,font:this.regular,color:color(COLORS.muted),
      });
    });
  }
}

async function createLayout(){
  const doc=await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const regular=await doc.embedFont(FONT_REGULAR,{subset:true});
  const bold=await doc.embedFont(FONT_BOLD,{subset:true});
  return {doc,layout:new PdfLayout(doc,regular,bold),regular,bold};
}

type TableColumn={label:string;width:number};
function drawTable(layout:PdfLayout,title:string,columns:TableColumn[],rows:(string|number)[][]){
  layout.newPage(title);
  const headerLines=columns.map(column=>wrapText(column.label,layout.bold,KIT_BOLD,8,
    Math.max(8,column.width-12)));
  const headerHeight=Math.max(22,Math.max(...headerLines.map(lines=>lines.length))*10+8);
  const drawHeader=()=>{
    layout.need(headerHeight);
    layout.rect(MARGIN,layout.y-headerHeight,CONTENT_WIDTH,headerHeight,COLORS.blue);
    let x=MARGIN;
    columns.forEach((column,columnIndex)=>{
      headerLines[columnIndex].forEach((line,lineIndex)=>layout.page.drawText(line,{
        x:x+6,y:layout.y-13-lineIndex*10,size:8,font:layout.bold,color:color(COLORS.white),
      }));
      x+=column.width;
    });
    layout.y-=headerHeight;
  };
  const textSize=7.6;
  const textLeading=10;
  drawHeader();
  rows.forEach((row,rowIndex)=>{
    const cells=row.map((value,columnIndex)=>wrapText(String(value??''),layout.regular,KIT_REGULAR,
      textSize,Math.max(8,columns[columnIndex].width-12)));
    const lines=Math.max(1,...cells.map(cell=>cell.length));
    // Eine einzelne sehr lange Zelle wird über mehrere Seiten fortgesetzt;
    // dabei geht keine Zeile verloren und die Überschrift wird wiederholt.
    for(let from=0;from<lines;){
      const capacity=Math.max(1,Math.floor((layout.y-BODY_BOTTOM-8-8)/textLeading));
      const count=Math.min(capacity,lines-from);
      const height=Math.max(22,count*textLeading+8);
      if(layout.y-height<BODY_BOTTOM&&from===0){
        layout.newPage(title);
        drawHeader();
        continue;
      }
      if(rowIndex%2===0)layout.rect(MARGIN,layout.y-height+4,CONTENT_WIDTH,height,COLORS.light);
      let x=MARGIN;
      columns.forEach((column,columnIndex)=>{
        cells[columnIndex].slice(from,from+count).forEach((line,lineIndex)=>layout.page.drawText(line,{
          x:x+6,y:layout.y-textSize-lineIndex*textLeading,size:textSize,
          font:layout.regular,color:color(COLORS.dark),
        }));
        x+=column.width;
      });
      layout.y-=height;
      from+=count;
      if(from<lines){
        layout.newPage(title);
        drawHeader();
      }
    }
  });
}

function reportStatusLabel(status:string):string{
  const labels:Record<string,string>={
    draft:'Entwurf',in_review:'In Prüfung',approved:'Freigegeben',
    rejected:'Zurückgegeben',revoked:'Widerrufen',
  };
  return labels[status]??status??'Unbekannt';
}

/** Vollständiger, mehrseitiger PDF-Bericht im klassischen Textlayout. */
export async function pdfReportLines(lines:string[]):Promise<Buffer>{
  const {doc,layout,regular}=await createLayout();
  const runningTitle=lines[0]??'Reporting-Zentrum';
  layout.newPage(runningTitle);
  for(const line of lines)layout.text(line,{font:regular,size:9,leading:LEADING,color:COLORS.dark});
  layout.finalize(runningTitle);
  return Buffer.from(await doc.save({useObjectStreams:false}));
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
  report_number?:string|null;release_status?:string|null;report_version?:number;
  snapshot_at?:string|Date|null;export_version?:number;documentation_profile?:string|null;
};

export const COMPLETENESS_LABEL='Datenfeld-Vollständigkeit';
export const COMPLETENESS_NOTE='Anteil der Datensätze, bei denen alle definierten Pflichtfelder vorhanden sind.';

type KpiCardInput={label:string;value:string;x:number;width:number;tone:Rgb};
const KPI_LABEL_SIZE=8.5;
const KPI_LABEL_LEADING=10.5;
const KPI_LABEL_TOP=18;
const KPI_VALUE_GAP=8;
const KPI_VALUE_LEADING=20;
const KPI_DIVIDER_GAP=8;
const KPI_BOTTOM_PADDING=10;
const KPI_MIN_HEIGHT=74;

/** Große Werte werden verkleinert, aber niemals verworfen. */
function kpiValueSize(value:string,font:PDFFont,kit:FontkitFont,availableWidth:number){
  for(const size of [18,16,14,12,10])
    if(wrapText(value,font,kit,size,availableWidth).length===1)return size;
  return 10;
}

function kpiCards(layout:PdfLayout,cards:KpiCardInput[]){
  if(!cards.length)return;
  const prepared=cards.map(card=>{
    const availableWidth=Math.max(8,card.width-20);
    const labelLines=wrapText(card.label,layout.bold,KIT_BOLD,KPI_LABEL_SIZE,availableWidth);
    const valueSize=kpiValueSize(card.value,layout.bold,KIT_BOLD,availableWidth);
    const valueLines=wrapText(card.value,layout.bold,KIT_BOLD,valueSize,availableWidth);
    const firstValueOffset=KPI_LABEL_TOP+(labelLines.length-1)*KPI_LABEL_LEADING
      +KPI_LABEL_SIZE*0.2+KPI_VALUE_GAP+valueSize;
    const lastValueOffset=firstValueOffset+(valueLines.length-1)*KPI_VALUE_LEADING;
    const height=Math.max(KPI_MIN_HEIGHT,lastValueOffset+KPI_DIVIDER_GAP+KPI_BOTTOM_PADDING);
    return {card,labelLines,valueLines,valueSize,firstValueOffset,height};
  });
  const rowHeight=Math.max(...prepared.map(item=>item.height));
  layout.need(rowHeight+8);
  const top=layout.y;
  const dividerY=top-rowHeight+KPI_BOTTOM_PADDING;
  for(const item of prepared){
    const {card}=item;
    layout.rect(card.x,top-rowHeight,card.width,rowHeight,COLORS.white);
    layout.rect(card.x,top-rowHeight,card.width,4,card.tone);
    item.labelLines.forEach((line,index)=>layout.page.drawText(line,{
      x:card.x+10,y:top-KPI_LABEL_TOP-index*KPI_LABEL_LEADING,
      size:KPI_LABEL_SIZE,font:layout.bold,color:color(COLORS.muted),
    }));
    item.valueLines.forEach((line,index)=>layout.page.drawText(line,{
      x:card.x+10,y:top-item.firstValueOffset-index*KPI_VALUE_LEADING,
      size:item.valueSize,font:layout.bold,color:color(card.tone),
    }));
    layout.line(card.x+10,dividerY,card.x+card.width-10,dividerY,COLORS.line,0.4);
  }
  layout.y=top-rowHeight-8;
}

function cover(input:CustomerReportPdfInput,layout:PdfLayout){
  layout.newPage(input.title);
  layout.text('KUNDENBERICHT',{font:layout.bold,size:11,color:COLORS.teal});
  layout.space(6);
  layout.text(input.title,{font:layout.bold,size:24,leading:29,color:COLORS.navy});
  layout.space(8);
  layout.text(`${input.kind_label} · Zeitraum ${input.from} bis ${input.to}`,
    {size:10,color:COLORS.muted});
  layout.space(18);
  layout.text('Auftraggeber',{font:layout.bold,size:9,color:COLORS.muted});
  layout.text(input.customer_name??'Ohne Kundenbezeichnung',
    {font:layout.bold,size:15,leading:19,color:COLORS.dark});
  layout.space(8);
  layout.text(`Berichtsnummer: ${input.report_number??'–'}`,{size:9,color:COLORS.muted});
  layout.text(`Snapshot-Version: ${input.report_version??1} · Exportversion: ${input.export_version??2}`,
    {size:9,color:COLORS.muted});
  layout.space(14);
  kpiCards(layout,[
    {label:'Nachweise',value:String(input.summary.total),x:MARGIN,width:120,tone:COLORS.blue},
    {label:COMPLETENESS_LABEL,
      value:input.summary.completeness_percent===null?'–':`${input.summary.completeness_percent} %`,
      x:MARGIN+130,width:120,tone:COLORS.teal},
    {label:'Freigabestatus',value:reportStatusLabel(input.release_status??'approved'),
      x:MARGIN+260,width:CONTENT_WIDTH-260,tone:COLORS.navy},
  ]);
  layout.space(8);
  layout.text('Integritätsnachweis',{font:layout.bold,size:10,color:COLORS.blue});
  layout.text(`SHA-256: ${input.fingerprint}`,{size:8,leading:11});
  layout.text(`Snapshotschutz: Exportversion ${input.export_version??2} · Datenstand ${berlinDateTime(input.snapshot_at)}`,
    {size:8,leading:11,color:COLORS.muted});
  layout.text(input.documentation_profile??'DIN 77200 – Dokumentationsprofil, keine Zertifizierung',
    {size:7.5,leading:10,color:COLORS.muted});
  layout.space(8);
  layout.text(`Erstellt am ${berlinDateTime(new Date())} · Europe/Berlin`,
    {size:8,color:COLORS.muted});
  layout.text('Alle Werte stammen aus freigegebenen, unveränderlichen Snapshots.',
    {size:8,color:COLORS.muted});
}

function summary(input:CustomerReportPdfInput,layout:PdfLayout){
  layout.newPage('Management-Zusammenfassung');
  layout.text('Management-Zusammenfassung',{font:layout.bold,size:17,leading:21,color:COLORS.dark});
  layout.text('Kennzahlen und Vergleichswerte basieren ausschließlich auf dem gespeicherten Snapshot.',
    {size:8.5,color:COLORS.muted});
  layout.space(10);
  const cardWidth=(CONTENT_WIDTH-3*10)/4;
  kpiCards(layout,[
    {label:'Nachweise gesamt',value:String(input.summary.total),x:MARGIN,width:cardWidth,tone:COLORS.blue},
    {label:'Abgeschlossene Nachweise',value:String(input.summary.closed),
      x:MARGIN+cardWidth+10,width:cardWidth,tone:COLORS.teal},
    {label:'Nicht abgeschlossene Nachweise',value:String(input.summary.open),
      x:MARGIN+(cardWidth+10)*2,width:cardWidth,tone:COLORS.amber},
    {label:'Auffällige Nachweise',value:String(input.summary.notable),
      x:MARGIN+(cardWidth+10)*3,width:cardWidth,tone:COLORS.navy},
  ]);
  layout.space(12);
  const comparison=input.comparison;
  if(comparison?.available){
    const change=comparison.change_percent===null?'–':`${comparison.change_percent>0?'+':''}${comparison.change_percent} %`;
    layout.text(`Vorperiodenvergleich: ${comparison.previous_total} → ${comparison.current_total} Nachweise (${change})`,
      {size:10,color:COLORS.blue});
  }else layout.text(comparison?.note??'Kein Vergleichswert im gespeicherten Snapshot vorhanden.',
    {size:9,color:COLORS.muted});
  layout.space(8);
  layout.text(`${COMPLETENESS_LABEL}: ${input.summary.completeness_percent===null
    ?'–':`${input.summary.completeness_percent} %`}`,{font:layout.bold,size:10,color:COLORS.blue});
  layout.text(input.summary.completeness_note??COMPLETENESS_NOTE,
    {size:8.5,color:COLORS.muted});
  layout.space(12);
  layout.text('Statusverteilung',{font:layout.bold,size:12,leading:16,color:COLORS.dark});
  const statuses=Object.entries(input.summary.by_status).sort((a,b)=>b[1]-a[1]).slice(0,6);
  const max=Math.max(1,...statuses.map(([,value])=>value));
  if(!statuses.length)layout.text('Keine Daten im Berichtszeitraum.',{size:9,color:COLORS.muted});
  for(const [label,value] of statuses){
    const labelLines=wrapText(label,layout.regular,KIT_REGULAR,9,100);
    const extra=Math.max(24,labelLines.length*11+4);
    layout.need(labelLines.length*11+extra);
    layout.text(label,{size:9,x:MARGIN,maxWidth:100});
    layout.rect(155,layout.y-27,300,10,COLORS.light);
    layout.rect(155,layout.y-27,Math.max(2,(value/max)*300),10,COLORS.blue);
    layout.page.drawText(String(value),{x:465,y:layout.y-9,size:9,font:layout.bold,color:color(COLORS.dark)});
    layout.y-=extra;
  }
  layout.space(10);
  const categories=Object.entries(input.summary.by_category)
    .sort((a,b)=>b[1]-a[1])
    .map(([label,value])=>[label,`${value} / ${input.summary.total}`]);
  drawTable(layout,'Verteilung nach Bezeichnung',
    [{label:'Bezeichnung',width:CONTENT_WIDTH-90},{label:'Anteil',width:90}],categories);
}

function details(input:CustomerReportPdfInput,layout:PdfLayout){
  const columns:TableColumn[]=[
    {label:'Zeitpunkt (Europe/Berlin)',width:110},
    {label:'Objekt',width:84},
    {label:'Kategorie',width:62},
    {label:'Bezeichnung',width:120},
    {label:'Status',width:66},
    {label:'Kennzahl',width:CONTENT_WIDTH-442},
  ];
  const rows=input.rows.map(row=>[
    berlinDateTime(row.occurred_at),row.site_name??'Ohne Objektzuordnung',
    row.category,row.label,row.status,String(row.metric),
  ]);
  if(!rows.length){
    layout.newPage('Nachweisdetails');
    layout.text('Keine Nachweise im gewählten Zeitraum.',{size:9,color:COLORS.muted});
    return;
  }
  drawTable(layout,'Nachweisdetails',columns,rows);
}

/**
 * Gestalteter Kundenbericht: Deckblatt, Management-Kennzahlen,
 * Vorperiodenvergleich, Verteilungen und vollständige Nachweistabelle.
 */
export async function pdfCustomerReport(input:CustomerReportPdfInput):Promise<Buffer>{
  const {doc,layout}=await createLayout();
  cover(input,layout);
  summary(input,layout);
  details(input,layout);
  layout.finalize(input.title);
  return Buffer.from(await doc.save({useObjectStreams:false}));
}

/** Rückwärtskompatibler Einstieg für ältere Berichtsrouten. */
export async function pdfReport(text:string):Promise<Buffer>{
  return pdfReportLines(String(text??'').split('\n'));
}

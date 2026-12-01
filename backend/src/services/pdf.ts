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

class PdfLayout{
  readonly doc:PDFDocument;
  readonly pages:PDFPage[]=[];
  readonly titles:string[]=[];
  readonly regular:PDFFont;
  readonly bold:PDFFont;
  page!:PDFPage;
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
    this.y=BODY_TOP;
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
  finalize(runningTitle:string,options:{version?:number|null;footer?:string|null}={}){
    const total=this.pages.length;
    const generated=berlinDateTime(new Date());
    this.pages.forEach((page,index)=>{
      const title=this.titles[index]??runningTitle;
      this.rect(0,PAGE_HEIGHT-HEADER_HEIGHT,PAGE_WIDTH,HEADER_HEIGHT,COLORS.navy,page);
      const titleLines=wrapText(title,this.bold,KIT_BOLD,9,CONTENT_WIDTH-150);
      titleLines.forEach((line,lineIndex)=>page.drawText(line,{
        x:MARGIN,y:PAGE_HEIGHT-20-lineIndex*11,size:9,font:this.bold,color:color(COLORS.light),
      }));
      page.drawText(`Seite ${index+1} von ${total}`,{
        x:PAGE_WIDTH-MARGIN-76,y:PAGE_HEIGHT-25,size:8,font:this.regular,color:color(COLORS.white),
      });
      page.drawLine({
        start:{x:MARGIN,y:48},end:{x:PAGE_WIDTH-MARGIN,y:48},
        color:color(COLORS.line),thickness:0.6,
      });
      const version=options.version?` · Berichtsversion ${options.version}`:'';
      const footer=options.footer?.trim()||'Vertraulich · Nur für den benannten Kunden';
      page.drawText(`${footer}${version} · Erstellt am ${generated} (Europe/Berlin)`,{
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
export type CustomerReportPdfBranding={
  company_name?:string|null;primary_color?:string|null;accent_color?:string|null;
  header_text?:string|null;footer_text?:string|null;contact_name?:string|null;
  contact_email?:string|null;logo_data_url?:string|null;
};
export type CustomerReportPdfTemplate={
  name?:string|null;version?:number|null;branding?:CustomerReportPdfBranding|null;
  sections?:string[]|null;
};
export type CustomerReportPdfInput={
  title:string;kind_label:string;customer_name:string|null;from:string;to:string;
  rows:CustomerReportPdfRow[];summary:CustomerReportPdfSummary;
  comparison?:CustomerReportPdfComparison|null;fingerprint:string;
  report_number?:string|null;release_status?:string|null;report_version?:number;
  snapshot_at?:string|Date|null;export_version?:number;documentation_profile?:string|null;
  report_type?:string|null;report_type_label?:string|null;template?:CustomerReportPdfTemplate|null;
};

export const COMPLETENESS_LABEL='Datenfeld-Vollständigkeit';
export const COMPLETENESS_NOTE='Anteil der Datensätzen, bei denen alle definierten Pflichtfelder vorhanden sind.';

function kpiCard(layout:PdfLayout,label:string,value:string,x:number,width:number,tone:Rgb){
  layout.need(82);
  const top=layout.y;
  layout.rect(x,top-74,width,74,COLORS.white);
  layout.rect(x,top-74,width,4,tone);
  wrapText(label,layout.bold,KIT_BOLD,8.5,width-20).slice(0,2).forEach((line,index)=>
    layout.page.drawText(line,{
      x:x+10,y:top-20-index*10,size:8.5,font:layout.bold,color:color(COLORS.muted),
    }));
  const valueLines=wrapText(value,layout.bold,KIT_BOLD,18,width-20);
  valueLines.slice(0,2).forEach((line,index)=>layout.page.drawText(line,{
    x:x+10,y:top-48-index*18,size:18,font:layout.bold,color:color(tone),
  }));
  layout.line(x+10,top-64,x+width-10,top-64,COLORS.line,0.4);
  layout.y=top-82;
}

function hexRgb(value:string|undefined|null,fallback:Rgb):Rgb{
  if(!value||!/^#[0-9a-fA-F]{6}$/.test(value))return fallback;
  return [parseInt(value.slice(1,3),16)/255,parseInt(value.slice(3,5),16)/255,parseInt(value.slice(5,7),16)/255];
}
function templateBranding(input:CustomerReportPdfInput){
  const branding=input.template?.branding??{};
  return {
    primary:hexRgb(branding.primary_color,COLORS.navy),
    accent:hexRgb(branding.accent_color,COLORS.teal),
    footer:branding.footer_text??null,
    company:branding.company_name??null,
    header:branding.header_text??null,
    contactName:branding.contact_name??null,
    contactEmail:branding.contact_email??null,
    logo:branding.logo_data_url??null,
  };
}
function hasSection(input:CustomerReportPdfInput,key:string){
  const sections=input.template?.sections;
  return !Array.isArray(sections)||sections.length===0||sections.includes(key);
}
async function cover(input:CustomerReportPdfInput,layout:PdfLayout){
  const brand=templateBranding(input);
  layout.newPage(input.title);
  if(brand.logo){
    try{
      const base64=brand.logo.split(',')[1]??'';
      const png=Buffer.from(base64,'base64');
      if(png.length>0&&png.length<=300_000){
        const image=await layout.doc.embedPng(png);
        const scale=Math.min(1,54/image.height);
        layout.page.drawImage(image,{
          x:MARGIN,y:layout.y-image.height*scale,width:image.width*scale,height:image.height*scale,
        });
        layout.y-=image.height*scale+12;
      }
    }catch{/* Ein ungültiges Logo darf den Bericht nicht blockieren. */}
  }
  layout.rect(MARGIN,layout.y-4,44,4,brand.accent);
  layout.space(12);
  layout.text(brand.header||brand.company||'KUNDENBERICHT',
    {font:layout.bold,size:9,color:brand.accent});
  layout.space(2);
  layout.text(input.title,{font:layout.bold,size:24,leading:29,color:brand.primary});
  layout.space(8);
  layout.text(`${input.report_type_label??input.kind_label} · Zeitraum ${input.from} bis ${input.to}`,
    {size:10,color:COLORS.muted});
  layout.space(18);
  layout.text('Auftraggeber',{font:layout.bold,size:9,color:COLORS.muted});
  layout.text(input.customer_name??'Ohne Kundenbezeichnung',
    {font:layout.bold,size:15,leading:19,color:COLORS.dark});
  layout.space(8);
  layout.text(`Berichtsnummer: ${input.report_number??'–'}`,{size:9,color:COLORS.muted});
  layout.text(`Berichtsversion: ${input.report_version??1}${input.template?.version
    ?` · Vorlagenversion: ${input.template.version}`:''}`,{size:9,color:COLORS.muted});
  if(brand.company)layout.text(`Erstellt für: ${brand.company}`,{size:8,color:COLORS.muted});
  layout.space(14);
  const cardWidth=(CONTENT_WIDTH-20)/3;
  kpiCard(layout,'Nachweise',String(input.summary.total),MARGIN,cardWidth,brand.primary);
  layout.y+=82;
  kpiCard(layout,COMPLETENESS_LABEL,
    input.summary.completeness_percent===null?'–':`${input.summary.completeness_percent} %`,
    MARGIN+cardWidth+10,cardWidth,brand.accent);
  layout.y+=82;
  kpiCard(layout,'Freigabestatus',reportStatusLabel(input.release_status??'approved'),
    MARGIN+(cardWidth+10)*2,cardWidth,brand.primary);
  layout.space(10);
  if(brand.contactName||brand.contactEmail){
    layout.text('Ansprechpartner',{font:layout.bold,size:9,color:COLORS.muted});
    if(brand.contactName)layout.text(brand.contactName,{size:9});
    if(brand.contactEmail)layout.text(brand.contactEmail,{size:9,color:COLORS.muted});
    layout.space(6);
  }
  layout.text(input.documentation_profile??'DIN 77200 – Dokumentationsprofil, keine Zertifizierung',
    {size:7.5,leading:10,color:COLORS.muted});
  layout.text('Alle Werte stammen aus freigegebenen, unveränderlichen Snapshots.',
    {size:8,color:COLORS.muted});
}

function contents(input:CustomerReportPdfInput,layout:PdfLayout){
  const brand=templateBranding(input);
  const entries:string[][]=[
    ['summary','Management-Zusammenfassung','Kennzahlen und Vorperiodenvergleich'],
    ['distribution','Verteilungen','Status, Kategorien und Objekte'],
    ['evidence','Nachweise und Vorfälle','Vollständige Nachweistabelle'],
    ['measures','Maßnahmen','Maßnahmen mit Status und Fälligkeit'],
    ['handover','Schichtübergabe','Bestätigte Übergaben'],
    ['site','Objektübersicht','Nachweise je Objekt'],
    ['signature','Unterschrift und Freigabe','Bestätigung des Empfängers'],
    ['attachments','Anlagen und Hinweise','Ergänzende Dokumente und Hinweise'],
  ].filter(entry=>hasSection(input,entry[0]));
  layout.newPage('Inhaltsübersicht');
  layout.text('Inhaltsübersicht',{font:layout.bold,size:17,leading:21,color:brand.primary});
  layout.text('Dieser Bericht enthält ausschließlich freigegebene, kundenfähige Inhalte.',
    {size:8.5,color:COLORS.muted});
  layout.space(12);
  entries.forEach((entry,index)=>{
    layout.need(30);
    layout.text(`${index+1}. ${entry[1]}`,{font:layout.bold,size:11,leading:15,color:COLORS.dark});
    layout.text(entry[2],{size:8.5,leading:11,color:COLORS.muted});
    layout.space(4);
  });
  layout.space(8);
  layout.text('Hinweis: Interne Notizen, Bewertungen, Personaldaten und technische Integritätsdetails sind nicht Bestandteil dieses Kundenberichts.',
    {size:8,leading:11,color:COLORS.muted});
}

function summary(input:CustomerReportPdfInput,layout:PdfLayout){
  const brand=templateBranding(input);
  layout.newPage('Management-Zusammenfassung');
  layout.text('Management-Zusammenfassung',{font:layout.bold,size:17,leading:21,color:COLORS.dark});
  layout.text('Kennzahlen und Vergleichswerte basieren ausschließlich auf dem gespeicherten Snapshot.',
    {size:8.5,color:COLORS.muted});
  layout.space(10);
  const cardWidth=(CONTENT_WIDTH-3*10)/4;
  kpiCard(layout,'Nachweise gesamt',String(input.summary.total),MARGIN,cardWidth,brand.primary);
  layout.y+=82;
  kpiCard(layout,'Abgeschlossene Nachweise',String(input.summary.closed),MARGIN+cardWidth+10,cardWidth,brand.accent);
  layout.y+=82;
  kpiCard(layout,'Nicht abgeschlossene Nachweise',String(input.summary.open),MARGIN+(cardWidth+10)*2,cardWidth,COLORS.amber);
  layout.y+=82;
  kpiCard(layout,'Auffällige Nachweise',String(input.summary.notable),MARGIN+(cardWidth+10)*3,cardWidth,brand.primary);
  layout.space(12);
  const comparison=input.comparison;
  if(comparison?.available){
    const change=comparison.change_percent===null?'–':`${comparison.change_percent>0?'+':''}${comparison.change_percent} %`;
    layout.text(`Vorperiodenvergleich: ${comparison.previous_total} → ${comparison.current_total} Nachweise (${change})`,
      {size:10,color:brand.accent});
  }else layout.text(comparison?.note??'Kein Vergleichswert im gespeicherten Snapshot vorhanden.',
    {size:9,color:COLORS.muted});
  layout.space(8);
  layout.text(`${COMPLETENESS_LABEL}: ${input.summary.completeness_percent===null
    ?'–':`${input.summary.completeness_percent} %`}`,{font:layout.bold,size:10,color:brand.accent});
  layout.text(input.summary.completeness_note??COMPLETENESS_NOTE,
    {size:8.5,color:COLORS.muted});
  layout.space(12);
  if(hasSection(input,'distribution')){
    layout.text('Statusverteilung',{font:layout.bold,size:12,leading:16,color:COLORS.dark});
    const statuses=Object.entries(input.summary.by_status).sort((a,b)=>b[1]-a[1]).slice(0,8);
    const max=Math.max(1,...statuses.map(([,value])=>value));
    if(!statuses.length)layout.text('Keine Daten im Berichtszeitraum.',{size:9,color:COLORS.muted});
    for(const [label,value] of statuses){
      layout.need(24);
      layout.text(label,{size:9,x:MARGIN,maxWidth:100});
      layout.rect(155,layout.y-27,300,10,COLORS.light);
      layout.rect(155,layout.y-27,Math.max(2,(value/max)*300),10,brand.primary);
      layout.page.drawText(String(value),{x:465,y:layout.y-9,size:9,font:layout.bold,color:color(COLORS.dark)});
      layout.y-=24;
    }
    layout.space(10);
    const categories=Object.entries(input.summary.by_category)
      .sort((a,b)=>b[1]-a[1])
      .map(([label,value])=>[label,`${value} / ${input.summary.total}`]);
    drawTable(layout,'Verteilung nach Bezeichnung',
      [{label:'Bezeichnung',width:CONTENT_WIDTH-90},{label:'Anteil',width:90}],categories);
  }
}

function details(input:CustomerReportPdfInput,layout:PdfLayout,title='Nachweisdetails',filter?:string){
  const columns:TableColumn[]=[
    {label:'Zeitpunkt (Europe/Berlin)',width:110},
    {label:'Objekt',width:84},
    {label:'Kategorie',width:62},
    {label:'Bezeichnung',width:120},
    {label:'Status',width:66},
    {label:'Kennzahl',width:CONTENT_WIDTH-442},
  ];
  const source=filter?input.rows.filter(row=>row.category===filter):input.rows;
  const rows=source.map(row=>[
    berlinDateTime(row.occurred_at),row.site_name??'Ohne Objektzuordnung',
    row.category,row.label,row.status,String(row.metric),
  ]);
  if(!rows.length){
    layout.newPage(title);
    layout.text('Keine Nachweise im gewählten Zeitraum.',{size:9,color:COLORS.muted});
    return;
  }
  drawTable(layout,title,columns,rows);
}

function siteOverview(input:CustomerReportPdfInput,layout:PdfLayout){
  const entries=Object.entries(input.summary.by_site).sort((a,b)=>b[1]-a[1]);
  drawTable(layout,'Objektübersicht',
    [{label:'Objekt',width:CONTENT_WIDTH-110},{label:'Nachweise',width:110}],
    entries.map(([label,value])=>[label,String(value)]));
}
function signatures(input:CustomerReportPdfInput,layout:PdfLayout){
  layout.newPage('Unterschrift und Freigabe');
  layout.text('Unterschrift und Freigabe',{font:layout.bold,size:17,leading:21,color:COLORS.dark});
  layout.text('Der Empfänger bestätigt den Erhalt des Berichts. Die Freigabe erfolgte nachvollziehbar im Vier-Augen-Prinzip.',
    {size:8.5,leading:11,color:COLORS.muted});
  layout.space(28);
  layout.line(MARGIN,layout.y,MARGIN+190,layout.y,COLORS.line,0.8);
  layout.text('Ort, Datum',{size:8,color:COLORS.muted});
  layout.space(38);
  layout.line(MARGIN,layout.y,MARGIN+230,layout.y,COLORS.line,0.8);
  layout.text(input.customer_name??'Kunde',{size:8,color:COLORS.muted});
}
function attachments(input:CustomerReportPdfInput,layout:PdfLayout){
  layout.newPage('Anlagen und Hinweise');
  layout.text('Anlagen und Hinweise',{font:layout.bold,size:17,leading:21,color:COLORS.dark});
  layout.text('Zusätzliche Anlagen werden ausschließlich über die vorhandene DMS-Ablage bereitgestellt. Nicht freigegebene Dokumente sind nicht Bestandteil dieses Berichts.',
    {size:9,leading:13,color:COLORS.dark});
  layout.space(10);
  layout.text('Dokumentationsprofil: '+(input.documentation_profile??'DIN 77200 – Dokumentationsprofil, keine Zertifizierung'),
    {size:8.5,color:COLORS.muted});
}

/**
 * Gestalteter, vorlagenfähiger Kundenbericht: Deckblatt, Inhaltsübersicht,
 * Management-Kennzahlen, Abschnitte mit wiederholten Tabellenköpfen und
 * Fußzeile mit Version/Seite. Enthält bewusst keine Hashes, Audit- oder
 * Berechtigungsdetails.
 */
export async function pdfCustomerReport(input:CustomerReportPdfInput):Promise<Buffer>{
  const {doc,layout}=await createLayout();
  await cover(input,layout);
  contents(input,layout);
  if(hasSection(input,'summary'))summary(input,layout);
  if(hasSection(input,'evidence'))details(input,layout,'Nachweise und Vorfälle');
  if(hasSection(input,'measures'))details(input,layout,'Maßnahmen','Maßnahme');
  if(hasSection(input,'handover'))details(input,layout,'Schichtübergabe','Schichtübergabe');
  if(hasSection(input,'site'))siteOverview(input,layout);
  if(hasSection(input,'signature'))signatures(input,layout);
  if(hasSection(input,'attachments'))attachments(input,layout);
  layout.finalize(input.title,{version:input.report_version??1,footer:templateBranding(input).footer});
  return Buffer.from(await doc.save({useObjectStreams:false}));
}

/** Rückwärtskompatibler Einstieg für ältere Berichtsrouten. */
export async function pdfReport(text:string):Promise<Buffer>{
  return pdfReportLines(String(text??'').split('\n'));
}

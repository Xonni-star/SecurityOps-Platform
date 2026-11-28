/**
 * Mehrseitiger, abhängigkeitsfreier PDF-Berichtsgenerator.
 *
 * Es werden echte Seitenschreibarten und xref-Offsets aus den finalen Bytes
 * berechnet. Texte werden in WinAnsi codiert, damit Umlaute und deutsche
 * Sonderzeichen in Tabellenprogrammen und PDF-Readern korrekt erscheinen.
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

/** Vollständiger, mehrseitiger PDF-Bericht. */
export function pdfReportLines(lines:string[]){
  const wrapped=lines.flatMap(line=>String(line).split(/\r?\n/).flatMap(part=>wrapLine(part)));
  const pageCount=Math.max(1,Math.ceil(wrapped.length/LINES_PER_PAGE));
  const runningTitle=wrapped[0]??'Reporting-Zentrum';
  const pages=Array.from({length:pageCount},(_,index)=>
    pageContent(wrapped.slice(index*LINES_PER_PAGE,(index+1)*LINES_PER_PAGE),index+1,pageCount,runningTitle),
  );
  const fontId=3;
  const firstPageId=4;
  const objectCount=3+pages.length*2;
  const pageIds=pages.map((_,index)=>firstPageId+index*2);
  const objects:string[]=[];
  objects[1]='<< /Type /Catalog /Pages 2 0 R>>';
  objects[2]=`<< /Type /Pages /Kids [${pageIds.map(id=>`${id} 0 R`).join(' ')}] /Count ${pageCount}>>`;
  objects[fontId]='<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding>>';
  pages.forEach((content,index)=>{
    const pageId=firstPageId+index*2;
    const contentId=pageId+1;
    objects[pageId]=`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Contents ${contentId} 0 R /Resources<< /Font<< /F1 ${fontId} 0 R>>>>>>`;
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
  append(`trailer\n<< /Size ${objectCount+1} /Root 1 0 R>>\nstartxref\n${xrefOffset}\n%%EOF\n`);
  return Buffer.concat(chunks);
}

/** Rückwärtskompatibler Einstieg für ältere Berichtsrouten. */
export function pdfReport(text:string){
  return pdfReportLines(String(text??'').split('\n'));
}

/**
 * Prüfhilfe für echte PDF-Dateien: extrahiert Text über die eingebetteten
 * ToUnicode-CMaps der erzeugten Dokumente. Damit testen wir nicht geratene
 * Byte-Muster, sondern den tatsächlich im PDF gespeicherten Unicode-Text.
 * Zusätzlich werden Schriftgröße, Position und gemessene Textbreite je
 * Textsegment aus dem Content-Stream gelesen, damit Layouttests echte
 * Kollisionen und Überläufe prüfen können.
 */
import {readFileSync} from 'node:fs';
import fontkit from '@pdf-lib/fontkit';
import {
  decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName,
} from 'pdf-lib';

const KIT_REGULAR=fontkit.create(readFileSync(new URL('../../assets/fonts/DejaVuSans.ttf',import.meta.url)));
const KIT_BOLD=fontkit.create(readFileSync(new URL('../../assets/fonts/DejaVuSans-Bold.ttf',import.meta.url)));

function cmap(data:Uint8Array){
  const source=new TextDecoder('utf8').decode(data);
  const block=source.split('beginbfchar')[1]?.split('endbfchar')[0]??'';
  const map=new Map<number,string>();
  for(const match of block.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g))
    map.set(parseInt(match[1],16),match[2]);
  return map;
}

function decodeGlyphs(hex:string,map:Map<number,string>){
  let result='';
  for(let index=0;index<hex.length;index+=4){
    const unicode=map.get(parseInt(hex.slice(index,index+4),16));
    // pdf-lib schreibt pro Glyphe eine UTF-16-Codeeinheit; Ligaturen wie „fi“
    // können mehrere Einheiten in einem ToUnicode-Ziel enthalten.
    result+=unicode
      ?Array.from({length:unicode.length/4},(_,index)=>
        String.fromCharCode(parseInt(unicode.slice(index*4,index*4+4),16))).join('')
      :'?';
  }
  return result;
}

/** Breite mit derselben Schrift und Größe, die auch in den PDF gezogen wird. */
function textWidth(text:string,size:number,fontName:string){
  const kit=fontName.startsWith('DejaVuSans-Bold')?KIT_BOLD:KIT_REGULAR;
  let units=0;
  for(const position of kit.layout(text).positions)units+=position.xAdvance;
  return units/kit.unitsPerEm*size;
}

export type PdfTextSegment={
  page:number;
  text:string;
  x:number;
  y:number;
  size:number;
  font:string;
  width:number;
};
export type PdfLine={page:number;x:number;y:number};
export type ExtractedPdf={
  pages:string[];text:string;pageCount:number;segments:PdfTextSegment[];lines:PdfLine[];
};

export async function extractPdfText(buffer:Buffer):Promise<ExtractedPdf>{
  const document=await PDFDocument.load(buffer);
  const pages:string[]=[];
  const segments:PdfTextSegment[]=[];
  const lines:PdfLine[]=[];
  for(const [pageIndex,page] of document.getPages().entries()){
    const fonts=page.node.Resources().lookup(PDFName.of('Font'),PDFDict);
    const maps=new Map<string,Map<number,string>>();
    for(const key of fonts.keys()){
      const reference=fonts.lookup(key,PDFDict).get(PDFName.of('ToUnicode'));
      if(reference)maps.set(key.asString(),cmap(decodePDFRawStream(document.context.lookup(reference)).decode()));
    }
    const contents=page.node.Contents();
    const streams=contents instanceof PDFArray?contents.asArray():[contents];
    let text='';
    for(const reference of streams){
      const stream=new TextDecoder('latin1').decode(
        decodePDFRawStream(document.context.lookup(reference)).decode());
      for(const match of stream.matchAll(/([-\d.]+) ([-\d.]+) m/g))
        lines.push({page:pageIndex+1,x:Number(match[1]),y:Number(match[2])});
      let active='';
      let size=0;
      let x=0;
      let y=0;
      for(const match of stream.matchAll(
        /\/([^\s/]+)\s+([\d.]+)\s+Tf|1 0 0 1 ([-\d.]+) ([-\d.]+) Tm|<([0-9a-fA-F]+)>\s*Tj/g)){
        if(match[1]!==undefined){
          active=`/${match[1]}`;
          size=Number(match[2]);
        }else if(match[3]!==undefined){
          x=Number(match[3]);
          y=Number(match[4]);
        }else{
          const segmentText=decodeGlyphs(match[5],maps.get(active)??new Map());
          text+=segmentText;
          segments.push({
            page:pageIndex+1,text:segmentText,x,y,size,font:active,
            width:textWidth(segmentText,size,active),
          });
        }
      }
    }
    pages.push(text);
  }
  return {pages,text:pages.join('\n'),pageCount:document.getPageCount(),segments,lines};
}

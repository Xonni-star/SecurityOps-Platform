/**
 * Prüfhilfe für echte PDF-Dateien: extrahiert Text über die eingebetteten
 * ToUnicode-CMaps der erzeugten Dokumente. Damit testen wir nicht geratene
 * Byte-Muster, sondern den tatsächlich im PDF gespeicherten Unicode-Text.
 */
import {
  decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName,
} from 'pdf-lib';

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

export type ExtractedPdf={pages:string[];text:string;pageCount:number};

export async function extractPdfText(buffer:Buffer):Promise<ExtractedPdf>{
  const document=await PDFDocument.load(buffer);
  const pages:string[]=[];
  for(const page of document.getPages()){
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
      let active='';
      for(const match of stream.matchAll(/\/([^\s/]+)\s+[\d.]+\s+Tf|<([0-9a-fA-F]+)>\s*Tj/g)){
        if(match[1]){active=`/${match[1]}`;continue;}
        text+=decodeGlyphs(match[2],maps.get(active)??new Map());
      }
    }
    pages.push(text);
  }
  return {pages,text:pages.join('\n'),pageCount:document.getPageCount()};
}

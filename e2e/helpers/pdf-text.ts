/** E2E-Prüfung echter PDF-Inhalte über die eingebetteten ToUnicode-CMaps. */
import {
  decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName,
} from 'pdf-lib';

export async function readPdfText(bytes:Buffer):Promise<string>{
  const document=await PDFDocument.load(bytes);
  let result='';
  for(const page of document.getPages()){
    const fonts=page.node.Resources().lookup(PDFName.of('Font'),PDFDict);
    const maps=new Map<string,Map<number,string>>();
    for(const key of fonts.keys()){
      const reference=fonts.lookup(key,PDFDict).get(PDFName.of('ToUnicode'));
      if(!reference)continue;
      const source=new TextDecoder('utf8').decode(
        decodePDFRawStream(document.context.lookup(reference)).decode());
      const block=source.split('beginbfchar')[1]?.split('endbfchar')[0]??'';
      const map=new Map<number,string>();
      for(const match of block.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g))
        map.set(parseInt(match[1],16),match[2]);
      maps.set(key.asString(),map);
    }
    const contents=page.node.Contents();
    const streams=contents instanceof PDFArray?contents.asArray():[contents];
    for(const reference of streams){
      const stream=new TextDecoder('latin1').decode(
        decodePDFRawStream(document.context.lookup(reference)).decode());
      let active='';
      for(const match of stream.matchAll(/\/([^\s/]+)\s+[\d.]+\s+Tf|<([0-9a-fA-F]+)>\s*Tj/g)){
        if(match[1]){active=`/${match[1]}`;continue;}
        const map=maps.get(active)??new Map<number,string>();
        for(let index=0;index<match[2].length;index+=4){
          const unicode=map.get(parseInt(match[2].slice(index,index+4),16));
          result+=unicode
            ?Array.from({length:unicode.length/4},(_,offset)=>
              String.fromCharCode(parseInt(unicode.slice(offset*4,offset*4+4),16))).join('')
            :'?';
        }
      }
    }
  }
  return result;
}

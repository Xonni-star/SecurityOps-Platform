/**
 * Abhängigkeitsfreier XLSX-Export (Office Open XML).
 *
 * Der Bestand nutzt bewusst kein Excel-Paket. Diese Datei erzeugt ein
 * vollständiges Arbeitsbuch: ZIP-Container, Inhaltstypen, Relationships,
 * Styles, Spaltenbreiten, Filter, eingefrorene Kopfzeilen und Inline-Strings.
 * Texte über der Excel-Zellengrenze werden nicht gekürzt, sondern in das
 * Blatt "Langtexte" ausgelagert und über die Ursprungszelle referenziert.
 */
type ZipSource={name:string;data:Buffer};
export const MAX_XLSX_CELL_CHARS=32767;

const CRC_TABLE=(()=>{
  const table=new Uint32Array(256);
  for(let n=0;n<256;n++){
    let c=n;
    for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;
    table[n]=c>>>0;
  }
  return table;
})();

function crc32(buffer:Buffer){
  let crc=0xffffffff;
  for(const byte of buffer)crc=(crc>>>8)^CRC_TABLE[(crc^byte)&0xff];
  return (crc^0xffffffff)>>>0;
}

function zip(files:ZipSource[]){
  const locals:Buffer[]=[];
  const centrals:Buffer[]=[];
  let offset=0;
  for(const file of files){
    const name=Buffer.from(file.name,'utf8');
    const crc=crc32(file.data);
    const local=Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50,0);
    local.writeUInt16LE(20,4);
    local.writeUInt16LE(0,6);
    local.writeUInt16LE(0,8);
    local.writeUInt16LE(0,10);
    local.writeUInt16LE(0x0021,12);
    local.writeUInt32LE(crc,14);
    local.writeUInt32LE(file.data.length,18);
    local.writeUInt32LE(file.data.length,22);
    local.writeUInt16LE(name.length,26);
    local.writeUInt16LE(0,28);
    locals.push(local,name,file.data);

    const central=Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50,0);
    central.writeUInt16LE(20,4);
    central.writeUInt16LE(20,6);
    central.writeUInt16LE(0,8);
    central.writeUInt16LE(0,10);
    central.writeUInt16LE(0,12);
    central.writeUInt16LE(0x0021,14);
    central.writeUInt32LE(crc,16);
    central.writeUInt32LE(file.data.length,20);
    central.writeUInt32LE(file.data.length,24);
    central.writeUInt16LE(name.length,28);
    central.writeUInt16LE(0,30);
    central.writeUInt16LE(0,32);
    central.writeUInt16LE(0,34);
    central.writeUInt16LE(0,36);
    central.writeUInt32LE(0,38);
    central.writeUInt32LE(offset,42);
    centrals.push(central,name);
    offset+=local.length+name.length+file.data.length;
  }
  const centralSize=centrals.reduce((sum,buffer)=>sum+buffer.length,0);
  const end=Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50,0);
  end.writeUInt16LE(0,4);
  end.writeUInt16LE(0,6);
  end.writeUInt16LE(files.length,8);
  end.writeUInt16LE(files.length,10);
  end.writeUInt32LE(centralSize,12);
  end.writeUInt32LE(offset,16);
  end.writeUInt16LE(0,20);
  return Buffer.concat([...locals,...centrals,end]);
}

/** XML 1.0 erlaubt diese Steuerzeichen nicht; Zeilenumbrüche bleiben erhalten. */
function escapeXml(value:unknown){
  return String(value??'')
    .replaceAll('\r\n','\n')
    .replaceAll('\r','\n')
    .split('').map(character=>{
      const code=character.codePointAt(0)??0;
      return code<=8||code===11||code===12||(code>=14&&code<=31)?' ':character;
    }).join('')
    .replaceAll('&','&amp;')
    .replaceAll('<','&lt;')
    .replaceAll('>','&gt;')
    .replaceAll('"','&quot;')
    .replaceAll("'",'&apos;');
}

function columnName(index:number){
  let value=index+1;
  let name='';
  while(value>0){
    const remainder=(value-1)%26;
    name=String.fromCharCode(65+remainder)+name;
    value=Math.floor((value-1)/26);
  }
  return name;
}

/** Zerlegt UTF-16-sicher in Excel-konforme Teile ohne Zeichenverlust. */
export function splitXlsxText(value:string,limit=MAX_XLSX_CELL_CHARS):string[]{
  const chunks:string[]=[];
  let chunk='';
  let length=0;
  for(const character of String(value??'')){
    const size=character.length;
    if(chunk&&length+size>limit){chunks.push(chunk);chunk='';length=0;}
    chunk+=character;length+=size;
  }
  chunks.push(chunk);
  return chunks.length?chunks:[''];
}

export type XlsxOptions={
  /** 1-basierte Zeile mit der Tabellenüberschrift (für AutoFilter und Frost). */
  headerRow?:number;
  /** Spaltenbreiten in Excel-Zeicheneinheiten. */
  columnWidths?:number[];
  /** Spalten, deren Inhalt als vollständiger Zeitstempel formatiert wird. */
  dateTimeColumns?:number[];
  /** Name des Hauptblatts. */
  sheetName?:string;
};

type Cell={value:string|number|null;style:number};
type Sheet={name:string;rows:Cell[][]};

function cellXml(cell:Cell,reference:string){
  const style=cell.style?` s="${cell.style}"`:'';
  if(typeof cell.value==='number'&&Number.isFinite(cell.value))
    return `<c r="${reference}"${style}><v>${cell.value}</v></c>`;
  return `<c r="${reference}"${style} t="inlineStr"><is><t xml:space="preserve">${escapeXml(cell.value)}</t></is></c>`;
}

function worksheet(sheet:Sheet,options:{headerRow?:number;columnWidths?:number[]}={}){
  const cells=sheet.rows.map((row,rowIndex)=>{
    const cellsXml=row.map((cell,columnIndex)=>
      cellXml(cell,`${columnName(columnIndex)}${rowIndex+1}`)).join('');
    return `<row r="${rowIndex+1}">${cellsXml}</row>`;
  }).join('');
  const columnCount=Math.max(1,...sheet.rows.map(row=>row.length));
  const rowCount=Math.max(1,sheet.rows.length);
  const dimension=`A1:${columnName(columnCount-1)}${rowCount}`;
  const widths=options.columnWidths??[];
  const columns=widths.length
    ?`<cols>${widths.map((width,index)=>
        `<col min="${index+1}" max="${index+1}" width="${Math.max(8,Math.min(120,width))}" customWidth="1"/>`).join('')}</cols>`
    :'';
  const headerRow=options.headerRow;
  const freeze=headerRow
    ?`<pane ySplit="${headerRow}" topLeftCell="A${headerRow+1}" activePane="bottomLeft" state="frozen"/>`
    :'';
  const filter=headerRow
    ?`<autoFilter ref="A${headerRow}:${columnName(columnCount-1)}${rowCount}"/>`
    :'';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <dimension ref="${dimension}"/>
  <sheetViews><sheetView workbookViewId="0">${freeze}</sheetView></sheetViews>
  <sheetFormatPr defaultRowHeight="15"/>
  ${columns}
  <sheetData>${cells}</sheetData>
  ${filter}
</worksheet>`;
}

function contentTypes(sheets:Sheet[]){
  const overrides=sheets.map((_,index)=>
    `<Override PartName="/xl/worksheets/sheet${index+1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  ${overrides}
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;
}

const ROOT_RELS=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

function workbookXml(sheets:Sheet[]){
  const entries=sheets.map((sheet,index)=>
    `<sheet name="${escapeXml(sheet.name)}" sheetId="${index+1}" r:id="rId${index+1}"/>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>${entries}</sheets>
</workbook>`;
}

function workbookRels(sheets:Sheet[]){
  const entries=sheets.map((_,index)=>
    `<Relationship Id="rId${index+1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index+1}.xml"/>`);
  entries.push(`<Relationship Id="rId${sheets.length+1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`);
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${entries.join('')}
</Relationships>`;
}

const STYLES=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="1"><numFmt numFmtId="164" formatCode="dd.mm.yyyy, hh:mm&quot; Uhr&quot;"/></numFmts>
  <fonts count="2">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/></font>
  </fonts>
  <fills count="4">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF1D4F74"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFEFF4F8"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="5">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="3" borderId="0" xfId="0" applyFill="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
  </cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

/**
 * Erzeugt ein gültiges XLSX aus bereits formatierten Zeilen. Lange Texte
 * werden vollständig in "Langtexte" überführt; die Ursprungszelle enthält
 * eine eindeutige Referenz auf dieses Blatt.
 */
export function xlsxWorkbook(rows:(string|number|null)[][],options:XlsxOptions={}):Buffer{
  const sheetName=options.sheetName??'Bericht';
  const headerRow=options.headerRow??null;
  const dateTimeColumns=new Set(options.dateTimeColumns??[]);
  const longRows:Cell[][]=[[
    {value:'Referenz',style:1},{value:'Datensatz',style:1},{value:'Feld',style:1},
    {value:'Teil',style:1},{value:'Anzahl Teile',style:1},{value:'Volltext',style:1},
  ]];
  const mainRows=rows.map((row,rowIndex)=>row.map((value,columnIndex)=>{
    const reference=`${sheetName}!${columnName(columnIndex)}${rowIndex+1}`;
    const headerValue=headerRow?String(rows[headerRow-1]?.[columnIndex]??columnName(columnIndex)):'';
    if(typeof value==='string'&&value.length>MAX_XLSX_CELL_CHARS){
      const chunks=splitXlsxText(value);
      const context=row.slice(0,Math.min(3,columnIndex))
        .map(item=>String(item??'').trim()).filter(Boolean).join(' | ')||reference;
      chunks.forEach((chunk,partIndex)=>longRows.push([
        {value:reference,style:3},{value:context,style:3},{value:headerValue,style:3},
        {value:partIndex+1,style:0},{value:chunks.length,style:0},{value:chunk,style:2},
      ]));
      return {value:`[Volltext im Blatt „Langtexte“: ${reference}, ${chunks.length} Teile]`,style:3};
    }
    const style=rowIndex===0?1:dateTimeColumns.has(columnIndex)?4:0;
    return {value,style};
  }));
  const sheets:Sheet[]=[{name:sheetName,rows:mainRows}];
  if(longRows.length>1)sheets.push({name:'Langtexte',rows:longRows});
  const files:ZipSource[]=[
    {name:'[Content_Types].xml',data:Buffer.from(contentTypes(sheets),'utf8')},
    {name:'_rels/.rels',data:Buffer.from(ROOT_RELS,'utf8')},
    {name:'xl/workbook.xml',data:Buffer.from(workbookXml(sheets),'utf8')},
    {name:'xl/_rels/workbook.xml.rels',data:Buffer.from(workbookRels(sheets),'utf8')},
    {name:'xl/styles.xml',data:Buffer.from(STYLES,'utf8')},
  ];
  sheets.forEach((sheet,index)=>files.push({
    name:`xl/worksheets/sheet${index+1}.xml`,
    data:Buffer.from(worksheet(sheet,index===0?{
      headerRow:headerRow??undefined,columnWidths:options.columnWidths,
    }:{headerRow:1,columnWidths:[26,60,26,10,14,120]}),'utf8'),
  }));
  return zip(files);
}

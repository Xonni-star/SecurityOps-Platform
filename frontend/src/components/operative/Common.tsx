import {createElement,ReactNode,useEffect,useRef} from 'react';
import '../../styles/operative.css';

type Tone='neutral'|'critical'|'high'|'medium'|'low'|'good'|'warning'|'info';

export function Badge({children,tone='neutral',title}:{children:ReactNode;tone?:Tone;title?:string}){
  return <span className={`ops-badge ops-badge-${tone}`} title={title}>{children}</span>;
}

export function LoadingSkeleton({rows=4,label='Daten werden geladen …'}:{rows?:number;label?:string}){
  return <div className="ops-skeleton" role="status" aria-label={label}>
    {Array.from({length:rows},(_,index)=><div className="ops-skeleton-row" key={index}>
      <span/><span/><span/><span/>
    </div>)}
  </div>;
}

export function EmptyState({children='Keine Daten'}:{children?:ReactNode}){
  return <p className="ops-empty" role="status">{children}</p>;
}

export function ErrorState({message,onRetry,label='Erneut laden'}:{message:string;onRetry:()=>void;label?:string}){
  return <div className="ops-error" role="alert">
    <span>{message}</span>
    <button type="button" className="ops-secondary" onClick={onRetry}>{label}</button>
  </div>;
}

export function Section({id,title,description,actions,level=3,children}:{
  id?:string;title:string;description?:string;actions?:ReactNode;level?:2|3|4;children:ReactNode;
}){
  return <section className="ops-section" id={id}>
    <div className="ops-section-head">
      <div>{createElement(`h${level}`,null,title)}{description&&<p>{description}</p>}</div>
      {actions&&<div className="ops-section-actions">{actions}</div>}
    </div>
    {children}
  </section>;
}

export type TableColumn<T>={
  key:string;
  label:string;
  render:(row:T)=>ReactNode;
};

/** Eine einzige, semantische Tabelle; auf schmalen Displays wird sie per CSS
 *  in Karten umgebaut. So bleiben Inhalte und Statusmeldungen eindeutig. */
export function ResponsiveTable<T>({columns,rows,rowKey,empty='Keine Daten',caption}:{
  columns:TableColumn<T>[];
  rows:T[];
  rowKey:(row:T,index:number)=>string;
  empty?:ReactNode;
  caption?:string;
}){
  if(rows.length===0)return <EmptyState>{empty}</EmptyState>;
  return <div className="ops-table-wrap">
    <table className="ops-table">
      {caption&&<caption>{caption}</caption>}
      <thead><tr>{columns.map(column=><th scope="col" key={column.key}>{column.label}</th>)}</tr></thead>
      <tbody>{rows.map((row,index)=><tr key={rowKey(row,index)}>
        {columns.map(column=><td data-label={column.label} key={column.key}>{column.render(row)}</td>)}
      </tr>)}</tbody>
    </table>
  </div>;
}

export function Pagination({page,pages,total,onChange,label='Einträge'}:{
  page:number;pages:number;total:number|null;onChange:(page:number)=>void;label?:string;
}){
  const current=Math.max(1,page);
  const last=Math.max(current,pages);
  const visiblePages=Array.from(new Set([1,current-1,current,current+1,last].filter(candidate=>candidate>=1&&candidate<=last))).sort((a,b)=>a-b);
  return <div className="ops-pagination" aria-label="Seitennavigation">
    <span aria-live="polite">{total===null?`Seite ${current} von ${last}`:`${total} ${label} · Seite ${current} von ${last}`}</span>
    <div className="ops-pagination-buttons">
      <button type="button" className="ops-secondary" disabled={current<=1} onClick={()=>onChange(current-1)}>Zurück</button>
      {visiblePages.map(candidate=><button type="button" key={candidate} className="ops-secondary" aria-label={`Seite ${candidate}`} aria-current={candidate===current?'page':undefined} onClick={()=>onChange(candidate)}>{candidate}</button>)}
      <button type="button" className="ops-secondary" disabled={current>=last} onClick={()=>onChange(current+1)}>Weiter</button>
    </div>
  </div>;
}

export function Modal({title,children,onClose,wide=false,subtitle}:{
  title:string;children:ReactNode;onClose:()=>void;wide?:boolean;subtitle?:string;
}){
  const dialogRef=useRef<HTMLElement>(null);
  const closeRef=useRef<HTMLButtonElement>(null);
  const onCloseRef=useRef(onClose);
  onCloseRef.current=onClose;
  useEffect(()=>{
    const previous=document.activeElement instanceof HTMLElement?document.activeElement:null;
    closeRef.current?.focus();
    const handler=(event:KeyboardEvent)=>{
      if(event.key==='Escape'){onCloseRef.current();return;}
      if(event.key!=='Tab'||!dialogRef.current)return;
      const focusable=Array.from(dialogRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'));
      if(focusable.length===0)return;
      const first=focusable[0];const last=focusable[focusable.length-1];
      if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}
      else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
    };
    window.addEventListener('keydown',handler);
    return ()=>{window.removeEventListener('keydown',handler);previous?.focus();};
  },[]);
  return <div className="ops-modal-backdrop" onMouseDown={event=>{if(event.target===event.currentTarget)onCloseRef.current();}}>
    <section ref={dialogRef} className={wide?'ops-modal wide':'ops-modal'} role="dialog" aria-modal="true" aria-label={title}>
      <header className="ops-modal-head">
        <div><h3>{title}</h3>{subtitle&&<p>{subtitle}</p>}</div>
        <button ref={closeRef} type="button" className="ops-secondary" onClick={onClose} aria-label="Dialog schließen">Schließen</button>
      </header>
      <div className="ops-modal-body">{children}</div>
    </section>
  </div>;
}

export function Meta({label,value}:{label:string;value:ReactNode}){
  return <div className="ops-meta"><dt>{label}</dt><dd>{value??'–'}</dd></div>;
}

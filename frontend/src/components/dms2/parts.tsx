import {FormEvent,ReactNode} from 'react';
import {EmptyState,ErrorState,LoadingSkeleton,Modal} from '../operative/Common';

export function Dms2State({bereich,loading,error,onRetry,empty,showEmpty}:{
  bereich:string;loading:boolean;error:string;onRetry:()=>void;empty:string;showEmpty:boolean;
}){
  if(loading)return <div data-testid={`dms2-${bereich}-loading`}><LoadingSkeleton rows={4}/></div>;
  if(error)return <div data-testid={`dms2-${bereich}-error`}><ErrorState message={error} onRetry={onRetry}/></div>;
  if(showEmpty)return <div data-testid={`dms2-${bereich}-empty`}><EmptyState>{empty}</EmptyState></div>;
  return null;
}

export function Dms2Success({bereich,message}:{bereich:string;message:string}){
  return <p role="status" className="dms-success" data-testid={`dms2-${bereich}-success`}>{message}</p>;
}

export function Dms2ActionError({bereich,message}:{bereich:string;message:string}){
  return <p role="alert" className="dms-action-error" data-testid={`dms2-${bereich}-action-error`}>{message}</p>;
}

/** Einheitlicher Bestätigungsdialog für alle begründungspflichtigen Aktionen. */
export function ReasonDialog({title,description,label,value,onChange,onConfirm,onClose,busy,confirmLabel,danger=false,required=true,disabled=false,children}:{
  title:string;description:string;label:string;value:string;onChange:(value:string)=>void;
  onConfirm:()=>void;onClose:()=>void;busy:boolean;confirmLabel:string;
  danger?:boolean;required?:boolean;disabled?:boolean;children?:ReactNode;
}){
  const submit=(event:FormEvent)=>{event.preventDefault();if(!disabled&&(!required||value.trim()))onConfirm();};
  return <Modal title={title} onClose={onClose}>
    <form className="dms2-reason-form" onSubmit={submit}>
      <p>{description}</p>
      {children}
      <label>{label}<textarea required={required} rows={3} maxLength={2000} value={value} onChange={event=>onChange(event.target.value)}/></label>
      <div className="dms-row-actions">
        <button type="submit" className={danger?'ops-danger':''} disabled={busy||disabled||(required&&!value.trim())}>{confirmLabel}</button>
        <button type="button" className="ops-secondary" onClick={onClose}>Abbrechen</button>
      </div>
    </form>
  </Modal>;
}

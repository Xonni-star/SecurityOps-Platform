import {useCallback,useEffect,useRef,useState} from 'react';
import {api,csrf,hasPermission} from '../../lib/api';
import type {ExportParams,NamedOption} from './types';

export function dms2Error(cause:unknown,fallback:string):string{
  const message=(cause as Error|undefined)?.message;
  return typeof message==='string'&&message.trim().length>0?message:fallback;
}

/**
 * Ein Ladezustand pro Arbeitsbereich mit Abbruch und Sequenzwache: eine
 * späte Antwort früherer Filter darf nie den aktuellen Stand überschreiben.
 */
export function useDms2Query<T>(path:string|null,fallback:string){
  const [data,setData]=useState<T|null>(null);
  const [loading,setLoading]=useState<boolean>(path!==null);
  const [error,setError]=useState('');
  const [nonce,setNonce]=useState(0);
  const sequence=useRef(0);
  const abort=useRef<AbortController|null>(null);

  useEffect(()=>{
    if(!path){setData(null);setError('');setLoading(false);return;}
    const own=++sequence.current;
    abort.current?.abort();
    const controller=new AbortController();
    abort.current=controller;
    setLoading(true);
    setError('');
    api<T>(path,{signal:controller.signal}).then(result=>{
      if(controller.signal.aborted||own!==sequence.current)return;
      if(result===null||result===undefined)throw new Error(fallback);
      setData(result);
    }).catch(cause=>{
      if(controller.signal.aborted||own!==sequence.current)return;
      setData(null);
      setError(dms2Error(cause,fallback));
    }).finally(()=>{
      if(own===sequence.current)setLoading(false);
    });
    return ()=>{controller.abort();};
  },[path,nonce,fallback]);

  useEffect(()=>()=>{abort.current?.abort();},[]);

  const reload=useCallback(()=>{setNonce(value=>value+1);},[]);
  return {data,loading,error,reload,setData};
}

/** Stammdaten für Formulare kommen aus den zuständigen Fachmodulen – nie aus
 *  einer zweiten DMS-eigenen Stammtabelle. */
export function useDms2Options(){
  const [employees,setEmployees]=useState<NamedOption[]>([]);
  const [sites,setSites]=useState<NamedOption[]>([]);
  const [customers,setCustomers]=useState<NamedOption[]>([]);
  const [documents,setDocuments]=useState<NamedOption[]>([]);

  useEffect(()=>{
    const controller=new AbortController();
    const signal=controller.signal;
    if(hasPermission('employees:read')){
      void api<NamedOption[]>('/employees',{signal}).then(rows=>{
        if(!signal.aborted)setEmployees(Array.isArray(rows)?rows:[]);
      }).catch(()=>{if(!signal.aborted)setEmployees([]);});
    }
    if(hasPermission('sites:read')){
      void api<NamedOption[]>('/sites',{signal}).then(rows=>{
        if(!signal.aborted)setSites(Array.isArray(rows)?rows:[]);
      }).catch(()=>{if(!signal.aborted)setSites([]);});
    }
    if(hasPermission('customers:read')){
      void api<NamedOption[]>('/customers',{signal}).then(rows=>{
        if(!signal.aborted)setCustomers(Array.isArray(rows)?rows:[]);
      }).catch(()=>{if(!signal.aborted)setCustomers([]);});
    }
    void api<Array<{id:string;title:string;document_number?:string|null}>>('/dms/documents?page_size=100',{signal}).then(rows=>{
      if(signal.aborted||!Array.isArray(rows))return;
      setDocuments(rows.map(row=>({
        id:row.id,
        name:row.document_number?`${row.document_number} · ${row.title}`:row.title,
      })));
    }).catch(()=>{if(!signal.aborted)setDocuments([]);});
    return ()=>{controller.abort();};
  },[]);

  return {employees,sites,customers,documents};
}

/** Alle schreibenden Aktionen gehen über api(); der Header wird zusätzlich
 *  explizit gesetzt, damit der CSRF-Schutz auch in Tests nachweisbar ist. */
export function useDms2Action(){
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [success,setSuccess]=useState('');
  const ok=useRef(false);

  const run=useCallback(async<T>(
    path:string,
    method:'POST'|'PUT'|'PATCH'|'DELETE',
    body:unknown|undefined,
    message:string,
  ):Promise<T|null>=>{
    setBusy(true);setError('');setSuccess('');ok.current=false;
    try{
      const result=await api<T>(path,{
        method,
        headers:{'x-csrf-token':csrf()},
        body:body===undefined?undefined:JSON.stringify(body),
      });
      ok.current=true;
      setSuccess(message);
      return result??null;
    }catch(cause){
      setError(dms2Error(cause,'Die Aktion konnte nicht abgeschlossen werden.'));
      return null;
    }finally{
      setBusy(false);
    }
  },[]);

  const clear=useCallback(()=>{setError('');setSuccess('');ok.current=false;},[]);
  const succeeded=useCallback(()=>ok.current,[]);
  return {busy,error,success,run,setError,setSuccess,clear,succeeded};
}

/** Exporte nutzen denselben Pfad und dieselben Filter wie die Anzeige, aber
 *  einen echten Blob-Download mit CSRF-Schutz. */
export async function exportDms2Report(kind:string,format:'csv'|'xlsx'|'pdf',params:ExportParams){
  const query=new URLSearchParams();
  for(const [key,value] of Object.entries(params)){
    if(value)query.set(key,value);
  }
  query.set('format',format);
  const response=await fetch(`/api/v1/dms/reports/${encodeURIComponent(kind)}/export?${query.toString()}`,{
    credentials:'include',
    headers:{'x-csrf-token':csrf()},
  });
  if(!response.ok){
    const body=(await response.json().catch(()=>({}))) as {error?:string};
    throw new Error(body.error??'Der Export konnte nicht erstellt werden.');
  }
  const blob=await response.blob();
  const url=URL.createObjectURL(blob);
  const link=window.document.createElement('a');
  link.href=url;
  link.download=`dms-bericht-${kind}-${new Date().toISOString().slice(0,10)}.${format}`;
  link.click();
  URL.revokeObjectURL(url);
  return {
    blob,
    total:response.headers?.get?.('x-report-total')??null,
    truncated:response.headers?.get?.('x-report-truncated')??null,
  };
}

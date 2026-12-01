import React from 'react';
import {useCallback,useEffect,useState} from 'react';
import {api,hasPermission} from '../lib/api';

export function Quality(){
  const canRead=hasPermission('quality:read');
  const canWrite=hasPermission('quality:write');
  const [dashboard,setDashboard]=useState<any>(null);
  const [cases,setCases]=useState<any[]>([]);
  const [audits,setAudits]=useState<any[]>([]);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState('');
  const [title,setTitle]=useState('');
  const [caseNumber,setCaseNumber]=useState('');

  const load=useCallback(async()=>{
    if(!canRead)return;
    setLoading(true);setError('');
    try{
      const [d,c,a]=await Promise.all([api('/quality/dashboard'),api('/quality/cases'),api('/quality/audits')]);
      setDashboard(d);setCases((c as any).cases??[]);setAudits((a as any).audits??[]);
    }catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  },[canRead]);

  useEffect(()=>{void load();},[load]);

  async function create(e:React.FormEvent){
    e.preventDefault();
    try{
      await api('/quality/cases',{method:'POST',body:JSON.stringify({case_number:caseNumber,title,description:title,category:'process'})});
      setCaseNumber('');setTitle('');void load();
    }catch(cause){setError((cause as Error).message);}
  }

  if(!canRead)return <section><h2>Qualitätsmanagement</h2><p>Keine Berechtigung.</p></section>;

  return <section className="quality-page">
    <h2>Qualitätsmanagement</h2>
    {dashboard&&<div className="quality-kpis">
      {Object.entries(dashboard.kpis??{}).map(([k,v])=><div key={k}><strong>{String(v)}</strong><span>{k}</span></div>)}
    </div>}
    {loading&&<p>Daten werden geladen …</p>}
    {error&&<p role="alert">{error}</p>}
    {canWrite&&<form onSubmit={create}><h3>Neuer Qualitätsvorgang</h3>
      <label>Nummer<input value={caseNumber} onChange={e=>setCaseNumber(e.target.value)} required/></label>
      <label>Titel<input value={title} onChange={e=>setTitle(e.target.value)} required/></label>
      <button type="submit">Anlegen</button></form>}
    <h3>Vorgänge</h3>
    <ul>{cases.map(c=><li key={c.id}>{c.case_number} · {c.title} · {c.status} · {c.priority}</li>)}</ul>
    <h3>Prüfungen</h3>
    <ul>{audits.map(a=><li key={a.id}>{a.audit_number} · {a.title} · {a.status}</li>)}</ul>
  </section>;
}

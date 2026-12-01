import React from 'react';
import {useCallback,useEffect,useState} from 'react';
import {api,hasPermission} from '../lib/api';

export function Knowledge(){
  const canRead=hasPermission('knowledge:read');
  const canWrite=hasPermission('knowledge:write');
  const [dashboard,setDashboard]=useState<any>(null);
  const [documents,setDocuments]=useState<any[]>([]);
  const [articles,setArticles]=useState<any[]>([]);
  const [acks,setAcks]=useState<any[]>([]);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState('');
  const [title,setTitle]=useState('');
  const [number,setNumber]=useState('');

  const load=useCallback(async()=>{
    if(!canRead)return;
    setLoading(true);setError('');
    try{
      const [d,docs,arts,ak]=await Promise.all([api('/knowledge/dashboard'),api('/knowledge/documents'),api('/knowledge/articles'),api('/knowledge/acknowledgments')]);
      setDashboard(d);setDocuments((docs as any).documents??[]);setArticles((arts as any).articles??[]);setAcks((ak as any).acknowledgments??[]);
    }catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  },[canRead]);

  useEffect(()=>{void load();},[load]);

  async function create(e:React.FormEvent){
    e.preventDefault();
    try{
      await api('/knowledge/documents',{method:'POST',body:JSON.stringify({document_number:number,title,category:'instruction'})});
      setNumber('');setTitle('');void load();
    }catch(cause){setError((cause as Error).message);}
  }

  if(!canRead)return <section><h2>Dokumenten- & Wissensmanagement</h2><p>Keine Berechtigung.</p></section>;

  return <section className="knowledge-page">
    <h2>Dokumenten- & Wissensmanagement</h2>
    {dashboard&&<div className="knowledge-kpis">
      {Object.entries(dashboard.kpis??{}).map(([k,v])=><div key={k}><strong>{String(v)}</strong><span>{k}</span></div>)}
    </div>}
    {loading&&<p>Daten werden geladen …</p>}
    {error&&<p role="alert">{error}</p>}
    {canWrite&&<form onSubmit={create}><h3>Neues Dokument</h3>
      <label>Nummer<input value={number} onChange={e=>setNumber(e.target.value)} required/></label>
      <label>Titel<input value={title} onChange={e=>setTitle(e.target.value)} required/></label>
      <button type="submit">Anlegen</button></form>}
    <h3>Dokumente</h3>
    <ul>{documents.map(d=><li key={d.id}>{d.document_number} · {d.title} · {d.status}</li>)}</ul>
    <h3>Wissensartikel</h3>
    <ul>{articles.map(a=><li key={a.id}>{a.title} · {a.category} · {a.status}</li>)}</ul>
    <h3>Offene Kenntnisnahmen</h3>
    <ul>{acks.map(a=><li key={a.id}>{a.title} v{a.version_no} · {a.status} · Frist: {a.due_at}</li>)}</ul>
  </section>;
}

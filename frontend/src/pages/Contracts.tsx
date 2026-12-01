import React from 'react';
import {useCallback,useEffect,useState} from 'react';
import {api,hasPermission} from '../lib/api';

interface Contract{ id:string;contract_number:string;title:string;status:string;customer_id:string;starts_on?:string;ends_on?:string;}

export function Contracts(){
  const canRead=hasPermission('contracts:read');
  const canWrite=hasPermission('contracts:write');
  const [contracts,setContracts]=useState<Contract[]>([]);
  const [dashboard,setDashboard]=useState<any>(null);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState('');
  const [title,setTitle]=useState('');
  const [number,setNumber]=useState('');
  const [customerId,setCustomerId]=useState('');

  const load=useCallback(async()=>{
    if(!canRead)return;
    setLoading(true);setError('');
    try{
      const [list,dash]=await Promise.all([api('/contracts'),api('/contracts/dashboard')]);
      setContracts((list as any).contracts??[]);
      setDashboard(dash);
    }catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  },[canRead]);

  useEffect(()=>{void load();},[load]);

  async function create(e:React.FormEvent){
    e.preventDefault();
    try{
      await api('/contracts',{method:'POST',body:JSON.stringify({customer_id:customerId,contract_number:number,title})});
      setNumber('');setTitle('');setCustomerId('');void load();
    }catch(cause){setError((cause as Error).message);}
  }

  if(!canRead)return <section><h2>Vertragsmanagement</h2><p>Keine Berechtigung.</p></section>;

  return <section className="contracts-page">
    <h2>Vertrags- und SLA-Management</h2>
    {dashboard&&<div className="contracts-kpis">
      {Object.entries(dashboard.kpis??{}).map(([k,v])=><div key={k}><strong>{String(v)}</strong><span>{k}</span></div>)}
    </div>}
    {loading&&<p>Daten werden geladen …</p>}
    {error&&<p role="alert">{error}</p>}
    {canWrite&&<form onSubmit={create} className="contracts-form">
      <h3>Neuer Vertrag</h3>
      <label>Kunde<input value={customerId} onChange={e=>setCustomerId(e.target.value)} required/></label>
      <label>Vertragsnummer<input value={number} onChange={e=>setNumber(e.target.value)} required/></label>
      <label>Bezeichnung<input value={title} onChange={e=>setTitle(e.target.value)} required/></label>
      <button type="submit">Anlegen</button>
    </form>}
    <div className="contracts-list">
      {contracts.map(c=><article key={c.id}><h3>{c.title}</h3><p>{c.contract_number} · {c.status}</p><p>{c.starts_on} – {c.ends_on}</p></article>)}
    </div>
    {dashboard?.deadlines&&<div className="contracts-deadlines">
      <h3>Fristen</h3>
      <ul>{dashboard.deadlines.map((d:any)=><li key={d.id}>{d.deadline_type} · {d.due_on} · {d.status}</li>)}</ul>
    </div>}
  </section>;
}

import React from 'react';
import {useCallback,useEffect,useState} from 'react';
import {api,hasPermission} from '../lib/api';

interface Employee{ id:string;name:string;title?:string;absent_now?:number;shifts_7d?:number;}

export function Workforce(){
  const canRead=hasPermission('workforce:read');
  const canWrite=hasPermission('workforce:write');
  const [dashboard,setDashboard]=useState<any>(null);
  const [employees,setEmployees]=useState<Employee[]>([]);
  const [demands,setDemands]=useState<any[]>([]);
  const [risks,setRisks]=useState<any[]>([]);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState('');
  const [title,setTitle]=useState('');

  const load=useCallback(async()=>{
    if(!canRead)return;
    setLoading(true);setError('');
    try{
      const [d,a,ds,rs]=await Promise.all([api('/workforce/dashboard'),api('/workforce/availability'),api('/workforce/demands'),api('/workforce/risks')]);
      setDashboard(d);setEmployees((a as any).employees??[]);setDemands((ds as any).demands??[]);setRisks((rs as any).risks??[]);
    }catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  },[canRead]);

  useEffect(()=>{void load();},[load]);

  async function createDemand(e:React.FormEvent){
    e.preventDefault();
    try{
      await api('/workforce/demands',{method:'POST',body:JSON.stringify({title,required_staff_count:1,starts_at:new Date().toISOString(),ends_at:new Date(Date.now()+86400000).toISOString()})});
      setTitle('');void load();
    }catch(cause){setError((cause as Error).message);}
  }

  if(!canRead)return <section><h2>Personal- und Ressourcencontrolling</h2><p>Keine Berechtigung.</p></section>;

  return <section className="workforce-page">
    <h2>Personal- und Ressourcencontrolling</h2>
    {dashboard&&<div className="workforce-kpis">
      {Object.entries(dashboard.kpis??{}).map(([k,v])=><div key={k}><strong>{String(v)}</strong><span>{k}</span></div>)}
    </div>}
    {loading&&<p>Daten werden geladen …</p>}
    {error&&<p role="alert">{error}</p>}
    <h3>Verfügbarkeit</h3>
    <ul>{employees.map(e=><li key={e.id}>{e.name} · Abwesend: {e.absent_now} · Schichten 7T: {e.shifts_7d}</li>)}</ul>
    {canWrite&&<form onSubmit={createDemand}><h3>Personalbedarf</h3><label>Titel<input value={title} onChange={e=>setTitle(e.target.value)} required/></label><button type="submit">Anlegen</button></form>}
    <h3>Offene Bedarfe</h3>
    <ul>{demands.map(d=><li key={d.id}>{d.title} · {d.status} · {d.priority}</li>)}</ul>
    <h3>Risiken</h3>
    <ul>{risks.map(r=><li key={r.id}>{r.risk_type} · {r.severity} · {r.status}</li>)}</ul>
  </section>;
}

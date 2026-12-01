import React from 'react';
import {useCallback,useEffect,useState} from 'react';
import {api,hasPermission} from '../lib/api';

export function Emergency(){
  const canRead=hasPermission('emergency:read');
  const canWrite=hasPermission('emergency:write');
  const [dashboard,setDashboard]=useState<any>(null);
  const [events,setEvents]=useState<any[]>([]);
  const [plans,setPlans]=useState<any[]>([]);
  const [chains,setChains]=useState<any[]>([]);
  const [crises,setCrises]=useState<any[]>([]);
  const [exercises,setExercises]=useState<any[]>([]);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState('');
  const [title,setTitle]=useState('');
  const [eventNumber,setEventNumber]=useState('');

  const load=useCallback(async()=>{
    if(!canRead)return;
    setLoading(true);setError('');
    try{
      const [d,e,p,c,cr,ex]=await Promise.all([api('/emergency/dashboard'),api('/emergency/events'),api('/emergency/plans'),api('/emergency/chains'),api('/emergency/crises'),api('/emergency/exercises')]);
      setDashboard(d);setEvents((e as any).events??[]);setPlans((p as any).plans??[]);setChains((c as any).chains??[]);setCrises((cr as any).crises??[]);setExercises((ex as any).exercises??[]);
    }catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  },[canRead]);

  useEffect(()=>{void load();},[load]);

  async function create(e:React.FormEvent){
    e.preventDefault();
    try{
      await api('/emergency/events',{method:'POST',body:JSON.stringify({event_number:eventNumber,event_type:'security_incident',alarm_class:'warning',title,description:title,simulation:true})});
      setEventNumber('');setTitle('');void load();
    }catch(cause){setError((cause as Error).message);}
  }

  if(!canRead)return <section><h2>Alarmierung & Notfallmanagement</h2><p>Keine Berechtigung.</p></section>;

  return <section className="emergency-page">
    <h2>Alarmierung & Notfallmanagement</h2>
    {dashboard&&<div className="emergency-kpis">
      {Object.entries(dashboard.kpis??{}).map(([k,v])=><div key={k}><strong>{String(v)}</strong><span>{k}</span></div>)}
    </div>}
    {loading&&<p>Daten werden geladen …</p>}
    {error&&<p role="alert">{error}</p>}
    {canWrite&&<form onSubmit={create}><h3>Neues Ereignis (Simulation)</h3>
      <label>Nummer<input value={eventNumber} onChange={e=>setEventNumber(e.target.value)} required/></label>
      <label>Titel<input value={title} onChange={e=>setTitle(e.target.value)} required/></label>
      <button type="submit">Anlegen</button></form>}
    <h3>Aktive Ereignisse</h3><ul>{events.map(e=><li key={e.id}>{e.event_number} · {e.title} · {e.alarm_class} · {e.status} {e.simulation?'(Simulation)':''}</li>)}</ul>
    <h3>Notfallpläne</h3><ul>{plans.map(p=><li key={p.id}>{p.title} · {p.status} · v{p.version_no}</li>)}</ul>
    <h3>Alarmketten</h3><ul>{chains.map(c=><li key={c.id}>{c.name} · {c.active?'aktiv':'inaktiv'}</li>)}</ul>
    <h3>Krisenfälle</h3><ul>{crises.map(c=><li key={c.id}>{c.title} · {c.status}</li>)}</ul>
    <h3>Übungen</h3><ul>{exercises.map(e=><li key={e.id}>{e.title} · {e.exercise_type} · {e.simulation?'Simulation':'Echt'}</li>)}</ul>
  </section>;
}

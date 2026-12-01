import React from 'react';
import {useCallback,useEffect,useState} from 'react';
import {api,hasPermission} from '../lib/api';

export function Communication(){
  const canRead=hasPermission('communication:read');
  const canWrite=hasPermission('communication:write');
  const [dashboard,setDashboard]=useState<any>(null);
  const [tasks,setTasks]=useState<any[]>([]);
  const [messages,setMessages]=useState<any[]>([]);
  const [announcements,setAnnouncements]=useState<any[]>([]);
  const [escalations,setEscalations]=useState<any[]>([]);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState('');
  const [title,setTitle]=useState('');

  const load=useCallback(async()=>{
    if(!canRead)return;
    setLoading(true);setError('');
    try{
      const [d,t,m,a,e]=await Promise.all([api('/communication/dashboard'),api('/communication/tasks'),api('/communication/messages'),api('/communication/announcements'),api('/communication/escalations')]);
      setDashboard(d);setTasks((t as any).tasks??[]);setMessages((m as any).messages??[]);setAnnouncements((a as any).announcements??[]);setEscalations((e as any).escalations??[]);
    }catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  },[canRead]);

  useEffect(()=>{void load();},[load]);

  async function createTask(e:React.FormEvent){
    e.preventDefault();
    try{
      await api('/communication/tasks',{method:'POST',body:JSON.stringify({title})});
      setTitle('');void load();
    }catch(cause){setError((cause as Error).message);}
  }

  if(!canRead)return <section><h2>Kommunikation & Aufgaben</h2><p>Keine Berechtigung.</p></section>;

  return <section className="communication-page">
    <h2>Kommunikation & Aufgaben</h2>
    {dashboard&&<div className="communication-kpis">
      {Object.entries(dashboard.kpis??{}).map(([k,v])=><div key={k}><strong>{String(v)}</strong><span>{k}</span></div>)}
    </div>}
    {loading&&<p>Daten werden geladen …</p>}
    {error&&<p role="alert">{error}</p>}
    {canWrite&&<form onSubmit={createTask}><h3>Neue Aufgabe</h3><label>Titel<input value={title} onChange={e=>setTitle(e.target.value)} required/></label><button type="submit">Anlegen</button></form>}
    <h3>Aufgaben</h3><ul>{tasks.map(t=><li key={t.id}>{t.title} · {t.status} · {t.priority} · {t.due_at}</li>)}</ul>
    <h3>Nachrichten</h3><ul>{messages.map(m=><li key={m.id}>{m.subject} · {m.body} · {m.created_at}</li>)}</ul>
    <h3>Ankündigungen</h3><ul>{announcements.map(a=><li key={a.id}>{a.title} · {a.priority} · {a.published_at}</li>)}</ul>
    <h3>Eskalationen</h3><ul>{escalations.map(e=><li key={e.id}>{e.source_type} · Stufe {e.level} · {e.status}</li>)}</ul>
  </section>;
}

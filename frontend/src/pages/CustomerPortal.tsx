import React from 'react';
import {useCallback,useEffect,useState} from 'react';
import {api,hasPermission} from '../lib/api';

type Tab='dashboard'|'objects'|'reports'|'documents'|'incidents'|'measures'|'tickets'|'messages'|'notifications'|'contacts'|'profile';

interface Site{ id:string;name:string;site_number?:string;address?:string;city?:string;status?:string;contact_person?:string;}
interface Document{ id:string;title:string;description?:string;document_number?:string;document_type?:string;customer_document_category?:string;updated_at?:string;}
interface Incident{ id:string;incident_number?:string;description?:string;status?:string;created_at?:string;}
interface Measure{ id:string;title?:string;description?:string;status?:string;priority?:string;created_at?:string;due_date?:string;}
interface Ticket{ id:string;title:string;description?:string;category?:string;priority?:string;status?:string;created_at?:string;}
interface Notification{ id:string;title:string;body:string;read_at?:string|null;created_at?:string;}

export function CustomerPortal(){
  const canRead=hasPermission('customer_portal:read');
  const [tab,setTab]=useState<Tab>('dashboard');
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState('');
  const [dashboard,setDashboard]=useState<any>(null);
  const [sites,setSites]=useState<Site[]>([]);
  const [documents,setDocuments]=useState<Document[]>([]);
  const [incidents,setIncidents]=useState<Incident[]>([]);
  const [measures,setMeasures]=useState<Measure[]>([]);
  const [tickets,setTickets]=useState<Ticket[]>([]);
  const [notifications,setNotifications]=useState<Notification[]>([]);
  const [profile,setProfile]=useState<any>(null);

  const load=useCallback(async()=>{
    if(!canRead)return;
    setLoading(true);setError('');
    try{
      if(tab==='dashboard'){setDashboard(await api('/customer-portal/dashboard'));}
      else if(tab==='objects'){const v=await api('/customer-portal/sites') as {sites:Site[]};setSites(v.sites??[]);}
      else if(tab==='documents'){const v=await api('/customer-portal/documents') as {documents:Document[]};setDocuments(v.documents??[]);}
      else if(tab==='incidents'){const v=await api('/customer-portal/published-incidents') as {incidents:Incident[]};setIncidents(v.incidents??[]);}
      else if(tab==='measures'){const v=await api('/customer-portal/measures') as {measures:Measure[]};setMeasures(v.measures??[]);}
      else if(tab==='tickets'){const v=await api('/customer-portal/tickets') as {tickets:Ticket[]};setTickets(v.tickets??[]);}
      else if(tab==='notifications'){const v=await api('/customer-portal/notifications') as {notifications:Notification[]};setNotifications(v.notifications??[]);}
      else if(tab==='profile'){setProfile(await api('/customer-portal/profile'));}
    }catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  },[canRead,tab]);

  useEffect(()=>{void load();},[load]);

  if(!canRead)return <section><h2>Kundenportal</h2><p>Keine Berechtigung.</p></section>;

  const tabs: {key:Tab;label:string}[]=[
    {key:'dashboard',label:'Dashboard'},{key:'objects',label:'Meine Objekte'},{key:'reports',label:'Berichte'},
    {key:'documents',label:'Dokumente'},{key:'incidents',label:'Vorfälle'},{key:'measures',label:'Maßnahmen'},
    {key:'tickets',label:'Serviceanfragen'},{key:'messages',label:'Nachrichten'},{key:'notifications',label:'Mitteilungen'},
    {key:'contacts',label:'Ansprechpartner'},{key:'profile',label:'Profil'},
  ];

  return <section className="customer-portal-page">
    <h2>Kundenportal</h2>
    <p className="muted">Geschützte Außensicht auf freigegebene Informationen.</p>
    <nav className="customer-portal-nav" aria-label="Portalnavigation">
      {tabs.map(t=><button key={t.key} type="button" className={tab===t.key?'active':''} onClick={()=>setTab(t.key)}>{t.label}</button>)}
    </nav>
    {loading&&<p>Daten werden geladen …</p>}
    {error&&<p role="alert">{error}</p>}
    {tab==='dashboard'&&dashboard&&<div className="customer-portal-dashboard">
      <div className="customer-portal-kpis">
        {Object.entries(dashboard.kpis??{}).map(([key,value])=><div key={key} className="customer-portal-kpi"><strong>{String(value)}</strong><span>{key}</span></div>)}
      </div>
      <h3>Letzte Berichte</h3><ul>{(dashboard.recent_reports??[]).map((r:any)=><li key={r.id}>{r.title} {r.report_number}</li>)}</ul>
      <h3>Neue Dokumente</h3><ul>{(dashboard.recent_documents??[]).map((d:any)=><li key={d.id}>{d.title}</li>)}</ul>
      <h3>Aktuelle Vorfälle</h3><ul>{(dashboard.recent_incidents??[]).map((i:any)=><li key={i.id}>{i.incident_number} – {i.description}</li>)}</ul>
    </div>}
    {tab==='objects'&&<div className="customer-portal-list">
      {sites.map(s=><article key={s.id}><h3>{s.name}</h3><p>{s.site_number} · {s.city} · {s.status}</p><p>{s.contact_person}</p></article>)}
    </div>}
    {tab==='documents'&&<div className="customer-portal-list">
      {documents.map(d=><article key={d.id}><h3>{d.title}</h3><p>{d.document_number} · {d.customer_document_category} · {d.updated_at}</p>
        <a href={`/api/v1/customer-portal/documents/${d.id}/download`} target="_blank" rel="noreferrer">Herunterladen</a></article>)}
    </div>}
    {tab==='incidents'&&<div className="customer-portal-list">
      {incidents.map(i=><article key={i.id}><h3>{i.incident_number}</h3><p>{i.description}</p><p>{i.status} · {i.created_at}</p></article>)}
    </div>}
    {tab==='measures'&&<div className="customer-portal-list">
      {measures.map(m=><article key={m.id}><h3>{m.title}</h3><p>{m.description}</p><p>{m.status} · {m.priority}</p></article>)}
    </div>}
    {tab==='tickets'&&<div className="customer-portal-list">
      {tickets.map(t=><article key={t.id}><h3>{t.title}</h3><p>{t.category} · {t.status} · {t.priority}</p><p>{t.description}</p></article>)}
      <TicketForm onCreated={()=>setTab('tickets')}/>
    </div>}
    {tab==='notifications'&&<div className="customer-portal-list">
      {notifications.map(n=><article key={n.id}><h3>{n.title}</h3><p>{n.body}</p><p>{n.created_at}</p>
        {!n.read_at&&<button type="button" onClick={async()=>{await api(`/customer-portal/notifications/${n.id}/read`,{method:'PATCH'});void load();}}>Als gelesen markieren</button>}</article>)}
    </div>}
    {tab==='profile'&&profile&&<div className="customer-portal-list">
      {(profile.customers??[]).map((c:any)=><article key={c.id}><h3>{c.name}</h3><p>{c.street} {c.house_number}, {c.postal_code} {c.city}</p><p>{c.contact_person}</p></article>)}
    </div>}
    {tab==='reports'&&<p>Freigegebene Berichte siehe Kundenberichte.</p>}
    {tab==='messages'&&<p>Nachrichtenfunktion in Vorbereitung.</p>}
    {tab==='contacts'&&<p>Ansprechpartner siehe Profil/Objekte.</p>}
  </section>;
}

function TicketForm({onCreated}:{onCreated:()=>void}){
  const [title,setTitle]=useState('');
  const [description,setDescription]=useState('');
  const [customerId,setCustomerId]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  async function submit(e:React.FormEvent){
    e.preventDefault();setBusy(true);setError('');
    try{
      await api('/customer-portal/tickets',{method:'POST',body:JSON.stringify({customer_id:customerId,title,description})});
      setTitle('');setDescription('');onCreated();
    }catch(cause){setError((cause as Error).message);}
    finally{setBusy(false);}
  }
  return <form onSubmit={submit} className="customer-portal-ticket-form">
    <h3>Neue Serviceanfrage</h3>
    {error&&<p role="alert">{error}</p>}
    <label>Kunde<input value={customerId} onChange={e=>setCustomerId(e.target.value)} required/></label>
    <label>Betreff<input value={title} onChange={e=>setTitle(e.target.value)} required/></label>
    <label>Beschreibung<textarea value={description} onChange={e=>setDescription(e.target.value)} required/></label>
    <button type="submit" disabled={busy}>Anfrage senden</button>
  </form>;
}

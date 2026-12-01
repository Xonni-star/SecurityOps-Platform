import React from 'react';
import {useCallback,useEffect,useState} from 'react';
import {api,hasPermission} from '../lib/api';

export function Billing(){
  const canRead=hasPermission('billing:read');
  const [dashboard,setDashboard]=useState<any>(null);
  const [periods,setPeriods]=useState<any[]>([]);
  const [positions,setPositions]=useState<any[]>([]);
  const [rates,setRates]=useState<any[]>([]);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState('');

  const load=useCallback(async()=>{
    if(!canRead)return;
    setLoading(true);setError('');
    try{
      const [d,p,po,r]=await Promise.all([api('/billing/dashboard'),api('/billing/periods'),api('/billing/positions'),api('/billing/rates')]);
      setDashboard(d);setPeriods((p as any).periods??[]);setPositions((po as any).positions??[]);setRates((r as any).rates??[]);
    }catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  },[canRead]);

  useEffect(()=>{void load();},[load]);

  if(!canRead)return <section><h2>Finanzen & Abrechnung</h2><p>Keine Berechtigung.</p></section>;

  return <section className="billing-page">
    <h2>Finanzen & Abrechnung</h2>
    {dashboard&&<div className="billing-kpis">
      {Object.entries(dashboard.kpis??{}).map(([k,v])=><div key={k}><strong>{String(v)}</strong><span>{k}</span></div>)}
    </div>}
    {loading&&<p>Daten werden geladen …</p>}
    {error&&<p role="alert">{error}</p>}
    <h3>Abrechnungsperioden</h3>
    <ul>{periods.map(p=><li key={p.id}>{p.period_start} – {p.period_end} · {p.status}</li>)}</ul>
    <h3>Abrechnungspositionen</h3>
    <ul>{positions.map(p=><li key={p.id}>{p.service_type} · {p.quantity} {p.unit} · {p.amount} · {p.status}</li>)}</ul>
    <h3>Tarife</h3>
    <ul>{rates.map(r=><li key={r.id}>{r.service_type} · {r.rate} {r.currency}/{r.unit} · {r.billing_model}</li>)}</ul>
  </section>;
}

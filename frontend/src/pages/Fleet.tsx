import React from 'react';
import {useCallback,useEffect,useState} from 'react';
import {api,hasPermission} from '../lib/api';

export function Fleet(){
  const canRead=hasPermission('fleet:read');
  const canWrite=hasPermission('fleet:write');
  const [dashboard,setDashboard]=useState<any>(null);
  const [vehicles,setVehicles]=useState<any[]>([]);
  const [equipment,setEquipment]=useState<any[]>([]);
  const [defects,setDefects]=useState<any[]>([]);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState('');
  const [number,setNumber]=useState('');

  const load=useCallback(async()=>{
    if(!canRead)return;
    setLoading(true);setError('');
    try{
      const [d,v,e,df]=await Promise.all([api('/fleet/dashboard'),api('/fleet/vehicles'),api('/fleet/equipment'),api('/fleet/defects')]);
      setDashboard(d);setVehicles((v as any).vehicles??[]);setEquipment((e as any).equipment??[]);setDefects((df as any).defects??[]);
    }catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  },[canRead]);

  useEffect(()=>{void load();},[load]);

  async function create(e:React.FormEvent){
    e.preventDefault();
    try{
      await api('/fleet/vehicles',{method:'POST',body:JSON.stringify({internal_number:number,vehicle_type:'car'})});
      setNumber('');void load();
    }catch(cause){setError((cause as Error).message);}
  }

  if(!canRead)return <section><h2>Fuhrpark & Einsatzmittel</h2><p>Keine Berechtigung.</p></section>;

  return <section className="fleet-page">
    <h2>Fuhrpark & Einsatzmittel</h2>
    {dashboard&&<div className="fleet-kpis">
      {Object.entries(dashboard.kpis??{}).map(([k,v])=><div key={k}><strong>{String(v)}</strong><span>{k}</span></div>)}
    </div>}
    {loading&&<p>Daten werden geladen …</p>}
    {error&&<p role="alert">{error}</p>}
    {canWrite&&<form onSubmit={create}><h3>Neues Fahrzeug</h3><label>Interne Nummer<input value={number} onChange={e=>setNumber(e.target.value)} required/></label><button type="submit">Anlegen</button></form>}
    <h3>Fahrzeuge</h3><ul>{vehicles.map(v=><li key={v.id}>{v.internal_number} · {v.license_plate} · {v.status} · {v.mileage} km</li>)}</ul>
    <h3>Einsatzmittel</h3><ul>{equipment.map(e=><li key={e.id}>{e.inventory_number} · {e.name} · {e.status}</li>)}</ul>
    <h3>Mängel</h3><ul>{defects.map(d=><li key={d.id}>{d.defect_type} · {d.severity} · {d.status} {d.safety_relevant?'(sicherheitsrelevant)':''}</li>)}</ul>
  </section>;
}

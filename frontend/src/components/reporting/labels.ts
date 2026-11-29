import {formatNumber} from '../../lib/format';
import {statusLabel} from '../../lib/status';
import {historyDetailText} from '../../lib/text';
import type {DashboardKpi} from './types';

export const exportKinds:{kind:string;label:string}[]=[
  {kind:'employees',label:'Mitarbeiter'},
  {kind:'sites',label:'Objekte'},
  {kind:'patrols',label:'Kontrollgänge'},
  {kind:'alarms',label:'Alarme'},
  {kind:'incidents',label:'Einsätze'},
  {kind:'work-time',label:'Arbeitszeiten'},
];

const unitSingular:Record<string,string>={
  'Schichten':'Schicht','Nachweise':'Nachweis','Dokumente':'Dokument','Schlüssel':'Schlüssel',
  'Zuordnungen':'Zuordnung','Stunden':'Stunde','Alarme':'Alarm','Vorfälle':'Vorfall','Maßnahmen':'Maßnahme',
  'Datensätze':'Datensatz','%':'%',
};

export function einheit(value:number,unit:string|null){
  if(!unit)return '';
  return value===1?(unitSingular[unit]??unit):unit;
}

export function datensaetze(value:number){
  return value===1?'Datensatz':'Datensätze';
}

export function statusTone(value:string):'good'|'critical'|'warning'|'info'|'neutral'{
  const key=value.toLowerCase();
  if(['approved','valid','gueltig','resolved','completed','done','active','available','closed','besetzt'].includes(key))return 'good';
  if(['expired','abgelaufen','revoked','widerrufen','ueberfaellig','invalid','ungueltig','lost','cancelled','rejected','vermisst','nachweis_fehlt','noch_nicht_gueltig'].includes(key))return 'critical';
  if(['pending_approval','freigabe_ausstehend','pruefung_ausstehend','bald faellig','in_progress','escalated','open','issued','initiated','en_route','on_site','acknowledged','mehrfach besetzt'].includes(key))return 'warning';
  if(['archived','draft','unbesetzt','deactivated','—'].includes(key))return 'info';
  return 'neutral';
}

export function statusAnzeige(value:string){
  if(!value||value==='—')return 'Ohne Status';
  return statusLabel(value);
}

export function detailFeld(key:string,value:unknown):{label:string;value:string}{
  const display=historyDetailText(key,value);
  const separator=display.indexOf(': ');
  if(separator<0)return {label:key,value:display};
  return {label:display.slice(0,separator),value:display.slice(separator+2)};
}

export function deltaLabel(kpi:DashboardKpi){
  const sign=kpi.delta>0?'+':'';
  const percent=kpi.delta_percent===null?'':` (${kpi.delta_percent>0?'+':''}${formatNumber(kpi.delta_percent)} %)`;
  const basis=kpi.basis==='stichtag'?'zum Stichtag der Vorperiode':'zur Vorperiode';
  return `${sign}${formatNumber(kpi.delta)}${percent} ${basis}`;
}

export function bewertungLabel(value:DashboardKpi['bewertung']){
  if(value==='verbesserung')return 'Verbesserung';
  if(value==='verschlechterung')return 'Verschlechterung';
  return 'Unverändert';
}

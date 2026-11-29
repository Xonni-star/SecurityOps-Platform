import type {FormEvent} from 'react';
import {formatDateTime,formatNumber} from '../../lib/format';
import {commonText} from '../../lib/text';
import {text} from '../../lib/operations';
import {
  Badge,EmptyState,ErrorState,LoadingSkeleton,Modal,Meta,Pagination,ResponsiveTable,Section,
  type TableColumn,
} from '../operative/Common';
import {
  bewertungLabel,datensaetze,deltaLabel,detailFeld,einheit,exportKinds,statusAnzeige,statusTone,
} from './labels';
import type {
  Analytics,Dashboard,DashboardKpi,ExportFormat,FilterState,ModuleDetail,Option,Overview,
  ReportingRow,Chart,ChartDatum,View,
} from './types';

export function ReportingDashboard({dashboard,loading,onDrilldown}:{
  dashboard:Dashboard|null;loading:boolean;onDrilldown:(kpi:DashboardKpi)=>void;
}){
  return <Section level={2} id="reporting-dashboard" title="Management-Dashboard"
    description={`${dashboard?.kpis.length??'Die für Sie verfügbaren'} Kennzahlen mit Vorperiodenvergleich. Zeitraumkennzahlen und Stichtagskennzahlen werden getrennt ausgewiesen; ein Klick öffnet die identisch gefilterten Datensätze.`}>
    {loading?<LoadingSkeleton rows={4}/>:dashboard?
      <>
        <p className="ops-generated">
          Zeitraum: {dashboard.filters.from||'Anfang'} bis {dashboard.filters.to||'heute'} · Stichtag: {dashboard.stichtag_comparison?.as_of??dashboard.filters.as_of??'heute'} · Vergleich: {dashboard.comparison.from} bis {dashboard.comparison.to} · Stand: {formatDateTime(dashboard.generated_at)} · Zeitzone: {dashboard.timezone}
        </p>
        <div className="ops-kpis ops-kpis-dashboard">
          {dashboard.kpis.map(kpi=><button type="button" key={kpi.id} className={`ops-kpi ops-kpi-button ops-kpi-${kpi.bewertung}`}
            onClick={()=>onDrilldown(kpi)}>
            <span>{kpi.label}</span>
            <strong>{formatNumber(kpi.value)} <small>{einheit(kpi.value,kpi.unit)}</small></strong>
            <small>{deltaLabel(kpi)}</small>
            <small className="ops-kpi-trend">{bewertungLabel(kpi.bewertung)} · Modul {kpi.module_key} · {kpi.basis==='stichtag'?'Stichtag':'Bezugszeitraum'}</small>
            <small className="ops-definition">{kpi.definition}</small>
            {kpi.drilldown_hinweis&&<small className="ops-definition">Drilldown-Hinweis: {kpi.drilldown_hinweis}</small>}
            <small className="ops-definition">{kpi.calculation}</small>
            <small className="ops-definition">{kpi.reference}</small>
            <small className="ops-definition">Datenbereich: {kpi.data_scope}</small>
            {kpi.soon_days!==null&&<small className="ops-definition">Schwelle „bald fällig“: {kpi.soon_days} Tage (zentral konfiguriert).</small>}
            <small className="ops-definition">Berechtigung: {kpi.permission_note}</small>
            <small className="ops-definition">Aktualisiert: {formatDateTime(dashboard.generated_at)}</small>
          </button>)}
        </div>
        {dashboard.kpis.length===0&&<EmptyState>Für Ihre Berechtigungen sind keine Kennzahlen verfügbar.</EmptyState>}
      </>:<EmptyState>Das Management-Dashboard konnte nicht geladen werden.</EmptyState>}
  </Section>;
}

export function ReportingFilters({draft,sites,customers,employees,overview,onChange,onSubmit,onReset}:{
  draft:FilterState;sites:Option[];customers:Option[];employees:Option[];overview:Overview|null;
  onChange:(patch:Partial<FilterState>)=>void;onSubmit:(event:FormEvent<HTMLFormElement>)=>void;onReset:()=>void;
}){
  return <Section level={2} id="reporting-filter" title="Zentraler Filter"
    description="Kalendertage, Stichtage und Wochen werden ausschließlich in Europe/Berlin ausgewertet. Der Statusfilter wirkt auf alle Module.">
    <form className="ops-filters" onSubmit={onSubmit}>
      <label>Von
        <input type="date" value={draft.from} onChange={event=>onChange({from:event.target.value})}/>
      </label>
      <label>Bis
        <input type="date" value={draft.to} onChange={event=>onChange({to:event.target.value})}/>
      </label>
      <label>Betrachtung
        <select value={draft.view} onChange={event=>onChange({view:event.target.value as View})}>
          <option value="zeitraum">Bezugszeitraum</option>
          <option value="stichtag">Stichtag (Bestand und Fristen)</option>
        </select>
      </label>
      <label>Stichtag
        <input type="date" value={draft.as_of} onChange={event=>onChange({as_of:event.target.value})}/>
      </label>
      <label>Objekt
        <select value={draft.site_id} onChange={event=>onChange({site_id:event.target.value,ohne_objekt:false})}>
          <option value="">Alle Objekte</option>
          {sites.map(site=><option key={site.id} value={site.id}>{site.name}</option>)}
        </select>
      </label>
      <label className="ops-check"><input type="checkbox" checked={draft.ohne_objekt}
        onChange={event=>onChange({ohne_objekt:event.target.checked,site_id:event.target.checked?'':draft.site_id})}/> Nur Datensätze ohne Objekt</label>
      <label>Kunde
        <select value={draft.customer_id} onChange={event=>onChange({customer_id:event.target.value})}>
          <option value="">Alle Kunden</option>
          {customers.map(customer=><option key={customer.id} value={customer.id}>{customer.name}</option>)}
        </select>
      </label>
      <label>Mitarbeiter
        <select value={draft.employee_id} onChange={event=>onChange({employee_id:event.target.value})}>
          <option value="">Alle Mitarbeiter</option>
          {employees.map(employee=><option key={employee.id} value={employee.id}>{employee.name}</option>)}
        </select>
      </label>
      <label>Status
        <input type="search" value={draft.status} maxLength={80} placeholder="z. B. Offen, Genehmigt" onChange={event=>onChange({status:event.target.value})}/>
      </label>
      <label>Kategorie
        <input type="search" value={draft.kategorie} maxLength={160} placeholder="z. B. Hauptschlüssel" onChange={event=>onChange({kategorie:event.target.value})}/>
      </label>
      <label>Schlüsselmerkmal
        <select value={draft.merkmal} onChange={event=>onChange({merkmal:event.target.value})}>
          <option value="">Alle Merkmale</option>
          <option value="defekt">Defekt</option>
          <option value="ohne_halter">Ausgegeben ohne Halter</option>
          <option value="vermisst">Vermisst</option>
          <option value="ungeklaert">Ungeklärter Zustand</option>
        </select>
      </label>
      <label>Suche
        <input type="search" value={draft.q} maxLength={160} placeholder="Bezeichnung, Status oder Details" onChange={event=>onChange({q:event.target.value})}/>
      </label>
      <label>Sortierung
        <select value={draft.sort} onChange={event=>onChange({sort:event.target.value as FilterState['sort']})}>
          <option value="occurred_at">Zeitpunkt</option>
          <option value="label">Bezeichnung</option>
          <option value="status">Status</option>
        </select>
      </label>
      <label>Richtung
        <select value={draft.order} onChange={event=>onChange({order:event.target.value as FilterState['order']})}>
          <option value="desc">Absteigend</option>
          <option value="asc">Aufsteigend</option>
        </select>
      </label>
      <label>Einträge je Seite
        <select value={draft.page_size} onChange={event=>onChange({page_size:Number(event.target.value)})}>
          {[25,50,100,250,500].map(size=><option key={size} value={size}>{size}</option>)}
        </select>
      </label>
      <div className="ops-filter-actions">
        <button type="submit">Filter anwenden</button>
        <button type="button" className="ops-secondary" onClick={onReset}>Zurücksetzen</button>
      </div>
    </form>
    {overview&&<p className="ops-generated">
      Zeitraum: {overview.filters.from||'Anfang'} bis {overview.filters.to||'heute'} · Betrachtung: {overview.filters.view==='stichtag'?`Stichtag ${overview.filters.as_of}`:'Bezugszeitraum'} · Scope: {overview.scope==='site'?`Objektbereich (${overview.site_count??0} Objekte)`:'Mandant'} · Stand: {formatDateTime(overview.generated_at)}
    </p>}
  </Section>;
}

function chartAnzeige(chart:Chart,item:ChartDatum){
  if(chart.id==='status')return statusAnzeige(item.label);
  return item.label;
}

export function ReportingCharts({analytics,loading,onDrilldown}:{
  analytics:Analytics|null;loading:boolean;onDrilldown:(chart:Chart,item:ChartDatum)=>void;
}){
  const maxChartValue=Math.max(1,...(analytics?.charts.flatMap(chart=>chart.data.map(item=>item.value))??[]));
  return <Section level={2} id="reporting-analytics" title="Verteilungen und Verläufe"
    description="Jeder Balken öffnet die gefilterten Datensätze des jeweiligen Moduls und übernimmt alle globalen Filter.">
    {loading?<LoadingSkeleton rows={3}/>:analytics?
      <div className="ops-chart-grid">
        {analytics.charts.map(chart=><article className="ops-tile" key={chart.id}>
          <h3>{chart.title}</h3>
          <p className="ops-note">{chart.definition}</p>
          {chart.data.length?<div className="ops-chart" role="group" aria-label={chart.title}>
            <div className="ops-chart-list">
              {chart.data.map(item=><button type="button" className="ops-chart-row" key={`${chart.id}-${item.label}`}
                onClick={()=>onDrilldown(chart,item)}>
                <span className="ops-chart-label" title={`${chartAnzeige(chart,item)}: ${item.value} ${datensaetze(item.value)} im Modul ${analytics.module.title} anzeigen`}>{chartAnzeige(chart,item)}</span>
                <span className="ops-chart-track"><span className="ops-chart-bar" style={{width:`${Math.max(2,item.value/maxChartValue*100)}%`}}/></span>
                <strong>{formatNumber(item.value)}</strong>
              </button>)}
            </div>
          </div>:<EmptyState>{commonText.noData}</EmptyState>}
        </article>)}
      </div>:<EmptyState>Für dieses Modul sind keine Verteilungen verfügbar.</EmptyState>}
  </Section>;
}

export function ReportingModules({overview,loading,selected,onSelect}:{
  overview:Overview|null;loading:boolean;selected:string;onSelect:(slug:string)=>void;
}){
  return <Section level={2} id="reporting-modules" title="Module"
    description={`${overview?.modules.length??'Die für Sie verfügbaren'} Module stammen aus den Fachtabellen der jeweiligen Betriebsdomäne. Das genannte Zeitfeld steuert den Bezugszeitraum.`}>
    {loading?<LoadingSkeleton rows={4}/>:overview?
      <div className="ops-grid">
        {overview.modules.map(module=><article className="ops-tile" key={module.slug}>
          <h3><Badge tone="info">{module.key}</Badge> {module.title}</h3>
          <p className="ops-note">{module.description}</p>
          <p className="ops-note">Zeitfeld: {module.time_field??'Ereigniszeitpunkt'}</p>
          <div className="ops-kpis"><div className="ops-kpi">
            <strong>{formatNumber(module.total)}</strong><span>{module.total===1?'Datensatz':'Datensätze'} im Filter</span>
          </div></div>
          <button type="button" className="ops-secondary" aria-pressed={selected===module.slug} onClick={()=>onSelect(module.slug)}>
            {selected===module.slug?'Ausgewählt':'Details anzeigen'}
          </button>
        </article>)}
      </div>:<EmptyState>{commonText.noData}</EmptyState>}
  </Section>;
}

export function ReportingDataTable({detail,loading,error,onRetry,onPageChange,onOpenRow,onExport}:{
  detail:ModuleDetail|null;loading:boolean;error:string;onRetry:()=>void;onPageChange:(page:number)=>void;
  onOpenRow:(row:ReportingRow)=>void;onExport:(format:ExportFormat)=>void;
}){
  const columns:TableColumn<ReportingRow>[]=[
    {key:'occurred_at',label:'Zeitpunkt',render:row=><span>{formatDateTime(row.occurred_at)}</span>},
    {key:'label',label:'Bezeichnung',render:row=><strong>{row.label}</strong>},
    {key:'status',label:'Status',render:row=><Badge tone={statusTone(row.status)}>{statusAnzeige(row.status)}</Badge>},
    {key:'site_name',label:'Objekt',render:row=>text(row.site_name??row.site_id)},
    {key:'customer_name',label:'Kunde',render:row=>text(row.customer_name??row.customer_id)},
    {key:'employee_name',label:'Mitarbeiter',render:row=>text(row.employee_name??row.employee_id)},
    {key:'metric',label:'Kennzahl',render:row=>row.metric===null||row.metric===undefined?'–':`${formatNumber(Number(row.metric))} ${row.metric_label??''}`.trim()},
    {key:'details',label:'Details',render:row=><button type="button" className="ops-secondary" onClick={()=>onOpenRow(row)}>Ansehen</button>},
  ];
  return <Section id="reporting-detail" title={detail?.module.title??'Modulauswertung'} description={detail?.module.description}
    actions={<>
      <button type="button" className="ops-secondary" onClick={()=>onExport('csv')}>{commonText.exportCsv}</button>
      <button type="button" className="ops-secondary" onClick={()=>onExport('pdf')}>{commonText.exportPdf}</button>
      <button type="button" className="ops-secondary" onClick={()=>onExport('xlsx')}>XLSX exportieren</button>
    </>}>
    {error&&<ErrorState message={error} onRetry={onRetry}/>}
    {!error&&(loading?<LoadingSkeleton rows={5}/>:detail?
      <>
        <ResponsiveTable columns={columns} rows={detail.rows} rowKey={row=>row.id}
          caption={`Gefilterte Datensätze aus ${detail.module.title}`}
          empty="Für diesen Filter und dieses Modul wurden keine Datensätze gefunden."/>
        <Pagination page={detail.page} pages={detail.page_count} total={detail.total} onChange={onPageChange} label={datensaetze(detail.total)}/>
        <p className="ops-note">Exporte sind auf 5.000 Zeilen begrenzt; eine Kürzung wird im Download und im Auditprotokoll ausgewiesen.</p>
      </>:<EmptyState>{commonText.noData}</EmptyState>)}
  </Section>;
}

export function ReportingLegacyExports(){
  return <Section level={2} id="reporting-legacy-exports" title="Weitere Standardexporte"
    description="Bestehende Mitarbeiter-, Objekt-, Kontrollgang-, Alarm-, Vorfalls- und Arbeitszeitberichte bleiben mit ihren Fachrechten und Objektbereichen verfügbar.">
    <ul>{exportKinds.map(({kind,label})=><li key={kind}>
      {label}: {' '}
      <a href={`/api/v1/reports/${kind}?format=csv`} target="_blank" rel="noreferrer">CSV-Datei</a>
      {' · '}<a href={`/api/v1/reports/${kind}?format=pdf`} target="_blank" rel="noreferrer">PDF-Datei</a>
    </li>)}</ul>
  </Section>;
}

export function ReportingDetailModal({row,onClose}:{row:ReportingRow;onClose:()=>void}){
  return <Modal title="Berichtsdetails" subtitle={row.label} onClose={onClose}>
    <div className="ops-meta-list">
      <Meta label="Zeitpunkt" value={formatDateTime(row.occurred_at)}/>
      <Meta label="Status" value={statusAnzeige(row.status)}/>
      <Meta label="Objekt" value={text(row.site_name??row.site_id)}/>
      <Meta label="Kunde" value={text(row.customer_name??row.customer_id)}/>
      <Meta label="Mitarbeiter" value={text(row.employee_name??row.employee_id)}/>
      {row.metric!==null&&row.metric!==undefined&&<Meta label="Kennzahl" value={`${formatNumber(Number(row.metric))} ${row.metric_label??''}`.trim()}/>}
    </div>
    <h4>Weitere Angaben</h4>
    <div className="ops-meta-list">
      {Object.entries(row.details??{}).map(([key,value])=>{
        const field=detailFeld(key,value);
        return <Meta key={key} label={field.label} value={field.value}/>;
      })}
    </div>
  </Modal>;
}

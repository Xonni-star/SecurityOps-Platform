import {formatDateTime,formatNumber} from '../../lib/format';
import {commonText} from '../../lib/text';
import {
  Badge,EmptyState,ErrorState,LoadingSkeleton,Modal,Pagination,ResponsiveTable,Section,
  type TableColumn,
} from '../operative/Common';
import type {
  AmpelItem,Anomaly,BenchmarkResponse,IntelligenceModule,
  IntelligencePage,IntelligenceSeverity,JobRun,ManagementAmpel,Measure,MeasureDraft,QualityFinding,ReportingViewMode,
  Schedule,ScheduleDraft,ScheduleRun,Threshold,ThresholdDraft,ThresholdsResponse,TrendResponse,
} from './intelligence-types';

const tone=(severity:IntelligenceSeverity|string)=>severity==='critical'?'critical':severity==='warning'?'warning':'info';
const levelTone=(level:string)=>level==='red'?'critical':level==='amber'?'warning':'good';
const levelLabel=(level:string)=>level==='red'?'Rot':level==='amber'?'Gelb':level==='green'?'Grün':'Keine Daten';
const statusLabel=(status:string)=>({
  open:'Offen',acknowledged:'Bestätigt',resolved:'Behoben',completed:'Abgeschlossen',
  failed:'Fehlgeschlagen',queued:'Vorgemerkt',running:'Läuft',
}[status]??status);
const statusTone=(status:string)=>status==='open'||status==='failed'||status==='critical'?'critical'
  :status==='acknowledged'||status==='queued'||status==='running'||status==='warning'?'warning'
    :status==='resolved'||status==='completed'||status==='green'?'good':'neutral';
const show=(value:unknown)=>value===null||value===undefined||value===''?'–':String(value);
const delta=(value:number|string|null)=>value===null||value===undefined?'–':`${formatNumber(Number(value))} %`;

export function IntelligenceNav({mode,onChange}:{
  mode:ReportingViewMode;onChange:(mode:ReportingViewMode)=>void;
}){
  return <nav className="ops-tabs" aria-label="Reporting-Ansichten">
    <button type="button" className={mode==='center'?'active':''} aria-current={mode==='center'?'page':undefined}
      onClick={()=>onChange('center')}>Reporting-Zentrum</button>
    <button type="button" className={mode==='intelligence'?'active':''} aria-current={mode==='intelligence'?'page':undefined}
      onClick={()=>onChange('intelligence')}>Intelligence &amp; Management</button>
  </nav>;
}

export function IntelligenceControls({modules,selected,onSelect,dimension,onDimension}:{
  modules:IntelligenceModule[];selected:string;onSelect:(slug:string)=>void;
  dimension:'site'|'customer';onDimension:(dimension:'site'|'customer')=>void;
}){
  return <Section level={2} id="intelligence-controls" title="Auswertungssteuerung"
    description="Alle Intelligence-Auswertungen nutzen denselben zentralen Filter und dieselbe Modulauswahl wie das Reporting-Zentrum.">
    <div className="ops-inline-form">
      <label>Modul
        <select aria-label="Intelligence-Modul" value={selected} onChange={event=>onSelect(event.target.value)}>
          <option value="">Bitte wählen</option>
          {modules.map(module=><option key={module.slug} value={module.slug}>{module.title}</option>)}
        </select>
      </label>
      <label>Vergleichsdimension
        <select aria-label="Vergleichsdimension" value={dimension}
          onChange={event=>onDimension(event.target.value as 'site'|'customer')}>
          <option value="site">Objekte</option><option value="customer">Kunden</option>
        </select>
      </label>
      <p className="ops-note">Zeitraum und Stichtag werden aus dem zentralen Filter übernommen.</p>
    </div>
  </Section>;
}

export function AmpelPanel({data,loading,error,onRetry,onKpi}:{
  data:ManagementAmpel|null;loading:boolean;error:string;onRetry:()=>void;onKpi:(item:AmpelItem)=>void;
}){
  return <Section level={2} id="intelligence-ampel" title="Management-Ampel"
    description="Die Stufen entstehen aus echten Kennzahlen, dem Vorperiodenvergleich, konfigurierten Schwellenwerten und offenen Anomalien. Es gibt keine fest verdrahteten Ampelwerte.">
    {error?<ErrorState message={error} onRetry={onRetry}/>:loading?<LoadingSkeleton rows={4}/>:data?
      <>
        <div className="ops-kpis">
          <article className="ops-kpi"><Badge tone={levelTone(data.overall)}>{levelLabel(data.overall)}</Badge><span>Gesamtbewertung</span></article>
          {(['red','amber','green'] as const).map(level=><article className="ops-kpi" key={level}>
            <strong>{formatNumber(data.counts[level])}</strong><span>Kennzahlen {levelLabel(level)}</span>
          </article>)}
        </div>
        <p className="ops-generated">Zeitraum: {show(data.filters.from)} bis {show(data.filters.to)} · Stichtag: {show(data.filters.as_of)} · Stand: {formatDateTime(data.generated_at)} · Zeitzone: {data.timezone}</p>
        {data.items.length===0?<EmptyState>Für Ihre Berechtigungen liegen keine auswertbaren Kennzahlen vor.</EmptyState>:
          <div className="ops-grid">
            {data.items.map(item=><article className="ops-tile" key={item.kpi_id}>
              <h4>{item.label} <Badge tone={levelTone(item.level)}>{levelLabel(item.level)}</Badge></h4>
              <p className="ops-note">{show(item.module_title)} · Vorperiode {formatNumber(item.previous_value)} · Veränderung {delta(item.delta_percent)}</p>
              <ul className="ops-history">{item.reasons.map((reason,index)=><li key={`${item.kpi_id}-${index}`}>{reason}</li>)}</ul>
              <button type="button" className="ops-secondary" onClick={()=>onKpi(item)}>Im Reporting-Zentrum öffnen</button>
            </article>)}
          </div>}
      </>:<EmptyState>Die Management-Ampel konnte nicht geladen werden.</EmptyState>}
  </Section>;
}

function seriesBars(title:string,series:{label:string;value:number}[],forecast:{label:string;value:number;lower:number;upper:number}[]){
  const max=Math.max(1,...series.map(point=>point.value),...forecast.map(point=>point.upper));
  return <article className="ops-tile" key={title}>
    <h4>{title}</h4>
    <div className="ops-chart" role="group" aria-label={title}>
      <div className="ops-chart-list">
        {series.slice(-30).map(point=><div className="ops-chart-row" key={`ist-${point.label}`}>
          <span className="ops-chart-label" title={`${point.label}: ${point.value}`}>{point.label}</span>
          <span className="ops-chart-track"><span className="ops-chart-bar" style={{width:`${Math.max(2,point.value/max*100)}%`}}/></span>
          <strong>{formatNumber(point.value)}</strong>
        </div>)}
        {forecast.map(point=><div className="ops-chart-row ops-forecast" key={`prognose-${point.label}`}>
          <span className="ops-chart-label" title={`${point.label}: Prognose ${point.value}, Streuband ${point.lower} bis ${point.upper}`}>{point.label} (Prognose)</span>
          <span className="ops-chart-track"><span className="ops-chart-bar" style={{width:`${Math.max(2,point.value/max*100)}%`}}/></span>
          <strong>{formatNumber(point.value)}</strong>
        </div>)}
      </div>
    </div>
  </article>;
}

export function TrendPanel({data,loading,error,onRetry,title}:{
  data:TrendResponse|null;loading:boolean;error:string;onRetry:()=>void;title:string;
}){
  return <Section level={2} id="intelligence-trends" title="Trends und Prognosen"
    description={`Verlauf und Prognose für ${title}. Die Regression nutzt ausschließlich echte Tageswerte des berechtigten Moduls; bei weniger als sieben Kalendertagen entsteht keine Prognose.`}>
    {error?<ErrorState message={error} onRetry={onRetry}/>:loading?<LoadingSkeleton rows={3}/>:data?
      <>
        <p className="ops-note">Richtung: {data.analysis.trend} · Datenpunkte: {data.analysis.data_points} · Steigung: {formatNumber(data.analysis.slope)} · R²: {data.analysis.r_squared===null?'–':formatNumber(data.analysis.r_squared)}</p>
        <p className="ops-generated">{data.analysis.message}</p>
        {seriesBars(`Tageswerte: ${title}`,data.series,data.analysis.forecast)}
        {data.series.length===0&&data.analysis.forecast.length===0&&<EmptyState>{commonText.noData}</EmptyState>}
      </>:<EmptyState>Für dieses Modul sind keine Verläufe verfügbar.</EmptyState>}
  </Section>;
}

export function BenchmarkPanel({data,loading,error,onRetry,onDrilldown}:{
  data:BenchmarkResponse|null;loading:boolean;error:string;onRetry:()=>void;
  onDrilldown:(row:BenchmarkResponse['rows'][number])=>void;
}){
  const columns:TableColumn<BenchmarkResponse['rows'][number]>[]=[
    {key:'rank',label:'Rang',render:row=>formatNumber(row.rank)},
    {key:'label',label:data?.dimension==='customer'?'Kunde':'Objekt',render:row=>row.label},
    {key:'value',label:'Datensätze',render:row=>formatNumber(row.value)},
    {key:'share',label:'Anteil',render:row=>`${formatNumber(row.share)} %`},
    {key:'average',label:'Mittelwert',render:row=>formatNumber(row.average)},
    {key:'median',label:'Median',render:row=>formatNumber(row.median)},
    {key:'delta_percent',label:'Abweichung',render:row=>delta(row.delta_percent)},
    {key:'drilldown',label:'Drilldown',render:row=><button type="button" className="ops-secondary"
      onClick={()=>onDrilldown(row)}>Gefilterte Daten</button>},
  ];
  const summary=data?.summary;
  return <Section level={2} id="intelligence-benchmark" title="Kunden- und Objektvergleich"
    description="Vergleichswerte stammen aus demselben berechtigten reportingQuery-Aggregat und bleiben auf den eigenen Mandanten begrenzt.">
    {error?<ErrorState message={error} onRetry={onRetry}/>:loading?<LoadingSkeleton rows={4}/>:data?
      <>
        <p className="ops-generated">{summary?`${show(summary.groups)} Gruppen · ${formatNumber(summary.total)} Datensätze · Mittelwert ${formatNumber(summary.average)} · Median ${formatNumber(summary.median)}`:'Keine Vergleichssumme verfügbar.'}</p>
        <ResponsiveTable columns={columns} rows={data.rows??[]} rowKey={row=>row.key}
          caption={`Vergleich nach ${data.dimension==='customer'?'Kunde':'Objekt'}`}
          empty="Für diesen Filter liegen keine vergleichbaren Gruppen vor."/>
      </>:<EmptyState>Es ist kein Vergleich verfügbar.</EmptyState>}
  </Section>;
}

export function ThresholdsPanel({data,loading,error,onRetry,draft,onChange,onSubmit,saving,canWrite,onToggle}:{
  data:ThresholdsResponse|null;loading:boolean;error:string;onRetry:()=>void;
  draft:ThresholdDraft;onChange:(patch:Partial<ThresholdDraft>)=>void;onSubmit:()=>void;
  saving:boolean;canWrite:boolean;onToggle:(threshold:Threshold)=>void;
}){
  const columns:TableColumn<Threshold>[]=[
    {key:'kpi',label:'Kennzahl',render:row=>show(data?.available_kpis.find(kpi=>kpi.id===row.kpi_id)?.label??row.kpi_id)},
    {key:'mode',label:'Regel',render:row=>`${row.mode==='absolute'?'Absolut':'Veränderung'} ${row.operator==='gt'?'≥':'≤'} ${formatNumber(row.threshold)}${row.mode==='change'?' %':''}`},
    {key:'severity',label:'Stufe',render:row=><Badge tone={tone(row.severity)}>{row.severity}</Badge>},
    {key:'enabled',label:'Aktiv',render:row=>canWrite?<button type="button" className="ops-secondary"
      onClick={()=>onToggle(row)} aria-label={`${row.enabled?'Schwellenwert deaktivieren':'Schwellenwert aktivieren'}: ${row.kpi_id}`}>
      {row.enabled?'Deaktivieren':'Aktivieren'}</button>:show(row.enabled?'ja':'nein')},
    {key:'updated',label:'Geändert',render:row=>formatDateTime(row.updated_at)},
  ];
  return <Section level={2} id="intelligence-thresholds" title="Schwellenwerte"
    description="Regeln werden serverseitig gegen echte KPI-Werte geprüft. Pro Kennzahl, Modus und Operator existiert maximal eine Regel je Mandant.">
    {error?<ErrorState message={error} onRetry={onRetry}/>:loading?<LoadingSkeleton rows={3}/>:<>
      <ResponsiveTable columns={columns} rows={data?.thresholds??[]} rowKey={row=>row.id}
        caption="Konfigurierte Schwellenwerte" empty="Es sind noch keine Schwellenwerte konfiguriert."/>
      {canWrite&&<form className="ops-form-grid" onSubmit={event=>{event.preventDefault();onSubmit();}}
        aria-label="Schwellenwert konfigurieren">
        <label>Kennzahl
          <select value={draft.kpi_id} onChange={event=>onChange({kpi_id:event.target.value})}>
            <option value="">Bitte wählen</option>
            {(data?.available_kpis??[]).map(kpi=><option key={kpi.id} value={kpi.id}>{kpi.label}</option>)}
          </select>
        </label>
        <label>Modus
          <select value={draft.mode} onChange={event=>onChange({mode:event.target.value as ThresholdDraft['mode']})}>
            <option value="absolute">Absoluter Wert</option><option value="change">Veränderung in %</option>
          </select>
        </label>
        <label>Operator
          <select value={draft.operator} onChange={event=>onChange({operator:event.target.value as ThresholdDraft['operator']})}>
            <option value="gt">Größer oder gleich</option><option value="lt">Kleiner oder gleich</option>
          </select>
        </label>
        <label>Grenzwert
          <input type="number" min="0.01" step="0.01" max="1000000000" required value={draft.threshold}
            onChange={event=>onChange({threshold:event.target.value})}/>
        </label>
        <label>Stufe
          <select value={draft.severity} onChange={event=>onChange({severity:event.target.value as IntelligenceSeverity})}>
            <option value="info">Info</option><option value="warning">Warnung</option><option value="critical">Kritisch</option>
          </select>
        </label>
        <label className="ops-check"><input type="checkbox" checked={draft.enabled}
          onChange={event=>onChange({enabled:event.target.checked})}/> Regel aktiv</label>
        <div className="ops-form-actions"><button type="submit" disabled={saving||!draft.kpi_id}>Regel speichern</button></div>
      </form>}
      {!canWrite&&<p className="ops-note">Sie dürfen Schwellenwerte lesen, aber nicht verändern.</p>}
    </>}
  </Section>;
}

export function AnomaliesPanel({data,loading,error,onRetry,onPage,onStatus,onMeasure,canWrite,onDetect,detecting}:{
  data:IntelligencePage<Anomaly>|null;loading:boolean;error:string;onRetry:()=>void;
  onPage:(page:number)=>void;onStatus:(row:Anomaly,status:'acknowledged'|'resolved')=>void;
  onMeasure:(row:Anomaly)=>void;canWrite:boolean;onDetect:()=>void;detecting:boolean;
}){
  const columns:TableColumn<Anomaly>[]=[
    {key:'severity',label:'Stufe',render:row=><Badge tone={tone(row.severity)}>{row.severity}</Badge>},
    {key:'title',label:'Auffälligkeit',render:row=><><strong>{row.title}</strong><p className="ops-note">{row.description}</p></>},
    {key:'value',label:'Wert',render:row=>`${formatNumber(Number(row.value))} (Vorperiode ${formatNumber(Number(row.previous_value))})`},
    {key:'period',label:'Zeitraum',render:row=>`${row.period_from} bis ${row.period_to}`},
    {key:'status',label:'Status',render:row=><Badge tone={statusTone(row.status)}>{statusLabel(row.status)}</Badge>},
    {key:'actions',label:'Aktionen',render:row=>canWrite?<div className="ops-row-actions">
      {row.status==='open'&&<button type="button" className="ops-secondary" onClick={()=>onStatus(row,'acknowledged')}>Bestätigen</button>}
      {row.status!=='resolved'&&<button type="button" className="ops-secondary" onClick={()=>onStatus(row,'resolved')}>Beheben</button>}
      {row.status!=='resolved'&&<button type="button" className="ops-secondary" onClick={()=>onMeasure(row)}>Maßnahme</button>}
    </div>:'–'},
  ];
  return <Section level={2} id="intelligence-anomalies" title="Auffälligkeiten"
    description="Erkennungen werden mit echten Schwellenwertregeln erzeugt und pro Mandant, Kennzahl und Zeitraum idempotent gespeichert."
    actions={canWrite?<button type="button" className="ops-secondary" disabled={detecting} onClick={onDetect}>
      {detecting?'Erkennung läuft …':'Auffälligkeiten jetzt erkennen'}</button>:undefined}>
    {error?<ErrorState message={error} onRetry={onRetry}/>:loading?<LoadingSkeleton rows={4}/>:data?
      <>
        <ResponsiveTable columns={columns} rows={data.rows} rowKey={row=>row.id}
          caption="Erkannte Auffälligkeiten" empty="Für den gewählten Zeitraum wurden keine Auffälligkeiten erkannt."/>
        <Pagination page={data.page} pages={data.page_count} total={data.total} onChange={onPage} label="Auffälligkeiten"/>
      </>:<EmptyState>Es sind keine Auffälligkeiten verfügbar.</EmptyState>}
  </Section>;
}

export function QualityPanel({data,loading,error,onRetry,onPage,onScan,onStatus,onMeasure,canWrite,scanning}:{
  data:IntelligencePage<QualityFinding>|null;loading:boolean;error:string;onRetry:()=>void;
  onPage:(page:number)=>void;onScan:()=>void;onStatus:(row:QualityFinding,status:'acknowledged'|'resolved')=>void;
  onMeasure:(row:QualityFinding)=>void;canWrite:boolean;scanning:boolean;
}){
  const columns:TableColumn<QualityFinding>[]=[
    {key:'severity',label:'Stufe',render:row=><Badge tone={tone(row.severity)}>{row.severity}</Badge>},
    {key:'title',label:'Befund',render:row=><><strong>{row.title}</strong><p className="ops-note">{row.description}</p><p className="ops-definition">{row.check_key} · {row.entity_type} {show(row.entity_id)}</p></>},
    {key:'status',label:'Status',render:row=><Badge tone={statusTone(row.status)}>{statusLabel(row.status)}</Badge>},
    {key:'last',label:'Erkannt',render:row=>formatDateTime(row.last_detected_at)},
    {key:'actions',label:'Aktionen',render:row=>canWrite?<div className="ops-row-actions">
      {row.status==='open'&&<button type="button" className="ops-secondary" onClick={()=>onStatus(row,'acknowledged')}>Bestätigen</button>}
      {row.status!=='resolved'&&<button type="button" className="ops-secondary" onClick={()=>onStatus(row,'resolved')}>Beheben</button>}
      {row.status!=='resolved'&&<button type="button" className="ops-secondary" onClick={()=>onMeasure(row)}>Maßnahme</button>}
    </div>:'–'},
  ];
  return <Section level={2} id="intelligence-quality" title="Datenqualität"
    description="Befunde entstehen aus echten Fachdatenprüfungen und werden idempotent pro Entität gespeichert."
    actions={canWrite?<button type="button" className="ops-secondary" disabled={scanning} onClick={onScan}>
      {scanning?'Prüfung läuft …':'Qualitätsprüfung starten'}</button>:undefined}>
    {error?<ErrorState message={error} onRetry={onRetry}/>:loading?<LoadingSkeleton rows={4}/>:data?
      <>
        <ResponsiveTable columns={columns} rows={data.rows} rowKey={row=>row.id}
          caption="Erfasste Datenqualitätsbefunde" empty="Es wurden keine offenen Datenqualitätsprobleme gefunden."/>
        <Pagination page={data.page} pages={data.page_count} total={data.total} onChange={onPage} label="Befunde"/>
      </>:<EmptyState>Qualitätsdaten sind nicht verfügbar.</EmptyState>}
  </Section>;
}

export function MeasuresPanel({data,loading,error,onRetry,onPage}:{
  data:IntelligencePage<Measure>|null;loading:boolean;error:string;onRetry:()=>void;onPage:(page:number)=>void;
}){
  const columns:TableColumn<Measure>[]=[
    {key:'title',label:'Maßnahme',render:row=><><strong>{row.title}</strong><p className="ops-note">{show(row.description)}</p></>},
    {key:'module',label:'Modul',render:row=>row.module},
    {key:'priority',label:'Priorität',render:row=><Badge tone={tone(row.priority)}>{row.priority}</Badge>},
    {key:'status',label:'Status',render:row=><Badge tone={statusTone(row.status)}>{statusLabel(row.status)}</Badge>},
    {key:'due',label:'Fällig',render:row=>formatDateTime(row.due_at)},
    {key:'source',label:'Quelle',render:row=>`${row.source_type} ${show(row.source_id)}`},
  ];
  return <Section level={2} id="intelligence-measures" title="Maßnahmen"
    description="Maßnahmen werden ausschließlich aus bestätigten Auffälligkeiten oder Qualitätsbefunden angelegt und bleiben mit ihrer Quelle verknüpft.">
    {error?<ErrorState message={error} onRetry={onRetry}/>:loading?<LoadingSkeleton rows={4}/>:data?
      <>
        <ResponsiveTable columns={columns} rows={data.rows} rowKey={row=>row.id}
          caption="Aus Reporting erstellte Maßnahmen" empty="Aus dieser Ansicht wurden noch keine Maßnahmen erstellt."/>
        <Pagination page={data.page} pages={data.page_count} total={data.total} onChange={onPage} label="Maßnahmen"/>
      </>:<EmptyState>Maßnahmen sind nicht verfügbar.</EmptyState>}
  </Section>;
}

export function SchedulesPanel({schedules,runs,loading,error,onRetry,draft,onDraftChange,onSave,onDelete,onRun,onRuns,
  canWrite,modules,sites,employees}:{
  schedules:Schedule[];runs:ScheduleRun[];loading:boolean;error:string;onRetry:()=>void;
  draft:ScheduleDraft;onDraftChange:(patch:Partial<ScheduleDraft>)=>void;onSave:()=>void;
  onDelete:(schedule:Schedule)=>void;onRun:(schedule:Schedule)=>void;onRuns:(schedule:Schedule)=>void;
  canWrite:boolean;modules:IntelligenceModule[];sites:{id:string;name:string}[];employees:{id:string;name:string}[];
}){
  const columns:TableColumn<Schedule>[]=[
    {key:'name',label:'Plan',render:row=><><strong>{row.name}</strong><p className="ops-note">{row.modules.join(', ')}</p></>},
    {key:'frequency',label:'Zeitplan',render:row=>`${row.frequency} ${String(row.hour).padStart(2,'0')}:${String(row.minute).padStart(2,'0')} · ${row.timezone}`},
    {key:'next',label:'Nächster Lauf',render:row=>formatDateTime(row.next_run_at)},
    {key:'last',label:'Letzter Lauf',render:row=><Badge tone={statusTone(String(row.last_status??''))}>{show(row.last_status)}</Badge>},
    {key:'runs',label:'Läufe',render:row=>`${formatNumber(Number(row.run_count))} · ${show(row.enabled?'aktiv':'pausiert')}`},
    {key:'actions',label:'Aktionen',render:row=>canWrite?<div className="ops-row-actions">
      <button type="button" className="ops-secondary" onClick={()=>onDraftChange({
        id:row.id,name:row.name,modules:row.modules,frequency:row.frequency,hour:String(row.hour),
        minute:String(row.minute),weekday:String(row.weekday??''),day_of_month:String(row.day_of_month??''),
        timezone:row.timezone,site_id:row.site_id??'',recipient_user_ids:row.recipient_user_ids,enabled:row.enabled,
      })}>Bearbeiten</button>
      <button type="button" className="ops-secondary" onClick={()=>onRun(row)}>Jetzt ausführen</button>
      <button type="button" className="ops-secondary" onClick={()=>onRuns(row)}>Läufe anzeigen</button>
      <button type="button" className="ops-secondary" onClick={()=>onDelete(row)}>Löschen</button>
    </div>:'–'},
  ];
  const runColumns:TableColumn<ScheduleRun>[]=[
    {key:'created',label:'Erstellt',render:row=>formatDateTime(row.created_at)},
    {key:'period',label:'Zeitraum',render:row=>`${row.period_from} bis ${row.period_to}`},
    {key:'status',label:'Status',render:row=><Badge tone={statusTone(row.status)}>{statusLabel(row.status)}</Badge>},
    {key:'attempts',label:'Versuche',render:row=>formatNumber(Number(row.attempts))},
    {key:'document',label:'Dokument',render:row=>row.document_id?show(row.document_id):'–'},
    {key:'error',label:'Fehler',render:row=>show(row.error_message)},
  ];
  return <Section level={2} id="intelligence-schedules" title="Berichtsplaner"
    description="Pläne erzeugen echte PDFs aus berechtigten Reporting-Daten und legen diese geprüft im Dokumentenmanagement ab. Hintergrundläufe brauchen kein offenes Browserfenster.">
    {error?<ErrorState message={error} onRetry={onRetry}/>:loading?<LoadingSkeleton rows={4}/>:<>
      <ResponsiveTable columns={columns} rows={schedules} rowKey={row=>row.id}
        caption="Berichtspläne" empty="Für Ihre Berechtigungen sind keine Berichtspläne vorhanden."/>
      {canWrite&&<form className="ops-form-grid" onSubmit={event=>{event.preventDefault();onSave();}}
        aria-label={draft.id?'Berichtsplan bearbeiten':'Berichtsplan anlegen'}>
        <label>Name<input required maxLength={200} value={draft.name}
          onChange={event=>onDraftChange({name:event.target.value})}/></label>
        <label>Module
          <select multiple required value={draft.modules} size={Math.min(4,Math.max(2,modules.length))}
            onChange={event=>onDraftChange({modules:Array.from(event.target.selectedOptions).map(option=>option.value)})}>
            {modules.map(module=><option key={module.slug} value={module.slug}>{module.title}</option>)}
          </select>
        </label>
        <label>Häufigkeit
          <select value={draft.frequency} onChange={event=>onDraftChange({frequency:event.target.value as ScheduleDraft['frequency']})}>
            <option value="daily">Täglich</option><option value="weekly">Wöchentlich</option><option value="monthly">Monatlich</option>
          </select>
        </label>
        <label>Stunde<input type="number" min="0" max="23" required value={draft.hour}
          onChange={event=>onDraftChange({hour:event.target.value})}/></label>
        <label>Minute<input type="number" min="0" max="59" required value={draft.minute}
          onChange={event=>onDraftChange({minute:event.target.value})}/></label>
        {draft.frequency==='weekly'&&<label>Wochentag
          <select value={draft.weekday} onChange={event=>onDraftChange({weekday:event.target.value})}>
            <option value="">Bitte wählen</option>
            {[1,2,3,4,5,6,7].map(day=><option key={day} value={day}>{day}</option>)}
          </select>
        </label>}
        {draft.frequency==='monthly'&&<label>Kalendertag
          <select value={draft.day_of_month} onChange={event=>onDraftChange({day_of_month:event.target.value})}>
            <option value="">Bitte wählen</option>
            {Array.from({length:28},(_unused,index)=>index+1).map(day=><option key={day} value={day}>{day}</option>)}
          </select>
        </label>}
        <label>Zeitzone<input required maxLength={80} value={draft.timezone}
          onChange={event=>onDraftChange({timezone:event.target.value})}/></label>
        <label>Objekt
          <select value={draft.site_id} onChange={event=>onDraftChange({site_id:event.target.value})}>
            <option value="">Mandant insgesamt</option>
            {sites.map(site=><option key={site.id} value={site.id}>{site.name}</option>)}
          </select>
        </label>
        <label>Empfänger
          <select multiple value={draft.recipient_user_ids} size={Math.min(4,Math.max(2,employees.length))}
            onChange={event=>onDraftChange({recipient_user_ids:Array.from(event.target.selectedOptions).map(option=>option.value)})}>
            {employees.map(employee=><option key={employee.id} value={employee.id}>{employee.name}</option>)}
          </select>
        </label>
        <label className="ops-check"><input type="checkbox" checked={draft.enabled}
          onChange={event=>onDraftChange({enabled:event.target.checked})}/> Plan aktiv</label>
        <div className="ops-form-actions">
          <button type="submit">{draft.id?'Plan speichern':'Plan anlegen'}</button>
          {draft.id&&<button type="button" className="ops-secondary" onClick={()=>onDraftChange({id:''})}>Neuer Plan</button>}
        </div>
      </form>}
      {!canWrite&&<p className="ops-note">Sie dürfen Pläne lesen, aber nicht verändern oder manuell starten.</p>}
      <h3>Letzte Läufe</h3>
      <ResponsiveTable columns={runColumns} rows={runs} rowKey={row=>row.id}
        caption="Ausführungshistorie der Berichtspläne" empty="Für die vorhandenen Pläne wurden noch keine Läufe protokolliert."/>
    </>}
  </Section>;
}

export function JobsPanel({jobs,loading,error,onRetry}:{
  jobs:JobRun[];loading:boolean;error:string;onRetry:()=>void;
}){
  const columns:TableColumn<JobRun>[]=[
    {key:'type',label:'Job',render:row=>row.job_type},
    {key:'key',label:'Schlüssel',render:row=>row.job_key},
    {key:'status',label:'Status',render:row=><Badge tone={statusTone(row.status)}>{statusLabel(row.status)}</Badge>},
    {key:'attempts',label:'Versuche',render:row=>formatNumber(Number(row.attempts))},
    {key:'started',label:'Gestartet',render:row=>formatDateTime(row.started_at)},
    {key:'finished',label:'Beendet',render:row=>formatDateTime(row.finished_at)},
    {key:'error',label:'Fehler',render:row=>show(row.error_message)},
  ];
  return <Section level={2} id="intelligence-jobs" title="Hintergrundjobs"
    description="Erkennung, Qualitätsprüfung und Planversand laufen serverseitig mit Lease, Status, Zeitpunkt, Fehlerprotokoll undRetry.">
    {error?<ErrorState message={error} onRetry={onRetry}/>:loading?<LoadingSkeleton rows={3}/>:
      <ResponsiveTable columns={columns} rows={jobs} rowKey={row=>row.id}
        caption="Jobhistorie des Mandanten" empty="Für diesen Mandanten sind noch keine Hintergrundjobs protokolliert."/>}
  </Section>;
}

export function DocumentsPanel({runs,onOpen}:{
  runs:ScheduleRun[];onOpen:(documentId:string)=>void;
}){
  const documents=runs.filter(run=>!!run.document_id);
  return <Section level={2} id="intelligence-documents" title="Dokumentenbereich"
    description="Erzeugte Berichte liegen als freigegebene PDFs im Dokumentenmanagement. Der Link öffnet die freigegebene Fassung direkt; alle Rechte bleiben serverseitig geprüft.">
    {documents.length===0?<EmptyState>Es wurden noch keine Berichte im Dokumentenmanagement abgelegt.</EmptyState>:
      <ul className="ops-history">{documents.map(run=><li key={run.id}>
        <strong>{run.period_from} bis {run.period_to}</strong> · {formatDateTime(run.finished_at)} · {formatNumber(Number(run.size_bytes??0))} Bytes
        <button type="button" className="ops-secondary" onClick={()=>onOpen(String(run.document_id))}>Dokument öffnen</button>
      </li>)}</ul>}
    <p className="ops-note"><a href="/dms?bereich=berichte" target="_blank" rel="noreferrer">Berichtsdokumente im DMS öffnen</a></p>
  </Section>;
}

export function MeasureDialog({draft,sources,onChange,onClose,onSubmit,saving}:{
  draft:MeasureDraft;sources:{id:string;label:string;site_id:string|null}[];onChange:(patch:Partial<MeasureDraft>)=>void;
  onClose:()=>void;onSubmit:()=>void;saving:boolean;
}){
  return <Modal title="Maßnahme aus Reporting erstellen" subtitle="Die Maßnahme bleibt mit der geprüften Ursache verknüpft." onClose={onClose}>
    <form className="ops-form-grid" onSubmit={event=>{event.preventDefault();onSubmit();}}>
      <label className="ops-span-2">Titel<input required maxLength={240} value={draft.title}
        onChange={event=>onChange({title:event.target.value})}/></label>
      <label className="ops-span-2">Beschreibung<textarea maxLength={2000} value={draft.description}
        onChange={event=>onChange({description:event.target.value})}/></label>
      <label>Modul
        <select value={draft.module} onChange={event=>onChange({module:event.target.value})}>
          {['leitstelle','einsatz','schicht','objekt','mitarbeiter','qualifikation','dokument','nfc','schluessel','kunde','system']
            .map(module=><option key={module} value={module}>{module}</option>)}
        </select>
      </label>
      <label>Priorität
        <select value={draft.priority} onChange={event=>onChange({priority:event.target.value})}>
          <option value="critical">Kritisch</option><option value="high">Hoch</option>
          <option value="medium">Mittel</option><option value="low">Niedrig</option>
        </select>
      </label>
      <label>Fällig<input type="date" value={draft.due_at}
        onChange={event=>onChange({due_at:event.target.value})}/></label>
      <label>Objekt<input value={draft.site_id} maxLength={36} placeholder="Optional: Objekt-ID"
        onChange={event=>onChange({site_id:event.target.value})}/></label>
      <div className="ops-span-2"><h4>Quelle</h4><ul className="ops-history">
        {sources.map(source=><li key={source.id}>{source.label} · {show(source.site_id)}</li>)}
      </ul></div>
      <div className="ops-form-actions ops-span-2">
        <button type="submit" disabled={saving}>Maßnahme anlegen</button>
        <button type="button" className="ops-secondary" onClick={onClose}>Abbrechen</button>
      </div>
    </form>
  </Modal>;
}

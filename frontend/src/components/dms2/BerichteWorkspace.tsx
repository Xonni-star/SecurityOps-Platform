import {useEffect,useState} from 'react';
import {exportDms2Report,dms2Error,useDms2Query} from './hooks';
import {Dms2ActionError,Dms2State,Dms2Success} from './parts';
import {approvalLabels,deadlineFilters,qualityLabels} from './labels';
import {Badge,ResponsiveTable,Section} from '../operative/Common';
import type {Dms2Options,ExportParams,NamedOption,ReportOverview} from './types';
import {emptyExportParams} from './types';

type Format='csv'|'xlsx'|'pdf';

export function BerichteWorkspace({options}:{options:Dms2Options}){
  const overview=useDms2Query<ReportOverview>('/dms/reports/overview','Die Berichtsübersicht konnte nicht geladen werden.');
  const [kind,setKind]=useState('');
  const [filters,setFilters]=useState<ExportParams>(emptyExportParams);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [success,setSuccess]=useState('');
  const kinds=overview.data?.kinds??[];
  const reportFilters=(overview.data?.filter_options??{}) as {
    locations?: NamedOption[];types?: string[];
  };

  useEffect(()=>{
    if(!kind&&kinds.length>0)setKind(kinds[0].kind);
  },[kind,kinds]);

  const change=(patch:Partial<ExportParams>)=>{setFilters(current=>({...current,...patch}));setSuccess('');setError('');};
  const runExport=async(format:Format)=>{
    if(!kind)return;
    setBusy(true);setError('');setSuccess('');
    try{
      const result=await exportDms2Report(kind,format,filters);
      const truncated=result.truncated==='true'||result.truncated==='1';
      const count=result.total?` · ${result.total} Datensätze`:'';
      setSuccess(`Der ${format.toUpperCase()}-Export wurde erstellt${count}${truncated?' (gekürzt)':''} und im Audit protokolliert.`);
    }catch(cause){
      setError(dms2Error(cause,'Der Export konnte nicht erstellt werden.'));
    }finally{
      setBusy(false);
    }
  };

  const selected=kinds.find(item=>item.kind===kind);

  return <div className="dms2-workspace" data-testid="dms2-berichte-root">
    <Section id="dms2-berichte-arten" title="Verfügbare Berichte" description="Berichte verwenden ausschließlich autorisierte DMS-Daten. Der Export nutzt exakt die hier gewählten Filter.">
      <Dms2State
        bereich="berichte"
        loading={overview.loading}
        error={overview.error}
        onRetry={overview.reload}
        showEmpty={!overview.loading&&!overview.error&&kinds.length===0}
        empty="Für Ihre Rolle sind keine DMS-Berichte freigegeben."
      />
      {!overview.loading&&!overview.error&&kinds.length>0&&<div data-testid="dms2-berichte-table">
        <ResponsiveTable<ReportOverview['kinds'][number]>
          caption="DMS-Berichte"
          rows={kinds}
          rowKey={item=>item.kind}
          columns={[
            {key:'label',label:'Bericht',render:item=><Badge tone={item.kind===kind?'good':'neutral'}>{item.label}</Badge>},
            {key:'kind',label:'Schlüssel',render:item=>item.kind},
            {key:'description',label:'Beschreibung',render:item=>item.description},
            {key:'actions',label:'Auswahl',render:item=><button type="button" className="ops-secondary" onClick={()=>{setKind(item.kind);setSuccess('');setError('');}}>Bericht auswählen</button>},
          ]}
        />
      </div>}
    </Section>

    <Section id="dms2-berichte-export" title="Bericht erstellen" description="Zeiträume und Zuordnungen werden unverändert an den Export übergeben. CSV, Excel und PDF verwenden denselben Filterstand.">
      <form className="ops-filters dms2-filters" onSubmit={event=>event.preventDefault()} aria-label="Bericht filtern">
        <label>Von<input type="date" value={filters.from} onChange={event=>change({from:event.target.value})}/></label>
        <label>Bis<input type="date" value={filters.to} onChange={event=>change({to:event.target.value})}/></label>
        <label>Objekt<select value={filters.site_id} onChange={event=>change({site_id:event.target.value})}>
          <option value="">Alle Objekte</option>{options.sites.map(site=><option key={site.id} value={site.id}>{site.name}</option>)}
        </select></label>
        <label>Kunde<select value={filters.customer_id} onChange={event=>change({customer_id:event.target.value})}>
          <option value="">Alle Kunden</option>{options.customers.map(customer=><option key={customer.id} value={customer.id}>{customer.name}</option>)}
        </select></label>
        <label>Bereich<select value={filters.location_id} onChange={event=>change({location_id:event.target.value})}>
          <option value="">Alle Bereiche</option>{(reportFilters.locations??[]).map(location=><option key={location.id} value={location.id}>{location.name}</option>)}
        </select></label>
        <label>Mitarbeiter<select value={filters.employee_id} onChange={event=>change({employee_id:event.target.value})}>
          <option value="">Alle Mitarbeiter</option>{options.employees.map(employee=><option key={employee.id} value={employee.id}>{employee.name}</option>)}
        </select></label>
        <label>Verantwortlicher<select value={filters.responsible_employee_id} onChange={event=>change({responsible_employee_id:event.target.value})}>
          <option value="">Alle Verantwortlichen</option>{options.employees.map(employee=><option key={employee.id} value={employee.id}>{employee.name}</option>)}
        </select></label>
        <label>Dokumentart<input list="dms2-report-types" value={filters.document_type} onChange={event=>change({document_type:event.target.value})} placeholder="Alle Arten"/></label>
        <datalist id="dms2-report-types">{(reportFilters.types??[]).map(type=><option key={type} value={type}/>)}</datalist>
        <label>Freigabestatus<select value={filters.approval_status} onChange={event=>change({approval_status:event.target.value})}>
          <option value="">Alle Status</option>{Object.entries(approvalLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}
        </select></label>
        <label>Fristenstatus<select value={filters.deadline} onChange={event=>change({deadline:event.target.value})}>
          {deadlineFilters.map(item=><option key={item.value} value={item.value}>{item.label}</option>)}
        </select></label>
        <label>Qualität<select value={filters.quality} onChange={event=>change({quality:event.target.value})}>
          <option value="">Alle Qualitätsstufen</option>{Object.entries(qualityLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}
        </select></label>
        <button type="button" className="ops-secondary" onClick={()=>{setFilters(emptyExportParams);setSuccess('');setError('');}}>Filter zurücksetzen</button>
      </form>
      <p className="muted">{selected?`Ausgewählt: ${selected.label}`:'Bitte zuerst einen Bericht auswählen.'}</p>
      {success&&<Dms2Success bereich="berichte" message={success}/>}
      {error&&<Dms2ActionError bereich="berichte" message={error}/>}
      <div className="dms-row-actions">
        <button type="button" disabled={busy||!kind} onClick={()=>void runExport('csv')}>CSV exportieren</button>
        <button type="button" className="ops-secondary" disabled={busy||!kind} onClick={()=>void runExport('xlsx')}>Excel exportieren</button>
        <button type="button" className="ops-secondary" disabled={busy||!kind} onClick={()=>void runExport('pdf')}>PDF exportieren</button>
      </div>
    </Section>
  </div>;
}

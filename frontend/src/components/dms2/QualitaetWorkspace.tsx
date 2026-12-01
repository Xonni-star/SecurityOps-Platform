import {useState} from 'react';
import {formatNumber} from '../../lib/format';
import {Badge,Pagination,ResponsiveTable,Section} from '../operative/Common';
import {approvalLabels,qualityLabels,qualityTone,scanLabels} from './labels';
import {useDms2Query} from './hooks';
import {Dms2State} from './parts';
import type {QualityQuery} from './types';

export function QualitaetWorkspace({onOpenDocument}:{onOpenDocument:(id:string)=>void}){
  const [quality,setQuality]=useState('');
  const [page,setPage]=useState(1);
  const query=new URLSearchParams({page:String(page),page_size:'25'});
  if(quality)query.set('quality',quality);
  const {data,loading,error,reload}=useDms2Query<QualityQuery>(
    `/dms/quality/query?${query.toString()}`,
    'Die Qualitätsübersicht konnte nicht geladen werden.',
  );
  const changeFilter=(value:string)=>{setQuality(value);setPage(1);};
  const rows=data?.rows??[];
  const stats=data?.stats??{};

  return <div className="dms2-workspace" data-testid="dms2-qualitaet-root">
    <Section id="dms2-qualitaet-liste" title="Qualität" description="Die Qualitätsbewertung ergänzt die Statusdomäne, ersetzt aber weder Freigabe noch Gültigkeit. Dieser Bereich ist bewusst schreibgeschützt.">
      <div className="ops-kpis dms2-kpis">
        {Object.entries(qualityLabels).map(([value,label])=><article className={`ops-kpi${quality===value?' active':''}`} key={value} data-testid={`dms2-qualitaet-kpi-${value}`}>
          <button type="button" aria-label={`Nach Qualität ${label} filtern`} onClick={()=>changeFilter(value)}>
            <strong>{formatNumber(stats[value]??0)}</strong><span>{label}</span>
          </button>
        </article>)}
      </div>
      <form className="ops-filters dms2-filters" onSubmit={event=>event.preventDefault()} aria-label="Qualität filtern">
        <label>Qualitätsstatus<select value={quality} onChange={event=>changeFilter(event.target.value)}>
          <option value="">Alle Qualitätsstufen</option>
          {Object.entries(qualityLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}
        </select></label>
        <button type="button" className="ops-secondary" onClick={()=>changeFilter('')}>Zurücksetzen</button>
      </form>

      <Dms2State
        bereich="qualitaet"
        loading={loading}
        error={error}
        onRetry={reload}
        showEmpty={!loading&&!error&&rows.length===0}
        empty="Keine Dokumente mit dieser Qualitätsbewertung vorhanden."
      />

      {!loading&&!error&&rows.length>0&&<>
        <div data-testid="dms2-qualitaet-table">
          <ResponsiveTable rows={rows} rowKey={row=>row.id} caption="Qualitätsbewertungen" columns={[
            {key:'title',label:'Dokument',render:row=><>
              <button type="button" onClick={()=>onOpenDocument(row.id)}>{row.title}</button>
              <small>{row.document_number??'Ohne Nummer'}</small>
            </>},
            {key:'quality',label:'Qualität',render:row=><Badge tone={qualityTone(row.quality_status)}>{row.quality_label??qualityLabels[row.quality_status]??row.quality_status}</Badge>},
            {key:'issue',label:'Feststellung',render:row=>row.issue_summary||'Keine Auffälligkeit'},
            {key:'approval',label:'Freigabe',render:row=><Badge tone="info">{approvalLabels[row.approval_status]??row.approval_status}</Badge>},
            {key:'scan',label:'Virenscan',render:row=><Badge tone={row.scan_status==='available'?'good':row.scan_status==='rejected'?'critical':'warning'}>{scanLabels[row.scan_status]??row.scan_status}</Badge>},
          ]}/>
        </div>
        <Pagination page={page} pages={data?.pages??1} total={data?.total??0} label="Bewertungen" onChange={setPage}/>
      </>}
      <p className="muted">Maßnahmen aus Qualitätsfeststellungen werden im Bereich „Aufgaben“ erfasst; Fristen und Freigaben bleiben in ihrer eigenen Arbeitsfläche.</p>
    </Section>
  </div>;
}

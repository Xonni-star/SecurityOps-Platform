/** @vitest-environment jsdom */
import {describe,expect,it} from 'vitest';
import {
  applyChartDrilldown,applyFilterPatch,initialFilters,mergeKpiDrilldown,queryString,readFilterState,
  readUrlState,syncUrl,
} from '../src/components/reporting/state';
import type {Chart,FilterState} from '../src/components/reporting/types';

const base:FilterState={
  ...initialFilters,from:'2026-11-01',to:'2026-11-30',customer_id:'customer-1',
  status_zusatz:'bald faellig',merkmal_zusatz:'defekt',page:3,
};

function setUrl(search:string){
  window.history.replaceState(null,'',`/reports${search}`);
}

describe('Reporting-URL-Vertrag',()=>{
  it('bevorzugt deutsche Parameternamen und normalisiert ungültige Werte',()=>{
    const state=readFilterState(new URLSearchParams(
      'von=2026-11-01&from=2026-01-01&betrachtung=stichtag&stichtag=2026-11-29&tag=2026-11-20&seite=0&groesse=7&richtung=asc&sortierung=status',
    ));
    expect(state.from).toBe('2026-11-01');
    expect(state.view).toBe('stichtag');
    expect(state.as_of).toBe('2026-11-29');
    expect(state.tag).toBe('');
    expect(state.page).toBe(1);
    expect(state.page_size).toBe(25);
    expect(state.order).toBe('asc');
    expect(state.sort).toBe('status');
  });

  it('akzeptiert Legacy-Aliase ohne Objekt und Modul-Deep-Links',()=>{
    setUrl('?from=2026-11-01&without_site=true&status2=approved&flag2=vermisst&module=documents');
    const result=readUrlState();
    expect(result.filters.ohne_objekt).toBe(true);
    expect(result.filters.status_zusatz).toBe('approved');
    expect(result.filters.merkmal_zusatz).toBe('vermisst');
    expect(result.selected).toBe('documents');
  });

  it('schreibt ausschließlich deutsche Schlüssel und lässt fremde Parameter stehen',()=>{
    setUrl('?from=2026-01-01&modul=alt&extern=1#anker');
    syncUrl({...base,page:1,view:'zeitraum'},'documents','replace');
    expect(window.location.search).toContain('von=2026-11-01');
    expect(window.location.search).toContain('bis=2026-11-30');
    expect(window.location.search).toContain('modul=documents');
    expect(window.location.search).not.toContain('from=');
    expect(window.location.search).not.toContain('seite=');
    expect(window.location.search).not.toContain('groesse=');
    expect(window.location.search).toContain('extern=1');
    expect(window.location.hash).toBe('#anker');
  });

  it('baut die Backend-Abfrage mit allen Filtern und ohne Standard-Sortierung',()=>{
    expect(queryString(base,{module:'documents'})).toBe(
      '?from=2026-11-01&to=2026-11-30&view=zeitraum&customer_id=customer-1&status_zusatz=bald+faellig&merkmal_zusatz=defekt&page=3&page_size=25&module=documents',
    );
  });

  it('wendet die Filterregeln ohne doppelten Zustand an',()=>{
    expect(applyFilterPatch({...base,tag:'2026-11-20',woche:'2026-I47'},{view:'stichtag'}).tag).toBe('');
    expect(applyFilterPatch({...base,tag:'2026-11-20',woche:'2026-I47'},{view:'stichtag'}).woche).toBe('');
    expect(applyFilterPatch({...base,ohne_objekt:true},{site_id:'site-1'}).ohne_objekt).toBe(false);
    expect(applyFilterPatch({...base,site_id:'site-1'},{ohne_objekt:true}).site_id).toBe('');
  });
});

describe('Drilldown-Filterkontext',()=>{
  it('überschreibt beim KPI-Drilldown nur übermittelte Filter',()=>{
    const next=mergeKpiDrilldown(base,'/reports?von=2026-10-01&status2=approved&seite=9');
    expect(next.from).toBe('2026-10-01');
    expect(next.status_zusatz).toBe('approved');
    expect(next.customer_id).toBe('customer-1');
    expect(next.merkmal_zusatz).toBe('defekt');
    expect(next.page).toBe(1);
  });

  const chart=(id:string):Chart=>({id,title:id,definition:'',data:[]});

  it('setzt Status-, Kategorie- und Objekt-Drilldowns serverseitig identisch',()=>{
    expect(applyChartDrilldown(base,chart('status'),{label:'Genehmigt',value:1})?.status).toBe('Genehmigt');
    expect(applyChartDrilldown(base,chart('status'),{label:'Genehmigt',value:1})?.status_zusatz).toBe('');
    expect(applyChartDrilldown(base,chart('site'),{label:'Nord',value:1,drilldown_filter:{site_id:'site-1'}})?.site_id).toBe('site-1');
    expect(applyChartDrilldown(base,chart('site'),{label:'Ohne',value:1})?.ohne_objekt).toBe(true);
    expect(applyChartDrilldown(base,chart('category'),{label:'Schlüssel',value:1})?.kategorie).toBe('Schlüssel');
  });

  it('setzt Tages- und Wochenverläufe nur im Bezugszeitraum',()=>{
    expect(applyChartDrilldown(base,chart('day'),{label:'2026-11-20',value:1})?.from).toBe('2026-11-20');
    expect(applyChartDrilldown({...base,view:'stichtag',tag:'2026-11-20'},chart('day'),{label:'2026-11-20',value:1})?.tag).toBe('');
    const week={label:'2026-I47',value:1,drilldown_filter:{from:'2026-11-16',to:'2026-11-22'}};
    expect(applyChartDrilldown(base,chart('week'),week)?.to).toBe('2026-11-22');
    expect(applyChartDrilldown({...base,view:'stichtag',woche:'2026-I47'},chart('week'),week)?.woche).toBe('');
  });

  it('lässt unbekannte Diagrammtypen ohne Zustandsänderung',()=>{
    expect(applyChartDrilldown(base,chart('unknown'),{label:'x',value:1})).toBeNull();
  });
});

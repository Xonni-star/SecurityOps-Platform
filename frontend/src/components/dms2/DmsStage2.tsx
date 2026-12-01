import {AufgabenWorkspace} from './AufgabenWorkspace';
import {ArchivWorkspace} from './ArchivWorkspace';
import {BerichteWorkspace} from './BerichteWorkspace';
import {FristenWorkspace} from './FristenWorkspace';
import {QualitaetWorkspace} from './QualitaetWorkspace';
import {useDms2Options} from './hooks';
import type {WorkspaceKey} from './types';

export type {WorkspaceKey} from './types';

/** Arbeitsbereich-Wechsel innerhalb der bestehenden Dokumentenseite. Stufe 1
 *  (Liste, Akte, Upload, Freigabe, Fassungen, Historie) bleibt der Standard. */
export function DmsStage2({bereich,onOpenDocument}:{
  bereich:WorkspaceKey;onOpenDocument:(id:string)=>void;
}){
  const options=useDms2Options();
  if(bereich==='fristen')return <FristenWorkspace options={options} onOpenDocument={onOpenDocument}/>;
  if(bereich==='aufgaben')return <AufgabenWorkspace options={options} onOpenDocument={onOpenDocument}/>;
  if(bereich==='berichte')return <BerichteWorkspace options={options}/>;
  if(bereich==='qualitaet')return <QualitaetWorkspace onOpenDocument={onOpenDocument}/>;
  return <ArchivWorkspace options={options} onOpenDocument={onOpenDocument}/>;
}

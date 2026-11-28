import {describe,expect,it} from '@jest/globals';
import {approvalRelevantChanges,validateDmsMetadataTarget,type DmsMetadataTarget} from '../src/services/dms-metadata.js';

const base:DmsMetadataTarget={
  title:'Sicherheitskonzept',description:null,document_number:'DMS-1',document_type:'Konzept',
  site_id:'00000000-0000-4000-8000-0000000000aa',customer_id:null,customer_document_category:null,
  employee_id:null,employee_document_category:null,responsible_employee_id:null,location_id:null,
  device_id:null,nfc_device_id:null,valid_from:'2026-01-01',valid_until:'2027-01-01',review_on:'2026-07-01',
};

describe('DMS-Metadaten: Zielzustandsvalidierung',()=>{
  it('akzeptiert einen vollständig zulässigen Zielzustand',()=>{
    expect(validateDmsMetadataTarget(base)).toBeNull();
  });

  it('verlangt Kategorie und Kunde paarweise',()=>{
    expect(validateDmsMetadataTarget({...base,customer_id:'00000000-0000-4000-8000-0000000000c1'})).toContain('Kundenkategorie');
    expect(validateDmsMetadataTarget({...base,customer_document_category:'service'})).toContain('Kundenkategorie');
    expect(validateDmsMetadataTarget({...base,customer_id:'00000000-0000-4000-8000-0000000000c1',customer_document_category:'service'})).toBeNull();
  });

  it('verlangt eine Kategorie für Personalunterlagen',()=>{
    expect(validateDmsMetadataTarget({...base,employee_id:'00000000-0000-4000-8000-0000000000d1'})).toContain('Kategorie');
    expect(validateDmsMetadataTarget({...base,employee_id:'00000000-0000-4000-8000-0000000000d1',employee_document_category:'qualification'})).toBeNull();
  });

  it('schließt Kunden- und Mitarbeiterzuordnung sowie Gerät und NFC aus',()=>{
    expect(validateDmsMetadataTarget({...base,customer_id:'00000000-0000-4000-8000-0000000000c1',customer_document_category:'service',employee_id:'00000000-0000-4000-8000-0000000000d1',employee_document_category:'contract'})).toContain('schließen sich aus');
    expect(validateDmsMetadataTarget({...base,device_id:'00000000-0000-4000-8000-0000000000e1',nfc_device_id:'00000000-0000-4000-8000-0000000000e2'})).toContain('schließen sich aus');
  });

  it('prüft Gültigkeit und Prüfdatum im Zielzustand',()=>{
    expect(validateDmsMetadataTarget({...base,valid_until:'2025-12-31'})).toContain('Gültig bis');
    expect(validateDmsMetadataTarget({...base,review_on:'2025-12-31'})).toContain('Prüfung');
    expect(validateDmsMetadataTarget({...base,valid_from:'2026-08-01'})).toContain('Prüfung');
  });

  it('verlangt ein Objekt für einen Objektbereich',()=>{
    expect(validateDmsMetadataTarget({...base,site_id:null,location_id:'00000000-0000-4000-8000-0000000000f1'})).toContain('Objekt erforderlich');
  });

  it('kennzeichnet nur fachlich relevante Änderungen als freigaberelevant',()=>{
    expect(approvalRelevantChanges({title:'Neuer Titel',description:'Neu'})).toEqual(['title','description']);
    expect(approvalRelevantChanges({unknown:'x'})).toEqual([]);
  });
});

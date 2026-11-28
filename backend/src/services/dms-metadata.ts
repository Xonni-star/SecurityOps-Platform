/** Gemeinsame, serverseitige Fachregeln für DMS-Stammdaten.
 *
 *  Die Regeln arbeiten ausschließlich auf dem Zielzustand (gespeicherte Zeile
 *  plus Änderung), damit Teil-Updates nicht hinter dem Datenbank-Check
 *  landen und Site-Wechsel vorhandene Zuordnungen nicht stillschweigend
 *  ungültig machen. Upload und Metadaten-PATCH nutzen dieselbe Funktion. */
export type DmsMetadataTarget={
  title?:string|null;
  description?:string|null;
  document_number?:string|null;
  document_type?:string|null;
  site_id?:string|null;
  customer_id?:string|null;
  customer_document_category?:string|null;
  employee_id?:string|null;
  employee_document_category?:string|null;
  responsible_employee_id?:string|null;
  deputy_employee_id?:string|null;
  location_id?:string|null;
  device_id?:string|null;
  nfc_device_id?:string|null;
  valid_from?:string|null;
  valid_until?:string|null;
  review_on?:string|null;
  next_review_on?:string|null;
  next_action?:string|null;
};

const employeeCategories=['contract','qualification','training','instruction','personal','other'];
const customerCategories=['contract','service','insurance','security_plan','correspondence','other'];

/** Gibt eine deutsche, anzeigbare Fehlermeldung zurück oder null. */
export function validateDmsMetadataTarget(target:DmsMetadataTarget):string|null{
  if(typeof target.title!=='string'||target.title.trim().length<1||target.title.length>240)return 'Titel ist erforderlich (maximal 240 Zeichen)';
  if(target.description!=null&&String(target.description).length>4000)return 'Beschreibung darf maximal 4000 Zeichen lang sein';
  if(target.document_number!=null&&String(target.document_number).length>100)return 'Dokumentnummer darf maximal 100 Zeichen lang sein';
  if(target.document_type!=null&&String(target.document_type).length>160)return 'Dokumentart darf maximal 160 Zeichen lang sein';
  if(target.customer_id&&target.customer_document_category&&!customerCategories.includes(target.customer_document_category))return 'Ungültige Kunden-Dokumentenkategorie';
  if(target.employee_id&&target.employee_document_category&&!employeeCategories.includes(target.employee_document_category))return 'Ungültige Mitarbeiter-Dokumentenkategorie';
  if(Boolean(target.customer_id)!==Boolean(target.customer_document_category))return 'Kundenkategorie ist genau dann erforderlich, wenn ein Kunde zugeordnet ist';
  if(target.customer_id&&target.employee_id)return 'Kunden- und Mitarbeiterzuordnung schließen sich aus';
  if(target.employee_id&&!target.employee_document_category)return 'Für eine Personalunterlage ist eine Kategorie erforderlich';
  if(target.device_id&&target.nfc_device_id)return 'Gerät und NFC-Gerät schließen sich aus';
  if(target.location_id&&!target.site_id)return 'Für einen Objektbereich ist ein Objekt erforderlich';
  if(target.valid_from&&target.valid_until&&target.valid_until<target.valid_from)return 'Gültig bis darf nicht vor gültig ab liegen';
  if(target.valid_from&&target.review_on&&target.review_on<target.valid_from)return 'Die nächste Prüfung darf nicht vor gültig ab liegen';
  if(target.valid_from&&target.next_review_on&&target.next_review_on<target.valid_from)return 'Die nächste Wiedervorlage darf nicht vor gültig ab liegen';
  if(target.next_action!=null&&target.next_action.trim().length<1)return 'Die nächste Maßnahme darf nicht leer sein';
  return null;
}

/** Für die Anzeige am Eingabefeld aufbereitete Fachfehler. Die Zuordnung
 *  folgt exakt den Meldungen aus validateDmsMetadataTarget, damit API und UI
 *  dieselbe Fehlerdomäne verwenden. */
export function dmsMetadataFieldErrors(target:DmsMetadataTarget):Record<string,string>{
  const message=validateDmsMetadataTarget(target);
  if(!message)return {};
  if(message.startsWith('Titel'))return {title:message};
  if(message.startsWith('Beschreibung'))return {description:message};
  if(message.startsWith('Dokumentnummer'))return {document_number:message};
  if(message.startsWith('Dokumentart'))return {document_type:message};
  if(message.startsWith('Ungültige Kunden'))return {customer_document_category:message};
  if(message.startsWith('Ungültige Mitarbeiter'))return {employee_document_category:message};
  if(message.startsWith('Kundenkategorie'))return {customer_id:message,customer_document_category:message};
  if(message.includes('Kunden- und Mitarbeiterzuordnung'))return {customer_id:message,employee_id:message};
  if(message.includes('Personalunterlage'))return {employee_id:message,employee_document_category:message};
  if(message.includes('Gerät und NFC'))return {device_id:message,nfc_device_id:message};
  if(message.startsWith('Für einen Objektbereich'))return {site_id:message,location_id:message};
  if(message.startsWith('Gültig bis'))return {valid_from:message,valid_until:message};
  if(message.startsWith('Die nächste Prüfung'))return {valid_from:message,review_on:message};
  if(message.startsWith('Die nächste Wiedervorlage'))return {valid_from:message,next_review_on:message};
  if(message.startsWith('Die nächste Maßnahme'))return {next_action:message};
  return {title:message};
}

/** Felder, die die fachliche Grundlage einer Freigabe verändern. */
export const approvalRelevantDmsFields=[
  'title','description','document_number','document_type','site_id','customer_id',
  'customer_document_category','employee_id','employee_document_category',
  'responsible_employee_id','deputy_employee_id','location_id','device_id','nfc_device_id',
  'valid_from','valid_until','review_on','next_review_on',
] as const;

export function approvalRelevantChanges(body:Record<string,unknown>):string[]{
  return approvalRelevantDmsFields.filter(field=>field in body);
}

/** Deutsche Fachbegriffe und ruhige Statusfarben für alle DMS-2-Arbeitsbereiche. */
export type Tone = 'neutral' | 'critical' | 'high' | 'medium' | 'low' | 'good' | 'warning' | 'info';

export const deadlineFilters: Array<{value: string;label: string}> = [
  {value: '', label: 'Alle Fristen'},
  {value: 'today', label: 'Heute fällig'},
  {value: 'within_7d', label: 'Innerhalb 7 Tage'},
  {value: 'within_30d', label: 'Innerhalb 30 Tage'},
  {value: 'within_60d', label: 'Innerhalb 60 Tage'},
  {value: 'overdue', label: 'Überfällig'},
  {value: 'expired', label: 'Abgelaufen'},
  {value: 'not_yet_valid', label: 'Noch nicht gültig'},
  {value: 'unlimited', label: 'Unbefristet'},
  {value: 'no_validity', label: 'Keine Gültigkeit'},
  {value: 'review_pending', label: 'Prüfung ausstehend'},
  {value: 'no_responsible', label: 'Kein Verantwortlicher'},
];

export const deadlineKpis: Array<{key: string;label: string;filter: string;stat: keyof import('./types').DeadlineStats}> = [
  {key: 'today', label: 'Heute fällig', filter: 'today', stat: 'frist_today'},
  {key: '7d', label: 'Innerhalb 7 Tage', filter: 'within_7d', stat: 'frist_7d'},
  {key: '30d', label: 'Innerhalb 30 Tage', filter: 'within_30d', stat: 'frist_30d'},
  {key: '60d', label: 'Innerhalb 60 Tage', filter: 'within_60d', stat: 'frist_60d'},
  {key: 'overdue', label: 'Überfällig', filter: 'overdue', stat: 'frist_overdue'},
  {key: 'expired', label: 'Abgelaufen', filter: 'expired', stat: 'frist_expired'},
  {key: 'not-yet-valid', label: 'Noch nicht gültig', filter: 'not_yet_valid', stat: 'frist_not_yet_valid'},
  {key: 'unlimited', label: 'Unbefristet', filter: 'unlimited', stat: 'frist_unlimited'},
  {key: 'no-validity', label: 'Keine Gültigkeit', filter: 'no_validity', stat: 'frist_no_validity'},
  {key: 'review-pending', label: 'Prüfung ausstehend', filter: 'review_pending', stat: 'review_pending'},
  {key: 'no-responsible', label: 'Kein Verantwortlicher', filter: 'no_responsible', stat: 'responsibility_missing'},
];

export const escalationLabels: Record<string, string> = {
  none: 'Keine Eskalation',reminded: 'Erinnert',escalated: 'Eskaliert',
  acknowledged: 'Bestätigt',resolved: 'Gelöst',
};
export const taskStatusLabels: Record<string, string> = {
  open: 'Offen',in_progress: 'In Bearbeitung',on_hold: 'Pausiert',
  waiting_document: 'Wartet auf Dokument',waiting_approval: 'Wartet auf Freigabe',
  done: 'Erledigt',cancelled: 'Abgebrochen',
};
export const taskPriorityLabels: Record<string, string> = {
  critical: 'Kritisch',high: 'Hoch',medium: 'Mittel',low: 'Niedrig',
};
export const taskSourceLabels: Record<string, string> = {
  deadline: 'Frist',qualification: 'Qualifikation',customer: 'Kunde',site: 'Objekt',
  device: 'Gerät',nfc: 'NFC-Gerät',approval: 'Freigabe',missing_document: 'Fehlendes Dokument',
  document: 'Dokument',quality: 'Qualität',
};
export const qualityLabels: Record<string, string> = {
  vollstaendig: 'Vollständig',kleine_unvollstaendigkeit: 'Kleine Unvollständigkeit',
  handlungsbedarf: 'Handlungsbedarf',kritisch: 'Kritisch',
};
export const archiveStatusLabels: Record<string, string> = {
  aktiv: 'Aktiv',abgelaufen: 'Abgelaufen',gesperrt: 'Gesperrt',
  archiviert: 'Archiviert',loeschvorschlag: 'Löschvorschlag',
};
export const approvalLabels: Record<string, string> = {
  draft: 'Entwurf',pending_approval: 'In Prüfung',approved: 'Freigegeben',
  rejected: 'Zurückgegeben',archived: 'Archiviert',
};
export const scanLabels: Record<string, string> = {
  quarantined: 'In Quarantäne',scanning: 'Virenprüfung läuft',available: 'Geprüft',
  rejected: 'Abgelehnt',deleted: 'Gelöscht',missing: 'Keine Datei',
};
export const processingLabels: Record<string, string> = {
  open: 'Offen',in_progress: 'In Bearbeitung',done: 'Erledigt',
};

export function deadlineTone(status: string): Tone {
  if (status === 'gueltig') return 'good';
  if (status === 'lauf_bald_ab' || status === 'bald_pruefpflichtig' || status === 'pruefung_ausstehend') return 'warning';
  if (status === 'abgelaufen' || status === 'fehlend') return 'critical';
  return 'neutral';
}
export function escalationTone(status: string): Tone {
  if (status === 'resolved') return 'good';
  if (status === 'escalated') return 'critical';
  if (status === 'reminded') return 'warning';
  if (status === 'acknowledged') return 'info';
  return 'neutral';
}
export function taskStatusTone(status: string): Tone {
  if (status === 'done') return 'good';
  if (status === 'in_progress') return 'info';
  if (status === 'waiting_document' || status === 'waiting_approval') return 'warning';
  if (status === 'cancelled' || status === 'on_hold') return 'neutral';
  return 'medium';
}
export function priorityTone(priority: string): Tone {
  if (priority === 'critical') return 'critical';
  if (priority === 'high') return 'high';
  if (priority === 'low') return 'neutral';
  return 'medium';
}
export function qualityTone(status: string): Tone {
  if (status === 'vollstaendig') return 'good';
  if (status === 'kleine_unvollstaendigkeit') return 'info';
  if (status === 'handlungsbedarf') return 'warning';
  if (status === 'kritisch') return 'critical';
  return 'neutral';
}
export function archiveTone(status: string): Tone {
  if (status === 'aktiv') return 'good';
  if (status === 'abgelaufen' || status === 'loeschvorschlag') return 'warning';
  if (status === 'gesperrt') return 'info';
  return 'neutral';
}

/** Typen der DMS-Ausbaustufe 2. Sie spiegeln ausschließlich den API-Vertrag
 *  wider und ersetzen keine bestehende Dokumenttypen der Stufe 1. */

export type NamedOption = {id: string;name: string};
export type WorkspaceKey = 'fristen' | 'aufgaben' | 'berichte' | 'qualitaet' | 'archiv';
export type Dms2Options = {
  employees: NamedOption[];sites: NamedOption[];customers: NamedOption[];documents: NamedOption[];
};
export type PageResponse<T> = {rows: T[];total: number;page: number;pages: number;page_size: number};

export type DeadlineRow = {
  id: string;title: string;document_number: string | null;
  valid_until: string | null;review_on: string | null;next_review_on: string | null;
  responsible_employee_name: string | null;deputy_employee_name: string | null;
  escalation_status: string;next_action: string | null;
  days_until_expiry: number | null;computed_status: string;status_label: string;
};
export type DeadlineStats = {
  frist_today?: number;frist_7d?: number;frist_30d?: number;frist_60d?: number;
  frist_overdue?: number;frist_expired?: number;frist_not_yet_valid?: number;
  frist_unlimited?: number;frist_no_validity?: number;review_pending?: number;
  responsibility_missing?: number;
};
export type DeadlineQuery = PageResponse<DeadlineRow> & {stats?: DeadlineStats};
export type DeadlineHistoryRow = {
  id: string;document_id: string;field: string;old_due_date: string | null;new_due_date: string | null;
  actor_email: string | null;reason: string;processing_status: string;next_action: string | null;created_at: string;
};
export type ReminderHistoryRow = {
  event_key: string;kind: string;stage: number;due_date: string;days: number;event_type: string;
  delivery_status: string;delivered_at: string | null;acknowledged_at: string | null;
  attempts: number;last_error: string | null;created_at: string;
};

export type TaskRow = {
  id: string;title: string;description: string | null;module: string;source_type: string;source_key: string | null;
  document_id: string;document_title: string | null;priority: string;status: string;
  assigned_employee_id: string | null;assigned_employee_name: string | null;due_at: string | null;
  affected_employee_names: string[];completion_comment: string | null;created_at: string;updated_at: string;
};

export type QualityRow = {
  id: string;title: string;document_number: string | null;quality_status: string;quality_label: string;
  issue_summary: string;approval_status: string;scan_status: string;
};
export type QualityQuery = PageResponse<QualityRow> & {stats?: Record<string, number>};

export type ReportKind = {kind: string;label: string;description: string};
export type ReportOverview = {kinds: ReportKind[];filter_options?: Record<string, unknown>};
export type ExportParams = {
  from: string;to: string;site_id: string;customer_id: string;location_id: string;
  employee_id: string;responsible_employee_id: string;document_type: string;
  approval_status: string;deadline: string;quality: string;
};
export const emptyExportParams: ExportParams = {
  from: '',to: '',site_id: '',customer_id: '',location_id: '',employee_id: '',
  responsible_employee_id: '',document_type: '',approval_status: '',deadline: '',quality: '',
};

export type ArchiveRow = {
  id: string;title: string;document_number: string | null;approval_status: string;document_status: string;
  retention_status: string;retention_start: string | null;retention_planned_end: string | null;
  policy_name: string | null;legal_hold: boolean;deletion_hold: boolean;
  responsible_employee_name: string | null;archived_at: string | null;
  /** Additive Felder, sofern der Server sie für offene Anträge liefert. */
  deletion_request_id?: string | null;deletion_request_status?: string | null;version_id?: string | null;
};
export type RetentionPolicy = {
  id?: string;name: string;retention_days: number;document_type?: string | null;start_basis?: string;
  legal_hold?: boolean;deletion_hold?: boolean;responsible_employee_id?: string | null;enabled?: boolean;
};
export type DeletionRequest = {id?: string;document_id: string;reason: string;status?: string};

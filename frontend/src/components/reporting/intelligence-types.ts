/** Verträge der Reporting-Intelligence-API. Die Felder spiegeln die
 *  serverseitig geprüften Antworten wider; es gibt keine lokalen Ersatzwerte. */
export type ReportingViewMode='center'|'intelligence';
export type IntelligenceSeverity='info'|'warning'|'critical';
export type AmpelLevel='green'|'amber'|'red'|'keine_daten';
export type Frequency='daily'|'weekly'|'monthly';

export interface IntelligenceKpiOption{id:string;label:string;unit:string|null}
export interface IntelligenceModule{
  key:string;slug:string;title:string;description:string;source:string;filters:string[];
  time_field?:string;permission:string;allowed_scopes:string[];kpis:IntelligenceKpiOption[];
}
export interface IntelligenceModulesResponse{
  generated_at:string;timezone:string;can_write:boolean;modules:IntelligenceModule[];
}

export interface AmpelItem{
  kpi_id:string;label:string;value:number;previous_value:number;delta:number;delta_percent:number|null;
  bewertung:string;level:'green'|'amber'|'red';reasons:string[];module:string;module_title:string;
  drilldown:string;
}
export interface ManagementAmpel{
  generated_at:string;timezone:string;filters:Record<string,unknown>;overall:AmpelLevel;
  counts:{green:number;amber:number;red:number};items:AmpelItem[];
}

export interface Threshold{
  id:string;tenant_id:string;kpi_id:string;mode:'absolute'|'change';operator:'gt'|'lt';
  threshold:number;severity:IntelligenceSeverity;enabled:boolean;created_at:string;updated_at:string;
}
export interface ThresholdOption{id:string;label:string;module:string}
export interface ThresholdsResponse{thresholds:Threshold[];available_kpis:ThresholdOption[]}
export interface ThresholdDraft{
  kpi_id:string;mode:'absolute'|'change';operator:'gt'|'lt';threshold:string;
  severity:IntelligenceSeverity;enabled:boolean;
}

export interface IntelligencePage<T>{
  rows:T[];total:number;page:number;page_size:number;page_count:number;
}
export interface Anomaly{
  id:string;tenant_id:string;kpi_id:string;module:string;severity:IntelligenceSeverity;
  title:string;description:string;value:number|string;previous_value:number|string;
  threshold:number|string;mode:string;operator:string;delta_percent:number|string|null;
  period_from:string;period_to:string;status:string;source_key:string;
  last_detected_at:string;details:Record<string,unknown>;site_id:string|null;
}
export interface QualityFinding{
  id:string;tenant_id:string;check_key:string;entity_type:string;entity_id:string;
  severity:IntelligenceSeverity;title:string;description:string;status:string;
  source_key:string;site_id:string|null;details:Record<string,unknown>;
  last_detected_at:string;measure_id:string|null;
}
export interface Measure{
  id:string;tenant_id:string;title:string;description:string|null;module:string;
  priority:string;status:string;site_id:string|null;due_at:string|null;
  source_type:string;source_id:string|null;source_key:string|null;
  created_at:string;updated_at:string;
}
export interface MeasureDraft{
  title:string;description:string;module:string;priority:string;due_at:string;site_id:string;
}

export interface Schedule{
  id:string;tenant_id:string;name:string;modules:string[];format:string;frequency:Frequency;
  hour:number|string;minute:number|string;weekday:number|string|null;
  day_of_month:number|string|null;timezone:string;filters:Record<string,unknown>;
  recipient_user_ids:string[];site_id:string|null;enabled:boolean;
  next_run_at:string|null;last_run_at:string|null;last_status:string|null;
  created_by:string;created_session_id:string;run_count:number|string;
}
export interface ScheduleDraft{
  id:string;name:string;modules:string[];frequency:Frequency;hour:string;minute:string;
  weekday:string;day_of_month:string;timezone:string;site_id:string;recipient_user_ids:string[];
  enabled:boolean;
}
export interface ScheduleRun{
  id:string;tenant_id:string;schedule_id:string;status:string;period_from:string;period_to:string;
  attempts:number|string;error_message:string|null;next_retry_at:string|null;
  finished_at:string|null;document_id:string|null;file_sha256:string|null;
  size_bytes:number|string|null;created_at:string;
}
export interface JobRun{
  id:string;tenant_id:string;job_type:string;job_key:string;status:string;
  attempts:number|string;started_at:string;finished_at:string|null;error_message:string|null;
}
export interface TrendPoint{label:string;value:number}
export interface TrendResponse{
  module:string;filters:Record<string,unknown>;series:TrendPoint[];
  analysis:{
    data_points:number;trend:'steigend'|'fallend'|'stabil'|'unzureichend';
    slope:number;intercept:number;r_squared:number|null;
    forecast:{label:string;value:number;lower:number;upper:number}[];
    message:string;
  };
}
export interface BenchmarkRow{
  key:string;label:string;value:number;share:number;average:number;median:number;
  rank:number;delta_percent:number|null;drilldown:string;
}
export interface BenchmarkResponse{
  module:string;dimension:'site'|'customer';filters:Record<string,unknown>;rows:BenchmarkRow[];
  summary:{total:number;groups:number;average:number;median:number};
}

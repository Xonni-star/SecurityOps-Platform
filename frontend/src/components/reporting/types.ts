export type ReportingModule={
  key:string;slug:string;title:string;description:string;source:string;filters:string[];time_field?:string;
};
export type OverviewModule=ReportingModule&{total:number};
export type View='zeitraum'|'stichtag';
export type Flag='defekt'|'ohne_halter'|'vermisst'|'ungeklaert';
export type FilterResponse={
  from:string;to:string;view:View;as_of:string;tag:string|null;woche:string|null;
  kategorie:string|null;ohne_objekt:boolean;merkmal:Flag|null;
  site_id:string|null;customer_id:string|null;employee_id:string|null;
  q:string|null;status:string|null;status_zusatz:string|null;merkmal_zusatz:Flag|null;
  sort:FilterState['sort'];order:FilterState['order'];page:number;page_size:number;
};
export type Overview={
  generated_at:string;timezone:string;filters:FilterResponse;
  scope:'site'|'tenant';site_count?:number;modules:OverviewModule[];
};
export type FilterState={
  from:string;to:string;view:View;as_of:string;tag:string;woche:string;
  site_id:string;customer_id:string;employee_id:string;status:string;status_zusatz:string;
  q:string;kategorie:string;merkmal:string;merkmal_zusatz:string;ohne_objekt:boolean;
  sort:'occurred_at'|'label'|'status';order:'asc'|'desc';page:number;page_size:number;
};
export type ReportingRow={
  id:string;label:string;status:string;occurred_at:string;
  site_id:string|null;customer_id:string|null;employee_id:string|null;
  site_name:string|null;customer_name:string|null;employee_name:string|null;
  details:Record<string,unknown>;metric:number|string|null;metric_label:string|null;total?:number;
};
export type ModuleDetail={
  module:ReportingModule;filters:FilterResponse;total:number;page:number;page_size:number;page_count:number;rows:ReportingRow[];
};
export type Option={id:string;name:string};
export type DashboardKpi={
  id:string;label:string;definition:string;unit:string|null;
  calculation:string;reference:string;data_scope:string;permission_note:string;
  basis:View;soon_days:number|null;
  value:number;previous_value:number;delta:number;delta_percent:number|null;
  trend:'up'|'down'|'flat';bewertung:'verbesserung'|'verschlechterung'|'unveraendert';
  module:string;module_key:string;module_title:string;drilldown:string;drilldown_hinweis:string|null;
};
export type Dashboard={
  generated_at:string;timezone:string;filters:FilterResponse;
  comparison:FilterResponse&{label:string};stichtag_comparison?:FilterResponse&{label:string};
  config:{soon_days:number;timezone:string};scope:'site'|'tenant';site_count?:number;kpis:DashboardKpi[];
};
export type ChartDatum={label:string;value:number;drilldown_filter?:Record<string,unknown>};
export type Chart={id:string;title:string;definition:string;data:ChartDatum[]};
export type Analytics={module:ReportingModule;filters:FilterResponse;time_field:string;soon_days?:number;charts:Chart[]};
export type ExportFormat='csv'|'pdf'|'xlsx';

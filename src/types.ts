import { DataSourceJsonData } from '@grafana/data';
import { DataQuery } from '@grafana/schema';

export interface RelayLogQuery extends DataQuery {
  profile?: string;
  source?: string;
  search?: string;
  requestId?: string;
  limit?: number;
}

export const DEFAULT_QUERY: Partial<RelayLogQuery> = {
  limit: 500,
};

export interface CatalogSource {
  id: string;
  label: string;
}

export interface CatalogProfile {
  id: string;
  label: string;
  environment: string;
  service: string;
  sources: CatalogSource[];
}

export interface CatalogResponse {
  profiles: CatalogProfile[];
}

export interface RelayLogEntry {
  timestamp: number;
  body: string;
  severity: string;
  id: string;
  requestId: string;
  labels: Record<string, string>;
}

export interface RelayQueryResponse {
  logs: RelayLogEntry[];
  stats: {
    returned: number;
    limit: number;
    truncated: boolean;
    durationMs: number;
  };
}

export interface RelayLogsDataSourceOptions extends DataSourceJsonData {}

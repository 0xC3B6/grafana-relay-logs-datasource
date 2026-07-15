import { DataSourceJsonData } from '@grafana/data';
import { DataQuery } from '@grafana/schema';

export interface RelayLogQuery extends DataQuery {
  profile?: string;
  project?: string;
  service?: string;
  environment?: string;
  runtime?: string;
  source?: string;
  instance?: string;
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
  project: string;
  projectLabel: string;
  environment: string;
  service: string;
  runtime: string;
  runtimeLabel: string;
  instanceLabel: string;
  instanceDiscovery?: {
    type: 'cnap';
    label: string;
  };
  sources: CatalogSource[];
}

export interface CatalogInstance {
  id: string;
  label: string;
  status: 'Running';
}

export interface InstancesResponse {
  instances: CatalogInstance[];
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
    instance?: string;
    targets?: number;
    succeeded?: number;
    failed?: number;
  };
  warnings?: Array<{
    profile: string;
    source: string;
    instance: string;
    code: string;
  }>;
}

export interface RelayLogsDataSourceOptions extends DataSourceJsonData {}

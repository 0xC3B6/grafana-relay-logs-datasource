import { getBackendSrv, isFetchError } from '@grafana/runtime';
import {
  CoreApp,
  DataFrameType,
  DataQueryRequest,
  DataQueryResponse,
  DataSourceApi,
  DataSourceInstanceSettings,
  createDataFrame,
  FieldType,
} from '@grafana/data';

import {
  CatalogResponse,
  DEFAULT_QUERY,
  InstancesResponse,
  RelayLogQuery,
  RelayLogsDataSourceOptions,
  RelayQueryResponse,
} from './types';
import { lastValueFrom } from 'rxjs';

export class DataSource extends DataSourceApi<RelayLogQuery, RelayLogsDataSourceOptions> {
  baseUrl: string;

  constructor(instanceSettings: DataSourceInstanceSettings<RelayLogsDataSourceOptions>) {
    super(instanceSettings);
    this.baseUrl = instanceSettings.url!;
  }

  getDefaultQuery(_: CoreApp): Partial<RelayLogQuery> {
    return DEFAULT_QUERY;
  }

  filterQuery(query: RelayLogQuery): boolean {
    return Boolean((query.profile || query.project) && query.source);
  }

  async query(options: DataQueryRequest<RelayLogQuery>): Promise<DataQueryResponse> {
    if (!options.range) {
      return { data: [] };
    }

    const data = await Promise.all(
      options.targets
        .filter((target) => this.filterQuery(target))
        .map(async (target) => {
          const aggregate = this.isAggregateQuery(target);
          const response = await this.request<RelayQueryResponse>(aggregate ? '/aggregate' : '/query', {
            method: 'POST',
            data: {
              profile: target.profile,
              project: target.project,
              service: target.service,
              environment: target.environment,
              runtime: target.runtime,
              source: target.source,
              instance: target.instance,
              search: target.search?.trim() || '',
              requestId: target.requestId?.trim() || '',
              limit: target.limit || DEFAULT_QUERY.limit,
              from: options.range!.from.valueOf(),
              to: options.range!.to.valueOf(),
            },
          });
          const logs = response.data.logs;
          const searchWords = [target.search, target.requestId].filter(Boolean);
          return createDataFrame({
            refId: target.refId,
            fields: [
              { name: 'timestamp', values: logs.map((entry) => entry.timestamp), type: FieldType.time },
              { name: 'body', values: logs.map((entry) => entry.body), type: FieldType.string },
              { name: 'severity', values: logs.map((entry) => entry.severity), type: FieldType.string },
              { name: 'id', values: logs.map((entry) => entry.id), type: FieldType.string },
              { name: 'requestId', values: logs.map((entry) => entry.requestId), type: FieldType.string },
              { name: 'labels', values: logs.map((entry) => entry.labels), type: FieldType.other },
            ],
            meta: {
              type: DataFrameType.LogLines,
              preferredVisualisationType: 'logs',
              custom: {
                limit: response.data.stats.limit,
                searchWords,
                aggregate: aggregate
                  ? {
                      targets: response.data.stats.targets,
                      succeeded: response.data.stats.succeeded,
                      failed: response.data.stats.failed,
                      warnings: response.data.warnings || [],
                    }
                  : undefined,
              },
            },
          });
        })
    );

    return { data };
  }

  isAggregateQuery(target: RelayLogQuery): boolean {
    return Boolean(
      !target.profile ||
        target.source === '*' ||
        target.instance === '*' ||
        [target.service, target.environment, target.runtime].includes('*')
    );
  }

  async request<T>(url: string, options: { method?: string; data?: unknown } = {}) {
    const response = getBackendSrv().fetch<T>({
      url: `${this.baseUrl}${url}`,
      method: options.method,
      data: options.data,
    });
    return lastValueFrom(response);
  }

  async getCatalog(): Promise<CatalogResponse> {
    const response = await this.request<CatalogResponse>('/catalog');
    return response.data;
  }

  async getInstances(profile: string): Promise<InstancesResponse> {
    const response = await this.request<InstancesResponse>(`/instances?profile=${encodeURIComponent(profile)}`);
    return response.data;
  }

  /**
   * Checks whether we can connect to the API.
   */
  async testDatasource() {
    const defaultErrorMessage = 'Cannot connect to API';

    try {
      const response = await this.request<{ status: string }>('/health');
      if (response.status === 200) {
        return {
          status: 'success',
          message: 'Relay Logs gateway is reachable',
        };
      } else {
        return {
          status: 'error',
          message: response.statusText ? response.statusText : defaultErrorMessage,
        };
      }
    } catch (err) {
      let message = '';
      if (typeof err === 'string') {
        message = err;
      } else if (isFetchError(err)) {
        message = 'Fetch error: ' + (err.statusText ? err.statusText : defaultErrorMessage);
        if (err.data && err.data.error && err.data.error.code) {
          message += ': ' + err.data.error.code + '. ' + err.data.error.message;
        }
      }
      return {
        status: 'error',
        message,
      };
    }
  }
}

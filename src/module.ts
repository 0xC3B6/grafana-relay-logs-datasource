import { DataSourcePlugin } from '@grafana/data';
import { DataSource } from './datasource';
import { ConfigEditor } from './components/ConfigEditor';
import { QueryEditor } from './components/QueryEditor';
import { RelayLogQuery, RelayLogsDataSourceOptions } from './types';

export const plugin = new DataSourcePlugin<DataSource, RelayLogQuery, RelayLogsDataSourceOptions>(DataSource)
  .setConfigEditor(ConfigEditor)
  .setQueryEditor(QueryEditor);

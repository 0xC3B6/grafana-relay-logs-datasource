import React from 'react';
import { DataSourcePluginOptionsEditorProps } from '@grafana/data';
import {
  AdvancedHttpSettings,
  Auth,
  ConfigSection,
  ConnectionSettings,
  convertLegacyAuthProps,
} from '@grafana/plugin-ui';
import { RelayLogsDataSourceOptions } from '../types';

type Props = DataSourcePluginOptionsEditorProps<RelayLogsDataSourceOptions>;

export function ConfigEditor({ onOptionsChange, options }: Props) {
  return (
    <>
      <ConnectionSettings config={options} onChange={onOptionsChange} />
      <Auth {...convertLegacyAuthProps({ config: options, onChange: onOptionsChange })} />
      <ConfigSection title="Advanced settings" isCollapsible>
        <AdvancedHttpSettings config={options} onChange={onOptionsChange} />
      </ConfigSection>
    </>
  );
}

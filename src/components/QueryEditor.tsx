import React, { ChangeEvent, useEffect, useMemo, useState } from 'react';
import { Alert, Combobox, InlineField, Input, Spinner, Stack } from '@grafana/ui';
import { QueryEditorProps } from '@grafana/data';
import { DataSource } from '../datasource';
import { CatalogInstance, CatalogProfile, RelayLogQuery, RelayLogsDataSourceOptions } from '../types';

type Props = QueryEditorProps<DataSource, RelayLogQuery, RelayLogsDataSourceOptions>;

export function QueryEditor({ datasource, query, onChange, onRunQuery }: Props) {
  const [profiles, setProfiles] = useState<CatalogProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [instanceState, setInstanceState] = useState<{
    profileId?: string;
    instances: CatalogInstance[];
    error: string;
  }>({ instances: [], error: '' });

  useEffect(() => {
    let active = true;
    datasource
      .getCatalog()
      .then((catalog) => {
        if (!active) {
          return;
        }
        setProfiles(catalog.profiles);
        setError('');
      })
      .catch(() => {
        if (active) {
          setError('Could not load the local Relay Logs catalog. Check the gateway and data source URL.');
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [datasource]);

  const selectedProfile = useMemo(
    () => profiles.find((profile) => profile.id === query.profile),
    [profiles, query.profile]
  );
  const discoveryProfileId = selectedProfile?.instanceDiscovery ? selectedProfile.id : undefined;

  useEffect(() => {
    let active = true;
    if (!discoveryProfileId) {
      return () => {
        active = false;
      };
    }
    datasource
      .getInstances(discoveryProfileId)
      .then((response) => {
        if (active) {
          setInstanceState({ profileId: discoveryProfileId, instances: response.instances, error: '' });
        }
      })
      .catch(() => {
        if (active) {
          setInstanceState({
            profileId: discoveryProfileId,
            instances: [],
            error: 'Could not discover Running CNAP Pods for the selected target.',
          });
        }
      });
    return () => {
      active = false;
    };
  }, [datasource, discoveryProfileId]);
  const instances = instanceState.profileId === discoveryProfileId ? instanceState.instances : [];
  const instancesError = instanceState.profileId === discoveryProfileId ? instanceState.error : '';
  const instancesLoading = Boolean(discoveryProfileId && instanceState.profileId !== discoveryProfileId);

  const profileOptions = profiles.map((profile) => ({
    label: `${profile.environment} / ${profile.service} / ${profile.label}`,
    value: profile.id,
  }));
  const sourceOptions = (selectedProfile?.sources || []).map((source) => ({
    label: source.label,
    value: source.id,
  }));
  const instanceOptions = instances.map((instance) => ({ label: instance.label, value: instance.id }));
  const effectiveInstance = instances.some((instance) => instance.id === query.instance)
    ? query.instance
    : instances[0]?.id;

  const updateAndRun = (next: RelayLogQuery) => {
    onChange(next);
    onRunQuery();
  };

  const onTextChange = (field: 'search' | 'requestId') => (event: ChangeEvent<HTMLInputElement>) => {
    onChange({ ...query, [field]: event.target.value });
  };

  const onLimitChange = (event: ChangeEvent<HTMLInputElement>) => {
    const limit = Number(event.target.value);
    onChange({ ...query, limit: Number.isFinite(limit) ? limit : 500 });
  };

  return (
    <>
      {loading && <Spinner />}
      {error && (
        <Alert title="Relay Logs catalog unavailable" severity="error">
          {error}
        </Alert>
      )}
      {instancesError && (
        <Alert title="CNAP Pod discovery failed" severity="error">
          {instancesError}
        </Alert>
      )}
      <Stack gap={1} wrap="wrap">
        <InlineField label="Environment / service" labelWidth={20} grow>
          <Combobox
            id="query-editor-profile"
            options={profileOptions}
            value={query.profile}
            placeholder="Select a configured target"
            onChange={(option) =>
              updateAndRun({ ...query, profile: option.value, source: undefined, instance: undefined })
            }
          />
        </InlineField>
        {selectedProfile?.instanceDiscovery && (
          <InlineField label={selectedProfile.instanceDiscovery.label} labelWidth={12} grow>
            <Combobox
              id="query-editor-instance"
              options={instanceOptions}
              value={effectiveInstance}
              disabled={instancesLoading || instances.length === 0}
              placeholder={instancesLoading ? 'Discovering Running Pods…' : 'No Running Pods discovered'}
              onChange={(option) => updateAndRun({ ...query, instance: option.value })}
            />
          </InlineField>
        )}
        <InlineField label="Log" labelWidth={8} grow>
          <Combobox
            id="query-editor-source"
            options={sourceOptions}
            value={query.source}
            disabled={!selectedProfile}
            placeholder="Select a log source"
            onChange={(option) => updateAndRun({ ...query, source: option.value })}
          />
        </InlineField>
      </Stack>
      <Stack gap={1} wrap="wrap">
        <InlineField label="Contains" labelWidth={12} grow>
          <Input
            id="query-editor-search"
            onChange={onTextChange('search')}
            onBlur={onRunQuery}
            value={query.search || ''}
            placeholder="Plain text, for example ADAS_WAF_HEALTH_CALLBACK_OK"
          />
        </InlineField>
        <InlineField label="Request ID" labelWidth={12} grow>
          <Input
            id="query-editor-request-id"
            onChange={onTextChange('requestId')}
            onBlur={onRunQuery}
            value={query.requestId || ''}
            placeholder="Exact request ID substring"
          />
        </InlineField>
        <InlineField label="Limit" labelWidth={8}>
          <Input
            id="query-editor-limit"
            onChange={onLimitChange}
            onBlur={onRunQuery}
            value={query.limit || 500}
            width={10}
            type="number"
            min={1}
            max={2000}
          />
        </InlineField>
      </Stack>
    </>
  );
}

import React, { ChangeEvent, useEffect, useMemo, useState } from 'react';
import { Alert, Combobox, InlineField, Input, Spinner, Stack } from '@grafana/ui';
import { QueryEditorProps } from '@grafana/data';
import { DataSource } from '../datasource';
import { CatalogInstance, CatalogProfile, RelayLogQuery, RelayLogsDataSourceOptions } from '../types';

type Props = QueryEditorProps<DataSource, RelayLogQuery, RelayLogsDataSourceOptions>;

const ALL = '*';

function uniqueOptions(profiles: CatalogProfile[], value: (profile: CatalogProfile) => string, label = value) {
  const options = new Map<string, string>();
  for (const profile of profiles) {
    options.set(value(profile), label(profile));
  }
  return [...options].map(([optionValue, optionLabel]) => ({ value: optionValue, label: optionLabel }));
}

function withAll(options: Array<{ value: string; label: string }>, label: string) {
  return [{ value: ALL, label }, ...options];
}

function matchesScope(selected: string | undefined, actual: string) {
  return !selected || selected === ALL || selected === actual;
}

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
  const scopedQuery = Boolean(query.project);
  const project = query.project || selectedProfile?.project;
  const service = scopedQuery ? query.service || ALL : selectedProfile?.service;
  const environment = scopedQuery ? query.environment || ALL : selectedProfile?.environment;
  const runtime = scopedQuery ? query.runtime || ALL : selectedProfile?.runtime;
  const projectProfiles = profiles.filter((profile) => profile.project === project);
  const serviceProfiles = projectProfiles.filter((profile) => matchesScope(service, profile.service));
  const environmentProfiles = serviceProfiles.filter((profile) => matchesScope(environment, profile.environment));
  const scopeProfiles = environmentProfiles.filter((profile) => matchesScope(runtime, profile.runtime));
  const discoveryProfiles = scopeProfiles.filter((profile) => profile.instanceDiscovery);
  const discoveryProfile =
    scopeProfiles.length === 1 && discoveryProfiles.length === 1 ? discoveryProfiles[0] : undefined;
  const discoveryProfileId = discoveryProfile?.id;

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

  const projectOptions = uniqueOptions(
    profiles,
    (profile) => profile.project,
    (profile) => profile.projectLabel
  );
  const serviceOptions = withAll(
    uniqueOptions(projectProfiles, (profile) => profile.service),
    'All services'
  );
  const environmentOptions = withAll(
    uniqueOptions(serviceProfiles, (profile) => profile.environment),
    'All environments'
  );
  const runtimeOptions = withAll(
    uniqueOptions(
      environmentProfiles,
      (profile) => profile.runtime,
      (profile) => profile.runtimeLabel
    ),
    'All runtimes'
  );
  const physicalProfiles = scopeProfiles.filter((profile) => !profile.instanceDiscovery);
  const hostOptions = withAll(
    physicalProfiles.map((profile) => ({ label: profile.instanceLabel, value: profile.id })),
    'All hosts'
  );
  const instanceOptions = withAll(
    instances.map((instance) => ({ label: instance.label, value: instance.id })),
    'All Running Pods'
  );
  const sourceMap = new Map<string, string>();
  scopeProfiles.forEach((profile) => profile.sources.forEach((source) => sourceMap.set(source.id, source.label)));
  const sourceOptions = withAll(
    [...sourceMap].map(([value, label]) => ({ value, label })),
    'All logs'
  );
  const effectiveInstance = scopedQuery
    ? query.instance || ALL
    : instances.some((instance) => instance.id === query.instance)
      ? query.instance
      : instances[0]?.id;

  const selectExactProfile = (profile: CatalogProfile, instance?: string) => {
    onChange({
      ...query,
      profile: profile.id,
      project: profile.project,
      service: profile.service,
      environment: profile.environment,
      runtime: profile.runtime,
      instance,
    });
  };

  const onTextChange = (field: 'search' | 'requestId') => (event: ChangeEvent<HTMLInputElement>) => {
    onChange({ ...query, [field]: event.target.value });
  };

  const onLimitChange = (event: ChangeEvent<HTMLInputElement>) => {
    const limit = Number(event.target.value);
    onChange({ ...query, limit: Number.isFinite(limit) ? limit : 500 });
  };

  const instanceField = () => {
    if (!runtime) {
      return null;
    }
    if (runtime === 'physical') {
      return (
        <InlineField label="Host" labelWidth={12} grow>
          <Combobox
            id="query-editor-host"
            options={hostOptions}
            value={
              query.profile && physicalProfiles.some((profile) => profile.id === query.profile) ? query.profile : ALL
            }
            disabled={physicalProfiles.length === 0}
            placeholder="No physical hosts configured"
            onChange={(option) => {
              if (option.value === ALL) {
                onChange({ ...query, profile: undefined, instance: ALL });
                return;
              }
              const profile = physicalProfiles.find((item) => item.id === option.value);
              if (profile) {
                selectExactProfile(profile);
              }
            }}
          />
        </InlineField>
      );
    }
    if (runtime === 'cnap') {
      return (
        <InlineField label="CNAP Pod" labelWidth={12} grow>
          <Combobox
            id="query-editor-instance"
            options={discoveryProfile ? instanceOptions : [{ value: ALL, label: 'All Running Pods' }]}
            value={effectiveInstance || ALL}
            disabled={instancesLoading}
            placeholder={instancesLoading ? 'Discovering Running Pods…' : 'All Running Pods'}
            onChange={(option) => {
              if (option.value === ALL || !discoveryProfile) {
                onChange({ ...query, profile: undefined, instance: ALL });
                return;
              }
              selectExactProfile(discoveryProfile, option.value);
            }}
          />
        </InlineField>
      );
    }
    return (
      <InlineField label="Host / Pod" labelWidth={12} grow>
        <Combobox
          id="query-editor-instance-all"
          options={[{ value: ALL, label: 'All hosts and Pods' }]}
          value={ALL}
          onChange={() => onChange({ ...query, profile: undefined, instance: ALL })}
        />
      </InlineField>
    );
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
        <InlineField label="Project" labelWidth={10} grow>
          <Combobox
            id="query-editor-project"
            options={projectOptions}
            value={project}
            placeholder="Select a project"
            onChange={(option) =>
              onChange({
                ...query,
                project: option.value,
                service: ALL,
                environment: ALL,
                runtime: ALL,
                profile: undefined,
                instance: ALL,
                source: undefined,
              })
            }
          />
        </InlineField>
        <InlineField label="Service" labelWidth={10} grow>
          <Combobox
            id="query-editor-service"
            options={serviceOptions}
            value={service}
            disabled={!project}
            placeholder="Select a service"
            onChange={(option) =>
              onChange({
                ...query,
                project,
                service: option.value,
                environment: ALL,
                runtime: ALL,
                profile: undefined,
                instance: ALL,
                source: undefined,
              })
            }
          />
        </InlineField>
        <InlineField label="Environment" labelWidth={12} grow>
          <Combobox
            id="query-editor-environment"
            options={environmentOptions}
            value={environment}
            disabled={!project || !service}
            placeholder="Select an environment"
            onChange={(option) =>
              onChange({
                ...query,
                project,
                service,
                environment: option.value,
                runtime: ALL,
                profile: undefined,
                instance: ALL,
                source: undefined,
              })
            }
          />
        </InlineField>
      </Stack>
      <Stack gap={1} wrap="wrap">
        <InlineField label="Runtime" labelWidth={10} grow>
          <Combobox
            id="query-editor-runtime"
            options={runtimeOptions}
            value={runtime}
            disabled={!project || !service || !environment}
            placeholder="Select a runtime"
            onChange={(option) =>
              onChange({
                ...query,
                project,
                service,
                environment,
                runtime: option.value,
                profile: undefined,
                instance: ALL,
                source: undefined,
              })
            }
          />
        </InlineField>
        {instanceField()}
        <InlineField label="Log" labelWidth={8} grow>
          <Combobox
            id="query-editor-source"
            options={sourceOptions}
            value={query.source}
            disabled={!project || scopeProfiles.length === 0}
            placeholder="Select a log source"
            onChange={(option) => {
              onChange({ ...query, source: option.value });
              onRunQuery();
            }}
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
            max={1000}
          />
        </InlineField>
      </Stack>
    </>
  );
}

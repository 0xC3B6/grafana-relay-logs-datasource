import { test, expect } from '@grafana/plugin-e2e';

const catalog = {
  profiles: [
    {
      id: 'adas-sandbox',
      label: 'ADAS sandbox',
      project: 'adas',
      projectLabel: 'ADAS',
      environment: 'sandbox',
      service: 'php-meta',
      runtime: 'cnap',
      runtimeLabel: 'CNAP',
      instanceLabel: 'ADAS sandbox CNAP',
      instanceDiscovery: { type: 'cnap', label: 'CNAP Pod' },
      sources: [{ id: 'php-meta', label: 'PHP meta logs' }],
    },
  ],
};

test('smoke: should render query editor', async ({ panelEditPage, readProvisionedDataSource, page }) => {
  await page.route('**/api/datasources/proxy/**/catalog', async (route) =>
    route.fulfill({ status: 200, json: catalog })
  );
  await page.route('**/api/datasources/proxy/**/instances*', async (route) =>
    route.fulfill({ status: 200, json: { instances: [{ id: 'php-meta-a', label: 'php-meta-a', status: 'Running' }] } })
  );
  const ds = await readProvisionedDataSource({ fileName: 'datasources.yml' });
  await panelEditPage.datasource.set(ds.name);
  const row = panelEditPage.getQueryEditorRow('A');
  await expect(row.getByRole('combobox', { name: 'Project' })).toBeVisible();
  await expect(row.getByRole('combobox', { name: 'Service' })).toBeVisible();
  await expect(row.getByRole('combobox', { name: 'Environment' })).toBeVisible();
  await expect(row.getByRole('combobox', { name: 'Runtime' })).toBeVisible();
  await expect(row.getByRole('textbox', { name: 'Contains' })).toBeVisible();
  await expect(row.getByRole('textbox', { name: 'Request ID' })).toBeVisible();
});

test('data query should return a log frame', async ({ panelEditPage, readProvisionedDataSource, page }) => {
  await page.route('**/api/datasources/proxy/**/catalog', async (route) =>
    route.fulfill({ status: 200, json: catalog })
  );
  await page.route('**/api/datasources/proxy/**/instances*', async (route) =>
    route.fulfill({ status: 200, json: { instances: [{ id: 'php-meta-a', label: 'php-meta-a', status: 'Running' }] } })
  );
  let queryRequests = 0;
  await page.route('**/api/datasources/proxy/**/query', async (route) => {
    queryRequests += 1;
    await route.fulfill({
      status: 200,
      json: {
        logs: [
          {
            timestamp: Date.UTC(2026, 6, 14, 12, 3, 43),
            body: 'INFO | SERVICE | request-example | 2026-07-14 20:03:43 | CALLBACK_OK',
            severity: 'info',
            id: 'log-1',
            requestId: 'request-example',
            labels: {
              project: 'adas',
              environment: 'sandbox',
              service: 'php-meta',
              runtime: 'cnap',
              source: 'php-meta',
              file: 'meta-server.log',
            },
          },
        ],
        stats: { returned: 1, limit: 500, truncated: false, durationMs: 10 },
      },
    });
  });
  const ds = await readProvisionedDataSource({ fileName: 'datasources.yml' });
  await panelEditPage.datasource.set(ds.name);
  const row = panelEditPage.getQueryEditorRow('A');
  const project = row.getByRole('combobox', { name: 'Project' });
  await expect(project).toBeEnabled();
  await project.fill('ADAS');
  await project.press('ArrowDown');
  await project.press('Enter');
  const service = row.getByRole('combobox', { name: 'Service' });
  await expect(service).toHaveValue('All services');
  await service.fill('php-meta');
  await service.press('ArrowDown');
  await service.press('Enter');
  const environment = row.getByRole('combobox', { name: 'Environment' });
  await expect(environment).toHaveValue('All environments');
  await environment.fill('sandbox');
  await environment.press('ArrowDown');
  await environment.press('Enter');
  const runtime = row.getByRole('combobox', { name: 'Runtime' });
  await expect(runtime).toHaveValue('All runtimes');
  await runtime.fill('CNAP');
  await runtime.press('ArrowDown');
  await runtime.press('Enter');
  const pod = row.getByRole('combobox', { name: 'CNAP Pod' });
  await expect(pod).toBeEnabled();
  await expect(pod).toHaveValue('All Running Pods');
  await pod.fill('php-meta-a');
  await pod.press('ArrowDown');
  await pod.press('Enter');
  await expect.poll(() => queryRequests).toBe(0);
  const source = row.getByRole('combobox', { name: 'Log' });
  await source.fill('PHP meta');
  await source.press('ArrowDown');
  await source.press('Enter');
  await expect.poll(() => queryRequests).toBe(1);
  await expect(page.getByText(/CALLBACK_OK/).first()).toBeVisible();
  await expect(page.getByText(/request-example/).first()).toBeVisible();
});

test('structured gateway errors render as text without crashing React', async ({
  panelEditPage,
  readProvisionedDataSource,
  page,
}) => {
  await page.route('**/api/datasources/proxy/**/catalog', async (route) =>
    route.fulfill({ status: 200, json: catalog })
  );
  let aggregateRequests = 0;
  await page.route('**/api/datasources/proxy/**/aggregate', async (route) => {
    aggregateRequests += 1;
    await route.fulfill({
      status: 502,
      json: { error: { code: 'aggregate_failed', message: 'All targets in the aggregate query failed' } },
    });
  });
  const ds = await readProvisionedDataSource({ fileName: 'datasources.yml' });
  await panelEditPage.datasource.set(ds.name);
  const row = panelEditPage.getQueryEditorRow('A');
  const project = row.getByRole('combobox', { name: 'Project' });
  await project.fill('ADAS');
  await project.press('ArrowDown');
  await project.press('Enter');
  await expect.poll(() => aggregateRequests).toBe(0);
  const source = row.getByRole('combobox', { name: 'Log' });
  await source.fill('PHP meta');
  await source.press('ArrowDown');
  await source.press('Enter');
  await expect.poll(() => aggregateRequests).toBe(1);
  await expect(page.getByText('An unexpected error happened')).toHaveCount(0);
  await expect(row.getByRole('combobox', { name: 'Project' })).toHaveValue('ADAS');
  await expect(row.getByRole('combobox', { name: 'Log' })).toHaveValue('PHP meta logs');
});

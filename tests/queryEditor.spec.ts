import { test, expect } from '@grafana/plugin-e2e';
import { Locator, Page } from '@playwright/test';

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

async function selectComboboxOption(page: Page, combobox: Locator, search: string, optionLabel: string) {
  await combobox.fill(search);
  const option = page.getByRole('option', { name: optionLabel, exact: true });
  await expect(option).toBeVisible();
  await option.click();
  await expect(combobox).toHaveValue(optionLabel);
}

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

test('scope selection should issue one final aggregate request', async ({
  panelEditPage,
  readProvisionedDataSource,
  page,
}) => {
  await page.route('**/api/datasources/proxy/**/catalog', async (route) =>
    route.fulfill({ status: 200, json: catalog })
  );
  let queryRequests = 0;
  let queryBody: Record<string, unknown> | undefined;
  await page.route('**/api/datasources/proxy/**/aggregate', async (route) => {
    queryRequests += 1;
    queryBody = route.request().postDataJSON();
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
  await selectComboboxOption(page, project, 'ADAS', 'ADAS');
  await expect.poll(() => queryRequests).toBe(0);
  const source = row.getByRole('combobox', { name: 'Log' });
  await selectComboboxOption(page, source, 'PHP meta', 'PHP meta logs');
  await expect.poll(() => queryRequests).toBe(1);
  expect(queryBody).toMatchObject({
    project: 'adas',
    service: '*',
    environment: '*',
    runtime: '*',
    instance: '*',
    source: 'php-meta',
  });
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
  await selectComboboxOption(page, project, 'ADAS', 'ADAS');
  await expect.poll(() => aggregateRequests).toBe(0);
  const source = row.getByRole('combobox', { name: 'Log' });
  await selectComboboxOption(page, source, 'PHP meta', 'PHP meta logs');
  await expect.poll(() => aggregateRequests).toBe(1);
  await expect(page.getByText('An unexpected error happened')).toHaveCount(0);
  await expect(row.getByRole('combobox', { name: 'Project' })).toHaveValue('ADAS');
  await expect(row.getByRole('combobox', { name: 'Log' })).toHaveValue('PHP meta logs');
});

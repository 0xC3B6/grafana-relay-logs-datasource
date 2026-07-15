import { test, expect } from '@grafana/plugin-e2e';

const catalog = {
  profiles: [
    {
      id: 'adas-sandbox',
      label: 'ADAS sandbox',
      environment: 'sandbox',
      service: 'adas',
      instanceDiscovery: { type: 'cnap', label: 'CNAP Pod' },
      sources: [{ id: 'php-meta', label: 'PHP meta logs' }],
    },
  ],
};

test('smoke: should render query editor', async ({ panelEditPage, readProvisionedDataSource, page }) => {
  await page.route('**/api/datasources/proxy/**/catalog', async (route) => route.fulfill({ status: 200, json: catalog }));
  await page.route('**/api/datasources/proxy/**/instances*', async (route) =>
    route.fulfill({ status: 200, json: { instances: [{ id: 'php-meta-a', label: 'php-meta-a', status: 'Running' }] } })
  );
  const ds = await readProvisionedDataSource({ fileName: 'datasources.yml' });
  await panelEditPage.datasource.set(ds.name);
  const row = panelEditPage.getQueryEditorRow('A');
  await expect(row.getByRole('combobox', { name: 'Environment / service' })).toBeVisible();
  await expect(row.getByRole('textbox', { name: 'Contains' })).toBeVisible();
  await expect(row.getByRole('textbox', { name: 'Request ID' })).toBeVisible();
});

test('data query should return a log frame', async ({ panelEditPage, readProvisionedDataSource, page }) => {
  await page.route('**/api/datasources/proxy/**/catalog', async (route) => route.fulfill({ status: 200, json: catalog }));
  await page.route('**/api/datasources/proxy/**/instances*', async (route) =>
    route.fulfill({ status: 200, json: { instances: [{ id: 'php-meta-a', label: 'php-meta-a', status: 'Running' }] } })
  );
  await page.route('**/api/datasources/proxy/**/query', async (route) =>
    route.fulfill({
      status: 200,
      json: {
        logs: [
          {
            timestamp: Date.UTC(2026, 6, 14, 12, 3, 43),
            body: 'INFO | SERVICE | request-example | 2026-07-14 20:03:43 | CALLBACK_OK',
            severity: 'info',
            id: 'log-1',
            requestId: 'request-example',
            labels: { environment: 'sandbox', service: 'adas', source: 'php-meta', file: 'meta-server.log' },
          },
        ],
        stats: { returned: 1, limit: 500, truncated: false, durationMs: 10 },
      },
    })
  );
  const ds = await readProvisionedDataSource({ fileName: 'datasources.yml' });
  await panelEditPage.datasource.set(ds.name);
  const row = panelEditPage.getQueryEditorRow('A');
  const profile = row.getByRole('combobox', { name: 'Environment / service' });
  await expect(profile).toBeEnabled();
  await profile.fill('sandbox');
  await profile.press('ArrowDown');
  await profile.press('Enter');
  const pod = row.getByRole('combobox', { name: 'CNAP Pod' });
  await expect(pod).toBeEnabled();
  await pod.fill('php-meta-a');
  await pod.press('ArrowDown');
  await pod.press('Enter');
  const source = row.getByRole('combobox', { name: 'Log' });
  await source.fill('PHP meta');
  await source.press('ArrowDown');
  await source.press('Enter');
  await expect(page.getByText(/CALLBACK_OK/).first()).toBeVisible();
  await expect(page.getByText(/request-example/).first()).toBeVisible();
});

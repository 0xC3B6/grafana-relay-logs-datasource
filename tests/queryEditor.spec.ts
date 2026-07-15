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

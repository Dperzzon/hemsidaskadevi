import { test, expect } from '@playwright/test';
import http from 'node:http';
import { createAdminRequestListener } from '../../server/admin/index.js';
import { createAuth } from '../../server/admin/auth.js';
import { createDemoRepository } from '../../server/admin/repository/demo.js';
import { PDFParse } from 'pdf-parse';

let server;
let baseUrl;

test.beforeAll(async () => {
  const auth = createAuth({ demo: true });
  const repository = createDemoRepository();
  const listener = createAdminRequestListener({
    auth,
    repository,
    demo: true,
    writesEnabled: true,
    requireAirbnbCheck: false,
    outboxEnabled: false,
    standaloneQuotesEnabled: true
  });
  server = http.createServer(listener);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.afterAll(async () => {
  if (!server) return;
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

async function openNewQuote(page) {
  await page.goto(`${baseUrl}/admin/quotes/new`, { waitUntil: 'load' });
  await page.fill('input[name="customerName"]', 'UI Testkund');
  await page.fill('input[name="email"]', 'ui-test@example.se');
  await page.check('input[name="useStandardPricing"]');
}

test('lakantillval: checkbox, antalsfält och live-prisöversikt synkas och sparad offert samt PDF stämmer', async ({ page }) => {
  await openNewQuote(page);
  await page.fill('input[name="arrival"]', '2027-06-11');
  await page.fill('input[name="departure"]', '2027-06-12');
  await page.check('input[name="lakan"]');
  await page.fill('input[name="linenCount"]', '4');
  await page.selectOption('select[name="standardVat_lodging"]', '12');
  await page.selectOption('select[name="standardVat_lakan"]', '25');

  const overview = page.locator('[data-quote-price-preview-result]');
  await expect(overview).toContainText(/4\s*×\s*200\s*kr/);
  await expect(overview).toContainText(/Lakan och handdukar/);
  await expect(overview).toContainText(/800\s*kr/);
  await expect(overview).not.toContainText(/0\s*×\s*200\s*kr/);
  await expect(overview).toContainText(/10\s*800\s*kr/);
  await expect(page.locator('input[name="nights"]')).toHaveValue('1');

  await page.locator('form[data-admin-form="quote"] button[type="submit"]').click();
  await page.waitForURL(/\/admin\/quotes\/OFF-\d{4}-\d{3}$/);
  const quoteNumber = page.url().split('/').pop();

  const detailResponse = await fetch(`${baseUrl}/api/admin/quotes/${quoteNumber}`);
  expect(detailResponse.ok).toBe(true);
  const detail = await detailResponse.json();
  const lakanRow = detail.computed.rows.find((row) => row.id === 'lakan');
  expect(lakanRow.quantity).toBe(4);
  expect(lakanRow.unitPrice).toBe(200);
  expect(lakanRow.amount).toBe(800);
  expect(detail.computed.totals.totalGross).toBe(10800);

  await expect(page.locator('body')).toContainText(/Lakan och handdukar/);
  await expect(page.locator('body')).toContainText(/800\s*kr/);
  await expect(page.locator('body')).toContainText(/10\s*800\s*kr/);

  const pdfResponse = await fetch(`${baseUrl}/api/admin/quotes/${quoteNumber}/pdf`);
  expect(pdfResponse.ok).toBe(true);
  const pdfBuffer = Buffer.from(await pdfResponse.arrayBuffer());
  const parser = new PDFParse({ data: pdfBuffer });
  const info = await parser.getText();
  await parser.destroy();
  const text = info.pages.map((entry) => entry.text).join('\n').replace(/\s+/g, ' ');
  expect(text).toMatch(/Lakan och handdukar/i);
  expect(text).toMatch(/800\s?kr/i);
  expect(text).toMatch(/10\s?800\s?kr/i);
});

test('datumfel: felaktig ordning ger ett enda felmeddelande, rättas live och räknar nätter korrekt', async ({ page }) => {
  await openNewQuote(page);
  await page.fill('input[name="arrival"]', '2027-06-11');
  await page.fill('input[name="departure"]', '2027-06-13');
  await expect(page.locator('input[name="nights"]')).toHaveValue('2');
  await expect(page.locator('input[name="arrival"]')).toHaveValue('2027-06-11');
  await expect(page.locator('input[name="departure"]')).toHaveValue('2027-06-13');
  await expect(page.locator('[data-form-error]')).toBeHidden();

  await page.fill('input[name="arrival"]', '2027-06-20');
  const error = page.locator('[data-form-error]');
  await expect(error).toBeVisible();
  await expect(error).toHaveText('Avresedatum måste vara efter ankomstdatum.');
  const errorText = await error.textContent();
  expect(errorText.match(/Avresedatum måste vara efter ankomstdatum/g)?.length).toBe(1);
  await expect(page.locator('input[name="nights"]')).toHaveValue('');

  await page.fill('input[name="departure"]', '2027-06-23');
  await expect(error).toBeHidden();
  await expect(error).toHaveText('');
  await expect(page.locator('input[name="nights"]')).toHaveValue('3');
  await expect(page.locator('[data-quote-price-preview-result]')).toContainText(/3 nätter/);

  await page.fill('input[name="arrival"]', '');
  await page.fill('input[name="departure"]', '');
  await expect(page.locator('input[name="nights"]')).toHaveValue('');
  await expect(page.locator('[data-quote-price-preview-result]')).toContainText(/Preliminär/);
});

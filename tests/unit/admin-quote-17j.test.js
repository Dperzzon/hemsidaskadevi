'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { PDFParse } = require('pdf-parse');
const { createDemoRepository } = require('../../server/admin/repository/demo');
const { createQuote, getQuoteDetail, buildQuotePdf } = require('../../server/admin/quotes/service');
const {
  computeQuote,
  normalizeQuoteInput,
  validateQuoteForSend,
  isDateKey,
  nightsBetween,
  formatQuoteAmount,
  QuoteError
} = require('../../server/admin/quotes/model');
const { buildPriceOverview, renderPriceOverviewHtml } = require('../../server/admin/quotes/overview');

const NOW = new Date('2026-12-21T09:00:00.000Z');
const PRINCIPAL = { name: 'Test Owner', email: 'owner@example.com', roles: ['Owner'] };

function baseBody(overrides = {}) {
  return {
    customer: { name: 'Testkund Testsson', company: 'Exempel AB', email: 'test@example.se', phone: '070-000 00 00' },
    category: 'LODGING',
    eventTitle: 'Testvistelse',
    quoteDate: '2026-12-21',
    validUntil: '2027-01-20',
    arrival: '2027-06-11',
    departure: '2027-06-13',
    property: 'MAIN_HOUSE',
    extraGuestRuleVersion: 3,
    guests: 0,
    overnightGuests: 0,
    useStandardPricing: true,
    addons: { lakan: true, linenCount: 4 },
    standardVat: {
      lodging: { rate: 12, included: true },
      lakan: { rate: 25, included: true }
    },
    manualLines: [],
    ...overrides
  };
}

test('länkat antal lakan används i prisberäkningen även när gästantal saknas', () => {
  const quoteData = normalizeQuoteInput(baseBody(), { now: NOW });
  const computed = computeQuote(quoteData);
  const lakan = computed.rows.find((row) => row.id === 'lakan');
  assert.ok(lakan);
  assert.equal(lakan.quantity, 4);
  assert.equal(lakan.unitPrice, 200);
  assert.equal(lakan.amount, 800);
  assert.equal(lakan.vatRate, 25);
  assert.equal(lakan.vatIncluded, true);
  assert.equal(lakan.netAmount, 640);
  assert.equal(lakan.vatAmount, 160);
  assert.equal(computed.totals.totalGross, 20800);
  assert.equal(computed.totals.totalVat, 2302.86);
});

test('valt lakanantal begränsas inte till ett lägre gästantal i offerten', () => {
  const computed = computeQuote(normalizeQuoteInput(baseBody({
    guests: 2,
    overnightGuests: 2,
    addons: { lakan: true, linenCount: 4 }
  }), { now: NOW }));
  const lakan = computed.rows.find((row) => row.id === 'lakan');
  assert.equal(lakan.quantity, 4);
  assert.equal(lakan.amount, 800);
});

test('livsöversikt, sparad offert och PDF visar samma lakanpris och totalsumma', async () => {
  const repo = createDemoRepository({ now: NOW });
  const created = await createQuote(repo, PRINCIPAL, baseBody(), {
    now: NOW,
    idempotencyKey: 'quote-17j-lakan'
  });
  const number = created.quote.quoteNumber;
  const detail = await getQuoteDetail(repo, number, { now: NOW, requireAirbnbCheck: false });
  const validation = validateQuoteForSend(detail.quote, detail.computed);
  const overview = buildPriceOverview(detail.quote, detail.computed, validation);
  const html = renderPriceOverviewHtml(overview);
  const lakanGroup = overview.groups.find((group) => group.lines.some((line) => line.id === 'lakan'));
  const line = lakanGroup.lines.find((item) => item.id === 'lakan');
  assert.equal(line.quantity, 4);
  assert.equal(line.unitPrice, 200);
  assert.equal(line.listAmount, 800);
  assert.equal(line.finalAmount, 800);
  assert.ok(html.includes(`4 × ${formatQuoteAmount(200)}`));
  assert.ok(html.includes(formatQuoteAmount(800)));
  assert.ok(html.includes(formatQuoteAmount(20800)));
  assert.equal(detail.computed.rows.find((row) => row.id === 'lakan').amount, 800);
  assert.equal(detail.computed.totals.totalGross, 20800);

  const pdf = await buildQuotePdf(repo, number, '', { now: NOW, requireAirbnbCheck: false });
  const parser = new PDFParse({ data: pdf.buffer });
  const info = await parser.getText();
  await parser.destroy();
  const text = info.pages.map((page) => page.text).join('\n').replace(/\s+/g, ' ');
  assert.match(text, /Lakan och handdukar/i);
  assert.match(text, /800\s?kr/i);
  assert.match(text, /20\s?800\s?kr/i);
  assert.equal(pdf.model.price.totals.totalGross, 20800);
});

test('datumformat YYYY-MM-DD valideras strikt och nätter räknas utan tidszonsförskjutning', () => {
  assert.equal(isDateKey('2027-06-11'), true);
  assert.equal(isDateKey(' 2027-06-11 '), true);
  assert.equal(isDateKey('2027-02-30'), false);
  assert.equal(isDateKey('2027-13-01'), false);
  assert.equal(isDateKey('11/06/2027'), false);
  assert.equal(isDateKey('2027-06-11T00:00:00Z'), false);
  assert.equal(nightsBetween('2027-06-11', '2027-06-13'), 2);
  assert.equal(nightsBetween('2027-03-27', '2027-03-29'), 2);
  assert.equal(nightsBetween('2027-06-13', '2027-06-11'), 0);
});

test('avresa måste vara senare än ankomst och felmeddelandet är entydigt', () => {
  assert.throws(
    () => normalizeQuoteInput(baseBody({ arrival: '2027-06-13', departure: '2027-06-13' }), { now: NOW }),
    (error) => error instanceof QuoteError &&
      error.code === 'INVALID_DATES' &&
      error.message === 'Avresedatum måste vara efter ankomstdatum.' &&
      error.fields.departure === error.message
  );

  const valid = normalizeQuoteInput(baseBody({
    arrival: ' 2027-06-11 ',
    departure: ' 2027-06-13 '
  }), { now: NOW });
  assert.equal(valid.arrival, '2027-06-11');
  assert.equal(valid.departure, '2027-06-13');
  assert.equal(valid.nights, 2);

  const invalidStored = { ...valid, arrival: '2027-06-13', departure: '2027-06-11' };
  const validation = validateQuoteForSend(invalidStored, computeQuote(invalidStored));
  assert.equal(validation.fields.departure, 'Avresedatum måste vara efter ankomstdatum.');
});

test('offert utan datum fungerar fortfarande och ger preliminär beräkning', () => {
  const quoteData = normalizeQuoteInput(baseBody({ arrival: '', departure: '' }), { now: NOW });
  assert.equal(quoteData.arrival, '');
  assert.equal(quoteData.departure, '');
  assert.equal(quoteData.nights, 0);
  const computed = computeQuote(quoteData);
  assert.equal(computed.preliminary, true);
  assert.equal(computeQuote(normalizeQuoteInput(baseBody({
    arrival: '2027-06-11',
    departure: ''
  }), { now: NOW })).preliminary, true);
});

test('ogiltigt kalenderdatum rensas och ger ingen felaktig nätterberäkning', () => {
  const quoteData = normalizeQuoteInput(baseBody({
    arrival: '2027-02-30',
    departure: '2027-03-02'
  }), { now: NOW });
  assert.equal(quoteData.arrival, '');
  assert.equal(quoteData.departure, '');
  assert.equal(quoteData.nights, 0);
});

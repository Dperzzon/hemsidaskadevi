'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { PDFParse } = require('pdf-parse');
const { quote: pricingQuote } = require('../../server/booking/pricing');
const { createDemoRepository } = require('../../server/admin/repository/demo');
const { createQuote, getQuoteDetail, buildQuotePdf } = require('../../server/admin/quotes/service');
const {
  computeQuote,
  normalizeQuoteInput,
  validateQuoteForSend,
  formatQuoteAmount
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
    departure: '2027-06-18',
    property: 'MAIN_HOUSE',
    extraGuestRuleVersion: 3,
    guests: 20,
    overnightGuests: 20,
    useStandardPricing: true,
    addons: { slutstad: true, lakan: true, linenCount: 4, ved: true, tidigIncheckning: true, senUtcheckning: true },
    standardVat: {
      lodging: { rate: 12, included: true },
      extraGuests: { rate: 12, included: true },
      slutstad: { rate: 25, included: true },
      lakan: { rate: 25, included: true },
      ved: { rate: 25, included: true },
      tidigIncheckning: { rate: 25, included: true },
      senUtcheckning: { rate: 25, included: true }
    },
    manualLines: [
      { id: 'middag', kind: 'custom', label: 'Middag', quantity: 20, unitPrice: 450, vatRate: 12, vatIncluded: true },
      { id: 'rabatt', kind: 'discount', label: 'Lojalitetsrabatt', quantity: 1, unitPrice: 1000, vatRate: 25, vatIncluded: true }
    ],
    ...overrides
  };
}

test('antal nätter beräknas automatiskt från ankomst- och avresedatum och ignoreras från klienten', () => {
  const normalized = normalizeQuoteInput(baseBody({ nights: 99 }), { now: NOW });
  assert.equal(normalized.nights, 7);

  const noDates = normalizeQuoteInput(baseBody({ arrival: '', departure: '', nights: 5 }), { now: NOW });
  assert.equal(noDates.arrival, '');
  assert.equal(noDates.departure, '');
  assert.equal(noDates.nights, 0);

  const onlyArrival = normalizeQuoteInput(baseBody({ arrival: '2027-06-11', departure: '' }), { now: NOW });
  assert.equal(onlyArrival.arrival, '');
  assert.equal(onlyArrival.departure, '');
  assert.equal(onlyArrival.nights, 0);
});

test('prisöversikten visar boende, automatisk rabatt i procent och kronor, extragäster, tillval, manuella rader och moms', () => {
  const quoteData = normalizeQuoteInput(baseBody(), { now: NOW });
  const computed = computeQuote(quoteData);
  const validation = validateQuoteForSend(quoteData, computed);
  const pricing = pricingQuote({
    arrival: quoteData.arrival,
    departure: quoteData.departure,
    addons: quoteData.addons,
    guests: quoteData.guests
  });

  assert.equal(pricing.discount.percent, 30);
  assert.ok(pricing.discountAmount > 0);

  const overview = buildPriceOverview(quoteData, computed, validation);
  const html = renderPriceOverviewHtml(overview);

  assert.match(html, /Boende \(7 nätter\)/);
  assert.match(html, /Automatisk rabatt – Veckorabatt/);
  assert.match(html, /30 % rabatt på boendet/);
  assert.match(html, /Boendepris efter rabatt/);
  assert.ok(html.includes(formatQuoteAmount(pricing.lodgingBase)));
  assert.ok(html.includes(formatQuoteAmount(pricing.discountAmount)));
  assert.ok(html.includes(formatQuoteAmount(pricing.lodgingAfterDiscount)));
  assert.match(html, /Extragäster \(4 st\)/);
  assert.ok(html.includes(formatQuoteAmount(800)));
  assert.match(html, /Slutstädning/);
  assert.match(html, /Lakan och handdukar/);
  assert.match(html, /Ved/);
  assert.match(html, /Tidig incheckning/);
  assert.match(html, /Sen utcheckning/);
  assert.match(html, /Middag/);
  assert.match(html, /Manuella rabatter/);
  assert.match(html, /Lojalitetsrabatt/);
  assert.match(html, /price-tag-auto/);
  assert.match(html, /price-tag-manual/);
  assert.match(html, /Moms 12 %/);
  assert.match(html, /Moms 25 %/);
  assert.ok(html.includes(formatQuoteAmount(computed.totals.totalNet)));
  assert.ok(html.includes(formatQuoteAmount(computed.totals.totalVat)));
  assert.ok(html.includes(formatQuoteAmount(computed.totals.totalGross)));
  assert.equal(overview.validationOk, true);
  assert.equal(overview.missing.length, 0);

  const groups = Object.fromEntries(overview.groups.map((group) => [group.key, group]));
  const lodgingAfter = groups.lodging.lines.find((line) => line.id === 'lodgingAfterDiscount');
  assert.equal(lodgingAfter.finalAmount, pricing.lodgingAfterDiscount);
  const extra = groups.extraGuests.lines[0];
  assert.equal(extra.listAmount, 800);
  assert.equal(extra.finalAmount, 800);
  const addonTotal = groups.addons.lines.reduce((sum, line) => sum + line.finalAmount, 0);
  assert.equal(addonTotal, pricing.addonsTotal);
  const manualTotal = groups.manual.lines.reduce((sum, line) => sum + line.finalAmount, 0);
  const manualDiscount = groups.manualDiscounts.lines.reduce((sum, line) => sum + line.finalAmount, 0);
  assert.equal(manualDiscount, -1000);
  assert.equal(
    lodgingAfter.finalAmount + extra.finalAmount + addonTotal + manualTotal + manualDiscount,
    computed.totals.totalGross,
    'delarna ska summera till samma total som sparad offert och PDF'
  );
});

test('offert utan datum är fortsatt möjlig och prisöversikten visar preliminär status samt saknade uppgifter', () => {
  const quoteData = normalizeQuoteInput(baseBody({
    arrival: '',
    departure: '',
    customer: { name: '', email: '' }
  }), { now: NOW });
  const computed = computeQuote(quoteData);
  assert.equal(computed.preliminary, true);
  const validation = validateQuoteForSend(quoteData, computed);
  assert.equal(validation.ok, false);
  const overview = buildPriceOverview(quoteData, computed, validation);
  const html = renderPriceOverviewHtml(overview);
  assert.match(html, /Preliminär beräkning/);
  assert.match(html, /Obligatoriska uppgifter saknas/);
  assert.match(html, /Kundens namn krävs/);
  assert.match(html, /En giltig e-postadress krävs/);
  assert.match(html, /Boendepriset beräknas när ankomstdatum och avresedatum är ifyllda/);
  assert.ok(overview.groups.some((group) => group.key === 'extraGuests'));
});

test('sparad offert, prisöversikt och PDF visar samma belopp och momssatser', async () => {
  const repo = createDemoRepository({ now: NOW });
  const created = await createQuote(repo, PRINCIPAL, baseBody({ nights: 42 }), {
    now: NOW,
    idempotencyKey: 'quote-17i-consistency'
  });
  const number = created.quote.quoteNumber;
  const detail = await getQuoteDetail(repo, number, { now: NOW, requireAirbnbCheck: false });
  assert.equal(detail.quote.nights, 7);
  const validation = validateQuoteForSend(detail.quote, detail.computed);
  const html = renderPriceOverviewHtml(buildPriceOverview(detail.quote, detail.computed, validation));
  const totalText = formatQuoteAmount(detail.computed.totals.totalGross);
  const discountText = formatQuoteAmount(detail.computed.standard.discountAmount);
  assert.ok(html.includes(totalText));
  assert.ok(html.includes(discountText));
  assert.equal(detail.computed.rows.reduce((sum, row) => sum + (row.grossAmount ?? row.amount), 0) * 100, Math.round(detail.computed.totals.totalGross * 100));

  const pdf = await buildQuotePdf(repo, number, '', { now: NOW, requireAirbnbCheck: false });
  const parser = new PDFParse({ data: pdf.buffer });
  const info = await parser.getText();
  await parser.destroy();
  const text = info.pages.map((page) => page.text).join('\n');
  assert.match(text, /Veckorabatt/);
  assert.match(text, /Moms 12 %/);
  assert.match(text, /Moms 25 %/);
  const compact = text.replace(/\s+/g, ' ');
  assert.ok(compact.includes(totalText.replace(/\s+/g, ' ')));
});

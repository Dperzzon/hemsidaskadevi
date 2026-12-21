'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { PDFParse } = require('pdf-parse');
const { createDemoRepository } = require('../../server/admin/repository/demo');
const { createDemoAttachmentStore } = require('../../server/admin/quotes/attachments');
const { createQuote, updateQuote, sendQuote, buildQuotePdf, getQuoteDetail } = require('../../server/admin/quotes/service');
const { computeQuote, normalizeQuoteInput, MAX_MAIN_HOUSE_GUESTS } = require('../../server/admin/quotes/model');
const { buildStandaloneQuoteModel } = require('../../server/admin/documents/model');
const { renderPdf } = require('../../server/admin/documents/pdf');

const NOW = new Date('2026-12-21T08:00:00.000Z');
const PRINCIPAL = { name: 'Test Owner', email: 'owner@example.com', roles: ['Owner'] };

function baseBody(overrides = {}) {
  return {
    customer: { name: 'Testkund Testsson', company: 'Exempel AB', email: 'test@example.se', phone: '070-000 00 00', invoiceAddress: 'Testgatan 1' },
    category: 'LODGING',
    eventTitle: 'Testvistelse',
    quoteDate: '2026-12-21',
    validUntil: '2027-01-20',
    arrival: '2027-06-11',
    departure: '2027-06-13',
    property: 'MAIN_HOUSE',
    guests: 4,
    overnightGuests: 4,
    useStandardPricing: true,
    addons: { slutstad: true, lakan: true, linenCount: 4, ved: true },
    standardVat: {
      lodging: { rate: 12, included: true },
      extraGuests: { rate: 12, included: true },
      slutstad: { rate: 25, included: true },
      lakan: { rate: 25, included: true },
      ved: { rate: 25, included: true }
    },
    manualLines: [],
    intro: 'Tack för ert samtal.',
    description: 'En kort beskrivning.',
    included: '- Hela gården',
    ...overrides
  };
}

async function makePdf(parser, body, name) {
  const repo = createDemoRepository({ now: NOW });
  const created = await createQuote(repo, PRINCIPAL, body, { now: NOW, idempotencyKey: `pdf-${name}` });
  const pdf = await buildQuotePdf(repo, created.quote.quoteNumber, '', { now: NOW, requireAirbnbCheck: false });
  const parsed = new PDFParse({ data: pdf.buffer });
  const info = await parsed.getText();
  const shot = await parsed.getScreenshot({ scale: 1 });
  await parsed.destroy();
  return { pdf, pages: info.pages, shot };
}

test('moms kan sättas på automatisk boenderad och ändrad sats ändrar inte totalpriset när priset är inklusive moms', () => {
  const base = normalizeQuoteInput(baseBody(), { now: NOW });
  const baseComputed = computeQuote(base);
  assert.equal(baseComputed.vatMissing.length, 0);
  assert.equal(baseComputed.vatWarnings.length, 0);
  assert.ok(baseComputed.rows.find((row) => row.id === 'lodging'));

  const changed = normalizeQuoteInput(baseBody({
    standardVat: { ...baseBody().standardVat, lodging: { rate: 25, included: true } }
  }), { now: NOW });
  const changedComputed = computeQuote(changed);
  assert.equal(changedComputed.totals.totalGross, baseComputed.totals.totalGross, 'totalpriset ska vara oförändrat vid inklusive moms');
  assert.notEqual(changedComputed.totals.totalVat, baseComputed.totals.totalVat);
  assert.ok(changedComputed.vatWarnings.some((warning) => warning.lineId === 'lodging' && warning.selectedRate === 25 && warning.normalRate === 12));
});

test('moms exklusive moms räknas per rad och momsredovisning håller ihop per sats', () => {
  const body = baseBody({
    useStandardPricing: false,
    manualLines: [
      { kind: 'custom', label: 'Rad 12 % inkl.', quantity: 1, unitPrice: 1120, vatRate: 12, vatIncluded: true },
      { kind: 'custom', label: 'Rad 25 % exkl.', quantity: 2, unitPrice: 1000, vatRate: 25, vatIncluded: false },
      { kind: 'discount', label: 'Rabatt 25 %', quantity: 1, unitPrice: 100, vatRate: 25, vatIncluded: true }
    ]
  });
  const computed = computeQuote(normalizeQuoteInput(body, { now: NOW }));
  assert.equal(computed.rows.length, 3);
  assert.equal(computed.totals.totalGross, 1120 + 2500 - 100);
  assert.equal(computed.totals.totalVat, 120 + 500 - 20);
  assert.equal(computed.totals.totalNet, 1000 + 2000 - 80);
  assert.ok(computed.vatRows.some((row) => row.rate === 12));
  assert.ok(computed.vatRows.some((row) => row.rate === 25));
  for (const row of computed.rows) {
    assert.equal(Math.round((row.netAmount + row.vatAmount) * 100), Math.round(row.grossAmount * 100));
  }
});

test('extragäster prissätts enligt samma modell, får boendets moms och debiteras bara en gång', () => {
  const body = normalizeQuoteInput(baseBody({
    guests: 10,
    extraGuests: 2,
    extraGuestUnitPrice: 500,
    extraGuestDiscountPercent: 10
  }), { now: NOW });
  const computed = computeQuote(body);
  const lodgingRows = computed.rows.filter((row) => row.id === 'lodging');
  const extraRows = computed.rows.filter((row) => row.id === 'extraGuests');
  assert.equal(lodgingRows.length, 1);
  assert.equal(extraRows.length, 1);
  assert.equal(extraRows[0].quantity, 2);
  assert.equal(extraRows[0].unitPrice, 500);
  assert.equal(extraRows[0].amount, 900);
  assert.equal(extraRows[0].vatRate, 12);
  assert.equal(computed.totalGuests, 12);
  assert.equal(computed.totals.totalGross, computed.rows.reduce((sum, row) => sum + row.grossAmount, 0));
  assert.equal(computed.capacityWarnings.length, 0);
});

test('extragäster utan datum ger preliminär beräkning, kapacitetsvarning över gränsen och kan inte dubbeldebitera boendet', () => {
  const noDates = normalizeQuoteInput(baseBody({
    arrival: '',
    departure: '',
    extraGuests: 2,
    extraGuestUnitPrice: 500
  }), { now: NOW });
  const computed = computeQuote(noDates);
  assert.equal(computed.preliminary, true);
  assert.equal(computed.rows.filter((row) => row.id === 'extraGuests').length, 1);
  assert.equal(computed.rows.filter((row) => row.id === 'lodging').length, 0);

  const capacity = computeQuote(normalizeQuoteInput(baseBody({
    guests: MAX_MAIN_HOUSE_GUESTS,
    extraGuests: 1,
    extraGuestUnitPrice: 500
  }), { now: NOW }));
  assert.ok(capacity.capacityWarnings.some((warning) => warning.includes('Kapacitetsvarning')));
  assert.equal(capacity.rows.filter((row) => row.id === 'extraGuests').length, 1);
});

test('extragäster på annat boendeobjekt debiteras inte automatiskt och varnar', () => {
  const computed = computeQuote(normalizeQuoteInput(baseBody({
    property: 'OTHER',
    extraGuests: 2,
    extraGuestUnitPrice: 500
  }), { now: NOW }));
  assert.equal(computed.rows.filter((row) => row.id === 'extraGuests').length, 0);
  assert.ok(computed.capacityWarnings.some((warning) => warning.includes('Stora huset')));
});

test('moms saknas på boendet blockerar skick och extra gästpris 0 varnar', () => {
  const missing = computeQuote(normalizeQuoteInput(baseBody({
    standardVat: { ...baseBody().standardVat, lodging: { rate: null, included: true } }
  }), { now: NOW }));
  assert.ok(missing.vatMissing.includes('lodging'));
  const freeExtra = computeQuote(normalizeQuoteInput(baseBody({
    extraGuests: 1,
    extraGuestUnitPrice: 0
  }), { now: NOW }));
  assert.equal(freeExtra.extraGuestPriceWarning, '');
  assert.equal(freeExtra.rows.find((row) => row.id === 'extraGuests').included, true);
});

test('skickad offertversion ändras inte när arbetsversionen redigeras', async () => {
  const repo = createDemoRepository({ now: NOW });
  const attachments = createDemoAttachmentStore();
  const created = await createQuote(repo, PRINCIPAL, baseBody(), { now: NOW, idempotencyKey: 'immutable-version' });
  const number = created.quote.quoteNumber;
  await sendQuote(repo, PRINCIPAL, number, {}, {
    now: NOW, outboxEnabled: true, attachments, requireAirbnbCheck: false
  });
  const before = await buildQuotePdf(repo, number, 1, { now: NOW, requireAirbnbCheck: false });
  const raw = await repo.getQuote(number);
  await updateQuote(repo, PRINCIPAL, number, baseBody({
    extraGuests: 1,
    extraGuestUnitPrice: 500,
    intro: 'Ändrad efter utskick'
  }), { now: NOW, expectedEtag: raw.etag });
  const after = await buildQuotePdf(repo, number, 1, { now: NOW, requireAirbnbCheck: false });
  assert.ok(before.buffer.equals(after.buffer));
  const detail = await getQuoteDetail(repo, number, { now: NOW, requireAirbnbCheck: false });
  assert.equal(detail.quote.version, 2);
  assert.equal(detail.quote.lastSentVersion, 1);
  assert.equal(detail.versions[0].version, 1);
});

test('PDF: kort och normal offert ryms på högst två sidor, lång på tre och allt är A4', async () => {
  const simple = await makePdf(null, baseBody({
    addons: {},
    included: '- Hela gården',
    importantInfo: '',
    standardVat: { lodging: { rate: 12, included: true } }
  }), 'short');
  assert.ok(simple.pages.length <= 2, `kort offert blev ${simple.pages.length} sidor`);
  assert.ok(Math.abs(simple.shot.pages[0].width - 595.28) < 0.5);
  assert.ok(Math.abs(simple.shot.pages[0].height - 841.89) < 0.5);
  assert.match(simple.pages[0].text, /UTKAST/);
  assert.match(simple.pages[0].text, /Totalbelopp inklusive moms/);

  const normal = await makePdf(null, baseBody({
    addons: { slutstad: true, lakan: true, linenCount: 4, ved: true, tidigIncheckning: true, senUtcheckning: true }
  }), 'normal');
  assert.equal(normal.pages.length, 2);
  assert.match(normal.pages[1].text, /VAD SOM INGÅR/);
  assert.match(normal.pages[1].text, /KONTAKT/);

  const long = await makePdf(null, baseBody({
    customer: { ...baseBody().customer, name: 'Ett Mycket Långt Kundnamn Med Många Ord Som Ska Testa Radbrytning AB', company: 'Ett Mycket Långt Företagsnamn Med Många Ord AB' },
    description: 'Detta är en lång beskrivning av erbjudandet som ska testa radbrytning och sidbrytning i PDF-dokumentet. '.repeat(6),
    included: Array.from({ length: 12 }, () => '- En lång punkt om vad som ingår i erbjudandet').join('\n'),
    importantInfo: Array(6).fill('Viktig information som kunden behöver känna till inför vistelsen och som ska rymmas snyggt i dokumentet.').join('\n\n'),
    manualLines: Array.from({ length: 8 }, (_, i) => ({
      id: `extra-${i}`, kind: 'custom', label: `Extra tjänst ${i + 1} med lång beskrivning`,
      description: 'Detaljerad beskrivning av tjänsten', quantity: 1, unitPrice: 500 + i * 100,
      vatRate: 25, vatIncluded: true, showOnQuote: true
    }))
  }), 'long');
  assert.equal(long.pages.length, 3);
  assert.match(long.pages[0].text, /Ett Mycket Långt Kundnamn/);
  assert.match(long.pages.reduce((all, page) => all + page.text, ''), /Extra tjänst 8/);
});

test('äldre sparat offersnapshot utan nya fält kan fortfarande renderas', async () => {
  const legacyQuote = {
    quoteNumber: 'OFF-2025-900',
    version: 1,
    status: 'SENT',
    category: 'LODGING',
    eventTitle: 'Äldre offert',
    quoteDate: '2025-12-01',
    validUntil: '2026-01-01',
    customer: { name: 'Legacy Kund', email: 'legacy@example.se', phone: '070-000 00 00' },
    arrival: '2026-06-01',
    departure: '2026-06-03',
    nights: 2,
    guests: 4,
    stayDescription: '',
    templateVersion: 'quote-pdf-v1'
  };
  const legacyComputed = {
    rows: [
      { id: 'lodging', kind: 'lodging', label: 'Boende (2 nätter)', description: '', quantity: 1, unitPrice: 20000, amount: 20000, vatRate: 12, vatIncluded: true }
    ],
    vatRows: [{ rate: 12, net: 17857.14, vat: 2142.86, gross: 20000 }],
    totals: { totalNet: 17857.14, totalVat: 2142.86, totalGross: 20000 }
  };
  const model = buildStandaloneQuoteModel(legacyQuote, legacyComputed, { now: NOW, terms: 'Villkor', draft: false });
  const buffer = await renderPdf(model, { now: NOW });
  assert.equal(buffer.slice(0, 5).toString('utf8'), '%PDF-');
  const parsed = new PDFParse({ data: buffer });
  const info = await parsed.getText();
  await parsed.destroy();
  assert.equal(info.pages.length, 1);
  assert.match(info.pages[0].text, /OFF-2025-900/);
});

test('PDF visar extragäster med antal, pris, totalt antal gäster och preliminär markering', async () => {
  const result = await makePdf(null, baseBody({
    guests: 10,
    extraGuests: 2,
    extraGuestUnitPrice: 500,
    extraGuestDiscountPercent: 10,
    arrival: '',
    departure: ''
  }), 'extraguests');
  const allText = result.pages.map((page) => page.text).join('\n');
  assert.match(allText, /Extragäster över 16 år \(2 st\)/);
  assert.match(allText, /Varav extragäster/i);
  assert.match(allText, /Antal gäster\s+12/i);
  assert.match(allText, /Preliminär beräkning/);
  assert.ok(result.pages.length <= 2);
});

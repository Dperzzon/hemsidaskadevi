'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { PDFParse } = require('pdf-parse');
const { createDemoRepository } = require('../../server/admin/repository/demo');
const { createDemoAttachmentStore } = require('../../server/admin/quotes/attachments');
const { createQuote, updateQuote, sendQuote, buildQuotePdf, getQuoteDetail } = require('../../server/admin/quotes/service');
const {
  computeQuote,
  normalizeQuoteInput,
  DEFAULT_EXTRA_GUEST_PRICE,
  EXTRA_GUEST_AGE_LIMIT,
  MAX_MAIN_HOUSE_GUESTS
} = require('../../server/admin/quotes/model');
const { buildQuoteEmail } = require('../../server/admin/quotes/email');

const NOW = new Date('2026-12-21T09:00:00.000Z');
const PRINCIPAL = { name: 'Test Owner', email: 'owner@example.com', roles: ['Owner'] };

function body(overrides = {}) {
  return {
    customer: { name: 'Testkund Testsson', company: 'Exempel AB', email: 'test@example.se', phone: '070-000 00 00' },
    category: 'LODGING',
    eventTitle: 'Testvistelse',
    quoteDate: '2026-12-21',
    validUntil: '2027-01-20',
    arrival: '2027-06-11',
    departure: '2027-06-13',
    property: 'MAIN_HOUSE',
    guests: 10,
    overnightGuests: 10,
    useStandardPricing: true,
    addons: { slutstad: false, lakan: false, ved: false },
    standardVat: { lodging: { rate: 12, included: true } },
    manualLines: [],
    intro: 'Tack för ert samtal.',
    included: '- Hela gården',
    ...overrides
  };
}

test('standardpriset 200 kr hämtas från prislistan och förvaljs automatiskt', () => {
  assert.equal(DEFAULT_EXTRA_GUEST_PRICE, 200);
  assert.equal(EXTRA_GUEST_AGE_LIMIT, 16);
  const normalized = normalizeQuoteInput(body({ extraGuests: 3 }), { now: NOW });
  assert.equal(normalized.extraGuestUnitPrice, 200);
  const computed = computeQuote(normalized);
  const line = computed.rows.find((row) => row.id === 'extraGuests');
  assert.equal(line.label, 'Extragäster över 16 år (3 st)');
  assert.equal(line.quantity, 3);
  assert.equal(line.unitPrice, 200);
  assert.equal(line.amount, 600);
  assert.equal(line.vatRate, 12);
  assert.equal(line.vatIncluded, true);
  assert.equal(computed.totals.totalGross, computed.rows.reduce((sum, row) => sum + row.grossAmount, 0));
});

test('1, 3 och 5 avgiftsbelagda extragäster ger 200, 600 och 1 000 kr', () => {
  for (const [count, expected] of [[1, 200], [3, 600], [5, 1000]]) {
    const computed = computeQuote(normalizeQuoteInput(body({ extraGuests: count }), { now: NOW }));
    const line = computed.rows.find((row) => row.id === 'extraGuests');
    assert.equal(line.amount, expected);
  }
});

test('barn och ungdomar 16 år eller yngre debiteras inte men räknas i totalt antal gäster', () => {
  const withoutChildren = computeQuote(normalizeQuoteInput(body({ extraGuests: 2 }), { now: NOW }));
  const withChildren = computeQuote(normalizeQuoteInput(body({ extraGuests: 2, extraGuestsUnder16: 3 }), { now: NOW }));
  assert.equal(withChildren.totalGuests, 15);
  assert.equal(withChildren.rows.filter((row) => row.id === 'extraGuests').length, 1);
  assert.equal(withChildren.rows.find((row) => row.id === 'extraGuests').quantity, 2);
  assert.equal(withChildren.totals.totalGross, withoutChildren.totals.totalGross);
  assert.equal(withChildren.capacityWarnings.length, 0);
});

test('manuellt pris, rabatt och gratis extragäster fungerar per offert utan att ändra standardpriset', () => {
  const manual = computeQuote(normalizeQuoteInput(body({
    extraGuests: 2, extraGuestUnitPrice: 350, extraGuestDiscountPercent: 50
  }), { now: NOW }));
  assert.equal(manual.rows.find((row) => row.id === 'extraGuests').amount, 350);

  const free = computeQuote(normalizeQuoteInput(body({
    extraGuests: 2, extraGuestUnitPrice: 0
  }), { now: NOW }));
  const freeLine = free.rows.find((row) => row.id === 'extraGuests');
  assert.equal(freeLine.amount, 0);
  assert.equal(freeLine.included, true);

  const standardAgain = normalizeQuoteInput(body({ extraGuests: 1 }), { now: NOW });
  assert.equal(standardAgain.extraGuestUnitPrice, 200);
});

test('extragäster följer boendets moms och 200 kr inklusive moms ändrar inte totalpriset när momssatsen ändras', () => {
  const base = computeQuote(normalizeQuoteInput(body({ extraGuests: 2 }), { now: NOW }));
  const changed = computeQuote(normalizeQuoteInput(body({
    extraGuests: 2,
    standardVat: { lodging: { rate: 25, included: true } }
  }), { now: NOW }));
  assert.equal(base.rows.find((row) => row.id === 'extraGuests').amount, 400);
  assert.equal(changed.rows.find((row) => row.id === 'extraGuests').amount, 400);
  assert.equal(changed.totals.totalGross, base.totals.totalGross);
  assert.notEqual(changed.totals.totalVat, base.totals.totalVat);
  assert.ok(changed.vatWarnings.some((warning) => warning.lineId === 'lodging'));
});

test('kapacitetsgränsen räknar huvudbyggnadens totala gäster men ändrar inte befintliga gränser', () => {
  assert.equal(MAX_MAIN_HOUSE_GUESTS, 24);
  const atLimit = computeQuote(normalizeQuoteInput(body({
    guests: 20, extraGuests: 2, extraGuestsUnder16: 2
  }), { now: NOW }));
  assert.equal(atLimit.totalGuests, 24);
  assert.equal(atLimit.capacityWarnings.length, 0);

  const overLimit = computeQuote(normalizeQuoteInput(body({
    guests: 20, extraGuests: 2, extraGuestsUnder16: 3
  }), { now: NOW }));
  assert.equal(overLimit.totalGuests, 25);
  assert.ok(overLimit.capacityWarnings.some((warning) => warning.includes('Kapacitetsvarning')));
});

test('PDF och mejl visar standardpris, åldersregel, rabatt och totalt antal gäster', async () => {
  const repo = createDemoRepository({ now: NOW });
  const quoteBody = body({
    extraGuests: 3,
    extraGuestsUnder16: 1,
    extraGuestDiscountPercent: 10
  });
  const created = await createQuote(repo, PRINCIPAL, quoteBody, { now: NOW, idempotencyKey: 'quote-17g-pdf' });
  const number = created.quote.quoteNumber;
  const pdf = await buildQuotePdf(repo, number, '', { now: NOW, requireAirbnbCheck: false });
  const parser = new PDFParse({ data: pdf.buffer });
  const info = await parser.getText();
  await parser.destroy();
  const text = info.pages.map((page) => page.text).join('\n');
  assert.match(text, /Extragäster över 16 år \(3 st\)/i);
  assert.match(text, /540 kr/);
  assert.match(text, /Varav extragäster över 16 år\s+3/i);
  assert.match(text, /Barn\/ungdomar 16 år eller yngre\s+1/i);
  assert.match(text, /Antal gäster\s+14/i);

  const detail = await getQuoteDetail(repo, number, { now: NOW, requireAirbnbCheck: false });
  const mail = buildQuoteEmail({
    quoteData: detail.quote,
    computed: detail.computed,
    terms: '',
    subject: 'Test',
    message: 'Test',
    recipient: 'test@example.se',
    attachmentFilename: `Skadevi-Offert-${number}.pdf`
  });
  assert.match(mail.body, /Varav extragäster över 16 år: 3/);
  assert.match(mail.body, /Barn\/ungdomar 16 år eller yngre: 1/);
  assert.match(mail.html, /Extragäster över 16 år/);
});

test('befintliga utkast med sparat manuellt extragästpris skrivs inte över av standardvärdet', async () => {
  const repo = createDemoRepository({ now: NOW });
  const created = await createQuote(repo, PRINCIPAL, body({
    extraGuests: 2,
    extraGuestUnitPrice: 350
  }), { now: NOW, idempotencyKey: 'quote-17g-existing' });
  const number = created.quote.quoteNumber;
  assert.equal((await repo.getQuote(number)).quote.extraGuestUnitPrice, 350);
  const raw = await repo.getQuote(number);
  const updated = await updateQuote(repo, PRINCIPAL, number, body({ extraGuests: 2 }), {
    now: NOW,
    expectedEtag: raw.etag
  });
  assert.equal(updated.quote.extraGuestUnitPrice, 350);
  const free = await createQuote(repo, PRINCIPAL, body({
    extraGuests: 2,
    extraGuestUnitPrice: 0
  }), { now: NOW, idempotencyKey: 'quote-17g-free' });
  assert.equal((await repo.getQuote(free.quote.quoteNumber)).quote.extraGuestUnitPrice, 0);
});

test('skickade versioner och deras PDF påverkas inte av senare ändringar eller ny standard', async () => {
  const repo = createDemoRepository({ now: NOW });
  const attachments = createDemoAttachmentStore();
  const created = await createQuote(repo, PRINCIPAL, body({ extraGuests: 2, extraGuestUnitPrice: 350 }), {
    now: NOW,
    idempotencyKey: 'quote-17g-sent'
  });
  const number = created.quote.quoteNumber;
  await sendQuote(repo, PRINCIPAL, number, {}, {
    now: NOW, outboxEnabled: true, attachments, requireAirbnbCheck: false
  });
  const sentBefore = await buildQuotePdf(repo, number, 1, { now: NOW, requireAirbnbCheck: false });
  const raw = await repo.getQuote(number);
  await updateQuote(repo, PRINCIPAL, number, body({
    extraGuests: 2,
    intro: 'Ändrad efter utskick'
  }), { now: NOW, expectedEtag: raw.etag });
  const sentAfter = await buildQuotePdf(repo, number, 1, { now: NOW, requireAirbnbCheck: false });
  assert.ok(sentBefore.buffer.equals(sentAfter.buffer));
});

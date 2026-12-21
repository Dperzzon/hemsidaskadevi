'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { PDFParse } = require('pdf-parse');
const { CONFIG } = require('../../server/booking/pricing');
const { createDemoRepository } = require('../../server/admin/repository/demo');
const { createDemoAttachmentStore } = require('../../server/admin/quotes/attachments');
const { createQuote, updateQuote, sendQuote, buildQuotePdf, getQuoteDetail } = require('../../server/admin/quotes/service');
const {
  computeQuote,
  normalizeQuoteInput,
  DEFAULT_EXTRA_GUEST_PRICE,
  INCLUDED_GUESTS,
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
    extraGuestRuleVersion: 3,
    guests: 20,
    overnightGuests: 20,
    useStandardPricing: true,
    addons: { slutstad: false, lakan: false, ved: false },
    standardVat: { lodging: { rate: 12, included: true } },
    manualLines: [],
    intro: 'Tack för ert samtal.',
    included: '- Hela gården',
    ...overrides
  };
}

test('prislistan har 16 inkluderade gäster och 200 kr per extragäst utan åldersgräns', () => {
  assert.equal(CONFIG.extraGuests.includedGuests, 16);
  assert.equal(CONFIG.extraGuests.pricePerGuest, 200);
  assert.equal(CONFIG.extraGuests.ageLimitYears, undefined);
  assert.equal(INCLUDED_GUESTS, 16);
  assert.equal(DEFAULT_EXTRA_GUEST_PRICE, 200);
});

test('16, 20, 17, 30 och 40 gäster ger 0, 4, 1, 14 respektive 24 extragäster', () => {
  const cases = [
    [16, 0, 0],
    [17, 1, 200],
    [20, 4, 800],
    [30, 14, 2800],
    [40, 24, 4800]
  ];
  for (const [guests, expectedCount, expectedAmount] of cases) {
    const computed = computeQuote(normalizeQuoteInput(body({ guests }), { now: NOW }));
    const line = computed.rows.find((row) => row.id === 'extraGuests');
    if (expectedCount === 0) {
      assert.equal(line, undefined, `${guests} gäster ska inte ge extragäster`);
    } else {
      assert.equal(line.quantity, expectedCount, `${guests} gäster`);
      assert.equal(line.unitPrice, 200);
      assert.equal(line.amount, expectedAmount, `${guests} gäster`);
      assert.equal(line.label, `Extragäster (${expectedCount} st)`);
    }
    assert.equal(computed.totalGuests, guests);
  }
});

test('ålder påverkar inte avgiften och gamla separata åldersfält används inte för nya offerter', async () => {
  const repo = createDemoRepository({ now: NOW });
  const created = await createQuote(repo, PRINCIPAL, body({
    guests: 16,
    extraGuests: 5,
    extraGuestsUnder16: 3
  }), { now: NOW, idempotencyKey: 'quote-17h-no-age' });
  const stored = (await repo.getQuote(created.quote.quoteNumber)).quote;
  assert.equal(stored.guests, 16);
  assert.equal(stored.extraGuests, 0);
  assert.equal(stored.extraGuestsUnder16, 0);
  const detail = await getQuoteDetail(repo, created.quote.quoteNumber, { now: NOW, requireAirbnbCheck: false });
  assert.equal(detail.computed.totalGuests, 16);
  assert.equal(detail.computed.extraGuests, 0);
  assert.equal(detail.computed.rows.some((row) => row.id === 'extraGuests'), false);
});

test('manuellt pris, rabatt och gratis extragäster påverkar inte standardpriset', () => {
  const manual = computeQuote(normalizeQuoteInput(body({
    guests: 30, extraGuestUnitPrice: 350, extraGuestDiscountPercent: 50
  }), { now: NOW }));
  assert.equal(manual.rows.find((row) => row.id === 'extraGuests').amount, 2450);

  const free = computeQuote(normalizeQuoteInput(body({
    guests: 27, extraGuestUnitPrice: 0
  }), { now: NOW }));
  const freeLine = free.rows.find((row) => row.id === 'extraGuests');
  assert.equal(freeLine.amount, 0);
  assert.equal(freeLine.included, true);
  assert.equal(normalizeQuoteInput(body({ guests: 27 }), { now: NOW }).extraGuestUnitPrice, 200);
});

test('extragäster följer boendets moms och 200 kr inklusive moms ändrar inte totalpriset', () => {
  const base = computeQuote(normalizeQuoteInput(body({ guests: 30 }), { now: NOW }));
  const changed = computeQuote(normalizeQuoteInput(body({
    guests: 30,
    standardVat: { lodging: { rate: 25, included: true } }
  }), { now: NOW }));
  assert.equal(base.rows.find((row) => row.id === 'extraGuests').amount, 2800);
  assert.equal(changed.rows.find((row) => row.id === 'extraGuests').amount, 2800);
  assert.equal(changed.totals.totalGross, base.totals.totalGross);
  assert.notEqual(changed.totals.totalVat, base.totals.totalVat);
  assert.ok(changed.vatWarnings.some((warning) => warning.lineId === 'lodging'));
});

test('grundboendet dubbeldebiteras inte och kapacitetsgränsen 24 ligger kvar som separat varning', () => {
  const at16 = computeQuote(normalizeQuoteInput(body({ guests: 16 }), { now: NOW }));
  const at30 = computeQuote(normalizeQuoteInput(body({ guests: 30 }), { now: NOW }));
  assert.equal(at16.rows.find((row) => row.id === 'lodging').amount, at30.rows.find((row) => row.id === 'lodging').amount);
  assert.equal(MAX_MAIN_HOUSE_GUESTS, 24);
  assert.equal(at16.capacityWarnings.length, 0);
  assert.ok(at30.capacityWarnings.length > 0);
  assert.ok(at30.capacityWarnings.some((warning) => warning.includes('24')));
  assert.ok(at30.capacityWarnings.some((warning) => warning.includes('16')));
  assert.equal(computeQuote(normalizeQuoteInput(body({ guests: 20 }), { now: NOW })).capacityWarnings.length, 0);
});

test('PDF och mejl visar 16 inkluderade, extragäster och beräkning utan ålderstext', async () => {
  const repo = createDemoRepository({ now: NOW });
  const created = await createQuote(repo, PRINCIPAL, body({
    guests: 30,
    extraGuestDiscountPercent: 10
  }), { now: NOW, idempotencyKey: 'quote-17h-pdf' });
  const number = created.quote.quoteNumber;
  const pdf = await buildQuotePdf(repo, number, '', { now: NOW, requireAirbnbCheck: false });
  const parser = new PDFParse({ data: pdf.buffer });
  const info = await parser.getText();
  await parser.destroy();
  const text = info.pages.map((page) => page.text).join('\n');
  assert.match(text, /Extragäster \(14 st\)/i);
  assert.match(text, /2\s?520 kr/);
  assert.match(text, /Gäster som ingår i grundpriset\s+16/i);
  assert.match(text, /Antal gäster\s+30/i);
  assert.doesNotMatch(text, /över 16 år|16 år eller yngre/i);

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
  assert.match(mail.body, /Gäster som ingår i grundpriset: 16/);
  assert.match(mail.body, /Extragäster: 14/);
  assert.doesNotMatch(mail.body, /över 16 år|16 år eller yngre/i);
});

test('befintliga utkast med gammal åldersmodell bevaras och flaggas för granskning', () => {
  const legacy = {
    ...normalizeQuoteInput({
      ...body({ guests: 10 }),
      extraGuestRuleVersion: undefined,
      extraGuests: 2,
      extraGuestsUnder16: 1,
      extraGuestUnitPrice: 350
    }, { now: NOW }),
    status: 'DRAFT'
  };
  assert.equal(legacy.extraGuestRuleVersion, undefined);
  assert.equal(legacy.extraGuests, 2);
  assert.equal(legacy.extraGuestsUnder16, 1);
  const computed = computeQuote(legacy);
  assert.equal(computed.legacyExtraGuestRule, true);
  assert.equal(computed.needsExtraGuestReview, true);
  assert.equal(computed.totalGuests, 13);
  assert.equal(computed.includedGuests, 10);
  const line = computed.rows.find((row) => row.id === 'extraGuests');
  assert.equal(line.quantity, 2);
  assert.equal(line.unitPrice, 350);
  assert.equal(line.amount, 700);
});

test('utkast skapade med den tidigare 26-gästersregeln räknas inte om tyst', () => {
  const previous = {
    ...body({ guests: 30, extraGuestRuleVersion: 2 }),
    status: 'DRAFT'
  };
  const normalized = normalizeQuoteInput(previous, { now: NOW });
  assert.equal(normalized.extraGuestRuleVersion, 2);
  const computed = computeQuote({ ...normalized, status: 'DRAFT' });
  assert.equal(computed.legacyExtraGuestRule, true);
  assert.equal(computed.needsExtraGuestReview, true);
  assert.equal(computed.includedGuests, 26);
  assert.equal(computed.extraGuests, 4);
  assert.equal(computed.rows.find((row) => row.id === 'extraGuests').amount, 800);
});

test('befintliga skickade versioner och deras PDF påverkas inte av ny regel', async () => {
  const repo = createDemoRepository({ now: NOW });
  const attachments = createDemoAttachmentStore();
  const created = await createQuote(repo, PRINCIPAL, body({ guests: 30, extraGuestUnitPrice: 350 }), {
    now: NOW,
    idempotencyKey: 'quote-17h-sent'
  });
  const number = created.quote.quoteNumber;
  await sendQuote(repo, PRINCIPAL, number, {}, {
    now: NOW, outboxEnabled: true, attachments, requireAirbnbCheck: false
  });
  const before = await buildQuotePdf(repo, number, 1, { now: NOW, requireAirbnbCheck: false });
  const raw = await repo.getQuote(number);
  await updateQuote(repo, PRINCIPAL, number, body({
    guests: 30,
    intro: 'Ändrad efter utskick'
  }), { now: NOW, expectedEtag: raw.etag });
  const after = await buildQuotePdf(repo, number, 1, { now: NOW, requireAirbnbCheck: false });
  assert.ok(before.buffer.equals(after.buffer));
  const detail = await getQuoteDetail(repo, number, { now: NOW, requireAirbnbCheck: false });
  assert.equal(detail.quote.version, 2);
  assert.equal(detail.quote.lastSentVersion, 1);
});

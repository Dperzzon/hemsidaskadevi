'use strict';

// Domänmodell för fristående offerter. En offert är endast ett erbjudande:
// modellen och tjänsten skapar aldrig bokningar, kalenderrader, betalningar
// eller Stripe-sessioner.

const { quote, CONFIG } = require('../../booking/pricing');
const { EMAIL_PATTERN } = require('../../booking/outbox');
const { formatDateKey, formatMoney, todayKey, validDateKey } = require('../domain');

const QUOTE_TEMPLATE_VERSION = 'quote-pdf-v2';
const QUOTE_VALID_DAYS = 30;

// Samma kapacitetsgräns som det publika bokningsflödet (1–24 gäster i herrgården).
const MAX_MAIN_HOUSE_GUESTS = 24;

// Grundpris för Stora huset / Herrgården inkluderar 26 personer. Varje person
// utöver 26 kostar 200 kr inklusive moms. Värdena hämtas från den centrala
// prislistan och får ändras per offert av Owner.
const configuredIncludedGuests = Number(CONFIG.extraGuests?.includedGuests);
const INCLUDED_GUESTS = Number.isFinite(configuredIncludedGuests)
  ? Math.max(0, Math.trunc(configuredIncludedGuests))
  : 26;
const configuredExtraGuestPrice = Number(CONFIG.extraGuests?.pricePerGuest);
const DEFAULT_EXTRA_GUEST_PRICE = Number.isFinite(configuredExtraGuestPrice)
  ? Math.max(0, configuredExtraGuestPrice)
  : 0;
const EXTRA_GUEST_RULE_VERSION = 3;
// Behålls endast för att kunna visa och bevara redan skapade utkast från
// den tidigare 26-gästersregeln utan att räkna om dem tyst.
const LEGACY_INCLUDED_GUESTS_26 = 26;

function resolveExtraGuestState(quoteData) {
  const version = Number(quoteData?.extraGuestRuleVersion) || 0;
  const legacy = version !== EXTRA_GUEST_RULE_VERSION;
  const previous26Rule = version === 2;
  const guests = Math.max(0, Math.trunc(Number(quoteData?.guests) || 0));
  const legacyExtraGuests = legacy && !previous26Rule ? Math.max(0, Math.trunc(Number(quoteData?.extraGuests) || 0)) : 0;
  const legacyExtraGuestsUnder16 = legacy && !previous26Rule ? Math.max(0, Math.trunc(Number(quoteData?.extraGuestsUnder16) || 0)) : 0;
  const totalGuests = legacy && !previous26Rule
    ? guests + legacyExtraGuests + legacyExtraGuestsUnder16
    : guests;
  const includedGuests = version === EXTRA_GUEST_RULE_VERSION
    ? INCLUDED_GUESTS
    : previous26Rule ? LEGACY_INCLUDED_GUESTS_26 : guests;
  const extraGuests = version === EXTRA_GUEST_RULE_VERSION
    ? Math.max(0, totalGuests - INCLUDED_GUESTS)
    : previous26Rule ? Math.max(0, totalGuests - LEGACY_INCLUDED_GUESTS_26) : legacyExtraGuests;
  return {
    legacy,
    previous26Rule,
    guests,
    includedGuests,
    extraGuests,
    extraGuestsUnder16: legacy && !previous26Rule ? legacyExtraGuestsUnder16 : 0,
    totalGuests
  };
}

// Normal momssats per ordinarie rad enligt svensk mervärdesskatt:
// logi 12 % (Skatteverket, hotell- och logiverksamhet) och övriga
// standardtjänster 25 %. Värdet används endast för varning när Owner väljer
// en annan sats – det låser aldrig vald momssats och ändrar aldrig priset.
const NORMAL_VAT_RATES = Object.freeze({
  lodging: 12,
  lodgingDiscount: 12,
  extraGuests: 12,
  extrahus: 25,
  slutstad: 25,
  lakan: 25,
  ved: 25,
  tidigIncheckning: 25,
  senUtcheckning: 25
});

const STANDARD_VAT_LINES = Object.freeze([
  { id: 'lodging', label: 'Boende / övernattning', normalRate: 12 },
  { id: 'extrahus', label: 'Extrahus', normalRate: 25 },
  { id: 'slutstad', label: 'Slutstädning', normalRate: 25 },
  { id: 'lakan', label: 'Lakan och handdukar', normalRate: 25 },
  { id: 'ved', label: 'Ved', normalRate: 25 },
  { id: 'tidigIncheckning', label: 'Tidig incheckning', normalRate: 25 },
  { id: 'senUtcheckning', label: 'Sen utcheckning', normalRate: 25 }
]);

const QUOTE_STATUSES = Object.freeze([
  { code: 'DRAFT', label: 'Utkast' },
  { code: 'READY_TO_SEND', label: 'Klar att skicka' },
  { code: 'SENT', label: 'Skickad' },
  { code: 'ACCEPTED', label: 'Accepterad' },
  { code: 'DECLINED', label: 'Avböjd' },
  { code: 'EXPIRED', label: 'Utgången' },
  { code: 'SUPERSEDED', label: 'Ersatt av ny version' }
]);

const QUOTE_CATEGORIES = Object.freeze([
  { code: 'LODGING', label: 'Boende' },
  { code: 'CORPORATE', label: 'Företagsvistelse eller konferens' },
  { code: 'WEDDING', label: 'Bröllop' },
  { code: 'EVENT', label: 'Fest eller annat evenemang' },
  { code: 'OTHER', label: 'Annat / egen beskrivning' }
]);

const VAT_RATES = Object.freeze([0, 6, 12, 25]);
const MANUAL_LINE_KINDS = Object.freeze([
  { code: 'custom', label: 'Egen tjänst' },
  { code: 'package', label: 'Paketpris' },
  { code: 'discount', label: 'Rabatt' },
  { code: 'free', label: 'Ingår utan extra kostnad' }
]);

const STATUS_LABEL = new Map(QUOTE_STATUSES.map((item) => [item.code, item.label]));
const CATEGORY_LABEL = new Map(QUOTE_CATEGORIES.map((item) => [item.code, item.label]));

class QuoteError extends Error {
  constructor(status, code, message, fields = null) {
    super(message);
    this.name = 'QuoteError';
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

function cleanText(value, limit = 4000) {
  if (value === undefined || value === null) return '';
  return String(value)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, limit);
}

function round2(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.round((number + Number.EPSILON) * 100) / 100;
}

function numberOrZero(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function nonNegative(value, fallback = 0) {
  const number = numberOrZero(value);
  return number < 0 ? fallback : number;
}

function intOrZero(value) {
  return Math.max(0, Math.trunc(numberOrZero(value)));
}

function isDateKey(value) {
  return typeof value === 'string' && validDateKey(value.trim());
}

function normalizeDateKey(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  return isDateKey(text) ? text : '';
}

function addDays(dateKey, days) {
  const date = new Date(`${dateKey}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function formatDateText(dateKey, fallback = 'Ej fastställt') {
  if (!isDateKey(dateKey)) return fallback;
  return formatDateKey(dateKey, { long: true });
}

function nightsBetween(arrival, departure) {
  if (!isDateKey(arrival) || !isDateKey(departure)) return 0;
  const start = new Date(`${arrival}T00:00:00Z`).getTime();
  const end = new Date(`${departure}T00:00:00Z`).getTime();
  const nights = Math.round((end - start) / 86400000);
  return Number.isFinite(nights) && nights > 0 ? nights : 0;
}

function normalizeVatRate(value) {
  if (value === '' || value === null || value === undefined) return null;
  const number = Number(value);
  return VAT_RATES.includes(number) ? number : null;
}

function normalizeAddons(input = {}) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const extrahus = source.extrahus === true;
  const lakan = source.lakan === true;
  const extrahusGuests = extrahus
    ? Math.min(Math.max(1, Math.trunc(numberOrZero(source.extrahusGuests) || 1)), 6)
    : 0;
  const extrahusNights = extrahus ? Math.max(1, Math.trunc(numberOrZero(source.extrahusNights) || 1)) : 0;
  const linenCount = lakan ? Math.max(0, Math.trunc(numberOrZero(source.linenCount))) : 0;
  return {
    slutstad: source.slutstad === true,
    extrahus,
    extrahusNights,
    extrahusGuests,
    lakan,
    linenCount,
    ved: source.ved === true,
    tidigIncheckning: source.tidigIncheckning === true,
    senUtcheckning: source.senUtcheckning === true
  };
}

function normalizeStandardVat(input = {}) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const result = {};
  for (const [id, value] of Object.entries(source)) {
    const key = cleanText(id, 60);
    if (!key) continue;
    const entry = value && typeof value === 'object' ? value : { rate: value };
    result[key] = {
      rate: normalizeVatRate(entry.rate),
      included: entry.included !== false
    };
  }
  return result;
}

function normalizeManualLine(input = {}, index = 0) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const allowedKinds = new Set(MANUAL_LINE_KINDS.map((item) => item.code));
  let kind = cleanText(source.kind, 20).toLowerCase();
  if (!allowedKinds.has(kind)) kind = 'custom';
  const included = source.included === true || kind === 'free';
  const quantity = nonNegative(source.quantity, 1);
  const unitPrice = included ? 0 : nonNegative(source.unitPrice, 0);
  const discountPercent = Math.min(100, nonNegative(source.discountPercent, 0));
  const base = round2(quantity * unitPrice);
  const percentDiscount = round2(base * (discountPercent / 100));
  const explicitDiscount = nonNegative(source.discountAmount, 0);
  const discountAmount = Math.min(base, round2(explicitDiscount || percentDiscount));
  const amount = included ? 0 : (kind === 'discount' ? base : round2(Math.max(0, base - discountAmount)));
  const internalOnly = source.internalOnly === true;
  const label = cleanText(source.label, 200);
  return {
    id: cleanText(source.id, 60) || `manual-${index + 1}`,
    kind,
    label,
    description: cleanText(source.description, 500),
    quantity,
    unitPrice,
    discountPercent,
    discountAmount,
    amount,
    vatRate: normalizeVatRate(source.vatRate),
    vatIncluded: source.vatIncluded !== false,
    showOnQuote: internalOnly ? false : source.showOnQuote !== false,
    internalOnly,
    included
  };
}

function uniqueLineIds(lines) {
  const seen = new Map();
  for (const line of lines) {
    const count = (seen.get(line.id) ?? 0) + 1;
    seen.set(line.id, count);
    if (count > 1) line.id = `${line.id}-${count}`;
  }
  return lines;
}

function normalizeManualLines(input) {
  if (!Array.isArray(input)) return [];
  const lines = input.map((line, index) => normalizeManualLine(line, index));
  return uniqueLineIds(lines);
}

function normalizeQuoteInput(input = {}, options = {}) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const now = options.now ?? new Date();
  const defaultQuoteDate = todayKey(now);
  const customerInput = source.customer && typeof source.customer === 'object' ? source.customer : {};
  const quoteDate = normalizeDateKey(source.quoteDate) || defaultQuoteDate;
  const validUntilInput = normalizeDateKey(source.validUntil);
  const validUntil = validUntilInput || addDays(quoteDate, QUOTE_VALID_DAYS);
  const category = CATEGORY_LABEL.has(source.category) ? source.category : 'LODGING';

  let arrival = normalizeDateKey(source.arrival);
  let departure = normalizeDateKey(source.departure);
  if (!arrival || !departure) {
    arrival = '';
    departure = '';
  }
  if (arrival && departure && arrival >= departure) {
    throw new QuoteError(400, 'INVALID_DATES', 'Avresedatum måste vara efter ankomstdatum.', {
      departure: 'Avresedatum måste vara efter ankomstdatum.'
    });
  }
  const nights = nightsBetween(arrival, departure);
  const property = source.property === 'OTHER' ? 'OTHER' : 'MAIN_HOUSE';
  const sourceRuleVersion = Number(source.extraGuestRuleVersion);
  const ruleVersion = sourceRuleVersion === EXTRA_GUEST_RULE_VERSION
    ? EXTRA_GUEST_RULE_VERSION
    : sourceRuleVersion === 2 ? 2 : undefined;
  const legacyAgeModel = ruleVersion === undefined;
  const guests = intOrZero(source.guests);
  const extraGuests = legacyAgeModel ? Math.max(0, intOrZero(source.extraGuests)) : 0;
  const extraGuestsUnder16 = legacyAgeModel ? Math.max(0, intOrZero(source.extraGuestsUnder16)) : 0;
  const totalGuests = legacyAgeModel ? guests + extraGuests + extraGuestsUnder16 : guests;
  const overnightGuests = Math.min(totalGuests, intOrZero(source.overnightGuests));
  const extraGuestUnitPrice = source.extraGuestUnitPrice !== undefined && source.extraGuestUnitPrice !== null && source.extraGuestUnitPrice !== ''
    ? nonNegative(source.extraGuestUnitPrice, 0)
    : DEFAULT_EXTRA_GUEST_PRICE;
  const extraGuestDiscountPercent = Math.min(100, nonNegative(source.extraGuestDiscountPercent, 0));
  let eventStart = normalizeDateKey(source.eventStart);
  let eventEnd = normalizeDateKey(source.eventEnd);
  if (!eventStart || !eventEnd) {
    eventStart = '';
    eventEnd = '';
  }
  if (eventStart && eventEnd && eventStart > eventEnd) {
    throw new QuoteError(400, 'INVALID_EVENT_DATES', 'Arrangemangets slutdatum måste vara efter startdatumet.', {
      eventEnd: 'Slutdatum måste vara efter startdatum.'
    });
  }

  const customer = {
    name: cleanText(customerInput.name ?? source.customerName, 200),
    company: cleanText(customerInput.company ?? source.company, 200),
    email: cleanText(customerInput.email ?? source.email, 320),
    phone: cleanText(customerInput.phone ?? source.phone, 80),
    invoiceAddress: cleanText(customerInput.invoiceAddress ?? source.invoiceAddress, 500)
  };

  const useStandardPricing = source.useStandardPricing === true;
  const addons = normalizeAddons(source.addons);
  const standardVat = normalizeStandardVat(source.standardVat);
  const manualLines = normalizeManualLines(source.manualLines ?? source.lines);

  const quoteData = {
    category,
    eventTitle: cleanText(source.eventTitle, 200),
    quoteDate,
    validUntil,
    customer,
    internalNote: cleanText(source.internalNote, 4000),
    property,
    arrival,
    departure,
    nights,
    guests,
    extraGuests,
    extraGuestsUnder16,
    extraGuestUnitPrice,
    extraGuestDiscountPercent,
    extraGuestRuleVersion: ruleVersion,
    overnightGuests,
    eventStart,
    eventEnd,
    eventDates: cleanText(source.eventDates, 200),
    stayDescription: cleanText(source.stayDescription, 4000),
    useStandardPricing,
    addons,
    standardVat,
    manualLines,
    intro: cleanText(source.intro, 4000),
    description: cleanText(source.description, 8000),
    included: cleanText(source.included, 4000),
    notIncluded: cleanText(source.notIncluded, 4000),
    specialTerms: cleanText(source.specialTerms, 4000),
    importantInfo: cleanText(source.importantInfo, 4000),
    comments: cleanText(source.comments, 4000),
    emailMessage: cleanText(source.emailMessage, 4000)
  };
  return quoteData;
}

function mergeQuoteInput(existing, input) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const merged = {
    ...existing,
    ...source,
    customer: {
      ...(existing.customer ?? {}),
      ...(source.customer && typeof source.customer === 'object' ? source.customer : {})
    }
  };
  if (source.manualLines === undefined && source.lines === undefined) {
    merged.manualLines = existing.manualLines ?? [];
  }
  if (source.addons === undefined) merged.addons = existing.addons ?? {};
  if (source.standardVat === undefined) merged.standardVat = existing.standardVat ?? {};
  return merged;
}

function buildStandardLines(quoteData) {
  const extraState = resolveExtraGuestState(quoteData);
  const vatFor = (id) => {
    const direct = quoteData.standardVat?.[id];
    const entry = direct ?? (id === 'lodgingDiscount' ? quoteData.standardVat?.lodging : undefined);
    return {
      rate: normalizeVatRate(entry?.rate),
      included: entry?.included !== false
    };
  };
  const lines = [];
  let pricing = null;

  if (quoteData.useStandardPricing && quoteData.arrival && quoteData.departure) {
    const linenCount = quoteData.addons?.lakan ? intOrZero(quoteData.addons.linenCount) : 0;
    const result = quote({
      arrival: quoteData.arrival,
      departure: quoteData.departure,
      addons: quoteData.addons,
      guests: Math.max(extraState.totalGuests, linenCount)
    });
    if (!result.incomplete) pricing = result;
  }

  if (pricing) {
    const lodgingVat = vatFor('lodging');
    lines.push({
      id: 'lodging',
      kind: 'lodging',
      label: `Boende (${pricing.nights} ${pricing.nights === 1 ? 'natt' : 'nätter'})`,
      description: '',
      quantity: 1,
      unitPrice: pricing.lodgingBase,
      discountPercent: 0,
      discountAmount: 0,
      amount: pricing.lodgingBase,
      vatRate: lodgingVat.rate,
      vatIncluded: lodgingVat.included,
      showOnQuote: true,
      internalOnly: false,
      included: false,
      source: 'automatic'
    });
    if (pricing.discount && pricing.discountAmount > 0) {
      const discountVat = vatFor('lodgingDiscount');
      lines.push({
        id: 'lodgingDiscount',
        kind: 'discount',
        label: pricing.discount.label || 'Rabatt',
        description: `${pricing.discount.percent} % rabatt på boendet`,
        quantity: 1,
        unitPrice: pricing.discountAmount,
        discountPercent: pricing.discount.percent,
        discountAmount: pricing.discountAmount,
        amount: pricing.discountAmount,
        vatRate: discountVat.rate,
        vatIncluded: discountVat.included,
        showOnQuote: true,
        internalOnly: false,
        included: false,
        source: 'automatic'
      });
    }
  }

  // Extragäster prissätts enligt samma logi-momssats som boendet. Raden
  // läggs till även utan fastställda datum så att formuläret kan visa en
  // preliminär beräkning.
  const extraGuestCount = extraState.extraGuests;
  if (
    quoteData.useStandardPricing &&
    quoteData.property !== 'OTHER' &&
    extraGuestCount > 0
  ) {
    const lodgingVat = vatFor('lodging');
    const unitPrice = Math.max(0, Number(quoteData.extraGuestUnitPrice ?? DEFAULT_EXTRA_GUEST_PRICE) || 0);
    const discountPercent = Math.min(100, Math.max(0, Number(quoteData.extraGuestDiscountPercent) || 0));
    const base = round2(extraGuestCount * unitPrice);
    const discountAmount = round2(base * (discountPercent / 100));
    const amount = round2(Math.max(0, base - discountAmount));
    lines.push({
      id: 'extraGuests',
      kind: 'extraGuest',
      label: `Extragäster (${extraGuestCount} st)`,
      description: `Utöver ${extraState.includedGuests} gäster som ingår i grundpriset`,
      quantity: extraGuestCount,
      unitPrice,
      discountPercent,
      discountAmount,
      amount,
      vatRate: lodgingVat.rate,
      vatIncluded: lodgingVat.included,
      showOnQuote: true,
      internalOnly: false,
      included: amount <= 0,
      source: 'automatic'
    });
  }

  for (const line of pricing?.addonLines ?? []) {
    const vat = vatFor(line.id);
    lines.push({
      id: line.id,
      kind: 'addon',
      label: line.label,
      description: '',
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      discountPercent: 0,
      discountAmount: 0,
      amount: line.amount,
      vatRate: vat.rate,
      vatIncluded: vat.included,
      showOnQuote: true,
      internalOnly: false,
      included: false,
      source: 'automatic'
    });
  }
  return { standard: pricing, lines };
}

function computeQuote(quoteData) {
  const extraState = resolveExtraGuestState(quoteData);
  const { standard, lines: standardLines } = buildStandardLines(quoteData);
  const manualLines = normalizeManualLines(quoteData.manualLines ?? [])
    .map((line) => ({ ...line, source: 'manual' }));
  const lines = [...standardLines, ...manualLines];
  const visible = lines.filter((line) => !line.internalOnly && line.showOnQuote !== false);
  const internal = lines.filter((line) => line.internalOnly === true);
  const totalGuests = extraState.totalGuests;

  const signedAmount = (line) => (
    line.kind === 'discount' ? -Math.abs(numberOrZero(line.amount)) : numberOrZero(line.amount)
  );

  let totalNet = 0;
  let totalVat = 0;
  let totalGross = 0;
  const vatBuckets = new Map();
  const vatMissing = [];
  const vatWarnings = [];
  const rowVat = new Map();
  for (const line of visible) {
    const amount = round2(signedAmount(line));
    let net = amount;
    let vat = 0;
    let gross = amount;
    if (line.vatRate === null || line.vatRate === undefined) {
      vatMissing.push(line.id);
    } else {
      const rate = Number(line.vatRate);
      if (line.vatIncluded) {
        gross = amount;
        net = rate === 0 ? gross : round2(gross / (1 + rate / 100));
        vat = round2(gross - net);
      } else {
        net = amount;
        vat = round2(net * (rate / 100));
        gross = round2(net + vat);
      }
      if (!vatBuckets.has(rate)) vatBuckets.set(rate, { rate, net: 0, vat: 0, gross: 0 });
      const bucket = vatBuckets.get(rate);
      bucket.net = round2(bucket.net + net);
      bucket.vat = round2(bucket.vat + vat);
      bucket.gross = round2(bucket.gross + gross);
      const normalRate = NORMAL_VAT_RATES[line.id];
      if (normalRate !== undefined && rate !== normalRate) {
        vatWarnings.push({
          lineId: line.id,
          label: line.label,
          selectedRate: rate,
          normalRate
        });
      }
    }
    rowVat.set(line.id, { net, vat, gross });
    totalNet = round2(totalNet + net);
    totalVat = round2(totalVat + vat);
    totalGross = round2(totalGross + gross);
  }

  const internalTotal = internal.reduce((sum, line) => sum + signedAmount(line), 0);
  const rows = visible.map((line) => {
    const amounts = rowVat.get(line.id) ?? { net: 0, vat: 0, gross: 0 };
    return {
      id: line.id,
      kind: line.kind,
      label: line.label,
      description: line.description,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      discountPercent: line.discountPercent,
      discountAmount: line.discountAmount,
      amount: round2(signedAmount(line)),
      netAmount: amounts.net,
      vatAmount: amounts.vat,
      grossAmount: amounts.gross,
      vatRate: line.vatRate,
      vatIncluded: line.vatIncluded,
      included: line.included === true || (line.kind === 'free'),
      signedAmount: round2(signedAmount(line)),
      source: line.source === 'automatic' ? 'automatic' : 'manual'
    };
  });
  const vatRows = [...vatBuckets.values()]
    .map((bucket) => ({
      rate: bucket.rate,
      net: round2(bucket.net),
      vat: round2(bucket.vat),
      gross: round2(bucket.gross)
    }))
    .sort((a, b) => a.rate - b.rate);

  const totals = {
    totalNet: round2(totalNet),
    totalVat: round2(totalVat),
    totalGross: round2(totalGross),
    internalTotal: round2(internalTotal),
    vatMissing
  };

  const capacityWarnings = [];
  if (totalGuests > MAX_MAIN_HOUSE_GUESTS) {
    capacityWarnings.push(`Kapacitetsvarning: ${totalGuests} gäster överstiger bokningsflödets gräns på ${MAX_MAIN_HOUSE_GUESTS} gäster. ${INCLUDED_GUESTS} personer ingår i offertens grundpris, men det garanterar inte övernattningsplatser eller arrangemangskapacitet. Kontrollera detta manuellt.`);
  }
  const extraGuestCount = extraState.extraGuests;
  if (extraGuestCount > 0 && quoteData.property === 'OTHER') {
    capacityWarnings.push('Extragäster räknas endast automatiskt för Stora huset / Herrgården. Lägg till eventuella extra gäster som manuella rader.');
  }
  if (extraGuestCount > 0 && !quoteData.useStandardPricing) {
    capacityWarnings.push('Extragäster debiteras endast automatiskt när ordinarie boendeberäkning är vald. Justera manuella rader vid behov.');
  }
  const extraGuestPriceWarning = '';
  const preliminary = Boolean(
    quoteData.useStandardPricing && (!quoteData.arrival || !quoteData.departure)
  );

  const standardTotal = standard ? numberOrZero(standard.total) : 0;
  const nonInternalManual = manualLines.filter((line) => line.internalOnly !== true && line.showOnQuote !== false);
  const hasCustomPricing = !standard || nonInternalManual.length > 0 || extraGuestCount > 0 || quoteData.property === 'OTHER';
  const convertible = Boolean(
    quoteData.arrival &&
    quoteData.departure &&
    quoteData.guests > 0 &&
    standard &&
    quoteData.property !== 'OTHER' &&
    extraGuestCount === 0 &&
    nonInternalManual.length === 0 &&
    Math.abs(totals.totalGross - standardTotal) < 0.5
  );
  let conversionBlockReason = '';
  if (!quoteData.arrival || !quoteData.departure) {
    conversionBlockReason = 'Offerten saknar fastställda datum. Ange datum innan en bokning kan skapas.';
  } else if (!quoteData.guests) {
    conversionBlockReason = 'Offerten saknar antal gäster.';
  } else if (extraGuestCount > 0) {
    conversionBlockReason = 'Offerten innehåller extragäster med särskild prissättning som inte kan översättas automatiskt till ordinarie bokningspris. Hantera bokningen manuellt.';
  } else if (quoteData.property === 'OTHER' || !standard || nonInternalManual.length > 0) {
    conversionBlockReason = 'Offerten innehåller manuella paketpriser eller specialtjänster som inte kan översättas automatiskt till ordinarie bokningspris. Hantera bokningen manuellt.';
  } else if (Math.abs(totals.totalGross - standardTotal) >= 0.5) {
    conversionBlockReason = 'Offertens totalbelopp skiljer sig från ordinarie bokningsberäkning. Hantera bokningen manuellt.';
  }

  return {
    standard,
    standardLines,
    manualLines,
    lines,
    visible,
    internal,
    rows,
    vatRows,
    totals,
    vatMissing,
    vatWarnings,
    capacityWarnings,
    extraGuestPriceWarning,
    preliminary,
    totalGuests,
    includedGuests: extraState.includedGuests,
    extraGuests: extraState.extraGuests,
    extraGuestsUnder16: extraState.extraGuestsUnder16,
    legacyExtraGuestRule: extraState.legacy,
    needsExtraGuestReview: extraState.legacy && (quoteData.status === 'DRAFT' || quoteData.status === 'READY_TO_SEND'),
    property: quoteData.property === 'OTHER' ? 'OTHER' : 'MAIN_HOUSE',
    hasCustomPricing,
    convertible,
    conversionBlockReason
  };
}

function validateQuoteForSend(quoteData, computed) {
  const fields = {};
  if (!quoteData.customer?.name) fields.customerName = 'Kundens namn krävs.';
  if (!quoteData.customer?.email || !EMAIL_PATTERN.test(quoteData.customer.email)) {
    fields.customerEmail = 'En giltig e-postadress krävs.';
  }
  if (computed.rows.length === 0) {
    fields.lines = 'Minst en synlig prisrad krävs.';
  }
  for (const row of computed.rows) {
    if (!row.label) fields[`line_${row.id}_label`] = 'Prisraden saknar namn.';
    if (row.vatRate === null || row.vatRate === undefined) {
      fields[`line_${row.id}_vatRate`] = 'Momssats måste väljas för alla synliga rader.';
    }
    if (!Number.isFinite(row.quantity) || row.quantity < 0) fields[`line_${row.id}_quantity`] = 'Ogiltigt antal.';
    if (!Number.isFinite(row.unitPrice) || row.unitPrice < 0) fields[`line_${row.id}_unitPrice`] = 'Ogiltigt pris.';
  }
  if (!isDateKey(quoteData.quoteDate)) fields.quoteDate = 'Offertdatum krävs.';
  if (!isDateKey(quoteData.validUntil)) fields.validUntil = 'Giltighetstid krävs.';
  if (isDateKey(quoteData.quoteDate) && isDateKey(quoteData.validUntil) && quoteData.validUntil < quoteData.quoteDate) {
    fields.validUntil = 'Giltighetstiden måste vara efter offertdatumet.';
  }
  if (isDateKey(quoteData.arrival) && isDateKey(quoteData.departure) && quoteData.departure <= quoteData.arrival) {
    fields.departure = 'Avresedatum måste vara efter ankomstdatum.';
  }
  if (quoteData.useStandardPricing && !computed.standard && computed.rows.length === 0) {
    fields.lines = 'Ange datum för ordinarie boendeberäkning eller lägg till prisrader.';
  }
  const errors = Object.values(fields);
  return { ok: errors.length === 0, fields, errors };
}

function effectiveStatus(quoteData, now = new Date()) {
  const status = STATUS_LABEL.has(quoteData.status) ? quoteData.status : 'DRAFT';
  if (status === 'SENT' && isDateKey(quoteData.validUntil) && quoteData.validUntil < todayKey(now)) {
    return 'EXPIRED';
  }
  return status;
}

function statusLabel(status) {
  return STATUS_LABEL.get(status) ?? 'Utkast';
}

function categoryLabel(category) {
  return CATEGORY_LABEL.get(category) ?? 'Annat / egen beskrivning';
}

function quoteNumberFor(year, sequence) {
  return `OFF-${year}-${String(sequence).padStart(3, '0')}`;
}

function parseQuoteSequence(quoteNumber) {
  const match = /^OFF-(\d{4})-(\d+)$/.exec(String(quoteNumber ?? ''));
  if (!match) return { year: 0, sequence: 0 };
  return { year: Number(match[1]), sequence: Number(match[2]) };
}

function formatQuoteAmount(value) {
  return formatMoney(numberOrZero(value));
}

function formatQuoteDate(dateKey, fallback = 'Ej fastställt') {
  return formatDateText(dateKey, fallback);
}

function quoteDocumentData(quoteData, computed) {
  return {
    quoteNumber: quoteData.quoteNumber,
    version: quoteData.version,
    status: quoteData.status,
    statusLabel: statusLabel(quoteData.status),
    category: quoteData.category,
    categoryLabel: categoryLabel(quoteData.category),
    eventTitle: quoteData.eventTitle,
    quoteDate: quoteData.quoteDate,
    quoteDateText: formatQuoteDate(quoteData.quoteDate, ''),
    validUntil: quoteData.validUntil,
    validUntilText: formatQuoteDate(quoteData.validUntil, ''),
    customer: quoteData.customer,
    arrival: quoteData.arrival,
    departure: quoteData.departure,
    arrivalText: formatQuoteDate(quoteData.arrival, 'Ej fastställt'),
    departureText: formatQuoteDate(quoteData.departure, 'Ej fastställt'),
    nights: quoteData.nights,
    property: quoteData.property === 'OTHER' ? 'OTHER' : 'MAIN_HOUSE',
    guests: computed.includedGuests ?? quoteData.guests,
    extraGuests: computed.extraGuests ?? 0,
    extraGuestsUnder16: computed.extraGuestsUnder16 ?? 0,
    includedGuests: computed.includedGuests ?? INCLUDED_GUESTS,
    totalGuests: computed.totalGuests ?? Math.max(0, Number(quoteData.guests) || 0),
    legacyExtraGuestRule: computed.legacyExtraGuestRule === true,
    needsExtraGuestReview: computed.needsExtraGuestReview === true,
    extraGuestUnitPrice: Math.max(0, Number(quoteData.extraGuestUnitPrice ?? DEFAULT_EXTRA_GUEST_PRICE) || 0),
    extraGuestDiscountPercent: Math.max(0, Number(quoteData.extraGuestDiscountPercent) || 0),
    overnightGuests: quoteData.overnightGuests,
    preliminary: Boolean(computed.preliminary),
    vatWarnings: computed.vatWarnings ?? [],
    capacityWarnings: computed.capacityWarnings ?? [],
    extraGuestPriceWarning: computed.extraGuestPriceWarning ?? '',
    eventStart: quoteData.eventStart,
    eventEnd: quoteData.eventEnd,
    eventStartText: formatQuoteDate(quoteData.eventStart, ''),
    eventEndText: formatQuoteDate(quoteData.eventEnd, ''),
    eventDates: quoteData.eventDates,
    stayDescription: quoteData.stayDescription,
    intro: quoteData.intro,
    description: quoteData.description,
    included: quoteData.included,
    notIncluded: quoteData.notIncluded,
    specialTerms: quoteData.specialTerms,
    importantInfo: quoteData.importantInfo,
    comments: quoteData.comments,
    rows: computed.rows,
    vatRows: computed.vatRows,
    totals: computed.totals,
    standard: computed.standard,
    internalTotal: computed.totals.internalTotal
  };
}

module.exports = {
  QUOTE_STATUSES,
  QUOTE_CATEGORIES,
  VAT_RATES,
  MANUAL_LINE_KINDS,
  QUOTE_TEMPLATE_VERSION,
  QUOTE_VALID_DAYS,
  MAX_MAIN_HOUSE_GUESTS,
  INCLUDED_GUESTS,
  DEFAULT_EXTRA_GUEST_PRICE,
  EXTRA_GUEST_RULE_VERSION,
  NORMAL_VAT_RATES,
  STANDARD_VAT_LINES,
  QuoteError,
  STATUS_LABEL,
  cleanText,
  isDateKey,
  addDays,
  nightsBetween,
  normalizeQuoteInput,
  mergeQuoteInput,
  computeQuote,
  validateQuoteForSend,
  effectiveStatus,
  statusLabel,
  categoryLabel,
  quoteNumberFor,
  parseQuoteSequence,
  buildStandardLines,
  formatQuoteAmount,
  formatQuoteDate,
  quoteDocumentData,
  round2
};

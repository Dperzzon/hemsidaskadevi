'use strict';

const crypto = require('node:crypto');
const { loadRules } = require('../../booking/rules');
const { buildOutboxRecord, EMAIL_PATTERN } = require('../../booking/outbox');
const { buildStandaloneQuoteModel, filenameFor, DOCUMENT_KINDS } = require('../documents/model');
const { renderPdf } = require('../documents/pdf');
const { todayKey } = require('../domain');
const { buildQuoteEmail } = require('./email');
const { sha256, validateAttachmentSize } = require('./attachments');
const {
  QUOTE_STATUSES,
  QUOTE_TEMPLATE_VERSION,
  QUOTE_VALID_DAYS,
  QuoteError,
  cleanText,
  isDateKey,
  addDays,
  normalizeQuoteInput,
  mergeQuoteInput,
  computeQuote,
  validateQuoteForSend,
  effectiveStatus,
  statusLabel,
  categoryLabel,
  parseQuoteSequence,
  formatQuoteDate
} = require('./model');

const MAX_QUOTE_BYTES = 32000;
const MAX_SNAPSHOT_BYTES = 48000;
const STATUS_CODES = new Set(QUOTE_STATUSES.map((item) => item.code));

function actorOf(principal) {
  return {
    id: cleanText(principal?.email ?? principal?.id ?? 'system', 200),
    name: cleanText(principal?.name ?? principal?.email ?? 'Okänd', 200)
  };
}

function maskEmail(address) {
  const text = String(address ?? '');
  const at = text.indexOf('@');
  if (at <= 0) return '***';
  return `${text.slice(0, 1)}***${text.slice(at)}`;
}

function byteLength(value) {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

function assertStoredSize(quoteData) {
  if (byteLength(quoteData) > MAX_QUOTE_BYTES) {
    throw new QuoteError(413, 'QUOTE_TOO_LARGE', 'Offerten är för stor för att sparas. Korta ned texterna eller minska antalet prisrader.');
  }
}

function assertSnapshotSize(snapshot) {
  if (byteLength(snapshot) > MAX_SNAPSHOT_BYTES) {
    throw new QuoteError(413, 'QUOTE_SNAPSHOT_TOO_LARGE', 'Offerten är för stor för att sparas som skickad version. Korta ned texterna.');
  }
}

function compactComputed(computed) {
  return {
    rows: computed.rows,
    vatRows: computed.vatRows,
    totals: computed.totals,
    vatMissing: computed.vatMissing,
    standard: computed.standard
      ? { priceVersion: computed.standard.priceVersion ?? '', total: computed.standard.total }
      : null,
    vatWarnings: computed.vatWarnings ?? [],
    capacityWarnings: computed.capacityWarnings ?? [],
    extraGuestPriceWarning: computed.extraGuestPriceWarning ?? '',
    preliminary: computed.preliminary === true,
    totalGuests: computed.totalGuests ?? 0,
    includedGuests: computed.includedGuests ?? 0,
    extraGuests: computed.extraGuests ?? 0,
    extraGuestsUnder16: computed.extraGuestsUnder16 ?? 0,
    legacyExtraGuestRule: computed.legacyExtraGuestRule === true,
    needsExtraGuestReview: computed.needsExtraGuestReview === true,
    property: computed.property ?? 'MAIN_HOUSE',
    hasCustomPricing: computed.hasCustomPricing,
    convertible: computed.convertible,
    conversionBlockReason: computed.conversionBlockReason
  };
}

const DEFAULT_QUOTE_EMAIL_MESSAGE = [
  'Hej!',
  '',
  'Tack för ert intresse för Skadevi Herrgård.',
  '',
  'Bifogat hittar ni vår offert med förslag och priser utifrån era önskemål.',
  '',
  'Hör gärna av er om ni har frågor eller vill justera något i upplägget.',
  '',
  'Vi hoppas få välkomna er till Skadevi Herrgård!',
  '',
  'Vänliga hälsningar,',
  'Skadevi Herrgård'
].join('\n');

function defaultSubject(quoteNumber) {
  return `Er offert från Skadevi Herrgård – ${quoteNumber}`;
}

function defaultMessage(quoteData) {
  return cleanText(quoteData.emailMessage, 4000) || DEFAULT_QUOTE_EMAIL_MESSAGE;
}

function recipientFor(quoteData, override) {
  const value = cleanText(override, 320) || cleanText(quoteData.customer?.email, 320);
  if (!value || !EMAIL_PATTERN.test(value)) {
    throw new QuoteError(422, 'INVALID_RECIPIENT', 'Ange en giltig mottagaradress innan offerten skickas.', {
      to: 'En giltig e-postadress krävs.'
    });
  }
  return value;
}

function recipientHash(address) {
  return crypto.createHash('sha256').update(String(address).toLowerCase()).digest('hex').slice(0, 10);
}

function outboxVersionOf(row) {
  const match = /-v(\d+)-/i.exec(String(row?.idempotencyKey ?? row?.RowKey ?? ''));
  return match ? Number(match[1]) : 0;
}

function isSameRecipient(row, recipient) {
  return String(row?.mailTo ?? '').trim().toLowerCase() === String(recipient).trim().toLowerCase();
}

async function renderQuotePdfBuffer(quoteData, computed, options = {}) {
  const model = buildStandaloneQuoteModel(quoteData, computed, {
    now: options.now ?? new Date(),
    terms: options.terms ?? '',
    termsVersion: options.termsVersion ?? '',
    templateVersion: options.templateVersion ?? QUOTE_TEMPLATE_VERSION,
    availability: options.availability,
    ...(options.draft !== undefined ? { draft: options.draft } : {})
  });
  const buffer = await renderPdf(model, { now: options.now });
  return { model, buffer };
}

function attachmentBlobName(quoteNumber, version, hash) {
  return `quotes/${quoteNumber}/v${version}-${hash.slice(0, 12)}.pdf.b64`;
}

function canDeletePermanently(quote) {
  return quote?.archived !== true &&
    Number(quote?.lastSentVersion || 0) === 0 &&
    ['DRAFT', 'READY_TO_SEND'].includes(quote?.status);
}

function listItemFor(quote, now) {
  const computed = computeQuote(quote);
  const effective = effectiveStatus(quote, now);
  return {
    quoteNumber: quote.quoteNumber,
    archived: quote.archived === true,
    archivedAt: quote.archivedAt ?? '',
    archivedBy: quote.archivedBy ?? '',
    deletable: canDeletePermanently(quote),
    status: effective,
    statusLabel: statusLabel(effective),
    storedStatus: quote.status,
    category: quote.category,
    categoryLabel: categoryLabel(quote.category),
    customerName: quote.customer?.name ?? '',
    customerCompany: quote.customer?.company ?? '',
    customerEmailMasked: maskEmail(quote.customer?.email ?? ''),
    quoteDate: quote.quoteDate,
    validUntil: quote.validUntil,
    quoteDateText: formatQuoteDate(quote.quoteDate, ''),
    validUntilText: formatQuoteDate(quote.validUntil, ''),
    arrival: quote.arrival,
    departure: quote.departure,
    arrivalText: formatQuoteDate(quote.arrival, ''),
    departureText: formatQuoteDate(quote.departure, ''),
    total: computed.totals.totalGross,
    version: quote.version,
    lastSentVersion: quote.lastSentVersion,
    createdAt: quote.createdAt,
    createdBy: quote.createdBy,
    updatedAt: quote.updatedAt,
    updatedBy: quote.updatedBy,
    sentAt: quote.sentAt,
    sentBy: quote.sentBy,
    linkedBookingReference: quote.linkedBookingReference ?? '',
    convertible: computed.convertible,
    conversionBlockReason: computed.conversionBlockReason,
    hasCustomPricing: computed.hasCustomPricing,
    quote
  };
}

async function listQuotes(repository, filters = {}, options = {}) {
  const now = options.now ?? new Date();
  const rows = await repository.listQuotes();
  const q = cleanText(filters.q, 200).toLowerCase();
  const status = cleanText(filters.status, 40).toUpperCase() || 'ALL';
  const category = cleanText(filters.category, 40).toUpperCase() || 'ALL';
  const archivedOnly = filters.archived === true || filters.archived === '1' || filters.archived === 'true';
  const allItems = rows.map((quote) => listItemFor(quote, now));
  const archivedCount = allItems.filter((item) => item.archived).length;
  const activeCount = allItems.length - archivedCount;
  let items = allItems.filter((item) => (archivedOnly ? item.archived : !item.archived));
  if (q) {
    items = items.filter((item) => {
      const haystack = [
        item.quoteNumber,
        item.customerName,
        item.customerCompany,
        item.customerEmailMasked,
        item.quoteDate,
        item.validUntil,
        item.arrival,
        item.departure,
        item.linkedBookingReference,
        item.quoteDateText,
        item.validUntilText
      ].join(' ').toLowerCase();
      return haystack.includes(q);
    });
  }
  if (status !== 'ALL') items = items.filter((item) => item.status === status);
  if (category !== 'ALL') items = items.filter((item) => item.category === category);
  const sort = cleanText(filters.sort, 40) || 'updated';
  const dir = cleanText(filters.dir, 8) === 'asc' ? 1 : -1;
  const sortValue = (item) => {
    if (sort === 'quoteDate') return item.quoteDate || '';
    if (sort === 'total') return item.total;
    if (sort === 'created') return item.createdAt || '';
    if (sort === 'customer') return item.customerName.toLowerCase();
    return item.updatedAt || item.createdAt || '';
  };
  items.sort((a, b) => {
    const left = sortValue(a);
    const right = sortValue(b);
    if (typeof left === 'number' && typeof right === 'number') return (left - right) * dir;
    return String(left).localeCompare(String(right), 'sv') * dir;
  });
  const counts = {};
  for (const item of allItems.filter((entry) => (archivedOnly ? entry.archived : !entry.archived))) {
    counts[item.status] = (counts[item.status] ?? 0) + 1;
  }
  return {
    quotes: items,
    totalCount: items.length,
    counts,
    archivedCount,
    activeCount,
    archivedOnly
  };
}

async function getQuoteRaw(repository, quoteNumber) {
  const raw = await repository.getQuote(quoteNumber);
  if (!raw) {
    throw new QuoteError(404, 'QUOTE_NOT_FOUND', `Offerten ${quoteNumber} hittades inte.`);
  }
  return raw;
}

async function getQuoteDetail(repository, quoteNumber, options = {}) {
  const now = options.now ?? new Date();
  const raw = await getQuoteRaw(repository, quoteNumber);
  const quote = raw.quote;
  const computed = computeQuote(quote);
  const [versions, history, outbox] = await Promise.all([
    repository.listQuoteVersions ? repository.listQuoteVersions(quoteNumber).catch(() => []) : [],
    repository.listHistory ? repository.listHistory(quoteNumber).catch(() => []) : [],
    repository.listOutbox ? repository.listOutbox(quoteNumber).catch(() => []) : []
  ]);
  const availability = await quoteAvailability(repository, quote, options);
  return {
    raw,
    quote,
    computed,
    versions,
    history,
    outbox,
    availability,
    item: listItemFor(quote, now),
    effectiveStatus: effectiveStatus(quote, now)
  };
}

async function createQuote(repository, principal, body, options = {}) {
  const now = options.now ?? new Date();
  const actor = actorOf(principal);
  if (options.idempotencyKey) {
    const existing = await repository.listQuotes();
    const duplicate = existing.find((quote) => quote.createKey === options.idempotencyKey);
    if (duplicate) return { quote: duplicate, duplicate: true };
  }
  const normalized = normalizeQuoteInput({ ...body, extraGuestRuleVersion: 3 }, { now });
  const year = Number(normalized.quoteDate.slice(0, 4)) || now.getUTCFullYear();
  const quoteNumber = await repository.nextQuoteNumber(year);
  const { year: parsedYear, sequence } = parseQuoteSequence(quoteNumber);
  const timestamp = now.toISOString();
  const quoteData = {
    ...normalized,
    quoteNumber,
    year: parsedYear || year,
    sequence,
    status: 'DRAFT',
    statusReason: '',
    statusChangedBy: '',
    statusChangedAt: '',
    version: 1,
    lastSentVersion: 0,
    sentAt: '',
    sentBy: '',
    lastSentSubject: '',
    lastSentMessage: '',
    createdAt: timestamp,
    createdBy: actor.name,
    updatedAt: timestamp,
    updatedBy: actor.name,
    linkedBookingReference: '',
    linkedBookingAt: '',
    templateVersion: QUOTE_TEMPLATE_VERSION,
    extraGuestRuleVersion: 3,
    createKey: cleanText(options.idempotencyKey, 120)
  };
  assertStoredSize(quoteData);
  const computed = computeQuote(quoteData);
  const saved = await repository.createQuote(quoteNumber, quoteData);
  await safeAppendHistory(repository, {
    idempotencyKey: `history-${quoteNumber}-created`,
    reference: quoteNumber,
    action: 'QUOTE_CREATED',
    fromStatus: '',
    toStatus: 'DRAFT',
    changes: JSON.stringify({
      quoteNumber,
      category: quoteData.category,
      customer: maskEmail(quoteData.customer.email),
      total: computed.totals.totalGross
    }),
    reason: 'Ny fristående offert skapad.',
    actorId: actor.id,
    actorName: actor.name,
    correlationId: `quote-${quoteNumber}-created`,
    at: timestamp
  });
  return { quote: saved.quote ?? quoteData, duplicate: false };
}

async function updateQuote(repository, principal, quoteNumber, body = {}, options = {}) {
  const now = options.now ?? new Date();
  const actor = actorOf(principal);
  const raw = await getQuoteRaw(repository, quoteNumber);
  const existing = raw.quote;
  const merged = mergeQuoteInput(existing, body);
  const normalized = normalizeQuoteInput(merged, { now });
  const wasSent = Number(existing.lastSentVersion || 0) > 0;
  const needsNewVersion = wasSent && (
    ['SENT', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'SUPERSEDED'].includes(existing.status) ||
    Number(existing.version || 1) <= Number(existing.lastSentVersion || 0)
  );
  const version = needsNewVersion
    ? Number(existing.lastSentVersion || 0) + 1
    : Number(existing.version || 1);
  const status = needsNewVersion
    ? 'DRAFT'
    : (existing.status === 'READY_TO_SEND' ? 'DRAFT' : existing.status);
  const timestamp = now.toISOString();
  const updated = {
    ...normalized,
    quoteNumber: existing.quoteNumber,
    year: existing.year,
    sequence: existing.sequence,
    status,
    statusReason: needsNewVersion ? 'Ny arbetsversion efter ändring av tidigare skickad offert.' : existing.statusReason,
    statusChangedBy: needsNewVersion ? actor.name : existing.statusChangedBy,
    statusChangedAt: needsNewVersion ? timestamp : existing.statusChangedAt,
    version,
    lastSentVersion: existing.lastSentVersion,
    sentAt: existing.sentAt,
    sentBy: existing.sentBy,
    lastSentSubject: existing.lastSentSubject,
    lastSentMessage: existing.lastSentMessage,
    createdAt: existing.createdAt,
    createdBy: existing.createdBy,
    updatedAt: timestamp,
    updatedBy: actor.name,
    linkedBookingReference: existing.linkedBookingReference ?? '',
    linkedBookingAt: existing.linkedBookingAt ?? '',
    templateVersion: existing.templateVersion || QUOTE_TEMPLATE_VERSION,
    createKey: existing.createKey ?? ''
  };
  assertStoredSize(updated);
  const ifMatch = cleanText(options.expectedEtag, 500) || raw.etag;
  let saved;
  try {
    saved = await repository.updateQuote(quoteNumber, updated, { ifMatch });
  } catch (error) {
    if (error?.status === 412 || error?.code === 'CONFLICT') {
      throw new QuoteError(409, 'QUOTE_CONFLICT', 'Offerten har ändrats av någon annan. Ladda om sidan och försök igen.');
    }
    throw error;
  }
  const computed = computeQuote(updated);
  await safeAppendHistory(repository, {
    idempotencyKey: `history-${quoteNumber}-updated-${Date.now().toString(36)}`,
    reference: quoteNumber,
    action: 'QUOTE_UPDATED',
    fromStatus: existing.status,
    toStatus: updated.status,
    changes: JSON.stringify({
      versionFrom: existing.version,
      versionTo: updated.version,
      statusFrom: existing.status,
      statusTo: updated.status,
      total: computed.totals.totalGross
    }),
    reason: needsNewVersion ? 'Offerten redigerad; ny arbetsversion skapad.' : 'Offerten uppdaterad.',
    actorId: actor.id,
    actorName: actor.name,
    correlationId: `quote-${quoteNumber}-updated`,
    at: timestamp
  });
  return { quote: saved?.quote ?? updated, etag: saved?.etag ?? '', duplicate: false };
}

async function changeQuoteStatus(repository, principal, quoteNumber, body = {}, options = {}) {
  const now = options.now ?? new Date();
  const actor = actorOf(principal);
  const raw = await getQuoteRaw(repository, quoteNumber);
  const quote = raw.quote;
  const nextStatus = cleanText(body.status, 40).toUpperCase();
  const reason = cleanText(body.reason, 500);
  if (!STATUS_CODES.has(nextStatus)) {
    throw new QuoteError(400, 'INVALID_STATUS', 'Ogiltig offertstatus.');
  }
  if (!reason) {
    throw new QuoteError(400, 'REASON_REQUIRED', 'En motivering krävs för att ändra status.', { reason: 'Motivering krävs.' });
  }
  if (nextStatus === 'SENT' && !Number(quote.lastSentVersion || 0)) {
    throw new QuoteError(409, 'SENT_REQUIRES_EMAIL', 'Statusen Skickad sätts endast när offerten skickas via mejl.');
  }
  if (nextStatus === 'READY_TO_SEND') {
    const computed = computeQuote(quote);
    const rules = options.rules ?? await loadRules(options);
    const validation = validateQuoteForSend(quote, computed, rules);
    if (!validation.ok) {
      throw new QuoteError(422, 'QUOTE_NOT_READY', 'Offerten är inte klar att skicka. Kontrollera markerade fält.', validation.fields);
    }
  }
  const timestamp = now.toISOString();
  const updated = {
    ...quote,
    status: nextStatus,
    statusReason: reason,
    statusChangedBy: actor.name,
    statusChangedAt: timestamp,
    updatedAt: timestamp,
    updatedBy: actor.name
  };
  const ifMatch = cleanText(options.expectedEtag, 500) || raw.etag;
  let saved;
  try {
    saved = await repository.updateQuote(quoteNumber, updated, { ifMatch });
  } catch (error) {
    if (error?.status === 412 || error?.code === 'CONFLICT') {
      throw new QuoteError(409, 'QUOTE_CONFLICT', 'Offerten har ändrats av någon annan. Ladda om sidan och försök igen.');
    }
    throw error;
  }
  await safeAppendHistory(repository, {
    idempotencyKey: `history-${quoteNumber}-status-${Date.now().toString(36)}`,
    reference: quoteNumber,
    action: 'QUOTE_STATUS_CHANGED',
    fromStatus: quote.status,
    toStatus: nextStatus,
    changes: JSON.stringify({ from: quote.status, to: nextStatus }),
    reason,
    actorId: actor.id,
    actorName: actor.name,
    correlationId: `quote-${quoteNumber}-status`,
    at: timestamp
  });
  return { quote: saved?.quote ?? updated, etag: saved?.etag ?? '' };
}

async function duplicateQuote(repository, principal, quoteNumber, options = {}) {
  const now = options.now ?? new Date();
  const raw = await getQuoteRaw(repository, quoteNumber);
  const source = raw.quote;
  const today = todayKey(now);
  const year = Number(today.slice(0, 4));
  const newNumber = await repository.nextQuoteNumber(year);
  const { year: parsedYear, sequence } = parseQuoteSequence(newNumber);
  const timestamp = now.toISOString();
  const actor = actorOf(principal);
  const copy = {
    ...source,
    quoteNumber: newNumber,
    year: parsedYear || year,
    sequence,
    status: 'DRAFT',
    statusReason: `Duplicerad från ${quoteNumber}.`,
    statusChangedBy: actor.name,
    statusChangedAt: timestamp,
    version: 1,
    lastSentVersion: 0,
    sentAt: '',
    sentBy: '',
    lastSentSubject: '',
    lastSentMessage: '',
    quoteDate: today,
    validUntil: addDays(today, QUOTE_VALID_DAYS),
    createdAt: timestamp,
    createdBy: actor.name,
    updatedAt: timestamp,
    updatedBy: actor.name,
    linkedBookingReference: '',
    linkedBookingAt: '',
    templateVersion: QUOTE_TEMPLATE_VERSION,
    createKey: ''
  };
  assertStoredSize(copy);
  const saved = await repository.createQuote(newNumber, copy);
  await safeAppendHistory(repository, {
    idempotencyKey: `history-${newNumber}-duplicated`,
    reference: newNumber,
    action: 'QUOTE_DUPLICATED',
    fromStatus: '',
    toStatus: 'DRAFT',
    changes: JSON.stringify({ sourceQuoteNumber: quoteNumber }),
    reason: `Offert duplicerad från ${quoteNumber}.`,
    actorId: actor.id,
    actorName: actor.name,
    correlationId: `quote-${newNumber}-duplicated`,
    at: timestamp
  });
  return { quote: saved?.quote ?? copy };
}

async function deleteOrArchiveQuote(repository, principal, quoteNumber, options = {}) {
  const now = options.now ?? new Date();
  const actor = actorOf(principal);
  const raw = await getQuoteRaw(repository, quoteNumber);
  const quote = raw.quote;
  const timestamp = now.toISOString();
  if (quote.archived === true) {
    return {
      action: 'ARCHIVED',
      alreadyArchived: true,
      quoteNumber,
      archivedAt: quote.archivedAt ?? '',
      archivedBy: quote.archivedBy ?? ''
    };
  }

  if (canDeletePermanently(quote)) {
    if (typeof repository.deleteQuote !== 'function') {
      throw new QuoteError(503, 'QUOTE_DELETE_UNSUPPORTED', 'Permanent borttagning stöds inte av lagringslagret.');
    }
    try {
      await repository.deleteQuote(quoteNumber, { ifMatch: raw.etag });
    } catch (error) {
      if (error?.status === 412 || error?.code === 'CONFLICT') {
        throw new QuoteError(409, 'QUOTE_CONFLICT', 'Offerten har ändrats av någon annan. Ladda om sidan och försök igen.');
      }
      if (error?.status === 404) {
        throw new QuoteError(404, 'QUOTE_NOT_FOUND', `Offerten ${quoteNumber} hittades inte.`);
      }
      throw error;
    }
    if (typeof repository.deleteQuoteVersions === 'function') {
      try {
        await repository.deleteQuoteVersions(quoteNumber);
      } catch {
        // Eventuella kvarlämnade utkastversioner städas av livscykelhanteringen.
      }
    }
    const computed = computeQuote(quote);
    await safeAppendHistory(repository, {
      idempotencyKey: `history-${quoteNumber}-deleted`,
      reference: quoteNumber,
      action: 'QUOTE_DELETED',
      fromStatus: quote.status,
      toStatus: 'DELETED',
      changes: JSON.stringify({
        quoteNumber,
        status: quote.status,
        customer: maskEmail(quote.customer?.email ?? ''),
        total: computed.totals.totalGross,
        lastSentVersion: Number(quote.lastSentVersion || 0)
      }),
      reason: 'Utkast raderat permanent av Owner.',
      actorId: actor.id,
      actorName: actor.name,
      correlationId: `quote-${quoteNumber}-deleted`,
      at: timestamp
    });
    return { action: 'DELETED', quoteNumber };
  }

  const updated = {
    ...quote,
    archived: true,
    archivedAt: timestamp,
    archivedBy: actor.name,
    updatedAt: timestamp,
    updatedBy: actor.name
  };
  let saved;
  try {
    saved = await repository.updateQuote(quoteNumber, updated, { ifMatch: raw.etag });
  } catch (error) {
    if (error?.status === 412 || error?.code === 'CONFLICT') {
      throw new QuoteError(409, 'QUOTE_CONFLICT', 'Offerten har ändrats av någon annan. Ladda om sidan och försök igen.');
    }
    throw error;
  }
  const computed = computeQuote(quote);
  await safeAppendHistory(repository, {
    idempotencyKey: `history-${quoteNumber}-archived`,
    reference: quoteNumber,
    action: 'QUOTE_ARCHIVED',
    fromStatus: quote.status,
    toStatus: quote.status,
    changes: JSON.stringify({
      archived: true,
      archivedAt: timestamp,
      archivedBy: actor.name,
      status: quote.status,
      lastSentVersion: Number(quote.lastSentVersion || 0),
      total: computed.totals.totalGross
    }),
    reason: 'Offert arkiverad istället för raderad. Historik och underlag bevaras.',
    actorId: actor.id,
    actorName: actor.name,
    correlationId: `quote-${quoteNumber}-archived`,
    at: timestamp
  });
  return {
    action: 'ARCHIVED',
    quoteNumber,
    archivedAt: timestamp,
    archivedBy: actor.name,
    quote: saved?.quote ?? updated
  };
}

async function quoteAvailability(repository, quote, options = {}) {
  const note = 'Tillgängligheten kan förändras fram till faktisk bokningsbekräftelse.';
  if (!isDateKey(quote.arrival) || !isDateKey(quote.departure)) {
    return {
      status: 'no_dates',
      label: 'Datum ej fastställda',
      message: `Inga fastställda datum. Tillgängligheten kan kontrolleras när datum har angetts. ${note}`,
      note,
      conflicts: []
    };
  }
  let internal;
  try {
    internal = await repository.listCalendar(quote.arrival, quote.departure);
  } catch {
    return {
      status: 'unknown',
      label: 'Tillgängligheten kunde inte verifieras',
      message: `Intern kalender kunde inte kontrolleras. Kontrollera manuellt innan bokning. ${note}`,
      note,
      conflicts: []
    };
  }
  const conflicts = (internal ?? [])
    .filter((row) => row && row.reference && row.reference !== quote.linkedBookingReference)
    .map((row) => ({ night: row.night, source: 'INTERNAL', reference: row.reference }));
  if (conflicts.length) {
    return {
      status: 'conflict',
      label: 'Kan vara upptagen',
      message: `Intern kalender visar upptagna nätter: ${conflicts.map((item) => item.night).join(', ')}. Kontrollera innan bokning. ${note}`,
      note,
      conflicts
    };
  }
  if (typeof options.availabilityHandler === 'function') {
    try {
      const query = new URLSearchParams({ start: quote.arrival, end: quote.departure });
      const result = await options.availabilityHandler({ query }, {}, options.availability ?? {});
      if (result?.status === 200 && Array.isArray(result.jsonBody?.blocked)) {
        const blocked = result.jsonBody.blocked;
        if (blocked.length) {
          return {
            status: 'conflict',
            label: 'Kan vara upptagen',
            message: `Airbnb-kalendern visar upptagna nätter: ${blocked.join(', ')}. Kontrollera innan bokning. ${note}`,
            note,
            conflicts: blocked.map((night) => ({ night, source: 'AIRBNB' }))
          };
        }
        return {
          status: 'available',
          label: 'Ingen konflikt hittades vid kontrollen',
          message: `Ingen intern konflikt eller Airbnb-blockering hittades vid kontrollen. ${note}`,
          note,
          conflicts: []
        };
      }
      if (options.requireAirbnbCheck !== false) {
        return {
          status: 'unknown',
          label: 'Tillgängligheten kunde inte verifieras',
          message: `Airbnb-kalendern kunde inte verifieras (${result?.status ?? 'okänt'}). Kontrollera manuellt innan bokning. ${note}`,
          note,
          conflicts: []
        };
      }
      return {
        status: 'available',
        label: 'Ingen intern konflikt hittades vid kontrollen',
        message: `Ingen intern konflikt hittades. Airbnb-kontroll är inte aktiverad i denna miljö. ${note}`,
        note,
        conflicts: []
      };
    } catch {
      return {
        status: 'unknown',
        label: 'Tillgängligheten kunde inte verifieras',
        message: `Airbnb-kontrollen misslyckades. Kontrollera manuellt innan bokning. ${note}`,
        note,
        conflicts: []
      };
    }
  }
  if (options.requireAirbnbCheck === false) {
    return {
      status: 'available',
      label: 'Ingen intern konflikt hittades vid kontrollen',
      message: `Ingen intern konflikt hittades. ${note}`,
      note,
      conflicts: []
    };
  }
  return {
    status: 'unknown',
    label: 'Tillgängligheten kunde inte verifieras',
    message: `Airbnb-kontroll är inte konfigurerad. Kontrollera manuellt innan bokning. ${note}`,
    note,
    conflicts: []
  };
}

async function sendQuote(repository, principal, quoteNumber, body = {}, options = {}) {
  if (options.outboxEnabled !== true) {
    throw new QuoteError(503, 'OUTBOX_DISABLED', 'Mejlutskick är inte aktiverat i denna miljö. Ingen offert har skickats.');
  }
  const attachmentStore = options.attachments;
  if (!attachmentStore || typeof attachmentStore.put !== 'function') {
    throw new QuoteError(503, 'ATTACHMENT_STORE_UNAVAILABLE', 'Lagring för PDF-bilagor är inte konfigurerad. Inget mejl har skickats.');
  }
  const now = options.now ?? new Date();
  const actor = actorOf(principal);
  const raw = await getQuoteRaw(repository, quoteNumber);
  const quote = raw.quote;
  const recipient = recipientFor(quote, body.to);
  const recipientMasked = maskEmail(recipient);
  const lastSentVersion = Number(quote.lastSentVersion || 0);
  const workingVersion = Number(quote.version || 1);
  const isNewVersion = lastSentVersion === 0 || workingVersion > lastSentVersion;
  const version = isNewVersion ? workingVersion : lastSentVersion;

  const existingOutbox = typeof repository.listOutbox === 'function'
    ? await repository.listOutbox(quoteNumber).catch(() => [])
    : [];
  const duplicateRow = existingOutbox.find((row) => (
    row.mailType === 'GUEST_QUOTE_SENT' &&
    outboxVersionOf(row) === version &&
    isSameRecipient(row, recipient)
  ));
  if (duplicateRow) {
    const status = String(duplicateRow.status ?? '');
    if (status === 'Misslyckad') {
      throw new QuoteError(409, 'QUOTE_EMAIL_RETRY_PENDING', 'Mejlet är redan köat för denna version och mottagare och väntar på automatiskt återförsök. Ingen ny post skapades.');
    }
    if (status.startsWith('Kräver manuell kontroll')) {
      throw new QuoteError(409, 'QUOTE_EMAIL_MANUAL_REVIEW', 'Tidigare utskick för denna version och mottagare kräver manuell kontroll. Kontrollera leveransen hos Resend innan ett nytt försök görs.');
    }
    throw new QuoteError(409, 'QUOTE_ALREADY_SENT', 'Offerten är redan skickad i denna version till samma mottagare. Redigera offerten för att skapa en ny version.');
  }

  const sentAt = now.toISOString();
  let computed;
  let terms = '';
  let termsVersion = '';
  let templateVersion = QUOTE_TEMPLATE_VERSION;
  let availability;
  let snapshotQuote;
  let snapshot;
  let subject;
  let message;

  if (isNewVersion) {
    computed = computeQuote(quote);
    const rules = options.rules ?? await loadRules(options);
    const validation = validateQuoteForSend(quote, computed, rules);
    if (!validation.ok) {
      throw new QuoteError(422, 'QUOTE_NOT_READY', 'Offerten är inte klar att skicka. Kontrollera markerade fält.', validation.fields);
    }
    subject = cleanText(body.subject, 200) || defaultSubject(quoteNumber);
    message = cleanText(body.message, 4000) || defaultMessage(quote);
    availability = await quoteAvailability(repository, quote, options);
    const built = buildSnapshot(quote, computed, rules, {
      subject,
      message,
      actor,
      sentAt,
      availability,
      recipient,
      version,
      attachment: null
    });
    snapshotQuote = built.snapshotQuote;
    snapshot = built.snapshot;
    terms = snapshot.terms;
    termsVersion = snapshot.termsVersion;
    templateVersion = snapshot.templateVersion;
  } else {
    const existingSnapshot = typeof repository.getQuoteVersion === 'function'
      ? await repository.getQuoteVersion(quoteNumber, version)
      : null;
    if (!existingSnapshot) {
      throw new QuoteError(404, 'QUOTE_VERSION_NOT_FOUND', `Offertversion ${version} hittades inte.`);
    }
    snapshot = existingSnapshot;
    snapshotQuote = {
      ...existingSnapshot.quote,
      sentTo: recipient,
      sentToMasked: recipientMasked
    };
    computed = existingSnapshot.computed;
    terms = existingSnapshot.terms ?? '';
    termsVersion = existingSnapshot.termsVersion ?? '';
    templateVersion = existingSnapshot.templateVersion ?? QUOTE_TEMPLATE_VERSION;
    availability = existingSnapshot.availability;
    subject = cleanText(body.subject, 200) || existingSnapshot.subject || defaultSubject(quoteNumber);
    message = cleanText(body.message, 4000) || existingSnapshot.message || defaultMessage(quote);
    snapshot = {
      ...existingSnapshot,
      quote: snapshotQuote,
      recipient,
      recipientMasked
    };
  }

  const attachmentFilename = filenameFor(DOCUMENT_KINDS.QUOTE, quoteNumber);
  const rendered = await renderQuotePdfBuffer(snapshotQuote, computed, {
    now,
    terms,
    termsVersion,
    templateVersion,
    availability,
    draft: false
  });
  const pdfBuffer = rendered.buffer;
  const mail = buildQuoteEmail({
    quoteData: snapshotQuote,
    computed,
    terms,
    termsVersion,
    subject,
    message,
    recipient,
    attachmentFilename
  });
  validateAttachmentSize(pdfBuffer, mail);
  const pdfHash = sha256(pdfBuffer);
  const blobName = snapshot.attachment?.blobName || attachmentBlobName(quoteNumber, version, pdfHash);
  let attachmentMeta;
  try {
    attachmentMeta = await attachmentStore.put(blobName, pdfBuffer, {
      filename: attachmentFilename,
      contentType: 'application/pdf'
    });
  } catch (error) {
    throw new QuoteError(error.status ?? 502, error.code ?? 'ATTACHMENT_UPLOAD_FAILED', error.message || 'PDF-bilagan kunde inte lagras. Inget mejl har skickats.');
  }
  attachmentMeta = {
    blobName,
    containerName: attachmentMeta.containerName ?? attachmentStore.containerName ?? '',
    filename: attachmentFilename,
    contentType: 'application/pdf',
    size: pdfBuffer.length,
    sha256: pdfHash
  };

  let versionDuplicate = false;
  if (isNewVersion) {
    snapshotQuote = {
      ...snapshotQuote,
      attachment: attachmentMeta,
      sentTo: recipient,
      sentToMasked: recipientMasked
    };
    snapshot = {
      ...snapshot,
      quote: snapshotQuote,
      terms,
      termsVersion,
      templateVersion,
      subject,
      message,
      recipient,
      recipientMasked,
      attachment: attachmentMeta,
      total: computed.totals.totalGross
    };
    assertSnapshotSize(snapshot);
    if (typeof repository.saveQuoteVersion === 'function') {
      const saved = await repository.saveQuoteVersion(quoteNumber, version, snapshot);
      versionDuplicate = saved?.duplicate === true;
    }
  }

  const outboxKey = `outbox-quote-${quoteNumber}-v${version}-${recipientHash(recipient)}-GUEST_QUOTE_SENT`;
  const outboxRecord = buildOutboxRecord({
    notification: { ...mail, attachment: attachmentMeta },
    reference: quoteNumber,
    idempotencyKey: outboxKey,
    createdAt: sentAt
  });
  let outboxResult = { duplicate: false };
  try {
    const result = await repository.saveOutbox(outboxRecord);
    outboxResult = { duplicate: result?.duplicate === true };
  } catch {
    throw new QuoteError(502, 'OUTBOX_QUEUE_FAILED', 'Offerten kunde inte köas till utkorgen. Ingen status har ändrats.');
  }

  // Uppdatera offertens status med ETag. Vid konflikt försöker vi bara
  // uppdatera statusfälten på den senaste versionen – aldrig skriva över
  // någon annans innehåll.
  let currentRaw = raw;
  let updated = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const candidate = {
      ...currentRaw.quote,
      version: Number(currentRaw.quote.version || 1) > version ? currentRaw.quote.version : version,
      lastSentVersion: Math.max(Number(currentRaw.quote.lastSentVersion || 0), version),
      status: 'SENT',
      statusReason: 'Offert skickad till kund.',
      statusChangedBy: actor.name,
      statusChangedAt: sentAt,
      sentAt,
      sentBy: actor.name,
      updatedAt: sentAt,
      updatedBy: actor.name,
      lastSentSubject: subject,
      lastSentMessage: message,
      lastSentTo: recipient,
      lastSentToMasked: recipientMasked,
      lastSentAttachment: {
        filename: attachmentFilename,
        blobName,
        size: pdfBuffer.length,
        sha256: pdfHash
      }
    };
    try {
      updated = await repository.updateQuote(quoteNumber, candidate, { ifMatch: currentRaw.etag });
      break;
    } catch (error) {
      if (!(error?.status === 412 || error?.code === 'CONFLICT')) throw error;
      currentRaw = await getQuoteRaw(repository, quoteNumber);
      if (Number(currentRaw.quote.lastSentVersion || 0) >= version) {
        updated = currentRaw;
        break;
      }
    }
  }
  if (!updated) {
    throw new QuoteError(409, 'QUOTE_CONFLICT', 'Offerten skickades men statusen kunde inte uppdateras på grund av en samtidig ändring. Kontrollera utkorgen och ladda om sidan.');
  }
  await safeAppendHistory(repository, {
    idempotencyKey: `history-${quoteNumber}-sent-v${version}-${recipientHash(recipient)}`,
    reference: quoteNumber,
    action: 'QUOTE_SENT',
    fromStatus: quote.status,
    toStatus: 'SENT',
    changes: JSON.stringify({
      version,
      total: computed.totals.totalGross,
      recipient: recipientMasked,
      subject,
      outboxKey,
      attachmentFilename,
      attachmentSize: pdfBuffer.length,
      attachmentSha256: pdfHash,
      emailDuplicate: outboxResult.duplicate,
      versionDuplicate
    }),
    reason: `Offert version ${version} skickad till kund med PDF-bilaga.`,
    actorId: actor.id,
    actorName: actor.name,
    correlationId: outboxKey,
    at: sentAt
  });
  return {
    quoteNumber,
    version,
    total: computed.totals.totalGross,
    recipientMasked,
    outboxKey,
    attachmentFilename,
    attachmentSize: pdfBuffer.length,
    attachmentSha256: pdfHash,
    emailQueued: true,
    emailDuplicate: outboxResult.duplicate,
    warning: availability?.status === 'conflict' || availability?.status === 'unknown' ? availability.message : ''
  };
}

async function getQuoteEmailPreview(repository, quoteNumber, body = {}, options = {}) {
  const raw = await getQuoteRaw(repository, quoteNumber);
  const quote = raw.quote;
  const recipient = recipientFor(quote, body.to);
  const lastSentVersion = Number(quote.lastSentVersion || 0);
  const workingVersion = Number(quote.version || 1);
  const isNewVersion = lastSentVersion === 0 || workingVersion > lastSentVersion;
  const version = isNewVersion ? workingVersion : lastSentVersion;
  const existingOutbox = typeof repository.listOutbox === 'function'
    ? await repository.listOutbox(quoteNumber).catch(() => [])
    : [];
  const duplicateRow = existingOutbox.find((row) => (
    row.mailType === 'GUEST_QUOTE_SENT' &&
    outboxVersionOf(row) === version &&
    isSameRecipient(row, recipient)
  ));
  let computed;
  let terms = '';
  let termsVersion = '';
  let validation;
  let availability;
  let previewQuote;
  if (isNewVersion) {
    computed = computeQuote(quote);
    const rules = options.rules ?? await loadRules(options);
    validation = validateQuoteForSend(quote, computed, rules);
    terms = rules?.published ? cleanText(rules.text, 12000) : '';
    termsVersion = rules?.version ?? '';
    availability = await quoteAvailability(repository, quote, options);
    previewQuote = { ...quote, version };
  } else {
    const snapshot = await repository.getQuoteVersion(quoteNumber, version);
    if (!snapshot) {
      throw new QuoteError(404, 'QUOTE_VERSION_NOT_FOUND', `Offertversion ${version} hittades inte.`);
    }
    computed = snapshot.computed;
    terms = snapshot.terms ?? '';
    termsVersion = snapshot.termsVersion ?? '';
    availability = snapshot.availability;
    validation = { ok: true, errors: [], fields: {} };
    previewQuote = { ...snapshot.quote, version };
  }
  const attachmentFilename = filenameFor(DOCUMENT_KINDS.QUOTE, quoteNumber);
  const subject = cleanText(body.subject, 200) || defaultSubject(quoteNumber);
  const message = cleanText(body.message, 4000) || defaultMessage(quote);
  const mail = buildQuoteEmail({
    quoteData: previewQuote,
    computed,
    terms,
    termsVersion,
    subject,
    message,
    recipient,
    attachmentFilename
  });
  return {
    quote,
    etag: raw.etag,
    computed,
    validation,
    availability,
    alreadySent: Boolean(duplicateRow),
    existingStatus: duplicateRow?.status ?? '',
    version,
    subject,
    message,
    mail,
    recipient,
    recipientMasked: maskEmail(recipient),
    attachmentFilename,
    attachmentVersion: version
  };
}

async function buildQuotePdf(repository, quoteNumber, version, options = {}) {
  const now = options.now ?? new Date();
  const raw = await getQuoteRaw(repository, quoteNumber);
  const quote = raw.quote;
  let modelQuote = quote;
  let computed;
  let terms;
  let termsVersion;
  let templateVersion;
  let availability;
  const requestedVersion = Number(version || 0);
  const lastSentVersion = Number(quote.lastSentVersion || 0);
  const useLive = !requestedVersion && (
    quote.status === 'DRAFT' ||
    quote.status === 'READY_TO_SEND' ||
    lastSentVersion === 0 ||
    Number(quote.version || 1) > lastSentVersion
  );
  if (!useLive && (requestedVersion || lastSentVersion > 0)) {
    const targetVersion = requestedVersion || lastSentVersion;
    const snapshot = typeof repository.getQuoteVersion === 'function'
      ? await repository.getQuoteVersion(quoteNumber, targetVersion)
      : null;
    if (!snapshot) {
      throw new QuoteError(404, 'QUOTE_VERSION_NOT_FOUND', `Offertversion ${targetVersion} hittades inte.`);
    }
    modelQuote = snapshot.quote;
    computed = snapshot.computed;
    terms = snapshot.terms;
    termsVersion = snapshot.termsVersion;
    templateVersion = snapshot.templateVersion;
    availability = snapshot.availability;
    const rendered = await renderQuotePdfBuffer(modelQuote, computed, {
      now,
      terms,
      termsVersion,
      templateVersion,
      availability,
      draft: false
    });
    return {
      kind: DOCUMENT_KINDS.QUOTE,
      model: rendered.model,
      buffer: rendered.buffer,
      filename: filenameFor(DOCUMENT_KINDS.QUOTE, requestedVersion ? `${quoteNumber}-v${targetVersion}` : quoteNumber),
      contentType: 'application/pdf',
      version: targetVersion,
      draft: false
    };
  }
  const rules = options.rules ?? await loadRules(options);
  computed = computeQuote(quote);
  terms = rules?.published ? cleanText(rules.text, 12000) : '';
  termsVersion = rules?.version ?? '';
  templateVersion = quote.templateVersion || QUOTE_TEMPLATE_VERSION;
  availability = await quoteAvailability(repository, quote, options);
  const rendered = await renderQuotePdfBuffer(quote, computed, {
    now,
    terms,
    termsVersion,
    templateVersion,
    availability,
    draft: options.final ? false : undefined
  });
  const versionLabel = Number(quote.version || 1);
  const draft = !options.final && (quote.status === 'DRAFT' || quote.status === 'READY_TO_SEND');
  return {
    kind: DOCUMENT_KINDS.QUOTE,
    model: rendered.model,
    buffer: rendered.buffer,
    filename: filenameFor(DOCUMENT_KINDS.QUOTE, quoteNumber),
    contentType: 'application/pdf',
    version: versionLabel,
    draft
  };
}

async function linkQuoteToBooking(repository, principal, quoteNumber, bookingReference, options = {}) {
  if (!quoteNumber || !bookingReference) return null;
  const now = options.now ?? new Date();
  const actor = actorOf(principal);
  const raw = await getQuoteRaw(repository, quoteNumber);
  if (raw.quote.linkedBookingReference === bookingReference) return raw.quote;
  const timestamp = now.toISOString();
  const updated = {
    ...raw.quote,
    linkedBookingReference: bookingReference,
    linkedBookingAt: timestamp,
    updatedAt: timestamp,
    updatedBy: actor.name
  };
  const saved = await repository.updateQuote(quoteNumber, updated, { ifMatch: raw.etag });
  await safeAppendHistory(repository, {
    idempotencyKey: `history-${quoteNumber}-converted-${bookingReference}`,
    reference: quoteNumber,
    action: 'QUOTE_CONVERTED',
    fromStatus: raw.quote.status,
    toStatus: raw.quote.status,
    changes: JSON.stringify({ bookingReference }),
    reason: `Bokning ${bookingReference} skapad från offerten. Offerten blockerar inte datum och ingen betalning har skapats automatiskt.`,
    actorId: actor.id,
    actorName: actor.name,
    correlationId: `quote-${quoteNumber}-converted`,
    at: timestamp
  });
  return saved?.quote ?? updated;
}

async function safeAppendHistory(repository, entry) {
  if (typeof repository.appendHistory !== 'function') return;
  try {
    await repository.appendHistory(entry);
  } catch (error) {
    if (/409|finns redan|kunde inte sparas \(409\)/.test(String(error?.message ?? ''))) return;
    throw error;
  }
}

function buildSnapshot(quoteData, computed, terms, details = {}) {
  const {
    subject, message, actor, sentAt, availability, recipient, attachment = null
  } = details;
  const maxVersion = Number(details.version || 0) ||
    Math.max(Number(quoteData.version || 1), Number(quoteData.lastSentVersion || 0) + 1);
  const snapshotQuote = {
    ...quoteData,
    version: maxVersion,
    lastSentVersion: maxVersion,
    status: 'SENT',
    statusReason: 'Offert skickad till kund.',
    statusChangedBy: actor.name,
    statusChangedAt: sentAt,
    sentAt,
    sentBy: actor.name,
    updatedAt: sentAt,
    updatedBy: actor.name,
    lastSentSubject: subject,
    lastSentMessage: message,
    sentTo: recipient,
    sentToMasked: maskEmail(recipient),
    attachment,
    templateVersion: quoteData.templateVersion || QUOTE_TEMPLATE_VERSION
  };
  return {
    snapshotQuote,
    snapshot: {
      quote: snapshotQuote,
      computed: compactComputed(computed),
      terms: terms?.published ? cleanText(terms.text, 12000) : '',
      termsVersion: terms?.version ?? '',
      templateVersion: quoteData.templateVersion || QUOTE_TEMPLATE_VERSION,
      subject,
      message,
      sentAt,
      sentBy: actor.name,
      total: computed.totals.totalGross,
      availability,
      recipient,
      recipientMasked: maskEmail(recipient),
      attachment
    }
  };
}

module.exports = {
  actorOf,
  maskEmail,
  listQuotes,
  getQuoteRaw,
  getQuoteDetail,
  createQuote,
  updateQuote,
  changeQuoteStatus,
  duplicateQuote,
  deleteOrArchiveQuote,
  canDeletePermanently,
  quoteAvailability,
  sendQuote,
  getQuoteEmailPreview,
  buildQuotePdf,
  linkQuoteToBooking,
  defaultSubject,
  defaultMessage
};

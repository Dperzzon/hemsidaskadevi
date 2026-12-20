'use strict';

const { loadRules } = require('../../booking/rules');
const { buildOutboxRecord } = require('../../booking/outbox');
const { buildStandaloneQuoteModel, filenameFor, DOCUMENT_KINDS } = require('../documents/model');
const { renderPdf } = require('../documents/pdf');
const { todayKey } = require('../domain');
const { buildQuoteEmail } = require('./email');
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
    hasCustomPricing: computed.hasCustomPricing,
    convertible: computed.convertible,
    conversionBlockReason: computed.conversionBlockReason
  };
}

function defaultSubject(quoteNumber) {
  return `Er offert från Skadevi Herrgård – ${quoteNumber}`;
}

function defaultMessage(quoteData) {
  return cleanText(quoteData.emailMessage, 4000) ||
    cleanText(quoteData.intro, 4000) ||
    'Tack för att ni kontaktade oss! Här kommer vårt offertförslag från Skadevi Herrgård.';
}

function listItemFor(quote, now) {
  const computed = computeQuote(quote);
  const effective = effectiveStatus(quote, now);
  return {
    quoteNumber: quote.quoteNumber,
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
  let items = rows.map((quote) => listItemFor(quote, now));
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
  for (const item of rows.map((quote) => listItemFor(quote, now))) {
    counts[item.status] = (counts[item.status] ?? 0) + 1;
  }
  return { quotes: items, totalCount: rows.length, counts };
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
  const normalized = normalizeQuoteInput(body, { now });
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
  const now = options.now ?? new Date();
  const actor = actorOf(principal);
  const raw = await getQuoteRaw(repository, quoteNumber);
  const quote = raw.quote;
  const lastSentVersion = Number(quote.lastSentVersion || 0);
  if (lastSentVersion > 0 && Number(quote.version || 1) <= lastSentVersion) {
    throw new QuoteError(409, 'QUOTE_ALREADY_SENT', 'Offerten är redan skickad i denna version. Redigera offerten för att skapa en ny version.');
  }
  const computed = computeQuote(quote);
  const rules = options.rules ?? await loadRules(options);
  const validation = validateQuoteForSend(quote, computed, rules);
  if (!validation.ok) {
    throw new QuoteError(422, 'QUOTE_NOT_READY', 'Offerten är inte klar att skicka. Kontrollera markerade fält.', validation.fields);
  }
  const subject = cleanText(body.subject, 200) || defaultSubject(quoteNumber);
  const message = cleanText(body.message, 4000) || defaultMessage(quote);
  const sentAt = now.toISOString();
  const availability = await quoteAvailability(repository, quote, options);
  const { snapshotQuote, snapshot } = buildSnapshot(
    quote, computed, rules, subject, message, actor, sentAt, availability
  );
  assertSnapshotSize(snapshot);
  const version = snapshotQuote.version;
  let versionDuplicate = false;
  if (typeof repository.saveQuoteVersion === 'function') {
    const saved = await repository.saveQuoteVersion(quoteNumber, version, snapshot);
    versionDuplicate = saved?.duplicate === true;
  }
  const mail = buildQuoteEmail({
    quoteData: snapshotQuote,
    computed: snapshot.computed,
    terms: snapshot.terms,
    termsVersion: snapshot.termsVersion,
    subject,
    message,
    now
  });
  const outboxKey = `outbox-quote-${quoteNumber}-v${version}-GUEST_QUOTE_SENT`;
  const outboxRecord = buildOutboxRecord({
    notification: mail,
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
      version,
      lastSentVersion: version,
      status: 'SENT',
      statusReason: 'Offert skickad till kund.',
      statusChangedBy: actor.name,
      statusChangedAt: sentAt,
      sentAt,
      sentBy: actor.name,
      updatedAt: sentAt,
      updatedBy: actor.name,
      lastSentSubject: subject,
      lastSentMessage: message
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
    idempotencyKey: `history-${quoteNumber}-sent-v${version}`,
    reference: quoteNumber,
    action: 'QUOTE_SENT',
    fromStatus: quote.status,
    toStatus: 'SENT',
    changes: JSON.stringify({
      version,
      total: computed.totals.totalGross,
      recipient: maskEmail(quote.customer?.email ?? ''),
      subject,
      outboxKey,
      emailDuplicate: outboxResult.duplicate,
      versionDuplicate
    }),
    reason: `Offert version ${version} skickad till kund.`,
    actorId: actor.id,
    actorName: actor.name,
    correlationId: outboxKey,
    at: sentAt
  });
  return {
    quoteNumber,
    version,
    total: computed.totals.totalGross,
    recipientMasked: maskEmail(quote.customer?.email ?? ''),
    outboxKey,
    emailQueued: true,
    emailDuplicate: outboxResult.duplicate,
    warning: availability.status === 'conflict' || availability.status === 'unknown' ? availability.message : ''
  };
}

async function getQuoteEmailPreview(repository, quoteNumber, body = {}, options = {}) {
  const now = options.now ?? new Date();
  const raw = await getQuoteRaw(repository, quoteNumber);
  const quote = raw.quote;
  const computed = computeQuote(quote);
  const rules = options.rules ?? await loadRules(options);
  const validation = validateQuoteForSend(quote, computed, rules);
  const subject = cleanText(body.subject, 200) || defaultSubject(quoteNumber);
  const message = cleanText(body.message, 4000) || defaultMessage(quote);
  const availability = await quoteAvailability(repository, quote, options);
  const lastSentVersion = Number(quote.lastSentVersion || 0);
  const alreadySent = lastSentVersion > 0 && Number(quote.version || 1) <= lastSentVersion;
  const version = alreadySent ? lastSentVersion : Math.max(Number(quote.version || 1), lastSentVersion + 1);
  const mail = buildQuoteEmail({
    quoteData: { ...quote, version },
    computed,
    terms: rules?.published ? cleanText(rules.text, 12000) : '',
    termsVersion: rules?.version ?? '',
    subject,
    message,
    now
  });
  return {
    quote,
    etag: raw.etag,
    computed,
    validation,
    availability,
    alreadySent,
    version,
    subject,
    message,
    mail,
    recipient: quote.customer?.email ?? '',
    recipientMasked: maskEmail(quote.customer?.email ?? '')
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
    const model = buildStandaloneQuoteModel(modelQuote, computed, {
      now,
      terms,
      termsVersion,
      templateVersion,
      availability
    });
    const buffer = await renderPdf(model, { now });
    return {
      kind: DOCUMENT_KINDS.QUOTE,
      model,
      buffer,
      filename: filenameFor(DOCUMENT_KINDS.QUOTE, `${quoteNumber}-v${targetVersion}`),
      contentType: 'application/pdf',
      version: targetVersion
    };
  }
  const rules = options.rules ?? await loadRules(options);
  computed = computeQuote(quote);
  terms = rules?.published ? cleanText(rules.text, 12000) : '';
  termsVersion = rules?.version ?? '';
  templateVersion = quote.templateVersion || QUOTE_TEMPLATE_VERSION;
  availability = await quoteAvailability(repository, quote, options);
  const model = buildStandaloneQuoteModel(quote, computed, {
    now,
    terms,
    termsVersion,
    templateVersion,
    availability
  });
  const buffer = await renderPdf(model, { now });
  const versionLabel = Number(quote.version || 1);
  return {
    kind: DOCUMENT_KINDS.QUOTE,
    model,
    buffer,
    filename: filenameFor(DOCUMENT_KINDS.QUOTE, `${quoteNumber}-v${versionLabel}`),
    contentType: 'application/pdf',
    version: versionLabel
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

function buildSnapshot(quoteData, computed, terms, subject, message, actor, sentAt, availability) {
  const maxVersion = Math.max(Number(quoteData.version || 1), Number(quoteData.lastSentVersion || 0) + 1);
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
      availability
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
  quoteAvailability,
  sendQuote,
  getQuoteEmailPreview,
  buildQuotePdf,
  linkQuoteToBooking,
  defaultSubject,
  defaultMessage
};

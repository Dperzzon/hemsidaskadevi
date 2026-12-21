'use strict';

const { escapeHtml, formatMoney } = require('../domain');
const { pageHeader, emptyState } = require('./components');
const { layout } = require('./layout');
const {
  QUOTE_STATUSES,
  QUOTE_CATEGORIES,
  VAT_RATES,
  MANUAL_LINE_KINDS,
  STANDARD_VAT_LINES,
  MAX_MAIN_HOUSE_GUESTS,
  INCLUDED_GUESTS,
  DEFAULT_EXTRA_GUEST_PRICE,
  EXTRA_GUEST_RULE_VERSION,
  statusLabel,
  categoryLabel,
  formatQuoteDate
} = require('../quotes/model');

function option(value, label, selected) {
  return `<option value="${escapeHtml(value)}"${String(value) === String(selected) ? ' selected' : ''}>${escapeHtml(label)}</option>`;
}

function statusBadge(status) {
  const tones = {
    DRAFT: 'badge-neutral',
    READY_TO_SEND: 'badge-preliminary',
    SENT: 'badge-confirmed',
    ACCEPTED: 'badge-confirmed',
    DECLINED: 'badge-danger',
    EXPIRED: 'badge-warning',
    SUPERSEDED: 'badge-neutral'
  };
  return `<span class="badge ${tones[status] ?? 'badge-neutral'}">${escapeHtml(statusLabel(status))}</span>`;
}

function availabilityBanner(availability) {
  if (!availability) return '';
  const tone = availability.status === 'conflict'
    ? 'notice-banner'
    : (availability.status === 'available' ? '' : 'notice-banner');
  return `<div class="notice ${tone}" role="status">
    <strong>Tillgänglighet: ${escapeHtml(availability.label)}.</strong> ${escapeHtml(availability.message)}
  </div>`;
}

function quoteStatusOptions(selected) {
  return QUOTE_STATUSES.map((item) => option(item.code, item.label, selected)).join('');
}

function categoryOptions(selected) {
  return QUOTE_CATEGORIES.map((item) => option(item.code, item.label, selected)).join('');
}

function vatOptions(selected, allowEmpty = true) {
  return [
    allowEmpty ? option('', 'Välj momssats', selected) : '',
    ...VAT_RATES.map((rate) => option(String(rate), `${rate} %`, selected === null || selected === undefined ? '' : String(selected)))
  ].join('');
}

function renderQuotesList(options) {
  const {
    quotes, filters, counts, totalCount, archivedCount = 0, activeCount = 0, archivedOnly = false,
    principal, demo, csrfToken, writesEnabled, standaloneQuotesEnabled, bookingQuotes = []
  } = options;
  const isOwner = principal.roles?.includes('Owner');
  const statusOptions = [
    option('ALL', 'Alla statusar', filters.status || 'ALL'),
    ...QUOTE_STATUSES.map((item) => option(item.code, item.label, filters.status))
  ].join('');
  const catOptions = [
    option('ALL', 'Alla kategorier', filters.category || 'ALL'),
    ...QUOTE_CATEGORIES.map((item) => option(item.code, item.label, filters.category))
  ].join('');
  const sortOptions = [
    option('updated', 'Senast ändrad', filters.sort || 'updated'),
    option('created', 'Skapad', filters.sort),
    option('quoteDate', 'Offertdatum', filters.sort),
    option('total', 'Belopp', filters.sort),
    option('customer', 'Kund', filters.sort)
  ].join('');
  const rows = quotes.length
    ? `<div class="table-wrap"><table class="data-table">
      <thead><tr>
        <th>Offert</th><th>Kund</th><th>Datum</th><th>Belopp</th><th>Status</th>
        <th>Skapad av</th><th>Skickad</th><th>Giltig till</th><th>Senast ändrad</th><th>Bokning</th><th></th>
      </tr></thead>
      <tbody>${quotes.map((quote) => `
        <tr>
          <td data-label="Offert"><a class="text-link" href="/admin/quotes/${encodeURIComponent(quote.quoteNumber)}">${escapeHtml(quote.quoteNumber)}</a><span class="cell-sub">${escapeHtml(quote.categoryLabel)} · v${escapeHtml(String(quote.version))}</span></td>
          <td data-label="Kund">${escapeHtml(quote.customerName || '—')}${quote.customerCompany ? `<span class="cell-sub">${escapeHtml(quote.customerCompany)}</span>` : ''}<span class="cell-sub">${escapeHtml(quote.customerEmailMasked)}</span></td>
          <td data-label="Datum">${quote.arrival ? `${escapeHtml(quote.arrivalText)} – ${escapeHtml(quote.departureText)}` : 'Ej bestämt'}</td>
          <td data-label="Belopp">${escapeHtml(formatMoney(quote.total))}</td>
          <td data-label="Status">${statusBadge(quote.status)}${quote.archived ? `<span class="cell-sub">Arkiverad ${escapeHtml((quote.archivedAt || '').slice(0, 16).replace('T', ' '))}${quote.archivedBy ? ` av ${escapeHtml(quote.archivedBy)}` : ''}</span>` : ''}</td>
          <td data-label="Skapad av">${escapeHtml(quote.createdBy || '—')}</td>
          <td data-label="Skickad">${quote.sentAt ? escapeHtml(quote.sentAt.slice(0, 16).replace('T', ' ')) : '—'}</td>
          <td data-label="Giltig till">${escapeHtml(quote.validUntilText || '—')}</td>
          <td data-label="Senast ändrad">${escapeHtml((quote.updatedAt || '').slice(0, 16).replace('T', ' ') || '—')}</td>
          <td data-label="Bokning">${quote.linkedBookingReference ? `<a class="text-link" href="/admin/bookings/${encodeURIComponent(quote.linkedBookingReference)}">${escapeHtml(quote.linkedBookingReference)}</a>` : '—'}</td>
          <td class="cell-actions"><a class="text-link" href="/admin/quotes/${encodeURIComponent(quote.quoteNumber)}">Öppna</a>${isOwner && !quote.archived ? ` <form class="inline-form" data-admin-form="quote-delete" data-quote-number="${escapeHtml(quote.quoteNumber)}"><button class="btn btn-ghost btn-small" type="submit">Ta bort offert</button></form>` : ''}</td>
        </tr>`).join('')}</tbody>
    </table></div>`
    : emptyState('Inga offerter matchar', 'Prova att rensa filtren eller skapa en ny offert.');

  const countChips = QUOTE_STATUSES
    .filter((item) => counts[item.code])
    .map((item) => `<a class="badge badge-neutral" href="/admin/quotes?status=${encodeURIComponent(item.code)}${archivedOnly ? '&amp;archived=1' : ''}">${escapeHtml(item.label)}: ${counts[item.code]}</a>`)
    .join(' ');

  const bookingRows = bookingQuotes.length
    ? `<div class="table-wrap"><table class="data-table">
        <thead><tr><th>Bokningsunderlag</th><th>Gäst</th><th>Vistelse</th><th>Belopp</th><th>Status</th><th></th></tr></thead>
        <tbody>${bookingQuotes.map((booking) => `
          <tr>
            <td data-label="Bokningsunderlag">${escapeHtml(booking.reference)}</td>
            <td data-label="Gäst">${escapeHtml(booking.guestName || '—')}</td>
            <td data-label="Vistelse">${escapeHtml(booking.arrival || '')} – ${escapeHtml(booking.departure || '')}</td>
            <td data-label="Belopp">${escapeHtml(formatMoney(booking.total))}</td>
            <td data-label="Status">${escapeHtml(booking.statusLabel || booking.statusCode || '')}</td>
            <td class="cell-actions"><a class="text-link" href="/api/admin/bookings/${encodeURIComponent(booking.reference)}/quote.pdf">Offert-PDF</a></td>
          </tr>`).join('')}</tbody>
      </table></div>`
    : '<p class="muted">Inga bokningar hittades.</p>';

  const content = `
    ${pageHeader(archivedOnly ? 'Arkiverade offerter' : 'Offerter', `${totalCount} ${archivedOnly ? 'arkiverade' : 'aktiva'} offerter`,
      isOwner
        ? `<a class="btn btn-primary" href="/admin/quotes/new">+ Skapa ny offert</a>`
        : '')}
    <div class="notice-banner">
      <strong>En offert är endast ett erbjudande.</strong> Att skapa eller skicka en offert skapar ingen bokning,
      blockerar inga datum, ändrar inte Airbnb och skapar ingen betalning.
    </div>
    <div class="badge-row quote-count-chips">
      <a class="badge ${archivedOnly ? 'badge-neutral' : 'badge-confirmed'}" href="/admin/quotes">Aktiva (${activeCount})</a>
      <a class="badge ${archivedOnly ? 'badge-confirmed' : 'badge-neutral'}" href="/admin/quotes?archived=1">Arkiverade (${archivedCount})</a>
    </div>
    <section class="panel filter-panel">
      <form class="filter-form" method="get" action="/admin/quotes" role="search">
        ${archivedOnly ? '<input type="hidden" name="archived" value="1">' : ''}
        <label class="field field-search">
          <span>Sök</span>
          <input type="search" name="q" value="${escapeHtml(filters.q || '')}" placeholder="Kund, offertnummer, datum eller bokning" autocomplete="off">
        </label>
        <label class="field"><span>Status</span><select name="status">${statusOptions}</select></label>
        <label class="field"><span>Kategori</span><select name="category">${catOptions}</select></label>
        <label class="field"><span>Sortera</span><select name="sort">${sortOptions}</select></label>
        <div class="filter-actions">
          <button class="btn btn-primary" type="submit">Filtrera</button>
          <a class="btn btn-ghost" href="/admin/quotes">Rensa</a>
        </div>
      </form>
      ${countChips ? `<div class="badge-row quote-count-chips">${countChips}</div>` : ''}
    </section>
    <div class="list-summary">
      <p><strong>${quotes.length}</strong> visade av ${totalCount}</p>
      <p class="muted">Offertnummer, status och totalbelopp hämtas från den sparade offerten.</p>
    </div>
    ${rows}
    ${archivedOnly ? '' : `<section class="panel">
      <div class="panel-heading"><div><p class="eyebrow">Befintliga underlag</p><h2>Offerter från bokningar</h2></div></div>
      <p class="muted">Befintliga bokningsunderlag visas här utan att deras funktion förändras. Offert-PDF:en genereras från bokningens sparade prissnapshot.</p>
      ${bookingRows}
    </section>`}
  `;
  return layout({ title: 'Offerter', active: '/admin/quotes', principal, demo, csrfToken, writesEnabled, standaloneQuotesEnabled, content });
}

function lineRowHtml(line = {}, index = 0) {
  const id = line.id || `manual-${index + 1}`;
  const kindOptions = MANUAL_LINE_KINDS.map((item) => option(item.code, item.label, line.kind || 'custom')).join('');
  return `<div class="quote-line-row" data-quote-line data-line-id="${escapeHtml(id)}">
    <div class="form-grid">
      <label class="field"><span>Typ</span><select data-line-kind>${kindOptions}</select></label>
      <label class="field"><span>Namn</span><input type="text" data-line-label maxlength="200" value="${escapeHtml(line.label || '')}"></label>
      <label class="field"><span>Beskrivning</span><input type="text" data-line-description maxlength="500" value="${escapeHtml(line.description || '')}"></label>
      <label class="field"><span>Antal</span><input type="number" data-line-quantity min="0" step="0.01" value="${escapeHtml(line.quantity ?? 1)}"></label>
      <label class="field"><span>À-pris (kr)</span><input type="number" data-line-unit-price min="0" step="1" value="${escapeHtml(line.unitPrice ?? 0)}"></label>
      <label class="field"><span>Rabatt (%)</span><input type="number" data-line-discount min="0" max="100" step="0.01" value="${escapeHtml(line.discountPercent ?? 0)}"></label>
      <label class="field"><span>Moms</span><select data-line-vat>${vatOptions(line.vatRate ?? '', true)}</select></label>
      <label class="check-row"><input type="checkbox" data-line-vat-included${line.vatIncluded !== false ? ' checked' : ''}> <span>Pris inkl. moms</span></label>
      <label class="check-row"><input type="checkbox" data-line-show${line.showOnQuote !== false ? ' checked' : ''}> <span>Visa på offert</span></label>
      <label class="check-row"><input type="checkbox" data-line-internal${line.internalOnly === true ? ' checked' : ''}> <span>Endast internt</span></label>
      <label class="check-row"><input type="checkbox" data-line-included${line.included === true || line.kind === 'free' ? ' checked' : ''}> <span>Ingår utan extra kostnad</span></label>
    </div>
    <button class="btn btn-ghost btn-small" type="button" data-quote-remove-line>Ta bort rad</button>
  </div>`;
}

function standardVatHtml(quote, computed) {
  return `<div class="table-wrap"><table class="data-table">
    <thead><tr><th>Ordinarie rad</th><th>Beräknat belopp</th><th>Moms</th><th>Normal moms</th></tr></thead>
    <tbody>${STANDARD_VAT_LINES.map((line) => {
      const entry = quote.standardVat?.[line.id] ?? {};
      const selectedRate = entry.rate === null || entry.rate === undefined ? '' : String(entry.rate);
      const lineValue = computed.standardLines.find((item) => item.id === line.id);
      const mismatch = selectedRate !== '' && Number(selectedRate) !== line.normalRate;
      return `<tr data-standard-vat-row data-vat-line="${escapeHtml(line.id)}" data-normal-rate="${line.normalRate}">
        <td data-label="Rad">${escapeHtml(line.label)}</td>
        <td data-label="Beräknat belopp">${lineValue
          ? `${escapeHtml(formatMoney(lineValue.amount))} <span class="cell-sub">${escapeHtml(lineValue.vatRate === null ? 'moms saknas' : `${lineValue.vatRate} % ${lineValue.vatIncluded ? 'inkl.' : 'exkl.'}`)}</span>`
          : '<span class="muted">Beräknas när datum och val är ifyllda</span>'}</td>
        <td data-label="Moms">
          <select name="standardVat_${escapeHtml(line.id)}" data-standard-vat-select>${vatOptions(selectedRate, true)}</select>
          <label class="check-row"><input type="checkbox" name="standardVatIncluded_${escapeHtml(line.id)}" data-standard-vat-included${entry.included !== false ? ' checked' : ''}> <span>Pris inkl. moms</span></label>
          <p class="price-note" data-vat-warning="${escapeHtml(line.id)}"${mismatch ? '' : ' hidden'}>${mismatch ? `Avviker från normal momssats för denna tjänst (${line.normalRate} %). Kontrollera klassificeringen.` : ''}</p>
        </td>
        <td data-label="Normal moms">${line.normalRate} %</td>
      </tr>`;
    }).join('')}</tbody>
  </table></div>
  <p class="price-note">Normal momssats: logi 12 % och övriga standardtjänster 25 % enligt svensk mervärdesskatt. Välj och kontrollera alltid momssats per rad. Ändrad momssats påverkar inte totalbeloppet när priset är inklusive moms – endast fördelningen mellan netto och moms ändras.</p>`;
}

function renderQuoteForm(options) {
  const {
    quote, computed, item, availability, etag, principal, demo, csrfToken, writesEnabled,
    standaloneQuotesEnabled, isNew = false
  } = options;
  const q = quote;
  const customer = q.customer ?? {};
  const isOwner = principal.roles?.includes('Owner');
  const lines = Array.isArray(q.manualLines) ? q.manualLines : [];
  const linesJson = escapeHtml(JSON.stringify(lines));
  const standardVatJson = escapeHtml(JSON.stringify(q.standardVat ?? {}));
  const isLegacyExtraGuests = computed.legacyExtraGuestRule === true;
  const totalGuests = computed.totalGuests ?? Number(q.guests || 0);
  const autoExtraGuests = computed.extraGuests ?? Math.max(0, totalGuests - INCLUDED_GUESTS);
  const extraGuestCost = computed.rows.find((row) => row.id === 'extraGuests')?.amount ?? 0;
  const buttonLabel = isNew ? 'Skapa offert' : 'Spara ändringar';
  const content = `
    ${pageHeader(isNew ? 'Skapa ny offert' : `Redigera ${q.quoteNumber}`,
      isNew ? 'Skapa en offert från grunden utan bokningsförfrågan' : 'Redigera utkast eller skapa en ny version av en skickad offert')}
    <div class="notice-banner">
      <strong>Offerten är inte en bokning.</strong> Att spara eller skicka en offert blockerar inga datum,
      påverkar inte Airbnb-kalendern och skapar ingen betalning eller Stripe-session.
    </div>
    ${!isOwner ? '<div class="notice-banner"><strong>Endast Owner kan skapa och ändra offerter.</strong></div>' : ''}
    ${item ? `<div class="panel"><div class="panel-heading"><div><p class="eyebrow">Status</p><h2>${escapeHtml(item.statusLabel)}</h2></div><div>${statusBadge(item.status)}</div></div>
      <p class="muted">Nuvarande version: ${escapeHtml(String(q.version || 1))}. Skickad version: ${escapeHtml(String(q.lastSentVersion || 0))}.</p></div>` : ''}
    ${availability ? availabilityBanner(availability) : ''}
    <form class="panel admin-booking-form" data-admin-form="quote"
      data-quote-number="${escapeHtml(q.quoteNumber || '')}"
      data-etag="${escapeHtml(etag || '')}"
      data-lines="${linesJson}"
      data-included-guests="${INCLUDED_GUESTS}"
      data-standard-vat="${standardVatJson}">
      <input type="hidden" name="extraGuestRuleVersion" value="${q.extraGuestRuleVersion === EXTRA_GUEST_RULE_VERSION || isNew ? String(EXTRA_GUEST_RULE_VERSION) : ''}">
      <section class="form-section">
        <div class="panel-heading"><div><p class="eyebrow">Kund</p><h2>Kontaktuppgifter</h2></div></div>
        <div class="form-grid">
          <label class="field"><span>Kundens namn</span><input type="text" name="customerName" maxlength="200" value="${escapeHtml(customer.name || '')}" autocomplete="off"></label>
          <label class="field"><span>Företag</span><input type="text" name="company" maxlength="200" value="${escapeHtml(customer.company || '')}" autocomplete="off"></label>
          <label class="field"><span>E-postadress</span><input type="email" name="email" maxlength="320" value="${escapeHtml(customer.email || '')}" autocomplete="off"></label>
          <label class="field"><span>Telefonnummer</span><input type="tel" name="phone" maxlength="80" value="${escapeHtml(customer.phone || '')}" autocomplete="off"></label>
          <label class="field field-wide"><span>Fakturaadress</span><textarea name="invoiceAddress" rows="2" maxlength="500">${escapeHtml(customer.invoiceAddress || '')}</textarea></label>
          <label class="field field-wide"><span>Intern anteckning</span><textarea name="internalNote" rows="3" maxlength="4000">${escapeHtml(q.internalNote || '')}</textarea></label>
        </div>
      </section>

      <section class="form-section">
        <div class="panel-heading"><div><p class="eyebrow">Arrangemang</p><h2>Typ och datum</h2></div></div>
        <div class="form-grid">
          <label class="field"><span>Typ av arrangemang</span><select name="category">${categoryOptions(q.category)}</select></label>
          <label class="field"><span>Rubrik / egen beskrivning</span><input type="text" name="eventTitle" maxlength="200" value="${escapeHtml(q.eventTitle || '')}"></label>
          <label class="field"><span>Offertdatum</span><input type="date" name="quoteDate" value="${escapeHtml(q.quoteDate || '')}"></label>
          <label class="field"><span>Giltig till</span><input type="date" name="validUntil" value="${escapeHtml(q.validUntil || '')}"></label>
          <label class="field"><span>Ankomstdatum</span><input type="date" name="arrival" value="${escapeHtml(q.arrival || '')}"></label>
          <label class="field"><span>Avresedatum</span><input type="date" name="departure" value="${escapeHtml(q.departure || '')}"></label>
          <label class="field"><span>Antal nätter</span><input type="number" name="nights" min="0" value="${escapeHtml(String(q.nights ?? ''))}" readonly></label>
          <label class="field"><span>Arrangemang från</span><input type="date" name="eventStart" value="${escapeHtml(q.eventStart || '')}"></label>
          <label class="field"><span>Arrangemang till</span><input type="date" name="eventEnd" value="${escapeHtml(q.eventEnd || '')}"></label>
          <label class="field"><span>Arrangemangsdatum (fritext)</span><input type="text" name="eventDates" maxlength="200" value="${escapeHtml(q.eventDates || '')}"></label>
          <label class="field field-wide"><span>Beskrivning av upplägget</span><textarea name="stayDescription" rows="3" maxlength="4000">${escapeHtml(q.stayDescription || '')}</textarea></label>
        </div>
        <p class="price-note">Det går att spara en offert utan fastställda datum. Tillgängligheten kan förändras fram till faktisk bokningsbekräftelse.</p>
      </section>

      <section class="form-section">
        <div class="panel-heading"><div><p class="eyebrow">Boende</p><h2>Stora huset / Herrgården</h2></div></div>
        ${isLegacyExtraGuests ? `<div class="notice-banner"><strong>Gammal extragästmodell.</strong> Detta utkast är skapat med en tidigare extragästregel. Sparade extragäster och priser är bevarade men behöver granskas manuellt innan offerten skickas. Ingen automatisk migrering görs.</div>` : ''}
        <div class="form-grid">
          <label class="field"><span>Boendeobjekt</span>
            <select name="property">
              ${option('MAIN_HOUSE', 'Stora huset / Herrgården', q.property || 'MAIN_HOUSE')}
              ${option('OTHER', 'Annat / specialarrangemang', q.property || 'MAIN_HOUSE')}
            </select>
          </label>
          <label class="field"><span>${isLegacyExtraGuests ? 'Gäster i grundpriset (legacy)' : 'Totalt antal gäster'}</span><input type="number" name="guests" min="0" max="500" value="${escapeHtml(String(isLegacyExtraGuests ? (q.guests ?? 0) : totalGuests))}" data-quote-guests></label>
          ${isLegacyExtraGuests ? `<div class="field"><span>Sparade legacy-extragäster</span><p>${escapeHtml(String(q.extraGuests || 0))} avgiftsbelagda, ${escapeHtml(String(q.extraGuestsUnder16 || 0))} ej avgiftsbelagda</p></div>` : `
          <div class="field"><span>Gäster som ingår i grundpriset</span><p><strong>${INCLUDED_GUESTS}</strong> personer</p></div>
          <div class="field"><span>Antal extragäster (automatiskt)</span><p data-quote-extra-guests-display><strong>${escapeHtml(String(autoExtraGuests))}</strong></p></div>
          <div class="field"><span>Total kostnad för extragäster</span><p data-quote-extra-guest-cost><strong>${escapeHtml(formatMoney(extraGuestCost))}</strong></p></div>`}
          <label class="field"><span>Pris per extragäst (kr inkl. moms)</span><input type="number" name="extraGuestUnitPrice" min="0" step="1" value="${escapeHtml(String(q.extraGuestUnitPrice ?? DEFAULT_EXTRA_GUEST_PRICE))}" data-quote-extra-guest-price></label>
          <label class="field"><span>Rabatt på extragäster (%)</span><input type="number" name="extraGuestDiscountPercent" min="0" max="100" step="0.01" value="${escapeHtml(String(q.extraGuestDiscountPercent ?? 0))}" data-quote-extra-guest-discount></label>
          <label class="field"><span>Övernattande gäster (totalt)</span><input type="number" name="overnightGuests" min="0" max="500" value="${escapeHtml(String(q.overnightGuests ?? 0))}"></label>
        </div>
        <p class="price-note">${isLegacyExtraGuests
          ? 'Sparade avtalade priser räknas inte om automatiskt. Granska utkastet och kontakta ansvarig innan ny version skapas.'
          : `Grundpriset för Stora huset / Herrgården inkluderar ${INCLUDED_GUESTS} personer. Varje person utöver ${INCLUDED_GUESTS} kostar ${escapeHtml(formatMoney(DEFAULT_EXTRA_GUEST_PRICE))} inklusive moms. Antalet extragäster beräknas automatiskt från totalt antal gäster. Priset kan ändras per offert, rabatteras eller sättas till 0 kr för särskild överenskommelse. Dokumentera särskilda överenskommelser under Specialöverenskommelser.`}</p>
        <div data-quote-capacity-warning class="notice"${computed.capacityWarnings?.length ? '' : ' hidden'}>${computed.capacityWarnings?.length ? escapeHtml(computed.capacityWarnings.join(' ')) : ''}</div>
        ${computed.extraGuestPriceWarning ? `<p class="notice" data-quote-extra-price-warning>${escapeHtml(computed.extraGuestPriceWarning)}</p>` : '<p class="notice" data-quote-extra-price-warning hidden></p>'}
        <p class="price-note">Bokningsflödet har för närvarande en gräns på ${MAX_MAIN_HOUSE_GUESTS} gäster. Det är en separat kontroll och ändrar inte regeln om att ${INCLUDED_GUESTS} personer ingår i offertens grundpris. Kontrollera alltid övernattningsplatser och arrangemangskapacitet manuellt.</p>
      </section>

      <section class="form-section">
        <div class="panel-heading"><div><p class="eyebrow">Ordinarie boende</p><h2>Automatisk prisberäkning</h2></div></div>
        <label class="check-row"><input type="checkbox" name="useStandardPricing"${q.useStandardPricing ? ' checked' : ''}> <span>Använd ordinarie boendepris och tillval från bokningssidans prisregler</span></label>
        <div class="addon-editor">
          <label class="check-row"><input type="checkbox" name="slutstad"${q.addons?.slutstad ? ' checked' : ''}> <span>Slutstädning</span></label>
          <label class="check-row"><input type="checkbox" name="extrahus"${q.addons?.extrahus ? ' checked' : ''}> <span>Extrahus</span></label>
          <label class="field field-inline"><span>Extrahusnätter</span><input type="number" name="extrahusNights" min="1" value="${escapeHtml(String(q.addons?.extrahusNights ?? 1))}"></label>
          <label class="field field-inline"><span>Gäster i extrahus</span><input type="number" name="extrahusGuests" min="1" max="6" value="${escapeHtml(String(q.addons?.extrahusGuests ?? 1))}"></label>
          <label class="check-row"><input type="checkbox" name="lakan"${q.addons?.lakan ? ' checked' : ''}> <span>Lakan och handdukar</span></label>
          <label class="field field-inline"><span>Antal lakan</span><input type="number" name="linenCount" min="0" max="28" value="${escapeHtml(String(q.addons?.linenCount ?? 0))}"></label>
          <label class="check-row"><input type="checkbox" name="ved"${q.addons?.ved ? ' checked' : ''}> <span>Ved</span></label>
          <label class="check-row"><input type="checkbox" name="tidigIncheckning"${q.addons?.tidigIncheckning ? ' checked' : ''}> <span>Tidig incheckning</span></label>
          <label class="check-row"><input type="checkbox" name="senUtcheckning"${q.addons?.senUtcheckning ? ' checked' : ''}> <span>Sen utcheckning</span></label>
        </div>
        ${standardVatHtml(q, computed)}
        <p class="price-note">Varje ordinarie rad behöver en momssats innan offerten kan skickas. Momssatsen får inte antas vara samma för alla tjänster.</p>
      </section>

      <section class="form-section">
        <div class="panel-heading"><div><p class="eyebrow">Manuella rader</p><h2>Egna tjänster, paket och rabatter</h2></div>
          <button class="btn btn-secondary btn-small" type="button" data-quote-add-line>+ Lägg till prisrad</button>
        </div>
        <p class="muted">Använd manuella rader för bröllop, konferens, paketpris, måltider, personal, dekoration eller andra specialtjänster. Interna rader visas inte för kunden och ingår inte i kundens totalbelopp.</p>
        <div data-quote-lines>
          ${lines.length ? lines.map((line, index) => lineRowHtml(line, index)).join('') : ''}
        </div>
        <template id="quote-line-template">${lineRowHtml({}, 0)}</template>
      </section>

      <section class="form-section">
        <div class="panel-heading"><div><p class="eyebrow">Prisöversikt</p><h2>Beräknat belopp</h2></div>
          <button class="btn btn-secondary btn-small" type="button" data-quote-price-preview>Beräkna pris</button>
        </div>
        <div data-quote-price-preview-result class="notice-banner">
          <strong>Totalt inkl. moms: ${escapeHtml(formatMoney(computed.totals.totalGross))}</strong>
          <span>Exkl. moms ${escapeHtml(formatMoney(computed.totals.totalNet))} · Moms ${escapeHtml(formatMoney(computed.totals.totalVat))}</span>
          ${computed.preliminary ? '<br><span>Preliminär beräkning – datum är inte fastställda.</span>' : ''}
          ${computed.vatMissing.length ? '<br><span>Momssats saknas på en eller flera rader. Offerten kan inte skickas förrän momssatserna är valda.</span>' : ''}
        </div>
        <div data-quote-vat-warnings class="notice"${computed.vatWarnings?.length ? '' : ' hidden'}>${(computed.vatWarnings ?? []).map((warning) => `<p>${escapeHtml(`${warning.label}: vald momssats ${warning.selectedRate} % avviker från normal ${warning.normalRate} %. Kontrollera klassificeringen.`)}</p>`).join('')}</div>
        <p class="price-note">Priserna följer samma regler som bokningssidan. Manuella prisjusteringar kräver Owner-behörighet och auditloggas.</p>
      </section>

      <section class="form-section">
        <div class="panel-heading"><div><p class="eyebrow">Text</p><h2>Introduktion och innehåll</h2></div></div>
        <div class="form-grid">
          <label class="field field-wide"><span>Personlig introduktion</span><textarea name="intro" rows="3" maxlength="4000" placeholder="Tack för ert trevliga samtal! Här kommer vårt förslag...">${escapeHtml(q.intro || '')}</textarea></label>
          <label class="field field-wide"><span>Beskrivning av erbjudandet</span><textarea name="description" rows="4" maxlength="8000">${escapeHtml(q.description || '')}</textarea></label>
          <label class="field field-wide"><span>Vad som ingår</span><textarea name="included" rows="3" maxlength="4000" placeholder="En rad per punkt börjar med - ">${escapeHtml(q.included || '')}</textarea></label>
          <label class="field field-wide"><span>Vad som inte ingår</span><textarea name="notIncluded" rows="3" maxlength="4000">${escapeHtml(q.notIncluded || '')}</textarea></label>
          <label class="field field-wide"><span>Specialöverenskommelser</span><textarea name="specialTerms" rows="3" maxlength="4000">${escapeHtml(q.specialTerms || '')}</textarea></label>
          <label class="field field-wide"><span>Viktig information</span><textarea name="importantInfo" rows="3" maxlength="4000">${escapeHtml(q.importantInfo || '')}</textarea></label>
          <label class="field field-wide"><span>Valfria kommentarer</span><textarea name="comments" rows="3" maxlength="4000">${escapeHtml(q.comments || '')}</textarea></label>
          <label class="field field-wide"><span>Standardmeddelande i mejlet (valfritt)</span><textarea name="emailMessage" rows="3" maxlength="4000">${escapeHtml(q.emailMessage || '')}</textarea></label>
        </div>
        <p class="price-note">Enkel textredigering: rubriker och stycken skapas med blankrader, punktlistor med rader som börjar med "- ".</p>
      </section>

      <div class="form-actions">
        <button class="btn btn-primary" type="submit"${isOwner ? '' : ' disabled'}>${escapeHtml(buttonLabel)}</button>
        <a class="btn btn-ghost" href="${isNew ? '/admin/quotes' : `/admin/quotes/${encodeURIComponent(q.quoteNumber || '')}`}">Avbryt</a>
        <p class="form-error" data-form-error hidden></p>
      </div>
    </form>
  `;
  return layout({
    title: isNew ? 'Skapa offert' : `Redigera ${q.quoteNumber || 'offert'}`,
    active: '/admin/quotes',
    principal, demo, csrfToken, writesEnabled, standaloneQuotesEnabled, content
  });
}

function renderQuoteDetail(options) {
  const {
    detail, principal, demo, csrfToken, writesEnabled, standaloneQuotesEnabled
  } = options;
  const { quote: q, computed, versions, history, outbox = [], availability, effectiveStatus } = detail;
  const isOwner = principal.roles?.includes('Owner');
  const customer = q.customer ?? {};
  const alreadySent = Number(q.lastSentVersion || 0) > 0 && Number(q.version || 1) <= Number(q.lastSentVersion || 0);
  const latestSentVersion = Number(q.lastSentVersion || 0);
  const rowsHtml = computed.rows.length
    ? computed.rows.map((row) => `<tr>
        <td data-label="Beskrivning">${escapeHtml(row.label)}${row.description ? `<span class="cell-sub">${escapeHtml(row.description)}</span>` : ''}${row.included ? `<span class="cell-sub">Ingår utan extra kostnad</span>` : ''}</td>
        <td data-label="Antal">${escapeHtml(String(row.quantity))}</td>
        <td data-label="À-pris">${escapeHtml(formatMoney(row.unitPrice))}</td>
        <td data-label="Moms">${row.vatRate === null ? '—' : `${row.vatRate} % ${row.vatIncluded ? 'inkl.' : 'exkl.'}`}</td>
        <td data-label="Summa">${escapeHtml(formatMoney(row.amount))}</td>
      </tr>`).join('')
    : '<tr><td colspan="5" class="muted">Inga prisrader angivna.</td></tr>';

  const versionsHtml = versions.length
    ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Version</th><th>Skickad</th><th>Av</th><th>Skickad till</th><th>PDF-bilaga</th><th>Total</th><th>Status</th><th></th></tr></thead><tbody>
      ${versions.map((version) => {
        const superseded = Number(version.version) < Number(q.lastSentVersion || 0);
        return `<tr>
        <td data-label="Version">v${escapeHtml(String(version.version))}</td>
        <td data-label="Skickad">${escapeHtml((version.sentAt || '').slice(0, 16).replace('T', ' '))}</td>
        <td data-label="Av">${escapeHtml(version.sentBy || '—')}</td>
        <td data-label="Skickad till">${escapeHtml(version.sentTo || version.customerEmailMasked || '—')}</td>
        <td data-label="PDF-bilaga">${escapeHtml(version.attachmentFilename || '—')}</td>
        <td data-label="Total">${escapeHtml(formatMoney(version.total))}</td>
        <td data-label="Status">${superseded ? statusBadge('SUPERSEDED') : statusBadge('SENT')}</td>
        <td class="cell-actions"><a class="text-link" href="/api/admin/quotes/${encodeURIComponent(q.quoteNumber)}/pdf?version=${encodeURIComponent(String(version.version))}">PDF</a> · <a class="text-link" href="/api/admin/quotes/${encodeURIComponent(q.quoteNumber)}/pdf?version=${encodeURIComponent(String(version.version))}&amp;preview=1">Förhandsgranska</a></td>
      </tr>`;
      }).join('')}
    </tbody></table></div>`
    : '<p class="muted">Ingen version har skickats ännu.</p>';

  const outboxHtml = outbox.length
    ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>Mejltyp</th><th>Mottagare</th><th>Bilaga</th><th>Ämne</th><th>Status</th><th>Leveransstatus</th><th>Resend-ID</th><th>Skickad</th><th>Levererad</th><th>Fel / manuell</th></tr></thead><tbody>
      ${outbox.map((row) => `<tr>
        <td data-label="Mejltyp">${escapeHtml(row.mailType || '—')}</td>
        <td data-label="Mottagare">${escapeHtml(row.mailTo || '—')}</td>
        <td data-label="Bilaga">${escapeHtml(row.attachmentFilename || '—')}</td>
        <td data-label="Ämne">${escapeHtml(row.mailSubject || '—')}</td>
        <td data-label="Status">${escapeHtml(row.status || '—')}</td>
        <td data-label="Leveransstatus">${escapeHtml(row.deliveryStatus || '—')}</td>
        <td data-label="Resend-ID"><span class="cell-sub">${escapeHtml(row.resendId || '—')}</span></td>
        <td data-label="Skickad">${escapeHtml((row.sentAt || '').slice(0, 16).replace('T', ' '))}</td>
        <td data-label="Levererad">${escapeHtml((row.deliveredAt || '').slice(0, 16).replace('T', ' '))}</td>
        <td data-label="Fel / manuell">${escapeHtml(row.manualReviewReason || (row.failedAt ? `Misslyckat ${row.failedAt.slice(0, 16).replace('T', ' ')}` : '—'))}</td>
      </tr>`).join('')}
    </tbody></table></div>`
    : '<p class="muted">Inget mejl har köats för denna offert ännu.</p>';

  const historyHtml = history.length
    ? `<ul class="warning-history-list">${history.map((entry) => `<li>
        <strong>${escapeHtml(entry.action)}</strong>
        <span>${escapeHtml((entry.at || '').slice(0, 16).replace('T', ' '))} · ${escapeHtml(entry.actorName || '—')}</span>
        <p>${escapeHtml(entry.reason || '')}</p>
      </li>`).join('')}</ul>`
    : '<p class="muted">Ingen historik registrerad ännu.</p>';

  const convert = computed.convertible
    ? `<a class="btn btn-secondary" href="/admin/bookings/new?fromQuote=${encodeURIComponent(q.quoteNumber)}">Skapa bokning från offert</a>`
    : `<span class="muted">${escapeHtml(computed.conversionBlockReason || 'Offerten kan inte omvandlas automatiskt.')}</span>`;

  const pdfQuery = latestSentVersion && alreadySent ? `?version=${latestSentVersion}` : '';
  const pdfTarget = `/api/admin/quotes/${encodeURIComponent(q.quoteNumber)}/pdf${pdfQuery}`;
  const previewTarget = `/api/admin/quotes/${encodeURIComponent(q.quoteNumber)}/pdf?preview=1${latestSentVersion && alreadySent ? `&version=${latestSentVersion}` : ''}`;

  const content = `
    ${pageHeader(q.quoteNumber, `${categoryLabel(q.category)} · ${q.eventTitle || customer.name || 'Kund'}`,
      `<a class="btn btn-secondary" href="${previewTarget}" target="_blank" rel="noopener">Förhandsgranska</a>` +
      ` <a class="btn btn-secondary" href="${pdfTarget}">Ladda ned PDF</a>` +
      (isOwner ? ` <a class="btn btn-primary" href="/admin/quotes/${encodeURIComponent(q.quoteNumber)}/edit">Redigera</a>` : ''))}
    ${availabilityBanner(availability)}
    ${computed.legacyExtraGuestRule ? '<div class="notice-banner"><strong>Gammal extragästmodell.</strong> Detta utkast är skapat med en tidigare extragästregel och behöver granskas manuellt. Sparade avtalade priser har inte räknats om automatiskt.</div>' : ''}
    ${q.archived ? `<div class="notice-banner"><strong>Offerten är arkiverad.</strong> Arkiverad ${escapeHtml((q.archivedAt || '').slice(0, 16).replace('T', ' '))}${q.archivedBy ? ` av ${escapeHtml(q.archivedBy)}` : ''}. Den visas inte i standardlistan men historik och underlag bevaras.</div>` : ''}
    <div class="panel panel-actions">
      <div class="panel-heading">
        <div><p class="eyebrow">Status</p><h2>${escapeHtml(statusLabel(effectiveStatus))}</h2></div>
        <div>${statusBadge(effectiveStatus)}</div>
      </div>
      <p class="muted">Arbetsversion: ${escapeHtml(String(q.version || 1))} · Senast skickad: ${escapeHtml(String(q.lastSentVersion || 0))} · Skapad av ${escapeHtml(q.createdBy || '—')} ${escapeHtml((q.createdAt || '').slice(0, 16).replace('T', ' '))}</p>
      ${q.statusReason ? `<p class="muted">Senaste statusmotivering: ${escapeHtml(q.statusReason)}</p>` : ''}
      <div class="badge-row">
        <a class="btn btn-secondary btn-small" href="${previewTarget}" target="_blank" rel="noopener">Förhandsgranska</a>
        <a class="btn btn-secondary btn-small" href="${pdfTarget}">Ladda ned PDF</a>
        ${isOwner && !alreadySent ? `<a class="btn btn-primary btn-small" href="/admin/quotes/${encodeURIComponent(q.quoteNumber)}/send">Skicka offert</a>` : ''}
        ${isOwner ? `<form class="inline-form" data-admin-form="quote-duplicate" data-quote-number="${escapeHtml(q.quoteNumber)}"><button class="btn btn-secondary btn-small" type="submit">Duplicera</button></form>` : ''}
        ${isOwner && !q.archived ? `<form class="inline-form" data-admin-form="quote-delete" data-quote-number="${escapeHtml(q.quoteNumber)}"><button class="btn btn-ghost btn-small" type="submit">Ta bort offert</button></form>` : ''}
        ${isOwner ? convert : ''}
      </div>
      ${alreadySent ? '<p class="price-note">Offerten är redan skickad i denna version. Redigera offerten för att skapa en ny version.</p>' : ''}
      <p class="price-note">Offerten blockerar inte datum, skapar ingen bokning och registrerar ingen betalning.</p>
    </div>

    <section class="panel">
      <div class="panel-heading"><div><p class="eyebrow">Kund</p><h2>${escapeHtml(customer.name || '—')}</h2></div></div>
      <div class="form-grid">
        <div><span class="cell-sub">Företag</span><p>${escapeHtml(customer.company || '—')}</p></div>
        <div><span class="cell-sub">E-post</span><p>${escapeHtml(customer.email || '—')}</p></div>
        <div><span class="cell-sub">Telefon</span><p>${escapeHtml(customer.phone || '—')}</p></div>
        <div><span class="cell-sub">Fakturaadress</span><p>${escapeHtml(customer.invoiceAddress || '—')}</p></div>
        <div class="field-wide"><span class="cell-sub">Intern anteckning</span><p>${escapeHtml(q.internalNote || '—')}</p></div>
      </div>
    </section>

    <section class="panel">
      <div class="panel-heading"><div><p class="eyebrow">Arrangemang</p><h2>Datum och gäster</h2></div></div>
      <div class="form-grid">
        <div><span class="cell-sub">Typ</span><p>${escapeHtml(categoryLabel(q.category))}</p></div>
        <div><span class="cell-sub">Rubrik</span><p>${escapeHtml(q.eventTitle || '—')}</p></div>
        <div><span class="cell-sub">Ankomst</span><p>${q.arrival ? escapeHtml(formatQuoteDate(q.arrival)) : 'Ej fastställt'}</p></div>
        <div><span class="cell-sub">Avresa</span><p>${q.departure ? escapeHtml(formatQuoteDate(q.departure)) : 'Ej fastställt'}</p></div>
        <div><span class="cell-sub">Nätter</span><p>${escapeHtml(String(q.nights || 0))}</p></div>
        <div><span class="cell-sub">Boendeobjekt</span><p>${q.property === 'OTHER' ? 'Annat / specialarrangemang' : 'Stora huset / Herrgården'}</p></div>
        <div><span class="cell-sub">Gäster som ingår i grundpriset</span><p>${escapeHtml(String(computed.includedGuests ?? q.guests ?? 0))}</p></div>
        <div><span class="cell-sub">Extragäster</span><p>${escapeHtml(String(computed.extraGuests ?? 0))}${Number(computed.extraGuests) > 0 ? ` (${escapeHtml(formatMoney(q.extraGuestUnitPrice ?? DEFAULT_EXTRA_GUEST_PRICE))} per gäst${Number(q.extraGuestDiscountPercent) ? `, ${escapeHtml(String(q.extraGuestDiscountPercent))} % rabatt` : ''})` : ''}</p></div>
        ${computed.legacyExtraGuestRule ? `<div><span class="cell-sub">Legacy-extragäster (ej avgiftsbelagda)</span><p>${escapeHtml(String(computed.extraGuestsUnder16 ?? 0))}</p></div>` : ''}
        <div><span class="cell-sub">Totalt antal gäster</span><p>${escapeHtml(String(computed.totalGuests ?? 0))}</p></div>
        <div><span class="cell-sub">Övernattande gäster</span><p>${escapeHtml(String(q.overnightGuests || 0))}</p></div>
        <div><span class="cell-sub">Arrangemangsdatum</span><p>${escapeHtml(q.eventDates || '—')}${q.eventStart ? ` (${escapeHtml(q.eventStart)} – ${escapeHtml(q.eventEnd || '')})` : ''}</p></div>
        <div class="field-wide"><span class="cell-sub">Beskrivning av upplägget</span><p>${escapeHtml(q.stayDescription || '—')}</p></div>
      </div>
    </section>

    <section class="panel">
      <div class="panel-heading"><div><p class="eyebrow">Priser</p><h2>Prisrader och moms</h2></div></div>
      <div class="table-wrap"><table class="data-table">
        <thead><tr><th>Beskrivning</th><th>Antal</th><th>À-pris</th><th>Moms</th><th>Summa</th></tr></thead>
        <tbody>${rowsHtml}</tbody>
      </table></div>
      <p class="price-note">Summa exkl. moms: <strong>${escapeHtml(formatMoney(computed.totals.totalNet))}</strong> · Moms: <strong>${escapeHtml(formatMoney(computed.totals.totalVat))}</strong> · Total inkl. moms: <strong>${escapeHtml(formatMoney(computed.totals.totalGross))}</strong></p>
      ${computed.totals.internalTotal ? `<p class="muted">Internt totalvärde (endast interna rader): ${escapeHtml(formatMoney(computed.totals.internalTotal))}</p>` : ''}
      ${computed.vatMissing.length ? '<p class="notice">Momssats saknas på en eller flera rader. Offerten kan inte skickas förrän momssatserna är valda.</p>' : ''}
      ${(computed.vatWarnings ?? []).length ? `<div class="notice">${computed.vatWarnings.map((warning) => `<p>${escapeHtml(`${warning.label}: vald momssats ${warning.selectedRate} % avviker från normal ${warning.normalRate} %. Kontrollera klassificeringen.`)}</p>`).join('')}</div>` : ''}
      ${(computed.capacityWarnings ?? []).length ? `<div class="notice">${computed.capacityWarnings.map((warning) => `<p>${escapeHtml(warning)}</p>`).join('')}</div>` : ''}
      ${computed.extraGuestPriceWarning ? `<p class="notice">${escapeHtml(computed.extraGuestPriceWarning)}</p>` : ''}
      ${computed.preliminary ? '<p class="notice">Preliminär beräkning – datum är inte fastställda.</p>' : ''}
    </section>

    <section class="panel">
      <div class="panel-heading"><div><p class="eyebrow">Innehåll</p><h2>Texter i offerten</h2></div></div>
      <div class="form-grid">
        <div class="field-wide"><span class="cell-sub">Introduktion</span><p>${escapeHtml(q.intro || '—')}</p></div>
        <div class="field-wide"><span class="cell-sub">Beskrivning</span><p>${escapeHtml(q.description || '—')}</p></div>
        <div class="field-wide"><span class="cell-sub">Vad som ingår</span><p>${escapeHtml(q.included || '—')}</p></div>
        <div class="field-wide"><span class="cell-sub">Vad som inte ingår</span><p>${escapeHtml(q.notIncluded || '—')}</p></div>
        <div class="field-wide"><span class="cell-sub">Specialöverenskommelser</span><p>${escapeHtml(q.specialTerms || '—')}</p></div>
        <div class="field-wide"><span class="cell-sub">Viktig information</span><p>${escapeHtml(q.importantInfo || '—')}</p></div>
        <div class="field-wide"><span class="cell-sub">Kommentarer</span><p>${escapeHtml(q.comments || '—')}</p></div>
      </div>
    </section>

    <section class="panel">
      <div class="panel-heading"><div><p class="eyebrow">Versioner</p><h2>Skickade versioner</h2></div></div>
      ${versionsHtml}
    </section>

    <section class="panel">
      <div class="panel-heading"><div><p class="eyebrow">Mejlhistorik</p><h2>Utkorg och leveransstatus</h2></div></div>
      ${outboxHtml}
    </section>

    <section class="panel">
      <div class="panel-heading"><div><p class="eyebrow">Status</p><h2>Ändra status manuellt</h2></div></div>
      <form class="form-grid" data-admin-form="quote-status" data-quote-number="${escapeHtml(q.quoteNumber)}" data-etag="${escapeHtml(detail.raw.etag || '')}">
        <label class="field"><span>Ny status</span><select name="status">${quoteStatusOptions(effectiveStatus)}</select></label>
        <label class="field field-wide"><span>Motivering *</span><input type="text" name="reason" maxlength="500" required></label>
        <div class="form-actions field-wide">
          <button class="btn btn-primary" type="submit"${isOwner ? '' : ' disabled'}>Spara status</button>
          <p class="form-error" data-form-error hidden></p>
        </div>
      </form>
      <p class="price-note">Statusen Accepterad sätts endast manuellt. Att kunden öppnat mejlet ändrar aldrig status.</p>
    </section>

    <section class="panel">
      <div class="panel-heading"><div><p class="eyebrow">Historik</p><h2>Auditlogg</h2></div></div>
      ${historyHtml}
    </section>
  `;
  return layout({
    title: q.quoteNumber, active: '/admin/quotes', principal, demo, csrfToken,
    writesEnabled, standaloneQuotesEnabled, content
  });
}

function renderQuoteSend(options) {
  const {
    preview, etag, principal, demo, csrfToken, writesEnabled, standaloneQuotesEnabled, outboxEnabled
  } = options;
  const {
    quote: q, computed, validation, availability, alreadySent, existingStatus,
    version, subject, message, mail, recipient, attachmentFilename, attachmentVersion
  } = preview;
  const isOwner = principal.roles?.includes('Owner');
  const canSend = isOwner && outboxEnabled && !alreadySent && validation.ok;
  const pdfPreviewQuery = attachmentVersion && attachmentVersion < Number(q.version || 1)
    ? `version=${encodeURIComponent(String(attachmentVersion))}&amp;preview=1`
    : 'preview=1&amp;final=1';
  const alreadySentNote = alreadySent
    ? `<div class="notice-banner"><strong>Offerten är redan skickad i denna version till samma mottagare (${escapeHtml(existingStatus || 'Skickad')}).</strong> Redigera offerten för att skapa en ny version, eller ändra mottagare om du ska skicka samma version till någon annan.</div>`
    : '';
  const errorList = validation.ok
    ? ''
    : `<div class="notice"><strong>Offerten kan inte skickas ännu:</strong><ul>${validation.errors.map((error) => `<li>${escapeHtml(error)}</li>`).join('')}</ul></div>`;
  const content = `
    ${pageHeader(`Skicka offert ${q.quoteNumber}`, 'Kontrollera mottagare, ämnesrad, meddelande och version innan du skickar')}
    <div class="notice-banner">
      <strong>Offerten är inte en bokning.</strong> Mejlet skickas via befintlig utkorg och Logic App/Resend.
      Ingen bokning, kalenderblockering, Airbnb-blockering eller betalning skapas.
    </div>
    ${availabilityBanner(availability)}
    ${errorList}
    ${!outboxEnabled ? '<div class="notice-banner"><strong>Mejlutskick är inte aktiverat i denna miljö.</strong> Knappen Skicka är därför avstängd.</div>' : ''}
    ${alreadySent ? alreadySentNote : ''}
    <section class="panel">
      <div class="panel-heading"><div><p class="eyebrow">Sammanfattning</p><h2>Version ${escapeHtml(String(version))}</h2></div></div>
      <div class="form-grid">
        <div><span class="cell-sub">Mottagare</span><p>${escapeHtml(recipient || '—')}</p></div>
        <div><span class="cell-sub">Kund</span><p>${escapeHtml(q.customer?.name || '—')}</p></div>
        <div><span class="cell-sub">Totalbelopp inkl. moms</span><p><strong>${escapeHtml(formatMoney(computed.totals.totalGross))}</strong></p></div>
        <div><span class="cell-sub">PDF-bilaga</span><p>${escapeHtml(attachmentFilename)} (version ${escapeHtml(String(attachmentVersion))}) · application/pdf</p><p><a class="text-link" href="/api/admin/quotes/${encodeURIComponent(q.quoteNumber)}/pdf?${pdfPreviewQuery}" target="_blank" rel="noopener">Förhandsgranska PDF</a></p></div>
      </div>
    </section>
    <form class="panel admin-booking-form" data-admin-form="quote-send" data-quote-number="${escapeHtml(q.quoteNumber)}" data-etag="${escapeHtml(etag || '')}">
      <section class="form-section">
        <div class="panel-heading"><div><p class="eyebrow">Mejl</p><h2>Mottagare, ämnesrad och meddelande</h2></div></div>
        <label class="field"><span>Mottagare</span><input type="email" name="to" maxlength="320" value="${escapeHtml(recipient)}" autocomplete="off"></label>
        <label class="field"><span>Ämnesrad</span><input type="text" name="subject" maxlength="200" value="${escapeHtml(subject)}"></label>
        <label class="field"><span>Meddelande</span><textarea name="message" rows="6" maxlength="4000">${escapeHtml(message)}</textarea></label>
        <p class="price-note">PDF-filen ${escapeHtml(attachmentFilename)} bifogas automatiskt och är låst till version ${escapeHtml(String(attachmentVersion))}. Ingen publik länk skapas.</p>
      </section>
      <section class="form-section">
        <div class="panel-heading"><div><p class="eyebrow">Förhandsvisning</p><h2>Textversion av mejlet</h2></div></div>
        <pre class="preview-block">${escapeHtml(mail.body)}</pre>
      </section>
      <div class="form-actions">
        <button class="btn btn-primary" type="submit"${canSend ? '' : ' disabled'}>Skicka offert</button>
        <a class="btn btn-ghost" href="/admin/quotes/${encodeURIComponent(q.quoteNumber)}">Tillbaka</a>
        <p class="form-error" data-form-error hidden></p>
      </div>
    </form>
  `;
  return layout({
    title: `Skicka ${q.quoteNumber}`, active: '/admin/quotes', principal, demo, csrfToken,
    writesEnabled, standaloneQuotesEnabled, content
  });
}

module.exports = {
  renderQuotesList,
  renderQuoteForm,
  renderQuoteDetail,
  renderQuoteSend
};

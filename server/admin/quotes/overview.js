'use strict';

// Presentationslager för offertens prisöversikt. Alla belopp kommer från
// computeQuote() så att översikt, sparad offert och PDF alltid visar samma
// summor. Modulen ändrar aldrig priser eller prisregler.

const { escapeHtml, formatMoney } = require('../domain');

function round2(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.round((number + Number.EPSILON) * 100) / 100;
}

function numberOrZero(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function signedMoney(amount) {
  const value = round2(amount);
  if (value < 0) return `−${formatMoney(Math.abs(value))}`;
  return formatMoney(value);
}

function isManualRow(row) {
  if (row.source === 'automatic') return false;
  if (row.source === 'manual') return true;
  return !['lodging', 'lodgingDiscount', 'extraGuests'].includes(row.id) && row.kind !== 'addon';
}

function lineFromCostRow(row, options = {}) {
  const quantity = numberOrZero(row.quantity);
  const unitPrice = numberOrZero(row.unitPrice);
  const base = round2(quantity * unitPrice);
  const listAmount = round2(options.listAmount ?? (base || numberOrZero(row.amount)));
  const discountAmount = round2(options.discountAmount ?? numberOrZero(row.discountAmount));
  const finalAmount = round2(options.finalAmount ?? numberOrZero(row.amount));
  return {
    id: row.id,
    label: row.label || 'Prisrad',
    description: row.description || '',
    meta: options.meta || '',
    tag: options.tag || (isManualRow(row) ? 'Manuell' : 'Automatisk'),
    tagTone: options.tagTone || (isManualRow(row) ? 'manual' : 'auto'),
    quantity,
    unitPrice,
    listAmount,
    discountAmount,
    discountPercent: round2(options.discountPercent ?? numberOrZero(row.discountPercent)),
    discountNote: options.discountNote || '',
    finalAmount,
    isDiscount: options.isDiscount === true,
    isSubtotal: options.isSubtotal === true,
    included: row.included === true
  };
}

function buildPriceOverview(quoteData, computed, validation = null) {
  const rows = Array.isArray(computed?.rows) ? computed.rows : [];
  const standard = computed?.standard || null;
  const groups = [];

  const lodgingRow = rows.find((row) => row.id === 'lodging');
  const lodgingDiscountRow = rows.find((row) => row.id === 'lodgingDiscount');
  const extraGuestRow = rows.find((row) => row.id === 'extraGuests');
  const addonRows = rows.filter((row) => row.kind === 'addon');
  const manualRows = rows.filter((row) => isManualRow(row));
  const manualCharges = manualRows.filter((row) => row.kind !== 'discount');
  const manualDiscounts = manualRows.filter((row) => row.kind === 'discount');

  const lodgingLines = [];
  if (lodgingRow || standard) {
    const nights = numberOrZero(standard?.nights ?? quoteData?.nights);
    const lodgingBase = round2(standard?.lodgingBase ?? lodgingRow?.amount ?? 0);
    const discountAmount = round2(
      standard?.discountAmount ?? (lodgingDiscountRow ? Math.abs(numberOrZero(lodgingDiscountRow.amount)) : 0)
    );
    const discountPercent = round2(
      standard?.discount?.percent ?? lodgingDiscountRow?.discountPercent ?? 0
    );
    const discountLabel = standard?.discount?.label || lodgingDiscountRow?.label || 'Rabatt';
    const lodgingAfterDiscount = round2(
      standard?.lodgingAfterDiscount ?? Math.max(0, lodgingBase - discountAmount)
    );
    const nightText = `${nights} ${nights === 1 ? 'natt' : 'nätter'}`;

    lodgingLines.push({
      id: 'lodging',
      label: lodgingRow?.label || `Boende (${nightText})`,
      description: lodgingRow?.description || '',
      meta: nightText,
      tag: 'Automatisk',
      tagTone: 'auto',
      quantity: nights,
      unitPrice: lodgingBase,
      listAmount: lodgingBase,
      discountAmount: 0,
      discountPercent: 0,
      discountNote: '',
      finalAmount: lodgingBase,
      isDiscount: false,
      isSubtotal: false,
      included: false
    });

    if (discountAmount > 0) {
      lodgingLines.push({
        id: 'lodgingDiscount',
        label: `Automatisk rabatt – ${discountLabel}`,
        description: `${discountPercent} % rabatt på boendet`,
        meta: `${discountPercent} %`,
        tag: 'Automatisk',
        tagTone: 'auto',
        quantity: 1,
        unitPrice: discountAmount,
        listAmount: 0,
        discountAmount,
        discountPercent,
        discountNote: `${discountPercent} %`,
        finalAmount: -discountAmount,
        isDiscount: true,
        isSubtotal: false,
        included: false
      });

      lodgingLines.push({
        id: 'lodgingAfterDiscount',
        label: 'Boendepris efter rabatt',
        description: '',
        meta: '',
        tag: '',
        tagTone: '',
        quantity: 1,
        unitPrice: lodgingAfterDiscount,
        listAmount: lodgingAfterDiscount,
        discountAmount: 0,
        discountPercent: 0,
        discountNote: '',
        finalAmount: lodgingAfterDiscount,
        isDiscount: false,
        isSubtotal: true,
        included: false
      });
    }
    groups.push({ key: 'lodging', title: 'Boende', lines: lodgingLines });
  } else if (quoteData?.useStandardPricing) {
    groups.push({
      key: 'lodging',
      title: 'Boende',
      lines: [],
      note: 'Boendepriset beräknas när ankomstdatum och avresedatum är ifyllda.'
    });
  }

  if (extraGuestRow) {
    const discountPercent = round2(extraGuestRow.discountPercent);
    const discountAmount = round2(extraGuestRow.discountAmount);
    groups.push({
      key: 'extraGuests',
      title: 'Extragäster',
      lines: [lineFromCostRow(extraGuestRow, {
        meta: `${numberOrZero(extraGuestRow.quantity)} st × ${formatMoney(extraGuestRow.unitPrice)} · utöver ${computed.includedGuests ?? ''} gäster som ingår`,
        discountNote: discountAmount > 0 ? `${discountPercent} % manuell rabatt` : ''
      })]
    });
  }

  if (addonRows.length) {
    groups.push({
      key: 'addons',
      title: 'Städning, lakan, ved och övriga tillval',
      lines: addonRows.map((row) => lineFromCostRow(row, {
        meta: `${numberOrZero(row.quantity)} × ${formatMoney(row.unitPrice)}`
      }))
    });
  } else if (quoteData?.useStandardPricing && computed.preliminary) {
    const selectedAddons = quoteData?.addons && Object.values(quoteData.addons).some((value) => value === true);
    if (selectedAddons) {
      groups.push({
        key: 'addons',
        title: 'Städning, lakan, ved och övriga tillval',
        lines: [],
        note: 'Valda tillval beräknas när datum är fastställda.'
      });
    }
  }

  if (manualCharges.length) {
    groups.push({
      key: 'manual',
      title: 'Manuella prisrader',
      lines: manualCharges.map((row) => lineFromCostRow(row, {
        meta: row.included
          ? 'Ingår utan extra kostnad'
          : `${numberOrZero(row.quantity)} × ${formatMoney(row.unitPrice)}`,
        discountNote: numberOrZero(row.discountAmount) > 0
          ? `${round2(row.discountPercent)} % manuell rabatt`
          : ''
      }))
    });
  }

  if (manualDiscounts.length) {
    groups.push({
      key: 'manualDiscounts',
      title: 'Manuella rabatter',
      lines: manualDiscounts.map((row) => {
        const base = round2(numberOrZero(row.quantity) * numberOrZero(row.unitPrice));
        return lineFromCostRow(row, {
          tag: 'Manuell',
          tagTone: 'manual',
          listAmount: base,
          discountAmount: base,
          discountNote: 'Manuellt tillagd rabatt',
          finalAmount: -Math.abs(numberOrZero(row.amount)),
          isDiscount: true
        });
      })
    });
  }

  const warnings = [];
  if (computed?.preliminary) {
    warnings.push('Preliminär beräkning – datum är inte fastställda. Slutligt boendepris bekräftas när ankomst- och avresedatum är ifyllda.');
  }
  const missing = Array.isArray(validation?.errors) ? validation.errors.slice() : [];
  if (Array.isArray(computed?.vatMissing) && computed.vatMissing.length) {
    const vatMessage = 'Momssats saknas på en eller flera rader.';
    if (!missing.some((message) => /moms/i.test(message))) missing.push(vatMessage);
  }

  const vatRows = Array.isArray(computed?.vatRows) ? computed.vatRows : [];
  const totals = computed?.totals ?? { totalNet: 0, totalVat: 0, totalGross: 0 };

  return {
    groups,
    warnings,
    missing,
    validationOk: missing.length === 0,
    vatRows,
    totals: {
      totalNet: round2(totals.totalNet),
      totalVat: round2(totals.totalVat),
      totalGross: round2(totals.totalGross),
      internalTotal: round2(totals.internalTotal)
    },
    nights: numberOrZero(computed?.standard?.nights ?? quoteData?.nights),
    totalGuests: computed?.totalGuests ?? numberOrZero(quoteData?.guests),
    includedGuests: computed?.includedGuests ?? 0,
    extraGuests: computed?.extraGuests ?? 0
  };
}

function renderOverviewLine(line) {
  const classes = ['price-overview-line'];
  if (line.isDiscount) classes.push('is-discount');
  if (line.isSubtotal) classes.push('is-subtotal');
  if (line.included) classes.push('is-included');
  const parts = [];
  if (line.description) parts.push(escapeHtml(line.description));
  if (line.discountNote) parts.push(escapeHtml(line.discountNote));
  const meta = parts.join(' · ');
  const listText = line.listAmount > 0 || !line.isDiscount ? signedMoney(line.listAmount) : '—';
  const discountText = line.discountAmount > 0
    ? signedMoney(-Math.abs(line.discountAmount))
    : '—';
  return `<div class="${classes.join(' ')}">
    <div class="price-overview-line-head">
      <span class="price-overview-label">${escapeHtml(line.label)}</span>
      ${line.tag ? `<span class="price-tag price-tag-${escapeHtml(line.tagTone || 'auto')}">${escapeHtml(line.tag)}</span>` : ''}
    </div>
    ${line.meta || meta ? `<div class="price-overview-meta">${escapeHtml(line.meta || '')}${line.meta && meta ? ' · ' : ''}${meta}</div>` : ''}
    <div class="price-overview-amounts">
      <span class="price-overview-amount"><span class="amount-cap">Ordinarie</span><strong>${escapeHtml(line.isDiscount && line.listAmount <= 0 ? '—' : listText)}</strong></span>
      <span class="price-overview-amount"><span class="amount-cap">Rabatt</span><strong class="${line.discountAmount > 0 ? 'is-discount' : ''}">${escapeHtml(discountText)}</strong></span>
      <span class="price-overview-amount"><span class="amount-cap">Slutpris</span><strong class="is-final ${line.finalAmount < 0 ? 'is-discount' : ''}">${escapeHtml(signedMoney(line.finalAmount))}</strong></span>
    </div>
  </div>`;
}

function renderPriceOverviewHtml(overview) {
  const view = overview && overview.groups ? overview : buildPriceOverview({}, { rows: [], totals: { totalNet: 0, totalVat: 0, totalGross: 0 } });
  const statusBadges = [];
  if (view.warnings.length) statusBadges.push('<span class="badge badge-preliminary">Preliminär</span>');
  if (!view.validationOk) statusBadges.push('<span class="badge badge-warning">Obligatoriska uppgifter saknas</span>');
  if (view.validationOk && !view.warnings.length) statusBadges.push('<span class="badge badge-confirmed">Pris uppdaterat</span>');

  const warningsHtml = view.warnings.length
    ? `<div class="price-overview-notice" role="status">${view.warnings.map((warning) => `<p>${escapeHtml(warning)}</p>`).join('')}</div>`
    : '';
  const missingHtml = view.missing.length
    ? `<div class="price-overview-alert" role="alert"><strong>Obligatoriska uppgifter saknas:</strong><ul>${view.missing.map((message) => `<li>${escapeHtml(message)}</li>`).join('')}</ul></div>`
    : '';

  const groupsHtml = view.groups.map((group) => `<div class="price-overview-group">
    <h3>${escapeHtml(group.title)}</h3>
    ${group.note ? `<p class="price-overview-group-note">${escapeHtml(group.note)}</p>` : ''}
    ${group.lines.map(renderOverviewLine).join('')}
  </div>`).join('');

  const vatRowsHtml = view.vatRows.map((vat) => `<div class="price-overview-total-row">
      <span>Moms ${escapeHtml(String(vat.rate))} % <span class="price-overview-vat-base">(underlag ${escapeHtml(formatMoney(vat.net))})</span></span>
      <strong>${escapeHtml(formatMoney(vat.vat))}</strong>
    </div>`).join('');

  return `<div class="price-overview" data-quote-overview>
    <div class="price-overview-status">
      ${statusBadges.join('')}
      ${view.nights > 0 ? `<span class="price-overview-summary">${escapeHtml(String(view.nights))} ${view.nights === 1 ? 'natt' : 'nätter'} · ${escapeHtml(String(view.totalGuests))} gäster</span>` : ''}
    </div>
    ${warningsHtml}
    ${missingHtml}
    ${groupsHtml}
    <div class="price-overview-totals">
      <div class="price-overview-total-row"><span>Summa exkl. moms</span><strong>${escapeHtml(formatMoney(view.totals.totalNet))}</strong></div>
      ${vatRowsHtml}
      <div class="price-overview-total-row"><span>Moms totalt</span><strong>${escapeHtml(formatMoney(view.totals.totalVat))}</strong></div>
      <div class="price-overview-total-row is-grand"><span>Totalt inkl. moms</span><strong>${escapeHtml(formatMoney(view.totals.totalGross))}</strong></div>
      ${view.totals.internalTotal ? `<div class="price-overview-total-row is-internal"><span>Internt totalvärde (endast interna rader)</span><strong>${escapeHtml(formatMoney(view.totals.internalTotal))}</strong></div>` : ''}
    </div>
  </div>`;
}

module.exports = {
  buildPriceOverview,
  renderPriceOverviewHtml,
  renderOverviewLine
};

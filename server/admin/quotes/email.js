'use strict';

const { MAIL } = require('../../booking/mail');
const {
  MAIL_BRAND,
  escapeHtml,
  emailShell,
  sectionTitle,
  detailRow,
  contactBlockHtml,
  contactBlockText,
  formatSek
} = require('../../booking/mail-templates');
const { quoteDocumentData, formatQuoteDate } = require('./model');

function linesToHtml(text) {
  if (!text) return '';
  const paragraphs = String(text).split(/\n{2,}/).map((part) => part.trim()).filter(Boolean);
  return paragraphs.map((paragraph) => {
    const rows = paragraph.split('\n').map((line) => line.trim()).filter(Boolean);
    if (rows.length > 1 && rows.every((line) => line.startsWith('- ') || line.startsWith('• '))) {
      return `<ul style="margin:8px 0 14px;padding-left:20px;font-size:15px;line-height:1.65;color:${MAIL_BRAND.dark};">${rows
        .map((line) => `<li style="margin:4px 0;">${escapeHtml(line.replace(/^[-•]\s*/, ''))}</li>`)
        .join('')}</ul>`;
    }
    return `<p style="margin:0 0 12px;font-size:15px;line-height:1.65;color:${MAIL_BRAND.dark};">${escapeHtml(paragraph).replace(/\n/g, '<br>')}</p>`;
  }).join('');
}

function priceRowsHtml(rows) {
  const body = rows.map((row) => {
    const isSummary = ['subtotal', 'vat', 'total'].includes(row.kind);
    const weight = row.total ? '700' : (isSummary ? '600' : '400');
    const vat = row.kind === 'total' || row.kind === 'subtotal'
      ? ''
      : (row.vatRate === null || row.vatRate === undefined
        ? '—'
        : `${row.vatRate} % ${row.vatIncluded ? 'inkl.' : 'exkl.'}`);
    const description = [row.description, row.note].filter(Boolean).join(' · ');
    return `<tr${row.total ? ` style="background:${MAIL_BRAND.background};"` : ''}>
<td style="padding:8px 6px;border-bottom:1px solid ${MAIL_BRAND.border};font-size:14px;line-height:1.5;color:${MAIL_BRAND.dark};font-weight:${weight};">${escapeHtml(row.label)}${description ? `<br><span style="font-size:12px;color:${MAIL_BRAND.muted};">${escapeHtml(description)}</span>` : ''}</td>
<td style="padding:8px 6px;border-bottom:1px solid ${MAIL_BRAND.border};font-size:13px;text-align:right;color:${MAIL_BRAND.dark};">${row.kind === 'total' || row.kind === 'subtotal' || row.kind === 'vat' ? '' : escapeHtml(String(row.quantity))}</td>
<td style="padding:8px 6px;border-bottom:1px solid ${MAIL_BRAND.border};font-size:13px;text-align:right;color:${MAIL_BRAND.dark};">${row.kind === 'total' || row.kind === 'subtotal' || row.kind === 'vat' ? '' : escapeHtml(formatSek(row.unitPrice))}</td>
<td style="padding:8px 6px;border-bottom:1px solid ${MAIL_BRAND.border};font-size:12px;text-align:right;color:${MAIL_BRAND.muted};">${escapeHtml(vat)}</td>
<td style="padding:8px 6px;border-bottom:1px solid ${MAIL_BRAND.border};font-size:14px;text-align:right;color:${MAIL_BRAND.dark};font-weight:${weight};">${escapeHtml(formatSek(row.amount))}</td>
</tr>`;
  }).join('');
  return `<div style="overflow-x:auto;margin:10px 0 14px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;min-width:420px;">
<thead><tr>
<th align="left" style="padding:8px 6px;border-bottom:2px solid ${MAIL_BRAND.gold};font-size:11px;letter-spacing:1px;text-transform:uppercase;color:${MAIL_BRAND.muted};">Beskrivning</th>
<th align="right" style="padding:8px 6px;border-bottom:2px solid ${MAIL_BRAND.gold};font-size:11px;letter-spacing:1px;text-transform:uppercase;color:${MAIL_BRAND.muted};">Antal</th>
<th align="right" style="padding:8px 6px;border-bottom:2px solid ${MAIL_BRAND.gold};font-size:11px;letter-spacing:1px;text-transform:uppercase;color:${MAIL_BRAND.muted};">À-pris</th>
<th align="right" style="padding:8px 6px;border-bottom:2px solid ${MAIL_BRAND.gold};font-size:11px;letter-spacing:1px;text-transform:uppercase;color:${MAIL_BRAND.muted};">Moms</th>
<th align="right" style="padding:8px 6px;border-bottom:2px solid ${MAIL_BRAND.gold};font-size:11px;letter-spacing:1px;text-transform:uppercase;color:${MAIL_BRAND.muted};">Summa</th>
</tr></thead>
<tbody>${body}</tbody>
</table></div>`;
}

function buildQuoteEmail({ quoteData, computed, terms, termsVersion, subject, message, recipient, attachmentFilename }) {
  const data = quoteDocumentData(quoteData, computed);
  const customer = data.customer ?? {};
  const firstName = String(customer.name ?? '').trim().split(/\s+/)[0] ?? '';
  const greeting = firstName ? `Hej ${firstName},` : 'Hej,';
  const introMessage = String(message ?? '').trim() || String(quoteData.intro ?? '').trim() ||
    'Tack för att ni kontaktade oss! Här kommer vårt offertförslag från Skadevi Herrgård.';
  const emailSubject = String(subject ?? '').trim() ||
    `Er offert från Skadevi Herrgård – ${quoteData.quoteNumber}`;

  const detailRows = [
    ['Offertnummer', quoteData.quoteNumber],
    ['Offertdatum', data.quoteDateText || formatQuoteDate(data.quoteDate, '')],
    ['Giltig till', data.validUntilText || formatQuoteDate(data.validUntil, '')],
    ['Version', String(quoteData.version || 1)],
    ...(attachmentFilename ? [['Bifogad PDF', attachmentFilename]] : [])
  ];
  const stayRows = [];
  if (data.arrival && data.departure) {
    stayRows.push(['Ankomst', data.arrivalText], ['Avresa', data.departureText], ['Antal nätter', String(data.nights)]);
  } else {
    stayRows.push(['Datum', 'Ej fastställt']);
  }
  if (data.totalGuests || data.guests) stayRows.push(['Antal gäster', String(data.totalGuests || data.guests || 0)]);
  if (data.property !== 'OTHER' && !data.legacyExtraGuestRule) {
    stayRows.push(['Gäster som ingår i grundpriset', String(data.includedGuests ?? data.guests ?? 0)]);
  }
  if (data.extraGuests) {
    stayRows.push(['Extragäster', String(data.extraGuests)]);
  }
  if (data.extraGuestsUnder16) {
    stayRows.push(['Legacy-extragäster (ej avgiftsbelagda)', String(data.extraGuestsUnder16)]);
  }
  if (data.overnightGuests) stayRows.push(['Övernattande gäster', String(data.overnightGuests)]);
  if (data.eventDates) stayRows.push(['Arrangemangsdatum', data.eventDates]);
  if (data.eventStartText) stayRows.push(['Arrangemang från', data.eventStartText]);
  if (data.eventEndText) stayRows.push(['Arrangemang till', data.eventEndText]);

  const customerRows = [
    ['Kund', customer.name || '—'],
    ...(customer.company ? [['Företag', customer.company]] : []),
    ['E-post', customer.email || '—'],
    ...(customer.phone ? [['Telefon', customer.phone]] : []),
    ...(customer.invoiceAddress ? [['Fakturaadress', customer.invoiceAddress]] : [])
  ];

  const sections = [];
  if (quoteData.description || data.stayDescription) {
    sections.push(sectionTitle('Beskrivning av erbjudandet'));
    if (data.stayDescription) sections.push(linesToHtml(data.stayDescription));
    if (quoteData.description) sections.push(linesToHtml(quoteData.description));
  }
  if (quoteData.included) {
    sections.push(sectionTitle('Vad som ingår'));
    sections.push(linesToHtml(quoteData.included));
  }
  if (quoteData.notIncluded) {
    sections.push(sectionTitle('Vad som inte ingår'));
    sections.push(linesToHtml(quoteData.notIncluded));
  }
  if (quoteData.specialTerms) {
    sections.push(sectionTitle('Specialöverenskommelser'));
    sections.push(linesToHtml(quoteData.specialTerms));
  }
  if (quoteData.importantInfo) {
    sections.push(sectionTitle('Viktig information'));
    sections.push(linesToHtml(quoteData.importantInfo));
  }
  if (quoteData.comments) {
    sections.push(sectionTitle('Kommentarer'));
    sections.push(linesToHtml(quoteData.comments));
  }

  const termsHtml = terms
    ? `<p style="margin:0 0 8px;font-size:14px;line-height:1.65;color:${MAIL_BRAND.dark};">${escapeHtml(terms).replace(/\n/g, '<br>')}</p>`
    : `<p style="margin:0 0 8px;font-size:14px;line-height:1.65;color:${MAIL_BRAND.dark};">Aktuella boknings- och avbokningsvillkor framgår av Skadevi Herrgårds villkor och bekräftas i samband med bokning.</p>`;
  const paymentTerms = 'Betalningsvillkor: Offerten är ett erbjudande och ingen betalning har skett. Betalning och bokningsvillkor bekräftas separat i samband med att bokningen skapas.';

  const content = `<p style="margin:0 0 6px;text-align:center;font-size:15px;color:${MAIL_BRAND.muted};">${escapeHtml(greeting)}</p>
<p style="margin:0 0 18px;text-align:center;font-size:15px;line-height:1.7;">${escapeHtml(introMessage).replace(/\n/g, '<br>')}</p>
${sectionTitle('Offertuppgifter')}
${detailRows.map(([label, value]) => detailRow(label, value)).join('')}
${sectionTitle('Kund')}
${customerRows.map(([label, value]) => detailRow(label, value)).join('')}
${sectionTitle('Arrangemang och vistelse')}
${detailRow('Typ av arrangemang', data.categoryLabel)}
${data.eventTitle ? detailRow('Rubrik', data.eventTitle) : ''}
${stayRows.map(([label, value]) => detailRow(label, value)).join('')}
${data.intro && data.intro !== introMessage ? `${sectionTitle('Introduktion')}${linesToHtml(data.intro)}` : ''}
${sections.join('')}
${sectionTitle('Priser')}
${priceRowsHtml(computed.rows.map((row) => ({
    ...row,
    kind: row.kind,
    note: row.included ? 'Ingår utan extra kostnad' : ''
  })).concat([
    { label: 'Summa exklusive moms', amount: data.totals.totalNet, kind: 'subtotal' },
    ...(data.vatRows.length
      ? data.vatRows.map((vat) => ({ label: `Moms ${vat.rate} %`, amount: vat.vat, kind: 'vat' }))
      : [{ label: 'Moms', amount: data.totals.totalVat, kind: 'vat' }]),
    { label: 'Totalbelopp inklusive moms', amount: data.totals.totalGross, kind: 'total', total: true }
  ]))}
<p style="margin:0 0 10px;font-size:13px;line-height:1.65;color:${MAIL_BRAND.muted};">Offertens giltighetstid: till och med ${escapeHtml(data.validUntilText || formatQuoteDate(data.validUntil, ''))}.</p>
${sectionTitle('Villkor och betalningsinformation')}
<p style="margin:0 0 8px;font-size:14px;line-height:1.65;color:${MAIL_BRAND.dark};">${escapeHtml(paymentTerms)}</p>
${termsHtml}
<div style="margin:16px 0 0;padding:14px 16px;background:${MAIL_BRAND.background};border-left:3px solid ${MAIL_BRAND.gold};font-size:14px;line-height:1.6;color:${MAIL_BRAND.dark};">
<strong>Offerten är inte en bokning.</strong> Den låser inte datumen och påverkar inte kalendern. Tillgängligheten kan förändras fram till faktisk bokningsbekräftelse.
</div>
<p style="margin:22px 0 0;font-size:15px;">Har ni frågor är ni alltid välkomna att kontakta oss.</p>
<p style="margin:18px 0 0;font-size:15px;">Vänliga hälsningar,<br><strong style="font-family:Georgia,'Times New Roman',serif;font-weight:normal;font-size:17px;">Skadevi Herrgård</strong></p>
${contactBlockHtml()}`;

  const textLines = [
    greeting,
    '',
    introMessage,
    '',
    'Offertuppgifter:',
    ...detailRows.map(([label, value]) => `${label}: ${value}`),
    '',
    'Kund:',
    ...customerRows.map(([label, value]) => `${label}: ${value}`),
    '',
    'Arrangemang och vistelse:',
    `Typ av arrangemang: ${data.categoryLabel}`,
    ...(data.eventTitle ? [`Rubrik: ${data.eventTitle}`] : []),
    ...stayRows.map(([label, value]) => `${label}: ${value}`),
    '',
    ...(data.intro ? ['Introduktion:', data.intro, ''] : []),
    ...(data.stayDescription ? ['Beskrivning:', data.stayDescription, ''] : []),
    ...(quoteData.description ? [quoteData.description, ''] : []),
    'Priser:',
    ...computed.rows.map((row) => `${row.label}${row.included ? ' (ingår utan extra kostnad)' : ''} – antal ${row.quantity} × ${formatSek(row.unitPrice)} = ${formatSek(row.amount)}`),
    `Summa exklusive moms: ${formatSek(data.totals.totalNet)}`,
    ...(data.vatRows.length
      ? data.vatRows.map((vat) => `Moms ${vat.rate} %: ${formatSek(vat.vat)}`)
      : [`Moms: ${formatSek(data.totals.totalVat)}`]),
    `Totalbelopp inklusive moms: ${formatSek(data.totals.totalGross)}`,
    '',
    `Offertens giltighetstid: till och med ${data.validUntilText || formatQuoteDate(data.validUntil, '')}.`,
    '',
    ...(quoteData.included ? ['Vad som ingår:', quoteData.included, ''] : []),
    ...(quoteData.notIncluded ? ['Vad som inte ingår:', quoteData.notIncluded, ''] : []),
    ...(quoteData.specialTerms ? ['Specialöverenskommelser:', quoteData.specialTerms, ''] : []),
    ...(quoteData.importantInfo ? ['Viktig information:', quoteData.importantInfo, ''] : []),
    ...(quoteData.comments ? ['Kommentarer:', quoteData.comments, ''] : []),
    paymentTerms,
    terms ? `Villkor (${termsVersion || 'aktuell version'}): ${terms}` : '',
    '',
    'Offerten är inte en bokning. Den låser inte datumen och påverkar inte kalendern. Tillgängligheten kan förändras fram till faktisk bokningsbekräftelse.',
    '',
    'Har ni frågor är ni alltid välkomna att kontakta oss.',
    'Vänliga hälsningar,',
    'Skadevi Herrgård',
    '',
    ...contactBlockText().split('\n')
  ];

  return {
    mailType: 'GUEST_QUOTE_SENT',
    to: recipient || customer.email,
    replyTo: MAIL.replyTo,
    subject: emailSubject,
    html: emailShell('Er offert från Skadevi Herrgård', content, {
      preheader: `Offert ${quoteData.quoteNumber} – giltig till ${data.validUntilText || ''}`
    }),
    body: textLines.filter((line) => line !== undefined && line !== null).join('\n')
  };
}

module.exports = { buildQuoteEmail };

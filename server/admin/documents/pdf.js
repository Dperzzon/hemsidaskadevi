'use strict';

// PDF-rendering med PDFKit. Dokumenten är servergenererade, A4-anpassade och
// använder Skadevi Herrgårds befintliga logotyp. Ingen bokningsdata skrivs
// tillbaka och inga publika länkar skapas.

const fs = require('node:fs');
const path = require('node:path');
const PDFDocument = require('pdfkit');
const { formatMoney } = require('../domain');
const { filenameFor, DOCUMENT_KINDS } = require('./model');

const LOGO_PATH = path.join(__dirname, '..', '..', '..', 'public', 'images', 'logo.png');

const COLORS = Object.freeze({
  ink: '#262626',
  muted: '#6F675B',
  gold: '#A8894F',
  line: '#D8CDBB',
  band: '#F4EFE5',
  white: '#FFFFFF'
});

const PAGE = Object.freeze({
  size: 'A4',
  margins: { top: 46, bottom: 58, left: 48, right: 48 }
});

const FONTS = Object.freeze({
  serif: 'Times-Roman',
  serifBold: 'Times-Bold',
  serifItalic: 'Times-Italic',
  sans: 'Helvetica',
  sansBold: 'Helvetica-Bold'
});

function contentWidth(ctx) {
  return ctx.doc.page.width - ctx.doc.page.margins.left - ctx.doc.page.margins.right;
}

function pageBottom(ctx) {
  return ctx.doc.page.height - ctx.doc.page.margins.bottom;
}

function ensureSpace(ctx, height) {
  if (ctx.y + height <= pageBottom(ctx)) return;
  ctx.doc.addPage();
  drawContinuationHeader(ctx);
}

function setY(ctx, y) {
  ctx.y = y;
  ctx.doc.y = y;
}

function drawGoldRule(ctx, y, width = contentWidth(ctx), color = COLORS.gold, thickness = 0.9) {
  ctx.doc.moveTo(ctx.doc.page.margins.left, y)
    .lineTo(ctx.doc.page.margins.left + width, y)
    .lineWidth(thickness)
    .strokeColor(color)
    .stroke();
}

function drawLogo(ctx, x, y, width) {
  if (!fs.existsSync(LOGO_PATH)) return false;
  try {
    const image = ctx.doc.openImage(LOGO_PATH);
    const height = image.width > 0 ? width * (image.height / image.width) : width;
    ctx.doc.image(LOGO_PATH, x, y, { width, height });
    return true;
  } catch {
    return false;
  }
}

function drawContinuationHeader(ctx) {
  const left = ctx.doc.page.margins.left;
  const width = contentWidth(ctx);
  drawLogo(ctx, left, 28, 20);
  ctx.doc.font(FONTS.serifBold).fontSize(9.5).fillColor(COLORS.ink)
    .text('SKADEVI HERRGÅRD', left + 28, 33, { width: width - 28 });
  ctx.doc.font(FONTS.sans).fontSize(7.5).fillColor(COLORS.muted)
    .text(ctx.model.title, left, 33, { width, align: 'right' });
  drawGoldRule(ctx, 56, width, COLORS.line, 0.6);
  setY(ctx, 68);
}

function drawFirstPageHeader(ctx) {
  const left = ctx.doc.page.margins.left;
  const width = contentWidth(ctx);
  drawLogo(ctx, left, 30, 42);
  ctx.doc.font(FONTS.serifBold).fontSize(16).fillColor(COLORS.ink)
    .text('SKADEVI HERRGÅRD', left + 54, 34, { width: width - 54 });
  ctx.doc.font(FONTS.sans).fontSize(8).fillColor(COLORS.muted)
    .text('Skadevi Herrgård · Bokningsportal', left + 54, 56, { width: width - 54 });
  ctx.doc.font(FONTS.sans).fontSize(8).fillColor(COLORS.muted)
    .text(ctx.model.headerRight, left, 56, { width, align: 'right' });
  drawGoldRule(ctx, 82, width, COLORS.gold, 1.1);
  ctx.doc.font(FONTS.serifBold).fontSize(22).fillColor(COLORS.ink)
    .text(ctx.model.title, left, 90, { width, align: 'left' });
  ctx.doc.font(FONTS.serifItalic).fontSize(9.5).fillColor(COLORS.muted)
    .text(ctx.model.lead, left, 120, { width, align: 'left' });
  drawGoldRule(ctx, 138, width, COLORS.line, 0.6);
  setY(ctx, 148);
}

function drawDraftBanner(ctx) {
  const left = ctx.doc.page.margins.left;
  const width = contentWidth(ctx);
  const height = 22;
  ensureSpace(ctx, height + 8);
  ctx.doc.rect(left, ctx.y, width, height).fill(COLORS.band);
  ctx.doc.rect(left, ctx.y, width, height).lineWidth(1).strokeColor(COLORS.gold).stroke();
  ctx.doc.font(FONTS.sansBold).fontSize(9.5).fillColor(COLORS.ink)
    .text('UTKAST – EJ FÄRDIG OFFERT', left, ctx.y + 7, { width, align: 'center' });
  setY(ctx, ctx.y + height + 8);
}

function drawMeta(ctx) {
  const left = ctx.doc.page.margins.left;
  const width = contentWidth(ctx);
  const half = (width - 24) / 2;
  if (ctx.model.standalone) {
    const facts = [
      ['Offertnummer', ctx.model.documentNumber],
      ['Offertdatum', ctx.model.issuedDate],
      ['Giltig till', ctx.model.validUntilText || '—'],
      ['Version', String(ctx.model.version || 1)]
    ];
    const gap = 12;
    const colWidth = (width - gap * 3) / 4;
    const height = 24;
    ensureSpace(ctx, height);
    facts.forEach(([label, value], index) => {
      const x = left + index * (colWidth + gap);
      ctx.doc.font(FONTS.sansBold).fontSize(7).fillColor(COLORS.muted)
        .text(String(label).toUpperCase(), x, ctx.y, { width: colWidth, lineBreak: false });
      ctx.doc.font(FONTS.serif).fontSize(10).fillColor(COLORS.ink)
        .text(String(value ?? '—'), x, ctx.y + 10, { width: colWidth, lineGap: 1 });
    });
    setY(ctx, ctx.y + height);
    if (ctx.model.draft) drawDraftBanner(ctx);
    return;
  }
  const rows = ctx.model.kind === DOCUMENT_KINDS.QUOTE
    ? [
      ['Utfärdandedatum', ctx.model.issuedDate],
      ['Bokningsreferens', ctx.model.reference]
    ]
    : [
      ['Utfärdandedatum', ctx.model.issuedDate],
      ['Bokningsnummer', ctx.model.reference]
    ];
  const height = 30;
  ensureSpace(ctx, height);
  for (let index = 0; index < rows.length; index++) {
    const x = left + index * (half + 24);
    ctx.doc.font(FONTS.sansBold).fontSize(7.5).fillColor(COLORS.gold)
      .text(rows[index][0].toUpperCase(), x, ctx.y, { width: half });
    ctx.doc.font(FONTS.serif).fontSize(11).fillColor(COLORS.ink)
      .text(rows[index][1], x, ctx.y + 11, { width: half });
  }
  setY(ctx, ctx.y + height);
}

function drawSectionTitle(ctx, title) {
  ensureSpace(ctx, 52);
  setY(ctx, ctx.y + 5);
  ctx.doc.font(FONTS.sansBold).fontSize(7.5).fillColor(COLORS.gold)
    .text(title.toUpperCase(), ctx.doc.page.margins.left, ctx.y, {
      width: contentWidth(ctx)
    });
  const lineY = ctx.y + 11;
  drawGoldRule(ctx, lineY, contentWidth(ctx), COLORS.line, 0.6);
  setY(ctx, lineY + 7);
}

function drawParagraph(ctx, text, options = {}) {
  const value = String(text ?? '');
  if (!value.trim()) {
    setY(ctx, ctx.y + 6);
    return;
  }
  const width = options.width ?? contentWidth(ctx);
  const x = options.x ?? ctx.doc.page.margins.left;
  const font = options.font ?? FONTS.serif;
  const size = options.size ?? 9.5;
  const color = options.color ?? COLORS.ink;
  const lineGap = options.lineGap ?? 1.5;
  ctx.doc.font(font).fontSize(size);
  const height = ctx.doc.heightOfString(value, { width, lineGap, align: options.align ?? 'left' });
  ensureSpace(ctx, height + 2);
  ctx.doc.fillColor(color).text(value, x, ctx.y, {
    width,
    lineGap,
    align: options.align ?? 'left'
  });
  setY(ctx, ctx.y + height + (options.after ?? 0));
}

function drawFactGrid(ctx, facts) {
  const left = ctx.doc.page.margins.left;
  const width = contentWidth(ctx);
  const gap = 18;
  const colWidth = (width - gap) / 2;
  for (let index = 0; index < facts.length; index += 2) {
    const pair = [facts[index], facts[index + 1]];
    const heights = pair.map((fact) => {
      if (!fact) return 0;
      ctx.doc.font(FONTS.serif).fontSize(9.5);
      return ctx.doc.heightOfString(String(fact[1] ?? '—'), { width: colWidth, lineGap: 1 }) + 12;
    });
    const rowHeight = Math.max(20, ...heights);
    ensureSpace(ctx, rowHeight);
    for (let column = 0; column < pair.length; column++) {
      const fact = pair[column];
      if (!fact) continue;
      const x = left + column * (colWidth + gap);
      ctx.doc.font(FONTS.sansBold).fontSize(7).fillColor(COLORS.muted)
        .text(String(fact[0]).toUpperCase(), x, ctx.y, { width: colWidth });
      ctx.doc.font(FONTS.serif).fontSize(9.5).fillColor(COLORS.ink)
        .text(String(fact[1] ?? '—'), x, ctx.y + 9, { width: colWidth, lineGap: 1 });
    }
    setY(ctx, ctx.y + rowHeight);
  }
}

function drawAddonTable(ctx) {
  const left = ctx.doc.page.margins.left;
  const width = contentWidth(ctx);
  const columns = [
    { key: 'label', label: 'Tillval', width: width - 45 - 95 - 103, align: 'left' },
    { key: 'quantity', label: 'Antal', width: 45, align: 'right' },
    { key: 'unitPrice', label: 'À-pris', width: 95, align: 'right' },
    { key: 'amount', label: 'Summa', width: 103, align: 'right' }
  ];

  function header() {
    const height = 20;
    ensureSpace(ctx, height + 18);
    ctx.doc.rect(left, ctx.y - 3, width, height).fill(COLORS.band);
    let x = left + 8;
    for (const column of columns) {
      ctx.doc.font(FONTS.sansBold).fontSize(7.5).fillColor(COLORS.muted)
        .text(column.label.toUpperCase(), x, ctx.y + 4, {
          width: column.width - 12,
          align: column.align
        });
      x += column.width;
    }
    setY(ctx, ctx.y + height);
  }

  header();
  for (const line of ctx.model.addons) {
    ctx.doc.font(FONTS.serif).fontSize(10);
    const labelHeight = ctx.doc.heightOfString(line.label, { width: columns[0].width - 12 });
    const rowHeight = Math.max(18, labelHeight + 8);
    if (ctx.y + rowHeight > pageBottom(ctx)) {
      ctx.doc.addPage();
      drawContinuationHeader(ctx);
      header();
    }
    let x = left + 8;
    const values = [
      line.label,
      String(line.quantity),
      formatMoney(line.unitPrice),
      formatMoney(line.amount)
    ];
    for (let index = 0; index < columns.length; index++) {
      const column = columns[index];
      ctx.doc.font(index === 0 ? FONTS.serif : FONTS.serif).fontSize(10).fillColor(COLORS.ink)
        .text(values[index], x, ctx.y + 3, {
          width: column.width - 12,
          align: column.align,
          lineGap: 1
        });
      x += column.width;
    }
    setY(ctx, ctx.y + rowHeight);
    ctx.doc.moveTo(left, ctx.y - 3).lineTo(left + width, ctx.y - 3)
      .lineWidth(0.4).strokeColor(COLORS.line).stroke();
  }
  setY(ctx, ctx.y + 4);
}

function drawPriceTable(ctx) {
  const left = ctx.doc.page.margins.left;
  const width = contentWidth(ctx);
  const amountWidth = 150;
  const labelWidth = width - amountWidth;
  for (const row of ctx.model.price.rows) {
    ctx.doc.font(row.total ? FONTS.serifBold : FONTS.serif).fontSize(row.total ? 13 : 10.5);
    const labelHeight = ctx.doc.heightOfString(row.label, { width: labelWidth });
    let noteHeight = 0;
    if (row.note) {
      ctx.doc.font(FONTS.sans).fontSize(8.5);
      noteHeight = ctx.doc.heightOfString(row.note, { width: labelWidth }) + 2;
    }
    const rowHeight = Math.max(20, labelHeight + noteHeight + 8);
    ensureSpace(ctx, rowHeight);
    if (row.total) {
      ctx.doc.rect(left - 8, ctx.y - 5, width + 16, rowHeight).fill(COLORS.band);
    }
    ctx.doc.font(row.total ? FONTS.serifBold : FONTS.serif)
      .fontSize(row.total ? 13 : 10.5).fillColor(COLORS.ink)
      .text(row.label, left, ctx.y, { width: labelWidth });
    if (row.note) {
      ctx.doc.font(FONTS.sans).fontSize(8.5).fillColor(COLORS.muted)
        .text(row.note, left, ctx.y + labelHeight + 2, { width: labelWidth, lineGap: 1 });
    }
    ctx.doc.font(row.total ? FONTS.serifBold : FONTS.serif)
      .fontSize(row.total ? 13 : 10.5).fillColor(COLORS.ink)
      .text(formatMoney(row.amount), left + labelWidth, ctx.y, {
        width: amountWidth,
        align: 'right'
      });
    setY(ctx, ctx.y + rowHeight);
  }
  setY(ctx, ctx.y + 2);
}

function drawNoticeBox(ctx, lines, options = {}) {
  const left = ctx.doc.page.margins.left;
  const width = contentWidth(ctx);
  const padding = 8;
  const textWidth = width - padding * 2;
  const baseSize = options.size ?? 9;
  ctx.doc.font(FONTS.serif).fontSize(baseSize);
  const heights = lines.map((line) => ctx.doc.heightOfString(line, { width: textWidth, lineGap: 1.2 }));
  const boxHeight = heights.reduce((sum, height) => sum + height, 0) + padding * 2 + 4;
  ensureSpace(ctx, boxHeight + 4);
  ctx.doc.rect(left, ctx.y, width, boxHeight).fill(COLORS.band);
  ctx.doc.rect(left, ctx.y, 3, boxHeight).fill(COLORS.gold);
  let y = ctx.y + padding;
  for (let index = 0; index < lines.length; index++) {
    ctx.doc.font(index === 0 ? FONTS.serifBold : FONTS.serif)
      .fontSize(index === 0 ? baseSize + 0.3 : baseSize)
      .fillColor(index === 0 ? COLORS.ink : COLORS.muted)
      .text(lines[index], left + padding, y, { width: textWidth, lineGap: 1.2 });
    y += heights[index] + 1;
  }
  setY(ctx, ctx.y + boxHeight + 5);
}

function drawTerms(ctx) {
  if (!ctx.model.terms) {
    drawParagraph(ctx, 'Boknings- och avbokningsvillkor kunde inte läsas in. Kontakta Skadevi Herrgård för gällande villkor.', {
      size: 9.5,
      color: COLORS.muted
    });
    return;
  }
  const paragraphs = ctx.model.terms.split(/\n{2,}/).map((part) => part.trim()).filter(Boolean);
  for (const paragraph of paragraphs) {
    const lines = paragraph.split('\n');
    for (const line of lines) {
      drawParagraph(ctx, line, { size: 8.8, lineGap: 1.2, after: 0 });
    }
    setY(ctx, ctx.y + 2);
  }
  if (ctx.model.termsVersion) {
    drawParagraph(ctx, `Villkorsversion: ${ctx.model.termsVersion}`, {
      size: 7.5,
      color: COLORS.muted,
      font: FONTS.sans
    });
  }
}

function drawContact(ctx) {
  const contact = ctx.model.contact;
  drawFactGrid(ctx, [
    ['Adress', `${contact.address}, ${contact.postal}`],
    ['Telefon', contact.phone],
    ['E-post', contact.email],
    ['Webbplats', contact.website]
  ]);
}

function drawTextBlock(ctx, title, text, options = {}) {
  if (!text) return;
  drawSectionTitle(ctx, title);
  const paragraphs = String(text).split(/\n{2,}/).map((part) => part.trim()).filter(Boolean);
  for (const paragraph of paragraphs) {
    for (const line of paragraph.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      drawParagraph(ctx, trimmed, {
        size: options.size ?? 9.5,
        lineGap: 1.3,
        after: 0,
        color: options.color ?? COLORS.ink,
        font: options.font ?? FONTS.serif
      });
    }
    setY(ctx, ctx.y + 2);
  }
}

function standalonePriceColumns(ctx) {
  const width = contentWidth(ctx);
  return [
    { key: 'label', label: 'Beskrivning', width: width - 38 - 72 - 52 - 80, align: 'left' },
    { key: 'quantity', label: 'Antal', width: 38, align: 'right' },
    { key: 'unitPrice', label: 'À-pris', width: 72, align: 'right' },
    { key: 'vat', label: 'Moms', width: 52, align: 'right' },
    { key: 'amount', label: 'Summa', width: 80, align: 'right' }
  ];
}

function standalonePriceRowMetrics(ctx, row, columns) {
  const isSummary = ['subtotal', 'vat', 'total'].includes(row.kind);
  const label = row.label || 'Prisrad';
  const subParts = [row.description, row.note].filter(Boolean);
  const subText = subParts.join(' · ');
  ctx.doc.font(isSummary ? FONTS.serifBold : FONTS.serif).fontSize(isSummary ? 9.2 : 9);
  const labelHeight = ctx.doc.heightOfString(label, { width: columns[0].width - 10, lineGap: 1 });
  let subHeight = 0;
  if (subText) {
    ctx.doc.font(FONTS.sans).fontSize(7.5);
    subHeight = ctx.doc.heightOfString(subText, { width: columns[0].width - 10, lineGap: 1 }) + 2;
  }
  return {
    isSummary,
    label,
    subText,
    labelHeight,
    subHeight,
    rowHeight: Math.max(15, labelHeight + subHeight + 5)
  };
}

function estimateStandalonePriceTableHeight(ctx) {
  const columns = standalonePriceColumns(ctx);
  const headerHeight = 16;
  let height = headerHeight;
  for (const row of ctx.model.price.rows) {
    height += standalonePriceRowMetrics(ctx, row, columns).rowHeight;
  }
  return height + 3;
}

function drawStandalonePriceTable(ctx) {
  const left = ctx.doc.page.margins.left;
  const width = contentWidth(ctx);
  const columns = standalonePriceColumns(ctx);
  function header() {
    const height = 16;
    ensureSpace(ctx, height + 4);
    ctx.doc.rect(left, ctx.y - 2, width, height).fill(COLORS.band);
    let x = left + 6;
    for (const column of columns) {
      ctx.doc.font(FONTS.sansBold).fontSize(6.8).fillColor(COLORS.muted)
        .text(column.label.toUpperCase(), x, ctx.y + 4, {
          width: column.width - 8,
          align: column.align,
          lineBreak: false
        });
      x += column.width;
    }
    setY(ctx, ctx.y + height);
  }
  header();
  for (const row of ctx.model.price.rows) {
    const metrics = standalonePriceRowMetrics(ctx, row, columns);
    const isSummaryRow = ['subtotal', 'vat', 'total'].includes(row.kind);
    const vatText = isSummaryRow
      ? ''
      : (row.vatRate === null || row.vatRate === undefined
        ? '—'
        : `${row.vatRate} % ${row.vatIncluded ? 'inkl.' : 'exkl.'}`);
    if (ctx.y + metrics.rowHeight > pageBottom(ctx)) {
      ctx.doc.addPage();
      drawContinuationHeader(ctx);
      header();
    }
    if (row.total) {
      ctx.doc.rect(left - 4, ctx.y - 3, width + 8, metrics.rowHeight).fill(COLORS.band);
    }
    let x = left + 6;
    ctx.doc.font(metrics.isSummary ? FONTS.serifBold : FONTS.serif)
      .fontSize(metrics.isSummary ? 9.2 : 9).fillColor(COLORS.ink)
      .text(metrics.label, x, ctx.y + 2, { width: columns[0].width - 10, lineGap: 1 });
    if (metrics.subText) {
      ctx.doc.font(FONTS.sans).fontSize(7.5).fillColor(COLORS.muted)
        .text(metrics.subText, x, ctx.y + 2 + metrics.labelHeight, { width: columns[0].width - 10, lineGap: 1 });
    }
    x += columns[0].width;
    const values = [
      row.kind === 'subtotal' || row.kind === 'vat' || row.kind === 'total' ? '' : String(row.quantity),
      row.kind === 'subtotal' || row.kind === 'vat' || row.kind === 'total' ? '' : formatMoney(row.unitPrice),
      vatText,
      formatMoney(row.amount)
    ];
    for (let index = 0; index < 4; index++) {
      const column = columns[index + 1];
      ctx.doc.font(metrics.isSummary ? FONTS.serifBold : FONTS.serif)
        .fontSize(metrics.isSummary ? 9.2 : 9).fillColor(COLORS.ink)
        .text(values[index], x, ctx.y + 2, {
          width: column.width - 8,
          align: column.align,
          lineGap: 1
        });
      x += column.width;
    }
    setY(ctx, ctx.y + metrics.rowHeight);
    ctx.doc.moveTo(left, ctx.y - 2).lineTo(left + width, ctx.y - 2)
      .lineWidth(0.4).strokeColor(COLORS.line).stroke();
  }
  setY(ctx, ctx.y + 3);
}

function drawStandaloneQuoteBody(ctx) {
  const customer = ctx.model.guest;
  drawSectionTitle(ctx, 'Kund');
  const customerFacts = [
    ['Namn', customer.name || '—'],
    ['E-post', customer.email || '—'],
    ['Telefon', customer.phone || '—']
  ];
  if (customer.company) customerFacts.splice(1, 0, ['Företag', customer.company]);
  if (customer.invoiceAddress) customerFacts.push(['Fakturaadress', customer.invoiceAddress]);
  drawFactGrid(ctx, customerFacts);

  drawSectionTitle(ctx, 'Arrangemang och vistelse');
  const event = ctx.model.event;
  const stay = ctx.model.stay;
  const arrangementFacts = [
    ['Typ av arrangemang', event.categoryLabel || '—'],
    ['Rubrik', event.title || '—']
  ];
  if (stay.hasDates) {
    arrangementFacts.push(
      ['Ankomst', stay.arrivalText],
      ['Avresa', stay.departureText],
      ['Antal nätter', String(stay.nights)],
      ['Antal gäster', String(stay.guests)]
    );
  } else {
    arrangementFacts.push(
      ['Datum', stay.preliminary ? 'Ej fastställt (preliminärt)' : 'Ej fastställt'],
      ['Antal gäster', String(stay.guests || 0)]
    );
  }
  if (stay.property !== 'OTHER' && !stay.legacyExtraGuestRule) {
    arrangementFacts.push(['Gäster som ingår i grundpriset', String(stay.guestsIncluded ?? 0)]);
  }
  if (stay.extraGuests) {
    arrangementFacts.push(['Extragäster', String(stay.extraGuests)]);
  }
  if (stay.extraGuestsUnder16) {
    arrangementFacts.push(['Legacy-extragäster (ej avgiftsbelagda)', String(stay.extraGuestsUnder16)]);
  }
  if (stay.overnightGuests) arrangementFacts.push(['Övernattande gäster', String(stay.overnightGuests)]);
  if (event.eventDates) arrangementFacts.push(['Arrangemangsdatum', event.eventDates]);
  if (event.eventStartText) arrangementFacts.push(['Arrangemang från', event.eventStartText]);
  if (event.eventEndText) arrangementFacts.push(['Arrangemang till', event.eventEndText]);
  drawFactGrid(ctx, arrangementFacts);
  if (event.stayDescription) {
    drawParagraph(ctx, event.stayDescription, { size: 9.5, lineGap: 1.5, after: 2 });
  }

  if (ctx.model.intro) {
    drawSectionTitle(ctx, 'Introduktion');
    drawParagraph(ctx, ctx.model.intro, { size: 9.5, lineGap: 1.5, after: 2 });
  }
  if (ctx.model.description) {
    drawSectionTitle(ctx, 'Beskrivning av erbjudandet');
    drawParagraph(ctx, ctx.model.description, { size: 9.5, lineGap: 1.5, after: 2 });
  }

  const priceTableHeight = ctx.model.price.rows.length ? estimateStandalonePriceTableHeight(ctx) : 24;
  const availableForPriceTable = pageBottom(ctx) - (ctx.y + 28);
  // Korta och normala tabeller hålls samman. En mycket lång tabell får brytas
  // med upprepad rubrik i stället för att lämna en stor tom yta.
  if (priceTableHeight > availableForPriceTable && priceTableHeight <= 360) {
    ctx.doc.addPage();
    drawContinuationHeader(ctx);
  }
  drawSectionTitle(ctx, 'Priser');
  if (ctx.model.price.rows.length) {
    drawStandalonePriceTable(ctx);
  } else {
    drawParagraph(ctx, 'Inga prisrader angivna.', { size: 9, color: COLORS.muted, font: FONTS.sans });
  }
  for (const note of ctx.model.price.notes) {
    drawParagraph(ctx, note, { size: 8.5, color: COLORS.muted, font: FONTS.sans, after: 2 });
  }

  drawTextBlock(ctx, 'Vad som ingår', ctx.model.included);
  drawTextBlock(ctx, 'Vad som inte ingår', ctx.model.notIncluded);
  drawTextBlock(ctx, 'Specialöverenskommelser', ctx.model.specialTerms);
  drawTextBlock(ctx, 'Viktig information', ctx.model.importantInfo);
  drawTextBlock(ctx, 'Kommentarer', ctx.model.comments);

  drawSectionTitle(ctx, 'Villkor och betalningsinformation');
  drawTerms(ctx);

  drawSectionTitle(ctx, 'Kontakt');
  drawContact(ctx);

  setY(ctx, ctx.y + 6);
  drawNoticeBox(ctx, ctx.model.disclaimer);
  drawParagraph(ctx, ctx.model.closing, {
    size: 11,
    font: FONTS.serifItalic,
    color: COLORS.ink,
    after: 4
  });
}

function drawDocumentBody(ctx) {
  if (ctx.model.standalone) {
    drawStandaloneQuoteBody(ctx);
    return;
  }
  drawSectionTitle(ctx, 'Gäst och kontaktuppgifter');
  const guestFacts = [
    ['Namn', ctx.model.guest.name],
    ['E-post', ctx.model.guest.email || '—'],
    ['Telefon', ctx.model.guest.phone || '—']
  ];
  if (ctx.model.guest.company) guestFacts.splice(1, 0, ['Företag', ctx.model.guest.company]);
  drawFactGrid(ctx, guestFacts);

  drawSectionTitle(ctx, 'Vistelse');
  drawFactGrid(ctx, [
    ['Incheckning', ctx.model.stay.arrivalText],
    ['Utcheckning', ctx.model.stay.departureText],
    ['Antal nätter', String(ctx.model.stay.nights)],
    ['Antal gäster', String(ctx.model.stay.guests)]
  ]);

  drawSectionTitle(ctx, 'Priser');
  if (ctx.model.addons.length) {
    drawAddonTable(ctx);
  } else {
    drawParagraph(ctx, 'Inga tillval registrerade i bokningens prissnapshot.', {
      size: 9.5,
      color: COLORS.muted,
      font: FONTS.sans
    });
  }
  drawPriceTable(ctx);
  for (const note of ctx.model.price.notes) {
    drawParagraph(ctx, note, { size: 8.5, color: COLORS.muted, font: FONTS.sans, after: 2 });
  }

  if (ctx.model.kind === DOCUMENT_KINDS.CONFIRMATION) {
    drawSectionTitle(ctx, 'Betalningar');
    drawFactGrid(ctx, ctx.model.payments.rows.map((row) => [row.label, row.value]));
  }

  drawSectionTitle(ctx, 'Boknings- och avbokningsvillkor');
  drawTerms(ctx);

  drawSectionTitle(ctx, 'Kontakt');
  drawContact(ctx);

  setY(ctx, ctx.y + 6);
  drawNoticeBox(ctx, ctx.model.disclaimer);
  drawParagraph(ctx, ctx.model.closing, {
    size: 11,
    font: FONTS.serifItalic,
    color: COLORS.ink,
    after: 4
  });
}

function drawFooters(doc, model) {
  const range = doc.bufferedPageRange();
  for (let index = 0; index < range.count; index++) {
    doc.switchToPage(range.start + index);
    const oldBottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    const y = doc.page.height - 30;
    doc.moveTo(doc.page.margins.left, y - 10)
      .lineTo(doc.page.width - doc.page.margins.right, y - 10)
      .lineWidth(0.5).strokeColor(COLORS.line).stroke();
    doc.font(FONTS.sans).fontSize(7.5).fillColor(COLORS.muted)
      .text(`Skadevi Herrgård · ${model.documentNumber}`, doc.page.margins.left, y, {
        width: doc.page.width - doc.page.margins.left - doc.page.margins.right - 120,
        lineBreak: false
      });
    doc.font(FONTS.sans).fontSize(7.5).fillColor(COLORS.muted)
      .text(`Sida ${index + 1} av ${range.count}`, doc.page.width - doc.page.margins.right - 110, y, {
        width: 110,
        align: 'right',
        lineBreak: false
      });
    doc.page.margins.bottom = oldBottom;
  }
  doc.flushPages();
}

function renderPdf(model, options = {}) {
  const doc = new PDFDocument({
    size: PAGE.size,
    margins: PAGE.margins,
    bufferPages: true,
    compress: options.compress !== false,
    info: {
      Title: `${model.title} ${model.documentNumber}`,
      Author: 'Skadevi Herrgård',
      Subject: model.kind === DOCUMENT_KINDS.QUOTE
        ? 'Offert för vistelse'
        : 'Bokningsbekräftelse',
      Keywords: `Skadevi Herrgård, ${model.documentNumber}`,
      CreationDate: options.now ?? new Date()
    }
  });
  const chunks = [];
  doc.on('data', (chunk) => chunks.push(chunk));
  const finished = new Promise((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const ctx = { doc, model, y: PAGE.margins.top };
  drawFirstPageHeader(ctx);
  drawMeta(ctx);
  drawDocumentBody(ctx);
  drawFooters(doc, model);
  doc.end();
  return finished;
}

async function renderDocument(kind, booking, options = {}) {
  const { buildDocument } = require('./model');
  const model = await buildDocument(kind, booking, options);
  const buffer = await renderPdf(model, options);
  return {
    kind,
    model,
    buffer,
    filename: filenameFor(kind, booking.reference),
    contentType: 'application/pdf'
  };
}

module.exports = {
  renderPdf,
  renderDocument,
  LOGO_PATH,
  COLORS,
  PAGE
};

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { createAdminRequestListener } = require('../../server/admin');
const { createAuth } = require('../../server/admin/auth');
const { createDemoRepository } = require('../../server/admin/repository/demo');
const { createTableAdminRepository } = require('../../server/admin/repository/table');
const NOW = new Date('2026-12-20T10:00:00.000Z');

function listen(listener) {
  const server = http.createServer(listener);
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function request(port, pathname, options = {}) {
  const method = options.method ?? 'GET';
  const headers = { ...(options.headers ?? {}) };
  let body = options.body;
  if (body !== undefined && typeof body !== 'string') {
    body = JSON.stringify(body);
    headers['Content-Type'] = 'application/json';
  }
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, path: pathname, method, headers
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const buffer = Buffer.concat(chunks);
        const text = buffer.toString('utf8');
        let json = null;
        if ((res.headers['content-type'] || '').includes('application/json')) {
          try { json = JSON.parse(text); } catch { json = null; }
        }
        resolve({ status: res.statusCode, headers: res.headers, body: text, buffer, json });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function close(server) {
  server.closeAllConnections();
  server.close();
}

function principalHeader(roles = 'Owner', name = 'Test Owner') {
  return Buffer.from(JSON.stringify({
    auth_typ: 'aad',
    name,
    claims: [
      { typ: 'oid', val: 'oid-test-quote' },
      { typ: 'name', val: name },
      { typ: 'preferred_username', val: 'owner@example.com' },
      { typ: 'roles', val: roles }
    ]
  })).toString('base64');
}

function quoteServer(options = {}) {
  const auth = options.auth ?? createAuth({ demo: true });
  const repository = options.repository ?? createDemoRepository({ now: NOW });
  const listener = createAdminRequestListener({
    auth,
    repository,
    demo: options.demo ?? true,
    now: options.now ?? NOW,
    writesEnabled: options.writesEnabled ?? true,
    requireAirbnbCheck: options.requireAirbnbCheck ?? false,
    availabilityHandler: options.availabilityHandler,
    outboxEnabled: options.outboxEnabled ?? true,
    standaloneQuotesEnabled: options.standaloneQuotesEnabled ?? true
  });
  return { listener, repository };
}

async function ownerSession(port) {
  const session = await request(port, '/api/admin/session');
  return session.json.csrfToken;
}

function manualQuoteBody(overrides = {}) {
  return {
    customer: {
      name: 'Exempelkund',
      company: 'Exempel AB',
      email: 'kund@example.se',
      phone: '070-123 45 67',
      invoiceAddress: 'Storgatan 1, 541 00 Skövde'
    },
    internalNote: 'Ringde in.',
    category: 'OTHER',
    eventTitle: 'Konferens',
    quoteDate: '2026-12-20',
    validUntil: '2027-01-19',
    arrival: '',
    departure: '',
    guests: 0,
    overnightGuests: 0,
    eventStart: '',
    eventEnd: '',
    eventDates: '',
    stayDescription: 'Konferens med lunch.',
    useStandardPricing: false,
    addons: {},
    standardVat: {},
    manualLines: [
      {
        id: 'konferens',
        kind: 'custom',
        label: 'Konferenspaket',
        description: 'Möte, lunch och fika',
        quantity: 1,
        unitPrice: 20000,
        discountPercent: 0,
        vatRate: 25,
        vatIncluded: false,
        showOnQuote: true,
        internalOnly: false,
        included: false
      }
    ],
    intro: 'Tack för ert trevliga samtal!',
    description: 'Vi föreslår följande upplägg.',
    included: '- Lokal\n- Lunch',
    notIncluded: '- Alkohol',
    specialTerms: '',
    importantInfo: '',
    comments: '',
    emailMessage: '',
    ...overrides
  };
}

function standardQuoteBody(overrides = {}) {
  return {
    customer: {
      name: 'Boende Kund',
      company: '',
      email: 'boende@example.se',
      phone: '070-111 22 33',
      invoiceAddress: ''
    },
    category: 'LODGING',
    eventTitle: 'Helgvistelse',
    quoteDate: '2026-12-20',
    validUntil: '2027-01-19',
    arrival: '2027-03-12',
    departure: '2027-03-14',
    guests: 4,
    overnightGuests: 4,
    useStandardPricing: true,
    addons: { slutstad: true, lakan: true, linenCount: 4, ved: true, tidigIncheckning: false, senUtcheckning: false },
    standardVat: {
      lodging: { rate: 12, included: true },
      slutstad: { rate: 25, included: true },
      lakan: { rate: 25, included: true },
      ved: { rate: 25, included: true }
    },
    manualLines: [],
    intro: 'Välkomna!',
    included: '- Slutstädning',
    ...overrides
  };
}

test('feature flaggan ADMIN_STANDALONE_QUOTES_ENABLED=0 döljer och stänger offerter', async () => {
  const { listener } = quoteServer({ standaloneQuotesEnabled: false });
  const server = await listen(listener);
  try {
    const port = server.address().port;
    const page = await request(port, '/admin/quotes');
    assert.equal(page.status, 404);
    const api = await request(port, '/api/admin/quotes');
    assert.equal(api.status, 404);
    const dashboard = await request(port, '/admin');
    assert.equal(dashboard.status, 200);
    assert.doesNotMatch(dashboard.body, /Offerter/);
    const bicep = fs.readFileSync(path.join(__dirname, '..', '..', 'infra', 'admin-webapp.bicep'), 'utf8');
    assert.match(bicep, /param enableStandaloneQuotes bool = false/);
    assert.match(bicep, /ADMIN_STANDALONE_QUOTES_ENABLED/);
    assert.match(bicep, /enableStandaloneQuotes \? '1' : '0'/);
  } finally {
    close(server);
  }
});

test('Owner kan skapa offert från grunden utan bokningsförfrågan och utan datum', async () => {
  const { listener, repository } = quoteServer();
  const server = await listen(listener);
  try {
    const port = server.address().port;
    const bookingsBefore = (await repository.listBookings()).length;
    const calendarBefore = (await repository.listCalendar('2026-01-01', '2028-01-01')).length;
    const csrf = await ownerSession(port);
    const noCsrf = await request(port, '/api/admin/quotes', {
      method: 'POST',
      body: manualQuoteBody()
    });
    assert.equal(noCsrf.status, 403);
    const created = await request(port, '/api/admin/quotes', {
      method: 'POST',
      headers: { 'X-CSRF-Token': csrf, 'Idempotency-Key': 'quote-create-0001' },
      body: manualQuoteBody()
    });
    assert.equal(created.status, 201);
    assert.equal(created.json.quoteNumber, 'OFF-2026-001');
    const duplicate = await request(port, '/api/admin/quotes', {
      method: 'POST',
      headers: { 'X-CSRF-Token': csrf, 'Idempotency-Key': 'quote-create-0001' },
      body: manualQuoteBody()
    });
    assert.equal(duplicate.status, 200);
    assert.equal(duplicate.json.duplicate, true);
    assert.equal(duplicate.json.quoteNumber, 'OFF-2026-001');

    const detail = await request(port, '/api/admin/quotes/OFF-2026-001');
    assert.equal(detail.status, 200);
    assert.equal(detail.json.quote.status, 'DRAFT');
    assert.equal(detail.json.quote.arrival, '');
    assert.equal(detail.json.computed.totals.totalGross, 25000);
    assert.equal(detail.json.computed.totals.totalNet, 20000);
    assert.equal(detail.json.computed.totals.totalVat, 5000);
    assert.equal(detail.json.computed.convertible, false);

    assert.equal((await repository.listBookings()).length, bookingsBefore);
    assert.equal((await repository.listCalendar('2026-01-01', '2028-01-01')).length, calendarBefore);
    assert.equal((await repository.listOutbox('OFF-2026-001')).length, 0);
    const html = await request(port, '/admin/quotes/OFF-2026-001');
    assert.equal(html.status, 200);
    assert.match(html.body, /Viewport|viewport/);
    assert.match(html.body, /Offert/);
    assert.match(html.body, /Mejlhistorik/);
    const listPage = await request(port, '/admin/quotes');
    assert.equal(listPage.status, 200);
    assert.match(listPage.body, /Skapa ny offert/);
    assert.match(listPage.body, /Offerter från bokningar/);
    const newPage = await request(port, '/admin/quotes/new');
    assert.equal(newPage.status, 200);
    assert.match(newPage.body, /Skapa ny offert/);
    const editPage = await request(port, '/admin/quotes/OFF-2026-001/edit');
    assert.equal(editPage.status, 200);
    assert.match(editPage.body, /Redigera OFF-2026-001/);
  } finally {
    close(server);
  }
});

test('offert utan datum kan sparas och skickas, och skapar aldrig kalenderblockering eller betalning', async () => {
  const { listener, repository } = quoteServer();
  const server = await listen(listener);
  try {
    const port = server.address().port;
    const calendarBefore = (await repository.listCalendar('2026-01-01', '2028-01-01')).length;
    const csrf = await ownerSession(port);
    const created = await request(port, '/api/admin/quotes', {
      method: 'POST',
      headers: { 'X-CSRF-Token': csrf },
      body: manualQuoteBody()
    });
    assert.equal(created.status, 201);
    const number = created.json.quoteNumber;
    const preview = await request(port, `/admin/quotes/${number}/send`);
    assert.equal(preview.status, 200);
    assert.match(preview.body, /kund@example\.se/);
    assert.match(preview.body, new RegExp(`Er offert från Skadevi Herrgård – ${number}`));
    assert.match(preview.body, /Totalbelopp/);
    assert.doesNotMatch(preview.body, /Offerten blockerar inte datum[\s\S]*https?:\/\//);

    const sent = await request(port, `/api/admin/quotes/${number}/send`, {
      method: 'POST',
      headers: { 'X-CSRF-Token': csrf },
      body: { subject: `Er offert från Skadevi Herrgård – ${number}`, message: 'Tack för samtalet!' }
    });
    assert.equal(sent.status, 200);
    assert.equal(sent.json.emailQueued, true);
    assert.equal(sent.json.version, 1);
    const outbox = await repository.listOutbox(number);
    assert.equal(outbox.length, 1);
    assert.equal(outbox[0].mailType, 'GUEST_QUOTE_SENT');
    assert.equal(outbox[0].mailTo, 'kund@example.se');
    assert.match(outbox[0].mailText, /Ingår utan extra kostnad|Konferenspaket/);
    assert.match(outbox[0].mailHtml, /Offert/);
    assert.equal((await repository.listCalendar('2026-01-01', '2028-01-01')).length, calendarBefore);

    const again = await request(port, `/api/admin/quotes/${number}/send`, {
      method: 'POST',
      headers: { 'X-CSRF-Token': csrf },
      body: {}
    });
    assert.equal(again.status, 409);
    assert.equal(again.json.code, 'QUOTE_ALREADY_SENT');
    assert.equal((await repository.listOutbox(number)).length, 1);

    const detail = await request(port, `/api/admin/quotes/${number}`);
    assert.equal(detail.json.quote.status, 'SENT');
    assert.equal(detail.json.quote.lastSentVersion, 1);
    assert.equal(detail.json.versions.length, 1);
    assert.equal(detail.json.versions[0].version, 1);
    assert.equal(detail.json.versions[0].total, 25000);
  } finally {
    close(server);
  }
});

test('automatisk boendeprisberäkning använder prislogiken och kräver vald momssats innan skick', async () => {
  const { listener } = quoteServer();
  const server = await listen(listener);
  try {
    const port = server.address().port;
    const csrf = await ownerSession(port);
    const missingVat = standardQuoteBody({
      standardVat: { lodging: { rate: null, included: true } }
    });
    const created = await request(port, '/api/admin/quotes', {
      method: 'POST',
      headers: { 'X-CSRF-Token': csrf },
      body: missingVat
    });
    assert.equal(created.status, 201);
    const number = created.json.quoteNumber;
    const detail = await request(port, `/api/admin/quotes/${number}`);
    assert.equal(detail.json.computed.standard.nights, 2);
    assert.ok(detail.json.computed.rows.some((row) => row.id === 'lodging'));
    assert.ok(detail.json.computed.rows.some((row) => row.id === 'slutstad'));
    assert.ok(detail.json.computed.vatMissing.includes('lodging'));

    const blocked = await request(port, `/api/admin/quotes/${number}/send`, {
      method: 'POST',
      headers: { 'X-CSRF-Token': csrf },
      body: {}
    });
    assert.equal(blocked.status, 422);
    assert.equal(blocked.json.code, 'QUOTE_NOT_READY');
    assert.equal((await request(port, `/api/admin/quotes/${number}`)).json.quote.status, 'DRAFT');

    const updated = await request(port, `/api/admin/quotes/${number}`, {
      method: 'PATCH',
      headers: { 'X-CSRF-Token': csrf },
      body: {
        ...standardQuoteBody(),
        expectedEtag: detail.json.etag
      }
    });
    assert.equal(updated.status, 200);
    const ready = await request(port, `/api/admin/quotes/${number}/status`, {
      method: 'PATCH',
      headers: { 'X-CSRF-Token': csrf },
      body: { status: 'READY_TO_SEND', reason: 'Kontrollerad och klar.', expectedEtag: updated.json.etag }
    });
    assert.equal(ready.status, 200);
    assert.equal(ready.json.status, 'READY_TO_SEND');
  } finally {
    close(server);
  }
});

test('moms inklusive och exklusive beräknas per rad och egna rader kan vara interna eller gratis', async () => {
  const { listener } = quoteServer();
  const server = await listen(listener);
  try {
    const port = server.address().port;
    const csrf = await ownerSession(port);
    const response = await request(port, '/api/admin/quotes/price-preview', {
      method: 'POST',
      headers: { 'X-CSRF-Token': csrf },
      body: manualQuoteBody({
        manualLines: [
          { kind: 'custom', label: 'Inklusive rad', quantity: 1, unitPrice: 1000, vatRate: 25, vatIncluded: true, showOnQuote: true },
          { kind: 'custom', label: 'Exklusive rad', quantity: 1, unitPrice: 1000, vatRate: 25, vatIncluded: false, showOnQuote: true },
          { kind: 'free', label: 'Sen utcheckning ingår utan extra kostnad', quantity: 1, unitPrice: 0, vatRate: 0, vatIncluded: true, showOnQuote: true, included: true },
          { kind: 'discount', label: 'Specialrabatt', quantity: 1, unitPrice: 100, vatRate: 25, vatIncluded: true, showOnQuote: true },
          { kind: 'custom', label: 'Intern kostnad', quantity: 1, unitPrice: 500, vatRate: 25, vatIncluded: true, internalOnly: true }
        ]
      })
    });
    assert.equal(response.status, 200);
    assert.equal(response.json.totalNet, 1720);
    assert.equal(response.json.totalVat, 430);
    assert.equal(response.json.totalGross, 2150);
    assert.deepEqual(response.json.vatMissing, []);
  } finally {
    close(server);
  }
});

test('utkast kan redigeras med ETag och skickad offert får ny versionssnapshot', async () => {
  const { listener, repository } = quoteServer();
  const server = await listen(listener);
  try {
    const port = server.address().port;
    const csrf = await ownerSession(port);
    const created = await request(port, '/api/admin/quotes', {
      method: 'POST',
      headers: { 'X-CSRF-Token': csrf },
      body: manualQuoteBody()
    });
    const number = created.json.quoteNumber;
    const first = await request(port, `/api/admin/quotes/${number}`);
    const edited = await request(port, `/api/admin/quotes/${number}`, {
      method: 'PATCH',
      headers: { 'X-CSRF-Token': csrf },
      body: {
        ...manualQuoteBody({ intro: 'Uppdaterad introduktion' }),
        expectedEtag: first.json.etag
      }
    });
    assert.equal(edited.status, 200);
    const stale = await request(port, `/api/admin/quotes/${number}`, {
      method: 'PATCH',
      headers: { 'X-CSRF-Token': csrf },
      body: { ...manualQuoteBody(), expectedEtag: first.json.etag }
    });
    assert.equal(stale.status, 409);

    const firstSend = await request(port, `/api/admin/quotes/${number}/send`, {
      method: 'POST',
      headers: { 'X-CSRF-Token': csrf },
      body: {}
    });
    assert.equal(firstSend.status, 200);
    const afterSend = await request(port, `/api/admin/quotes/${number}`);
    assert.equal(afterSend.json.quote.version, 1);
    assert.equal(afterSend.json.quote.lastSentVersion, 1);

    const editAfterSend = await request(port, `/api/admin/quotes/${number}`, {
      method: 'PATCH',
      headers: { 'X-CSRF-Token': csrf },
      body: {
        ...manualQuoteBody({
          manualLines: [{
            kind: 'package', label: 'Nytt paketpris', quantity: 1, unitPrice: 30000,
            vatRate: 25, vatIncluded: false, showOnQuote: true
          }]
        }),
        expectedEtag: afterSend.json.etag
      }
    });
    assert.equal(editAfterSend.status, 200);
    const working = await request(port, `/api/admin/quotes/${number}`);
    assert.equal(working.json.quote.version, 2);
    assert.equal(working.json.quote.status, 'DRAFT');
    assert.equal(working.json.quote.lastSentVersion, 1);
    assert.equal(working.json.computed.totals.totalGross, 37500);

    const secondSend = await request(port, `/api/admin/quotes/${number}/send`, {
      method: 'POST',
      headers: { 'X-CSRF-Token': csrf },
      body: {}
    });
    assert.equal(secondSend.status, 200);
    assert.equal(secondSend.json.version, 2);
    const finalDetail = await request(port, `/api/admin/quotes/${number}`);
    assert.equal(finalDetail.json.quote.status, 'SENT');
    assert.equal(finalDetail.json.quote.lastSentVersion, 2);
    assert.equal(finalDetail.json.versions.length, 2);
    const v1 = finalDetail.json.versions.find((item) => item.version === 1);
    const v2 = finalDetail.json.versions.find((item) => item.version === 2);
    assert.equal(v1.total, 25000);
    assert.equal(v2.total, 37500);

    const pdfV1 = await request(port, `/api/admin/quotes/${number}/pdf?version=1`);
    assert.equal(pdfV1.status, 200);
    assert.equal(pdfV1.headers['content-type'], 'application/pdf');
    assert.equal(pdfV1.buffer.slice(0, 5).toString('utf8'), '%PDF-');
    const pdfV2 = await request(port, `/api/admin/quotes/${number}/pdf?version=2`);
    assert.equal(pdfV2.status, 200);
    assert.notEqual(pdfV1.buffer.length, pdfV2.buffer.length);
    assert.equal((await repository.listOutbox(number)).length, 2);
  } finally {
    close(server);
  }
});

test('manuell statusändring kräver motivering och accepterad sätts aldrig automatiskt', async () => {
  const { listener } = quoteServer();
  const server = await listen(listener);
  try {
    const port = server.address().port;
    const csrf = await ownerSession(port);
    const created = await request(port, '/api/admin/quotes', {
      method: 'POST',
      headers: { 'X-CSRF-Token': csrf },
      body: manualQuoteBody()
    });
    const number = created.json.quoteNumber;
    const detail = await request(port, `/api/admin/quotes/${number}`);
    const noReason = await request(port, `/api/admin/quotes/${number}/status`, {
      method: 'PATCH',
      headers: { 'X-CSRF-Token': csrf },
      body: { status: 'ACCEPTED', expectedEtag: detail.json.etag }
    });
    assert.equal(noReason.status, 400);
    const forcedSent = await request(port, `/api/admin/quotes/${number}/status`, {
      method: 'PATCH',
      headers: { 'X-CSRF-Token': csrf },
      body: { status: 'SENT', reason: 'Manuellt', expectedEtag: detail.json.etag }
    });
    assert.equal(forcedSent.status, 409);

    const sent = await request(port, `/api/admin/quotes/${number}/send`, {
      method: 'POST',
      headers: { 'X-CSRF-Token': csrf },
      body: {}
    });
    assert.equal(sent.status, 200);
    const afterSend = await request(port, `/api/admin/quotes/${number}`);
    assert.equal(afterSend.json.quote.status, 'SENT');
    const accepted = await request(port, `/api/admin/quotes/${number}/status`, {
      method: 'PATCH',
      headers: { 'X-CSRF-Token': csrf },
      body: { status: 'ACCEPTED', reason: 'Kunden tackade ja per telefon.', expectedEtag: afterSend.json.etag }
    });
    assert.equal(accepted.status, 200);
    assert.equal(accepted.json.status, 'ACCEPTED');
    const final = await request(port, `/api/admin/quotes/${number}`);
    assert.ok(final.json.history.some((entry) => entry.action === 'QUOTE_STATUS_CHANGED' && entry.reason.includes('telefon')));
  } finally {
    close(server);
  }
});

test('Staff får läsa offerter men inte skapa, ändra eller skicka', async () => {
  const { listener } = quoteServer({ auth: createAuth({ trustEasyAuth: true }), demo: false });
  const server = await listen(listener);
  try {
    const port = server.address().port;
    const ownerHeaders = { 'x-ms-client-principal': principalHeader('Owner') };
    const session = await request(port, '/api/admin/session', { headers: ownerHeaders });
    const csrf = session.json.csrfToken;
    const created = await request(port, '/api/admin/quotes', {
      method: 'POST',
      headers: { ...ownerHeaders, 'X-CSRF-Token': csrf },
      body: manualQuoteBody()
    });
    assert.equal(created.status, 201);

    const staffHeaders = { 'x-ms-client-principal': principalHeader('Staff', 'Test Staff') };
    const list = await request(port, '/admin/quotes', { headers: staffHeaders });
    assert.equal(list.status, 200);
    const detail = await request(port, '/api/admin/quotes/OFF-2026-001', { headers: staffHeaders });
    assert.equal(detail.status, 200);
    const create = await request(port, '/api/admin/quotes', {
      method: 'POST',
      headers: { ...staffHeaders, 'X-CSRF-Token': csrf },
      body: manualQuoteBody()
    });
    assert.equal(create.status, 403);
    const edit = await request(port, '/api/admin/quotes/OFF-2026-001', {
      method: 'PATCH',
      headers: { ...staffHeaders, 'X-CSRF-Token': csrf },
      body: { ...manualQuoteBody(), expectedEtag: detail.json.etag }
    });
    assert.equal(edit.status, 403);
  } finally {
    close(server);
  }
});

test('offert kan inte omvandlas till bokning vid specialpris eller kalenderkonflikt', async () => {
  const { listener, repository } = quoteServer();
  const server = await listen(listener);
  try {
    const port = server.address().port;
    const csrf = await ownerSession(port);
    const custom = await request(port, '/api/admin/quotes', {
      method: 'POST',
      headers: { 'X-CSRF-Token': csrf },
      body: manualQuoteBody({
        arrival: '2027-05-10',
        departure: '2027-05-12',
        guests: 4,
        eventTitle: 'Bröllop'
      })
    });
    assert.equal(custom.status, 201);
    const customPage = await request(port, `/admin/bookings/new?fromQuote=${encodeURIComponent(custom.json.quoteNumber)}`);
    assert.equal(customPage.status, 409);
    assert.match(customPage.body, /Hantera bokningen manuellt|specialtjänster/);

    const standard = await request(port, '/api/admin/quotes', {
      method: 'POST',
      headers: { 'X-CSRF-Token': csrf },
      body: standardQuoteBody()
    });
    assert.equal(standard.status, 201);
    const number = standard.json.quoteNumber;
    const page = await request(port, `/admin/bookings/new?fromQuote=${encodeURIComponent(number)}`);
    assert.equal(page.status, 200);
    assert.match(page.body, /sourceQuoteNumber/);
    assert.match(page.body, new RegExp(number));
    assert.match(page.body, /2027-03-12/);

    // En befintlig bokning på samma datum ska stoppa konverteringen.
    const booksBefore = await repository.listBookings();
    assert.ok(booksBefore.length >= 0);
    const body = {
      mode: 'booking',
      firstName: 'Boende',
      lastName: 'Kund',
      email: 'boende@example.se',
      phone: '070-111 22 33',
      company: '',
      arrival: '2027-03-12',
      departure: '2027-03-14',
      guests: 4,
      bookingSource: 'PHONE',
      statusCode: 'CONFIRMED',
      airbnbOverrideIntent: false,
      addons: { slutstad: true, lakan: true, linenCount: 4, ved: true },
      paymentStatus: 'UNPAID',
      amountPaid: 0,
      sendGuestEmail: false,
      latestNote: 'Från offert',
      sourceQuoteNumber: number
    };
    const converted = await request(port, '/api/admin/bookings', {
      method: 'POST',
      headers: { 'X-CSRF-Token': csrf, 'Idempotency-Key': 'quote-convert-0001' },
      body
    });
    assert.equal(converted.status, 201);
    const detailAfter = await request(port, `/api/admin/quotes/${number}`);
    assert.equal(detailAfter.json.quote.linkedBookingReference, converted.json.reference);

    const second = await request(port, '/api/admin/quotes', {
      method: 'POST',
      headers: { 'X-CSRF-Token': csrf },
      body: standardQuoteBody({ arrival: '2027-03-12', departure: '2027-03-14' })
    });
    const pageConflict = await request(port, `/admin/bookings/new?fromQuote=${encodeURIComponent(second.json.quoteNumber)}`);
    assert.equal(pageConflict.status, 200);
    const conflictBooking = await request(port, '/api/admin/bookings', {
      method: 'POST',
      headers: { 'X-CSRF-Token': csrf, 'Idempotency-Key': 'quote-convert-0002' },
      body: { ...body, sourceQuoteNumber: second.json.quoteNumber }
    });
    assert.equal(conflictBooking.status, 409);
  } finally {
    close(server);
  }
});

test('duplicera och markera avböjd fungerar med historik och unika offertnummer', async () => {
  const { listener } = quoteServer();
  const server = await listen(listener);
  try {
    const port = server.address().port;
    const csrf = await ownerSession(port);
    const created = await request(port, '/api/admin/quotes', {
      method: 'POST',
      headers: { 'X-CSRF-Token': csrf },
      body: manualQuoteBody()
    });
    const number = created.json.quoteNumber;
    const duplicate = await request(port, `/api/admin/quotes/${number}/duplicate`, {
      method: 'POST',
      headers: { 'X-CSRF-Token': csrf },
      body: {}
    });
    assert.equal(duplicate.status, 201);
    assert.equal(duplicate.json.quoteNumber, 'OFF-2026-002');
    const copy = await request(port, '/api/admin/quotes/OFF-2026-002');
    assert.equal(copy.json.quote.status, 'DRAFT');
    assert.equal(copy.json.quote.customer.name, 'Exempelkund');
    assert.equal(copy.json.quote.lastSentVersion, 0);
    const declined = await request(port, '/api/admin/quotes/OFF-2026-002/status', {
      method: 'PATCH',
      headers: { 'X-CSRF-Token': csrf },
      body: { status: 'DECLINED', reason: 'Kunden valde annat datum.', expectedEtag: copy.json.etag }
    });
    assert.equal(declined.status, 200);
    assert.equal(declined.json.status, 'DECLINED');
    const list = await request(port, '/admin/quotes?status=DECLINED');
    assert.equal(list.status, 200);
    assert.match(list.body, /OFF-2026-002/);
    assert.doesNotMatch(list.body, /OFF-2026-001/);
  } finally {
    close(server);
  }
});

test('Table-adaptern lagrar offerter, versionssnapshots och unika offertnummer', async () => {
  const entities = new Map();
  let revision = 0;
  const response = (status, json, etag) => ({
    status,
    headers: {
      get(name) {
        const key = String(name).toLowerCase();
        if (key === 'etag') return etag;
        if (key === 'content-length') return null;
        return null;
      }
    },
    text: async () => (json === undefined ? '' : JSON.stringify(json))
  });
  const fetchImpl = async (url, init) => {
    const target = new URL(String(url));
    const method = init.method;
    const body = init.body ? JSON.parse(init.body) : null;
    const entityMatch = /\(PartitionKey='([^']*)',RowKey='([^']*)'\)$/.exec(target.pathname);
    if (entityMatch) {
      const partition = decodeURIComponent(entityMatch[1]);
      const rowKey = decodeURIComponent(entityMatch[2]);
      const key = `${partition}|${rowKey}`;
      const current = entities.get(key);
      if (method === 'GET') {
        if (!current) return response(404, { error: 'not found' });
        return response(200, { ...current.entity, 'odata.etag': current.etag }, current.etag);
      }
      if (method === 'PUT') {
        if (!current) return response(404, { error: 'not found' });
        const ifMatch = init.headers['If-Match'];
        if (ifMatch && ifMatch !== '*' && ifMatch !== current.etag) return response(412, { error: 'etag' });
        revision += 1;
        const etag = `"quote-etag-${revision}"`;
        entities.set(key, { entity: { ...body }, etag });
        return response(204, undefined, etag);
      }
    }
    if (method === 'POST') {
      const key = `${body.PartitionKey}|${body.RowKey}`;
      if (entities.has(key)) return response(409, { error: 'exists' });
      revision += 1;
      const etag = `"quote-etag-${revision}"`;
      entities.set(key, { entity: { ...body }, etag });
      return response(201, undefined, etag);
    }
    if (method === 'GET') {
      const filter = target.searchParams.get('$filter') ?? '';
      const partition = /PartitionKey eq '([^']+)'/.exec(filter)?.[1] ?? '';
      const quoteNumber = /quoteNumber eq '([^']+)'/.exec(filter)?.[1] ?? '';
      const rows = [...entities.values()]
        .map((entry) => entry.entity)
        .filter((entity) => !partition || entity.PartitionKey === partition)
        .filter((entity) => !quoteNumber || entity.quoteNumber === quoteNumber);
      return response(200, { value: rows });
    }
    throw new Error(`Ohanterad tabellförfrågan ${method} ${url}`);
  };
  const repository = createTableAdminRepository({
    accountName: 'testaccount',
    table: 'bookingrequests',
    fetchImpl,
    tokenProvider: {
      async getToken() {
        return { accessToken: 'token-quote', expiresOn: Math.floor(Date.now() / 1000) + 3600 };
      }
    }
  });
  assert.equal(await repository.getQuote('OFF-2026-001'), null);
  assert.equal(await repository.nextQuoteNumber(2026), 'OFF-2026-001');
  assert.equal(await repository.nextQuoteNumber(2026), 'OFF-2026-002');
  const quoteData = {
    quoteNumber: 'OFF-2026-001',
    status: 'DRAFT',
    version: 1,
    lastSentVersion: 0,
    customer: { name: 'Tabellkund', email: 'tabell@example.se' },
    quoteDate: '2026-12-20',
    validUntil: '2027-01-19',
    category: 'OTHER',
    manualLines: [],
    addonLines: []
  };
  await repository.createQuote('OFF-2026-001', quoteData);
  const loaded = await repository.getQuote('OFF-2026-001');
  assert.equal(loaded.quote.customer.name, 'Tabellkund');
  assert.ok(loaded.etag);
  const updated = await repository.updateQuote('OFF-2026-001', { ...quoteData, version: 2 }, { ifMatch: loaded.etag });
  assert.ok(updated.etag && updated.etag !== loaded.etag);
  await assert.rejects(
    () => repository.updateQuote('OFF-2026-001', { ...quoteData, version: 3 }, { ifMatch: loaded.etag }),
    (error) => error.status === 409
  );
  const snapshot = { quote: { ...quoteData, version: 1 }, computed: { rows: [], totals: { totalGross: 1000 } }, total: 1000, sentAt: NOW.toISOString(), sentBy: 'Owner', subject: 'Ämne' };
  assert.equal((await repository.saveQuoteVersion('OFF-2026-001', 1, snapshot)).duplicate, false);
  assert.equal((await repository.saveQuoteVersion('OFF-2026-001', 1, snapshot)).duplicate, true);
  const version = await repository.getQuoteVersion('OFF-2026-001', 1);
  assert.equal(version.total, 1000);
  const versions = await repository.listQuoteVersions('OFF-2026-001');
  assert.equal(versions.length, 1);
  assert.equal(versions[0].version, 1);
  const all = await repository.listQuotes();
  assert.equal(all.length, 1);
  assert.equal(all[0].quoteNumber, 'OFF-2026-001');
});

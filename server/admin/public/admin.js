/* Skadevi Bokningsportal — progressiv förbättring.
   Alla skrivningar går mot /api/admin/* med CSRF-token och ETag. Inga
   hemligheter eller bokningsdata lagras i webbläsaren. */
(() => {
  'use strict';

  const body = document.body;
  const menuButton = document.querySelector('.menu-button');
  const sidebar = document.getElementById('sidebar');
  const toast = document.getElementById('toast');
  let csrf = body.dataset.csrf || '';
  const roles = String(body.dataset.roles || '').split(',').filter(Boolean);
  let toastTimer = null;
  const RECHECK_RESULT_KEY = 'skadeviAdminRecheckResult';

  function setNav(open) {
    body.classList.toggle('nav-open', open);
    if (menuButton) menuButton.setAttribute('aria-expanded', String(open));
  }

  if (menuButton && sidebar) {
    menuButton.addEventListener('click', () => setNav(!body.classList.contains('nav-open')));
    document.addEventListener('click', (event) => {
      if (!body.classList.contains('nav-open')) return;
      if (sidebar.contains(event.target) || menuButton.contains(event.target)) return;
      setNav(false);
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') setNav(false);
    });
  }

  function showToast(message) {
    if (!toast) return;
    toast.textContent = message;
    toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.hidden = true;
    }, 6200);
  }

  async function refreshCsrfToken() {
    try {
      const response = await fetch('/api/admin/session', {
        method: 'GET',
        cache: 'no-store',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' }
      });
      if (!response.ok) return false;
      const data = await response.json().catch(() => null);
      if (!data || typeof data.csrfToken !== 'string' || !data.csrfToken) return false;
      csrf = data.csrfToken;
      body.dataset.csrf = csrf;
      return true;
    } catch {
      return false;
    }
  }

  async function api(path, options = {}, allowTokenRetry = true) {
    const headers = {
      'X-CSRF-Token': csrf,
      ...(options.headers || {})
    };
    let requestBody;
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      requestBody = JSON.stringify(options.body);
    }
    const controller = new AbortController();
    const timeoutMs = Number(options.timeoutMs ?? 25000);
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    try {
      response = await fetch(path, {
        method: options.method || 'POST',
        cache: 'no-store',
        credentials: 'same-origin',
        // Easy Auth kräver same-origin Referer för skrivande anrop.
        referrerPolicy: 'same-origin',
        headers,
        body: requestBody,
        signal: controller.signal
      });
    } catch (cause) {
      if (cause && cause.name === 'AbortError') {
        const error = new Error(
          'Kontrollen tog för lång tid. Servern svarade inte inom rimlig tid. Försök igen om en stund.'
        );
        error.code = 'TIMEOUT';
        throw error;
      }
      const error = new Error('Kunde inte nå servern. Kontrollera anslutningen och försök igen.');
      error.code = 'NETWORK';
      throw error;
    } finally {
      clearTimeout(timer);
    }

    // En token kan bli ogiltig efter omstart eller vid utskalning. Hämta en
    // färsk token från sessionen och försök exakt en gång till – CSRF är
    // fortfarande påslaget och något skydd sänks aldrig.
    if (response.status === 403 && allowTokenRetry) {
      const refreshed = await refreshCsrfToken();
      if (refreshed) return api(path, options, false);
    }

    const contentType = response.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      const error = new Error(
        'Servern svarade inte med API-data. Inloggningen kan ha gått ut – ladda om sidan och försök igen.'
      );
      error.status = response.status;
      error.code = 'NON_JSON';
      throw error;
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      let message = data.error;
      if (!message) {
        if (response.status === 401) {
          message = 'Inloggningen har gått ut. Ladda om sidan och logga in igen.';
        } else if (response.status === 403) {
          message = 'Du saknar behörighet, eller så har säkerhetssessionen gått ut. Ladda om sidan och logga in igen.';
        } else if (response.status >= 500) {
          message = 'Servern kunde inte slutföra åtgärden. Försök igen om en stund.';
        } else {
          message = `Servern svarade ${response.status}.`;
        }
      }
      if (data.referenceId) message += ` Felreferens: ${data.referenceId}.`;
      const error = new Error(message);
      error.status = response.status;
      error.code = data.code;
      error.referenceId = data.referenceId;
      error.fields = data.fields;
      error.blockedNights = data.blockedNights;
      error.requiresConfirmation = data.requiresConfirmation;
      error.requiresOverrideOption = data.requiresOverrideOption;
      throw error;
    }
    return data;
  }

  function setBusy(form, busy) {
    form.querySelectorAll('button, input, select, textarea').forEach((element) => {
      if (element.dataset.alwaysEnabled === 'true') return;
      element.disabled = busy;
    });
  }

  function errorText(error) {
    const fieldMessages = error.fields && typeof error.fields === 'object'
      ? Object.values(error.fields).filter(Boolean)
      : [];
    const messages = [error.message, ...fieldMessages]
      .filter(Boolean)
      .map((message) => String(message).trim())
      .filter(Boolean);
    return [...new Set(messages)].join(' ');
  }

  function clearFormError(form) {
    const target = form?.querySelector('[data-form-error]');
    if (target) {
      target.textContent = '';
      target.hidden = true;
    }
  }

  function showFormError(form, message) {
    const target = form.querySelector('[data-form-error]');
    if (target) {
      target.textContent = message;
      target.hidden = false;
      target.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } else {
      showToast(message);
    }
  }

  function blockedNightsText(error) {
    const nights = Array.isArray(error.blockedNights) ? error.blockedNights : [];
    return nights.length ? ` Upptagna nätter: ${nights.join(', ')}.` : '';
  }

  document.querySelectorAll('[data-prepared-action]').forEach((button) => {
    button.addEventListener('click', () => {
      showToast(`"${button.textContent.trim()}" är inte aktiv i denna version.`);
    });
  });

  document.querySelectorAll('[data-booking-action]').forEach((button) => {
    button.addEventListener('click', async () => {
      const requiredRole = button.dataset.requiresRole;
      if (requiredRole && !roles.includes(requiredRole)) {
        showToast('Åtgärden kräver ägarbehörighet.');
        return;
      }
      const action = button.dataset.bookingAction;
      let reason = '';
      if (button.dataset.prompt) {
        const answer = window.prompt(button.dataset.prompt);
        if (answer === null) return;
        reason = answer.trim();
        if (button.dataset.requiresReason === 'true' && !reason) {
          showToast('En orsak krävs.');
          return;
        }
      }
      if (action === 'confirm' && !window.confirm('Bekräfta bokningen? Datumen låses i den interna kalendern.')) {
        return;
      }
      button.disabled = true;
      const submit = async (extra = {}) => {
        const data = await api(
          `/api/admin/bookings/${encodeURIComponent(button.dataset.reference)}/status`,
          {
            body: {
              action,
              reason,
              sendGuestEmail: action === 'confirm' &&
                document.getElementById('send-confirmation-email')?.checked === true,
              expectedEtag: button.dataset.etag || undefined,
              ...extra
            }
          }
        );
        if (data?.emailWarning) window.alert(data.emailWarning);
        return data;
      };
      try {
        try {
          await submit();
        } catch (error) {
          if (action !== 'confirm' || error.code !== 'AIRBNB_CONFLICT') throw error;
          if (!error.requiresConfirmation) {
            showToast(`${error.message}${blockedNightsText(error)}`);
            button.disabled = false;
            return;
          }
          const approved = window.confirm(
            `Airbnb visar upptagna datum.${blockedNightsText(error)}\n\n` +
            'Bekräfta att du själv blockerat datumen i Airbnb och vill åsidosätta endast Airbnb-konflikten. ' +
            'Interna kalenderlås påverkas inte.'
          );
          if (!approved) {
            showToast('Bokningen bekräftades inte.');
            button.disabled = false;
            return;
          }
          const overrideReason = window.prompt('Kort motivering till Airbnb-åsidosättningen:');
          if (!overrideReason || !overrideReason.trim()) {
            showToast('En motivering krävs för att åsidosätta Airbnb.');
            button.disabled = false;
            return;
          }
          await submit({
            airbnbOverrideIntent: true,
            airbnbOverride: true,
            airbnbOverrideConfirmed: true,
            airbnbOverrideReason: overrideReason.trim()
          });
        }
        window.location.reload();
      } catch (error) {
        showToast(errorText(error));
        button.disabled = false;
      }
    });
  });

  document.querySelectorAll('[data-block-remove]').forEach((button) => {
    button.addEventListener('click', async () => {
      if (!window.confirm('Ta bort blockeringen och frigöra datumen?')) return;
      button.disabled = true;
      try {
        await api(`/api/admin/calendar/blocks/${encodeURIComponent(button.dataset.blockRemove)}`, {
          method: 'DELETE',
          headers: button.dataset.etag ? { 'If-Match': button.dataset.etag } : {}
        });
        window.location.href = '/admin/calendar';
      } catch (error) {
        showToast(error.message);
        button.disabled = false;
      }
    });
  });

  function recheckResultBox(warningId) {
    return document.querySelector(`[data-check-result="${String(warningId).replace(/"/g, '\\"')}"]`);
  }

  function setRecheckBusy(button, busy, busyLabel = 'Kontrollerar…') {
    if (busy) {
      if (button.dataset.busy === 'true') return false;
      button.dataset.busy = 'true';
      button.dataset.originalLabel = button.textContent.trim();
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
      button.innerHTML = `<span class="spinner" aria-hidden="true"></span>${busyLabel}`;
      return true;
    }
    button.dataset.busy = 'false';
    button.disabled = false;
    button.removeAttribute('aria-busy');
    button.textContent = button.dataset.originalLabel || 'Kontrollera igen';
    return true;
  }

  function showRecheckBanner(result) {
    const main = document.querySelector('.main-content');
    if (!main) return;
    const existing = document.getElementById('recheck-result-banner');
    if (existing) existing.remove();
    const banner = document.createElement('div');
    banner.id = 'recheck-result-banner';
    banner.className = `notice recheck-result recheck-result-${result.ok ? 'ok' : 'warning'}`;
    const heading = document.createElement('strong');
    heading.textContent = result.type === 'MAIL' ? 'Resultat av mejlkontroll' : 'Resultat av Airbnb-kontroll';
    const text = document.createElement('p');
    text.textContent = result.message;
    const when = document.createElement('p');
    when.className = 'warning-meta';
    when.textContent = result.checkedAt
      ? `Kontrollen utfördes ${new Date(result.checkedAt).toLocaleString('sv-SE')}.`
      : '';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'btn btn-ghost btn-small';
    close.textContent = 'Stäng';
    close.addEventListener('click', () => banner.remove());
    banner.append(heading, text);
    if (when.textContent) banner.append(when);
    banner.append(close);
    main.prepend(banner);
    banner.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function renderStoredRecheckResult() {
    let stored = null;
    try {
      stored = JSON.parse(sessionStorage.getItem(RECHECK_RESULT_KEY) || 'null');
      sessionStorage.removeItem(RECHECK_RESULT_KEY);
    } catch {
      stored = null;
    }
    if (!stored || !stored.message) return;
    showToast(stored.message);
    showRecheckBanner(stored);
    const box = recheckResultBox(stored.warningId);
    if (box) {
      box.hidden = false;
      box.textContent = stored.message;
    }
  }

  document.querySelectorAll('[data-warning-recheck]').forEach((button) => {
    button.addEventListener('click', async () => {
      if (!setRecheckBusy(button, true)) return;
      const warningId = button.dataset.warningRecheck;
      const box = recheckResultBox(warningId);
      if (box) {
        box.hidden = false;
        box.textContent = 'Kontrollerar mot servern…';
      }
      try {
        const data = await api(
          `/api/admin/bookings/${encodeURIComponent(button.dataset.reference)}/warnings/recheck`,
          {
            body: {
              warningId,
              expectedEtag: button.dataset.etag || undefined
            },
            timeoutMs: 25000
          }
        );
        const result = data?.result ?? {};
        const message = result.message || 'Kontrollen genomfördes.';
        const stored = {
          reference: button.dataset.reference,
          warningId,
          type: result.type || '',
          message,
          checkedAt: result.checkedAt || new Date().toISOString(),
          ok: ['blocked', 'delivered'].includes(result.status)
        };
        try { sessionStorage.setItem(RECHECK_RESULT_KEY, JSON.stringify(stored)); } catch { /* ignoreras */ }
        if (box) box.textContent = message;
        showToast(message);
        setTimeout(() => window.location.reload(), 900);
      } catch (error) {
        const message = errorText(error);
        if (box) {
          box.hidden = false;
          box.className = 'warning-check-result warning-check-result-error';
          box.textContent = message;
        }
        showToast(message);
        setRecheckBusy(button, false);
      }
    });
  });

  function manualResultBox(selector, key) {
    if (!selector) return null;
    return document.querySelector(`[${selector}="${String(key).replace(/"/g, '\\"')}"]`);
  }

  async function submitManualVerification(button, payload, options = {}) {
    const busyLabel = options.busyLabel || 'Sparar…';
    if (!setRecheckBusy(button, true, busyLabel)) return;
    const box = options.box;
    if (box) {
      box.hidden = false;
      box.className = 'warning-check-result';
      box.textContent = 'Sparar manuell verifiering…';
    }
    try {
      const data = await api(
        `/api/admin/bookings/${encodeURIComponent(payload.reference)}/warnings/manual-verify`,
        { body: payload, timeoutMs: 25000 }
      );
      const message = data.message || 'Manuell verifiering sparad.';
      if (box) box.textContent = message;
      showToast(message);
      showRecheckBanner({
        ok: true,
        type: payload.kind === 'airbnb' ? 'AIRBNB' : 'MAIL',
        message,
        checkedAt: data.verifiedAt || new Date().toISOString()
      });
      if (options.onSuccess) options.onSuccess(data);
      setRecheckBusy(button, false);
    } catch (error) {
      const message = errorText(error);
      if (box) {
        box.hidden = false;
        box.className = 'warning-check-result warning-check-result-error';
        box.textContent = message;
      }
      showToast(message);
      setRecheckBusy(button, false);
    }
  }

  document.querySelectorAll('[data-warning-manual-airbnb]').forEach((button) => {
    button.addEventListener('click', async () => {
      if (button.dataset.busy === 'true') return;
      const nights = String(button.dataset.warningNights || '').split(',').filter(Boolean);
      const dateText = nights.length ? nights.join(', ') : 'bokningens datum';
      const confirmed = window.confirm(
        `Bekräfta manuell Airbnb-kontroll\n\n` +
        `Datum som ska vara blockerade i Airbnb: ${dateText}\n\n` +
        'Detta registrerar en manuell kontroll som du gjort i Airbnb-gränssnittet. ' +
        'Det är inte samma sak som en automatisk verifiering av Airbnbs exporterade kalender.'
      );
      if (!confirmed) return;
      const reason = window.prompt(
        'Kort motivering till den manuella Airbnb-kontrollen:',
        'Kontrollerat att datumen är blockerade i Airbnb.'
      );
      if (reason === null) return;
      if (reason.trim().length < 3) {
        showToast('Ange en kort motivering (minst 3 tecken).');
        return;
      }
      const warningId = button.dataset.warningManualAirbnb;
      await submitManualVerification(button, {
        reference: button.dataset.reference,
        kind: 'airbnb',
        warningId,
        confirm: true,
        reason: reason.trim(),
        expectedEtag: button.dataset.etag || undefined
      }, {
        busyLabel: 'Sparar verifiering…',
        box: recheckResultBox(warningId),
        onSuccess: () => {
          const card = button.closest('.warning-card');
          if (card) {
            card.classList.add('is-manually-verified');
            card.querySelectorAll('.warning-actions .btn').forEach((item) => { item.disabled = true; });
          }
        }
      });
    });
  });

  document.querySelectorAll('[data-mail-manual-verify]').forEach((button) => {
    button.addEventListener('click', async () => {
      if (button.dataset.busy === 'true') return;
      const mailKey = button.dataset.mailKey;
      const resendId = button.dataset.resendId;
      const label = mailKey === 'guest' ? 'gästmejlet' : 'värdmejlet';
      const confirmed = window.confirm(
        `Bekräfta manuell leveranskontroll\n\n` +
        `Mejl: ${label}\nResend-ID: ${resendId}\n\n` +
        'Bekräfta att Resend Dashboard visar händelsen Delivered för just detta mejl. ' +
        'Andra mejl på bokningen påverkas inte.'
      );
      if (!confirmed) return;
      const reason = window.prompt(
        'Kort motivering till den manuella leveranskontrollen:',
        'Resend Dashboard visar Delivered för detta mejl.'
      );
      if (reason === null) return;
      if (reason.trim().length < 3) {
        showToast('Ange en kort motivering (minst 3 tecken).');
        return;
      }
      const box = manualResultBox('data-mail-result', mailKey);
      await submitManualVerification(button, {
        reference: button.dataset.reference,
        kind: 'mail',
        mailKey,
        resendId,
        confirm: true,
        reason: reason.trim(),
        expectedEtag: button.dataset.etag || undefined
      }, {
        busyLabel: 'Sparar verifiering…',
        box,
        onSuccess: (data) => {
          const row = button.closest('[data-mail-row]');
          if (row) {
            const badge = document.createElement('div');
            badge.className = 'mail-manual-verified';
            badge.innerHTML = '<span class="badge badge-confirmed">Manuellt verifierad</span>';
            const note = document.createElement('p');
            note.className = 'mail-verification mail-verification-ok';
            note.textContent = `Verifierad som Delivered i Resend ${new Date(data.verifiedAt || Date.now()).toLocaleString('sv-SE')}.`;
            badge.append(note);
            row.querySelector('.button-row')?.replaceChildren();
            row.querySelector('.email-row > div')?.append(badge);
          }
        }
      });
    });
  });

  renderStoredRecheckResult();

  document.querySelectorAll('[data-warning-ack]').forEach((button) => {
    button.addEventListener('click', async () => {
      const reason = window.prompt('Kort motivering till varför varningen är hanterad:');
      if (reason === null) return;
      if (!reason.trim()) {
        showToast('En motivering krävs.');
        return;
      }
      button.disabled = true;
      try {
        await api(`/api/admin/bookings/${encodeURIComponent(button.dataset.reference)}/warnings/acknowledge`, {
          body: {
            warningId: button.dataset.warningAck,
            reason: reason.trim(),
            expectedEtag: button.dataset.etag || undefined
          }
        });
        window.location.reload();
      } catch (error) {
        showToast(errorText(error));
        button.disabled = false;
      }
    });
  });

  document.querySelectorAll('[data-payment-correct]').forEach((button) => {
    button.addEventListener('click', async () => {
      const reason = window.prompt('Obligatorisk motivering till rättelsen:');
      if (reason === null) return;
      if (!reason.trim()) {
        showToast('En motivering krävs för att rätta betalningen.');
        return;
      }
      if (!window.confirm('Rätta betalningen? En negativ rättelsepost läggs till i historiken. Originalposten raderas aldrig.')) {
        return;
      }
      button.disabled = true;
      try {
        await api(`/api/admin/bookings/${encodeURIComponent(button.dataset.reference)}/payments/${encodeURIComponent(button.dataset.paymentCorrect)}/corrections`, {
          headers: { 'Idempotency-Key': `correction-${button.dataset.paymentCorrect}` },
          body: {
            reason: reason.trim(),
            expectedEtag: button.dataset.etag || undefined
          }
        });
        window.location.reload();
      } catch (error) {
        showToast(errorText(error));
        button.disabled = false;
      }
    });
  });

  function copyPaymentLink(url, button) {
    if (!url) return;
    if (!navigator.clipboard?.writeText) {
      window.prompt('Kopiera betalningslänken:', url);
      if (button) button.disabled = false;
      return;
    }
    navigator.clipboard.writeText(url)
      .then(() => showToast('Betalningslänken är kopierad.'))
      .catch(() => window.prompt('Kopiera betalningslänken:', url));
    if (button) button.disabled = false;
  }

  function showPaymentLinkResult(url, anchor) {
    const panel = document.createElement('div');
    panel.className = 'notice';
    const heading = document.createElement('strong');
    heading.textContent = 'Betalningssida skapad';
    const text = document.createElement('p');
    text.textContent = 'Kopiera länken nu. Av säkerhetsskäl visas den inte igen efter att sidan laddats om.';
    const row = document.createElement('p');
    row.className = 'payment-link-row';
    const code = document.createElement('code');
    code.textContent = url;
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'btn btn-secondary btn-small';
    copy.textContent = 'Kopiera länk';
    copy.addEventListener('click', () => copyPaymentLink(url, copy));
    row.append(code, copy);
    panel.append(heading, text, row);
    const section = anchor?.closest('section');
    if (section) section.prepend(panel);
    else document.body.prepend(panel);
    panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  document.querySelectorAll('[data-copy-payment-link]').forEach((button) => {
    button.addEventListener('click', () => copyPaymentLink(button.dataset.url || '', button));
  });

  document.querySelectorAll('[data-stripe-payment-link]').forEach((button) => {
    button.addEventListener('click', async () => {
      if (!window.confirm('Skapa en ny betalningssida? En befintlig länk blir då ogiltig.')) {
        return;
      }
      button.disabled = true;
      try {
        const data = await api(
          `/api/admin/bookings/${encodeURIComponent(button.dataset.reference)}/payment-link`,
          {
            headers: { 'Idempotency-Key': crypto.randomUUID() },
            body: { expectedEtag: button.dataset.etag || undefined }
          }
        );
        showToast(data.emailQueued
          ? 'Betalningssidan är skapad och mejlet ligger i utkorgen.'
          : 'Betalningssidan är skapad.');
        document.querySelectorAll('[data-stripe-payment-link], [data-revoke-payment-link]')
          .forEach((element) => { element.dataset.etag = ''; });
        showPaymentLinkResult(data.paymentLink.url, button);
      } catch (error) {
        showToast(errorText(error));
        button.disabled = false;
      }
    });
  });

  document.querySelectorAll('[data-revoke-payment-link]').forEach((button) => {
    button.addEventListener('click', async () => {
      if (!window.confirm('Återkalla betalningslänken? Gästen kan inte längre betala via den.')) {
        return;
      }
      button.disabled = true;
      try {
        await api(
          `/api/admin/bookings/${encodeURIComponent(button.dataset.reference)}/payment-link/revoke`,
          {
            headers: { 'Idempotency-Key': crypto.randomUUID() },
            body: {
              expectedEtag: button.dataset.etag || undefined,
              reason: 'Återkallad av Owner i adminportalen'
            }
          }
        );
        window.location.reload();
      } catch (error) {
        showToast(errorText(error));
        button.disabled = false;
      }
    });
  });

  document.querySelectorAll('[data-retry-notifications]').forEach((button) => {
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        const data = await api(
          `/api/admin/bookings/${encodeURIComponent(button.dataset.retryNotifications)}/notifications/retry`,
          { body: { reason: 'Manuell omkörning i adminportalen' } }
        );
        showToast(data.message || 'Bekräftelsemejlen ligger i utkorgen.');
        window.location.reload();
      } catch (error) {
        showToast(errorText(error));
        button.disabled = false;
      }
    });
  });

  document.querySelectorAll('[data-sync-refunds]').forEach((button) => {
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        const data = await api(
          `/api/admin/bookings/${encodeURIComponent(button.dataset.syncRefunds)}/refunds/sync`,
          { body: {} }
        );
        showToast(data.message || 'Synk mot Stripe är begärd.');
        button.disabled = false;
      } catch (error) {
        showToast(errorText(error));
        button.disabled = false;
      }
    });
  });

  document.querySelectorAll('[data-request-reconciliation]').forEach((button) => {
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        const data = await api(
          `/api/admin/bookings/${encodeURIComponent(button.dataset.requestReconciliation)}/reconcile`,
          { body: {} }
        );
        showToast(data.message || 'Avstämning är begärd.');
        button.disabled = false;
      } catch (error) {
        showToast(errorText(error));
        button.disabled = false;
      }
    });
  });

  function formValue(form, name) {
    const element = form.elements[name];
    return element ? element.value : '';
  }

  function checked(form, name) {
    const element = form.elements[name];
    return Boolean(element && element.checked);
  }

  function quotePayloadFromForm(form) {
    const standardVat = {};
    form.querySelectorAll('select[name^="standardVat_"]').forEach((select) => {
      const id = select.name.slice('standardVat_'.length);
      const included = form.elements[`standardVatIncluded_${id}`];
      standardVat[id] = {
        rate: select.value === '' ? null : Number(select.value),
        included: included ? included.checked : true
      };
    });
    const manualLines = [...form.querySelectorAll('[data-quote-line]')].map((row, index) => {
      const value = (selector) => {
        const element = row.querySelector(selector);
        return element ? element.value : '';
      };
      const flag = (selector) => {
        const element = row.querySelector(selector);
        return Boolean(element && element.checked);
      };
      return {
        id: row.dataset.lineId || `manual-${index + 1}`,
        kind: value('[data-line-kind]'),
        label: value('[data-line-label]'),
        description: value('[data-line-description]'),
        quantity: Number(value('[data-line-quantity]') || 0),
        unitPrice: Number(value('[data-line-unit-price]') || 0),
        discountPercent: Number(value('[data-line-discount]') || 0),
        vatRate: value('[data-line-vat]') === '' ? null : Number(value('[data-line-vat]')),
        vatIncluded: flag('[data-line-vat-included]'),
        showOnQuote: flag('[data-line-show]'),
        internalOnly: flag('[data-line-internal]'),
        included: flag('[data-line-included]')
      };
    });
    return {
      customer: {
        name: formValue(form, 'customerName'),
        company: formValue(form, 'company'),
        email: formValue(form, 'email'),
        phone: formValue(form, 'phone'),
        invoiceAddress: formValue(form, 'invoiceAddress')
      },
      internalNote: formValue(form, 'internalNote'),
      category: formValue(form, 'category'),
      eventTitle: formValue(form, 'eventTitle'),
      quoteDate: formValue(form, 'quoteDate'),
      validUntil: formValue(form, 'validUntil'),
      arrival: formValue(form, 'arrival'),
      departure: formValue(form, 'departure'),
      property: formValue(form, 'property') || 'MAIN_HOUSE',
      extraGuestRuleVersion: formValue(form, 'extraGuestRuleVersion') === '3' ? 3 : 0,
      guests: Number(formValue(form, 'guests') || 0),
      extraGuestUnitPrice: Number(formValue(form, 'extraGuestUnitPrice') || 0),
      extraGuestDiscountPercent: Number(formValue(form, 'extraGuestDiscountPercent') || 0),
      overnightGuests: Number(formValue(form, 'overnightGuests') || 0),
      stayDescription: formValue(form, 'stayDescription'),
      useStandardPricing: checked(form, 'useStandardPricing'),
      addons: {
        slutstad: checked(form, 'slutstad'),
        extrahus: checked(form, 'extrahus'),
        extrahusNights: Number(formValue(form, 'extrahusNights') || 0),
        extrahusGuests: Number(formValue(form, 'extrahusGuests') || 0),
        lakan: checked(form, 'lakan'),
        linenCount: Number(formValue(form, 'linenCount') || 0),
        ved: checked(form, 'ved'),
        tidigIncheckning: checked(form, 'tidigIncheckning'),
        senUtcheckning: checked(form, 'senUtcheckning')
      },
      standardVat,
      manualLines,
      intro: formValue(form, 'intro'),
      description: formValue(form, 'description'),
      included: formValue(form, 'included'),
      notIncluded: formValue(form, 'notIncluded'),
      specialTerms: formValue(form, 'specialTerms'),
      importantInfo: formValue(form, 'importantInfo'),
      comments: formValue(form, 'comments'),
      emailMessage: formValue(form, 'emailMessage')
    };
  }

  document.querySelectorAll('form[data-admin-form]').forEach((form) => {
    const type = form.dataset.adminForm;
    let manualIdempotencyKey = '';
    let blockIdempotencyKey = '';
    let paymentIdempotencyKey = '';
    let quoteCreateKey = '';
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      setBusy(form, true);
      try {
        if (type === 'note') {
          await api(`/api/admin/bookings/${encodeURIComponent(form.dataset.reference)}/notes`, {
            body: {
              note: formValue(form, 'note'),
              expectedEtag: form.dataset.etag || undefined
            }
          });
          window.location.reload();
          return;
        }
        if (type === 'payment-record') {
          if (!paymentIdempotencyKey) paymentIdempotencyKey = crypto.randomUUID();
          await api(`/api/admin/bookings/${encodeURIComponent(form.dataset.reference)}/payments`, {
            headers: { 'Idempotency-Key': paymentIdempotencyKey },
            body: {
              amount: formValue(form, 'amount'),
              paymentDate: formValue(form, 'paymentDate'),
              method: formValue(form, 'method'),
              reference: formValue(form, 'reference'),
              expectedEtag: form.dataset.etag || undefined
            }
          });
          window.location.reload();
          return;
        }
        if (type === 'payment') {
          await api(`/api/admin/bookings/${encodeURIComponent(form.dataset.reference)}/payment`, {
            method: 'PATCH',
            body: {
              paymentStatus: formValue(form, 'paymentStatus'),
              amountPaid: Number(formValue(form, 'amountPaid') || 0),
              reason: formValue(form, 'reason'),
              expectedEtag: form.dataset.etag || undefined
            }
          });
          window.location.reload();
          return;
        }
        if (type === 'addons') {
          const patch = (extra = {}) => api(
            `/api/admin/bookings/${encodeURIComponent(form.dataset.reference)}/addons`,
            {
              method: 'PATCH',
              body: {
                addons: {
                  slutstad: checked(form, 'slutstad'),
                  extrahus: checked(form, 'extrahus'),
                  extrahusNights: Number(formValue(form, 'extrahusNights') || 0),
                  extrahusGuests: Number(formValue(form, 'extrahusGuests') || 0),
                  lakan: checked(form, 'lakan'),
                  linenCount: Number(formValue(form, 'linenCount') || 0),
                  ved: checked(form, 'ved'),
                  tidigIncheckning: checked(form, 'tidigIncheckning'),
                  senUtcheckning: checked(form, 'senUtcheckning')
                },
                enableAutomaticBufferNights: checked(form, 'enableAutomaticBufferNights'),
                reason: formValue(form, 'reason'),
                expectedEtag: form.dataset.etag || undefined,
                ...extra
              }
            }
          );
          try {
            await patch();
          } catch (error) {
            if (
              error.code !== 'AIRBNB_CONFLICT' ||
              (!error.requiresOverrideOption && !error.requiresConfirmation)
            ) {
              throw error;
            }
            const approved = window.confirm(
              `Airbnb visar upptagna buffertdatum.${blockedNightsText(error)}\n\n` +
              'Bekräfta att du själv har blockerat datumen i Airbnb innan de ersätts ' +
              'med automatiska buffertnätter. Interna kalenderlås påverkas inte.'
            );
            if (!approved) {
              showFormError(form, 'Tillvalet ändrades inte. Datumen är fortsatt blockerade i Airbnb.');
              setBusy(form, false);
              return;
            }
            const overrideReason = window.prompt('Kort motivering till varför Airbnb-blockeringen åsidosätts:');
            if (!overrideReason || !overrideReason.trim()) {
              showFormError(form, 'En motivering krävs för att åsidosätta Airbnb-blockeringen.');
              setBusy(form, false);
              return;
            }
            await patch({
              airbnbOverrideIntent: true,
              airbnbOverride: true,
              airbnbOverrideConfirmed: true,
              airbnbOverrideReason: overrideReason.trim()
            });
          }
          window.location.reload();
          return;
        }
        if (type === 'refund-record') {
          let idempotencyKey = formValue(form, 'idempotencyKey');
          if (!idempotencyKey) {
            idempotencyKey = crypto.randomUUID();
            form.elements.idempotencyKey.value = idempotencyKey;
          }
          const amount = Number(formValue(form, 'amount'));
          await api(`/api/admin/bookings/${encodeURIComponent(form.dataset.reference)}/refunds`, {
            headers: { 'Idempotency-Key': idempotencyKey },
            body: {
              status: formValue(form, 'status'),
              amountOre: Math.round(amount * 100),
              stripeRefundId: formValue(form, 'stripeRefundId'),
              reason: formValue(form, 'reason'),
              note: formValue(form, 'note'),
              confirm: checked(form, 'confirm'),
              expectedEtag: form.dataset.etag || undefined
            }
          });
          window.location.reload();
          return;
        }
        if (type === 'invoice-status') {
          await api(
            `/api/admin/bookings/${encodeURIComponent(form.dataset.reference)}/invoice-requests/${encodeURIComponent(form.dataset.requestId)}`,
            {
              method: 'PATCH',
              body: {
                status: formValue(form, 'status'),
                reason: formValue(form, 'reason'),
                expectedEtag: form.dataset.etag || undefined
              }
            }
          );
          window.location.reload();
          return;
        }
        if (type === 'direct-booking-toggle') {
          await api('/api/admin/direct-booking/toggle', {
            body: {
              enabled: formValue(form, 'enabled') === '1',
              note: formValue(form, 'note')
            }
          });
          window.location.reload();
          return;
        }
        if (type === 'calendar-safety-approve') {
          await api('/api/admin/direct-booking/calendar/approve', {
            body: {
              note: formValue(form, 'note'),
              confirmEmpty: checked(form, 'confirmEmpty')
            }
          });
          window.location.reload();
          return;
        }
        if (type === 'direct-booking-open') {
          await api('/api/admin/direct-booking/open', {
            body: {
              from: formValue(form, 'from'),
              to: formValue(form, 'to'),
              note: formValue(form, 'note'),
              confirmAirbnbBlocked: checked(form, 'confirmAirbnbBlocked'),
              confirmNoAirbnbGuest: checked(form, 'confirmNoAirbnbGuest'),
              confirmNoExternal: checked(form, 'confirmNoExternal'),
              confirmMayOffer: checked(form, 'confirmMayOffer')
            }
          });
          window.location.reload();
          return;
        }
        if (type === 'direct-booking-close') {
          await api('/api/admin/direct-booking/close', {
            body: {
              approvalId: form.dataset.approvalId,
              note: formValue(form, 'note')
            }
          });
          window.location.reload();
          return;
        }
        if (type === 'block') {
          if (!blockIdempotencyKey) blockIdempotencyKey = crypto.randomUUID();
          await api('/api/admin/calendar/blocks', {
            headers: { 'Idempotency-Key': blockIdempotencyKey },
            body: {
              arrival: formValue(form, 'arrival'),
              departure: formValue(form, 'departure'),
              latestNote: formValue(form, 'latestNote')
            }
          });
          window.location.href = '/admin/calendar';
          return;
        }
        if (type === 'quote') {
          const payload = quotePayloadFromForm(form);
          const quoteNumber = form.dataset.quoteNumber || '';
          let data;
          if (quoteNumber) {
            data = await api(`/api/admin/quotes/${encodeURIComponent(quoteNumber)}`, {
              method: 'PATCH',
              body: { ...payload, expectedEtag: form.dataset.etag || undefined }
            });
          } else {
            if (!quoteCreateKey) quoteCreateKey = crypto.randomUUID();
            data = await api('/api/admin/quotes', {
              headers: { 'Idempotency-Key': quoteCreateKey },
              body: payload
            });
          }
          window.location.href = `/admin/quotes/${encodeURIComponent(data.quoteNumber || quoteNumber)}`;
          return;
        }
        if (type === 'quote-status') {
          await api(`/api/admin/quotes/${encodeURIComponent(form.dataset.quoteNumber)}/status`, {
            method: 'PATCH',
            body: {
              status: formValue(form, 'status'),
              reason: formValue(form, 'reason'),
              expectedEtag: form.dataset.etag || undefined
            }
          });
          window.location.reload();
          return;
        }
        if (type === 'quote-send') {
          const data = await api(`/api/admin/quotes/${encodeURIComponent(form.dataset.quoteNumber)}/send`, {
            body: {
              to: formValue(form, 'to'),
              subject: formValue(form, 'subject'),
              message: formValue(form, 'message'),
              expectedEtag: form.dataset.etag || undefined
            }
          });
          if (data?.warning) window.alert(data.warning);
          window.location.href = `/admin/quotes/${encodeURIComponent(form.dataset.quoteNumber)}`;
          return;
        }
        if (type === 'quote-duplicate') {
          const data = await api(`/api/admin/quotes/${encodeURIComponent(form.dataset.quoteNumber)}/duplicate`, {
            body: {}
          });
          window.location.href = `/admin/quotes/${encodeURIComponent(data.quoteNumber)}`;
          return;
        }
        if (type === 'quote-delete') {
          const quoteNumber = form.dataset.quoteNumber || '';
          const confirmed = window.confirm(`Ta bort offert ${quoteNumber}? Utkast raderas permanent. Skickade offerter arkiveras och kan visas under Arkiverade. Kopplade bokningar, betalningar och kalender påverkas inte.`);
          if (!confirmed) {
            setBusy(form, false);
            return;
          }
          const data = await api(`/api/admin/quotes/${encodeURIComponent(quoteNumber)}/delete`, { body: {} });
          window.location.href = data.action === 'ARCHIVED' ? '/admin/quotes?archived=1' : '/admin/quotes';
          return;
        }
        if (type === 'manual-booking') {
          const modeElement = form.querySelector('input[name="mode"]:checked');
          const mode = modeElement ? modeElement.value : 'booking';
          if (mode === 'block') {
            if (!blockIdempotencyKey) blockIdempotencyKey = crypto.randomUUID();
            await api('/api/admin/calendar/blocks', {
              headers: { 'Idempotency-Key': blockIdempotencyKey },
              body: {
                arrival: formValue(form, 'arrival'),
                departure: formValue(form, 'departure'),
                latestNote: formValue(form, 'latestNote')
              }
            });
            window.location.href = '/admin/calendar';
            return;
          }

          // Behåll samma nyckel genom Airbnb-override och omförsök. Servern
          // återanvänder då en redan sparad bokning i stället för att skapa
          // en dubblett om ett tidigare svar var osäkert.
          if (!manualIdempotencyKey) manualIdempotencyKey = crypto.randomUUID();
          const payload = {
            mode: 'booking',
            firstName: formValue(form, 'firstName'),
            lastName: formValue(form, 'lastName'),
            email: formValue(form, 'email'),
            phone: formValue(form, 'phone'),
            company: formValue(form, 'company'),
            arrival: formValue(form, 'arrival'),
            departure: formValue(form, 'departure'),
            guests: Number(formValue(form, 'guests') || 0),
            bookingSource: formValue(form, 'bookingSource'),
            statusCode: formValue(form, 'statusCode'),
            airbnbOverrideIntent: checked(form, 'airbnbOverrideIntent'),
            addons: {
              slutstad: checked(form, 'slutstad'),
              extrahus: checked(form, 'extrahus'),
              extrahusNights: Number(formValue(form, 'extrahusNights') || 0),
              extrahusGuests: Number(formValue(form, 'extrahusGuests') || 0),
              lakan: checked(form, 'lakan'),
              linenCount: Number(formValue(form, 'linenCount') || 0),
              ved: checked(form, 'ved'),
              tidigIncheckning: checked(form, 'tidigIncheckning'),
              senUtcheckning: checked(form, 'senUtcheckning')
            },
            agreedTotal: formValue(form, 'agreedTotal') === '' ? null : Number(formValue(form, 'agreedTotal')),
            priceAdjustmentReason: formValue(form, 'priceAdjustmentReason'),
            paymentStatus: formValue(form, 'paymentStatus'),
            amountPaid: Number(formValue(form, 'amountPaid') || 0),
            sendGuestEmail: checked(form, 'sendGuestEmail'),
            latestNote: formValue(form, 'latestNote'),
            sourceQuoteNumber: formValue(form, 'sourceQuoteNumber')
          };
          const post = (extra = {}) => api('/api/admin/bookings', {
            headers: { 'Idempotency-Key': manualIdempotencyKey },
            body: { ...payload, ...extra }
          });

          let data;
          try {
            data = await post();
          } catch (error) {
            if (error.code !== 'AIRBNB_CONFLICT' || !error.requiresConfirmation) throw error;
            const approved = window.confirm(
              `Varning: Airbnb visar upptagna datum.${blockedNightsText(error)}\n\n` +
              'Bekräfta att du själv har blockerat datumen i Airbnb för denna bokning. ' +
              'Endast Airbnb-konflikten åsidosätts. Interna kalenderlås och andra bokningar påverkas inte.'
            );
            if (!approved) {
              showFormError(form, 'Bokningen skapades inte. Datumen är fortsatt blockerade i Airbnb.');
              setBusy(form, false);
              return;
            }
            const overrideReason = window.prompt('Kort motivering till varför Airbnb-blockeringen åsidosätts:');
            if (!overrideReason || !overrideReason.trim()) {
              showFormError(form, 'En motivering krävs för att åsidosätta Airbnb-blockeringen.');
              setBusy(form, false);
              return;
            }
            data = await post({
              airbnbOverride: true,
              airbnbOverrideConfirmed: true,
              airbnbOverrideReason: overrideReason.trim()
            });
          }
          if (data?.emailWarning) window.alert(data.emailWarning);
          window.location.href = `/admin/bookings/${encodeURIComponent(data.reference)}`;
        }
      } catch (error) {
        showFormError(form, errorText(error));
        setBusy(form, false);
      }
    });
  });

  const quotePreviewTimers = new WeakMap();
  function scheduleQuotePreview(form, delay = 350) {
    if (!form) return;
    clearTimeout(quotePreviewTimers.get(form));
    quotePreviewTimers.set(form, setTimeout(() => {
      quotePreviewTimers.delete(form);
      refreshQuotePreview(form);
    }, delay));
  }

  document.querySelectorAll('[data-quote-add-line]').forEach((button) => {
    button.addEventListener('click', () => {
      const form = button.closest('form');
      const template = document.getElementById('quote-line-template');
      const container = form?.querySelector('[data-quote-lines]');
      if (!form || !template || !container) return;
      const row = template.content.firstElementChild.cloneNode(true);
      row.dataset.lineId = `manual-${Date.now().toString(36)}`;
      container.appendChild(row);
      updateQuoteVatWarnings(form);
      scheduleQuotePreview(form);
    });
  });

  document.addEventListener('click', (event) => {
    const remove = event.target.closest('[data-quote-remove-line]');
    if (!remove) return;
    const row = remove.closest('[data-quote-line]');
    if (row) {
      const form = row.closest('form');
      row.remove();
      scheduleQuotePreview(form);
    }
  });

  function isValidDateKey(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return false;
    const parts = String(value).split('-').map(Number);
    const timestamp = Date.UTC(parts[0], parts[1] - 1, parts[2]);
    const date = new Date(timestamp);
    return date.getUTCFullYear() === parts[0] &&
      date.getUTCMonth() === parts[1] - 1 &&
      date.getUTCDate() === parts[2];
  }

  function nightsBetweenDateKeys(arrival, departure) {
    if (!isValidDateKey(arrival) || !isValidDateKey(departure)) return 0;
    const start = Date.UTC(
      Number(arrival.slice(0, 4)), Number(arrival.slice(5, 7)) - 1, Number(arrival.slice(8, 10))
    );
    const end = Date.UTC(
      Number(departure.slice(0, 4)), Number(departure.slice(5, 7)) - 1, Number(departure.slice(8, 10))
    );
    const nights = Math.round((end - start) / 86400000);
    return Number.isFinite(nights) && nights > 0 ? nights : 0;
  }

  function updateQuoteNights(form) {
    const target = form.querySelector('[data-quote-nights], input[name="nights"]');
    if (!target) return 0;
    const arrival = formValue(form, 'arrival').trim();
    const departure = formValue(form, 'departure').trim();
    const nights = nightsBetweenDateKeys(arrival, departure);
    target.value = nights > 0 ? String(nights) : '';
    return nights;
  }

  function updateQuoteLinenFields(form, changedField) {
    const checkbox = form.querySelector('[data-quote-lakan], input[name="lakan"]');
    const count = form.querySelector('[data-quote-linen-count], input[name="linenCount"]');
    if (!checkbox || !count) return;
    if (changedField === 'checkbox') {
      if (checkbox.checked && count.value.trim() === '') {
        const guests = Math.max(0, Math.trunc(Number(formValue(form, 'guests') || 0)));
        count.value = String(Math.min(28, guests));
      }
    } else if (changedField === 'count') {
      const number = Math.max(0, Math.trunc(Number(count.value || 0)));
      if (number > 0 && !checkbox.checked) checkbox.checked = true;
    }
  }

  function updateQuoteGuestSummary(form) {
    const included = Number(form.dataset.includedGuests || 26);
    const total = Math.max(0, Number(formValue(form, 'guests') || 0));
    const extra = Math.max(0, total - included);
    const price = Math.max(0, Number(formValue(form, 'extraGuestUnitPrice') || 0));
    const discount = Math.min(100, Math.max(0, Number(formValue(form, 'extraGuestDiscountPercent') || 0)));
    const cost = Math.max(0, extra * price * (1 - discount / 100));
    const extraTarget = form.querySelector('[data-quote-extra-guests-display]');
    if (extraTarget) {
      extraTarget.textContent = '';
      const strong = document.createElement('strong');
      strong.textContent = String(extra);
      extraTarget.append(strong);
    }
    const costTarget = form.querySelector('[data-quote-extra-guest-cost]');
    if (costTarget) {
      costTarget.textContent = '';
      const strong = document.createElement('strong');
      strong.textContent = `${cost.toLocaleString('sv-SE', { maximumFractionDigits: 2 })} kr`;
      costTarget.append(strong);
    }
  }

  function updateQuoteVatWarnings(form) {
    form.querySelectorAll('[data-standard-vat-row]').forEach((row) => {
      const id = row.dataset.vatLine;
      const normalRate = Number(row.dataset.normalRate);
      const select = row.querySelector('[data-standard-vat-select]');
      const warning = row.querySelector(`[data-vat-warning="${id}"]`);
      if (!select || !warning) return;
      const selected = select.value;
      const mismatch = selected !== '' && Number(selected) !== normalRate;
      warning.hidden = !mismatch;
      warning.textContent = mismatch
        ? `Avviker från normal momssats för denna tjänst (${normalRate} %). Kontrollera klassificeringen.`
        : '';
    });
  }

  function updateQuoteWarnings(form, data) {
    const target = form.querySelector('[data-quote-price-preview-result]');
    if (target && data) {
      if (typeof data.overviewHtml === 'string' && data.overviewHtml) {
        target.innerHTML = data.overviewHtml;
      } else {
        target.textContent = '';
        const summary = document.createElement('strong');
        summary.textContent = `Totalt inkl. moms: ${Number(data.totalGross || 0).toLocaleString('sv-SE')} kr`;
        const details = document.createElement('span');
        details.textContent = ` Exkl. moms ${Number(data.totalNet || 0).toLocaleString('sv-SE')} kr · Moms ${Number(data.totalVat || 0).toLocaleString('sv-SE')} kr`;
        target.append(summary, details);
        if (data.preliminary) {
          const preliminary = document.createElement('div');
          preliminary.textContent = 'Preliminär beräkning – datum är inte fastställda.';
          target.append(preliminary);
        }
        if (Array.isArray(data.vatMissing) && data.vatMissing.length) {
          const warning = document.createElement('div');
          warning.textContent = 'Momssats saknas på en eller flera rader. Offerten kan inte skickas förrän momssatserna är valda.';
          target.append(warning);
        }
      }
    }
    const guestTarget = form.querySelector('[data-quote-extra-guests-display]');
    if (guestTarget && data && data.extraGuests !== undefined) {
      guestTarget.textContent = '';
      const strong = document.createElement('strong');
      strong.textContent = String(data.extraGuests);
      guestTarget.append(strong);
    }
    const vatWarningBox = form.querySelector('[data-quote-vat-warnings]');
    if (vatWarningBox) {
      const warnings = Array.isArray(data?.vatWarnings) ? data.vatWarnings : [];
      vatWarningBox.textContent = '';
      vatWarningBox.hidden = warnings.length === 0;
      warnings.forEach((warning) => {
        const p = document.createElement('p');
        p.textContent = `${warning.label}: vald momssats ${warning.selectedRate} % avviker från normal ${warning.normalRate} %. Kontrollera klassificeringen.`;
        vatWarningBox.append(p);
      });
    }
    const capacityBox = form.querySelector('[data-quote-capacity-warning]');
    if (capacityBox) {
      const warnings = Array.isArray(data?.capacityWarnings) ? data.capacityWarnings : [];
      capacityBox.textContent = warnings.join(' ');
      capacityBox.hidden = warnings.length === 0;
    }
    const extraPriceBox = form.querySelector('[data-quote-extra-price-warning]');
    if (extraPriceBox) {
      extraPriceBox.textContent = data?.extraGuestPriceWarning || '';
      extraPriceBox.hidden = !data?.extraGuestPriceWarning;
    }
  }

  const quotePreviewSequences = new WeakMap();
  async function refreshQuotePreview(form, button) {
    if (!form) return null;
    const sequence = (quotePreviewSequences.get(form) || 0) + 1;
    quotePreviewSequences.set(form, sequence);
    const arrival = formValue(form, 'arrival').trim();
    const departure = formValue(form, 'departure').trim();
    if (isValidDateKey(arrival) && isValidDateKey(departure) && departure <= arrival) {
      showFormError(form, 'Avresedatum måste vara efter ankomstdatum.');
      return null;
    }
    if (isValidDateKey(arrival) && isValidDateKey(departure)) clearFormError(form);
    if (button) button.disabled = true;
    try {
      const data = await api('/api/admin/quotes/price-preview', { body: quotePayloadFromForm(form) });
      if (quotePreviewSequences.get(form) !== sequence) return null;
      clearFormError(form);
      updateQuoteWarnings(form, data);
      return data;
    } catch (error) {
      if (quotePreviewSequences.get(form) !== sequence) return null;
      showFormError(form, errorText(error));
      return null;
    } finally {
      if (button) button.disabled = false;
    }
  }

  document.querySelectorAll('[data-quote-price-preview]').forEach((button) => {
    button.addEventListener('click', async () => {
      const form = button.closest('form');
      if (!form) return;
      await refreshQuotePreview(form, button);
    });
  });

  document.querySelectorAll('form[data-admin-form="quote"]').forEach((form) => {
    updateQuoteNights(form);
    updateQuoteGuestSummary(form);
    updateQuoteLinenFields(form, 'init');
    updateQuoteVatWarnings(form);
    const isGuestField = (target) => target.matches('[data-quote-guests], [data-quote-extra-guest-price], [data-quote-extra-guest-discount], input[name="guests"], input[name="extraGuestUnitPrice"], input[name="extraGuestDiscountPercent"]');
    const isDateField = (target) => target.matches('input[name="arrival"], input[name="departure"]');
    const isLakanField = (target) => target.matches('input[name="lakan"], input[name="linenCount"]');
    form.addEventListener('input', (event) => {
      const target = event.target;
      if (isDateField(target)) {
        clearFormError(form);
        updateQuoteNights(form);
      }
      if (isGuestField(target)) updateQuoteGuestSummary(form);
      if (isLakanField(target)) updateQuoteLinenFields(form, target.name === 'lakan' ? 'checkbox' : 'count');
      if (target.matches('select[data-standard-vat-select], input[data-standard-vat-included]')) updateQuoteVatWarnings(form);
      scheduleQuotePreview(form);
    });
    form.addEventListener('change', (event) => {
      const target = event.target;
      if (isDateField(target)) {
        clearFormError(form);
        updateQuoteNights(form);
      }
      if (isGuestField(target)) updateQuoteGuestSummary(form);
      if (isLakanField(target)) updateQuoteLinenFields(form, target.name === 'lakan' ? 'checkbox' : 'count');
      if (target.matches('select[data-standard-vat-select], input[data-standard-vat-included]')) updateQuoteVatWarnings(form);
      scheduleQuotePreview(form);
    });
  });

  const manualForm = document.querySelector('form[data-admin-form="manual-booking"]');
  if (manualForm) {
    const updateMode = () => {
      const modeElement = manualForm.querySelector('input[name="mode"]:checked');
      const isBlock = (modeElement ? modeElement.value : 'booking') === 'block';
      manualForm.querySelectorAll('[data-booking-only]').forEach((element) => {
        element.hidden = isBlock;
      });
    };
    manualForm.querySelectorAll('input[name="mode"]').forEach((input) => {
      input.addEventListener('change', updateMode);
    });
    updateMode();
  }
})();

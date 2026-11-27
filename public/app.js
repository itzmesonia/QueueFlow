const state = {
  venues: [],
  tokens: [],
  logs: [],
  settings: null,
  selectedCategory: 'all',
  selectedVenueId: null,
  selectedStaffVenueId: null,
  activeTokenCode: null,
  savedTokenCodes: JSON.parse(localStorage.getItem('queueflow_saved_tokens') || '[]')
};

const CATEGORY_LABELS = {
  clinic: 'Clinic',
  service_center: 'Service Center',
  public_office: 'Public Office'
};

// Elements
const els = {
  navTabs: document.querySelectorAll('.nav-tab'),
  views: document.querySelectorAll('.view'),
  sseIndicator: document.getElementById('sse-indicator'),
  sseLabel: document.getElementById('sse-label'),
  notifBadge: document.getElementById('notif-badge'),

  categoryFilters: document.getElementById('category-filters'),
  venueCards: document.getElementById('venue-cards'),
  serviceSelect: document.getElementById('service-select'),
  selectedServicePreview: document.getElementById('selected-service-preview'),
  generateForm: document.getElementById('generate-token-form'),
  lookupForm: document.getElementById('lookup-form'),
  lookupInput: document.getElementById('lookup-input'),
  tokenPassContainer: document.getElementById('token-pass-container'),
  tokenActionsBar: document.getElementById('token-actions-bar'),
  savedTokensList: document.getElementById('saved-tokens-list'),

  staffVenueSelect: document.getElementById('staff-venue-select'),
  staffServiceFilter: document.getElementById('staff-service-filter'),
  staffCounterLabel: document.getElementById('staff-counter-label'),
  activeCountersVal: document.getElementById('active-counters-val'),
  decCounters: document.getElementById('dec-counters'),
  incCounters: document.getElementById('inc-counters'),
  callNextBtn: document.getElementById('call-next-btn'),
  staffServingList: document.getElementById('staff-serving-list'),
  staffWaitingList: document.getElementById('staff-waiting-list'),
  staffWaitingCount: document.getElementById('staff-waiting-count'),
  openAddVenueBtn: document.getElementById('open-add-venue-btn'),

  n8nSettingsForm: document.getElementById('n8n-settings-form'),
  n8nUrl: document.getElementById('n8n-url'),
  n8nThreshold: document.getElementById('n8n-threshold'),
  n8nSecret: document.getElementById('n8n-secret'),
  n8nEnabled: document.getElementById('n8n-enabled'),
  testEmailInput: document.getElementById('test-email-input'),
  testN8nBtn: document.getElementById('test-n8n-btn'),
  notificationLogsList: document.getElementById('notification-logs-list'),

  previewModal: document.getElementById('preview-modal'),
  modalSubtitle: document.getElementById('modal-subtitle'),
  emailPreviewFrame: document.getElementById('email-preview-frame'),
  payloadPreviewCode: document.getElementById('payload-preview-code'),

  venueModal: document.getElementById('venue-modal'),
  addVenueForm: document.getElementById('add-venue-form'),
  toastContainer: document.getElementById('toast-container')
};

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function showToast(message, isError = false) {
  const node = document.createElement('div');
  node.className = `toast${isError ? ' error' : ''}`;
  node.textContent = message;
  els.toastContainer.appendChild(node);
  setTimeout(() => node.remove(), 3800);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function saveTokenCodeLocally(code) {
  const normalized = code.toUpperCase();
  state.savedTokenCodes = [normalized, ...state.savedTokenCodes.filter((c) => c !== normalized)].slice(0, 8);
  localStorage.setItem('queueflow_saved_tokens', JSON.stringify(state.savedTokenCodes));
}

// Navigation
els.navTabs.forEach((btn) => {
  btn.addEventListener('click', () => {
    const viewName = btn.dataset.view;
    els.navTabs.forEach((b) => b.classList.toggle('active', b === btn));
    els.views.forEach((v) => v.classList.toggle('active', v.id === `view-${viewName}`));
  });
});

// Category filter pills
els.categoryFilters.addEventListener('click', (e) => {
  const pill = e.target.closest('.filter-pill');
  if (!pill) return;
  state.selectedCategory = pill.dataset.cat;
  document.querySelectorAll('.filter-pill').forEach((p) => p.classList.toggle('active', p === pill));
  renderVenueCards();
});

async function refreshAll() {
  const [venuesRes, tokensRes, logsRes, settingsRes] = await Promise.all([
    api('/api/venues'),
    api('/api/tokens'),
    api('/api/notifications?limit=40'),
    api('/api/settings')
  ]);

  state.venues = venuesRes.venues || [];
  state.tokens = tokensRes.tokens || [];
  state.logs = logsRes.logs || [];
  state.settings = settingsRes.settings;

  if (!state.selectedVenueId && state.venues.length) {
    state.selectedVenueId = state.venues[0].id;
  }
  if (!state.selectedStaffVenueId && state.venues.length) {
    state.selectedStaffVenueId = state.venues[0].id;
  }

  // Pick initial active token from URL ?token=..., saved wallet, or first waiting/called token
  const urlToken = new URLSearchParams(window.location.search).get('token');
  if (urlToken && !state.activeTokenCode) {
    state.activeTokenCode = urlToken.toUpperCase();
  } else if (!state.activeTokenCode) {
    const preferred = state.tokens.find((t) => state.savedTokenCodes.includes(t.token_code))
      || state.tokens.find((t) => ['called', 'waiting', 'serving'].includes(t.status));
    if (preferred) state.activeTokenCode = preferred.token_code;
  }

  renderAll();
}

function renderAll() {
  renderVenueCards();
  renderServiceDropdown();
  renderActiveTokenPass();
  renderSavedTokens();
  renderStaffConsole();
  renderAutomationTab();
}

function renderVenueCards() {
  const filtered = state.venues.filter((v) =>
    state.selectedCategory === 'all' ? true : v.category === state.selectedCategory
  );

  if (filtered.length && !filtered.some((v) => v.id === state.selectedVenueId)) {
    state.selectedVenueId = filtered[0].id;
  }

  els.venueCards.innerHTML = filtered
    .map((v) => {
      const selected = v.id === state.selectedVenueId ? 'selected' : '';
      const minWait = v.services.length
        ? Math.min(...v.services.map((s) => s.estimatedWaitMinutes))
        : 0;
      return `
        <button type="button" class="venue-card ${selected}" data-venue-id="${escapeHtml(v.id)}">
          <span class="venue-cat cat-${escapeHtml(v.category)}">${CATEGORY_LABELS[v.category] || v.category}</span>
          <div class="venue-title">${escapeHtml(v.name)}</div>
          <div class="venue-addr">${escapeHtml(v.address)}</div>
          <div class="venue-meta">
            <span>${v.stats.totalWaiting} waiting</span>
            <span>From ~${minWait} min</span>
          </div>
        </button>
      `;
    })
    .join('');

  els.venueCards.querySelectorAll('.venue-card').forEach((card) => {
    card.addEventListener('click', () => {
      state.selectedVenueId = card.dataset.venueId;
      renderVenueCards();
      renderServiceDropdown();
    });
  });
}

function renderServiceDropdown() {
  const venue = state.venues.find((v) => v.id === state.selectedVenueId);
  if (!venue) {
    els.serviceSelect.innerHTML = '';
    els.selectedServicePreview.textContent = '';
    return;
  }
  const previous = els.serviceSelect.value;
  els.serviceSelect.innerHTML = venue.services
    .map(
      (s) =>
        `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)} (${s.waitingCount} in line &bull; ~${s.estimatedWaitMinutes}m wait)</option>`
    )
    .join('');

  if (venue.services.some((s) => s.id === previous)) {
    els.serviceSelect.value = previous;
  }
  updateServiceHint();
}

function updateServiceHint() {
  const venue = state.venues.find((v) => v.id === state.selectedVenueId);
  const srv = venue?.services.find((s) => s.id === els.serviceSelect.value);
  if (!srv) {
    els.selectedServicePreview.textContent = '';
    return;
  }
  els.selectedServicePreview.innerHTML = `<strong>${srv.waitingCount}</strong> ahead &bull; <strong>${venue.active_counters}</strong> counter(s) open &bull; Est. wait <strong>~${srv.estimatedWaitMinutes} min</strong>`;
}

els.serviceSelect.addEventListener('change', updateServiceHint);

// Generate digital token
els.generateForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const venueId = state.selectedVenueId;
  const serviceId = els.serviceSelect.value;
  const customerName = document.getElementById('customer-name').value;
  const customerEmail = document.getElementById('customer-email').value;
  const customerPhone = document.getElementById('customer-phone').value;
  const notes = document.getElementById('customer-notes').value;
  const priority = document.getElementById('priority-select').value;

  const btn = document.getElementById('generate-btn');
  btn.disabled = true;
  btn.textContent = 'Issuing Token...';

  try {
    const { token } = await api('/api/tokens', {
      method: 'POST',
      body: JSON.stringify({ venueId, serviceId, customerName, customerEmail, customerPhone, notes, priority })
    });
    state.activeTokenCode = token.token_code;
    saveTokenCodeLocally(token.token_code);
    els.generateForm.reset();
    showToast(`Digital token ${token.token_code} issued! Email alert triggered via n8n.`);
    await refreshAll();
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Generate Digital Token';
  }
});

// Lookup token
els.lookupForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const code = els.lookupInput.value.trim().toUpperCase();
  if (!code) return;
  try {
    const { token } = await api(`/api/tokens/${encodeURIComponent(code)}`);
    state.activeTokenCode = token.token_code;
    saveTokenCodeLocally(token.token_code);
    els.lookupInput.value = '';
    renderActiveTokenPass();
    renderSavedTokens();
    showToast(`Tracking token ${token.token_code}`);
  } catch (err) {
    showToast(err.message, true);
  }
});

function renderActiveTokenPass() {
  const token = state.tokens.find((t) => t.token_code === state.activeTokenCode);
  if (!token) {
    els.tokenActionsBar.innerHTML = '';
    els.tokenPassContainer.innerHTML = `<div class="empty-state"><p>No token selected. Generate a token or pick an active token below to track its live queue position and ETA.</p></div>`;
    return;
  }

  const threshold = state.settings?.approachingThreshold || 2;
  const pos = token.queue.position;
  const wait = token.queue.estimatedWaitMinutes;
  const servingList = token.queue.currentlyServingCodes?.map((c) => c.token_code).join(', ') || 'None';

  let progressPct = 100;
  if (token.status === 'waiting') {
    progressPct = Math.max(12, Math.min(92, Math.round((1 / Math.max(1, pos)) * 90)));
  } else if (token.status === 'cancelled' || token.status === 'skipped') {
    progressPct = 0;
  }

  let bannerHtml = '';
  if (token.status === 'called') {
    bannerHtml = `<div class="alert-banner alert-called">Your turn is NOW! Please proceed to <strong>${escapeHtml(token.counter_label || 'the counter')}</strong>.</div>`;
  } else if (token.status === 'waiting' && pos > 0 && pos <= threshold) {
    bannerHtml = `<div class="alert-banner alert-approaching">Turn approaching (#${pos} in queue) — n8n email notification dispatched!</div>`;
  }

  els.tokenActionsBar.innerHTML = `
    <button type="button" class="btn btn-secondary btn-sm" id="copy-token-link-btn">Copy Track Link</button>
    ${['waiting', 'called'].includes(token.status) ? '<button type="button" class="btn btn-danger btn-sm" id="cancel-active-token-btn">Cancel Token</button>' : ''}
  `;

  els.tokenPassContainer.innerHTML = `
    <div class="token-pass">
      <div class="pass-top">
        <div>
          <div class="small" style="opacity:0.78;">${escapeHtml(token.venue?.name || '')}</div>
          <div class="pass-code">${escapeHtml(token.token_code)}</div>
        </div>
        <span class="status-pill status-${escapeHtml(token.status)}">${escapeHtml(token.status)}</span>
      </div>
      <div class="pass-body">
        <div class="pass-metrics">
          <div class="metric-box">
            <div class="metric-label">Queue Position</div>
            <div class="metric-value">${token.status === 'waiting' ? `#${pos}` : token.status === 'called' ? 'NOW' : '—'}</div>
          </div>
          <div class="metric-box">
            <div class="metric-label">Est. Wait Time</div>
            <div class="metric-value">${token.status === 'waiting' ? `~${wait}m` : token.status === 'called' ? '0m' : '—'}</div>
          </div>
          <div class="metric-box">
            <div class="metric-label">People Ahead</div>
            <div class="metric-value">${token.status === 'waiting' ? token.queue.peopleAhead : 0}</div>
          </div>
        </div>

        <div class="progress-track" title="Queue progress">
          <div class="progress-fill" style="width:${progressPct}%"></div>
        </div>

        <div class="pass-details">
          <div class="detail-list">
            <div><strong>Visitor:</strong> ${escapeHtml(token.customer_name)} ${token.priority === 'priority' ? '<span class="priority-tag">PRIORITY</span>' : ''}</div>
            <div><strong>Service:</strong> ${escapeHtml(token.service?.name || '')} (~${token.queue.effectiveAvgMinutes} min avg)</div>
            <div><strong>Email Alerts:</strong> ${escapeHtml(token.customer_email)}</div>
            <div><strong>Now Serving at Venue:</strong> ${escapeHtml(servingList)}</div>
            ${token.counter_label ? `<div><strong>Assigned Counter:</strong> ${escapeHtml(token.counter_label)}</div>` : ''}
          </div>
          <div class="qr-box">
            ${buildPseudoQrSvg(token.token_code)}
            <div class="small muted">Check-in Pass</div>
          </div>
        </div>
        ${bannerHtml}
      </div>
    </div>
  `;

  document.getElementById('copy-token-link-btn')?.addEventListener('click', async () => {
    const shareUrl = `${window.location.origin}/?token=${encodeURIComponent(token.token_code)}`;
    await navigator.clipboard?.writeText(shareUrl).catch(() => {});
    showToast(`Copied tracking link for ${token.token_code}`);
  });

  document.getElementById('cancel-active-token-btn')?.addEventListener('click', async () => {
    try {
      await api(`/api/tokens/${encodeURIComponent(token.token_code)}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'cancelled' })
      });
      showToast(`Token ${token.token_code} cancelled.`);
      await refreshAll();
    } catch (err) {
      showToast(err.message, true);
    }
  });
}

function renderSavedTokens() {
  const activeList = state.tokens.filter((t) => ['waiting', 'called', 'serving'].includes(t.status)).slice(0, 6);
  if (!activeList.length) {
    els.savedTokensList.innerHTML = '<p class="muted small">No active tokens at the moment.</p>';
    return;
  }

  els.savedTokensList.innerHTML = activeList
    .map(
      (t) => `
      <div class="mini-token-row" data-code="${escapeHtml(t.token_code)}">
        <div>
          <strong>${escapeHtml(t.token_code)}</strong> &bull; ${escapeHtml(t.customer_name)}
          <div class="small muted">${escapeHtml(t.venue?.name || '')} &mdash; ${escapeHtml(t.service?.name || '')}</div>
        </div>
        <div style="text-align:right;">
          <span class="status-pill status-${escapeHtml(t.status)}">${escapeHtml(t.status)}</span>
          <div class="small muted">${t.status === 'waiting' ? `#${t.queue.position} (~${t.queue.estimatedWaitMinutes}m)` : escapeHtml(t.counter_label || '')}</div>
        </div>
      </div>
    `
    )
    .join('');

  els.savedTokensList.querySelectorAll('.mini-token-row').forEach((row) => {
    row.addEventListener('click', () => {
      state.activeTokenCode = row.dataset.code;
      renderActiveTokenPass();
    });
  });
}

// Staff Counter Console
function renderStaffConsole() {
  const currentStaffVenueId = state.selectedStaffVenueId;
  els.staffVenueSelect.innerHTML = state.venues
    .map((v) => `<option value="${escapeHtml(v.id)}">${escapeHtml(v.name)} (${v.stats.totalWaiting} waiting)</option>`)
    .join('');

  if (currentStaffVenueId) {
    els.staffVenueSelect.value = currentStaffVenueId;
  }

  const venue = state.venues.find((v) => v.id === els.staffVenueSelect.value);
  if (!venue) return;

  els.activeCountersVal.textContent = venue.active_counters;

  const prevServiceFilter = els.staffServiceFilter.value;
  els.staffServiceFilter.innerHTML = `<option value="">All Services</option>` +
    venue.services.map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)} (${s.waitingCount})</option>`).join('');
  if (venue.services.some((s) => s.id === prevServiceFilter)) {
    els.staffServiceFilter.value = prevServiceFilter;
  }

  const serviceFilter = els.staffServiceFilter.value;
  const venueTokens = state.tokens.filter(
    (t) => t.venue_id === venue.id && (!serviceFilter || t.service_id === serviceFilter)
  );

  const activeServing = venueTokens.filter((t) => ['called', 'serving'].includes(t.status));
  const waiting = venueTokens.filter((t) => t.status === 'waiting');

  els.staffWaitingCount.textContent = waiting.length;
  els.callNextBtn.disabled = waiting.length === 0;

  if (!activeServing.length) {
    els.staffServingList.innerHTML = `<div class="empty-state">No tokens currently at counters. Click <strong>Call Next Token</strong> to bring in the next visitor.</div>`;
  } else {
    els.staffServingList.innerHTML = activeServing
      .map(
        (t) => `
        <div class="serving-card">
          <div>
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px;">
              <strong style="font-size:18px;">${escapeHtml(t.token_code)}</strong>
              <span class="status-pill status-${escapeHtml(t.status)}">${escapeHtml(t.status)}</span>
              <span class="small muted">${escapeHtml(t.counter_label || 'Counter 1')}</span>
            </div>
            <div><strong>${escapeHtml(t.customer_name)}</strong> &bull; ${escapeHtml(t.service?.name || '')}</div>
            <div class="small muted">${escapeHtml(t.customer_email)}</div>
          </div>
          <div class="btn-group">
            ${t.status === 'called' ? `<button class="btn btn-primary btn-sm" data-staff-action="serving" data-code="${escapeHtml(t.token_code)}">Start Serving</button>` : ''}
            <button class="btn btn-success btn-sm" data-staff-action="completed" data-code="${escapeHtml(t.token_code)}">Complete</button>
            <button class="btn btn-danger btn-sm" data-staff-action="skipped" data-code="${escapeHtml(t.token_code)}">Skip</button>
          </div>
        </div>
      `
      )
      .join('');
  }

  if (!waiting.length) {
    els.staffWaitingList.innerHTML = `<div class="empty-state">Queue is clear! No visitors currently waiting.</div>`;
  } else {
    els.staffWaitingList.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>Pos</th>
            <th>Token</th>
            <th>Visitor</th>
            <th>Service</th>
            <th>Est. Wait</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          ${waiting
            .map(
              (t) => `
              <tr>
                <td><strong>#${t.queue.position}</strong></td>
                <td><strong>${escapeHtml(t.token_code)}</strong>${t.priority === 'priority' ? '<span class="priority-tag">PRIORITY</span>' : ''}</td>
                <td>
                  <div>${escapeHtml(t.customer_name)}</div>
                  <div class="small muted">${escapeHtml(t.customer_email)}</div>
                </td>
                <td>${escapeHtml(t.service?.name || '')}</td>
                <td>~${t.queue.estimatedWaitMinutes}m</td>
                <td>
                  <div class="btn-group">
                    <button class="btn btn-primary btn-sm" data-staff-action="called" data-code="${escapeHtml(t.token_code)}">Call</button>
                    <button class="btn btn-secondary btn-sm" data-staff-action="cancelled" data-code="${escapeHtml(t.token_code)}">Cancel</button>
                  </div>
                </td>
              </tr>
            `
            )
            .join('')}
        </tbody>
      </table>
    `;
  }

  document.querySelectorAll('[data-staff-action]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const code = btn.dataset.code;
      const status = btn.dataset.staffAction;
      try {
        await api(`/api/tokens/${encodeURIComponent(code)}/status`, {
          method: 'PATCH',
          body: JSON.stringify({ status, counterLabel: els.staffCounterLabel.value || 'Counter 1' })
        });
        showToast(`Token ${code} updated to ${status}. n8n notification sent.`);
        await refreshAll();
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });
}

els.staffVenueSelect.addEventListener('change', () => {
  state.selectedStaffVenueId = els.staffVenueSelect.value;
  renderStaffConsole();
});

els.staffServiceFilter.addEventListener('change', renderStaffConsole);

els.callNextBtn.addEventListener('click', async () => {
  try {
    const { token } = await api('/api/staff/call-next', {
      method: 'POST',
      body: JSON.stringify({
        venueId: els.staffVenueSelect.value,
        serviceId: els.staffServiceFilter.value || null,
        counterLabel: els.staffCounterLabel.value || 'Counter 1'
      })
    });
    showToast(`Called ${token.token_code} to ${token.counter_label}. Email sent via n8n.`);
    await refreshAll();
  } catch (err) {
    showToast(err.message, true);
  }
});

async function adjustCounters(delta) {
  const venue = state.venues.find((v) => v.id === els.staffVenueSelect.value);
  if (!venue) return;
  const nextCount = Math.min(20, Math.max(1, venue.active_counters + delta));
  try {
    await api(`/api/venues/${encodeURIComponent(venue.id)}/counters`, {
      method: 'PATCH',
      body: JSON.stringify({ activeCounters: nextCount })
    });
    await refreshAll();
  } catch (err) {
    showToast(err.message, true);
  }
}

els.decCounters.addEventListener('click', () => adjustCounters(-1));
els.incCounters.addEventListener('click', () => adjustCounters(1));

// Add Venue Modal
els.openAddVenueBtn.addEventListener('click', () => els.venueModal.classList.remove('hidden'));
document.querySelectorAll('[data-close-venue-modal]').forEach((el) =>
  el.addEventListener('click', () => els.venueModal.classList.add('hidden'))
);

els.addVenueForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const { venue } = await api('/api/venues', {
      method: 'POST',
      body: JSON.stringify({
        name: document.getElementById('new-venue-name').value,
        category: document.getElementById('new-venue-category').value,
        activeCounters: Number(document.getElementById('new-venue-counters').value),
        address: document.getElementById('new-venue-address').value,
        serviceName: document.getElementById('new-service-name').value,
        servicePrefix: document.getElementById('new-service-prefix').value,
        avgMinutes: Number(document.getElementById('new-service-avg').value)
      })
    });
    els.venueModal.classList.add('hidden');
    els.addVenueForm.reset();
    state.selectedVenueId = venue.id;
    state.selectedStaffVenueId = venue.id;
    showToast(`Added location: ${venue.name}`);
    await refreshAll();
  } catch (err) {
    showToast(err.message, true);
  }
});

// n8n Automation Tab
function renderAutomationTab() {
  els.notifBadge.textContent = state.logs.length;

  if (state.settings && document.activeElement !== els.n8nUrl) {
    els.n8nUrl.value = state.settings.n8nWebhookUrl;
    els.n8nThreshold.value = state.settings.approachingThreshold;
    els.n8nSecret.value = state.settings.n8nWebhookSecret;
    els.n8nEnabled.checked = state.settings.autoTriggerEnabled;
  }

  if (!state.logs.length) {
    els.notificationLogsList.innerHTML = `<div class="empty-state">No notification events yet. Generate or advance a token to inspect n8n emails.</div>`;
    return;
  }

  els.notificationLogsList.innerHTML = state.logs
    .map(
      (log) => `
      <div class="log-item">
        <div>
          <div style="display:flex;align-items:center;gap:8px;margin-bottom:3px;flex-wrap:wrap;">
            <strong>${escapeHtml(log.token_code)}</strong>
            <span class="status-pill delivery-${escapeHtml(log.delivery_status)}">${escapeHtml(log.delivery_status)}</span>
            <span class="small muted">${escapeHtml(log.event_type)}</span>
          </div>
          <div class="small"><strong>To:</strong> ${escapeHtml(log.recipient_email)}</div>
          <div class="small muted">${escapeHtml(log.subject)}</div>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" data-preview-log="${escapeHtml(log.id)}">Preview Email</button>
      </div>
    `
    )
    .join('');

  els.notificationLogsList.querySelectorAll('[data-preview-log]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const log = state.logs.find((l) => l.id === btn.dataset.previewLog);
      if (log) openPreviewModal(log);
    });
  });
}

els.n8nSettingsForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({
        n8nWebhookUrl: els.n8nUrl.value,
        approachingThreshold: Number(els.n8nThreshold.value),
        n8nWebhookSecret: els.n8nSecret.value,
        autoTriggerEnabled: els.n8nEnabled.checked
      })
    });
    showToast('n8n automation settings saved.');
    await refreshAll();
  } catch (err) {
    showToast(err.message, true);
  }
});

els.testN8nBtn.addEventListener('click', async () => {
  try {
    const { log } = await api('/api/notifications/test', {
      method: 'POST',
      body: JSON.stringify({ email: els.testEmailInput.value })
    });
    showToast(`Test event dispatched (${log.delivery_status}).`);
    await refreshAll();
    openPreviewModal(log);
  } catch (err) {
    showToast(err.message, true);
  }
});

// Preview Modal
function openPreviewModal(log) {
  els.modalSubtitle.textContent = `${log.event_type} • To: ${log.recipient_email} • Status: ${log.delivery_status} ${log.response_body ? `(${log.response_body})` : ''}`;
  els.emailPreviewFrame.srcdoc = log.email_html;
  els.payloadPreviewCode.textContent = log.payload_json;
  els.previewModal.classList.remove('hidden');
}

document.querySelectorAll('[data-close-modal]').forEach((el) =>
  el.addEventListener('click', () => els.previewModal.classList.add('hidden'))
);

document.querySelectorAll('[data-modal-tab]').forEach((tab) => {
  tab.addEventListener('click', () => {
    const target = tab.dataset.modalTab;
    document.querySelectorAll('[data-modal-tab]').forEach((t) => t.classList.toggle('active', t === tab));
    document.getElementById('modal-tab-email').classList.toggle('hidden', target !== 'email');
    document.getElementById('modal-tab-payload').classList.toggle('hidden', target !== 'payload');
  });
});

// Deterministic visual QR-style SVG badge for token verification
function buildPseudoQrSvg(seedText) {
  const size = 9;
  let hash = 2166136261;
  for (let i = 0; i < seedText.length; i++) {
    hash ^= seedText.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const cells = [];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const isCorner = (r < 3 && c < 3) || (r < 3 && c >= size - 3) || (r >= size - 3 && c < 3);
      const bit = ((hash >>> ((r * size + c) % 24)) & 1) === 1;
      if (isCorner || bit) {
        cells.push(`<rect x="${c * 8 + 4}" y="${r * 8 + 4}" width="7" height="7" rx="1.2" fill="#0f172a"/>`);
      }
    }
  }
  return `<svg width="80" height="80" viewBox="0 0 80 80" xmlns="http://www.w3.org/2000/svg">${cells.join('')}</svg>`;
}

// SSE Live Stream
function connectStream() {
  const es = new EventSource('/api/stream');
  es.onopen = () => {
    els.sseIndicator.classList.add('connected');
    els.sseLabel.textContent = 'Live Sync Active';
  };
  es.onmessage = (evt) => {
    try {
      const msg = JSON.parse(evt.data);
      if (msg.type && msg.type !== 'connected') {
        refreshAll().catch(() => {});
      }
    } catch {
      // ignore
    }
  };
  es.onerror = () => {
    els.sseIndicator.classList.remove('connected');
    els.sseLabel.textContent = 'Reconnecting...';
  };
}

refreshAll()
  .then(connectStream)
  .catch((err) => showToast(err.message, true));

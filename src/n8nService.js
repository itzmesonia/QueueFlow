import crypto from 'node:crypto';

/**
 * Builds email subject/HTML/text for queue events and dispatches JSON webhooks to n8n.
 * Logs every attempt in SQLite so the UI shows live delivery status and email previews.
 */
export function buildEmailContent({ eventType, token, venue, service, queue }) {
  const code = token.token_code;
  const venueName = venue?.name || 'Service Venue';
  const serviceName = service?.name || 'Queue Service';
  const counterText = token.counter_label ? ` at <strong>${escapeHtml(token.counter_label)}</strong>` : '';
  const pos = queue?.position ?? 0;
  const wait = queue?.estimatedWaitMinutes ?? 0;

  let subject = `[QueueFlow] Token ${code} update — ${venueName}`;
  let headline = `Update for Token ${code}`;
  let badgeColor = '#4f46e5';
  let statusBadge = token.status.toUpperCase();
  let message = `Your token status is now ${token.status}.`;

  if (eventType === 'token.created') {
    subject = `[QueueFlow] Digital Token ${code} Confirmed (${venueName})`;
    headline = `You're in the virtual queue!`;
    badgeColor = '#0284c7';
    statusBadge = 'CONFIRMED';
    message = `Your digital token <strong>${escapeHtml(code)}</strong> for <strong>${escapeHtml(serviceName)}</strong> is active. Current queue position: <strong>#${pos}</strong> (est. wait ~<strong>${wait} min</strong>).`;
  } else if (eventType === 'token.turn_approaching') {
    subject = `[QueueFlow] Turn Approaching: Token ${code} (#${pos} in line)`;
    headline = `Get ready — your turn is approaching!`;
    badgeColor = '#d97706';
    statusBadge = 'APPROACHING';
    message = `Token <strong>${escapeHtml(code)}</strong> is now <strong>#${pos}</strong> in queue at <strong>${escapeHtml(venueName)}</strong>. Estimated wait is about <strong>${wait} minute(s)</strong>. Please head toward the waiting area.`;
  } else if (eventType === 'token.status_changed') {
    switch (token.status) {
      case 'called':
        subject = `[QueueFlow] IT'S YOUR TURN! Proceed for Token ${code}`;
        headline = `Please proceed to your counter now`;
        badgeColor = '#059669';
        statusBadge = 'CALLED NOW';
        message = `Token <strong>${escapeHtml(code)}</strong> has been called${counterText}. Please check in within 3 minutes.`;
        break;
      case 'serving':
        subject = `[QueueFlow] Now Serving Token ${code} (${venueName})`;
        headline = `Service in progress`;
        badgeColor = '#4f46e5';
        statusBadge = 'SERVING';
        message = `You are now being served for <strong>${escapeHtml(serviceName)}</strong>${counterText}.`;
        break;
      case 'completed':
        subject = `[QueueFlow] Visit Completed — Token ${code}`;
        headline = `Thank you for visiting ${escapeHtml(venueName)}`;
        badgeColor = '#16a34a';
        statusBadge = 'COMPLETED';
        message = `Your visit for token <strong>${escapeHtml(code)}</strong> (${escapeHtml(serviceName)}) is marked complete.`;
        break;
      case 'skipped':
        subject = `[QueueFlow] Missed Call — Token ${code} Marked Skipped`;
        headline = `You missed your counter call`;
        badgeColor = '#dc2626';
        statusBadge = 'SKIPPED';
        message = `Token <strong>${escapeHtml(code)}</strong> was skipped because no one arrived at the counter. Please contact the reception desk or generate a new token.`;
        break;
      case 'cancelled':
        subject = `[QueueFlow] Token ${code} Cancelled`;
        headline = `Token cancelled`;
        badgeColor = '#64748b';
        statusBadge = 'CANCELLED';
        message = `Your digital token <strong>${escapeHtml(code)}</strong> at <strong>${escapeHtml(venueName)}</strong> has been cancelled.`;
        break;
      default:
        break;
    }
  } else if (eventType === 'n8n.test') {
    subject = `[QueueFlow] n8n Automation Test Notification`;
    headline = `n8n Webhook Integration Verified`;
    badgeColor = '#059669';
    statusBadge = 'TEST PING';
    message = `This is a live test event dispatched from QueueFlow to verify your n8n email automation pipeline.`;
  }

  const emailHtml = `
<!DOCTYPE html>
<html>
<body style="margin:0;padding:24px;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:16px;border:1px solid #e2e8f0;overflow:hidden;">
    <div style="padding:20px 24px;background:#0f172a;color:#ffffff;display:flex;justify-content:space-between;align-items:center;">
      <strong style="font-size:16px;letter-spacing:0.3px;">QueueFlow</strong>
      <span style="display:inline-block;padding:4px 10px;border-radius:999px;background:${badgeColor};font-size:11px;font-weight:700;letter-spacing:0.6px;">${statusBadge}</span>
    </div>
    <div style="padding:24px;">
      <h2 style="margin:0 0 8px;font-size:20px;color:#0f172a;">${headline}</h2>
      <p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#334155;">Hi ${escapeHtml(token.customer_name || 'Guest')},<br><br>${message}</p>
      <div style="background:#f1f5f9;border-radius:12px;padding:16px;margin-bottom:16px;">
        <div style="font-size:12px;color:#64748b;text-transform:uppercase;letter-spacing:0.5px;">Digital Token</div>
        <div style="font-size:28px;font-weight:800;color:#0f172a;margin:2px 0 8px;">${escapeHtml(code)}</div>
        <div style="font-size:13px;color:#475569;"><strong>Place:</strong> ${escapeHtml(venueName)}</div>
        <div style="font-size:13px;color:#475569;"><strong>Service:</strong> ${escapeHtml(serviceName)}</div>
        ${token.counter_label ? `<div style="font-size:13px;color:#475569;"><strong>Counter:</strong> ${escapeHtml(token.counter_label)}</div>` : ''}
        ${pos > 0 ? `<div style="font-size:13px;color:#475569;"><strong>Position:</strong> #${pos} &bull; <strong>Est. Wait:</strong> ~${wait} min</div>` : ''}
      </div>
      <p style="margin:0;font-size:12px;color:#94a3b8;">Automated via QueueFlow + n8n Notification Workflow.</p>
    </div>
  </div>
</body>
</html>`.trim();

  const emailText = [
    `QueueFlow Notification [${statusBadge}]`,
    `Hi ${token.customer_name || 'Guest'},`,
    headline,
    stripHtml(message),
    `Token: ${code}`,
    `Place: ${venueName}`,
    `Service: ${serviceName}`,
    token.counter_label ? `Counter: ${token.counter_label}` : null,
    pos > 0 ? `Position: #${pos} | Est. Wait: ~${wait} min` : null
  ]
    .filter(Boolean)
    .join('\n');

  return { subject, emailHtml, emailText };
}

export async function dispatchN8nEvent(db, { eventType, token, venue, service, queue, fetchImpl = fetch }) {
  const settingsRows = db.prepare('SELECT key, value FROM settings').all();
  const settings = Object.fromEntries(settingsRows.map((r) => [r.key, r.value]));

  const webhookUrl = (settings.n8n_webhook_url || '').trim();
  const webhookSecret = (settings.n8n_webhook_secret || '').trim();
  const autoEnabled = settings.auto_trigger_enabled !== 'false';

  const { subject, emailHtml, emailText } = buildEmailContent({
    eventType,
    token,
    venue,
    service,
    queue
  });

  const payload = {
    event: eventType,
    timestamp: new Date().toISOString(),
    token: {
      id: token.id,
      code: token.token_code,
      status: token.status,
      priority: token.priority,
      counterLabel: token.counter_label,
      customerName: token.customer_name,
      customerEmail: token.customer_email
    },
    venue: venue
      ? { id: venue.id, name: venue.name, category: venue.category, address: venue.address }
      : null,
    service: service
      ? { id: service.id, name: service.name, avgMinutes: service.avg_minutes }
      : null,
    queue: queue || { position: 0, peopleAhead: 0, estimatedWaitMinutes: 0 },
    email: {
      to: token.customer_email,
      subject,
      html: emailHtml,
      text: emailText
    }
  };

  let deliveryStatus = 'simulated';
  let httpStatus = null;
  let responseBody = '';

  if (autoEnabled && webhookUrl) {
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (webhookSecret) {
        headers['X-QueueFlow-Secret'] = webhookSecret;
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3000);
      const res = await fetchImpl(webhookUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal
      });
      clearTimeout(timer);
      httpStatus = res.status;
      responseBody = await res.text().catch(() => '');
      deliveryStatus = res.ok ? 'delivered' : 'failed';
    } catch (err) {
      // Local n8n may not be running in a demo environment; record cleanly as simulated fallback
      deliveryStatus = 'simulated';
      responseBody = `n8n unreachable (${err?.message || 'connection refused'}) — stored locally for demo preview`;
    }
  } else {
    responseBody = 'Webhook disabled or URL empty — recorded in local audit log';
  }

  const logEntry = {
    id: crypto.randomUUID(),
    token_id: token.id || null,
    token_code: token.token_code,
    event_type: eventType,
    recipient_email: token.customer_email,
    subject,
    email_html: emailHtml,
    email_text: emailText,
    webhook_url: webhookUrl || '(none)',
    payload_json: JSON.stringify(payload, null, 2),
    delivery_status: deliveryStatus,
    http_status: httpStatus,
    response_body: responseBody.slice(0, 1000),
    created_at: new Date().toISOString()
  };

  db.prepare(`
    INSERT INTO notification_logs (
      id, token_id, token_code, event_type, recipient_email, subject,
      email_html, email_text, webhook_url, payload_json,
      delivery_status, http_status, response_body, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    logEntry.id,
    logEntry.token_id,
    logEntry.token_code,
    logEntry.event_type,
    logEntry.recipient_email,
    logEntry.subject,
    logEntry.email_html,
    logEntry.email_text,
    logEntry.webhook_url,
    logEntry.payload_json,
    logEntry.delivery_status,
    logEntry.http_status,
    logEntry.response_body,
    logEntry.created_at
  );

  return logEntry;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function stripHtml(str) {
  return String(str ?? '').replace(/<[^>]+>/g, '');
}

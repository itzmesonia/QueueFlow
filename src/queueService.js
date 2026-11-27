import crypto from 'node:crypto';
import { dispatchN8nEvent } from './n8nService.js';

const ACTIVE_WAITING_STATUSES = ['waiting'];
const VALID_TRANSITIONS = {
  waiting: ['called', 'serving', 'cancelled', 'skipped'],
  called: ['serving', 'completed', 'skipped', 'cancelled', 'waiting'],
  serving: ['completed', 'skipped', 'cancelled'],
  skipped: ['waiting', 'called', 'cancelled'],
  completed: [],
  cancelled: []
};

export class QueueError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

export class QueueService {
  constructor(db, options = {}) {
    this.db = db;
    this.fetchImpl = options.fetchImpl || fetch;
    this.onUpdate = options.onUpdate || (() => {});
  }

  getSettings() {
    const rows = this.db.prepare('SELECT key, value FROM settings').all();
    const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    return {
      n8nWebhookUrl: map.n8n_webhook_url || '',
      n8nWebhookSecret: map.n8n_webhook_secret || '',
      approachingThreshold: Math.max(1, Number(map.approaching_threshold || 2)),
      autoTriggerEnabled: map.auto_trigger_enabled !== 'false'
    };
  }

  updateSettings(patch) {
    const now = new Date().toISOString();
    const upsert = this.db.prepare(`
      INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `);
    if (typeof patch.n8nWebhookUrl === 'string') {
      upsert.run('n8n_webhook_url', patch.n8nWebhookUrl.trim(), now);
    }
    if (typeof patch.n8nWebhookSecret === 'string') {
      upsert.run('n8n_webhook_secret', patch.n8nWebhookSecret.trim(), now);
    }
    if (patch.approachingThreshold !== undefined) {
      const parsed = Math.min(10, Math.max(1, Math.round(Number(patch.approachingThreshold) || 2)));
      upsert.run('approaching_threshold', String(parsed), now);
    }
    if (patch.autoTriggerEnabled !== undefined) {
      upsert.run('auto_trigger_enabled', patch.autoTriggerEnabled ? 'true' : 'false', now);
    }
    this.onUpdate({ type: 'settings_updated' });
    return this.getSettings();
  }

  listVenuesWithStats() {
    const venues = this.db.prepare('SELECT * FROM venues ORDER BY name ASC').all();
    const services = this.db.prepare('SELECT * FROM services ORDER BY name ASC').all();

    return venues.map((venue) => {
      const venueServices = services
        .filter((s) => s.venue_id === venue.id)
        .map((srv) => {
          const waitingCount = this.db
            .prepare("SELECT COUNT(*) AS c FROM tokens WHERE service_id = ? AND status = 'waiting'")
            .get(srv.id).c;
          const servingTokens = this.db
            .prepare("SELECT * FROM tokens WHERE service_id = ? AND status IN ('called', 'serving') ORDER BY updated_at DESC")
            .all(srv.id);

          const effectiveAvg = this.getEffectiveAvgMinutes(srv);
          const estNextWait = this.estimateWaitForCount(waitingCount, effectiveAvg, venue.active_counters, servingTokens.length);

          return {
            ...srv,
            effectiveAvgMinutes: effectiveAvg,
            waitingCount,
            servingTokens,
            estimatedWaitMinutes: estNextWait
          };
        });

      const totalWaiting = venueServices.reduce((acc, s) => acc + s.waitingCount, 0);
      const totalServing = this.db
        .prepare("SELECT COUNT(*) AS c FROM tokens WHERE venue_id = ? AND status IN ('called', 'serving')")
        .get(venue.id).c;
      const totalCompletedToday = this.db
        .prepare("SELECT COUNT(*) AS c FROM tokens WHERE venue_id = ? AND status = 'completed'")
        .get(venue.id).c;

      return {
        ...venue,
        services: venueServices,
        stats: {
          totalWaiting,
          totalServing,
          totalCompletedToday
        }
      };
    });
  }

  createVenue({ name, category, address, activeCounters = 2, openHours = '09:00 - 17:00', serviceName, servicePrefix, avgMinutes = 8 }) {
    if (!name?.trim() || !address?.trim()) {
      throw new QueueError('Venue name and address are required.');
    }
    const validCategories = ['clinic', 'service_center', 'public_office'];
    if (!validCategories.includes(category)) {
      throw new QueueError('Invalid venue category.');
    }

    const now = new Date().toISOString();
    const venueId = `venue-${crypto.randomUUID().slice(0, 8)}`;
    const counters = Math.min(20, Math.max(1, Math.round(Number(activeCounters) || 2)));

    this.db
      .prepare('INSERT INTO venues (id, name, category, address, active_counters, open_hours, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(venueId, name.trim(), category, address.trim(), counters, openHours.trim() || '09:00 - 17:00', now);

    if (serviceName?.trim()) {
      const prefix = (servicePrefix || serviceName.slice(0, 3)).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) || 'GEN';
      this.db
        .prepare('INSERT INTO services (id, venue_id, name, prefix, avg_minutes, description, next_seq) VALUES (?, ?, ?, ?, ?, ?, 1)')
        .run(`srv-${crypto.randomUUID().slice(0, 8)}`, venueId, serviceName.trim(), prefix, Math.max(1, Number(avgMinutes) || 8), 'General queue service');
    }

    this.onUpdate({ type: 'venue_created', venueId });
    return this.listVenuesWithStats().find((v) => v.id === venueId);
  }

  updateVenueCounters(venueId, activeCounters) {
    const venue = this.db.prepare('SELECT * FROM venues WHERE id = ?').get(venueId);
    if (!venue) throw new QueueError('Venue not found.', 404);
    const counters = Math.min(20, Math.max(1, Math.round(Number(activeCounters) || 1)));
    this.db.prepare('UPDATE venues SET active_counters = ? WHERE id = ?').run(counters, venueId);
    this.onUpdate({ type: 'venue_updated', venueId });
    return this.listVenuesWithStats().find((v) => v.id === venueId);
  }

  getEffectiveAvgMinutes(service) {
    const recent = this.db
      .prepare(`
        SELECT serving_at, completed_at
        FROM tokens
        WHERE service_id = ? AND status = 'completed' AND serving_at IS NOT NULL AND completed_at IS NOT NULL
        ORDER BY completed_at DESC
        LIMIT 10
      `)
      .all(service.id);

    if (recent.length < 2) return service.avg_minutes;

    const durations = recent
      .map((r) => (new Date(r.completed_at).getTime() - new Date(r.serving_at).getTime()) / 60_000)
      .filter((d) => d >= 1 && d <= 120);

    if (durations.length < 2) return service.avg_minutes;
    const avg = durations.reduce((a, b) => a + b, 0) / durations.length;
    return Math.max(1, Math.round(service.avg_minutes * 0.5 + avg * 0.5));
  }

  estimateWaitForCount(aheadCount, avgMinutes, activeCounters, activeServingCount = 0) {
    const counters = Math.max(1, activeCounters || 1);
    if (aheadCount <= 0) {
      return activeServingCount >= counters ? Math.max(1, Math.round(avgMinutes / 2)) : 0;
    }
    // Each counter handles tokens in parallel; if counters are currently busy, include partial current cycle
    const busyOffset = activeServingCount >= counters ? Math.round(avgMinutes * 0.5) : 0;
    return Math.max(1, Math.ceil((aheadCount * avgMinutes) / counters) + busyOffset);
  }

  getOrderedWaitingTokens(venueId, serviceId = null) {
    const sql = serviceId
      ? `SELECT * FROM tokens WHERE venue_id = ? AND service_id = ? AND status = 'waiting'
         ORDER BY CASE priority WHEN 'priority' THEN 0 ELSE 1 END ASC, created_at ASC, seq_number ASC`
      : `SELECT * FROM tokens WHERE venue_id = ? AND status = 'waiting'
         ORDER BY CASE priority WHEN 'priority' THEN 0 ELSE 1 END ASC, created_at ASC, seq_number ASC`;

    return serviceId ? this.db.prepare(sql).all(venueId, serviceId) : this.db.prepare(sql).all(venueId);
  }

  computeTokenQueueState(token) {
    const venue = this.db.prepare('SELECT * FROM venues WHERE id = ?').get(token.venue_id);
    const service = this.db.prepare('SELECT * FROM services WHERE id = ?').get(token.service_id);
    const effectiveAvg = service ? this.getEffectiveAvgMinutes(service) : 8;

    const activeServing = this.db
      .prepare("SELECT COUNT(*) AS c FROM tokens WHERE service_id = ? AND status IN ('called', 'serving')")
      .get(token.service_id).c;

    if (!ACTIVE_WAITING_STATUSES.includes(token.status)) {
      return {
        position: 0,
        peopleAhead: 0,
        estimatedWaitMinutes: 0,
        effectiveAvgMinutes: effectiveAvg,
        currentlyServingCodes: this.getCurrentlyServingCodes(token.venue_id)
      };
    }

    const ordered = this.getOrderedWaitingTokens(token.venue_id, token.service_id);
    const index = ordered.findIndex((t) => t.id === token.id);
    const peopleAhead = index >= 0 ? index : 0;
    const position = peopleAhead + 1;
    const estimatedWaitMinutes = this.estimateWaitForCount(
      peopleAhead,
      effectiveAvg,
      venue?.active_counters || 1,
      activeServing
    );

    return {
      position,
      peopleAhead,
      estimatedWaitMinutes,
      effectiveAvgMinutes: effectiveAvg,
      currentlyServingCodes: this.getCurrentlyServingCodes(token.venue_id)
    };
  }

  getCurrentlyServingCodes(venueId) {
    return this.db
      .prepare("SELECT token_code, status, counter_label FROM tokens WHERE venue_id = ? AND status IN ('called', 'serving') ORDER BY updated_at DESC")
      .all(venueId);
  }

  enrichToken(token) {
    if (!token) return null;
    const venue = this.db.prepare('SELECT * FROM venues WHERE id = ?').get(token.venue_id);
    const service = this.db.prepare('SELECT * FROM services WHERE id = ?').get(token.service_id);
    const queue = this.computeTokenQueueState(token);
    return {
      ...token,
      venue,
      service,
      queue
    };
  }

  async generateToken({ venueId, serviceId, customerName, customerEmail, customerPhone = '', notes = '', priority = 'standard' }) {
    if (!venueId || !serviceId) throw new QueueError('Venue and service are required.');
    if (!customerName?.trim()) throw new QueueError('Your name is required.');
    if (!customerEmail?.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail.trim())) {
      throw new QueueError('A valid email address is required for n8n notifications.');
    }
    if (!['standard', 'priority'].includes(priority)) {
      throw new QueueError('Invalid priority option.');
    }

    const venue = this.db.prepare('SELECT * FROM venues WHERE id = ?').get(venueId);
    if (!venue) throw new QueueError('Selected venue was not found.', 404);

    const service = this.db.prepare('SELECT * FROM services WHERE id = ? AND venue_id = ?').get(serviceId, venueId);
    if (!service) throw new QueueError('Selected service does not belong to this venue.', 404);

    const seq = service.next_seq;
    const tokenCode = `${service.prefix}-${String(seq).padStart(3, '0')}`;
    const now = new Date().toISOString();
    const id = `tok-${crypto.randomUUID().slice(0, 10)}`;

    this.db.prepare('UPDATE services SET next_seq = next_seq + 1 WHERE id = ?').run(service.id);

    this.db.prepare(`
      INSERT INTO tokens (
        id, token_code, venue_id, service_id, seq_number,
        customer_name, customer_email, customer_phone, notes,
        priority, status, counter_label, approaching_notified,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting', NULL, 0, ?, ?)
    `).run(
      id,
      tokenCode,
      venue.id,
      service.id,
      seq,
      customerName.trim(),
      customerEmail.trim().toLowerCase(),
      customerPhone.trim(),
      notes.trim(),
      priority,
      now,
      now
    );

    const created = this.db.prepare('SELECT * FROM tokens WHERE id = ?').get(id);
    const enriched = this.enrichToken(created);

    // Dispatch token.created email via n8n
    await dispatchN8nEvent(this.db, {
      eventType: 'token.created',
      token: created,
      venue,
      service,
      queue: enriched.queue,
      fetchImpl: this.fetchImpl
    });

    // If user is already within approaching threshold (e.g. #1 or #2 in short queue), flag & optionally notify
    const settings = this.getSettings();
    if (enriched.queue.position > 0 && enriched.queue.position <= settings.approachingThreshold) {
      this.db.prepare('UPDATE tokens SET approaching_notified = 1 WHERE id = ?').run(created.id);
      await dispatchN8nEvent(this.db, {
        eventType: 'token.turn_approaching',
        token: created,
        venue,
        service,
        queue: enriched.queue,
        fetchImpl: this.fetchImpl
      });
    }

    const refreshed = this.enrichToken(this.db.prepare('SELECT * FROM tokens WHERE id = ?').get(id));
    this.onUpdate({ type: 'token_created', tokenCode: refreshed.token_code, venueId: venue.id });
    return refreshed;
  }

  getTokenByCodeOrLookup(query) {
    const normalized = String(query || '').trim().toUpperCase();
    if (!normalized) throw new QueueError('Token code is required.');
    const token = this.db.prepare('SELECT * FROM tokens WHERE UPPER(token_code) = ?').get(normalized);
    if (!token) throw new QueueError(`Token "${normalized}" was not found.`, 404);
    return this.enrichToken(token);
  }

  listTokens({ venueId, status, email } = {}) {
    const clauses = [];
    const params = [];

    if (venueId) {
      clauses.push('venue_id = ?');
      params.push(venueId);
    }
    if (status) {
      clauses.push('status = ?');
      params.push(status);
    }
    if (email) {
      clauses.push('LOWER(customer_email) = ?');
      params.push(email.trim().toLowerCase());
    }

    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`
        SELECT * FROM tokens ${where}
        ORDER BY
          CASE status
            WHEN 'called' THEN 0
            WHEN 'serving' THEN 1
            WHEN 'waiting' THEN 2
            WHEN 'skipped' THEN 3
            WHEN 'completed' THEN 4
            ELSE 5
          END ASC,
          CASE priority WHEN 'priority' THEN 0 ELSE 1 END ASC,
          created_at ASC
      `)
      .all(...params);

    return rows.map((t) => this.enrichToken(t));
  }

  async updateTokenStatus(tokenCode, nextStatus, { counterLabel = null } = {}) {
    const code = String(tokenCode || '').trim().toUpperCase();
    const token = this.db.prepare('SELECT * FROM tokens WHERE UPPER(token_code) = ?').get(code);
    if (!token) throw new QueueError(`Token "${code}" was not found.`, 404);

    if (token.status === nextStatus) {
      return this.enrichToken(token);
    }

    const allowed = VALID_TRANSITIONS[token.status] || [];
    if (!allowed.includes(nextStatus)) {
      throw new QueueError(`Cannot transition token from "${token.status}" to "${nextStatus}".`);
    }

    const now = new Date().toISOString();
    const assignedCounter = counterLabel?.trim() || token.counter_label || (nextStatus === 'called' || nextStatus === 'serving' ? 'Counter 1' : null);

    const calledAt = nextStatus === 'called' ? now : token.called_at;
    const servingAt = nextStatus === 'serving' ? now : token.serving_at;
    const completedAt = ['completed', 'cancelled', 'skipped'].includes(nextStatus) ? now : token.completed_at;
    const resetApproaching = nextStatus === 'waiting' ? 0 : token.approaching_notified;

    this.db.prepare(`
      UPDATE tokens
      SET status = ?, counter_label = ?, called_at = ?, serving_at = ?, completed_at = ?, approaching_notified = ?, updated_at = ?
      WHERE id = ?
    `).run(nextStatus, assignedCounter, calledAt, servingAt, completedAt, resetApproaching, now, token.id);

    const updated = this.db.prepare('SELECT * FROM tokens WHERE id = ?').get(token.id);
    const enriched = this.enrichToken(updated);

    // Emit n8n status-change webhook
    await dispatchN8nEvent(this.db, {
      eventType: 'token.status_changed',
      token: updated,
      venue: enriched.venue,
      service: enriched.service,
      queue: enriched.queue,
      fetchImpl: this.fetchImpl
    });

    // Whenever someone leaves the waiting pool, notify remaining waiting users whose turn is now approaching
    await this.checkAndNotifyApproachingTokens(updated.venue_id, updated.service_id);

    this.onUpdate({ type: 'token_status_changed', tokenCode: updated.token_code, venueId: updated.venue_id, status: nextStatus });
    return this.enrichToken(this.db.prepare('SELECT * FROM tokens WHERE id = ?').get(token.id));
  }

  async callNextToken({ venueId, serviceId = null, counterLabel = 'Counter 1' }) {
    if (!venueId) throw new QueueError('Venue ID is required.');
    const waiting = this.getOrderedWaitingTokens(venueId, serviceId || null);
    if (waiting.length === 0) {
      throw new QueueError('No waiting tokens in this queue right now.', 404);
    }
    const nextToken = waiting[0];
    return this.updateTokenStatus(nextToken.token_code, 'called', { counterLabel });
  }

  async checkAndNotifyApproachingTokens(venueId, serviceId) {
    const settings = this.getSettings();
    const threshold = settings.approachingThreshold;
    const waiting = this.getOrderedWaitingTokens(venueId, serviceId);
    const venue = this.db.prepare('SELECT * FROM venues WHERE id = ?').get(venueId);
    const service = this.db.prepare('SELECT * FROM services WHERE id = ?').get(serviceId);

    for (let i = 0; i < waiting.length; i++) {
      const position = i + 1;
      const candidate = waiting[i];
      if (position <= threshold && candidate.approaching_notified === 0) {
        this.db.prepare('UPDATE tokens SET approaching_notified = 1 WHERE id = ?').run(candidate.id);
        const queue = this.computeTokenQueueState(candidate);
        await dispatchN8nEvent(this.db, {
          eventType: 'token.turn_approaching',
          token: candidate,
          venue,
          service,
          queue,
          fetchImpl: this.fetchImpl
        });
      }
    }
  }

  listNotificationLogs(limit = 40) {
    return this.db
      .prepare('SELECT * FROM notification_logs ORDER BY created_at DESC LIMIT ?')
      .all(Math.min(100, Math.max(1, Number(limit) || 40)));
  }

  async sendTestNotification(recipientEmail = 'demo@example.com') {
    const testToken = {
      id: null,
      token_code: 'TEST-001',
      status: 'called',
      priority: 'standard',
      counter_label: 'Counter 1',
      customer_name: 'Hackathon Judge',
      customer_email: recipientEmail.trim() || 'demo@example.com'
    };
    const log = await dispatchN8nEvent(this.db, {
      eventType: 'n8n.test',
      token: testToken,
      venue: { id: 'test', name: 'CityCare Outpatient Clinic', category: 'clinic', address: '240 Wellness Ave' },
      service: { id: 'test-srv', name: 'General Consultation', avg_minutes: 8 },
      queue: { position: 1, peopleAhead: 0, estimatedWaitMinutes: 2 },
      fetchImpl: this.fetchImpl
    });
    this.onUpdate({ type: 'notification_logged', logId: log.id });
    return log;
  }
}

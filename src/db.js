import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Initialize SQLite database schema and seed realistic demo venues/services/tokens.
 */
export function initDatabase(dbPath) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS venues (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT NOT NULL CHECK (category IN ('clinic', 'service_center', 'public_office')),
      address TEXT NOT NULL,
      active_counters INTEGER NOT NULL DEFAULT 2,
      open_hours TEXT NOT NULL DEFAULT '08:30 - 17:30',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS services (
      id TEXT PRIMARY KEY,
      venue_id TEXT NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      prefix TEXT NOT NULL,
      avg_minutes INTEGER NOT NULL DEFAULT 8,
      description TEXT NOT NULL DEFAULT '',
      next_seq INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS tokens (
      id TEXT PRIMARY KEY,
      token_code TEXT NOT NULL UNIQUE,
      venue_id TEXT NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
      service_id TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
      seq_number INTEGER NOT NULL,
      customer_name TEXT NOT NULL,
      customer_email TEXT NOT NULL,
      customer_phone TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      priority TEXT NOT NULL DEFAULT 'standard' CHECK (priority IN ('standard', 'priority')),
      status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'called', 'serving', 'completed', 'skipped', 'cancelled')),
      counter_label TEXT DEFAULT NULL,
      approaching_notified INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      called_at TEXT DEFAULT NULL,
      serving_at TEXT DEFAULT NULL,
      completed_at TEXT DEFAULT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notification_logs (
      id TEXT PRIMARY KEY,
      token_id TEXT DEFAULT NULL,
      token_code TEXT NOT NULL,
      event_type TEXT NOT NULL,
      recipient_email TEXT NOT NULL,
      subject TEXT NOT NULL,
      email_html TEXT NOT NULL,
      email_text TEXT NOT NULL,
      webhook_url TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      delivery_status TEXT NOT NULL CHECK (delivery_status IN ('delivered', 'simulated', 'failed')),
      http_status INTEGER DEFAULT NULL,
      response_body TEXT DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  seedInitialData(db);
  return db;
}

function seedInitialData(db) {
  const now = new Date().toISOString();

  const defaultSettings = [
    ['n8n_webhook_url', process.env.N8N_WEBHOOK_URL || 'http://localhost:5678/webhook/queueflow-notify'],
    ['n8n_webhook_secret', process.env.N8N_WEBHOOK_SECRET || ''],
    ['approaching_threshold', String(Number(process.env.APPROACHING_THRESHOLD) || 2)],
    ['auto_trigger_enabled', 'true']
  ];

  const insertSetting = db.prepare(`
    INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)
  `);
  for (const [k, v] of defaultSettings) {
    insertSetting.run(k, v, now);
  }

  const venueCount = db.prepare('SELECT COUNT(*) AS count FROM venues').get().count;
  if (venueCount > 0) return;

  const insertVenue = db.prepare(`
    INSERT INTO venues (id, name, category, address, active_counters, open_hours, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  const insertService = db.prepare(`
    INSERT INTO services (id, venue_id, name, prefix, avg_minutes, description, next_seq)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  const venues = [
    ['venue-clinic', 'CityCare Outpatient Clinic', 'clinic', '240 Wellness Ave, Suite 100', 2, '08:00 - 18:00'],
    ['venue-service', 'TechFix Service Hub', 'service_center', '88 Innovation Blvd, Ground Floor', 2, '09:30 - 19:00'],
    ['venue-civic', 'Metro Civic Public Office', 'public_office', '1 Civic Plaza, Hall B', 3, '09:00 - 17:00']
  ];

  for (const v of venues) {
    insertVenue.run(...v, now);
  }

  const services = [
    ['srv-gp', 'venue-clinic', 'General Consultation', 'MED', 8, 'Primary care doctor visit and vitals check', 15],
    ['srv-lab', 'venue-clinic', 'Blood Lab & Diagnostics', 'LAB', 6, 'Fasting panels, swabs, and routine lab draws', 9],
    ['srv-rx', 'venue-clinic', 'Pharmacy Pickup', 'RX', 4, 'Prescription verification and medicine collection', 22],
    ['srv-repair', 'venue-service', 'Warranty & Repair Drop-off', 'REP', 12, 'Hardware inspection, diagnostics, and warranty intake', 8],
    ['srv-pickup', 'venue-service', 'Express Device Pickup', 'PKP', 5, 'Collect repaired devices and accessories', 13],
    ['srv-id', 'venue-civic', 'ID & Passport Renewal', 'DOC', 10, 'Biometrics, document check, and renewal filing', 19],
    ['srv-permit', 'venue-civic', 'Permits & Licensing', 'PRM', 14, 'Municipal business permits and utility clearances', 6]
  ];

  for (const s of services) {
    insertService.run(...s);
  }

  // Seed active realistic queue items so the app looks alive immediately on first launch
  const insertToken = db.prepare(`
    INSERT INTO tokens (
      id, token_code, venue_id, service_id, seq_number,
      customer_name, customer_email, customer_phone, notes,
      priority, status, counter_label, approaching_notified,
      created_at, called_at, serving_at, completed_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const minsAgo = (m) => new Date(Date.now() - m * 60_000).toISOString();

  const seededTokens = [
    ['tok-seed-1', 'MED-011', 'venue-clinic', 'srv-gp', 11, 'Aarav Mehta', 'aarav.mehta@example.com', '+1-555-0141', 'Annual checkup', 'standard', 'serving', 'Counter 1', 1, minsAgo(26), minsAgo(7), minsAgo(5), null, minsAgo(5)],
    ['tok-seed-2', 'MED-012', 'venue-clinic', 'srv-gp', 12, 'Elena Rostova', 'elena.r@example.com', '+1-555-0142', 'Follow-up consult', 'priority', 'called', 'Counter 2', 1, minsAgo(19), minsAgo(1), null, null, minsAgo(1)],
    ['tok-seed-3', 'MED-013', 'venue-clinic', 'srv-gp', 13, 'Marcus Chen', 'marcus.chen@example.com', '', 'Prescription renewal', 'standard', 'waiting', null, 1, minsAgo(14), null, null, null, minsAgo(14)],
    ['tok-seed-4', 'MED-014', 'venue-clinic', 'srv-gp', 14, 'Priya Nair', 'priya.nair@example.com', '', 'Fever & cough', 'standard', 'waiting', null, 1, minsAgo(8), null, null, null, minsAgo(8)],
    ['tok-seed-5', 'LAB-008', 'venue-clinic', 'srv-lab', 8, 'Liam OConnor', 'liam.oc@example.com', '', 'Lipid profile', 'standard', 'waiting', null, 1, minsAgo(10), null, null, null, minsAgo(10)],
    ['tok-seed-6', 'REP-006', 'venue-service', 'srv-repair', 6, 'Sophia Patel', 'sophia.p@example.com', '', 'Laptop battery replacement', 'standard', 'serving', 'Desk A', 1, minsAgo(31), minsAgo(9), minsAgo(7), null, minsAgo(7)],
    ['tok-seed-7', 'REP-007', 'venue-service', 'srv-repair', 7, 'Noah Williams', 'noah.w@example.com', '', 'Screen calibration', 'standard', 'waiting', null, 1, minsAgo(12), null, null, null, minsAgo(12)],
    ['tok-seed-8', 'DOC-017', 'venue-civic', 'srv-id', 17, 'Fatima Al-Mansoor', 'fatima.m@example.com', '', 'Passport renewal', 'standard', 'serving', 'Window 3', 1, minsAgo(22), minsAgo(6), minsAgo(4), null, minsAgo(4)],
    ['tok-seed-9', 'DOC-018', 'venue-civic', 'srv-id', 18, 'David Kim', 'david.kim@example.com', '', 'Address update', 'standard', 'waiting', null, 1, minsAgo(11), null, null, null, minsAgo(11)]
  ];

  for (const t of seededTokens) {
    insertToken.run(...t);
  }
}

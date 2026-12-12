'use strict';

const Database = require('better-sqlite3');
const path     = require('path');
const fs       = require('fs');
const bcrypt   = require('bcryptjs');

const DB_PATH = process.env.DB_PATH || './data/panic_alarm.db';
const dir = path.dirname(path.resolve(DB_PATH));
if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

const db = new Database(path.resolve(DB_PATH));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// ═══════════════════════════════════════════════════════════════
//  SCHEMA
// ═══════════════════════════════════════════════════════════════
db.exec(`
  -- Server admin users (only for the web admin panel)
  CREATE TABLE IF NOT EXISTS admin_users (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    username    TEXT    NOT NULL UNIQUE,
    password    TEXT    NOT NULL,
    created_at  DATETIME DEFAULT (datetime('now'))
  );

  -- Clients = clinic / organisation registered in the system
  -- hospital_code must match the code entered on each client PC
  CREATE TABLE IF NOT EXISTS clients (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    client_name   TEXT    NOT NULL,
    hospital_code TEXT    NOT NULL UNIQUE,
    system_limit  INTEGER NOT NULL DEFAULT 100,
    email         TEXT,                     -- contact email for reports/logs
    email_logs    INTEGER NOT NULL DEFAULT 0,
    email_reports INTEGER NOT NULL DEFAULT 0,
    active        INTEGER NOT NULL DEFAULT 1,
    created_at    DATETIME DEFAULT (datetime('now'))
  );

  -- User details registered from each client PC at first-run wizard
  -- role: 'doctor' | 'staff' | 'other'
  -- source: 'client' = self-registered via client app, 'admin' = added from admin panel
  CREATE TABLE IF NOT EXISTS client_users (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id       INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    hospital_code   TEXT    NOT NULL,
    user_id         TEXT,               -- mandatory unique user-entered ID (e.g. EMP-001)
    room_number     TEXT,
    system_number   TEXT,
    user_name       TEXT    NOT NULL,
    role            TEXT    NOT NULL DEFAULT 'staff',  -- 'doctor' | 'staff' | 'other'
    source          TEXT    NOT NULL DEFAULT 'client', -- 'client' | 'admin'
    device_id       TEXT    NOT NULL UNIQUE,  -- auto-generated on first run
    token           TEXT,                     -- JWT issued after registration
    department      TEXT,                     -- optional department/block
    active          INTEGER NOT NULL DEFAULT 1,
    registered_at   DATETIME DEFAULT (datetime('now')),
    updated_at      DATETIME DEFAULT (datetime('now'))
  );

  -- Alarm audit log
  CREATE TABLE IF NOT EXISTS alarm_log (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    alarm_id        TEXT    NOT NULL UNIQUE,
    hospital_code   TEXT    NOT NULL,
    triggered_by    TEXT    NOT NULL,   -- user_name
    user_id         TEXT,               -- employee/user ID
    room_number     TEXT    NOT NULL,
    system_number   TEXT,
    device_id       TEXT,
    severity        TEXT    NOT NULL DEFAULT 'PANIC',
    message         TEXT    NOT NULL,
    acknowledged    INTEGER NOT NULL DEFAULT 0,
    ack_by          TEXT,
    ack_at          DATETIME,
    no_response     INTEGER NOT NULL DEFAULT 0,  -- 1 = alert timed out without OK
    triggered_at    DATETIME DEFAULT (datetime('now'))
  );

  -- Departments / Locations  (type = 'location' | 'department')
  CREATE TABLE IF NOT EXISTS departments (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    hospital_code TEXT    NOT NULL,
    name          TEXT    NOT NULL,
    type          TEXT    NOT NULL DEFAULT 'location',
    active        INTEGER NOT NULL DEFAULT 1,
    created_at    DATETIME DEFAULT (datetime('now')),
    UNIQUE(hospital_code, name, type)
  );

  -- Settings key-value store (includes encrypted installation key)
  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

// ── Versioned migrations (see db-migrate.js) ──────────────────────────────────
// Add future schema changes as ONE new entry at the END of this list (never edit or reorder old ones).
// Each runs once, inside a transaction, after an automatic safety copy of the database.
// Prefer additive changes: CREATE TABLE IF NOT EXISTS / ALTER TABLE ... ADD COLUMN.
const { runMigrations } = require('./db-migrate');
const MIGRATIONS = [
  {
    version: 1,
    name: 'baseline: columns added by earlier releases (idempotent for databases from any older version)',
    up(db) {
  // clients table — email fields + location
  const clCols = db.pragma('table_info(clients)').map(c => c.name);
  if (!clCols.includes('email')) {
    db.exec(`ALTER TABLE clients ADD COLUMN email TEXT;`);
    console.log('[DB] Migrated: added email column to clients');
  }
  if (!clCols.includes('email_logs')) {
    db.exec(`ALTER TABLE clients ADD COLUMN email_logs INTEGER NOT NULL DEFAULT 0;`);
    console.log('[DB] Migrated: added email_logs column to clients');
  }
  if (!clCols.includes('email_reports')) {
    db.exec(`ALTER TABLE clients ADD COLUMN email_reports INTEGER NOT NULL DEFAULT 0;`);
    console.log('[DB] Migrated: added email_reports column to clients');
  }
  if (!clCols.includes('location')) {
    db.exec(`ALTER TABLE clients ADD COLUMN location TEXT;`);
    console.log('[DB] Migrated: added location column to clients');
  }

  // client_users table
  const cuCols = db.pragma('table_info(client_users)').map(c => c.name);
  if (!cuCols.includes('user_id')) {
    db.exec(`ALTER TABLE client_users ADD COLUMN user_id TEXT;`);
    console.log('[DB] Migrated: added user_id column to client_users');
  }
  if (!cuCols.includes('source')) {
    db.exec(`ALTER TABLE client_users ADD COLUMN source TEXT NOT NULL DEFAULT 'client';`);
    console.log('[DB] Migrated: added source column to client_users');
  }
  if (!cuCols.includes('department')) {
    db.exec(`ALTER TABLE client_users ADD COLUMN department TEXT;`);
    console.log('[DB] Migrated: added department column to client_users');
  }
  const alCols = db.pragma('table_info(alarm_log)').map(c => c.name);
  if (!alCols.includes('user_id')) {
    db.exec(`ALTER TABLE alarm_log ADD COLUMN user_id TEXT;`);
    console.log('[DB] Migrated: added user_id column to alarm_log');
  }
  if (!alCols.includes('no_response')) {
    db.exec(`ALTER TABLE alarm_log ADD COLUMN no_response INTEGER NOT NULL DEFAULT 0;`);
    console.log('[DB] Migrated: added no_response column to alarm_log');
  }
  if (!alCols.includes('delivered_count')) {
    // How many other stations confirmed they displayed the alarm (NULL = old record / unknown, 0 = nobody)
    db.exec(`ALTER TABLE alarm_log ADD COLUMN delivered_count INTEGER;`);
    console.log('[DB] Migrated: added delivered_count column to alarm_log');
  }
  // departments table — type column
  const dpCols = db.pragma('table_info(departments)').map(c => c.name);
  if (!dpCols.includes('type')) {
    db.exec(`ALTER TABLE departments ADD COLUMN type TEXT NOT NULL DEFAULT 'location';`);
    console.log('[DB] Migrated: added type column to departments');
  }
    },
  },
  {
    version: 2,
    name: 'per-station alarm delivery records (alarm_recipient) and sender OS user in alarm_log',
    up(db) {
      const alCols = db.pragma('table_info(alarm_log)').map(c => c.name);
      if (!alCols.includes('sender_os_user')) {
        // Windows/macOS user that was signed in on the sending PC (shown as Doctor(srini))
        db.exec(`ALTER TABLE alarm_log ADD COLUMN sender_os_user TEXT;`);
      }
      // One row per receiving station per alarm. status: delivered | not_delivered | acked | no_response
      db.exec(`
        CREATE TABLE IF NOT EXISTS alarm_recipient (
          id            INTEGER PRIMARY KEY AUTOINCREMENT,
          alarm_id      TEXT    NOT NULL REFERENCES alarm_log(alarm_id) ON DELETE CASCADE,
          hospital_code TEXT    NOT NULL,
          device_id     TEXT    NOT NULL,
          os_user       TEXT    NOT NULL DEFAULT '',
          user_title    TEXT    NOT NULL DEFAULT '',
          room_label    TEXT    NOT NULL DEFAULT '',
          status        TEXT    NOT NULL DEFAULT 'delivered',
          ack_at        DATETIME,
          UNIQUE (alarm_id, device_id, os_user)
        );
        CREATE INDEX IF NOT EXISTS idx_alarm_recipient_alarm ON alarm_recipient(alarm_id);
      `);
    },
  },
  {
    version: 3,
    name: 'independent Clear for the Dashboard and the Alarm Logs page (hide flags; Reports always shows everything)',
    up(db) {
      const cols = db.pragma('table_info(alarm_log)').map(c => c.name);
      if (!cols.includes('hide_dash')) db.exec(`ALTER TABLE alarm_log ADD COLUMN hide_dash INTEGER NOT NULL DEFAULT 0;`);
      if (!cols.includes('hide_logs')) db.exec(`ALTER TABLE alarm_log ADD COLUMN hide_logs INTEGER NOT NULL DEFAULT 0;`);
    },
  },
  {
    version: 4,
    name: 'deduplicate clinic locations: keep only the current clinic location active for each clinic code',
    up(db) {
      const clinics = db.prepare("SELECT hospital_code, location FROM clients WHERE location IS NOT NULL AND TRIM(location) != ''").all();
      clinics.forEach(c => {
        const code = c.hospital_code.trim().toUpperCase();
        const loc = c.location.trim();
        db.prepare("UPDATE departments SET active = 0 WHERE hospital_code = ? AND type = 'location' AND name != ?").run(code, loc);
        db.prepare("INSERT INTO departments (hospital_code, name, type) VALUES (?, ?, 'location') ON CONFLICT(hospital_code, name, type) DO UPDATE SET active = 1").run(code, loc);
      });
    },
  },
];
const migrationResult = runMigrations(db, path.resolve(DB_PATH), MIGRATIONS);
if (migrationResult.backup) console.log(`[DB] Upgraded schema v${migrationResult.from} -> v${migrationResult.to}; safety copy: ${migrationResult.backup}`);

// ── One-time cleanup: remove soft-deleted clients so hospital_code UNIQUE is freed ──
const ghostClients = db.prepare('DELETE FROM clients WHERE active = 0').run();
if (ghostClients.changes > 0)
  console.log(`[DB] Cleaned up ${ghostClients.changes} soft-deleted client(s) — clinic codes freed`);

// ── Seed admin on first run ────────────────────────────────────
const seedAdmin = db.transaction(() => {
  const existing = db.prepare('SELECT id FROM admin_users LIMIT 1').get();
  if (!existing) {
    const username = process.env.ADMIN_USERNAME;
    const password = process.env.ADMIN_PASSWORD;
    if (!username || !password) {
      console.warn('[DB] ADMIN_USERNAME and ADMIN_PASSWORD must be set before first launch. No admin account seeded.');
      return;
    }
    const hash = bcrypt.hashSync(password, 12);
    db.prepare('INSERT INTO admin_users (username, password) VALUES (?, ?)')
      .run(username, hash);
    console.log(`[DB] Admin user seeded — username: ${username}`);
    console.log('[DB] IMPORTANT: Change this password after first login!');
  }
});
seedAdmin();

// ═══════════════════════════════════════════════════════════════
//  PREPARED STATEMENTS
// ═══════════════════════════════════════════════════════════════
module.exports = {
  db,

  // Admin users
  findAdmin:           db.prepare('SELECT * FROM admin_users WHERE username = ?'),
  listAdmins:          db.prepare('SELECT id, username, created_at FROM admin_users'),
  updateAdminPassword: db.prepare('UPDATE admin_users SET password = ? WHERE id = ?'),
  updateAdminUsername: db.prepare('UPDATE admin_users SET username = ? WHERE id = ?'),
  updateAdminCredentials: db.prepare('UPDATE admin_users SET username = ?, password = ? WHERE id = ?'),

  // Clients
  listClients:         db.prepare('SELECT * FROM clients WHERE active = 1 ORDER BY client_name'),
  findClientByCode:    db.prepare('SELECT * FROM clients WHERE hospital_code = ? AND active = 1'),
  findClientById:      db.prepare('SELECT * FROM clients WHERE id = ?'),
  createClient:        db.prepare('INSERT INTO clients (client_name, hospital_code, system_limit, email, email_logs, email_reports, location) VALUES (?, ?, ?, ?, ?, ?, ?)'),
  updateClient:        db.prepare('UPDATE clients SET client_name=?, hospital_code=?, system_limit=?, email=?, email_logs=?, email_reports=?, location=? WHERE id=?'),
  setClientLocation:   db.prepare('UPDATE clients SET location=? WHERE hospital_code=? AND (location IS NULL OR location = \'\')'),
  deleteClient:        db.prepare('DELETE FROM clients WHERE id = ?'),
  countClientUsers:    db.prepare('SELECT COUNT(*) as cnt FROM client_users WHERE client_id = ? AND active = 1'),

  // Client users (registered from each PC)
  listClientUsers:     db.prepare('SELECT * FROM client_users WHERE client_id = ? AND active = 1 ORDER BY room_number'),
  findClientUser:      db.prepare('SELECT * FROM client_users WHERE device_id = ?'),
  findClientUserById:  db.prepare('SELECT * FROM client_users WHERE id = ?'),
  findClientUserByUserId: db.prepare('SELECT * FROM client_users WHERE user_id = ? AND hospital_code = ? AND active = 1'),
  createClientUser:    db.prepare(`
    INSERT INTO client_users (client_id, hospital_code, user_id, room_number, system_number, user_name, role, source, device_id, token, department)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `),
  createClientUserAdmin: db.prepare(`
    INSERT INTO client_users (client_id, hospital_code, user_id, room_number, system_number, user_name, role, source, device_id, token, department)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'admin', ?, ?, ?)
  `),
  updateClientUser:    db.prepare(`
    UPDATE client_users
    SET user_id=?, room_number=?, system_number=?, user_name=?, role=?, department=?, updated_at=datetime('now')
    WHERE id=?
  `),
  updateClientUserToken: db.prepare('UPDATE client_users SET token=? WHERE device_id=?'),
  deleteClientUser:    db.prepare('UPDATE client_users SET active = 0 WHERE id = ?'),

  // Alarm log
  insertLog:           db.prepare(`
    INSERT INTO alarm_log (alarm_id, hospital_code, triggered_by, user_id, room_number, system_number, device_id, severity, message, sender_os_user)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `),
  findAlarm:           db.prepare('SELECT alarm_id, hospital_code FROM alarm_log WHERE alarm_id = ?'),
  // One row per receiving station per alarm, written BEFORE the alarm is sent so an early OK always finds it.
  insertRecipient:     db.prepare(`
    INSERT INTO alarm_recipient (alarm_id, hospital_code, device_id, os_user, user_title, room_label, status)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(alarm_id, device_id, os_user) DO NOTHING
  `),
  ackRecipient:        db.prepare(`
    UPDATE alarm_recipient SET status='acked', ack_at=datetime('now')
    WHERE alarm_id=? AND device_id=? AND os_user=?
  `),
  // Fallbacks for clients that do not report the OS user: match on the device alone
  ackRecipientDevice:  db.prepare(`
    UPDATE alarm_recipient SET status='acked', ack_at=datetime('now')
    WHERE alarm_id=? AND device_id=?
  `),
  noRespRecipientDevice: db.prepare(`
    UPDATE alarm_recipient SET status='no_response'
    WHERE alarm_id=? AND device_id=? AND status='delivered'
  `),
  noRespRecipient:     db.prepare(`
    UPDATE alarm_recipient SET status='no_response'
    WHERE alarm_id=? AND device_id=? AND os_user=? AND status='delivered'
  `),
  notDeliveredRecipient: db.prepare(`
    UPDATE alarm_recipient SET status='not_delivered'
    WHERE alarm_id=? AND device_id=? AND os_user=? AND status='delivered'
  `),
  settleRecipients:    db.prepare(`
    UPDATE alarm_recipient SET status='no_response' WHERE alarm_id=? AND status='delivered'
  `),
  settleStaleRecipients: db.prepare(`
    UPDATE alarm_recipient SET status='no_response'
    WHERE status='delivered'
      AND alarm_id IN (SELECT alarm_id FROM alarm_log WHERE triggered_at <= datetime('now', ?))
  `),
  acknowledgeAlarm:    db.prepare(`
    UPDATE alarm_log SET acknowledged=1, ack_by=COALESCE(ack_by, ?), ack_at=COALESCE(ack_at, datetime('now')), no_response=0 WHERE alarm_id=?
  `),
  markNoResponse:      db.prepare(`
    UPDATE alarm_log SET no_response=1 WHERE alarm_id=? AND acknowledged=0
  `),
  setAlarmDelivered:   db.prepare(`
    UPDATE alarm_log SET delivered_count=? WHERE alarm_id=?
  `),
  // Any alarm still unresolved after the cut-off is a "No Response"
  settleStaleAlarms:   db.prepare(`
    UPDATE alarm_log SET no_response=1
    WHERE acknowledged=0 AND no_response=0
      AND triggered_at <= datetime('now', ?)
  `),
  deleteLogById:       db.prepare('DELETE FROM alarm_log WHERE alarm_id = ?'),
  // "Clear" only hides the alarm from ONE view; the row stays for Reports and for the other view
  hideLogDash:         db.prepare('UPDATE alarm_log SET hide_dash = 1 WHERE alarm_id = ?'),
  hideLogLogs:         db.prepare('UPDATE alarm_log SET hide_logs = 1 WHERE alarm_id = ?'),
  hideAllDash:         db.prepare('UPDATE alarm_log SET hide_dash = 1 WHERE hide_dash = 0'),
  hideAllLogs:         db.prepare('UPDATE alarm_log SET hide_logs = 1 WHERE hide_logs = 0'),

  // Locations (type='location') — shown in client setup dropdown + client record
  listLocations:            db.prepare("SELECT * FROM departments WHERE type='location' AND active=1 ORDER BY name"),
  listLocationsByHospital:  db.prepare("SELECT * FROM departments WHERE hospital_code=? AND type='location' AND active=1 ORDER BY name"),
  // Departments/Blocks (type='department') — shown in user dept dropdown
  listDeptBlocks:           db.prepare("SELECT * FROM departments WHERE type='department' AND active=1 ORDER BY name"),
  listDeptBlocksByHospital: db.prepare("SELECT * FROM departments WHERE hospital_code=? AND type='department' AND active=1 ORDER BY name"),
  // Shared
  listDepartments:     db.prepare('SELECT * FROM departments WHERE active = 1 ORDER BY name'),
  listDepartmentsByHospital: db.prepare('SELECT * FROM departments WHERE hospital_code = ? AND active = 1 ORDER BY name'),
  findDepartmentById:  db.prepare('SELECT * FROM departments WHERE id = ?'),
  createDepartment:    db.prepare('INSERT INTO departments (hospital_code, name, type) VALUES (?, ?, ?)'),
  updateDepartment:    db.prepare('UPDATE departments SET name = ? WHERE id = ?'),
  deleteDepartment:    db.prepare('UPDATE departments SET active = 0 WHERE id = ?'),
  // Create a location if it does not exist for the clinic (re-activates a deleted one and deactivates stale locations)
  ensureLocation:      {
    run(hospitalCode, name) {
      db.prepare("UPDATE departments SET active = 0 WHERE hospital_code = ? AND type = 'location' AND name != ?").run(hospitalCode, name);
      return db.prepare("INSERT INTO departments (hospital_code, name, type) VALUES (?, ?, 'location') ON CONFLICT(hospital_code, name, type) DO UPDATE SET active = 1").run(hospitalCode, name);
    }
  },

  // Settings
  getSetting:          db.prepare('SELECT value FROM settings WHERE key=?'),
  setSetting:          db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)'),
};

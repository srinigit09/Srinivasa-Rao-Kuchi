'use strict';

/**
 * Panic Alarm Server - BACKGROUND SERVER (no windows, no tray, no questions).
 *
 * Started at computer start-up by a Windows scheduled task running as SYSTEM (see core-run.cmd), before anybody logs on,
 * so the alarm system is back by itself after every restart, shutdown and Windows update. Runs the same server.js as the
 * tray app, with the same database and settings (C:\ProgramData\PanicAlarmServer).
 *
 * Exit codes (core-run.cmd): 3 = deliberately stopped by an admin (do not start again), anything else = start again.
 */
const fs   = require('fs');
const path = require('path');

const shared = require('./headless-shared');

const EXIT_STOPPED = 3;
const DATA = shared.sharedDataDir();

// Same property files the tray app reads (next to the exe)
try {
  const dotenv = require('dotenv');
  const execDir = path.dirname(process.execPath);
  for (const name of ['server.env', 'bootstrap.env']) {
    const p = path.join(execDir, name);
    if (fs.existsSync(p)) dotenv.config({ path: p });
  }
} catch { /* optional */ }

try { fs.mkdirSync(DATA, { recursive: true }); } catch { /* reported below when it matters */ }
if (!process.env.LOG_DIR) process.env.LOG_DIR = path.join(DATA, 'logs');
const eventLog = require('./event-log');

let version = '';
try { version = require('./package.json').version; } catch { /* dev */ }
eventLog.info('core_launched', { pid: process.pid, version });

// A crash in one request must never take the alarm system down
process.on('uncaughtException', (err) => {
  console.error('[Core] Uncaught exception:', err);
  eventLog.error('uncaught_exception', { message: err && err.message });
});
process.on('unhandledRejection', (reason) => {
  console.error('[Core] Unhandled rejection:', reason);
  eventLog.error('unhandled_rejection', { message: reason && reason.message ? reason.message : String(reason) });
});
process.on('exit', () => shared.clearRuntime());

function leave(code, event) {
  if (event) eventLog.info(event, { code });
  process.exit(code);
}

// The scheduled task checks every minute: while an admin's stop is in force this must stay silent (no log line per minute)
if (shared.isDeliberatelyStopped()) leave(EXIT_STOPPED);

// A new installation (first start after an install / upgrade) with existing data: a person at the tray app decides
// between keeping the data and starting fresh, and that must happen while nothing has the database open.
// - silent install, or the installation is older than a few minutes (the computer restarted since): keep the data at once
// - interactive install: wait for the tray app of the person who just finished the installer
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const WIZARD_GRACE_MS = 3 * 60 * 1000;     // time for the installing person to reach the Finish button
const DECISION_MAX_MS = 30 * 60 * 1000;    // never wait longer than this for an answer
async function waitForInstallDecision() {
  const stamp = shared.getBuildStamp(process.execPath, path.join(path.dirname(process.execPath), 'resources'));
  if (!stamp || shared.isInstallSeen(stamp)) return;
  const dbFile = process.env.DB_PATH || path.join(DATA, 'data', 'panic_alarm.db');
  if (fs.existsSync(dbFile) && !shared.takeSkipDecision()) {
    const installedAt = shared.installTimeOf(stamp);
    const graceEnds = installedAt ? installedAt + WIZARD_GRACE_MS : 0;
    const startedWaiting = Date.now();
    if (graceEnds > Date.now() || shared.isDecisionPending()) eventLog.info('core_waiting_install_decision');
    while (!shared.isInstallSeen(stamp)) {
      if (Date.now() - startedWaiting >= DECISION_MAX_MS) break;
      if (Date.now() > graceEnds && !shared.isDecisionPending()) break;   // nobody is answering: keep the data
      await sleep(2000);
    }
    if (!shared.isInstallSeen(stamp)) eventLog.info('core_install_decision_default_keep');
  }
  shared.markInstallSeen(stamp);
}

global.__restartServerApp = () => {
  eventLog.info('core_restart_requested');
  setTimeout(() => process.exit(0), 300);   // core-run.cmd starts it again
};
global.__stopServerApp = () => {
  eventLog.info('core_stop_requested');
  shared.setStopFlag(true);
  setTimeout(() => process.exit(EXIT_STOPPED), 300);
};
// The port is often still held for a few seconds by the previous run (reboot / update / crash restart) or by the tray
// app of a signed-in user. Nobody is there to answer a dialog: leave and be started again, until the port is free.
global.__onServerPortError = (busyPort) => {
  eventLog.warn('core_port_busy', { port: busyPort });
  setTimeout(() => process.exit(0), 15000);
};

(async () => {
  await waitForInstallDecision();
  if (shared.isDeliberatelyStopped()) leave(EXIT_STOPPED);

  if (process.env.PORT) process.env.PORT = String(parseInt(process.env.PORT, 10) || 0);
  if (!process.env.HOST) process.env.HOST = '0.0.0.0';
  if (!process.env.DB_PATH) {
    const dbDir = path.join(DATA, 'data');
    fs.mkdirSync(dbDir, { recursive: true });
    process.env.DB_PATH = path.join(dbDir, 'panic_alarm.db');
  }

  let mod;
  try {
    mod = require('./server');
  } catch (e) {
    // e.g. database too new / not upgradable: say why in the log and do not restart-loop on it
    eventLog.error('core_start_failed', { code: e.code || 'ERR', message: e.message });
    console.error('[Core] Server could not start:', e.message);
    if (e.code === 'DB_TOO_NEW' || e.code === 'DB_MIGRATION_FAILED' || e.code === 'DB_BACKUP_FAILED') {
      setTimeout(() => process.exit(EXIT_STOPPED), 100);
      return;
    }
    process.exit(1);
  }

  const publish = () => {
    const a = mod.server.address();
    if (a && a.port) shared.writeRuntime({ port: a.port, localHost: mod.getLocalHost() });
  };
  mod.server.on('listening', publish);   // fires again whenever the admin moves the server to another address / port
  if (mod.server.listening) publish();

  // Back to "active" by itself when an admin had started the server before: no password, nobody at the computer
  mod.restoreActiveState();
  eventLog.info('core_ready', { active: mod.getServerLoggedIn() });
})();

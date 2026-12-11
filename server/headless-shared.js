'use strict';

/**
 * Pieces shared by the background server (server-headless.js) and the tray app (server-main.js).
 *
 * The background server runs from boot with no user logged on (Windows Task Scheduler, SYSTEM account), so the
 * clinic's alarm system is up after every restart / shutdown / Windows update without anybody touching anything.
 * The tray app, when a person is logged on, only attaches to it.
 */
const fs   = require('fs');
const os   = require('os');
const path = require('path');

// Same folder the tray app uses for the database, license and logs (per computer, not per user).
// PANIC_ALARM_DATA_DIR exists for testing only.
function sharedDataDir() {
  if (process.env.PANIC_ALARM_DATA_DIR) return process.env.PANIC_ALARM_DATA_DIR;
  if (process.platform === 'win32') return path.join(process.env.ProgramData || process.env.ALLUSERSPROFILE || 'C:\\ProgramData', 'PanicAlarmServer');
  if (process.platform === 'darwin') return '/Users/Shared/PanicAlarmServer';
  return '/var/lib/panic-alarm-server';
}

const RUNTIME_FILE = () => path.join(sharedDataDir(), 'core-runtime.json');
const STOP_FLAG    = () => path.join(sharedDataDir(), 'core-stopped.flag');
// Written by the installer when the boot-time task is set up: tells the tray app that a background server is expected
const ENABLED_FILE = () => path.join(sharedDataDir(), 'core-enabled');
const SEEN_FILE    = () => path.join(sharedDataDir(), 'seen-install-id');
// Present while a person at the tray app is answering "keep data or start fresh" after an install
const PENDING_FILE = () => path.join(sharedDataDir(), 'core-decision-pending');

// ── Build stamp: changes on EVERY (re)install, even of the same installer ───────
// execPath / resourcesDir are passed in because the background server runs in plain Node mode,
// where Electron's process.resourcesPath does not exist.
function getBuildStamp(execPath, resourcesDir) {
  try {
    const f = path.join(resourcesDir, 'install-id');
    const id = fs.readFileSync(f, 'utf8').trim();
    if (!id) return null;
    // Windows keeps old file times for re-created files (NTFS tunneling), so use the uninstaller the installer
    // writes fresh each time; elsewhere use the stamp file's creation time.
    let t = 0;
    if (process.platform === 'win32') {
      try {
        const dir  = path.dirname(execPath);
        const unin = fs.readdirSync(dir).find(n => /^Uninstall .*\.exe$/i.test(n));
        if (unin) t = Math.max(fs.statSync(path.join(dir, unin)).mtimeMs, fs.statSync(path.join(dir, unin)).birthtimeMs);
      } catch { /* fall through */ }
    }
    // The Windows installer writes a new install-stamp on every run: the most reliable "this is a new install" signal
    try { const s = fs.readFileSync(path.join(resourcesDir, 'install-stamp'), 'utf8').trim(); if (s) return `${id}:${s}`; } catch { /* older install / not Windows */ }
    if (!t) { const st = fs.statSync(f); t = st.birthtimeMs || st.mtimeMs; }
    return `${id}:${Math.floor(t)}`;
  } catch { return null; }   // dev mode
}

// When the installer ran (ms since epoch), from the FILETIME it wrote into install-stamp; 0 when unknown
function installTimeOf(stamp) {
  try {
    const ft = BigInt(String(stamp).split(':').pop());
    const ms = Number(ft / 10000n) - 11644473600000;
    return ms > 0 && ms <= Date.now() + 60000 ? ms : 0;
  } catch { return 0; }
}
// A silent installation has nobody to ask: the installer leaves this marker and the data is kept
const SKIP_FILE = () => path.join(sharedDataDir(), 'core-skip-decision');
function takeSkipDecision() {
  try { if (fs.existsSync(SKIP_FILE())) { fs.unlinkSync(SKIP_FILE()); return true; } } catch { /* ignore */ }
  return false;
}

function isInstallSeen(stamp) {
  try { return fs.readFileSync(SEEN_FILE(), 'utf8').trim() === stamp; } catch { return false; }
}
function markInstallSeen(stamp) {
  try { fs.mkdirSync(sharedDataDir(), { recursive: true }); fs.writeFileSync(SEEN_FILE(), stamp, 'utf8'); } catch { /* best effort */ }
}
function setDecisionPending(on) {
  try {
    if (on) { fs.mkdirSync(sharedDataDir(), { recursive: true }); fs.writeFileSync(PENDING_FILE(), new Date().toISOString()); }
    else if (fs.existsSync(PENDING_FILE())) fs.unlinkSync(PENDING_FILE());
  } catch { /* best effort */ }
}
// A marker left behind by a tray app that crashed must not hold the server back for ever
function isDecisionPending() {
  try { return Date.now() - fs.statSync(PENDING_FILE()).mtimeMs < 30 * 60 * 1000; } catch { return false; }
}

// ── Deliberate stop ────────────────────────────────────────────────────────────
// Written only by an admin's explicit "stop". Valid until the computer restarts (or 12 hours, whichever is first),
// so a forgotten stop can never leave the clinic without alarms for good.
const STOP_MAX_AGE_MS = 12 * 60 * 60 * 1000;
function isDeliberatelyStopped() {
  try {
    const st = fs.statSync(STOP_FLAG());
    const bootedAt = Date.now() - os.uptime() * 1000;
    return st.mtimeMs > bootedAt && Date.now() - st.mtimeMs < STOP_MAX_AGE_MS;
  } catch { return false; }
}
function setStopFlag(on) {
  try {
    if (on) { fs.mkdirSync(sharedDataDir(), { recursive: true }); fs.writeFileSync(STOP_FLAG(), new Date().toISOString()); }
    else if (fs.existsSync(STOP_FLAG())) fs.unlinkSync(STOP_FLAG());
  } catch { /* best effort */ }
}

// ── Runtime info (where the running background server listens) ─────────────────
function writeRuntime(info) {
  try {
    fs.mkdirSync(sharedDataDir(), { recursive: true });
    const tmp = RUNTIME_FILE() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ ...info, pid: process.pid, at: new Date().toISOString() }));
    fs.renameSync(tmp, RUNTIME_FILE());
  } catch { /* best effort */ }
}
function readRuntime() {
  try {
    const j = JSON.parse(fs.readFileSync(RUNTIME_FILE(), 'utf8'));
    return j && j.port > 0 ? j : null;
  } catch { return null; }
}
function clearRuntime() { try { fs.unlinkSync(RUNTIME_FILE()); } catch { /* not there */ } }

function isCoreEnabled() { try { return fs.existsSync(ENABLED_FILE()); } catch { return false; } }

module.exports = {
  sharedDataDir, getBuildStamp, installTimeOf, takeSkipDecision, isInstallSeen, markInstallSeen, setDecisionPending, isDecisionPending,
  isDeliberatelyStopped, setStopFlag,
  writeRuntime, readRuntime, clearRuntime, isCoreEnabled,
};

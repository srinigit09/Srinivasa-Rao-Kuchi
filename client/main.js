'use strict';

const { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, screen, dialog, powerMonitor, Notification, shell, globalShortcut } = require('electron');
const brand = require('./brand');
const path   = require('path');
const fs     = require('fs');
const { io } = require('socket.io-client');

// ── Notification Helper ───────────────────────────────────────────────────────
let lastNotificationType = null;
function showNotification(title, message) {
  try {
    if (Notification.isSupported()) {
      new Notification({
        title: title || 'Panic Alarm',
        body: message || '',
        icon: path.join(__dirname, 'assets', 'icon.png'),
        silent: false,
      }).show();
    }
  } catch (e) {
    console.warn('[Notify] Failed to display notification:', e.message);
  }
}
function notifyClientUser(type, title, message) {
  if (lastNotificationType === type) return;
  lastNotificationType = type;
  showNotification(title, message);
}

// ── Server-down reminders (PER OS USER) ───────────────────────────────────────
// Stored in this OS user's own profile folder (userData), NOT the shared config, so each person
// who logs in to this PC decides for themselves. Default: ON.
const REMINDER_INTERVAL_MS = 180 * 1000;   // 3 min: a normal server restart/reconnect finishes before the first repeat
const USER_PREFS_FILE = path.join(app.getPath('userData'), 'client-prefs.json');
function getUserPrefs() {
  try { return { remindersEnabled: true, ...JSON.parse(fs.readFileSync(USER_PREFS_FILE, 'utf8')) }; }
  catch { return { remindersEnabled: true }; }
}
// ── Alarm-button colour / solid (PER OS USER, same file) ─────────────────────
// Every OS user keeps their own choice until they change it; a user with no choice yet gets green.
function saveUserPrefs(patch) {
  try {
    fs.mkdirSync(path.dirname(USER_PREFS_FILE), { recursive: true });
    fs.writeFileSync(USER_PREFS_FILE, JSON.stringify({ ...getUserPrefs(), ...patch }, null, 2), 'utf8');
  } catch (e) { console.warn('[Prefs] Could not save user preferences:', e.message); }
}
function userButtonPrefs() {
  const p = getUserPrefs();
  const idx = Number.isInteger(p.alertButtonColour) && p.alertButtonColour >= 0 && p.alertButtonColour <= 6 ? p.alertButtonColour : 3;
  return { alertButtonColour: idx, alertButtonSolid: p.alertButtonSolid === true };
}
// Config as the button/settings should see it: shared settings + THIS user's button look.
function withUserButtonPrefs(config) { return config ? { ...config, ...userButtonPrefs(), osUser: osUserName() } : config; }
// Windows/macOS user signed in on THIS PC, sent to the server so the logs read e.g. Doctor(srini)
function osUserName() {
  try { return String(require('os').userInfo().username || '').slice(0, 40); } catch { return ''; }
}
// Never let one user's look leak into the shared (all-users) config file.
function withoutButtonPrefs(config) {
  if (!config) return config;
  const { alertButtonColour, alertButtonSolid, ...rest } = config;
  return rest;
}
function setRemindersEnabled(enabled) {
  try {
    fs.mkdirSync(path.dirname(USER_PREFS_FILE), { recursive: true });
    fs.writeFileSync(USER_PREFS_FILE, JSON.stringify({ ...getUserPrefs(), remindersEnabled: !!enabled }, null, 2), 'utf8');
  } catch (e) { console.warn('[Prefs] Could not save user preferences:', e.message); }
  if (!enabled) stopReminders();
  else if (reminderMessage) startReminders(reminderTitle, reminderMessage);   // still down → resume
}

let reminderTimer = null;
let reminderTitle = '';
let reminderMessage = '';   // non-empty while the alarm system is unavailable
function startReminders(title, message) {
  reminderTitle = title; reminderMessage = message;
  if (reminderTimer || !getUserPrefs().remindersEnabled) return;   // already running / switched off
  reminderTimer = setInterval(() => {
    if (!getUserPrefs().remindersEnabled || !reminderMessage) return stopReminders();
    if (shell && shell.beep) shell.beep();
    showNotification(reminderTitle, reminderMessage);
  }, REMINDER_INTERVAL_MS);
}
function stopReminders() {
  if (reminderTimer) { clearInterval(reminderTimer); reminderTimer = null; }
}
function clearReminders() {   // server is back — forget the outage entirely
  reminderTitle = ''; reminderMessage = '';
  stopReminders();
  flushClientEvents();
}

// ── Outage reports to the server log ──────────────────────────────────────────
// A down server cannot receive anything, so events are queued here and sent once it is reachable.
const pendingClientEvents = [];
let outageSince = null;
function markOutageStart() {
  if (!outageSince) outageSince = new Date().toISOString();
}
function queueClientEvent(type, detail) {
  if (pendingClientEvents.length >= 20) pendingClientEvents.shift();
  pendingClientEvents.push({ type, detail, at: new Date().toISOString() });
}
let flushing = false;
async function flushClientEvents() {
  const cfg = loadConfig();
  if (!cfg || !cfg.serverUrl || !cfg.token) return;
  if (outageSince) {
    queueClientEvent('server_unreachable');
    pendingClientEvents[pendingClientEvents.length - 1].at = outageSince;
    outageSince = null;
  }
  if (flushing) return;
  flushing = true;
  try {
    while (pendingClientEvents.length) {
      const ev = pendingClientEvents[0];
      const resp = await fetch(`${cfg.serverUrl}/api/client/event`, {
        method : 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.token}` },
        body   : JSON.stringify({ type: ev.type, since: ev.at, until: new Date().toISOString(), detail: ev.detail }),
        signal : AbortSignal.timeout(3000),
      });
      if (resp.status === 429) { await new Promise(r => setTimeout(r, 1100)); continue; }   // server flood guard
      pendingClientEvents.shift();   // sent, or rejected for good (4xx) — don't retry forever
    }
  } catch { /* still unreachable — keep the queue, try again at the next recovery */ }
  flushing = false;
}

// ── Device-Based Shared Config Directory (Device-wide for all users) ──────────
// Files/folders created by one OS user must stay writable by every other OS user,
// otherwise a second user cannot save settings or re-register after the first user logs out.
function shareDir(dir) {
  try {
    if (process.platform === 'win32') {
      // *S-1-5-32-545 = BUILTIN\Users — Modify, inherited by files/sub-folders created later
      require('child_process').execFileSync('icacls', [dir, '/grant', '*S-1-5-32-545:(OI)(CI)M'],
        { timeout: 5000, stdio: 'ignore', windowsHide: true });
    } else {
      fs.chmodSync(dir, 0o777);
    }
  } catch (e) { console.warn('[Config] Could not open shared folder to all users:', e.message); }
}
function shareFile(file) {
  if (process.platform === 'win32') return;   // Windows: inherited from the folder ACL
  try { fs.chmodSync(file, 0o666); } catch { /* not the owner — mode was already set by its creator */ }
}
function writeShared(file, data) {
  try {
    fs.writeFileSync(file, data);
  } catch (e) {
    // File created by another OS user with a restrictive mode: the folder is open to everyone,
    // so replace the file instead of editing it in place.
    if (e.code !== 'EACCES' && e.code !== 'EPERM') throw e;
    fs.unlinkSync(file);
    fs.writeFileSync(file, data);
  }
  shareFile(file);
}
function ensureSharedDir(sharedDir) {
  const existed = fs.existsSync(sharedDir);
  if (!existed) fs.mkdirSync(sharedDir, { recursive: true });
  // Windows: ACL is set once (installer / first creation). Unix: re-apply every launch to repair old folders.
  if (!existed || process.platform !== 'win32') shareDir(sharedDir);
  const testFile = path.join(sharedDir, `.perm_test_${process.pid}`);   // unique: another user's client may test at the same time
  fs.writeFileSync(testFile, '1');
  fs.unlinkSync(testFile);
  return sharedDir;
}

function getSharedConfigDir() {
  let sharedDir;
  if (process.platform === 'win32') {
    // Windows: C:\ProgramData\PanicAlarmClient (accessible to all Windows users on this device)
    const progData = process.env.ProgramData || process.env.ALLUSERSPROFILE || 'C:\\ProgramData';
    sharedDir = path.join(progData, 'PanicAlarmClient');
  } else if (process.platform === 'darwin') {
    // macOS: /Users/Shared/PanicAlarmClient (accessible to all macOS users without root)
    sharedDir = '/Users/Shared/PanicAlarmClient';
  } else {
    // Linux: /var/lib/panic-alarm-client or fallback
    sharedDir = '/var/lib/panic-alarm-client';
  }
  try {
    return ensureSharedDir(sharedDir);
  } catch (e) {
    // The folder may have been created by the first OS user with an ACL that only lets that user write.
    // The registration inside it is still READABLE by everyone: keep using it. Falling back to the private
    // userData folder would hide the registration and show this user the registration form.
    try {
      fs.accessSync(path.join(sharedDir, 'panic-alarm-config.json'), fs.constants.R_OK);
      console.warn('[Config] Shared folder is read-only for this user, using it read-only:', e.message);
      return sharedDir;
    } catch { /* no readable registration there */ }
    console.warn('[Config] Shared folder not writable, using userData fallback:', e.message);
    return app.getPath('userData');
  }
}

const CONFIG_DIR        = getSharedConfigDir();
const CONFIG_FILE       = path.join(CONFIG_DIR, 'panic-alarm-config.json');
const LAST_SERVER_FILE  = path.join(CONFIG_DIR, 'last-server-url');   // survives config wipe
const LAST_HINT_FILE    = path.join(CONFIG_DIR, 'last-server-hint');  // serverUrl|hospitalCode
const SEEN_INSTALL_FILE = path.join(CONFIG_DIR, 'seen-install-id');   // tracks last seen install stamp

// Ensure config dir exists, migrate per-user legacy data if present, and seed hint
function initConfigDir() {
  if (!fs.existsSync(CONFIG_DIR)) fs.mkdirSync(CONFIG_DIR, { recursive: true });

  // Migrate legacy per-user config from app.getPath('userData') to device-wide CONFIG_DIR
  try {
    const userDir = app.getPath('userData');
    if (userDir !== CONFIG_DIR && fs.existsSync(userDir)) {
      const userConfigFile = path.join(userDir, 'panic-alarm-config.json');
      if (fs.existsSync(userConfigFile) && !fs.existsSync(CONFIG_FILE)) {
        fs.copyFileSync(userConfigFile, CONFIG_FILE);
        shareFile(CONFIG_FILE);
      }
      const userDeviceId = path.join(userDir, 'device-id');
      const sharedDeviceId = path.join(CONFIG_DIR, 'device-id');
      if (fs.existsSync(userDeviceId) && !fs.existsSync(sharedDeviceId)) {
        fs.copyFileSync(userDeviceId, sharedDeviceId);
        shareFile(sharedDeviceId);
      }
    }
  } catch (err) {
    console.warn('[Config] Migration check notice:', err.message);
  }

  // Seed last-server-hint from .bak if hint file doesn't exist yet
  if (!fs.existsSync(LAST_HINT_FILE)) {
    const bakFile = CONFIG_FILE + '.bak';
    try {
      const bak = JSON.parse(fs.readFileSync(bakFile, 'utf8'));
      if (bak.serverUrl) {
        const hint = JSON.stringify({ serverUrl: bak.serverUrl, hospitalCode: bak.hospitalCode || '' });
        writeShared(LAST_HINT_FILE, hint);
        writeShared(LAST_SERVER_FILE, bak.serverUrl);
      }
    } catch { /* no bak — first ever install */ }
  }

  // Remove legacy installed-version file if present
  const legacyVer = path.join(CONFIG_DIR, 'installed-version');
  if (fs.existsSync(legacyVer)) fs.unlinkSync(legacyVer);
}

// ── Windows Firewall rule verification (Requirement 7) ────────────────────────
function ensureWindowsFirewallRule() {
  if (process.platform !== 'win32' || !app.isPackaged) return;
  try {
    const { exec } = require('child_process');
    const exe = process.execPath;
    exec(`netsh advfirewall firewall show rule name="Panic Alarm Client"`, (err, stdout) => {
      if (err || !stdout.includes('Panic Alarm Client')) {
        exec(`netsh advfirewall firewall add rule name="Panic Alarm Client" dir=in action=allow program="${exe}" enable=yes profile=any`, () => {});
        exec(`netsh advfirewall firewall add rule name="Panic Alarm Client Outbound" dir=out action=allow program="${exe}" enable=yes profile=any`, () => {});
      }
    });
  } catch {}
}

/**
 * Detect whether this is a fresh installation or just a reopen.
 *
 * How it works:
 *   - At build time, afterPack.js stamps a unique UUID into resources/install-id
 *     inside the packaged app bundle. This file IS replaced on every reinstall.
 *   - On first launch after any install we read that UUID and save it to
 *     userData/seen-install-id (which survives reopens but NOT reinstalls,
 *     because userData persists across reopens).
 *   - Wait — userData is NOT wiped by the installer, so seen-install-id also
 *     survives reinstall. The key is: resources/install-id CHANGES each build
 *     (new UUID), so comparing the two reveals a reinstall.
 *
 * Returns true if this is a fresh install (config should be wiped).
 */
function isFreshInstall() {
  // The build-time UUID is identical when the same installer is run twice, so the stamp also
  // includes the file's creation time — it is new every time the installer writes the file.
  const currentId = getBuildStamp();
  if (!currentId) return false;  // dev mode / no stamp → treat as reopen

  let seenId = null;
  try { seenId = fs.readFileSync(SEEN_INSTALL_FILE, 'utf8').trim(); } catch { /* not yet written */ }

  if (seenId === currentId) return false;  // same install — just a reopen

  // New install-id → fresh install. Save it so subsequent reopens pass through.
  try {
    if (!fs.existsSync(CONFIG_DIR)) fs.mkdirSync(CONFIG_DIR, { recursive: true });
    writeShared(SEEN_INSTALL_FILE, currentId);
  } catch (e) { console.warn('[Config] Could not record install id:', e.message); }
  return true;
}

/** Fresh install = full reset: registration, saved server address, device identity. */
function wipeConfigForFreshInstall() {
  for (const f of [CONFIG_FILE, CONFIG_FILE + '.bak', LAST_SERVER_FILE, LAST_HINT_FILE, KNOWN_SERVER_FILE,
                   path.join(CONFIG_DIR, 'device-id')]) {
    try { fs.unlinkSync(f); } catch { /* already gone */ }
  }
}

function loadConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); }
  catch { return null; }
}
function saveConfig(cfg) {
  if (!fs.existsSync(CONFIG_DIR)) fs.mkdirSync(CONFIG_DIR, { recursive: true });
  writeShared(CONFIG_FILE, JSON.stringify(cfg, null, 2));
  // Persist server hint so it survives future config wipes
  if (cfg.serverUrl) {
    writeShared(LAST_SERVER_FILE, cfg.serverUrl);
    const hint = JSON.stringify({ serverUrl: cfg.serverUrl, hospitalCode: cfg.hospitalCode || '' });
    writeShared(LAST_HINT_FILE, hint);
  }
}
function getLastServerHint() {
  try {
    const raw = fs.readFileSync(LAST_HINT_FILE, 'utf8').trim();
    return JSON.parse(raw);   // { serverUrl, hospitalCode }
  } catch {
    // Fall back to plain last-server-url file
    try { return { serverUrl: fs.readFileSync(LAST_SERVER_FILE, 'utf8').trim(), hospitalCode: '' }; }
    catch { return null; }
  }
}

// A server found through 127.0.0.1 / localhost (client on the server's own PC) is replaced by the address the
// server itself reports (its LAN IP), so this client shows the same address as every other client.
// Falls back to the loopback URL if the server does not report a usable address.
async function toServerLanUrl(url) {
  let u;
  try { u = new URL(url); } catch { return url; }
  if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost' && u.hostname !== '[::1]') return url;
  try {
    const r = await fetch(`${url}/api/public/server-info`, { signal: AbortSignal.timeout(1200) });
    if (!r.ok) return url;
    const info = await r.json();
    if (!info || typeof info.serverIp !== 'string' || !/^\d{1,3}(\.\d{1,3}){3}$/.test(info.serverIp)) return url;
    const port = Number(info.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return url;
    const lan = `http://${info.serverIp}:${port}`;
    const h = await fetch(`${lan}/health`, { signal: AbortSignal.timeout(1200) });
    return h.ok ? lan : url;
  } catch { return url; }
}

async function discoverServerUrl() {
  // 1. Check saved hint or config
  const hint = getLastServerHint();
  if (hint && hint.serverUrl) {
    try {
      const r = await fetch(`${hint.serverUrl}/health`, { signal: AbortSignal.timeout(1200) });
      if (r.ok) return { ...hint, serverUrl: await toServerLanUrl(hint.serverUrl) };
    } catch {}
  }
  // 2. Auto-discover server on local/intranet ports
  const localCandidates = [
    'http://127.0.0.1:5000', 'http://localhost:5000',
    'http://127.0.0.1:8080', 'http://127.0.0.1:65357',
    'http://127.0.0.1:8000', 'http://127.0.0.1:3000'
  ];
  for (const u of localCandidates) {
    try {
      const r = await fetch(`${u}/health`, { signal: AbortSignal.timeout(600) });
      if (r.ok) {
        return { serverUrl: await toServerLanUrl(u), hospitalCode: hint?.hospitalCode || '' };
      }
    } catch {}
  }
  return hint || null;
}
function getOrCreateDeviceId() {
  const f = path.join(CONFIG_DIR, 'device-id');
  if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8').trim();
  const id = require('crypto').randomUUID();
  if (!fs.existsSync(CONFIG_DIR)) fs.mkdirSync(CONFIG_DIR, { recursive: true });
  writeShared(f, id);
  return id;
}
// ── Following the server when its address changes ─────────────────────────────
// The server sends its id and every address it can be reached on over the socket the client is already connected
// to. The client remembers them. When the connection is lost for a while, it probes those addresses and moves to
// one whose /health answers with the SAME server id - so a changed server IP does not need a visit to every
// client computer. Addresses are plain IPv4 http(s) URLs only. Note: the id is not a secret (/health shows it), so
// this is a convenience for a trusted network, not protection against someone who controls the network.
const KNOWN_SERVER_FILE = path.join(CONFIG_DIR, 'server-addresses.json');
let knownServer = null;
try { knownServer = JSON.parse(fs.readFileSync(KNOWN_SERVER_FILE, 'utf8')); } catch { /* none yet */ }
let lastConnectedAt = Date.now();   // last time the socket to the server was up
const FOLLOW_AFTER_MS = 20 * 1000;  // a normal server restart is over by then; only a longer outage makes the client look around
let followBusy = false;
let lastFollowTry = 0;

function cleanServerUrls(list) {
  const out = [];
  for (const u of Array.isArray(list) ? list.slice(0, 20) : []) {
    try {
      const p = new URL(String(u));
      if (p.protocol !== 'http:' && p.protocol !== 'https:') continue;
      if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(p.hostname)) continue;   // the server only advertises IP addresses
      out.push(`${p.protocol}//${p.host}`);
    } catch { /* not a URL */ }
  }
  return [...new Set(out)];
}
// Which address should this client use after the server announced its addresses?  Returns the URL to switch to,
// or '' when the saved one must stay.
//   - the saved address is one of the announced ones -> keep it
//   - anything else (127.0.0.1, localhost, an old IP) -> the first announced address. Every client, including the one
//     on the server's own PC, therefore shows the same server address.
function chooseServerUrl(currentUrl, urls) {
  const list = cleanServerUrls(urls);
  if (!list.length) return '';
  let cur;
  try { cur = new URL(currentUrl); } catch { return list[0]; }
  if (list.includes(`${cur.protocol}//${cur.host}`)) return '';
  return list[0];
}
function rememberServerAddresses(p) {
  if (!p || typeof p.serverId !== 'string' || p.serverId.length < 8 || p.serverId.length > 64) return;
  const urls = cleanServerUrls(p.urls);
  if (!urls.length) return;
  knownServer = { serverId: p.serverId, urls };
  try { writeShared(KNOWN_SERVER_FILE, JSON.stringify(knownServer)); } catch { /* best effort */ }
}
async function findServerAt(urls, serverId) {
  for (const u of urls) {
    try {
      const r = await fetch(`${u}/health`, { signal: AbortSignal.timeout(1500) });
      if (!r.ok) continue;
      const d = await r.json().catch(() => ({}));
      if (d && d.serverId === serverId) return u;
    } catch { /* not reachable */ }
  }
  return null;
}
// The server may have moved to an address it never advertised (a brand-new IP). Look on this computer's own
// private /24 networks - the same ones as the known server addresses - on the port(s) the server used.
// Only a host whose /health reports the SAME server id is accepted. Slow and noisy, so rarely and only after an outage.
let lastScan = 0;
async function scanForServer(cfgUrl, serverId) {
  if (Date.now() - lastScan < 60 * 1000) return null;
  lastScan = Date.now();
  const isPrivate = (ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
  const prefixes = new Set();
  const ports = new Set();
  try {
    for (const list of Object.values(require('os').networkInterfaces())) {
      for (const a of list || []) {
        if (a.family === 'IPv4' && !a.internal && isPrivate(a.address)) { prefixes.add(a.address.split('.').slice(0, 3).join('.')); }
      }
    }
  } catch { /* no interface list */ }
  for (const u of [cfgUrl, ...(knownServer ? knownServer.urls : [])]) {
    try { const p = new URL(u); ports.add(p.port || '80'); if (isPrivate(p.hostname)) prefixes.add(p.hostname.split('.').slice(0, 3).join('.')); } catch { /* skip */ }
  }
  const targets = [];
  for (const pre of prefixes) for (const port of ports) for (let i = 1; i < 255; i++) {
    targets.push(`http://${pre}.${i}:${port}`);
  }
  for (let i = 0; i < targets.length; i += 48) {
    const hits = await Promise.all(targets.slice(i, i + 48).map(async (u) => {
      try {
        const r = await fetch(`${u}/health`, { signal: AbortSignal.timeout(800) });
        const d = r.ok ? await r.json().catch(() => ({})) : {};
        return d && d.serverId === serverId ? u : null;
      } catch { return null; }
    }));
    const hit = hits.find(Boolean);
    if (hit) return hit;
  }
  return null;
}
// This computer's own IPv4 addresses (never loopback)
function ownIPv4s() {
  const out = [];
  try {
    for (const list of Object.values(require('os').networkInterfaces())) {
      for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(a.address);
    }
  } catch { /* no interface list */ }
  return out;
}
const isThisPc = (host) => host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || ownIPv4s().includes(host);

// The saved address is this very computer (client and server installed together) but nothing answers there any
// more - typically the server was reinstalled and now listens on another of this PC's addresses. A server answering on
// one of THIS computer's own addresses is accepted even though its id is new (a reinstalled server has a new id).
async function findServerOnThisPc(cfgUrl) {
  let port = '5000';
  try { port = new URL(cfgUrl).port || '80'; } catch { /* default */ }
  for (const ip of ownIPv4s()) {
    for (const p of new Set([port, '5000'])) {
      const u = `http://${ip}:${p}`;
      if (u === cfgUrl) continue;
      try {
        const r = await fetch(`${u}/health`, { signal: AbortSignal.timeout(1200) });
        const d = r.ok ? await r.json().catch(() => ({})) : {};
        if (d && d.status === 'ok' && typeof d.serverId === 'string') return u;
      } catch { /* nothing there */ }
    }
  }
  return null;
}

// Returns true when the saved address was changed. force = the user asked ("Find Server Now"): no waiting period.
async function followServerAddress(force) {
  if (followBusy || (!force && Date.now() - lastFollowTry < 10000)) return false;
  followBusy = true;
  lastFollowTry = Date.now();
  try {
    const cfg = loadConfig();
    if (!cfg || !cfg.serverUrl || !cfg.token) return false;
    let host = '';
    try { host = new URL(cfg.serverUrl).hostname; } catch { return false; }
    const onThisPc = isThisPc(host);
    if (!onThisPc && !/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return false;   // a name the admin typed on purpose is left alone
    let found = knownServer ? await findServerAt(knownServer.urls.filter(u => u !== cfg.serverUrl), knownServer.serverId) : null;
    if (!found && onThisPc) found = await findServerOnThisPc(cfg.serverUrl);
    if (!found && knownServer) { if (force) lastScan = 0; found = await scanForServer(cfg.serverUrl, knownServer.serverId); }
    if (!found || found === cfg.serverUrl) return false;
    const old = cfg.serverUrl;
    cfg.serverUrl = found;
    saveConfig(cfg);
    console.log(`[Address] Server moved: ${old} -> ${found}`);
    showNotification('Panic Alarm — server address updated', `The server is now at ${found} (was ${old}). Updated automatically.`);
    if (settingsWindow && !settingsWindow.isDestroyed()) {
      settingsWindow.webContents.send('client-config', withUserButtonPrefs(cfg));
    }
    if (setupWindow && !setupWindow.isDestroyed()) {
      setupWindow.webContents.send('client-config', withUserButtonPrefs(cfg));
    }
    connectSocket(cfg);
    rebuildTrayMenu(cfg, false);
    return true;
  } finally {
    followBusy = false;
  }
}



// ── Keeping the stored registration in step with the server ───────────────────
// After "keep registration" on an upgrade, or after the server's database was reset, the saved clinic/token may no
// longer exist on the server. Checked every time the client connects:
//   - the saved clinic is not on the server any more -> the registration is cleared and the registration form opens
//   - the clinic exists but the server rejects the saved token (401) -> the client registers again by itself with
//     the details it already has (same device id), so "Edit Details" and alarms keep working
let regBusy = false;
let lastRegCheck = 0;
// Why the registration form is open (shown on the form and in the tray menu). '' = nothing special.
let registrationNotice = '';
function registrationGone(reason) {
  console.log('[Registration] Saved clinic no longer exists on the server — clearing registration');
  registrationNotice = reason || 'This computer is no longer registered on the server. Register it again.';
  const old = loadConfig();
  for (const f of [CONFIG_FILE, CONFIG_FILE + '.bak', LAST_HINT_FILE]) { try { fs.unlinkSync(f); } catch { /* already gone */ } }
  // The server itself is fine - only the clinic is gone. Keep its address so the form is pre-filled.
  if (old && old.serverUrl) { try { writeShared(LAST_HINT_FILE, JSON.stringify({ serverUrl: old.serverUrl, hospitalCode: '' })); } catch { /* best effort */ } }
  showNotification('Panic Alarm — registration required', registrationNotice);
  if (socket) { socket.off(); socket.disconnect(); socket = null; }
  isServerReadyState = false;
  clearReminders();
  if (alarmButton && !alarmButton.isDestroyed()) alarmButton.close();
  if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.close();
  rebuildTrayMenu(null, false);
  if (!setupWindow || setupWindow.isDestroyed()) createSetupWindow();
  watchForRegistrationByAnotherUser();
}
// newServerUrl (optional): Edit User Details points at a DIFFERENT server address than the saved one. Then everything is
// checked/registered on that address, and nothing is saved or reconnected here - the caller saves it with the user's changes.
async function ensureRegistration(force, newServerUrl) {
  if (regBusy || (!force && Date.now() - lastRegCheck < 30 * 1000)) return { ok: false };
  regBusy = true;
  lastRegCheck = Date.now();
  try {
    const cfg = loadConfig();
    if (!cfg || !cfg.token || !cfg.serverUrl) return { ok: false };
    let url = cfg.serverUrl;
    if (newServerUrl) {
      try {
        const p = new URL(String(newServerUrl));
        if (p.protocol !== 'http:' && p.protocol !== 'https:') return { ok: false };
        url = `${p.protocol}//${p.host}`;
      } catch { return { ok: false }; }
    }
    const moved = url !== cfg.serverUrl;
    const hr = await fetch(`${url}/api/public/hospitals`, { signal: AbortSignal.timeout(5000) });
    if (!hr.ok) return { ok: false };
    const list = await hr.json().catch(() => null);
    if (!Array.isArray(list)) return { ok: false };
    const code = String(cfg.hospitalCode || '').toUpperCase();
    if (!list.some(h => String(h.hospital_code || '').toUpperCase() === code)) {
      if (!moved) {
        registrationGone(list.length === 0
          ? 'The server has no clinic yet. Ask the administrator to create the clinic in the Admin UI, then register this computer.'
          : `Clinic ${code} no longer exists on the server (${url}). Register this computer again.`);
      }
      return { ok: false, gone: true };
    }

    const me = await fetch(`${url}/api/client/me`, { headers: { Authorization: `Bearer ${cfg.token}` }, signal: AbortSignal.timeout(5000) });
    if (me.status !== 401) return { ok: true };

    const reg = await fetch(`${url}/api/client/register`, {
      method : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body   : JSON.stringify({ hospital_code: code, room_number: cfg.room_number, role: cfg.role, device_id: cfg.deviceId, department: cfg.department || null }),
      signal : AbortSignal.timeout(8000),
    });
    if (reg.status === 404) { if (!moved) registrationGone(`Clinic ${code} could not be found on the server (${url}). Register this computer again.`); return { ok: false, gone: true }; }
    if (!reg.ok) return { ok: false };
    const d = await reg.json().catch(() => ({}));
    if (!d || !d.token) return { ok: false };
    const fresh = { ...cfg, token: d.token, clientName: d.clientName || cfg.clientName, hospitalCode: d.hospitalCode || cfg.hospitalCode };
    if (moved) return { ok: true, refreshed: true, config: { ...fresh, serverUrl: url } };
    saveConfig(fresh);
    console.log('[Registration] Saved token was rejected — registered again automatically');
    connectSocket(fresh);
    if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.webContents.send('client-config', fresh);
    return { ok: true, refreshed: true };
  } catch {
    return { ok: false };
  } finally {
    regBusy = false;
  }
}

// ── Window refs ────────────────────────────────────────────────────────────────
let setupWindow    = null;   // first-run wizard (closes after setup)
let alarmButton    = null;   // floating round ALERT button (all roles)
let alertPopup     = null;   // alert notification popup (all roles)
let settingsWindow = null;   // tray → My Details
let activeAlarmData = null;  // currently active alarm payload
let tray           = null;
let socket         = null;   // Socket.IO connection in main process
let isQuitting     = false;  // true once the user has quit — suppresses disconnect dialog
let isServerReadyState = false; // true when server has reported authenticated ready state
let lastPeerStatus = { serverUnavailable: true, totalOnline: 0, receiversAvailable: 0 };   // latest peer & server status

// ── Single instance lock — prevents multiple tray icons ──────────────────────
// Identifies THIS build/install (read once at startup, so a running old process keeps its old id
// even after the installer has replaced the files on disk).
function getBuildStamp() {
  try {
    const f = path.join(process.resourcesPath, 'install-id');
    const id = fs.readFileSync(f, 'utf8').trim();
    if (!id) return null;
    // Must change on EVERY (re)install, even of the same installer. Windows keeps old file
    // times for re-created files (NTFS tunneling), so use the uninstaller the installer
    // writes fresh each time; elsewhere use the stamp file's creation time.
    let t = 0;
    if (process.platform === 'win32') {
      try {
        const dir  = path.dirname(process.execPath);
        const unin = fs.readdirSync(dir).find(n => /^Uninstall .*\.exe$/i.test(n));
        if (unin) t = Math.max(fs.statSync(path.join(dir, unin)).mtimeMs, fs.statSync(path.join(dir, unin)).birthtimeMs);
      } catch { /* fall through */ }
    }
    // The Windows installer writes a new install-stamp on every run: the most reliable "this is a new install" signal
    try { const s = fs.readFileSync(path.join(process.resourcesPath, 'install-stamp'), 'utf8').trim(); if (s) return `${id}:${s}`; } catch { /* older install / not Windows */ }
    if (!t) { const st = fs.statSync(f); t = st.birthtimeMs || st.mtimeMs; }
    return `${id}:${Math.floor(t)}`;
  } catch { return null; }   // dev mode
}
const MY_BUILD_STAMP = getBuildStamp();

// Launches made by the system itself (Run key, Startup shortcut, watchdog) carry one of these flags
const AUTOSTART_FLAGS = ['--autostart', '--watchdog'];
const isAutomaticLaunch = (argv) => Array.isArray(argv) && argv.some(a => AUTOSTART_FLAGS.includes(a));
const PROCESS_STARTED_AT = Date.now();
// Nobody is sitting at the computer right after boot / logon: no question may ever wait for an answer then.
// Flag = launched by the system (new installs). Uptime = same situation for entries written by older installs.
const isUnattendedLaunch = () => isAutomaticLaunch(process.argv) || require('os').uptime() < 600;

const gotLock = app.requestSingleInstanceLock({ buildStamp: MY_BUILD_STAMP });
if (!gotLock) {
  // Another instance is already running — quit this one immediately.
  // If that instance is an OLDER build it will notice and restart itself with the new code.
  if (app.dock) app.dock.hide();
  app.exit(0);
}
app.on('second-instance', (_event, _argv, _cwd, additionalData) => {
  // A newer build was launched while this old one was still running in the tray:
  // restart so the freshly installed code is the one that runs.
  const otherStamp = additionalData && additionalData.buildStamp;
  if (otherStamp && otherStamp !== MY_BUILD_STAMP) {
    console.log('[App] Newer build detected — restarting');
    isQuitting = true;
    app.relaunch();
    app.quit();
    return;
  }

  // A duplicate start by the system (Run key + Startup shortcut + watchdog all fire at boot / logon) must never
  // open a window; neither may one that arrives while this copy is still starting up.
  if (isAutomaticLaunch(_argv) || Date.now() - PROCESS_STARTED_AT < 60000) return;

  const config = loadConfig();
  if (!config || !config.token) {
    // Unconfigured — show setup wizard
    if (setupWindow && !setupWindow.isDestroyed()) {
      setupWindow.show(); setupWindow.focus(); setupWindow.moveTop();
    } else {
      createSetupWindow();
    }
    return;
  }

  // Configured client: clicking application icon brings Panic Alarm button to top
  if (!alarmButton || alarmButton.isDestroyed()) {
    createAlarmButton(config);
  } else {
    alarmButton.show();
    alarmButton.setAlwaysOnTop(true, 'screen-saver');
    alarmButton.focus();
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
//  SOCKET.IO — runs in main process, no renderer window needed
// ═══════════════════════════════════════════════════════════════════════════════
function connectSocket(config) {
  if (socket) {
    socket.off();          // remove all listeners before disconnecting to prevent spurious events
    socket.disconnect();
    socket = null;
  }

  if (!config.serverUrl || !config.token) {
    console.error('[Socket] Cannot connect — missing serverUrl or token in config');
    return;
  }

  console.log('[Socket] Connecting to', config.serverUrl);
  socket = io(config.serverUrl, {
    transports        : ['websocket', 'polling'],
    reconnection      : true,
    reconnectionAttempts: Infinity,
    reconnectionDelay : 2000,
    reconnectionDelayMax: 5000,
    timeout           : 10000,
    auth              : { token: config.token },
  });
  socket.on('connect', () => {
    console.log('[Socket] Connected to server transport');
    lastConnectedAt = Date.now();
    ensureRegistration().catch(() => {});   // clinic removed / token rejected on the server? fixes itself

    socket.emit('join', {
      hospitalCode: (config.hospitalCode || '').toUpperCase(),
      userName    : config.user_name || config.role,
      deviceId    : config.deviceId,
      osUser      : osUserName(),
      ackCapable  : true,   // this client confirms every alarm it displays (lets the server report real delivery)
    });
  });

  // The server tells us every address it can be reached on: used to follow it if its IP changes later
  socket.on('server_addresses', (p) => {
    lastConnectedAt = Date.now();
    rememberServerAddresses(p);
    if (p && Array.isArray(p.urls) && p.urls.length > 0) {
      const currentCfg = loadConfig();
      const newPrimary = currentCfg && currentCfg.serverUrl ? chooseServerUrl(currentCfg.serverUrl, p.urls) : '';
      if (newPrimary) {
        console.log(`[Socket] Syncing server URL: ${currentCfg.serverUrl} -> ${newPrimary}`);
        currentCfg.serverUrl = newPrimary;
        saveConfig(currentCfg);
        if (settingsWindow && !settingsWindow.isDestroyed()) {
          settingsWindow.webContents.send('client-config', withUserButtonPrefs(currentCfg));
        }
        if (setupWindow && !setupWindow.isDestroyed()) {
          setupWindow.webContents.send('client-config', withUserButtonPrefs(currentCfg));
        }
      }
    }
  });

  socket.on('server_url_changed', (data) => {
    if (!data || !data.newUrl) return;
    console.log(`[Socket] Server URL changed event received: ${data.oldUrl} -> ${data.newUrl}`);
    const currentCfg = loadConfig();
    const target = currentCfg ? (chooseServerUrl(currentCfg.serverUrl, Array.isArray(data.urls) && data.urls.length ? data.urls : [data.newUrl]) || '') : '';
    if (currentCfg && target) {
      currentCfg.serverUrl = target;
      saveConfig(currentCfg);
      showNotification('Panic Alarm — Server Address Updated', `The Panic Alarm Server address updated to ${target}. Connected automatically.`);
      if (settingsWindow && !settingsWindow.isDestroyed()) {
        settingsWindow.webContents.send('client-config', withUserButtonPrefs(currentCfg));
      }
      if (setupWindow && !setupWindow.isDestroyed()) {
        setupWindow.webContents.send('client-config', withUserButtonPrefs(currentCfg));
      }
      setTimeout(() => {
        connectSocket(currentCfg);
      }, 500);
    }
  });

  socket.on('peer_status', (data) => {
    lastPeerStatus = {
      ...(data || {}),
      serverUnavailable: false,
      serverAwaitingLogin: !isServerReadyState,
    };
    if (alarmButton && !alarmButton.isDestroyed()) {
      alarmButton.webContents.send('peer-status', lastPeerStatus);
    }
  });

  socket.on('server_state', (state) => {
    console.log('[Socket] Server readiness state:', state);
    isServerReadyState = !!(state && state.ready);
    lastPeerStatus = {
      ...(lastPeerStatus || {}),
      serverUnavailable: false,
      serverAwaitingLogin: !isServerReadyState,
    };
    if (alarmButton && !alarmButton.isDestroyed()) {
      alarmButton.webContents.send('peer-status', lastPeerStatus);
    }
    if (isServerReadyState) {
      clearReminders();
      rebuildTrayMenu(config, 'connected');
      if (!alarmButton || alarmButton.isDestroyed()) {
        createAlarmButton(config);
      }
      // No popup on (re)connect — only record the state so a later failure is notified again
      lastNotificationType = 'connected';
    } else {
      rebuildTrayMenu(config, 'awaiting_login');
      notifyClientUser('awaiting_login', 'Server Awaiting Admin Login', 'Panic Alarm server is running but awaiting administrator sign-in.');
      startReminders('Panic Alarm NOT available', 'The Panic Alarm server is awaiting administrator sign-in. Alarms cannot be sent or received until it is ready.');
    }
  });

  socket.on('disconnect', (reason) => {
    markOutageStart();
    console.log(`[Socket] Disconnected from server (${reason}) — retrying automatically in background...`);
    isServerReadyState = false;
    lastPeerStatus = { serverUnavailable: true, totalOnline: 0, receiversAvailable: 0 };
    if (alarmButton && !alarmButton.isDestroyed()) {
      alarmButton.webContents.send('peer-status', lastPeerStatus);
    }
    rebuildTrayMenu(config, 'disconnected');
    if (shell && shell.beep) shell.beep();
    notifyClientUser('disconnected', 'Panic Alarm Server Unavailable', `Cannot connect to Panic Alarm Server at ${config.serverUrl}. Reconnecting automatically...`);
    startReminders('Panic Alarm NOT available', `Cannot reach the Panic Alarm Server at ${config.serverUrl}. Alarms cannot be sent or received. Still retrying...`);
  });

  socket.on('connect_error', (err) => {
    markOutageStart();
    console.log('[Socket] Connection attempt error:', err.message, '— will keep retrying...');
    isServerReadyState = false;
    lastPeerStatus = { serverUnavailable: true, totalOnline: 0, receiversAvailable: 0 };
    if (alarmButton && !alarmButton.isDestroyed()) {
      alarmButton.webContents.send('peer-status', lastPeerStatus);
    }
    rebuildTrayMenu(config, 'disconnected');
    notifyClientUser('disconnected', 'Panic Alarm Server Unavailable', `Panic Alarm Server at ${config.serverUrl} is currently unreachable. Reconnecting automatically in background...`);
    startReminders('Panic Alarm NOT available', `Cannot reach the Panic Alarm Server at ${config.serverUrl}. Alarms cannot be sent or received. Still retrying...`);
  });

  // ── This is the key event — show popup on every registered PC ────────────────
  socket.on('panic_alarm', (alarmData, ack) => {
    const reply = (ok) => { if (typeof ack === 'function') { try { ack({ ok }); } catch { /* socket gone */ } } };
    // The sender never gets a popup for its own alarm. All OS users on one PC share the same device
    // id but each runs its own client/connection, so the server's "skip the sender" only covers one
    // of them — ignore alarms that came from this device here.
    const myDeviceId = (loadConfig() || config).deviceId;
    if (alarmData.deviceId && myDeviceId && alarmData.deviceId === myDeviceId) {
      console.log('[Alarm] Ignoring alarm triggered from this device');
      return reply(false);
    }
    console.log('[Alarm] Received:', alarmData.triggeredBy, alarmData.locationLabel || alarmData.roomNumber);
    try {
      wakeScreenForAlarm();
      showAlertPopup(alarmData);
      // Confirm to the server ONLY if a person can really see the popup: not while this OS user's session
      // is in the background (another user switched in) or locked. Otherwise the sender would be told
      // "SENT OK" for an alarm nobody can see. The popup is still shown, for when the user returns.
      if (sessionHidden) console.log('[Alarm] This OS session is not on screen — NOT confirming delivery');
      reply(!sessionHidden);
    } catch (e) {
      console.error('[Alarm] Could not display alarm popup:', e.message);
      reply(false);
    }
  });

  socket.on('alarm_acknowledged', ({ alarmId, ackBy }) => {
    // Update the popup if it's showing the same alarm
    if (alertPopup && !alertPopup.isDestroyed()) {
      alertPopup.webContents.send('alarm-acked', { alarmId, ackBy });
    }
  });
}

// ═══════════════════════════════════════════════════════════════════════════════
//  WINDOWS
// ═══════════════════════════════════════════════════════════════════════════════

// ── First-run setup wizard ─────────────────────────────────────────────────────
function createSetupWindow() {
  setupWindow = new BrowserWindow({
    width: 500, height: Math.min(700, require('electron').screen.getPrimaryDisplay().workAreaSize.height - 40),
    useContentSize: true,   // the size is the page area; the Windows title bar and frame come on top
    resizable: false, center: true,
    title: 'Panic Alarm — New User Registration',
    show: true,
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false,
    },
  });
  setupWindow.setMenu(null);
  setupWindow.loadFile(path.join(__dirname, 'renderer', 'settings.html'));
  setupWindow.show();
  setupWindow.focus();
  setupWindow.moveTop();
  setupWindow.on('closed', () => { setupWindow = null; });
}

// ── Doctor: floating round red ALERT button ────────────────────────────────────
function createAlarmButton(config) {
  // Close existing button first — ensures only one ever exists
  if (alarmButton && !alarmButton.isDestroyed()) {
    alarmButton.close();
    alarmButton = null;
  }
  const { width: sw, height: sh } = screen.getPrimaryDisplay().workAreaSize;
  alarmButton = new BrowserWindow({
    width: 90, height: 90,
    x: sw - 106, y: sh - 106,
    frame: false, transparent: true,
    alwaysOnTop: true, resizable: false, skipTaskbar: true,
    title: 'PANIC ALARM',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false,
    },
  });
  alarmButton.setMenu(null);
  alarmButton.loadFile(path.join(__dirname, 'renderer', 'alarm_button.html'));
  alarmButton.webContents.once('did-finish-load', () => {
    alarmButton.webContents.send('client-config', withUserButtonPrefs(config));
    if (lastPeerStatus) {
      alarmButton.webContents.send('peer-status', lastPeerStatus);
    }
  });
  alarmButton.on('closed', () => {
    if (tooltipWindow && !tooltipWindow.isDestroyed()) tooltipWindow.hide();
    alarmButton = null;
    rebuildTrayMenu(loadConfig(), socket?.connected || false);
  });
}

// ── Screen saver / sleeping display ───────────────────────────────────────────
// A running screen saver is a full-screen window that would cover the popup, and a sleeping display shows
// nothing. A single harmless key press (F15, which no program uses) ends the screen saver and wakes the
// display, and the display is kept on while the alarm is open. This cannot reach the Windows LOCK screen:
// Windows draws that on a separate secure desktop that no normal program may paint on. While locked, the
// alarm is announced by sound and notification and the popup is waiting when the user unlocks.
let alarmPowerBlock = null;
function wakeScreenForAlarm() {
  try {
    const { powerSaveBlocker } = require('electron');
    if (alarmPowerBlock === null || !powerSaveBlocker.isStarted(alarmPowerBlock)) {
      alarmPowerBlock = powerSaveBlocker.start('prevent-display-sleep');
    }
  } catch (e) { console.warn('[Alarm] Could not keep the display on:', e.message); }
  if (process.platform === 'win32') {
    try {
      const vbs = path.join(process.resourcesPath || __dirname, 'wake.vbs');
      if (fs.existsSync(vbs)) {
        require('child_process').spawn('wscript.exe', ['//B', '//Nologo', vbs], { windowsHide: true, stdio: 'ignore' })
          .on('error', () => { /* best effort */ });
      }
    } catch { /* best effort */ }
  }
  if (sessionHidden) {   // locked / another user is on screen: make the alarm heard and noticed anyway
    if (shell && shell.beep) { shell.beep(); setTimeout(() => shell.beep(), 700); setTimeout(() => shell.beep(), 1400); }
    showNotification('PANIC ALARM', 'A panic alarm was received. Unlock the screen to see and acknowledge it.');
  }
}
function releaseAlarmPowerBlock() {
  try {
    const { powerSaveBlocker } = require('electron');
    if (alarmPowerBlock !== null && powerSaveBlocker.isStarted(alarmPowerBlock)) powerSaveBlocker.stop(alarmPowerBlock);
  } catch { /* ignore */ }
  alarmPowerBlock = null;
}

// ── Alert popup — shown when a panic alarm is received ────────────────────────
function showAlertPopup(alarmData) {
  activeAlarmData = alarmData;
  // If a popup is already open, just update it with the new alarm
  if (alertPopup && !alertPopup.isDestroyed()) {
    alertPopup.webContents.send('new-alarm', alarmData);
    alertPopup.show();
    alertPopup.focus();
    alertPopup.setAlwaysOnTop(true, 'screen-saver');
    alertPopup.moveTop();
    return;
  }

  const primary = screen.getPrimaryDisplay();

  alertPopup = new BrowserWindow({
    width: 580, height: 260, useContentSize: true,
    x: Math.round((primary.workAreaSize.width - 580) / 2),
    y: 20,
    frame: false, alwaysOnTop: true, resizable: false,
    skipTaskbar: false,
    title: 'PANIC ALARM',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false,
    },
  });
  alertPopup.setMenu(null);
  alertPopup.setAlwaysOnTop(true, 'screen-saver');
  alertPopup.loadFile(path.join(__dirname, 'renderer', 'alert_popup.html'));
  alertPopup.webContents.once('did-finish-load', () => {
    alertPopup.show();
    alertPopup.focus();
    alertPopup.setAlwaysOnTop(true, 'screen-saver');
    alertPopup.moveTop();
    alertPopup.webContents.send('new-alarm', alarmData);
  });
  alertPopup.on('closed', () => { alertPopup = null; activeAlarmData = null; releaseAlarmPowerBlock(); });
}

// ── Settings window (Edit My Profile) ────────────────────────────────────────
function createSettingsWindow() {
  if (settingsWindow && !settingsWindow.isDestroyed()) { settingsWindow.focus(); return; }
  const config = loadConfig();
  settingsWindow = new BrowserWindow({
    width: 500, height: Math.min(700, require('electron').screen.getPrimaryDisplay().workAreaSize.height - 40),
    useContentSize: true,   // the size is the page area; the Windows title bar and frame come on top
    resizable: false, center: true,
    title: 'Panic Alarm — User Details',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false,
    },
  });
  settingsWindow.setMenu(null);
  settingsWindow.loadFile(path.join(__dirname, 'renderer', 'settings.html'));
  settingsWindow.webContents.once('did-finish-load', () => {
    settingsWindow.webContents.send('client-config', config);
  });
  settingsWindow.on('closed', () => { settingsWindow = null; });
}

// ═══════════════════════════════════════════════════════════════════════════════
//  TRAY
// ═══════════════════════════════════════════════════════════════════════════════
function createTray(config) {
  // Destroy any existing tray first — prevents duplicate icons on re-launch
  if (tray) { try { tray.destroy(); } catch { /* already gone */ } tray = null; }
  if (process.platform === 'win32') {
    // Windows: use .ico — teal circle, visible in system tray
    tray = new Tray(path.join(__dirname, 'assets', 'icon.ico'));
  } else {
    // macOS: empty image + emoji label — single clean entry in menu bar
    tray = new Tray(nativeImage.createEmpty());
    tray.setTitle('🏥');
  }
  rebuildTrayMenu(config, false);

  tray.on('click', () => {
    const currentCfg = loadConfig();
    if (!currentCfg || !currentCfg.token) {
      if (!setupWindow || setupWindow.isDestroyed()) createSetupWindow();
      else { setupWindow.show(); setupWindow.focus(); }
      return;
    }
    // Left-clicking tray icon brings Panic Alarm button to top
    if (!alarmButton || alarmButton.isDestroyed()) {
      createAlarmButton(currentCfg);
    } else {
      alarmButton.show();
      alarmButton.setAlwaysOnTop(true, 'screen-saver');
      alarmButton.focus();
    }
  });

  tray.on('double-click', () => {
    createSettingsWindow();
  });
}

// ── Auto-reactivation and Watchdog (Windows & macOS) ───────────────────────────
const STOP_FLAG = process.platform === 'win32'
  ? path.join(process.env.LOCALAPPDATA || path.join(require('os').homedir(), 'AppData', 'Local'), 'PanicAlarm', 'client-stopped.flag')
  : path.join(require('os').homedir(), 'Library', 'Application Support', 'PanicAlarm', 'client-stopped.flag');

function setStopFlag(on) {
  if (!STOP_FLAG) return;
  try {
    if (on) {
      fs.mkdirSync(path.dirname(STOP_FLAG), { recursive: true });
      fs.writeFileSync(STOP_FLAG, new Date().toISOString());
    } else if (fs.existsSync(STOP_FLAG)) {
      fs.unlinkSync(STOP_FLAG);
    }
  } catch { /* best effort */ }
}
setStopFlag(false);   // every normal start clears a previous deliberate-quit marker

function scheduleAutoReactivate(delaySec = 180) {
  try {
    const { spawn } = require('child_process');
    const exe = process.execPath;
    if (!exe || !fs.existsSync(exe)) return;
    if (process.platform === 'win32') {
      const cmd = `timeout /t ${Math.max(10, delaySec)} /nobreak >nul && start "" "${exe}" --watchdog`;
      const child = spawn('cmd.exe', ['/d', '/c', cmd], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.unref();
    } else if (process.platform === 'darwin') {
      let target = exe;
      const match = exe.match(/^(.+\.app)\/Contents\/MacOS\//);
      if (match) target = match[1];
      const script = `sleep ${Math.max(10, delaySec)} && open -a "${target}" --args --watchdog`;
      const child = spawn('/bin/sh', ['-c', script], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
    }
  } catch (e) {
    console.warn('[AutoReactivate] Failed to schedule reactivate:', e.message);
  }
}

function setupMacWatchdog() {
  if (process.platform !== 'darwin') return;
  try {
    const homedir = require('os').homedir();
    const agentsDir = path.join(homedir, 'Library', 'LaunchAgents');
    const plistPath = path.join(agentsDir, 'com.hospital.panicalarmclient.watchdog.plist');
    fs.mkdirSync(agentsDir, { recursive: true });

    let appTarget = process.execPath;
    const match = appTarget.match(/^(.+\.app)\/Contents\/MacOS\//);
    if (match) appTarget = match[1];

    const flagPath = path.join(homedir, 'Library', 'Application Support', 'PanicAlarm', 'client-stopped.flag');
    const script = `
APP_NAME="PanicAlarmClient"
FLAG="${flagPath}"
if ! pgrep -x "$APP_NAME" > /dev/null 2>&1; then
  RESTART=1
  if [ -f "$FLAG" ]; then
    NOW=$(date +%s)
    MTIME=$(stat -f %m "$FLAG" 2>/dev/null || echo 0)
    DIFF=$((NOW - MTIME))
    if [ "$DIFF" -lt 180 ]; then
      RESTART=0
    else
      rm -f "$FLAG"
    fi
  fi
  if [ "$RESTART" -eq 1 ]; then
    open -a "${appTarget}" --args --watchdog 2>/dev/null || true
  fi
fi
`.trim();

    const plistContent = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.hospital.panicalarmclient.watchdog</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/sh</string>
    <string>-c</string>
    <string>${script.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')}</string>
  </array>
  <key>StartInterval</key>
  <integer>60</integer>
  <key>RunAtLoad</key>
  <false/>
</dict>
</plist>`;

    fs.writeFileSync(plistPath, plistContent, 'utf8');
    require('child_process').exec(`launchctl unload "${plistPath}" 2>/dev/null; launchctl load "${plistPath}" 2>/dev/null`, () => {});
  } catch (e) {
    console.warn('[Watchdog] Could not setup macOS LaunchAgent:', e.message);
  }
}

function quitWithConfirm() {
  if (app.focus) app.focus({ steal: true });
  const choice = dialog.showMessageBoxSync({
    type: 'warning',
    title: 'Panic Alarm Client',
    message: 'Quit Panic Alarm Client?',
    detail: 'While Panic Alarm is closed you cannot send or receive emergency alarms on this computer.\n\nFor safety, Panic Alarm will automatically reactivate in 3 minutes.',
    buttons: ['Keep Running', 'Quit'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  if (choice === 1) {
    scheduleAutoReactivate(180);
    setStopFlag(true);
    isQuitting = true;
    app.quit();
  }
}

function rebuildTrayMenu(config, state) {
  if (!tray) return;
  const isConnected = state === 'connected' || state === true;
  const isAwaitingLogin = state === 'awaiting_login';

  const statusLabel = isConnected
    ? '🟢 Connected & Active'
    : (isAwaitingLogin ? '🟡 Server Awaiting Admin Login' : '🔴 Server Unavailable (Retrying...)');

  const roleLabel = config
    ? (config.role === 'doctor' ? '👨‍⚕️ Doctor' : config.role === 'nurse' ? '🩺 Nurse' : '👤 Staff')
    : '';
  const roomField = config && config.role === 'doctor' ? 'Consulting Room'
    : config && config.role === 'nurse' ? 'Treatment Room' : '';
  const roomLine  = config ? (roomField ? `${roomField}: ${config.room_number || '—'}` : (config.room_number || '—')) : '';
  const serverInfo = config && config.serverUrl ? `Server: ${config.serverUrl}` : '⚠️ Server URL not set — open My Details';
  const items = config ? [
    { label: roleLabel, enabled: false },
    { label: roomLine, enabled: false },
    { label: `Clinic: ${config.clientName || config.hospitalCode}`, enabled: false },
    { label: serverInfo, enabled: false },
    { label: statusLabel, enabled: false },
    { type: 'separator' },
    { label: '✏️  Edit User Details', click: createSettingsWindow },
    {
      label: alarmButton && !alarmButton.isDestroyed()
        ? '🔴  Panic Alarm: ON (Click to focus)'
        : '▶  Show Panic Alarm',
      click: () => {
        if (!alarmButton || alarmButton.isDestroyed()) createAlarmButton(loadConfig());
        else { alarmButton.show(); alarmButton.focus(); }
      },
      enabled: true,
    },
    { type: 'separator' },
    { label: '🔄 Reconnect Now', click: () => { connectSocket(loadConfig()); } },
    {
      // Server reinstalled / moved to another address of this computer: look for it and switch to it
      label: '🔍 Find Server Now',
      click: async () => {
        const moved = await followServerAddress(true);   // tells the user itself when it switched
        if (moved) return;
        const c = loadConfig();
        let ok = false;
        try { ok = !!c && (await fetch(`${c.serverUrl}/health`, { signal: AbortSignal.timeout(2500) })).ok; } catch { /* unreachable */ }
        if (ok) { connectSocket(c); showNotification('Panic Alarm', `Server found at ${c.serverUrl}. Connecting...`); }
        else showNotification('Panic Alarm — server not found', 'No server answered. Check that the server is running, or enter its address in Edit User Details.');
      },
    },
    {
      label: 'Server-down reminders (this user)',
      type: 'checkbox',
      checked: getUserPrefs().remindersEnabled,
      click: (item) => { setRemindersEnabled(item.checked); },
    },
    { type: 'separator' },
    { label: 'About Us', click: () => brand.showAbout() },
    { label: 'Contact Us', click: () => brand.showContact() },
    { type: 'separator' },
    { label: 'Quit Panic Alarm', click: quitWithConfirm },
  ] : [
    { label: registrationNotice ? '⚠️ Panic Alarm — Registration Required' : '🚨 Panic Alarm — Setup Required', enabled: false },
    ...(registrationNotice ? [{ label: registrationNotice.length > 90 ? registrationNotice.slice(0, 87) + '...' : registrationNotice, enabled: false }] : []),
    { type: 'separator' },
    { label: '✏️  Edit User Details / Setup', click: () => {
        if (app.dock) app.dock.show();
        if (!setupWindow || setupWindow.isDestroyed()) createSetupWindow();
        else { setupWindow.show(); setupWindow.focus(); setupWindow.moveTop(); }
      }
    },
    { type: 'separator' },
    { label: 'About Us', click: () => brand.showAbout() },
    { label: 'Contact Us', click: () => brand.showContact() },
    { type: 'separator' },
    { label: 'Quit', click: quitWithConfirm },
  ];
  tray.setContextMenu(Menu.buildFromTemplate(items));
  tray.setToolTip(config
    ? `Panic Alarm — ${statusLabel} (${config.serverUrl || ''})`
    : 'Panic Alarm — Click to Setup');
}

// ═══════════════════════════════════════════════════════════════════════════════
//  IPC HANDLERS
// ═══════════════════════════════════════════════════════════════════════════════
ipcMain.handle('get-config',           () => withUserButtonPrefs(loadConfig()));
ipcMain.handle('get-peer-status',      () => lastPeerStatus);
ipcMain.handle('get-current-alarm',    () => activeAlarmData);
// Alert popup reports its content height so the window can fit it exactly
ipcMain.on('resize-alert', (_e, h) => {
  const height = Math.min(Math.max(Math.round(Number(h)) || 0, 150), 500);
  if (alertPopup && !alertPopup.isDestroyed()) alertPopup.setContentSize(580, height);
});
ipcMain.handle('get-device-id',        () => getOrCreateDeviceId());
ipcMain.handle('get-registration-notice', () => registrationNotice);
// Edit Details found the saved token rejected: register again silently, then the window retries
ipcMain.handle('refresh-registration', async (_, serverUrl) => {
  const r = await ensureRegistration(true, serverUrl);
  return { ok: !!r.ok, gone: !!r.gone, config: r.ok ? (r.config || withUserButtonPrefs(loadConfig())) : null };
});
ipcMain.handle('get-last-server-hint', async () => await discoverServerUrl());
ipcMain.handle('get-connection-status',() => ({ connected: socket?.connected || false }));

// Called by setup.html after successful registration
ipcMain.handle('setup-complete', (_, config) => {
  registrationNotice = '';
  saveConfig(config);
  if (setupWindow && !setupWindow.isDestroyed()) setupWindow.close();
  launchAfterSetup(config);  // hides dock inside
});

// Called by settings.html after saving changes
ipcMain.handle('settings-updated', (_, newConfig) => {
  newConfig = withoutButtonPrefs(newConfig);
  saveConfig(newConfig);
  rebuildTrayMenu(newConfig, socket?.connected || false);
  // Reconnect socket with new token
  connectSocket(newConfig);
  // Update alarm button if open
  if (alarmButton && !alarmButton.isDestroyed()) {
    alarmButton.webContents.send('client-config', withUserButtonPrefs(newConfig));
  }
  if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.close();
});

// Alert popup dismiss (called from alert_popup.html)
ipcMain.handle('dismiss-alert', () => {
  if (alertPopup && !alertPopup.isDestroyed()) alertPopup.close();
});

// The server accepted the press but NO other station received it. Deliberately SILENT here: no beep,
// no popup, no notification — the person in danger may have someone dangerous next to them. The user
// is told only by the short "NOT SENT!" text on the alarm button. The event is queued for the server log.
ipcMain.on('alarm-not-delivered', () => {
  queueClientEvent('alarm_not_delivered', 'Server reached, but no other station confirmed receiving the alarm');
});

// Alarm transmission failure (server unreachable) — equally silent; see above.
ipcMain.on('alarm-delivery-failed', () => {
  queueClientEvent('alarm_delivery_failed', 'Panic button press could not reach the server');
});

// Drag the frameless alarm button
ipcMain.on('move-alarm-window', (_, { dx, dy }) => {
  if (tooltipWindow && !tooltipWindow.isDestroyed()) tooltipWindow.hide();
  if (!alarmButton || alarmButton.isDestroyed()) return;
  const [x, y] = alarmButton.getPosition();
  alarmButton.setPosition(x + dx, y + dy);
});

// ── Floating Button Tooltip Window ─────────────────────────────────────────────
let tooltipWindow = null;
function createTooltipWindow() {
  if (tooltipWindow && !tooltipWindow.isDestroyed()) return tooltipWindow;
  tooltipWindow = new BrowserWindow({
    width: 320, height: 38,
    frame: false, transparent: true,
    alwaysOnTop: true, resizable: false, skipTaskbar: true,
    focusable: false, show: false,
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false,
    },
  });
  tooltipWindow.setMenu(null);
  tooltipWindow.setIgnoreMouseEvents(true);
  tooltipWindow.loadFile(path.join(__dirname, 'renderer', 'tooltip.html'));
  return tooltipWindow;
}

ipcMain.on('show-button-tooltip', (_e, text) => {
  if (!text || !alarmButton || alarmButton.isDestroyed()) {
    if (tooltipWindow && !tooltipWindow.isDestroyed()) tooltipWindow.hide();
    return;
  }
  const tip = createTooltipWindow();
  const btnBounds = alarmButton.getBounds();
  const primaryDisplay = screen.getDisplayMatching(btnBounds);
  const workArea = primaryDisplay.workArea;

  const tipW = 320;
  const tipH = 38;
  let tipX = Math.round(btnBounds.x + (btnBounds.width - tipW) / 2);
  let tipY = btnBounds.y - tipH - 4;

  if (tipY < workArea.y) {
    tipY = btnBounds.y + btnBounds.height + 4;
  }
  tipX = Math.max(workArea.x + 4, Math.min(tipX, workArea.x + workArea.width - tipW - 4));

  tip.setBounds({ x: tipX, y: tipY, width: tipW, height: tipH });
  tip.setAlwaysOnTop(true, 'screen-saver');
  tip.webContents.send('set-tooltip-text', text);
  tip.showInactive();
});

ipcMain.on('hide-button-tooltip', () => {
  if (tooltipWindow && !tooltipWindow.isDestroyed()) {
    tooltipWindow.hide();
  }
});

// ── Alert button colour ────────────────────────────────────────────────────────
const COLOUR_LABELS = [
  '🔴 Red', '🟠 Orange', '🟡 Yellow',
  '🟢 Green (default)', '🔵 Blue', '🟣 Purple', '⚫ Dark',
];

// Right-click on alarm button → colour picker + solid toggle + Quit
ipcMain.on('show-colour-menu', () => {
  if (!alarmButton || alarmButton.isDestroyed()) return;
  const { alertButtonColour: current, alertButtonSolid: solid } = userButtonPrefs();
  const menu = Menu.buildFromTemplate([
    {
      label: '🎨  Change Colour',
      submenu: COLOUR_LABELS.map((label, idx) => ({
        label,
        type   : 'radio',
        checked: idx === current,
        click  : () => {
          if (alarmButton && !alarmButton.isDestroyed()) {
            alarmButton.webContents.send('alert-colour-change', idx);
          }
        },
      })),
    },
    {
      label  : solid ? '◑  Solid (on) — click to make transparent' : '◑  Transparent (on) — click to make solid',
      type   : 'normal',
      click  : () => {
        if (alarmButton && !alarmButton.isDestroyed()) {
          alarmButton.webContents.send('alert-solid-change', !solid);
        }
      },
    },
    { type: 'separator' },
    { label: '✖  Quit Alarm Button', click: () => {
        if (alarmButton && !alarmButton.isDestroyed()) alarmButton.close();
      }
    },
  ]);
  menu.popup({ window: alarmButton });
});

// Persist colour selection from renderer
ipcMain.handle('set-alert-colour', (_, idx) => {
  if (!Number.isInteger(idx) || idx < 0 || idx > 6) return;
  saveUserPrefs({ alertButtonColour: idx });   // this OS user only
});

// Persist solid toggle from renderer
ipcMain.handle('set-alert-solid', (_, solid) => {
  saveUserPrefs({ alertButtonSolid: solid === true });   // this OS user only
});

// ═══════════════════════════════════════════════════════════════════════════════
//  AUTO-LAUNCH (login item) — silent, no macOS popup notification
// ═══════════════════════════════════════════════════════════════════════════════
function setAutoLaunch(enabled) {
  app.setLoginItemSettings({
    openAtLogin : enabled,
    args        : enabled ? ['--autostart'] : [],   // marks a start made by the system (no person present)

    // openAsHidden intentionally omitted — it triggers macOS "added to login items" popup
  });
}

// ═══════════════════════════════════════════════════════════════════════════════
//  LAUNCH
// ═══════════════════════════════════════════════════════════════════════════════
let reconnectWatchdogTimer = null;
function startReconnectWatchdog(config) {
  if (reconnectWatchdogTimer) clearInterval(reconnectWatchdogTimer);
  reconnectWatchdogTimer = setInterval(async () => {
    if (isQuitting) return;

    // The app was uninstalled / deleted while still running (e.g. dragged to the Trash on macOS):
    // stop completely — no more tray icon, button, reminders or notifications — and stop starting at login.
    if (app.isPackaged && !fs.existsSync(process.execPath)) {
      console.log('[App] Application files were removed — exiting');
      try { app.setLoginItemSettings({ openAtLogin: false }); } catch {}
      isQuitting = true;
      app.quit();
      return;
    }
    const currentConfig = loadConfig() || config;
    if (!currentConfig || !currentConfig.token || !currentConfig.serverUrl) return;

    // 1. Ensure socket stays connected
    if (socket && !socket.connected) {
      console.log('[Watchdog] Socket disconnected — connecting to server...');
      socket.connect();
      // Down for a while: the server may have moved to another address - look for it (same server id only)
      if (Date.now() - lastConnectedAt > FOLLOW_AFTER_MS) followServerAddress().catch(() => {});
    } else if (socket && socket.connected) {
      lastConnectedAt = Date.now();
    }

    // 2. Redundant HTTP health check: ensures instant auto-start as soon as server is ready
    try {
      const resp = await fetch(`${currentConfig.serverUrl}/health`, { signal: AbortSignal.timeout(1500) });
      if (resp.ok) {
        const data = await resp.json().catch(() => ({}));
        // Learn the server's id even if it never sent its address list (first run after an upgrade)
        if (data && typeof data.serverId === 'string' && (!knownServer || knownServer.serverId !== data.serverId)) {
          rememberServerAddresses({ serverId: data.serverId, urls: [currentConfig.serverUrl] });
        }
        if (data && data.serverReady && !isServerReadyState) {
          console.log('[Watchdog] Server ready detected via health probe — autostarting alarm button');
          isServerReadyState = true;
          clearReminders();
          rebuildTrayMenu(currentConfig, 'connected');
          if (!alarmButton || alarmButton.isDestroyed()) {
            createAlarmButton(currentConfig);
          }
          if (socket && !socket.connected) socket.connect();
        } else if (data && data.serverReady === false && isServerReadyState) {
          isServerReadyState = false;
          if (alarmButton && !alarmButton.isDestroyed()) alarmButton.close();
          rebuildTrayMenu(currentConfig, 'awaiting_login');
        }
      }
    } catch {
      // Server currently unreachable
    }

    // 3. Ensure Panic Alarm button automatically appears and stays on top whenever server is ready
    if (isServerReadyState) {
      if (!alarmButton || alarmButton.isDestroyed()) {
        console.log('[Watchdog] Autostarting Panic Alarm button...');
        createAlarmButton(currentConfig);
      } else {
        alarmButton.setAlwaysOnTop(true, 'screen-saver');
      }
    }
  }, 2500);
}

function launchAfterSetup(config) {
  setAutoLaunch(true);
  rebuildTrayMenu(config, false);
  if (!alarmButton || alarmButton.isDestroyed()) {
    createAlarmButton(config);
  }
  connectSocket(config);
  startReconnectWatchdog(config);
}

// Startup trace (shared folder): one line per launch, so "the client did not start for user X" can be diagnosed.
// Holds no secrets — only time, OS user name, process id and what the start did.
function startupTrace(what) {
  try {
    const f = path.join(CONFIG_DIR, 'client-startup.log');
    let old = '';
    try { old = fs.readFileSync(f, 'utf8'); } catch { /* first line */ }
    const lines = (old + `${new Date().toISOString()} user=${require('os').userInfo().username} pid=${process.pid} ${what}\n`).split('\n');
    writeShared(f, lines.slice(-200).join('\n'));
  } catch { /* diagnostics must never stop the app */ }
}
if (!gotLock) startupTrace('exit: another copy is already running for this user');

app.whenReady().then(() => {
  if (!gotLock) return;   // duplicate instance is quitting — must not touch config or create a tray
  initConfigDir();
  setupMacWatchdog();

  // Ctrl+F8 = same as clicking the PANIC button with the mouse (first press arms, second press sends).
  // Registered globally so it works even when the small button window does not have focus.
  try {
    const ok = globalShortcut.register('Control+F8', () => {
      if (alarmButton && !alarmButton.isDestroyed()) alarmButton.webContents.send('panic-hotkey');
    });
    if (!ok) console.warn('[Alarm] Ctrl+F8 shortcut could not be registered (already used by another program)');
  } catch (e) { console.warn('[Alarm] Ctrl+F8 shortcut registration failed:', e.message); }
  startupTrace(`started (configured=${!!(loadConfig() && loadConfig().token)})`);
  ensureWindowsFirewallRule();

  // Every (re)install / upgrade: if a registration from a previous install exists, the user chooses
  // to keep it (the client reconnects by itself) or start fresh (register again).
  const freshInstallLaunch = isFreshInstall();   // true only on the first launch after an install / upgrade
  // Only a person starting the app is asked. A start by the system (reboot, shutdown/restart, Windows update,
  // watchdog) keeps the registration so the alarm button is back by itself with no one to click anything.
  if (freshInstallLaunch && loadConfig() && !isUnattendedLaunch()) {
    const choice = dialog.showMessageBoxSync({
      type: 'question',
      title: 'Panic Alarm Client — Existing registration found',
      message: 'This computer is already registered from a previous installation.',
      detail: 'Keep registration (upgrade): the client reconnects to the same server by itself.\n\n' +
              'Start fresh: the registration, device identity and saved server address are cleared, and you register again.',
      buttons: ['Keep registration (upgrade)', 'Start fresh'],
      defaultId: 0, cancelId: 0, noLink: true,
    });
    if (choice === 1) wipeConfigForFreshInstall();
  }

  try {
    const config = loadConfig();
    if (config && config.token) {
      // Existing registration found — reopen, go straight to running
      createTray(config);
      launchAfterSetup(config);
    } else {
      // Fresh install or no config — show registration form
      createTray(null);
      createSetupWindow();
      watchForRegistrationByAnotherUser();
    }
    if (freshInstallLaunch && !isUnattendedLaunch()) {
      dialog.showMessageBox({
        type: 'info',
        title: 'Panic Alarm Client',
        message: 'Panic Alarm Client is Running',
        buttons: ['Ok'], noLink: true,
      });
    }
  } catch (e) {
    console.error('[App] Client failed to start:', e.message);
    startupTrace(`start failed: ${e.message}`);
    dialog.showMessageBox({
      type: 'error',
      title: 'Panic Alarm Client',
      message: 'Panic Alarm Client could not start.',
      detail: e.message || 'Unknown error',
      buttons: ['OK'], noLink: true,
    });
  }
});

// The registration is shared by every OS user on this PC. If this copy is waiting at the registration form
// and another OS user registers (or this user registers and the file appears), pick it up automatically:
// close the form and start running with the Alarm button — no second registration.
let registrationWatchTimer = null;
function watchForRegistrationByAnotherUser() {
  if (registrationWatchTimer) return;
  registrationWatchTimer = setInterval(() => {
    if (isQuitting) { clearInterval(registrationWatchTimer); registrationWatchTimer = null; return; }
    const cfg = loadConfig();
    if (!cfg || !cfg.token) return;
    clearInterval(registrationWatchTimer); registrationWatchTimer = null;
    if (socket) return;   // this copy already started itself (setup-complete)
    console.log('[App] Registration found (done by another user) — starting');
    if (setupWindow && !setupWindow.isDestroyed()) setupWindow.close();
    createTray(cfg);
    launchAfterSetup(cfg);
  }, 3000);
}

// Is this OS user's desktop currently out of sight? (fast user switching to another user, or screen locked)
let sessionHidden = false;
if (powerMonitor) {
  powerMonitor.on('lock-screen',   () => { sessionHidden = true;  console.log('[Session] locked / switched away'); });
  powerMonitor.on('unlock-screen', () => {
    sessionHidden = false; console.log('[Session] unlocked / back on screen');
    if (alertPopup && !alertPopup.isDestroyed()) { alertPopup.show(); alertPopup.setAlwaysOnTop(true, 'screen-saver'); alertPopup.moveTop(); }
  });
  powerMonitor.on('user-did-resign-active',  () => { sessionHidden = true;  });   // macOS fast user switching
  powerMonitor.on('user-did-become-active',  () => { sessionHidden = false; });
}

// Always On: Reconnect on system wake / unlock
if (powerMonitor) {
  powerMonitor.on('resume', () => {
    const config = loadConfig();
    if (config && socket && !socket.connected) {
      console.log('[App] System resumed from sleep — reconnecting socket');
      socket.connect();
    }
  });
  powerMonitor.on('unlock-screen', () => {
    const config = loadConfig();
    if (config && socket && !socket.connected) {
      console.log('[App] Screen unlocked — reconnecting socket');
      socket.connect();
    }
  });
}

// Global crash resilience & self-healing for Always-On operation
app.on('render-process-gone', (event, webContents, details) => {
  console.error('[Client Crash Guard] Renderer process crashed:', details.reason);
  const config = loadConfig();
  if (alarmButton && alarmButton.webContents === webContents) {
    alarmButton = null;
    if (isServerReadyState && config) {
      setTimeout(() => createAlarmButton(config), 600);
    }
  }
});

app.on('child-process-gone', (event, details) => {
  console.error('[Client Crash Guard] Child process exited:', details.reason);
});

process.on('uncaughtException', (err) => {
  console.error('[Client Crash Guard] Uncaught exception:', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[Client Crash Guard] Unhandled rejection:', reason);
});

// On macOS activate / click on icon
app.on('activate', () => {
  if (!app.isReady()) return;
  const config = loadConfig();
  if (!config || !config.token) {
    if (setupWindow && !setupWindow.isDestroyed()) {
      setupWindow.show(); setupWindow.focus(); setupWindow.moveTop();
    } else {
      createSetupWindow();
    }
    return;
  }
  if (!alarmButton || alarmButton.isDestroyed()) {
    createAlarmButton(config);
  } else {
    alarmButton.show();
    alarmButton.setAlwaysOnTop(true, 'screen-saver');
    alarmButton.focus();
  }
});

// Keep alive in tray even when all windows are closed
app.on('window-all-closed', () => { /* intentionally empty — stay in tray */ });

app.on('will-quit', () => { try { globalShortcut.unregisterAll(); } catch { /* ignore */ } });

app.on('before-quit', () => {
  isQuitting = true;              // prevent disconnect dialog when we initiated the quit
  if (socket) { socket.off(); socket.disconnect(); socket = null; }
});

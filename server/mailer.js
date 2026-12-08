'use strict';
/**
 * SMTP mail sending.
 *
 * Configuration comes from, in this order:
 *   1. The admin panel (Settings -> E-mail Setup). Stored in the database; the password is encrypted
 *      (AES-256-GCM, key derived from this computer's id), so the database alone cannot reveal it.
 *   2. Environment properties (server.env), as a fallback:
 *        SMTP_HOST   mail server host name              (required)
 *        SMTP_PORT   587 (STARTTLS, default) or 465 (TLS from the start)
 *        SMTP_SECURE true = TLS from the start (implied for port 465)
 *        SMTP_USER   login user name                    (optional: leave empty for a relay that needs no login)
 *        SMTP_PASS   login password                     (keep it out of version control)
 *        SMTP_FROM   sender address, e.g. "Panic Alarm <alerts@clinic.org>"  (defaults to SMTP_USER)
 *
 * TLS 1.2 or higher is always required and the server certificate is always verified.
 */
const crypto = require('crypto');
const nodemailer = require('nodemailer');
const googleOAuth = require('./google-oauth');

const MAX_RECIPIENTS = 5;
const KEYS = ['smtp_host', 'smtp_port', 'smtp_secure', 'smtp_user', 'smtp_pass_enc', 'smtp_from'];

let store = null;          // { get(key) -> string|null, set(key, value) }
let keyMaterial = null;    // () -> Buffer unique to this computer
let google = null;         // "Connect Gmail" (Sign in with Google), see google-oauth.js

/** Connects the mailer to the settings store. Call once at startup. opts.log = optional event log. */
function init(opts) {
  store = opts.store;
  keyMaterial = opts.keyMaterial;
  google = googleOAuth.create({ store, encrypt: encryptSecret, decrypt: decryptSecret, log: opts.log });
}
function getGoogle() { return google; }

// ── Password encryption ────────────────────────────────────────────────────────
function deriveKey() {
  let salt = store.get('smtp_key_salt');
  if (!salt) { salt = crypto.randomBytes(16).toString('hex'); store.set('smtp_key_salt', salt); }
  return Buffer.from(crypto.hkdfSync('sha256', keyMaterial(), Buffer.from(salt, 'hex'), 'panic-alarm-smtp-v1', 32));
}

function encryptSecret(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', deriveKey(), iv);
  const ct = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), ct.toString('base64')].join(':');
}

function decryptSecret(blob) {
  try {
    const [v, iv, tag, ct] = String(blob || '').split(':');
    if (v !== 'v1') return '';
    const d = crypto.createDecipheriv('aes-256-gcm', deriveKey(), Buffer.from(iv, 'base64'));
    d.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8');
  } catch { return ''; }   // wrong computer / damaged value: behave as "no password saved"
}

// ── Reading the configuration ──────────────────────────────────────────────────
const isGoogle = (host) => /(^|\.)(gmail|googlemail)\.com$/i.test(host || '');

function normalize(c) {
  const host = String(c.host || '').trim();
  const port = parseInt(c.port, 10);
  const secure = !!c.secure || port === 465;
  const user = String(c.user || '').trim();
  // Google shows App Passwords as "abcd efgh ijkl mnop": the spaces are not part of the password
  const pass = isGoogle(host) ? String(c.pass || '').replace(/\s+/g, '') : String(c.pass || '');
  const from = String(c.from || user).trim();
  return { host, port, secure, user, pass, from, source: c.source };
}

function readConfig() {
  if (store) {
    const host = (store.get('smtp_host') || '').trim();
    if (host) {
      return normalize({
        host, source: 'admin',
        port: store.get('smtp_port') || '587',
        secure: store.get('smtp_secure') === '1',
        user: store.get('smtp_user'),
        pass: decryptSecret(store.get('smtp_pass_enc')),
        from: store.get('smtp_from'),
      });
    }
  }
  const host = (process.env.SMTP_HOST || '').trim();
  return normalize({
    host, source: host ? 'server.env' : 'none',
    port: process.env.SMTP_PORT || '587',
    secure: /^(1|true|yes)$/i.test((process.env.SMTP_SECURE || '').trim()),
    user: process.env.SMTP_USER, pass: process.env.SMTP_PASS, from: process.env.SMTP_FROM,
  });
}

function isUsable(c) {
  return !!(c.host && c.from && Number.isInteger(c.port) && c.port > 0 && c.port < 65536 && !/[\r\n]/.test(c.from));
}
const googleReady = () => !!(google && google.isReady());
// "Connect Gmail" takes priority when it is connected; otherwise the SMTP settings are used
function isConfigured() { return googleReady() || isUsable(readConfig()); }

// Safe-to-show configuration (never the password or tokens)
function publicStatus() {
  const c = readConfig();
  const g = google ? google.status() : { available: false, connected: false, revoked: false, email: '', flow: { state: 'idle' } };
  return {
    configured: isConfigured(), method: googleReady() ? 'google' : (isUsable(c) ? 'smtp' : 'none'),
    source: c.source, host: c.host, port: Number.isInteger(c.port) ? c.port : 587,
    secure: c.secure, user: c.user, from: c.from, auth: !!c.user, hasPassword: !!c.pass,
    google: g,
  };
}

// ── E-mail address helpers ─────────────────────────────────────────────────────
const EMAIL_RE = /^[^\s@<>",;:\\]+@[^\s@<>",;:\\]+\.[^\s@<>",;:\\]+$/;
function isValidEmail(s) { return typeof s === 'string' && s.length <= 254 && EMAIL_RE.test(s); }

/** "a@x.com, b@y.com" -> ['a@x.com','b@y.com'] (valid, unique, at most MAX_RECIPIENTS; bad entries are skipped). */
function parseRecipients(text) {
  const out = [];
  for (const part of String(text || '').split(/[,;\s]+/)) {
    const e = part.trim();
    if (e && isValidEmail(e) && !out.includes(e.toLowerCase())) out.push(e.toLowerCase());
    if (out.length >= MAX_RECIPIENTS) break;
  }
  return out;
}

/** Strict version for saving: null when ANY entry is invalid or there are too many, else the clean list. */
function strictRecipients(text) {
  const parts = String(text || '').split(/[,;\s]+/).filter(Boolean);
  if (parts.length > MAX_RECIPIENTS || !parts.every(isValidEmail)) return null;
  return [...new Set(parts.map(p => p.toLowerCase()))];
}

function isValidFrom(s) {
  if (!s || /[\r\n]/.test(s) || s.length > 254) return false;
  if (isValidEmail(s)) return true;
  const m = /^[^<>"\r\n]{1,100}<([^<>\s]+)>$/.exec(s);
  return !!(m && isValidEmail(m[1]));
}

// ── Saving the configuration from the admin panel ──────────────────────────────
const HOST_RE = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;

/**
 * Validates form input. pass left blank keeps the saved password.
 * @returns {{error:string}|{config:object}}
 */
function validateInput(input) {
  const b = input || {};
  const host = String(b.host || '').trim();
  const port = parseInt(b.port, 10);
  const user = String(b.user || '').trim();
  const rawPass = b.pass === undefined || b.pass === null ? '' : String(b.pass);
  const from = String(b.from || '').trim() || user;
  if (!HOST_RE.test(host)) return { error: 'Enter the SMTP server name, for example smtp.gmail.com' };
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { error: 'Port must be a number from 1 to 65535 (usually 587)' };
  if (user && (!isValidEmail(user) && !/^[^\s\r\n]{1,254}$/.test(user))) return { error: 'The login user name is not valid' };
  if (/[\r\n]/.test(rawPass) || rawPass.length > 200) return { error: 'The password is not valid' };
  if (!isValidFrom(from)) return { error: 'Enter a valid "From" address, for example Panic Alarm <alerts@clinic.org>' };
  let pass = rawPass;
  if (user && !pass && store) pass = decryptSecret(store.get('smtp_pass_enc'));
  if (user && !pass) return { error: 'Enter the password (for Gmail use an App Password)' };
  if (!user) pass = '';
  return { config: normalize({ host, port, secure: !!b.secure, user, pass, from, source: 'admin' }) };
}

/** Saves a validated config; a blank host removes the admin-panel settings (server.env is used again). */
function saveInput(input) {
  if (!String((input || {}).host || '').trim()) {
    for (const k of KEYS) store.set(k, '');
    return { cleared: true };
  }
  const v = validateInput(input);
  if (v.error) return v;
  const c = v.config;
  store.set('smtp_host', c.host);
  store.set('smtp_port', String(c.port));
  store.set('smtp_secure', c.secure ? '1' : '0');
  store.set('smtp_user', c.user);
  store.set('smtp_pass_enc', c.pass ? encryptSecret(c.pass) : '');
  store.set('smtp_from', c.from);
  return { saved: true };
}

// ── Sending ────────────────────────────────────────────────────────────────────
function createTransporter(c) {
  return nodemailer.createTransport({
    host: c.host,
    port: c.port,
    secure: c.secure,
    requireTLS: !c.secure,                                  // STARTTLS is mandatory on non-TLS ports
    auth: c.user ? { user: c.user, pass: c.pass } : undefined,
    tls: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000,
  });
}

// Sends through the Gmail API (Connect Gmail). The message is built here, so it looks the same as an SMTP one.
async function sendViaGoogle({ to, subject, text, html, attachments }) {
  const from = `"Panic Alarm" <${google.email()}>`;
  const builder = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' });
  const built = await builder.sendMail({ from, to, subject: String(subject || '').replace(/[\r\n]+/g, ' ').slice(0, 200), text, html, attachments });
  return google.sendRaw(built.message);
}

/** opts.config: use this (normalized) SMTP configuration instead of the saved one (used by the test button). */
async function sendMail({ to, subject, text, html, attachments, config }) {
  if (!config && googleReady()) return sendViaGoogle({ to, subject, text, html, attachments });
  const c = config || readConfig();
  if (!isUsable(c)) {
    const e = new Error('SMTP is not configured');
    e.code = 'SMTP_NOT_CONFIGURED';
    throw e;
  }
  const transporter = createTransporter(c);
  try {
    return await transporter.sendMail({
      from: c.from, to, subject: String(subject || '').replace(/[\r\n]+/g, ' ').slice(0, 200), text, html, attachments,
    });
  } finally {
    transporter.close();
  }
}

/**
 * A short, safe explanation for the admin. Never includes server responses, host details or credentials.
 * Detailed errors stay in the event log (error code only).
 */
function describeError(e, c) {
  const conf = c || readConfig();
  const code = String((e && (e.code || e.responseCode)) || '');
  const msg = String((e && e.message) || '');
  if (code === 'SMTP_NOT_CONFIGURED') {
    return google && google.status().revoked
      ? 'Gmail access was removed. Open Settings → E-mail Setup and click Connect Gmail again.'
      : 'E-mail is not set up yet. Open Settings → E-mail Setup.';
  }
  if (code === 'GOOGLE_REVOKED') return 'Gmail access was removed or expired. Open Settings → E-mail Setup and click Connect Gmail again.';
  if (code === 'GOOGLE_NETWORK') return 'This computer could not reach Google. Check the internet connection.';
  if (code === 'GOOGLE_FORBIDDEN') return 'Google did not allow sending. Click Connect Gmail again and allow the permission to send e-mail.';
  if (code === 'GOOGLE_QUOTA') return 'Gmail\'s daily sending limit was reached. Try again later.';
  if (code === 'GOOGLE_API') return 'Gmail could not send the e-mail. Try again, or reconnect Gmail in E-mail Setup.';
  if (code === 'EAUTH' || /^53[0-9]$/.test(code)) {
    return isGoogle(conf.host)
      ? 'Gmail rejected the login. Use a Google App Password (not your normal Gmail password). 2-Step Verification must be on to create one.'
      : 'The mail server rejected the user name or password.';
  }
  if (code === 'EENVELOPE') return 'The mail server did not accept the recipient or sender address.';
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ALTNAME/i.test(code) || /certificate|self.signed/i.test(msg)) {
    return 'The mail server\'s security certificate could not be verified. Check the server name, or use a mail server with a valid certificate.';
  }
  if (code === 'ENOTFOUND' || code === 'EDNS') return 'The mail server name was not found. Check the spelling and this computer\'s internet connection.';
  if (/STARTTLS|TLS/i.test(code) || /STARTTLS|wrong version number|SSL routines/i.test(msg)) {
    return 'The secure (TLS) connection failed. Try port 587, or port 465 if the server needs TLS from the start.';
  }
  if (code === 'ECONNREFUSED' || code === 'ETIMEDOUT' || code === 'ECONNECTION' || code === 'ESOCKET' || code === 'ECONNRESET' || code === 'EHOSTUNREACH') {
    return 'Could not connect to the mail server. Check the server name and port (587 or 465), the internet connection and the firewall.';
  }
  return 'The e-mail could not be sent. Check the e-mail settings.';
}

module.exports = {
  init, getGoogle, isConfigured, publicStatus, isValidEmail, parseRecipients, strictRecipients,
  validateInput, saveInput, sendMail, describeError, MAX_RECIPIENTS,
};

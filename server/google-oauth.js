'use strict';
/**
 * "Connect Gmail" (Sign in with Google) for sending e-mail without an App Password.
 *
 * Flow (Google's "installed application" flow, RFC 8252):
 *   1. begin() starts a short-lived listener on 127.0.0.1 (random port, 5 minutes) and returns the Google
 *      sign-in URL. The admin opens it in a browser ON THE SERVER COMPUTER, picks the account and clicks Allow.
 *   2. Google redirects the browser to http://127.0.0.1:<port>/oauth2callback?code=...&state=...
 *   3. The code is exchanged (PKCE S256 + client secret) for a refresh token, which is stored ENCRYPTED.
 *   4. Mail is sent through the Gmail API with the narrow "gmail.send" scope. Access tokens are short-lived
 *      and refreshed automatically.
 *
 * The app's Google OAuth client ("Desktop app" type) is built in (google-client.js); GOOGLE_CLIENT_ID and
 * GOOGLE_CLIENT_SECRET in server.env override it. Google documents that a desktop app's secret is not confidential.
 */
const crypto = require('crypto');
const http = require('http');
const builtIn = require('./google-client');

const AUTH_URL  = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SEND_URL  = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
const SCOPES = `openid email ${SEND_SCOPE}`;
const FLOW_MS = 5 * 60 * 1000;
const HTTP_TIMEOUT_MS = 15000;

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function failure(code, message) { return Object.assign(new Error(message || code), { code }); }

/** HTTP call with a timeout; network problems become code GOOGLE_NETWORK. Bodies are never logged. */
async function request(url, init) {
  let res;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
  } catch {
    throw failure('GOOGLE_NETWORK', 'Could not reach Google');
  }
  let body = null;
  try { body = await res.json(); } catch { /* empty or non-JSON body */ }
  return { status: res.status, ok: res.ok, body: body || {} };
}

function form(obj) { return new URLSearchParams(obj).toString(); }

/**
 * @param {{store:{get:Function,set:Function}, encrypt:(s:string)=>string, decrypt:(s:string)=>string,
 *          log?:{info:Function,warn:Function,error:Function}}} deps
 */
function create({ store, encrypt, decrypt, log }) {
  const note = (level, event, fields) => { try { log && log[level](event, fields); } catch { /* logging never breaks sending */ } };
  const clientId = () => (process.env.GOOGLE_CLIENT_ID || builtIn.clientId || '').trim();
  const clientSecret = () => (process.env.GOOGLE_CLIENT_SECRET || builtIn.clientSecret || '').trim();
  const available = () => !!(clientId() && clientSecret());

  let flow = null;                      // the sign-in in progress: { server, timer, state, verifier, redirect }
  let flowResult = { state: 'idle' };   // idle | waiting | connected | error
  let cached = null;                    // { token, exp }

  const refreshToken = () => decrypt(store.get('google_refresh_enc'));
  const email = () => (store.get('google_email') || '').trim();
  const isReady = () => !!(available() && email() && refreshToken() && store.get('google_state') !== 'revoked');

  function endFlow() {
    if (!flow) return;
    clearTimeout(flow.timer);
    try { flow.server.close(); if (flow.server.closeAllConnections) flow.server.closeAllConnections(); } catch { /* already closed */ }
    flow = null;
  }

  // ── Step 1: start ────────────────────────────────────────────────────────────
  function begin() {
    if (!available()) return Promise.reject(failure('GOOGLE_NOT_AVAILABLE', 'Google sign-in is not available in this build'));
    endFlow();
    const state = b64url(crypto.randomBytes(24));
    const verifier = b64url(crypto.randomBytes(48));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());

    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => { handleCallback(req, res).catch(() => { try { res.end(); } catch { /* gone */ } }); });
      server.on('error', () => { endFlow(); reject(failure('GOOGLE_LISTEN', 'Could not start the sign-in listener')); });
      server.listen(0, '127.0.0.1', () => {
        const port = server.address().port;
        const redirect = `http://127.0.0.1:${port}/oauth2callback`;
        flow = { server, state, verifier, redirect, timer: setTimeout(() => {
          if (flowResult.state === 'waiting') flowResult = { state: 'error', error: 'The Google sign-in was not completed in time. Please try again.' };
          endFlow();
        }, FLOW_MS) };
        flow.timer.unref();
        flowResult = { state: 'waiting' };
        const url = AUTH_URL + '?' + form({
          client_id: clientId(), redirect_uri: redirect, response_type: 'code', scope: SCOPES,
          state, code_challenge: challenge, code_challenge_method: 'S256',
          access_type: 'offline', prompt: 'consent select_account',
        });
        resolve({ url });
      });
    });
  }

  // ── Step 2/3: the redirect from Google ──────────────────────────────────────
  function page(res, status, title, text) {
    res.writeHead(status, {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'", 'X-Content-Type-Options': 'nosniff',
    });
    res.end(`<!doctype html><meta charset="utf-8"><title>${esc(title)}</title>` +
      '<body style="font-family:system-ui,sans-serif;max-width:480px;margin:15vh auto;text-align:center;color:#1e293b">' +
      `<h2>${esc(title)}</h2><p>${esc(text)}</p></body>`);
  }

  async function handleCallback(req, res) {
    const f = flow;
    let u;
    try { u = new URL(req.url, 'http://127.0.0.1'); } catch { return page(res, 400, 'Invalid request', 'Please close this tab.'); }
    const hostOk = f && req.headers.host === `127.0.0.1:${f.server.address().port}`;   // blocks DNS-rebinding style requests
    if (!f || !hostOk || req.method !== 'GET' || u.pathname !== '/oauth2callback') return page(res, 404, 'Not found', 'Please close this tab.');

    const given = Buffer.from(u.searchParams.get('state') || '');
    const want = Buffer.from(f.state);
    if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) {
      return page(res, 400, 'Invalid request', 'This sign-in link is not valid. Please start again from Panic Alarm.');
    }
    const code = u.searchParams.get('code');
    if (u.searchParams.get('error') || !code) {
      flowResult = { state: 'error', error: 'Google sign-in was cancelled or refused. Click Connect Gmail to try again.' };
      page(res, 200, 'Not connected', 'Google sign-in was cancelled. You can close this tab and try again in Panic Alarm.');
      return endFlow();
    }
    try {
      const out = await exchange(code, f);
      flowResult = { state: 'connected', email: out.email };
      note('info', 'google_connected', {});
      page(res, 200, 'Gmail connected', 'You can close this tab and return to Panic Alarm.');
    } catch (e) {
      flowResult = { state: 'error', error: describeConnectError(e) };
      note('error', 'google_connect_failed', { code: e.code || 'ERR' });
      page(res, 200, 'Not connected', 'Something went wrong. You can close this tab and try again in Panic Alarm.');
    }
    endFlow();
  }

  function describeConnectError(e) {
    if (e.code === 'GOOGLE_NETWORK') return 'This computer could not reach Google. Check the internet connection and try again.';
    if (e.code === 'GOOGLE_SCOPE') return 'Google did not get permission to send e-mail. Click Connect Gmail again and tick the permission to send e-mail.';
    if (e.code === 'GOOGLE_NO_REFRESH') return 'Google did not return a long-term sign-in. Remove "Panic Alarm" at myaccount.google.com/permissions, then try again.';
    return 'Google refused the sign-in. Check the Google app settings (client ID and secret), then try again.';
  }

  async function exchange(code, f) {
    const r = await request(TOKEN_URL, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form({ code, client_id: clientId(), client_secret: clientSecret(), redirect_uri: f.redirect, grant_type: 'authorization_code', code_verifier: f.verifier }),
    });
    if (!r.ok) throw failure('GOOGLE_TOKEN', 'token exchange refused');
    const t = r.body;
    if (!String(t.scope || '').split(' ').includes(SEND_SCOPE)) throw failure('GOOGLE_SCOPE', 'send permission not granted');
    if (!t.refresh_token) throw failure('GOOGLE_NO_REFRESH', 'no refresh token');
    let addr = '';
    try {
      // The id_token comes straight from Google's token endpoint over TLS, so reading its claims is sufficient here
      const claims = JSON.parse(Buffer.from(String(t.id_token || '').split('.')[1] || '', 'base64').toString('utf8'));
      addr = String(claims.email || '').trim();
    } catch { /* handled below */ }
    if (!addr || /[\s<>",;\r\n]/.test(addr)) throw failure('GOOGLE_TOKEN', 'no account address');
    store.set('google_refresh_enc', encrypt(t.refresh_token));
    store.set('google_email', addr);
    store.set('google_state', 'ok');
    cached = { token: t.access_token, exp: Date.now() + Math.max(60, Number(t.expires_in) || 3000) * 1000 };
    return { email: addr };
  }

  // ── Using the connection ─────────────────────────────────────────────────────
  async function accessToken() {
    if (cached && cached.exp - 60000 > Date.now()) return cached.token;
    const rt = refreshToken();
    if (!rt) throw failure('GOOGLE_REVOKED', 'no saved sign-in');
    const r = await request(TOKEN_URL, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form({ client_id: clientId(), client_secret: clientSecret(), refresh_token: rt, grant_type: 'refresh_token' }),
    });
    if (!r.ok) {
      if (r.body && r.body.error === 'invalid_grant') {
        store.set('google_state', 'revoked');          // removed in the Google account, password changed, or token expired
        cached = null;
        note('warn', 'google_access_revoked', {});
        throw failure('GOOGLE_REVOKED', 'Google access was removed');
      }
      throw failure('GOOGLE_API', 'token refresh refused');
    }
    cached = { token: r.body.access_token, exp: Date.now() + Math.max(60, Number(r.body.expires_in) || 3000) * 1000 };
    return cached.token;
  }

  /** Sends a complete RFC 822 message (Buffer) through the Gmail API. */
  async function sendRaw(raw) {
    const call = (token) => request(SEND_URL, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw: b64url(raw) }),
    });
    let r = await call(await accessToken());
    if (r.status === 401) { cached = null; r = await call(await accessToken()); }
    if (!r.ok) {
      const reason = r.body && r.body.error && (r.body.error.status || '');
      note('error', 'google_send_refused', { status: r.status, reason: String(reason).slice(0, 80) });
      if (r.status === 403) throw failure('GOOGLE_FORBIDDEN', 'send refused');
      if (r.status === 429) throw failure('GOOGLE_QUOTA', 'sending limit reached');
      throw failure('GOOGLE_API', 'send refused');
    }
  }

  // ── Status / disconnect ──────────────────────────────────────────────────────
  function status() {
    const saved = email();
    const revoked = store.get('google_state') === 'revoked';
    return {
      available: available(),
      connected: !!(saved && refreshToken()) && !revoked,
      revoked: !!(saved && revoked),
      email: saved,
      flow: flowResult,
    };
  }

  async function disconnect() {
    const rt = refreshToken();
    endFlow();
    cached = null;
    flowResult = { state: 'idle' };
    for (const k of ['google_refresh_enc', 'google_email', 'google_state']) store.set(k, '');
    if (rt) {   // best effort: also remove the permission at Google
      try { await request(REVOKE_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form({ token: rt }) }); } catch { /* local disconnect already done */ }
    }
  }

  return { available, isReady, begin, status, disconnect, sendRaw, email, endFlow };
}

module.exports = { create, SEND_SCOPE };

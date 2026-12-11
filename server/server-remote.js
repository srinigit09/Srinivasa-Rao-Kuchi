'use strict';

/**
 * Lets the tray app (server-main.js) work with the background server (server-headless.js) through the same function
 * names it uses when the server runs inside it. Reads are answered from a status that is refreshed every few seconds;
 * everything that changes something is a request to the background server (admin actions carry the admin's token).
 */
const http = require('http');

function request(method, host, port, path, body, token, timeoutMs = 4000) {
  return new Promise((resolve) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const headers = {};
    if (payload !== null) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(payload); }
    if (token) headers.Authorization = `Bearer ${token}`;
    const req = http.request({ hostname: host, port, path, method, headers, timeout: timeoutMs }, (res) => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch { /* not JSON */ }
        resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, json });
      });
    });
    req.on('error', () => resolve({ ok: false, status: 0, json: null }));
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, status: 0, json: null }); });
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function createRemote(shared) {
  let status = null;    // last good answer of /api/local/status (null = the background server does not answer)
  let runtime = null;   // where it listens, from core-runtime.json

  const host = () => (status && status.localHost) || (runtime && runtime.localHost) || '127.0.0.1';
  const port = () => (status && status.port) || (runtime && runtime.port) || 0;
  const call = (method, path, body, token) => request(method, host(), port(), path, body, token);
  const errorOf = (r, fallback) => (r.json && r.json.error) || fallback;

  return {
    isRemote: true,

    // Re-read where the background server is and how it is doing. Resolves the status, or null when it does not answer.
    async refresh() {
      runtime = shared.readRuntime();
      if (!runtime) { status = null; return null; }
      const r = await request('GET', runtime.localHost || '127.0.0.1', runtime.port, '/api/local/status', undefined, null, 2500);
      status = r.ok && r.json ? r.json : null;
      return status;
    },
    get online() { return !!status; },
    get port() { return port(); },

    // Same names the embedded server module has
    getServerLoggedIn: () => !!(status && status.ready),
    getListeningIPs:   () => (status && Array.isArray(status.ips) ? status.ips : []),
    getLocalHost:      () => host(),
    getClientUrlNotice: () => (status ? status.clientUrlNotice || null : null),
    getIpWaitInfo:      () => (status ? status.ipWait || null : null),

    async ipWaitAction(action, ip) {
      const r = await call('POST', '/api/local/ip-wait', { action, ip });
      return r.ok ? { ok: true, ...(r.json || {}) } : { ok: false, error: errorOf(r, 'The server did not answer.') };
    },
    clearClientUrlNotice() {
      if (status) status.clientUrlNotice = null;
      call('POST', '/api/local/client-url-notice/dismiss', {}).catch(() => {});
    },
    async getNetworkInfo() {
      const r = await call('GET', '/api/local/network-info');
      return r.ok && r.json ? r.json : { error: 'Server is not ready yet' };
    },
    // Changing the address is an admin action: the caller passes the token of the admin who just signed in
    async applyNetworkConfig(cfg, token) {
      const r = await call('POST', '/api/admin/network-settings', cfg, token);
      return r.ok ? { ok: true, ...(r.json || {}) } : { ok: false, error: errorOf(r, 'The server did not answer.') };
    },
    // Marks the server active (it then stays active after every restart). Needs the admin's token.
    async setServerLoggedIn(on, token) {
      if (!on) return;
      const r = await call('POST', '/api/admin/server-active', {}, token);
      if (r.ok && status) status.ready = true;
    },
    // Restart / stop of the background server by an admin
    async adminAction(endpoint, token) {
      const r = await call('POST', `/api/admin/${endpoint}`, {}, token);
      return r.ok ? { ok: true } : { ok: false, error: errorOf(r, 'The server did not answer.') };
    },
  };
}

module.exports = { createRemote, request };

'use strict';
/**
 * Monthly report e-mail.
 *
 * Once a month (as soon as the server is running in the new month) every clinic that has
 * "E-mail monthly report" ticked and a contact e-mail receives last month's alarm report as a CSV attachment.
 * A clinic is only ever sent a given month once; if the server was off or the mail failed, it is retried
 * on the next hourly check. Month boundaries use this computer's local time.
 */
const { listClients, getSetting, setSetting } = require('./db');
const { queryLogRows, toCsv } = require('./alarm-logs');
const mailer = require('./mailer');
const eventLog = require('./event-log');

const CHECK_MS = 60 * 60 * 1000;
const ROW_LIMIT = 5000;

/** The calendar month before `now` (local time). */
function previousMonth(now) {
  const start = new Date(now.getFullYear(), now.getMonth() - 1, 1, 0, 0, 0, 0);
  const end = new Date(new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0).getTime() - 1);
  return {
    start, end,
    key: `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}`,
    label: start.toLocaleString('en-US', { month: 'long', year: 'numeric' }),
  };
}

const sentKey = (code) => `monthly_report_sent_${String(code).toUpperCase()}`;
function readSetting(key) {
  try { const r = getSetting.get(key); return r && r.value != null ? String(r.value) : ''; } catch { return ''; }
}

function summary(rows) {
  const n = (s) => rows.filter(r => r.status === s).length;
  return { total: rows.length, acked: n('acked'), delivered: n('delivered'), noResponse: n('no_response'), notDelivered: n('not_delivered') };
}

let running = false;

/** Sends every report that is due. Returns the number of e-mails sent. */
async function runDue(now = new Date()) {
  if (running || !mailer.isConfigured()) return 0;
  running = true;
  let sent = 0;
  try {
    const month = previousMonth(now);
    for (const c of listClients.all()) {
      if (!c.email_reports) continue;
      if (readSetting(sentKey(c.hospital_code)) === month.key) continue;
      const to = mailer.parseRecipients(c.email);
      if (!to.length) continue;
      const r = queryLogRows({ hospital: c.hospital_code, from: month.start.toISOString(), to: month.end.toISOString(), limit: ROW_LIMIT });
      if (r.error) continue;
      const s = summary(r.rows);
      const text = [
        `Monthly alarm report - ${c.client_name} (${c.hospital_code}) - ${month.label}`, '',
        `Alarms     : ${s.total}`,
        `Acked      : ${s.acked}`,
        `Delivered  : ${s.delivered}`,
        `No response: ${s.noResponse}`,
        `Not delivered: ${s.notDelivered}`, '',
        s.total ? 'The full list is attached as a CSV file.' : 'There were no alarms in this month.',
        s.total >= ROW_LIMIT ? `Only the latest ${ROW_LIMIT} alarms are included.` : '',
      ].filter((l, i, a) => l !== '' || a[i - 1] !== '').join('\n');
      try {
        await mailer.sendMail({
          to: to.join(','),
          subject: `Panic Alarm - monthly report - ${month.label} - ${c.client_name}`,
          text,
          attachments: s.total ? [{
            filename: `alarm-report-${c.hospital_code}-${month.key}.csv`,
            content: toCsv(r.rows, month.end.getTimezoneOffset()),
            contentType: 'text/csv; charset=utf-8',
          }] : undefined,
        });
        setSetting.run(sentKey(c.hospital_code), month.key);
        sent++;
        eventLog.info('monthly_report_sent', { clinic: c.hospital_code, month: month.key, alarms: s.total });
      } catch (e) {
        eventLog.error('monthly_report_failed', { clinic: c.hospital_code, month: month.key, code: e.code || e.responseCode || 'ERR' });
      }
    }
  } catch (e) {
    eventLog.error('monthly_report_error', { code: e.code || 'ERR' });
  } finally {
    running = false;
  }
  return sent;
}

let started = false;

/** Checks shortly after start-up, then every hour. Safe to call more than once. */
function start() {
  if (started) return;
  started = true;
  setTimeout(() => { runDue().catch(() => {}); }, 60 * 1000).unref();
  setInterval(() => { runDue().catch(() => {}); }, CHECK_MS).unref();
}

module.exports = { start, runDue, previousMonth };

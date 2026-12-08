'use strict';
/**
 * The vendor's Google OAuth client, built into the app so "Connect Gmail" works right after installation.
 *
 * Fill in ONCE before building the installer (Google Cloud Console -> APIs & Services -> Credentials ->
 * OAuth client ID -> Application type "Desktop app"; Gmail API enabled; consent screen scope: gmail.send only):
 *
 *   clientId:     'xxxxxxxx.apps.googleusercontent.com'
 *   clientSecret: 'GOCSPX-...'
 *
 * Google documents that a desktop app's client secret is not confidential, so embedding it is allowed.
 * Do NOT put any other secret in this file. GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET in server.env override it.
 * While both values are empty, the "Connect Gmail" button stays hidden and the App Password setup is used.
 */
module.exports = {
  clientId: '',
  clientSecret: '',
};

# RentEase — Login Setup Guide (OTP only)

Login is **OTP only, and every code is checked on the server**. There is no bypass mode, no default OTP, no
password formula and no service key in the app.

**Admin:** the admin signs in with the email set in the `ADMIN_EMAIL` secret, using an email OTP. Only **one
admin session is active at a time**: a fresh OTP login (same phone after a reinstall, or a new phone) takes over
and signs the old session out. See section 6.

| Method | How it works | Cost |
|--------|--------------|------|
| **Email OTP** (default) | Supabase emails a 6-digit code; the app verifies it with `supabase.auth.verifyOtp` | Free (see SMTP note) |
| **SMS OTP** | `send-otp` edge function sends the SMS through MSG91; `verify-otp` checks it and returns a session | Pay per SMS |

`app_settings.login_mode` (`email` or `phone`) decides the **one** method every user sees. Users cannot switch.
Only the admin changes it, in the app (Admin tab → Login Settings) or with SQL (section 2).

While the mode is `phone`, the admin still signs in by email: **long-press the 🏠 logo** on the login screen to
open the email form (a "Back to mobile login" link returns).

---

## 1. Deploy (do these in order)

Old app builds that use bypass / default-OTP login stop working once the migration runs, so release the new
build at the same time.

### 1.1 Edge functions + secrets

```bash
npm install -g supabase            # skip if installed
supabase login
supabase link --project-ref YOUR_PROJECT_REF   # Dashboard → Project Settings → General

# Admin account (email OTP, one active session)
supabase secrets set ADMIN_EMAIL=srinivas06in@gmail.com

# MSG91 (only needed for SMS login)
supabase secrets set MSG91_AUTH_KEY=...
supabase secrets set MSG91_TEMPLATE_ID=...

supabase functions deploy admin-session
supabase functions deploy send-otp
supabase functions deploy verify-otp
```

Never commit these values. This repo is public.

### 1.2 Database migration

Run [`supabase/migrations/secure_login.sql`](supabase/migrations/secure_login.sql) once in
**Dashboard → SQL Editor**. It:

- deletes `default_otp`, `use_supabase_otp`, `use_sms_gateway` and `service_role_key` from `app_settings`
- makes only `login_mode` and `subscription_model` readable without logging in
- adds a trigger so a client cannot change their own `role`, `is_active`, validity or subscription
- creates the `otp_attempts` table used for rate limiting
- **scrambles every existing password** (the old ones followed a public formula)

Existing logged-in users stay logged in until their session expires, then sign in again with an OTP.

### 1.3 Supabase Auth settings (Dashboard → Authentication)

- **Email template (Magic Link and Confirm signup):** must contain `{{ .Token }}`, otherwise users receive a link
  and no code. Example body: `Your RentEase code is {{ .Token }}`.
- **Keep "Confirm email" ON.**
- **Email OTP length:** 6 (the app has 6 boxes).
- **Email sending:** the built-in sender is limited to a few emails an hour and is meant for testing. For real
  use, add a custom SMTP provider (Authentication → SMTP Settings) with a free tier such as Brevo or Resend.
  Check the provider's current limits.

### 1.4 Delete the old `reset-user-password` function

It let anyone reset any user's password with the default OTP. The code is removed from the repo, but a deployed
copy stays live until you delete it:

```bash
supabase functions delete reset-user-password
```

### 1.5 Rotate keys if you ever stored a service key in the database

Run `select key from public.app_settings;` before the migration. If `service_role_key` was listed, rotate the
project's API keys (Project Settings → API) because the key was readable by anyone.

---

## 2. Switching methods

- In the app (admin): Admin tab → Login Settings → Email OTP / SMS OTP.
- Or in the SQL editor:

```sql
update app_settings set value = 'phone' where key = 'login_mode';   -- or 'email'
```

SMS login only works after MSG91 is set up (below). Until then keep `email`.

---

## 3. MSG91 SMS setup (India)

1. Sign up at https://msg91.com and verify your number.
2. Complete **DLT registration** (sender ID and an approved OTP template). Indian operators block SMS without it,
   and it can take days. Check MSG91's current requirements and fees.
3. Dashboard → OTP → create an OTP template (`Your RentEase OTP is ##OTP##. Valid for 10 minutes.`) and note the
   **Template ID**.
4. Dashboard → API Keys → copy your **Auth Key**.
5. Set the secrets and deploy as in 1.1.

MSG91 has no permanent free quota; trial credits only. Expect roughly ₹0.18–0.25 per SMS (check current
pricing).

---

## 4. How the security works

- **verify-otp** checks the SMS code with MSG91, creates the account if needed with a random password,
  issues a session from a one-time token, then rotates the password again. The password is never used.
- **Rate limits** (stored in `otp_attempts`): 3 SMS per phone per 10 minutes, 100 SMS per hour overall, 5 wrong
  codes per phone per 10 minutes.
- **Roles:** the admin role comes only from the `ADMIN_EMAIL` secret, through the `admin-session` function.
  Phone (SMS) logins are always ordinary clients. The database trigger blocks everyone from changing roles or
  validity on their own account.
- New users get a 30-day validity; the admin extends it in the Admin tab. The admin has no expiry.

---

## 5. Troubleshooting

```bash
supabase functions logs send-otp
supabase functions logs verify-otp
supabase secrets list              # names only
```

| Symptom | Likely cause |
|---------|--------------|
| "OTP service is unavailable" | MSG91 secrets missing, or functions not deployed |
| Email arrives with a link, no code | Email template is missing `{{ .Token }}` |
| "Too many OTP requests" | Rate limit hit; wait 10 minutes |
| SMS never arrives | DLT registration / template not approved |
| New user lands on profile form every time | Profile insert blocked; check the migration ran |

*RentEase — Property & Tenant Management*

---

## 6. Admin: email OTP, one active session

1. Set `ADMIN_EMAIL`, deploy `admin-session` and run the migration (section 1).
2. Sign in with the admin email and the OTP from your mailbox, on any phone.
3. Right after that, the `admin-session` function:
   - makes that session the one and only admin session, stored in `public.admin_session`;
   - signs out every other session of the admin account.
4. **Uninstalled the app, or moved to a new phone?** Install, choose Email OTP (or long-press the logo when the
   mode is SMS), sign in with a fresh OTP. It takes over from the old session. No SQL or reset is needed.
5. Admin powers belong only to that one session. Any older or leftover session of the admin account is treated
   as an ordinary client by the database and is signed out by the server.

The protection is therefore the email OTP itself: whoever can read the admin mailbox can become the admin, so
keep that mailbox secured with 2-step verification. A login from another phone logs the first phone out, which
is also how you would notice it.

**Existing data:** the admin account is a new account (it signs in by email), so rows owned by the old admin
(buildings, tenants, payments, `owner_id` = the old admin's user id) are not visible to it automatically. Ask
for the reassignment SQL before you switch over if the old admin owns data you want to keep.

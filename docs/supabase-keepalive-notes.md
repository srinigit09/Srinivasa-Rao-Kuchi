# Supabase keep-alive: session notes

Recorded 2026-11-13. Secrets and the project URL are intentionally left out because the repo is public.
Use `<PROJECT_URL>` and `<PUBLISHABLE_KEY>` for the real values from Supabase, Project Settings, API Keys.

## 1. Problem
- The mobile app showed "No Internet connection".
- Cause: Supabase paused the free-tier project RentEase after 7 days of inactivity (confirmed by the email). The project hostname stopped resolving in DNS.
- The app message is misleading:
  - `friendlyError()` in `src/screens/auth/LoginScreen.tsx` maps any "fetch/network/timeout/abort" error to "No internet connection".
  - `src/hooks/useNetworkStatus.ts` decides offline by pinging the Supabase URL, and `OfflineBanner.tsx` shows the banner.
- Fix: unpause the project in the Supabase dashboard (allowed within 90 days). No code change is needed.
- Possible later improvement (not done): tell "device offline" apart from "server unreachable" in the error text.

## 2. Supabase login asked for a 2FA code
- If the prompt is on github.com, it is GitHub 2FA. Use another method, a GitHub recovery code, GitHub Mobile, or GitHub account recovery or support.
- If the prompt is on the Supabase dashboard, Supabase MFA is on. Contact Supabase support (supabase.com/dashboard/support).
- Afterwards: save recovery codes in a password manager and add a second 2FA method.

## 3. Keeping the free project from pausing
- Free projects pause after 7 days with no activity. Pro avoids auto-pause.
- Done: GitHub Actions workflow `.github/workflows/keepalive.yml`
  - Runs every 3 days (06:00 UTC) and by manual dispatch. (A daily schedule was considered on 2026-11-28 and dropped; every 3 days is enough.)
  - Sends `GET /rest/v1/subscription_plans?select=id&limit=1` with the `apikey` header.
  - Prints the HTTP status and body, and fails on status 400 or higher.
  - Uses repo secrets `SUPABASE_URL` and `SUPABASE_ANON_KEY` (value is the `sb_publishable_...` key).
  - Committed to `RentApp_Upgrade` and to `main` (the repo's default branch). Scheduled workflows only run from the default branch.
  - Status: runs were green at first, but the project still paused (found 2026-11-28; the run failed with curl exit code 6, host not resolving).
  - A green run does not guarantee the project stays awake. The cause was not confirmed (dropped scheduled runs, or the REST ping not counting as activity). Check the Actions run history.
- Local `main` has a different history from `origin/main`. Do not push local `main` to `origin/main` without checking.

## 4. Known risk and the plan
- The repo is public, so GitHub disables scheduled workflows after 60 days with no repo activity.
- Decision: add cron-job.org as the primary ping, since it does not depend on commits. Keep the GitHub workflow as a second ping.
- Rejected: a workflow that commits to itself. It may not reset the 60-day timer, and a personal access token would need rotating.

## 4b. Plan after the 2026-11-28 pause (stay on the free tier)
- Restore the project in the Supabase dashboard (Restore project).
- Use independent pings: the GitHub workflow (every 3 days), cron-job.org (every 1-2 days), and optionally a free uptime monitor such as UptimeRobot.
- Turn on failure notifications on each, so a problem shows up before the 7 days are over.
- If pings are green and the project still pauses, change the ping to something that counts as more activity (an Auth endpoint call, or a write to a small `keepalive` table).
- Pro is the only guaranteed way to avoid pausing. Alternatives (Firebase Spark, Neon, self-hosting) need a migration and are not planned.

## 5. TODO: set up cron-job.org (manual step)
1. Sign up at cron-job.org and confirm your email.
2. Create a cronjob:
   - Title: `RentEase Supabase keep-alive`
   - URL: `<PROJECT_URL>/rest/v1/subscription_plans?select=id&limit=1`
   - Schedule: every 2 days (any interval under 7 days)
   - Method: GET
   - Header: `apikey: <PUBLISHABLE_KEY>`
   - Turn on failure notifications.
3. Run a test. Expect HTTP 200 and a body like `[{"id":"..."}]`.
4. If it fails: 401 or 403 means a wrong key, 404 means a wrong URL.

## 6. Other reminders
- Use the publishable key only. Never use the `secret` key in the app, in the workflow or at cron-job.org.
- Do not put the URL or key into files in this public repo. Keep them in GitHub secrets.
- The free tier has no automatic backups, so export the database from the dashboard now and then.
- Move to Supabase Pro if real tenants depend on the app. It is the only guaranteed way to avoid pausing.
- A recent APK build seen in the GitHub Actions tab was an EAS build, not this workflow.

-- ============================================================
-- Secure login migration
--   * stops anyone reading OTP / key settings from app_settings
--   * stops clients promoting themselves or extending their own validity
--   * adds the table the OTP edge functions use for rate limiting
--   * scrambles every password (the old ones followed a public formula)
--
-- Run ONCE in Supabase Dashboard > SQL Editor, AFTER deploying the new
-- edge functions and BEFORE (or together with) releasing the new app build.
-- Old app builds that use the bypass / default-OTP login stop working.
-- ============================================================

-- 1. app_settings: remove OTP / key rows, restrict who can read what --------
delete from public.app_settings
 where key in ('default_otp', 'use_supabase_otp', 'use_sms_gateway', 'service_role_key');

-- Only 'phone' and 'email' are supported now; 'bypass' is gone.
insert into public.app_settings (key, value) values ('login_mode', 'email')
on conflict (key) do update
  set value = 'email', updated_at = now()
  where public.app_settings.value not in ('phone', 'email');

drop policy if exists "Public read" on public.app_settings;
drop policy if exists "Read public settings" on public.app_settings;
drop policy if exists "Admin read all" on public.app_settings;

-- Logged-out users need login_mode to draw the login screen. Nothing else is public.
create policy "Read public settings" on public.app_settings
  for select using (key in ('login_mode', 'subscription_model'));

create policy "Admin read all" on public.app_settings
  for select using (public.get_my_role() = 'admin');

-- 2. profiles: block self-promotion ------------------------------------------
create or replace function public.protect_profile_privileged_columns()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Service role / SQL editor (no JWT user) and admins may change anything.
  if auth.uid() is null or coalesce(public.get_my_role(), '') = 'admin' then
    return new;
  end if;

  if tg_op = 'INSERT' then
    new.role                        := 'client';
    new.is_active                   := true;
    new.valid_until                 := now() + interval '30 days';
    new.subscription_plan           := 'unlimited';
    new.subscription_starts_at      := null;
    new.subscription_expires_at     := null;
    new.subscription_tenant_count   := 0;
    new.subscription_property_count := 0;
  else
    new.role                        := old.role;
    new.is_active                   := old.is_active;
    new.valid_until                 := old.valid_until;
    new.subscription_plan           := old.subscription_plan;
    new.subscription_starts_at      := old.subscription_starts_at;
    new.subscription_expires_at     := old.subscription_expires_at;
    new.subscription_tenant_count   := old.subscription_tenant_count;
    new.subscription_property_count := old.subscription_property_count;
  end if;
  return new;
end;
$$;

drop trigger if exists protect_profile_privileged_columns on public.profiles;
create trigger protect_profile_privileged_columns
  before insert or update on public.profiles
  for each row execute function public.protect_profile_privileged_columns();

-- 3. OTP rate-limit table (used only by the edge functions) ------------------
create table if not exists public.otp_attempts (
  id         bigint generated always as identity primary key,
  kind       text        not null check (kind in ('send', 'verify')),
  phone      text        not null,
  created_at timestamptz not null default now()
);
create index if not exists idx_otp_attempts_lookup on public.otp_attempts (kind, phone, created_at);

alter table public.otp_attempts enable row level security;   -- no policies: only the service role can touch it
revoke all on public.otp_attempts from anon, authenticated;

-- 4. Admin = one email, one active session -----------------------------------
-- admin_session holds the id of the admin's current session. Only the admin-session edge function
-- (service role) writes it, after a fresh email OTP login. A new admin login, on the same phone
-- after a reinstall or on a new phone, replaces it and signs the old session out.
drop table if exists public.admin_device;
create table if not exists public.admin_session (
  id         int         primary key check (id = 1),
  user_id    uuid        not null,
  session_id text        not null,
  updated_at timestamptz not null default now()
);
alter table public.admin_session enable row level security;
revoke all on public.admin_session from anon, authenticated;

-- 'admin' is only returned for the session that passed the admin-session check. Any other session
-- on an admin profile (a leftover older session) is treated as an ordinary client.
create or replace function public.get_my_role()
returns text
language sql
security definer
stable
set search_path = public
as $$
  select case
           when p.role = 'admin' then
             case when exists (
               select 1 from public.admin_session s
                where s.user_id = p.id
                  and s.session_id = (auth.jwt() ->> 'session_id')
             ) then 'admin' else 'client' end
           else p.role
         end
    from public.profiles p
   where p.id = auth.uid();
$$;

-- 5. Scramble all passwords ---------------------------------------------------
-- Old passwords followed a formula that is visible in the public repo. Everyone now
-- signs in with an OTP only. Existing sessions keep working until they expire.
create extension if not exists pgcrypto with schema extensions;

update auth.users
   set encrypted_password = extensions.crypt(gen_random_uuid()::text, extensions.gen_salt('bf'))
 where encrypted_password is not null;

notify pgrst, 'reload schema';

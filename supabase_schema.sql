-- ============================================================
-- RentEase — Complete Supabase PostgreSQL Schema
-- Run this in: Supabase Dashboard → SQL Editor → New Query → Run
-- ✅ ONE file for everything. Safe to run again at any time — all statements are idempotent
-- ✅ New install: creates all tables, policies, indexes, views, seed data
-- ✅ Upgrade: adds missing columns / constraints via ALTER TABLE IF NOT EXISTS
-- ✅ Includes the secure-login changes (admin session lock, locked-down app_settings and
--    profile columns, OTP rate limits, old-password cleanup). See OTP_SWITCH_GUIDE.md.
-- ============================================================

-- ────────────────────────────────────────────────────────────
-- EXTENSIONS
-- ────────────────────────────────────────────────────────────
create extension if not exists "uuid-ossp";

-- ============================================================
-- 1. PROFILES
--    One row per authenticated landlord / property manager.
--    Admin users have role = 'admin'.
-- ============================================================
create table if not exists public.profiles (
  id                           uuid        primary key references auth.users(id) on delete cascade,
  full_name                    text,
  email                        text,
  phone                        text,
  phone_number                 text,
  dob                          date,
  role                         text        not null default 'client'
                                           check (role in ('admin', 'client')),
  is_active                    boolean     not null default true,
  valid_until                  timestamptz default (now() + interval '30 days'),
  -- payment details (upi_id / upi_phone are edited in Settings and sent with rent reminders)
  upi_id                       text,
  upi_phone                    text,
  bank_name                    text,
  bank_account                 text,
  bank_ifsc                    text,
  -- subscription
  subscription_plan            text        default 'unlimited',
  subscription_starts_at       timestamptz,
  subscription_expires_at      timestamptz,
  subscription_tenant_count    integer     default 0,
  subscription_property_count  integer     default 0,
  created_at                   timestamptz default now()
);

-- Idempotent column additions (safe on fresh or upgraded databases)
alter table public.profiles add column if not exists email                        text;
alter table public.profiles add column if not exists phone                        text;
alter table public.profiles add column if not exists phone_number                 text;
alter table public.profiles add column if not exists dob                          date;
alter table public.profiles add column if not exists upi_id                       text;
alter table public.profiles add column if not exists upi_phone                    text;
alter table public.profiles add column if not exists bank_name                    text;
alter table public.profiles add column if not exists bank_account                 text;
alter table public.profiles add column if not exists bank_ifsc                    text;
alter table public.profiles add column if not exists subscription_plan            text default 'unlimited';
alter table public.profiles add column if not exists subscription_starts_at       timestamptz;
alter table public.profiles add column if not exists subscription_expires_at      timestamptz;
alter table public.profiles add column if not exists subscription_tenant_count    integer default 0;
alter table public.profiles add column if not exists subscription_property_count  integer default 0;

-- Email-login accounts have no phone number. Older databases created this column as NOT NULL.
alter table public.profiles alter column phone drop not null;
alter table public.profiles alter column phone_number drop not null;

-- Unique index on phone_number (nulls are allowed and ignored)
create unique index if not exists profiles_phone_number_key
  on public.profiles (phone_number)
  where phone_number is not null;

-- ── Row Level Security ────────────────────────────────────
alter table public.profiles enable row level security;

-- Admin lock: one admin email, one active session. admin_session holds the id of the admin's current
-- session; only the admin-session edge function (service role) writes it, after a fresh email OTP login.
create table if not exists public.admin_session (
  id         int         primary key check (id = 1),
  user_id    uuid        not null,
  session_id text        not null,
  updated_at timestamptz not null default now()
);
alter table public.admin_session enable row level security;
revoke all on public.admin_session from anon, authenticated;

-- Helper: returns caller's role without triggering RLS recursion.
-- 'admin' is only returned for the session that passed the admin-session check; any other session
-- on an admin profile is treated as an ordinary client.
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

drop policy if exists "Owner only"               on public.profiles;
drop policy if exists "Allow select own or admin" on public.profiles;
drop policy if exists "Allow update own or admin" on public.profiles;
drop policy if exists "Allow insert own or admin" on public.profiles;
drop policy if exists "Allow delete admin"        on public.profiles;

create policy "Allow select own or admin" on public.profiles
  for select using (auth.uid() = id or public.get_my_role() = 'admin');

create policy "Allow insert own or admin" on public.profiles
  for insert with check (auth.uid() = id or public.get_my_role() = 'admin');

create policy "Allow update own or admin" on public.profiles
  for update using (auth.uid() = id or public.get_my_role() = 'admin');

create policy "Allow delete admin" on public.profiles
  for delete using (public.get_my_role() = 'admin');

-- Block self-promotion: a non-admin user can't change role, active flag, validity, the verified
-- phone_number or subscription fields (on insert they get safe defaults). phone_number is set only by
-- the verify-phone edge function or the admin. Service role / SQL editor are unaffected.
create or replace function public.protect_profile_privileged_columns()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or coalesce(public.get_my_role(), '') = 'admin' then
    return new;
  end if;

  if tg_op = 'INSERT' then
    new.role                        := 'client';
    new.is_active                   := true;
    new.valid_until                 := now() + interval '30 days';
    new.phone_number                := null;
    new.subscription_plan           := 'unlimited';
    new.subscription_starts_at      := null;
    new.subscription_expires_at     := null;
    new.subscription_tenant_count   := 0;
    new.subscription_property_count := 0;
  else
    new.role                        := old.role;
    new.is_active                   := old.is_active;
    new.valid_until                 := old.valid_until;
    new.phone_number                := old.phone_number;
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

-- OTP rate-limit table. Only the edge functions (service role) can read or write it.
create table if not exists public.otp_attempts (
  id         bigint generated always as identity primary key,
  kind       text        not null check (kind in ('send', 'verify')),
  phone      text        not null,
  created_at timestamptz not null default now()
);
create index if not exists idx_otp_attempts_lookup on public.otp_attempts (kind, phone, created_at);
alter table public.otp_attempts enable row level security;
revoke all on public.otp_attempts from anon, authenticated;
-- Rate-limit log for the send-report edge function. Service role only.
create table if not exists public.report_email_log (
  id         bigint generated always as identity primary key,
  user_id    uuid        not null,
  created_at timestamptz not null default now()
);
create index if not exists idx_report_email_log_lookup on public.report_email_log (user_id, created_at);
alter table public.report_email_log enable row level security;
revoke all on public.report_email_log from anon, authenticated;



notify pgrst, 'reload schema';

-- ============================================================
-- 2. BUILDINGS / PROPERTIES / COMMUNITIES
-- ============================================================
create table if not exists public.buildings (
  id                          uuid        primary key default uuid_generate_v4(),
  owner_id                    uuid        not null references public.profiles(id) on delete cascade,
  name                        text        not null,
  address                     text,
  building_type               text        not null default 'pg',
  society_name                text,
  monthly_maintenance_charge  numeric(10,2) default 0,
  maintenance_due_day         int         default 5,
  amenities                   text[]      default '{}',
  gate_phone                  text,
  rules                       text,
  created_at                  timestamptz default now()
);

-- Idempotent column additions
alter table public.buildings add column if not exists society_name                text;
alter table public.buildings add column if not exists monthly_maintenance_charge  numeric(10,2) default 0;
alter table public.buildings add column if not exists maintenance_due_day         int default 5;
alter table public.buildings add column if not exists amenities                   text[] default '{}';
alter table public.buildings add column if not exists gate_phone                  text;
alter table public.buildings add column if not exists rules                       text;

-- The "Multi-storied (Flats)" type ('residential') no longer exists. Existing properties of that type
-- become Standalone Apartments (the closest type for a block of flats). Safe to run again.
alter table public.buildings drop constraint if exists buildings_building_type_check;
update public.buildings set building_type = 'apartment' where building_type = 'residential';
alter table public.buildings alter column building_type set default 'pg';

-- Re-apply building_type check to include all supported property types
alter table public.buildings add constraint buildings_building_type_check check (
  building_type in (
    'pg',                -- PG / Hostel / Bed-sharing
    'apartment',         -- Standalone Apartment block
    'gated_community',   -- Gated Community / Society with amenities
    'individual_house',  -- Independent House / Villa / Bungalow
    'commercial'         -- Shops, Offices, Showrooms, Warehouses
  )
);

-- ── Row Level Security ────────────────────────────────────
alter table public.buildings enable row level security;
drop policy if exists "Owner only" on public.buildings;
create policy "Owner only" on public.buildings using (auth.uid() = owner_id);

-- ============================================================
-- 3. UNITS (Flats, Houses, Rooms, PG Beds, Shops, etc.)
-- ============================================================
create table if not exists public.units (
  id                  uuid          primary key default uuid_generate_v4(),
  building_id         uuid          not null references public.buildings(id) on delete cascade,
  owner_id            uuid          not null references public.profiles(id) on delete cascade,
  unit_number         text          not null,
  unit_type           text          not null,
  floor_number        text,
  total_beds          int           default 1,
  rent_per_bed        numeric(10,2) not null default 0,
  monthly_maintenance numeric(10,2) default 0,
  resident_type       text          default 'tenant'
                                    check (resident_type in ('tenant', 'owner_occupant')),
  is_vacant           boolean       not null default true,
  created_at          timestamptz   default now()
);

-- Idempotent column additions
alter table public.units add column if not exists floor_number        text;
alter table public.units add column if not exists monthly_maintenance numeric(10,2) default 0;
alter table public.units add column if not exists resident_type       text default 'tenant';
-- PG only: owner-chosen names for the beds of a room (index 0 = bed slot 1). Empty = show 1, 2, 3…
alter table public.units add column if not exists bed_labels          text[];
-- How the room / flat is let: Unfurnished, Semi-Furnished or Fully-Furnished (existing rooms count as Unfurnished)
alter table public.units add column if not exists furnishing          text not null default 'Unfurnished';
alter table public.units drop constraint if exists units_furnishing_check;
alter table public.units add constraint units_furnishing_check
  check (furnishing in ('Unfurnished', 'Semi-Furnished', 'Fully-Furnished'));

-- ── Row Level Security ────────────────────────────────────
alter table public.units enable row level security;
drop policy if exists "Owner only" on public.units;
create policy "Owner only" on public.units using (auth.uid() = owner_id);

-- ============================================================
-- 4. TENANTS / OCCUPANTS / RESIDENTS
-- ============================================================
create table if not exists public.tenants (
  id                   uuid          primary key default uuid_generate_v4(),
  owner_id             uuid          not null references public.profiles(id) on delete cascade,
  unit_id              uuid          not null references public.units(id) on delete cascade,
  full_name            text          not null,
  phone                text          not null,
  email                text,
  id_type              text,
  id_number            text,
  resident_type        text          default 'tenant',
  stay_type            text          default 'month'
                                     check (stay_type in ('month', 'week', 'day')),
  move_in_date         date          not null,
  move_out_date        date,
  notice_date          date,
  -- expected_vacate_date: set when tenant gives notice / is placed under notice period.
  -- Queried by NoticePeriodTenantsScreen: WHERE expected_vacate_date >= today AND is_active = true
  expected_vacate_date date,
  rent_override        numeric(10,2),
  deposit_amount       numeric(10,2) default 0,
  deposit_returned     numeric(10,2) default 0,
  emergency_name       text,
  emergency_phone      text,
  notes                text,
  is_active            boolean       not null default true,
  created_at           timestamptz   default now()
);

-- Idempotent column / constraint additions
alter table public.tenants add column if not exists resident_type        text default 'tenant';
alter table public.tenants add column if not exists stay_type            text default 'month';
alter table public.tenants add column if not exists notice_date          date;
alter table public.tenants add column if not exists expected_vacate_date date;
alter table public.tenants add column if not exists deposit_returned     numeric(10,2) default 0;
alter table public.tenants add column if not exists emergency_name       text;
alter table public.tenants add column if not exists emergency_phone      text;
-- PG only: which bed (1..units.total_beds) of the room the resident has
alter table public.tenants add column if not exists bed_number           int;

-- Resident type constraint (tenant / owner_occupant / guest)
alter table public.tenants drop constraint if exists tenants_resident_type_check;
alter table public.tenants add constraint tenants_resident_type_check
  check (resident_type in ('tenant', 'owner_occupant', 'guest'));

-- ── Row Level Security ────────────────────────────────────
alter table public.tenants enable row level security;
drop policy if exists "Owner only" on public.tenants;
create policy "Owner only" on public.tenants using (auth.uid() = owner_id);

-- ============================================================
-- 5. PAYMENTS & DUES
--    outstanding and status are GENERATED columns — never UPDATE them directly.
-- ============================================================

-- Drop the view that depends on generated columns before we recreate them
drop view if exists public.v_monthly_summary;

create table if not exists public.payments (
  id                 uuid          primary key default uuid_generate_v4(),
  owner_id           uuid          not null references public.profiles(id) on delete cascade,
  tenant_id          uuid          not null references public.tenants(id) on delete cascade,
  payment_month      date          not null,
  amount_due         numeric(10,2) not null,
  amount_paid        numeric(10,2) not null default 0,
  advance_paid       numeric(10,2) not null default 0,
  payment_date       date,
  payment_mode       text          check (payment_mode in ('Cash','UPI','Bank Transfer','Cheque')),
  electricity        numeric(10,2) default 0,
  water              numeric(10,2) default 0,
  maintenance_charge numeric(10,2) default 0,
  other_charges      numeric(10,2) default 0,
  other_label        text,
  notes              text,
  receipt_number     text,
  created_at         timestamptz   default now()
  -- NOTE: outstanding and status are added as generated columns below
  --       so they cannot appear in the CREATE TABLE column list
);

-- Idempotent column additions (non-generated)
alter table public.payments add column if not exists advance_paid       numeric(10,2) not null default 0;
alter table public.payments add column if not exists maintenance_charge numeric(10,2) default 0;
alter table public.payments add column if not exists electricity        numeric(10,2) default 0;
alter table public.payments add column if not exists water              numeric(10,2) default 0;
alter table public.payments add column if not exists other_charges      numeric(10,2) default 0;
alter table public.payments add column if not exists other_label        text;
alter table public.payments add column if not exists notes              text;
alter table public.payments add column if not exists receipt_number     text;

-- Drop and re-create generated columns (idempotent)
alter table public.payments drop column if exists outstanding;
alter table public.payments drop column if exists status;
alter table public.payments
  add column outstanding numeric(10,2) generated always as (
    amount_due
    + coalesce(electricity, 0)
    + coalesce(water, 0)
    + coalesce(maintenance_charge, 0)
    + coalesce(other_charges, 0)
    - amount_paid
    - coalesce(advance_paid, 0)
  ) stored,
  add column status text generated always as (
    case
      when amount_paid = 0 and coalesce(advance_paid, 0) = 0 then 'Pending'
      when (amount_paid + coalesce(advance_paid, 0)) >=
           (amount_due + coalesce(electricity, 0) + coalesce(water, 0)
            + coalesce(maintenance_charge, 0) + coalesce(other_charges, 0))
        then 'Paid'
      else 'Partial'
    end
  ) stored;

-- Receipt numbers are numbered per owner (RCP-2026-0001 restarts for every owner), so they only
-- have to be unique within one owner. Drop the old global constraint/index, then create the per-owner one.
alter table public.payments drop constraint if exists payments_receipt_number_key;
drop index if exists public.payments_receipt_number_key;
create unique index if not exists payments_owner_receipt_key
  on public.payments (owner_id, receipt_number)
  where receipt_number is not null;

-- ── Row Level Security ────────────────────────────────────
alter table public.payments enable row level security;
drop policy if exists "Owner only" on public.payments;
create policy "Owner only" on public.payments using (auth.uid() = owner_id);

-- ============================================================
-- 6. MAINTENANCE REQUESTS & SERVICE TRACKING
-- ============================================================
create table if not exists public.maintenance_requests (
  id               uuid          primary key default uuid_generate_v4(),
  owner_id         uuid          not null references public.profiles(id) on delete cascade,
  building_id      uuid          not null references public.buildings(id) on delete cascade,
  unit_id          uuid          references public.units(id) on delete set null,
  tenant_id        uuid          references public.tenants(id) on delete set null,
  title            text          not null,
  description      text          not null,
  category         text          not null default 'Plumbing',
  priority         text          not null default 'Medium'
                                 check (priority in ('Low', 'Medium', 'High', 'Emergency')),
  status           text          not null default 'Reported'
                                 check (status in ('Reported', 'In Progress', 'Scheduled', 'Resolved', 'Cancelled')),
  estimated_cost   numeric(10,2),
  actual_cost      numeric(10,2),
  vendor_name      text,
  vendor_phone     text,
  reported_by      text,
  scheduled_date   timestamptz,
  resolved_date    timestamptz,
  resolution_notes text,
  created_at       timestamptz   default now()
);

-- Idempotent column additions
alter table public.maintenance_requests add column if not exists estimated_cost   numeric(10,2);
alter table public.maintenance_requests add column if not exists actual_cost      numeric(10,2);
alter table public.maintenance_requests add column if not exists vendor_name      text;
alter table public.maintenance_requests add column if not exists vendor_phone     text;
alter table public.maintenance_requests add column if not exists reported_by      text;
alter table public.maintenance_requests add column if not exists scheduled_date   timestamptz;
alter table public.maintenance_requests add column if not exists resolved_date    timestamptz;
alter table public.maintenance_requests add column if not exists resolution_notes text;

-- ── Row Level Security ────────────────────────────────────
alter table public.maintenance_requests enable row level security;
drop policy if exists "Owner only" on public.maintenance_requests;
create policy "Owner only" on public.maintenance_requests using (auth.uid() = owner_id);

-- ============================================================
-- 7. SERVICE VENDORS DIRECTORY
-- ============================================================
create table if not exists public.service_vendors (
  id              uuid          primary key default uuid_generate_v4(),
  owner_id        uuid          not null references public.profiles(id) on delete cascade,
  name            text          not null,
  category        text          not null default 'Plumbing',
  phone           text          not null,
  alternate_phone text,
  email           text,
  address         text,
  rating          numeric(2,1)  default 5.0,
  is_verified     boolean       not null default true,
  notes           text,
  created_at      timestamptz   default now()
);

-- Idempotent column additions
alter table public.service_vendors add column if not exists alternate_phone text;
alter table public.service_vendors add column if not exists email           text;
alter table public.service_vendors add column if not exists address         text;
alter table public.service_vendors add column if not exists notes           text;

-- ── Row Level Security ────────────────────────────────────
alter table public.service_vendors enable row level security;
drop policy if exists "Owner only" on public.service_vendors;
create policy "Owner only" on public.service_vendors using (auth.uid() = owner_id);

-- ============================================================
-- 8. SOCIETY NOTICES & ANNOUNCEMENTS
-- ============================================================
create table if not exists public.society_notices (
  id           uuid        primary key default uuid_generate_v4(),
  owner_id     uuid        not null references public.profiles(id) on delete cascade,
  building_id  uuid        not null references public.buildings(id) on delete cascade,
  title        text        not null,
  content      text        not null,
  category     text        not null default 'General',
  priority     text        not null default 'Normal'
                           check (priority in ('Normal', 'Important', 'Urgent')),
  publish_date date        not null default current_date,
  expiry_date  date,
  created_at   timestamptz default now()
);

-- Idempotent column additions
alter table public.society_notices add column if not exists expiry_date date;

-- ── Row Level Security ────────────────────────────────────
alter table public.society_notices enable row level security;
drop policy if exists "Owner only" on public.society_notices;
create policy "Owner only" on public.society_notices using (auth.uid() = owner_id);

-- ============================================================
-- 9. RECEIPT SEQUENCES (per financial year, per owner)
-- ============================================================
create table if not exists public.receipt_sequences (
  owner_id    uuid primary key references public.profiles(id) on delete cascade,
  fiscal_year int  not null,
  last_seq    int  not null default 0
);

alter table public.receipt_sequences enable row level security;
drop policy if exists "Owner only" on public.receipt_sequences;
create policy "Owner only" on public.receipt_sequences using (auth.uid() = owner_id);

-- Function: generate next receipt number
create or replace function public.next_receipt_number(p_owner_id uuid)
returns text
language plpgsql
security definer
as $$
declare
  v_year int;
  v_seq  int;
begin
  v_year := case when extract(month from now()) >= 4
                 then extract(year from now())::int
                 else (extract(year from now()) - 1)::int
            end;

  insert into public.receipt_sequences(owner_id, fiscal_year, last_seq)
    values (p_owner_id, v_year, 1)
  on conflict (owner_id) do update
    set last_seq = case
          when receipt_sequences.fiscal_year < v_year then 1
          else receipt_sequences.last_seq + 1
        end,
        fiscal_year = v_year
  returning last_seq into v_seq;

  return 'RCP-' || v_year || '-' || lpad(v_seq::text, 4, '0');
end;
$$;

-- ============================================================
-- 10. SUBSCRIPTION PLANS
--     Seed rows for the four standard plans.
--     On conflict = do nothing (preserves existing prices).
-- ============================================================
create table if not exists public.subscription_plans (
  id                 uuid          primary key default gen_random_uuid(),
  name               text          not null,
  label              text          not null,
  days               integer,                        -- null = unlimited
  price_per_tenant   numeric(10,2) default 0,
  price_per_property numeric(10,2) default 0,
  is_active          boolean       not null default true,
  created_at         timestamptz   default now()
);

-- Idempotent column additions
alter table public.subscription_plans add column if not exists is_active boolean not null default true;

-- Deduplicate subscription_plans rows by name (keep the newest), then add unique constraint
-- Both steps are idempotent: dedup is a no-op when already clean; constraint add is skipped if present.
do $$
begin
  -- Step 1: remove duplicate rows, keeping only the row with the greatest id (stable tie-break)
  delete from public.subscription_plans
  where id not in (
    select distinct on (name) id
    from public.subscription_plans
    order by name, created_at desc nulls last, id desc
  );

  -- Step 2: add unique constraint only if it does not already exist
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.subscription_plans'::regclass
      and conname   = 'subscription_plans_name_key'
  ) then
    alter table public.subscription_plans add constraint subscription_plans_name_key unique (name);
  end if;
end;
$$;

-- Seed standard plans (skipped if already present)
insert into public.subscription_plans (name, label, days, price_per_tenant, price_per_property) values
  ('unlimited', 'Unlimited (Free)',  null, 0,   0  ),
  ('30days',    '30 Days Trial',     30,   0,   0  ),
  ('1year',     '1 Year',            365,  99,  499),
  ('custom',    'Custom',            null, 99,  499)
on conflict (name) do nothing;

-- ── Row Level Security ────────────────────────────────────
alter table public.subscription_plans enable row level security;
drop policy if exists "Public read" on public.subscription_plans;
drop policy if exists "Admin write" on public.subscription_plans;
create policy "Public read" on public.subscription_plans for select using (true);
create policy "Admin write" on public.subscription_plans for all    using (public.get_my_role() = 'admin');

-- ============================================================
-- 11. APP SETTINGS
--     Global key-value settings managed by the admin.
--     login_mode: 'phone' | 'email'
--     subscription_model: 'free' | 'paid'
-- ============================================================
create table if not exists public.app_settings (
  key        text        primary key,
  value      text        not null,
  updated_at timestamptz default now()
);

-- Idempotent column additions
alter table public.app_settings add column if not exists updated_at timestamptz default now();

-- ── Row Level Security ────────────────────────────────────
alter table public.app_settings enable row level security;
drop policy if exists "Public read" on public.app_settings;
drop policy if exists "Read public settings" on public.app_settings;
drop policy if exists "Admin read all" on public.app_settings;
drop policy if exists "Admin write" on public.app_settings;
-- Logged-out users need login_mode to draw the login screen. Nothing else is public.
create policy "Read public settings" on public.app_settings
  for select using (key in ('login_mode', 'subscription_model', 'require_phone_verification'));
create policy "Admin read all" on public.app_settings for select using (public.get_my_role() = 'admin');
create policy "Admin write"    on public.app_settings for all    using (public.get_my_role() = 'admin');

-- Default settings (skips if key already exists)
insert into public.app_settings (key, value) values
  ('login_mode',         'email'),   -- options: phone | email
  ('subscription_model', 'free' ),   -- options: free | paid
  ('require_phone_verification', 'false')   -- 'true' = every user must verify a mobile number after login
on conflict (key) do nothing;

-- Clean-up of the old insecure login (no-ops once done): the default OTP / SMS-gateway / key settings
-- are gone, and the removed 'bypass' mode becomes 'email'.
delete from public.app_settings
 where key in ('default_otp', 'use_supabase_otp', 'use_sms_gateway', 'service_role_key');
update public.app_settings set value = 'email', updated_at = now()
 where key = 'login_mode' and value not in ('phone', 'email');

-- ============================================================
-- 12. INDEXES
-- ============================================================
create index if not exists idx_buildings_owner            on public.buildings(owner_id);
create index if not exists idx_units_building             on public.units(building_id);
create index if not exists idx_units_owner                on public.units(owner_id);
create index if not exists idx_units_is_vacant            on public.units(is_vacant);
create index if not exists idx_tenants_unit               on public.tenants(unit_id);
create index if not exists idx_tenants_owner              on public.tenants(owner_id);
create index if not exists idx_tenants_is_active          on public.tenants(is_active);
create index if not exists idx_tenants_expected_vacate    on public.tenants(expected_vacate_date)
  where expected_vacate_date is not null;
create index if not exists idx_payments_tenant            on public.payments(tenant_id);
create index if not exists idx_payments_month             on public.payments(payment_month);
create index if not exists idx_payments_owner             on public.payments(owner_id);
create index if not exists idx_maintenance_building       on public.maintenance_requests(building_id);
create index if not exists idx_maintenance_owner          on public.maintenance_requests(owner_id);
create index if not exists idx_maintenance_status         on public.maintenance_requests(status);
create index if not exists idx_notices_building           on public.society_notices(building_id);
create index if not exists idx_notices_owner              on public.society_notices(owner_id);

-- ============================================================
-- 13. VIEWS
-- ============================================================

-- Vacant units (for quick lookup)
create or replace view public.v_vacant_units as
select
  u.id,
  u.unit_number,
  u.unit_type,
  u.rent_per_bed,
  u.total_beds,
  u.owner_id,
  b.name         as building_name,
  b.building_type,
  b.id           as building_id,
  u.furnishing   as furnishing
from public.units u
join public.buildings b on b.id = u.building_id
where u.is_vacant = true;

-- Monthly payment summary per owner (re-created after generated columns)
create or replace view public.v_monthly_summary as
select
  p.owner_id,
  date_trunc('month', p.payment_month)                  as month,
  count(*)                                               as total_records,
  sum(p.amount_due)                                      as total_due,
  sum(p.amount_paid)                                     as total_collected,
  sum(p.outstanding)                                     as total_outstanding,
  count(*) filter (where p.status = 'Paid')              as paid_count,
  count(*) filter (where p.status = 'Partial')           as partial_count,
  count(*) filter (where p.status = 'Pending')           as pending_count
from public.payments p
group by p.owner_id, date_trunc('month', p.payment_month);

-- Tenants currently under notice period
-- (is_active = true AND expected_vacate_date >= today)
create or replace view public.v_notice_period_tenants as
select
  t.id,
  t.full_name,
  t.phone,
  t.move_in_date,
  t.expected_vacate_date,
  t.owner_id,
  u.unit_number,
  u.building_id,
  b.name as building_name
from public.tenants t
join public.units     u on u.id = t.unit_id
join public.buildings b on b.id = u.building_id
where t.is_active = true
  and t.expected_vacate_date >= current_date;

-- ============================================================
-- 14. SECURITY CLEAN-UP (safe to repeat)
-- ============================================================
-- The old login used passwords built from a public formula:
--   phone accounts:  Ph#<phone>!RE2026      (login email  <phone>@rentease.app)
--   email accounts:  Pass#<email letters/digits>!2026
-- Anyone could compute them. Everyone now signs in with an OTP only, so any account that still has one
-- of these passwords gets a random one. Accounts already fixed are left alone, so running this file
-- again changes nothing and logs nobody out.
create extension if not exists pgcrypto with schema extensions;

update auth.users
   set encrypted_password = extensions.crypt(gen_random_uuid()::text, extensions.gen_salt('bf'))
 where encrypted_password like '$2%'
   and (
        (email like '%@rentease.app'
          and encrypted_password = extensions.crypt('Ph#' || split_part(email, '@', 1) || '!RE2026', encrypted_password))
     or encrypted_password = extensions.crypt('Pass#' || regexp_replace(coalesce(email, ''), '[^a-zA-Z0-9]', '', 'g') || '!2026', encrypted_password)
   );

-- Replaced by admin_session (the admin is tied to one active session, not one phone).
drop table if exists public.admin_device;

-- The admin never expires. The column's 30-day default used to leave the admin profile with a date
-- (and the Client Management screen showed "30 days"). No-op once cleared.
update public.profiles set valid_until = null where role = 'admin' and valid_until is not null;


-- ============================================================
-- 15. READ-ONLY MODE AFTER VALIDITY ENDS
--     Only when the admin has set the Paid model: a client whose profiles.valid_until is in the past
--     can still log in and view everything, but adding / changing / deleting data is refused.
--     Under the Free model, for the admin, and for the service role this never applies, so
--     switching back to Free re-enables everything at once. (The app also greys out the buttons;
--     this is the part that can't be bypassed.)
-- ============================================================
create or replace function public.is_read_only()
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select coalesce(
    (select s.value = 'paid' from public.app_settings s where s.key = 'subscription_model')
    and exists (
      select 1 from public.profiles p
       where p.id = auth.uid()
         and p.role is distinct from 'admin'
         and p.valid_until is not null
         and p.valid_until < now()
    ),
    false);
$$;

create or replace function public.block_writes_when_expired()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null and public.is_read_only() then
    raise exception 'Your validity has ended. Please subscribe to continue the services.'
      using errcode = 'P0001';
  end if;
  return coalesce(new, old);
end;
$$;

do $$
declare t text;
begin
  foreach t in array array[
    'buildings', 'units', 'tenants', 'payments', 'maintenance_requests', 'service_vendors', 'society_notices'
  ] loop
    execute format('drop trigger if exists block_writes_when_expired on public.%I', t);
    execute format(
      'create trigger block_writes_when_expired before insert or update or delete on public.%I
         for each row execute function public.block_writes_when_expired()', t);
  end loop;
end;
$$;

-- ============================================================
-- 16. TEAM ACCESS  (owner invites members; members work on the owner's properties)
--     * The owner defines roles (team_roles) and invites people by mobile number (property_members),
--       choosing which properties each member can see.
--     * A member signs in with their own number. The first sign-in links the invite to their account.
--     * Members can VIEW the assigned properties, units, residents and rent status. What else they can do
--       is set by the role: add residents, record payments, edit / move out residents.
--     * Members can never add, edit or delete a property, unit, bed, service request, vendor or notice,
--       and the app hides reports and revenue totals from them.
--     All of this is enforced here (RLS), not only in the app.
-- ============================================================
create table if not exists public.team_roles (
  id                      uuid        primary key default uuid_generate_v4(),
  owner_id                uuid        not null references public.profiles(id) on delete cascade,
  name                    text        not null check (char_length(name) between 1 and 40),
  can_add_residents       boolean     not null default true,
  can_record_payments     boolean     not null default false,
  can_manage_residents    boolean     not null default false,   -- edit details, move out
  created_at              timestamptz default now(),
  unique (owner_id, name)
);
-- Co-owner level: add / edit / delete properties, units, service requests, vendors and notices, and see reports.
-- Only meaningful together with "all properties" (enforced on property_members below).
alter table public.team_roles add column if not exists can_manage_property boolean not null default false;
alter table public.team_roles add column if not exists can_view_revenue    boolean not null default false;
-- Roles every owner starts with (see ensure_default_team_roles); the app does not let them be deleted.
alter table public.team_roles add column if not exists is_system           boolean not null default false;

create table if not exists public.property_members (
  id              uuid        primary key default uuid_generate_v4(),
  owner_id        uuid        not null references public.profiles(id) on delete cascade,
  member_id       uuid        references public.profiles(id) on delete cascade,   -- set when they first sign in
  phone           text        not null check (phone ~ '^[6-9][0-9]{9}$'),
  full_name       text        check (full_name is null or char_length(full_name) <= 80),
  role_id         uuid        not null references public.team_roles(id) on delete restrict,
  all_properties  boolean     not null default true,
  building_ids    uuid[]      not null default '{}',
  is_active       boolean     not null default true,
  created_at      timestamptz default now(),
  unique (owner_id, phone)
);
-- A member is invited by mobile number only. Clean-up for an earlier email-based version of this table:
-- email-only invites cannot be claimed any more, so they are removed.
delete from public.property_members where phone is null;
alter table public.property_members drop constraint if exists property_members_contact_check;
alter table public.property_members drop constraint if exists property_members_email_check;
drop index if exists public.property_members_owner_email_key;
drop index if exists public.idx_property_members_email;
alter table public.property_members drop column if exists email;
alter table public.property_members alter column phone set not null;
create index if not exists idx_property_members_member on public.property_members(member_id);
create index if not exists idx_property_members_phone  on public.property_members(phone);

alter table public.team_roles       enable row level security;
alter table public.property_members enable row level security;

-- Owner-only changes ----------------------------------------------------------------------------
drop policy if exists "Owner only" on public.team_roles;
create policy "Owner only" on public.team_roles using (auth.uid() = owner_id);

drop policy if exists "Owner only"   on public.property_members;
drop policy if exists "Member sees own" on public.property_members;
create policy "Owner only" on public.property_members
  using (auth.uid() = owner_id)
  with check (
    auth.uid() = owner_id
    and exists (select 1 from public.team_roles r where r.id = role_id and r.owner_id = auth.uid())
    -- a role that can manage properties or see reports must cover all properties
    and (all_properties or not exists (
          select 1 from public.team_roles r
           where r.id = role_id and (r.can_manage_property or r.can_view_revenue)))
  );
create policy "Member sees own" on public.property_members for select using (member_id = auth.uid());

-- member_id is set only by my_team_context() (below), never by a client.
revoke insert, update on public.property_members from anon, authenticated;
grant  insert (owner_id, phone, full_name, role_id, all_properties, building_ids, is_active)
  on public.property_members to authenticated;
grant  update (full_name, role_id, all_properties, building_ids, is_active)
  on public.property_members to authenticated;

-- Does the signed-in user belong to p_owner's team with this permission? (p_building null = any property)
create or replace function public.member_has(p_owner uuid, p_building uuid, p_perm text)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1
      from public.property_members m
      join public.team_roles r on r.id = m.role_id
     where m.member_id = auth.uid()
       and m.owner_id  = p_owner
       and m.is_active
       and (p_building is null or m.all_properties or p_building = any(m.building_ids))
       and case p_perm
             when 'view'             then true
             when 'add_residents'    then r.can_add_residents
             when 'record_payments'  then r.can_record_payments
             when 'manage_residents' then r.can_manage_residents
             when 'manage_property'  then r.can_manage_property
             else false
           end
  );
$$;

create or replace function public.unit_building(p_unit uuid)
returns uuid language sql security definer stable set search_path = public
as $$ select building_id from public.units where id = p_unit; $$;

create or replace function public.tenant_building(p_tenant uuid)
returns uuid language sql security definer stable set search_path = public
as $$ select u.building_id from public.tenants t join public.units u on u.id = t.unit_id where t.id = p_tenant; $$;

-- Member policies (added next to each table's "Owner only" policy; permissive policies are OR-ed) ----
drop policy if exists "Member read" on public.buildings;
create policy "Member read" on public.buildings for select
  using (public.member_has(owner_id, id, 'view'));

drop policy if exists "Member read"   on public.units;
drop policy if exists "Member update" on public.units;
create policy "Member read" on public.units for select
  using (public.member_has(owner_id, building_id, 'view'));
-- A member filling / vacating a room flips is_vacant; the trigger below blocks every other change.
create policy "Member update" on public.units for update
  using      (public.member_has(owner_id, building_id, 'add_residents') or public.member_has(owner_id, building_id, 'manage_residents'))
  with check (public.member_has(owner_id, building_id, 'add_residents') or public.member_has(owner_id, building_id, 'manage_residents'));

create or replace function public.units_member_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null and auth.uid() <> old.owner_id
     and not public.member_has(old.owner_id, old.building_id, 'manage_property')
     and (to_jsonb(new) - 'is_vacant') is distinct from (to_jsonb(old) - 'is_vacant') then
    raise exception 'Only the owner can change a unit.' using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists units_member_guard on public.units;
create trigger units_member_guard before update on public.units
  for each row execute function public.units_member_guard();

drop policy if exists "Member read"   on public.tenants;
drop policy if exists "Member add"    on public.tenants;
drop policy if exists "Member update" on public.tenants;
create policy "Member read" on public.tenants for select
  using (public.member_has(owner_id, public.unit_building(unit_id), 'view'));
create policy "Member add" on public.tenants for insert
  with check (public.member_has(owner_id, public.unit_building(unit_id), 'add_residents'));
create policy "Member update" on public.tenants for update
  using      (public.member_has(owner_id, public.unit_building(unit_id), 'manage_residents'))
  with check (public.member_has(owner_id, public.unit_building(unit_id), 'manage_residents'));

drop policy if exists "Member read"   on public.payments;
drop policy if exists "Member add"    on public.payments;
drop policy if exists "Member update" on public.payments;
create policy "Member read" on public.payments for select
  using (public.member_has(owner_id, public.tenant_building(tenant_id), 'view'));
create policy "Member add" on public.payments for insert
  with check (public.member_has(owner_id, public.tenant_building(tenant_id), 'record_payments'));
create policy "Member update" on public.payments for update
  using      (public.member_has(owner_id, public.tenant_building(tenant_id), 'record_payments'))
  with check (public.member_has(owner_id, public.tenant_building(tenant_id), 'record_payments'));

drop policy if exists "Member read" on public.maintenance_requests;
create policy "Member read" on public.maintenance_requests for select
  using (public.member_has(owner_id, building_id, 'view'));

drop policy if exists "Member read" on public.society_notices;
create policy "Member read" on public.society_notices for select
  using (public.member_has(owner_id, building_id, 'view'));

drop policy if exists "Member read" on public.service_vendors;
create policy "Member read" on public.service_vendors for select
  using (public.member_has(owner_id, null, 'view'));

-- Co-owner level (role can_manage_property): same rights as the owner on properties, units, residents'
-- records, payments, service requests, vendors and notices. Team management and the owner's account stay owner-only.
drop policy if exists "Member manage" on public.buildings;
create policy "Member manage" on public.buildings for all
  using      (public.member_has(owner_id, id, 'manage_property'))
  with check (public.member_has(owner_id, id, 'manage_property'));

drop policy if exists "Member manage" on public.units;
create policy "Member manage" on public.units for all
  using      (public.member_has(owner_id, building_id, 'manage_property'))
  with check (public.member_has(owner_id, building_id, 'manage_property'));

drop policy if exists "Member delete" on public.tenants;
create policy "Member delete" on public.tenants for delete
  using (public.member_has(owner_id, public.unit_building(unit_id), 'manage_property'));

drop policy if exists "Member delete" on public.payments;
create policy "Member delete" on public.payments for delete
  using (public.member_has(owner_id, public.tenant_building(tenant_id), 'manage_property'));

drop policy if exists "Member manage" on public.maintenance_requests;
create policy "Member manage" on public.maintenance_requests for all
  using      (public.member_has(owner_id, building_id, 'manage_property'))
  with check (public.member_has(owner_id, building_id, 'manage_property'));

drop policy if exists "Member manage" on public.society_notices;
create policy "Member manage" on public.society_notices for all
  using      (public.member_has(owner_id, building_id, 'manage_property'))
  with check (public.member_has(owner_id, building_id, 'manage_property'));

drop policy if exists "Member manage" on public.service_vendors;
create policy "Member manage" on public.service_vendors for all
  using      (public.member_has(owner_id, null, 'manage_property'))
  with check (public.member_has(owner_id, null, 'manage_property'));

-- Every owner gets three ready-made roles (safe to call again; existing roles are left alone).
create or replace function public.ensure_default_team_roles()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then return; end if;
  insert into public.team_roles
    (owner_id, name, can_add_residents, can_record_payments, can_manage_residents, can_manage_property, can_view_revenue, is_system)
  values
    (auth.uid(), 'Co-owner',  true,  true,  true,  true,  true,  true),
    (auth.uid(), 'Manager',   true,  true,  true,  false, false, true),
    (auth.uid(), 'Caretaker', false, true,  false, false, false, true)
  on conflict (owner_id, name) do nothing;
end;
$$;
revoke all on function public.ensure_default_team_roles() from public, anon;
grant execute on function public.ensure_default_team_roles() to authenticated;

-- The views used to bypass RLS (they ran with the view owner's rights). Run them as the caller instead.
alter view public.v_vacant_units          set (security_invoker = true);
alter view public.v_monthly_summary       set (security_invoker = true);
alter view public.v_notice_period_tenants set (security_invoker = true);

-- Receipt numbers: only the owner, or a member allowed to record payments, can draw one.
create or replace function public.next_receipt_number(p_owner_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_year int;
  v_seq  int;
begin
  if auth.uid() is not null and p_owner_id is distinct from auth.uid()
     and not public.member_has(p_owner_id, null, 'record_payments') then
    raise exception 'Not allowed' using errcode = '42501';
  end if;

  v_year := case when extract(month from now()) >= 4
                 then extract(year from now())::int
                 else (extract(year from now()) - 1)::int
            end;

  insert into public.receipt_sequences(owner_id, fiscal_year, last_seq)
    values (p_owner_id, v_year, 1)
  on conflict (owner_id) do update
    set last_seq = case
          when receipt_sequences.fiscal_year < v_year then 1
          else receipt_sequences.last_seq + 1
        end,
        fiscal_year = v_year
  returning last_seq into v_seq;

  return 'RCP-' || v_year || '-' || lpad(v_seq::text, 4, '0');
end;
$$;

-- Read-only mode follows the OWNER of the row, so a member is not locked out by their own 30-day
-- default validity, and an owner whose validity ended also stops their team from adding data.
create or replace function public.block_writes_when_expired()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner uuid := coalesce(new.owner_id, old.owner_id);
begin
  if auth.uid() is not null
     and not exists (select 1 from public.profiles a where a.id = auth.uid() and a.role = 'admin')
     and coalesce(
           (select s.value = 'paid' from public.app_settings s where s.key = 'subscription_model')
           and exists (
             select 1 from public.profiles o
              where o.id = v_owner
                and o.role is distinct from 'admin'
                and o.valid_until is not null
                and o.valid_until < now()
           ),
           false)
  then
    raise exception 'Your validity has ended. Please subscribe to continue the services.'
      using errcode = 'P0001';
  end if;
  return coalesce(new, old);
end;
$$;

-- What the app needs after sign-in: links any invite sent to this user's VERIFIED mobile number (SMS login
-- verifies it on every sign-in; email-login users verify it once from the Home screen), then returns the
-- teams they belong to (owner name, UPI for reminders, permissions, assigned properties).
create or replace function public.my_team_context()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_phone text;
begin
  if auth.uid() is null then return '[]'::jsonb; end if;

  select phone_number into v_phone from public.profiles where id = auth.uid();
  if v_phone is not null then
    update public.property_members set member_id = auth.uid()
     where phone = v_phone and member_id is null and owner_id <> auth.uid();
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'owner_id',             m.owner_id,
             'owner_name',           o.full_name,
             'owner_upi',            o.upi_id,
             'owner_upi_phone',      o.upi_phone,
             'role_name',            r.name,
             'all_properties',       m.all_properties,
             'building_ids',         to_jsonb(m.building_ids),
             'can_add_residents',    r.can_add_residents,
             'can_record_payments',  r.can_record_payments,
             'can_manage_residents', r.can_manage_residents,
             'can_manage_property',  r.can_manage_property,
             'can_view_revenue',     r.can_view_revenue
           ) order by m.created_at)
      from public.property_members m
      join public.team_roles r on r.id = m.role_id
      join public.profiles   o on o.id = m.owner_id
     where m.member_id = auth.uid() and m.is_active
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.my_team_context() from public, anon;
grant execute on function public.my_team_context() to authenticated;


-- Outstanding screen: record count and unpaid total, worked out in the database so the app never has to
-- download every unpaid payment. Runs as the caller, so row-level security still applies.
-- p_from / p_to limit the payment month (p_to is exclusive); leave both null for all time.
create or replace function public.outstanding_summary(
  p_owner    uuid,
  p_building uuid default null,
  p_from     date default null,
  p_to       date default null
)
returns table (record_count bigint, total numeric)
language sql
stable
security invoker
set search_path = public
as $$
  select count(*), coalesce(sum(p.outstanding), 0)
    from public.payments p
    join public.tenants  t on t.id = p.tenant_id
    join public.units    u on u.id = t.unit_id
   where p.owner_id = p_owner
     and p.status <> 'Paid'
     and (p_from     is null or p.payment_month >= p_from)
     and (p_to       is null or p.payment_month <  p_to)
     and (p_building is null or u.building_id = p_building);
$$;
revoke all on function public.outstanding_summary(uuid, uuid, date, date) from public, anon;
grant execute on function public.outstanding_summary(uuid, uuid, date, date) to authenticated;

-- ────────────────────────────────────────────────────────────
-- Reload PostgREST schema cache
-- ────────────────────────────────────────────────────────────
notify pgrst, 'reload schema';

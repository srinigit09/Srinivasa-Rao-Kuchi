-- ============================================================
-- Phone verification migration (run AFTER secure_login.sql)
--   * profiles.phone_number becomes server-controlled: a user can no longer
--     write it, only the verify-phone edge function and the admin can
--   * adds the admin switch app_settings.require_phone_verification
--
-- Run ONCE in Supabase Dashboard > SQL Editor.
-- ============================================================

-- 1. phone_number is set only by the server (verify-phone) or the admin ------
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

-- 2. Admin switch (the app reads it after login) -----------------------------
insert into public.app_settings (key, value) values ('require_phone_verification', 'false')
on conflict (key) do nothing;

drop policy if exists "Read public settings" on public.app_settings;
create policy "Read public settings" on public.app_settings
  for select using (key in ('login_mode', 'subscription_model', 'require_phone_verification'));

notify pgrst, 'reload schema';

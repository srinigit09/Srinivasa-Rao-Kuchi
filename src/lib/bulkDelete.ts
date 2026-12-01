import { supabase } from './supabase';

// Bulk deletes for the list screens. Each returns an error message, or null on success.

export async function deleteBuildings(ids: string[]): Promise<string | null> {
  if (ids.length === 0) return null;
  // units, residents, payments, requests and notices of these properties go with them (ON DELETE CASCADE)
  const { error } = await supabase.from('buildings').delete().in('id', ids);
  return error ? error.message : null;
}

export async function deleteMaintenanceRequests(ids: string[]): Promise<string | null> {
  if (ids.length === 0) return null;
  const { error } = await supabase.from('maintenance_requests').delete().in('id', ids);
  return error ? error.message : null;
}

export async function deleteNotices(ids: string[]): Promise<string | null> {
  if (ids.length === 0) return null;
  const { error } = await supabase.from('society_notices').delete().in('id', ids);
  return error ? error.message : null;
}

export async function deleteVendors(ids: string[]): Promise<string | null> {
  if (ids.length === 0) return null;
  const { error } = await supabase.from('service_vendors').delete().in('id', ids);
  return error ? error.message : null;
}

export async function deleteUnits(ids: string[]): Promise<string | null> {
  if (ids.length === 0) return null;
  const { error } = await supabase.from('units').delete().in('id', ids);
  return error ? error.message : null;
}

/** Deletes residents, then re-evaluates "vacant" on the units they were living in. */
export async function deleteTenants(ids: string[]): Promise<string | null> {
  if (ids.length === 0) return null;

  const { data: rows } = await supabase.from('tenants').select('unit_id').in('id', ids);
  const unitIds = Array.from(new Set((rows ?? []).map((r: any) => r.unit_id as string)));

  const { error } = await supabase.from('tenants').delete().in('id', ids);
  if (error) return error.message;

  if (unitIds.length > 0) {
    const [{ data: units }, { data: active }] = await Promise.all([
      supabase.from('units').select('id, total_beds, buildings(building_type)').in('id', unitIds),
      supabase.from('tenants').select('unit_id').in('unit_id', unitIds).eq('is_active', true),
    ]);
    const counts: Record<string, number> = {};
    (active ?? []).forEach((t: any) => { counts[t.unit_id] = (counts[t.unit_id] ?? 0) + 1; });

    await Promise.all((units ?? []).map((u: any) => {
      const count = counts[u.id] ?? 0;
      const isPG = u.buildings?.building_type === 'pg';
      const vacant = isPG ? count < (u.total_beds ?? 1) : count === 0;
      return supabase.from('units').update({ is_vacant: vacant }).eq('id', u.id);
    }));
  }
  return null;
}

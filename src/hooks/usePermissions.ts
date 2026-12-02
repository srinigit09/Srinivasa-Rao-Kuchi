import { useAuth } from '../context/AuthContext';

export interface Permissions {
  /** invited team member (not the account owner) */
  isMember: boolean;
  /** add / edit / delete properties, units, beds, service requests, vendors, notices - owner and Co-owner role */
  canManageProperty: boolean;
  /** reports, revenue totals and collected / outstanding amounts - owner and Co-owner role */
  canViewRevenue: boolean;
  canAddResidents: boolean;
  canRecordPayments: boolean;
  /** edit resident details, move out, delete a resident */
  canManageResidents: boolean;
  /** team roles and members - owner only */
  canManageTeam: boolean;
}

// The owner can do everything. A team member gets what the owner's role allows. This only decides
// what the app shows; the same rules are enforced by the database (see "TEAM ACCESS" in supabase_schema.sql).
export function usePermissions(): Permissions {
  const { team, isMember } = useAuth();
  if (!isMember || !team) {
    return {
      isMember: false, canManageProperty: true, canViewRevenue: true,
      canAddResidents: true, canRecordPayments: true, canManageResidents: true, canManageTeam: true,
    };
  }
  return {
    isMember: true,
    canManageProperty: !!team.can_manage_property,
    canViewRevenue: !!team.can_view_revenue,
    canAddResidents: team.can_add_residents,
    canRecordPayments: team.can_record_payments,
    canManageResidents: team.can_manage_residents,
    canManageTeam: false,
  };
}

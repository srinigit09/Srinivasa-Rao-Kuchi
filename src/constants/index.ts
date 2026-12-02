import { BuildingType } from '../types';

export const COLORS = {
  primary: '#2563EB',      // blue-600
  primaryLight: '#DBEAFE', // blue-100
  primaryDark: '#1D4ED8',
  secondary: '#7C3AED',    // purple-600
  secondaryLight: '#EDE9FE',
  accent: '#0D9488',       // teal-600
  accentLight: '#CCFBF1',
  success: '#16A34A',      // green-600
  successLight: '#DCFCE7',
  warning: '#D97706',      // amber-600
  warningLight: '#FEF3C7',
  danger: '#DC2626',       // red-600
  dangerLight: '#FEE2E2',
  surface: '#F9FAFB',
  surfaceCard: '#FFFFFF',
  border: '#E5E7EB',
  text: '#111827',
  muted: '#6B7280',
  white: '#FFFFFF',
  bg: '#F3F4F6',
};

/** Short property type text (no emoji) for places that show a property name, e.g. "PG/Hostel". */
export const propertyTypeLabel = (type?: BuildingType | string | null): string => {
  const badge = PROPERTY_TYPES.find(p => p.id === type)?.badge;
  return badge ? badge.split(' ').slice(1).join(' ') : 'Property';
};

/** "Sunrise Heights (PG/Hostel)": a property name followed by its type. */
export const propertyWithType = (name?: string | null, type?: BuildingType | string | null): string =>
  `${name ?? '—'} (${propertyTypeLabel(type)})`;

export const PROPERTY_TYPES: { id: BuildingType; label: string; icon: string; subtitle: string; badge: string }[] = [
  {
    id: 'pg',
    label: 'PG / Hostel',
    icon: 'bed',
    subtitle: 'Bed & Room sharing for students/workers',
    badge: '🏨 PG/Hostel',
  },
  {
    id: 'apartment',
    label: 'Standalone Apartment',
    icon: 'layers',
    subtitle: 'Mixed Owners & Tenants with basic maintenance',
    badge: '🏬 Apartment',
  },
  {
    id: 'gated_community',
    label: 'Gated Community / Society',
    icon: 'shield-checkmark',
    subtitle: 'Association, Amenities, Security, Society dues',
    badge: '🏰 Community',
  },
  {
    id: 'individual_house',
    label: 'Individual House',
    icon: 'home',
    subtitle: 'Independent Villa, Bungalow, Row House',
    badge: '🏡 House',
  },
  {
    id: 'commercial',
    label: 'Commercial Property',
    icon: 'briefcase',
    subtitle: 'Shops, Offices, Showrooms, Warehouses, Complexes',
    badge: '💼 Commercial',
  },
];

export const RESIDENTIAL_UNIT_TYPES = [
  'Room',
  '1RK',
  '1BHK',
  '2BHK',
  '3BHK',
  '4BHK',
  '5BHK',
  'Villa',
  'Duplex',
  'Penthouse',
  'Entire Floor',
  'Entire Building',
] as const;

export const COMMERCIAL_UNIT_TYPES = [
  'Shop / Retail Store',
  'Office Space',
  'Showroom',
  'Warehouse / Godown',
  'Co-working Desk',
  'Commercial Floor',
  'Entire Building / Complex',
  'Restaurant / Cafe',
  'Clinic / Pharmacy',
  'Industrial Shed',
] as const;

export const PG_UNIT_TYPES = ['Single', '2-Sharing', '3-Sharing', '4-Sharing', '5-Sharing'] as const;
export const PAYMENT_MODES = ['Cash', 'UPI', 'Bank Transfer', 'Cheque'] as const;
export const ID_TYPES = ['Aadhaar', 'PAN', 'Passport', 'Driving License'] as const;

export const RESIDENT_TYPES = [
  { id: 'tenant', label: 'Tenant (Rent Payer)' },
  { id: 'owner_occupant', label: 'Owner Resident (Maintenance Payer)' },
  { id: 'guest', label: 'Guest / Short Stay' },
] as const;

export const STAY_TYPES = [
  { id: 'month', label: 'Month Wise' },
  { id: 'week', label: 'Week Wise' },
  { id: 'day', label: 'Day Wise' },
] as const;

export const MAINTENANCE_CATEGORIES = [
  'Plumbing',
  'Electrical',
  'Carpentry',
  'Painting',
  'Appliance',
  'Cleaning',
  'Pest Control',
  'Security/Gate',
  'Lift/Elevator',
  'Society General',
  'Other',
] as const;

export const MAINTENANCE_PRIORITIES = ['Low', 'Medium', 'High', 'Emergency'] as const;
export const MAINTENANCE_STATUSES = ['Reported', 'In Progress', 'Scheduled', 'Resolved', 'Cancelled'] as const;

export const SOCIETY_NOTICE_CATEGORIES = [
  'General',
  'Maintenance',
  'Emergency',
  'Meeting',
  'Festival/Event',
  'Rules',
] as const;

/** What the user sees for a payment status. Stored values stay 'Paid' / 'Partial' (and the Residents list's 'Due'). */
export const statusLabel = (status: string): string =>
  status === 'Paid' ? 'Fully Paid' : status === 'Partial' ? 'Partially Paid' : status === 'Due' ? 'Unpaid' : status;

export const STATUS_COLOR: Record<string, string> = {
  Paid: '#16A34A',
  Partial: '#D97706',
  Pending: '#DC2626',
  Reported: '#2563EB',
  'In Progress': '#D97706',
  Scheduled: '#7C3AED',
  Resolved: '#16A34A',
  Cancelled: '#6B7280',
};

export const STATUS_BG: Record<string, string> = {
  Paid: '#DCFCE7',
  Partial: '#FEF3C7',
  Pending: '#FEE2E2',
  Reported: '#DBEAFE',
  'In Progress': '#FEF3C7',
  Scheduled: '#EDE9FE',
  Resolved: '#DCFCE7',
  Cancelled: '#F3F4F6',
};

export const MONTHS = [
  'January','February','March','April','May','June',
  'July','August','September','October','November','December',
];

// Where team members install the app from (Play Store / App Store / web link). Sent in the team invite message.
export const APP_DOWNLOAD_URL = process.env.EXPO_PUBLIC_APP_DOWNLOAD_URL ?? '';

export const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
export const SUPABASE_ANON_KEY = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '';

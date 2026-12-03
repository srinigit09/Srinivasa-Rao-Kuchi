import { Linking, Platform, Alert } from 'react-native';

// ── Native date helpers (no date-fns dependency) ─────────────────────────────

/** Parse an ISO date string — same as date-fns parseISO */
const _parse = (dateStr: string): Date => new Date(dateStr);

/** "d MMM yyyy"  e.g. "5 Jan 2025" */
const _formatDate = (d: Date): string =>
  d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

/** "MMMM yyyy"  e.g. "January 2025" */
const _formatMonth = (d: Date): string =>
  d.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });

/** "yyyy-MM-dd"  e.g. "2025-01-05" */
const _formatYMD = (d: Date): string => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

// ── Exported utils ────────────────────────────────────────────────────────────

export const formatCurrency = (amount: number): string =>
  `₹${amount.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;

export const formatDate = (dateStr: string | null): string => {
  if (!dateStr) return '—';
  return _formatDate(_parse(dateStr));
};

/** "Moved in 5 Jan 2026", or "Moving in 15 Dec 2026" when the move-in date is still ahead (a booking). */
export const formatMoveIn = (dateStr: string | null): string => {
  if (!dateStr) return 'Move-in date not set';
  const today = new Date();
  const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  return `${dateStr.slice(0, 10) > todayStr ? 'Moving in' : 'Moved in'} ${formatDate(dateStr)}`;
};
/**
 * The name shown for a PG bed. A resident keeps a fixed slot (1, 2, 3…); the owner can give each slot
 * a name of their own (A1, 2B, Window…) which is stored per room in units.bed_labels.
 * Falls back to the slot number when no name was set.
 */
export const bedLabel = (labels: (string | null)[] | null | undefined, slot: number): string =>
  labels?.[slot - 1]?.trim() || String(slot);

/** "101" for most properties, "101 · Bed A1" for a PG resident that has a bed assigned. */
export const formatUnitBed = (
  unitNumber: string | null | undefined,
  bedNumber: number | null | undefined,
  buildingType: string | null | undefined,
  bedLabels?: (string | null)[] | null,
): string => {
  const unit = unitNumber ?? '—';
  return buildingType === 'pg' && bedNumber ? `${unit} · Bed ${bedLabel(bedLabels, bedNumber)}` : unit;
};



export const formatMonth = (dateStr: string): string =>
  _formatMonth(_parse(dateStr));

export const currentMonthDate = (): string => {
  const now = new Date();
  return _formatYMD(new Date(now.getFullYear(), now.getMonth(), 1));
};

/** Checks an ID number against the chosen proof type. Returns the cleaned number, or an error message. */
export const checkIdNumber = (idType: string, raw: string): { value: string } | { error: string } => {
  const compact = raw.replace(/[\s-]/g, '').toUpperCase();
  if (!compact) return { error: `Enter the ${idType} number` };
  if (idType === 'Aadhaar') return /^\d{12}$/.test(compact) ? { value: compact } : { error: 'Aadhaar number must be 12 digits' };
  if (idType === 'PAN') return /^[A-Z]{5}\d{4}[A-Z]$/.test(compact) ? { value: compact } : { error: 'Enter a valid PAN, like ABCDE1234F' };
  return /^[A-Z0-9/]{5,20}$/.test(compact) ? { value: compact } : { error: `Enter a valid ${idType} number` };
};

export const openWhatsApp = (phone: string, message: string) => {
  const cleaned = phone.replace(/\D/g, '');
  const intl = cleaned.startsWith('91') ? cleaned : `91${cleaned}`;
  const encoded = encodeURIComponent(message);
  Linking.openURL(`https://wa.me/${intl}?text=${encoded}`);
};

// name@bank, e.g. owner@okhdfcbank
const UPI_ID_RE = /^[a-zA-Z0-9._-]{2,256}@[a-zA-Z]{2,64}$/;
export const isValidUpiId = (v: string): boolean => UPI_ID_RE.test(v.trim());

/** The 10-digit number from what the owner typed (drops spaces, +91 or a leading 0), or '' if it is not one. */
export const normalizeUpiPhone = (v: string): string => {
  const d = v.replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, '');
  return /^[6-9]\d{9}$/.test(d) ? d : '';
};

/** upi://pay link that opens the tenant's UPI app with payee, amount and note filled in. */
const buildUpiLink = (p: { upiId: string; payeeName?: string; amount: number; note?: string }): string => {
  const q = [`pa=${encodeURIComponent(p.upiId.trim())}`];
  if (p.payeeName?.trim()) q.push(`pn=${encodeURIComponent(p.payeeName.trim())}`);
  if (p.amount > 0) q.push(`am=${p.amount.toFixed(2)}`);
  q.push('cu=INR');
  if (p.note?.trim()) q.push(`tn=${encodeURIComponent(p.note.trim().slice(0, 50))}`);
  return `upi://pay?${q.join('&')}`;
};

/** Owner's UPI details for reminders: the owner's own profile, or the owner's details for a team member. */
export const ownerUpiDetails = (
  profile: { full_name?: string | null; upi_id?: string | null; upi_phone?: string | null } | null | undefined,
  team: { owner_name?: string | null; owner_upi?: string | null; owner_upi_phone?: string | null } | null | undefined,
) => ({
  upiId: (team ? team.owner_upi : profile?.upi_id) || undefined,
  upiPhone: (team ? team.owner_upi_phone : profile?.upi_phone) || undefined,
  payeeName: (team ? team.owner_name : profile?.full_name) || undefined,
});

export const buildReminderMessage = (params: {
  tenantName: string;
  buildingName: string;
  unitNumber: string;
  month: string;
  amountDue: number;
  upiId?: string;
  upiPhone?: string;
  payeeName?: string;
}): string => {
  const { tenantName, buildingName, unitNumber, month, amountDue, upiId, upiPhone, payeeName } = params;
  let msg = `Dear ${tenantName},\n\nThis is a reminder that your rent for *${month}* is due.\n\n🏠 Property: ${buildingName} - ${unitNumber}\n💰 Amount: ${formatCurrency(amountDue)}\n\nPlease make the payment at your earliest convenience.`;
  if (upiId || upiPhone) {
    msg += `\n\n*Pay via UPI*`;
    if (upiId) msg += `\n📱 UPI ID: ${upiId}`;
    if (upiPhone) msg += `\n📞 UPI Number: ${upiPhone}`;
    if (upiId && isValidUpiId(upiId) && amountDue > 0) {
      msg += `\n🔗 Pay link: ${buildUpiLink({ upiId, payeeName, amount: amountDue, note: `Rent ${month} ${unitNumber}` })}`;
    }
  }
  msg += `\n\nThank you!`;
  return msg;
};

/** Team invite sent on WhatsApp. The steps follow the app's current login mode (admin setting). */
export const buildMemberInviteMessage = (p: {
  memberName: string; ownerName: string; roleName: string;
  loginMode: 'phone' | 'email'; appUrl?: string;
}): string => {
  const owner = p.ownerName || 'The owner';
  let msg = `Hi${p.memberName ? ` ${p.memberName}` : ''},\n\n${owner} has added you to their properties on *RentEase* as *${p.roleName}*.\n`;
  let step = 1;
  msg += `\n${step++}. Install the RentEase app${p.appUrl ? `:\n${p.appUrl}` : ''}`;
  if (p.loginMode === 'phone') {
    msg += `\n${step++}. Sign in with *this mobile number* (you will get an OTP by SMS)`;
  } else {
    msg += `\n${step++}. Sign in with your email (you will get a one-time code)`;
    msg += `\n${step++}. Go to *Settings* > *Verify your mobile number* and verify *this mobile number*`;
  }
  msg += `\n${step}. You will see ${owner === 'The owner' ? 'their' : `${owner}'s`} properties.\n\nThank you!`;
  return msg;
};

export const buildReceiptMessage = (receiptNumber: string, tenantName: string, month: string): string =>
  `Dear ${tenantName},\n\nPlease find attached your rent receipt *${receiptNumber}* for *${month}*.\n\nThank you!`;

export const showAlert = (title: string, message?: string, buttons?: { text: string; onPress?: () => void; style?: 'default' | 'cancel' | 'destructive' }[]) => {
  if (Platform.OS === 'web') {
    const fullMsg = message ? `${title}\n\n${message}` : title;
    if (buttons && buttons.length > 1) {
      const confirmed = window.confirm(fullMsg);
      if (confirmed) {
        const confirmBtn = buttons.find(b => b.style !== 'cancel') || buttons[0];
        confirmBtn?.onPress?.();
      } else {
        const cancelBtn = buttons.find(b => b.style === 'cancel');
        cancelBtn?.onPress?.();
      }
    } else {
      window.alert(fullMsg);
      buttons?.[0]?.onPress?.();
    }
  } else {
    Alert.alert(title, message, buttons as any);
  }
};

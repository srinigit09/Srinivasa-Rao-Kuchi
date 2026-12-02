import { useAuth } from '../context/AuthContext';

export interface SubscriptionInfo {
  /** null = no expiry applies */
  daysLeft: number | null;
  /** validity has ended (only ever true under the Paid model, never for the admin) */
  isExpired: boolean;
  /** validity ends within 7 days */
  isWarning: boolean;
  /** expired: the app stays usable for viewing, but add / edit / delete is switched off */
  isReadOnly: boolean;
  /** show the "Please subscribe" link: from 7 days before expiry onwards */
  showSubscribe: boolean;
  plan: string;
}

const WARNING_DAYS = 7;

// profiles.valid_until is the single expiry date. The admin switch Free / Paid decides whether
// it is enforced: under Free nothing is ever restricted and no payment options are shown.
export function useSubscription(): SubscriptionInfo {
  const { profile, settings, isMember } = useAuth();

  const plan = profile?.subscription_plan ?? 'unlimited';
  const none: SubscriptionInfo = {
    daysLeft: null, isExpired: false, isWarning: false, isReadOnly: false, showSubscribe: false, plan,
  };

  // A team member works under the owner's account: the owner's validity applies (enforced by the database)
  if (!profile || isMember || profile.role === 'admin' || settings.subscriptionModel !== 'paid' || !profile.valid_until) {
    return none;
  }

  const msLeft = new Date(profile.valid_until).getTime() - Date.now();
  const isExpired = msLeft <= 0;
  const daysLeft = isExpired ? 0 : Math.ceil(msLeft / (24 * 60 * 60 * 1000));
  const isWarning = !isExpired && daysLeft <= WARNING_DAYS;

  return { daysLeft, isExpired, isWarning, isReadOnly: isExpired, showSubscribe: isExpired || isWarning, plan };
}

// Subscription plans the admin can give to clients. A plan is just a validity period:
// it sets profiles.valid_until (null = never expires).

export type PlanName = 'unlimited' | '30days' | '1year' | 'custom';

export const PLAN_LABELS: Record<PlanName, string> = {
  unlimited: 'Unlimited',
  '30days': '30 Days',
  '1year': '1 Year',
  custom: 'Custom',
};

const DAY_MS = 24 * 60 * 60 * 1000;

export function planDays(plan: PlanName, customDays: string): number | null {
  if (plan === 'unlimited') return null;
  if (plan === '30days') return 30;
  if (plan === '1year') return 365;
  const n = parseInt(customDays, 10);
  return n > 0 ? n : 30;
}

/** ISO timestamp the plan ends at, counted from now. null = never expires. */
export function planValidUntil(plan: PlanName, customDays: string): string | null {
  const days = planDays(plan, customDays);
  return days === null ? null : new Date(Date.now() + days * DAY_MS).toISOString();
}

/** The profile columns a plan changes. subscription_expires_at mirrors valid_until. */
export function planProfileFields(plan: PlanName, customDays: string) {
  const validUntil = planValidUntil(plan, customDays);
  return {
    subscription_plan: plan,
    subscription_starts_at: new Date().toISOString(),
    subscription_expires_at: validUntil,
    valid_until: validUntil,
  };
}

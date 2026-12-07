import type { User } from '@/lib/supabase-auth';

export interface SubscriptionState {
  plan: string;
  subscription_status: string;
  apiRequestLimit: number | null;
  requestAllowancePeriod?: 'utc_daily';
  requestPolicyVersion?: string;
  purchaseRequestLimits?: { pro: number; pro_max: number | null };
  subscriptionStartedAt: string | null;
  subscriptionExpiresAt: string | null;
  activePro: boolean;
  activeTrial?: boolean;
  expired: boolean;
  canPurchasePro: boolean;
  canPurchaseProMax: boolean;
  // Pay as you go: prepaid credit, no end date (subscriptionExpiresAt is null).
  activePayg?: boolean;
  canTopUp?: boolean;
  secondsRemaining: number;
  serverTime: string;
}
export async function readSubscription(user: User): Promise<SubscriptionState> {
  const token = await user.getIdToken();
  const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5002';
  const response = await fetch(`${base}/api/v1/checkout/subscription-status`, {
    headers: { Authorization: `Bearer ${token}` }, cache: 'no-store',
  });
  if (!response.ok) throw Object.assign(new Error('Subscription verification unavailable.'), { status: response.status });
  return response.json();
}

// Called only as part of verified Customer session establishment. The server
// owns eligibility, dates and usage; a retry cannot restart an existing Trial.
export async function establishCustomerTrial(user: User): Promise<void> {
  const token = await user.getIdToken();
  const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5002';
  const response = await fetch(`${base}/api/v1/free-trial/session`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}` }, cache: 'no-store',
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null;
    throw Object.assign(new Error('Customer Trial verification unavailable.'), { status: response.status, reason: body?.error });
  }
}

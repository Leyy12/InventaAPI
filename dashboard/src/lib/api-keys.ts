import { withRecentMfa } from './supabase-auth';

type AuthenticatedUser = { getIdToken: () => Promise<string> };

export class ApiKeyRequestError extends Error {
  constructor(message: string, readonly code: string) { super(message); }
}

export async function apiKeyRequest(user: AuthenticatedUser, path = '', options: RequestInit = {}) {
  const baseUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5002';
  // Revoking or replacing a key may ask for the authenticator code again (two-factor accounts).
  const response = await withRecentMfa(async () => {
    const headers = new Headers(options.headers);
    headers.set('Authorization', `Bearer ${await user.getIdToken()}`);
    if (options.body) headers.set('Content-Type', 'application/json');
    return fetch(`${baseUrl}/api/v1/api-keys${path}`, { ...options, headers, cache: 'no-store' });
  });
  const data = await response.json();
  if (!response.ok) throw new ApiKeyRequestError(
    data.message || data.error || 'API-key operation failed.',
    typeof data.error === 'string' ? data.error : 'API_KEY_OPERATION_FAILED',
  );
  return data;
}

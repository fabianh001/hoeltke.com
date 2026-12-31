import { getTurnstileToken } from './turnstile';

/** Ask the server to send a confirmation email. Rejects unless it accepted. */
export async function requestSubscription(
  { email, website = '' }: { email: string; website?: string },
  signal?: AbortSignal
): Promise<void> {
  const turnstileToken = await getTurnstileToken();
  const response = await fetch('/api/subscribe', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, website, turnstileToken }),
    signal,
  });
  if (!response.ok) throw new Error('Subscribe request failed');
}

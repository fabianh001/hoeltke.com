import { getTurnstileToken } from './turnstile';

const GENERIC = 'Couldn’t subscribe. Please reload the page and try again.';
const BLOCKED =
  'Couldn’t run the bot check. If you use an ad blocker, pause it for this page and try again.';
const BY_STATUS: Record<number, string> = {
  400: 'That email address doesn’t look right.',
  429: 'Too many attempts. Please wait 10 minutes and try again.',
  503: 'Sign-ups are paused for today. Please try again tomorrow.',
};

/** An error whose message can be shown to the visitor. */
export class SubscribeError extends Error {}

export const subscribeErrorMessage = (error: unknown): string =>
  error instanceof SubscribeError ? error.message : GENERIC;

/** Ask the server to send a confirmation email. Rejects unless it accepted. */
export async function requestSubscription(
  { email, website = '' }: { email: string; website?: string },
  signal?: AbortSignal
): Promise<void> {
  const turnstileToken = await getTurnstileToken().catch(() => {
    throw new SubscribeError(BLOCKED);
  });
  const response = await fetch('/api/subscribe', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, website, turnstileToken }),
    signal,
  });
  if (!response.ok) throw new SubscribeError(BY_STATUS[response.status] ?? GENERIC);
}

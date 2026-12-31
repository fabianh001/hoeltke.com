import { afterEach, expect, test, vi } from 'vitest';
import { getTurnstileToken } from './turnstile';

afterEach(() => { document.head.innerHTML = ''; document.body.innerHTML = ''; });

test('is a no-op without a site key', async () => {
  expect(await getTurnstileToken('')).toBeUndefined();
  expect(document.querySelector('script')).toBeNull();
});

test('a stalled script load times out and can be retried', async () => {
  vi.useFakeTimers();
  try {
    const stalled = expect(getTurnstileToken('key')).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(15_000);
    await stalled;
    expect(document.querySelector('script')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test('a blocked script rejects, a retry loads it again and cleans up the widget', async () => {
  const first = getTurnstileToken('key');
  document.querySelector('script')!.onerror!(new Event('error'));
  await expect(first).rejects.toThrow();

  const api = {
    render: vi.fn((_: HTMLElement, o: Record<string, unknown>) => {
      queueMicrotask(() => (o.callback as (t: string) => void)('token'));
      return 'id';
    }),
    remove: vi.fn(),
  };
  vi.stubGlobal('turnstile', api);
  const second = getTurnstileToken('key');
  document.querySelector('script')!.onload!(new Event('load'));
  expect(await second).toBe('token');
  expect(api.remove).toHaveBeenCalledWith('id');
  expect(document.body.children).toHaveLength(0);
  vi.unstubAllGlobals();
});

test('a passing hiccup is retried, repeated or configuration errors give up', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.resetModules();
  const { getTurnstileToken } = await import('./turnstile');
  // The loaded API is cached, so route every run through one delegating object.
  let current: string[] = [];
  const api = {
    remove: vi.fn(),
    render: (_: HTMLElement, o: Record<string, (v: string) => void>) => {
      queueMicrotask(() => current.forEach((s) => (s === 'ok' ? o.callback('token') : o['error-callback'](s))));
      return 'id';
    },
  };
  vi.stubGlobal('turnstile', api);
  const attempt = (script: string[]) => {
    current = script;
    const token = getTurnstileToken('key');
    document.querySelector<HTMLScriptElement>('script')?.onload?.(new Event('load'));
    return token;
  };
  expect(await attempt(['300010', 'ok'])).toBe('token');
  await expect(attempt(['300010', '300010', '300010'])).rejects.toThrow();
  await expect(attempt(['110200'])).rejects.toThrow();
  vi.unstubAllGlobals();
  warn.mockRestore();
});

test('a blocked bot check names the ad blocker as a possible cause', async () => {
  vi.stubEnv('PUBLIC_TURNSTILE_SITE_KEY', 'key');
  vi.resetModules();
  const fresh = await import('./subscribe-request');
  const request = fresh.requestSubscription({ email: 'a@b.co' }).catch(fresh.subscribeErrorMessage);
  document.querySelector<HTMLScriptElement>('script')!.onerror!(new Event('error'));
  expect(await request).toMatch(/ad blocker/);
  vi.unstubAllEnvs();
});

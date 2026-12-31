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

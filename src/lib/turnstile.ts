/**
 * Cloudflare Turnstile, loaded only when somebody submits a sign-up form.
 * Without PUBLIC_TURNSTILE_SITE_KEY at build time this is a no-op, matching a
 * server without TURNSTILE_SECRET_KEY.
 */
interface Turnstile {
  render(container: HTMLElement, options: Record<string, unknown>): string | undefined;
  remove(id: string): void;
}
type TurnstileWindow = Window & { turnstile?: Turnstile };

const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
const LOAD_TIMEOUT_MS = 15_000;
/** Long enough for a visitor to answer the occasional interactive check. */
const TIMEOUT_MS = 60_000;
/** Turnstile retries by itself, so only give up when it keeps failing. */
const MAX_ERRORS = 3;

let loading: Promise<Turnstile> | null = null;

function load(): Promise<Turnstile> {
  loading ??= new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement('script');
    const fail = () => {
      clearTimeout(timer);
      loading = null; // let the next submit try again
      script.remove();
      reject(new Error('Turnstile failed to load'));
    };
    const timer = setTimeout(fail, LOAD_TIMEOUT_MS); // a stalled request fires no event
    script.src = SCRIPT;
    script.async = true;
    script.onload = () => {
      clearTimeout(timer);
      const api = (window as TurnstileWindow).turnstile;
      if (api) resolve(api);
      else fail();
    };
    script.onerror = fail;
    document.head.append(script);
  });
  return loading;
}

/** A fresh single-use token, or undefined when Turnstile is not configured. */
export async function getTurnstileToken(
  siteKey: string | undefined = import.meta.env.PUBLIC_TURNSTILE_SITE_KEY
): Promise<string | undefined> {
  if (!siteKey) return undefined;
  const api = await load();
  const box = document.createElement('div');
  // Stays empty unless Cloudflare wants the visitor to interact.
  box.style.cssText = 'position:fixed;right:20px;bottom:20px;z-index:1000';
  document.body.append(box);

  let id: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<string>((resolve, reject) => {
      const fail = () => reject(new Error('Turnstile check failed'));
      let errors = 0;
      timer = setTimeout(fail, TIMEOUT_MS);
      id = api.render(box, {
        sitekey: siteKey,
        action: 'subscribe',
        appearance: 'interaction-only',
        callback: resolve,
        // No timeout-callback: Turnstile then resets the box for another try.
        'error-callback': (code: unknown) => {
          console.warn('Turnstile error', code);
          errors += 1;
          // 110xxx is a wrong site key or domain, which no retry can fix
          if (errors >= MAX_ERRORS || String(code).startsWith('110')) fail();
          return true; // logged here, so Turnstile need not
        },
        'unsupported-callback': fail,
      });
    });
  } finally {
    clearTimeout(timer);
    if (id) api.remove(id);
    box.remove();
  }
}

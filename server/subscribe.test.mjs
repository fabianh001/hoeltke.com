import { createServer } from 'node:http';
import { expect, test, vi } from 'vitest';
import { makeToken, verifyToken, createHandler } from './subscribe.mjs';

const SECRET = 'test-secret';
const ENV = { RESEND_API_KEY: 'k', RESEND_SEGMENT_ID: 'seg', SUBSCRIBE_HMAC_SECRET: SECRET };
const TEMPLATE = { subject: 'confirm', html: '<a href="{{confirm_url}}">go</a>' };

/** Run one request against a fresh handler; returns { status, headers, body }. */
async function request(handler, path, init = {}) {
  const server = createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { redirect: 'manual', ...init });
  const body = await res.text();
  server.close();
  return { status: res.status, headers: res.headers, body };
}

test('token round-trips and rejects tampering/expiry', () => {
  const token = makeToken('a@b.co', SECRET);
  expect(verifyToken(token, SECRET)).toBe('a@b.co');
  expect(verifyToken(token + 'x', SECRET)).toBeNull();
  expect(verifyToken(token, 'other-secret')).toBeNull();
  const future = Date.now() + 49 * 60 * 60 * 1000; // past the 48 h TTL
  expect(verifyToken(token, SECRET, future)).toBeNull();
});

test('verifyToken round-trips an email containing | in the local part', () => {
  // '|' is legal in an email local part and passes EMAIL_RE; the payload is
  // `email|expiry`, so the split must anchor on the LAST '|', not the first.
  expect(verifyToken(makeToken('a|b@x.co', SECRET), SECRET)).toBe('a|b@x.co');
});

test('subscribe sends a confirmation email with a valid confirm link', async () => {
  const sent = vi.fn().mockResolvedValue({ ok: true });
  const { status, body } = await request(createHandler(ENV, sent, TEMPLATE), '/api/subscribe', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'a@b.co' }),
  });
  expect(status).toBe(200);
  expect(JSON.parse(body).ok).toBe(true);
  const [url, opts] = sent.mock.calls[0];
  expect(url).toBe('https://api.resend.com/emails');
  const payload = JSON.parse(opts.body);
  expect(payload.to).toEqual(['a@b.co']);
  const confirmUrl = payload.html.match(/href="([^"]+)"/)[1];
  const token = new URL(confirmUrl).searchParams.get('token');
  expect(verifyToken(token, SECRET)).toBe('a@b.co');
});

test('honeypot pretends success without calling Resend', async () => {
  const sent = vi.fn();
  const { status } = await request(createHandler(ENV, sent, TEMPLATE), '/api/subscribe', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'a@b.co', website: 'spam' }),
  });
  expect(status).toBe(200);
  expect(sent).not.toHaveBeenCalled();
});

test('invalid email → 400, no Resend call', async () => {
  const sent = vi.fn();
  const { status } = await request(createHandler(ENV, sent, TEMPLATE), '/api/subscribe', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'nope' }),
  });
  expect(status).toBe(400);
  expect(sent).not.toHaveBeenCalled();
});

test('oversized body is rejected (413 or socket error) without wedging the server', async () => {
  const sent = vi.fn();
  const handler = createHandler(ENV, sent, TEMPLATE);
  const server = createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  let status = null;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/subscribe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'a@b.co', pad: 'x'.repeat(5000) }), // > 4096 bytes
    });
    status = res.status;
  } catch {
    status = null; // req.destroy() before the response flushes is an acceptable outcome
  }
  if (status !== null) expect(status).toBe(413);

  // the oversized request must not leave a pending readBody() promise / hung connection
  const health = await fetch(`http://127.0.0.1:${port}/api/healthz`);
  expect(health.status).toBe(200);
  expect(sent).not.toHaveBeenCalled();

  server.close();
});

test('form-encoded no-JS subscribe redirects to the pending page', async () => {
  const sent = vi.fn().mockResolvedValue({ ok: true });
  const { status, headers } = await request(createHandler(ENV, sent, TEMPLATE), '/api/subscribe', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'email=a%40b.co',
  });
  expect(status).toBe(303);
  expect(headers.get('location')).toBe('https://hoeltke.com/subscribed?s=pending');
});

const confirm = (token) => [
  '/api/confirm',
  {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token }).toString(),
  },
];

const subscribe = (body, ip = '9.9.9.9') => [
  '/api/subscribe',
  {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify(body),
  },
];

test('opening the confirm link shows a button and subscribes nobody', async () => {
  const sent = vi.fn();
  const token = makeToken('"<b>"@b.co', SECRET);
  const { status, body } = await request(createHandler(ENV, sent, TEMPLATE), `/api/confirm?token=${token}`);
  expect(status).toBe(200);
  expect(body).toContain('method="post"');
  expect(body).toContain(token);
  expect(body).not.toContain('<b>'); // address is escaped
  expect(sent).not.toHaveBeenCalled();
});

test('confirm adds the contact to the segment and redirects', async () => {
  const sent = vi.fn().mockResolvedValue({ ok: true, status: 201 });
  const token = makeToken('a@b.co', SECRET);
  const { status, headers } = await request(createHandler(ENV, sent, TEMPLATE), ...confirm(token));
  expect(status).toBe(303);
  expect(headers.get('location')).toBe('https://hoeltke.com/subscribed');
  const [url, opts] = sent.mock.calls[0];
  expect(url).toBe('https://api.resend.com/contacts');
  expect(JSON.parse(opts.body)).toMatchObject({
    email: 'a@b.co',
    unsubscribed: false,
    segments: [{ id: 'seg' }],
  });
});

test('confirm treats 409 already-exists as success', async () => {
  const sent = vi.fn().mockResolvedValue({ ok: false, status: 409, text: async () => 'exists' });
  const token = makeToken('a@b.co', SECRET);
  const { status, headers } = await request(createHandler(ENV, sent, TEMPLATE), ...confirm(token));
  expect(status).toBe(303);
  expect(headers.get('location')).toBe('https://hoeltke.com/subscribed');
});

test('bad or expired token redirects to the expired page', async () => {
  const { status, headers } = await request(createHandler(ENV, vi.fn(), TEMPLATE), '/api/confirm?token=garbage');
  expect(status).toBe(303);
  expect(headers.get('location')).toBe('https://hoeltke.com/subscribed?s=expired');
});

test('rate limit kicks in after 5 requests from one IP', async () => {
  const sent = vi.fn().mockResolvedValue({ ok: true });
  const handler = createHandler(ENV, sent, TEMPLATE);
  const server = createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const post = () =>
    fetch(`http://127.0.0.1:${port}/api/subscribe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'a@b.co' }),
    });
  let last;
  for (let i = 0; i < 6; i++) last = await post();
  server.close();
  expect(last.status).toBe(429);
});

test('rate limit keys off the last (Caddy-appended) XFF entry, not the spoofable first one', async () => {
  const sent = vi.fn().mockResolvedValue({ ok: true });
  const handler = createHandler(ENV, sent, TEMPLATE);
  const server = createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  // each request spoofs a different FIRST hop but shares the same appended last
  // hop (the one Caddy itself added) — trusting the last entry must treat these
  // as the same client.
  const post = (i) =>
    fetch(`http://127.0.0.1:${port}/api/subscribe`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': `1.2.3.${i}, 9.9.9.9`,
      },
      body: JSON.stringify({ email: 'a@b.co' }),
    });
  let last;
  for (let i = 0; i < 6; i++) last = await post(i);
  server.close();
  expect(last.status).toBe(429);
});

test('honeypot hits still count toward the rate limit', async () => {
  const sent = vi.fn();
  const handler = createHandler(ENV, sent, TEMPLATE);
  const server = createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const post = () =>
    fetch(`http://127.0.0.1:${port}/api/subscribe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'a@b.co', website: 'spam' }),
    });
  let last;
  for (let i = 0; i < 6; i++) last = await post();
  server.close();
  expect(last.status).toBe(429);
  expect(sent).not.toHaveBeenCalled();
});

test('one address gets at most two confirmation emails a day', async () => {
  const sent = vi.fn().mockResolvedValue({ ok: true });
  const handler = createHandler(ENV, sent, TEMPLATE);
  for (const email of ['a@b.co', 'A@b.co', 'a@B.co']) {
    expect((await request(handler, ...subscribe({ email }))).status).toBe(200);
  }
  expect(sent).toHaveBeenCalledTimes(2);
});

test('the daily cap holds across IPs, also for parallel requests, and ignores failed sends', async () => {
  const sent = vi.fn().mockResolvedValue({ ok: true });
  sent.mockResolvedValueOnce({ ok: false, status: 500, text: async () => '' });
  const handler = createHandler({ ...ENV, SUBSCRIBE_DAILY_CAP: '3' }, sent, TEMPLATE);
  expect((await request(handler, ...subscribe({ email: 'x@b.co' }))).status).toBe(500);
  const results = await Promise.all(
    [1, 2, 3, 4, 5].map((i) => request(handler, ...subscribe({ email: `u${i}@b.co` }, `10.0.0.${i}`)))
  );
  expect(results.map((r) => r.status).sort()).toEqual([200, 200, 200, 503, 503]);
  expect(sent).toHaveBeenCalledTimes(4);
});

test('with Turnstile on, only a verified token leads to an email', async () => {
  const env = { ...ENV, TURNSTILE_SECRET_KEY: 'ts' };
  const sent = vi.fn(async (url, opts) =>
    url.includes('siteverify')
      ? { ok: true, json: async () => ({ success: JSON.parse(opts.body).response === 'good' }) }
      : { ok: true }
  );
  const handler = createHandler(env, sent, TEMPLATE);
  const emails = () => sent.mock.calls.filter(([url]) => url.endsWith('/emails')).length;
  expect((await request(handler, ...subscribe({ email: 'a@b.co' }))).status).toBe(403);
  expect((await request(handler, ...subscribe({ email: 'a@b.co', turnstileToken: 'bad' }))).status).toBe(403);
  expect(emails()).toBe(0);
  expect((await request(handler, ...subscribe({ email: 'a@b.co', turnstileToken: 'good' }))).status).toBe(200);
  expect(emails()).toBe(1);
});

test('an unreachable Turnstile refuses the sign-up', async () => {
  const sent = vi.fn().mockRejectedValue(new Error('offline'));
  const handler = createHandler({ ...ENV, TURNSTILE_SECRET_KEY: 'ts' }, sent, TEMPLATE);
  expect((await request(handler, ...subscribe({ email: 'a@b.co', turnstileToken: 't' }))).status).toBe(403);
  expect(sent).toHaveBeenCalledTimes(1);
});

test('a refused no-JS sign-up gets a failure page, not a success redirect', async () => {
  const handler = createHandler({ ...ENV, TURNSTILE_SECRET_KEY: 'ts' }, vi.fn(), TEMPLATE);
  const { status, body } = await request(handler, '/api/subscribe', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'email=a%40b.co',
  });
  expect(status).toBe(403);
  expect(body).toContain("that didn't work");
});

test('retrying while rate limited does not extend the wait', async () => {
  const handler = createHandler(ENV, vi.fn().mockResolvedValue({ ok: true }), TEMPLATE);
  const clock = vi.spyOn(Date, 'now');
  const start = 1_800_000_000_000;
  const at = async (minutes) => {
    clock.mockReturnValue(start + minutes * 60_000);
    return (await request(handler, ...subscribe({ email: `m${minutes}@b.co` }))).status;
  };
  try {
    for (let i = 0; i < 5; i++) expect(await at(i / 100)).toBe(200);
    for (const minute of [1, 5, 6, 7, 8, 9]) expect(await at(minute)).toBe(429);
    expect(await at(10.1)).toBe(200);
  } finally {
    clock.mockRestore();
  }
});

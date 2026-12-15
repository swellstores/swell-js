import { createHash, webcrypto } from 'node:crypto';
import swell from './api';

const origin = 'https://store.swell.store';
const summary = (n) => ({ id: 'cart', item_quantity: n });
let events, cookies, opt;
function seed(cart, session = null) {
  const nonce = 'n'.repeat(22);
  const scope = [
    nonce,
    'store',
    'pk',
    'front',
    origin,
    'store.swell.store',
    session,
    cart,
  ];
  return {
    nonce,
    cart,
    binding: createHash('sha256')
      .update(JSON.stringify(scope))
      .digest('base64url'),
    apiUrl: origin,
    issuedAt: Date.now(),
    expiresAt: Date.now() + 60000,
  };
}
const client = (initialCart, extra = {}) =>
  swell.create('store', 'pk', { ...opt, initialCart, ...extra });
const tick = () => new Promise((resolve) => setImmediate(resolve));
async function hydrated(initial, extra) {
  const c = client(initial, extra);
  // A read of the snapshot never performs I/O. Wait for the browser's digest.
  await new Promise((resolve) => {
    const off = c.cart.subscribe(() => {
      off();
      resolve();
    });
  });
  return c;
}

const previousCrypto = globalThis.crypto;
beforeEach(() => {
  events = {};
  cookies = {};
  Object.defineProperty(globalThis, 'crypto', {
    value: webcrypto,
    configurable: true,
  });
  global.window = {
    document: { cookie: '' },
    location: new URL(origin),
    localStorage: { getItem: () => null, setItem: jest.fn() },
    addEventListener(type, cb) {
      events[type] = cb;
    },
  };
  opt = {
    headers: { 'Swell-Storefront-Id': 'front' },
    attribution: 'off',
    getCookie: (name) => cookies[name],
    setCookie: (name, value) => {
      cookies[name] = value;
    },
  };
});
afterEach(() => {
  delete global.window;
  Object.defineProperty(globalThis, 'crypto', {
    value: previousCrypto,
    configurable: true,
  });
});

it.each([null, summary(0), summary(2)])(
  'seeds the current page once without reading a cart (%j)',
  async (initial) => {
    const c = await hydrated(seed(initial));
    const first = c.cart.getSummary();
    expect(first).toEqual(initial);
    expect(c.cart.getSummary()).toBe(first);
    expect(fetch).not.toHaveBeenCalled();
    c.init('other', 'other-key', { ...opt, initialCart: seed(initial) });
    expect(c.cart.getSummary()).toBeUndefined();
  },
);

it('updates other views once, keeps a stable snapshot and isolates a failing subscriber', async () => {
  const c = await hydrated(seed(summary(2)));
  const callback = jest.fn();
  const off = c.cart.subscribe(callback);
  const broken = c.cart.subscribe(() => {
    throw new Error('render');
  });
  fetch.mockResponseOnce(JSON.stringify(summary(3)));
  await expect(c.cart.addItem('p')).resolves.toEqual(summary(3));
  expect(fetch.mock.calls[0][1].headers['Swell-Cart-If-Match']).toBe('cart');
  const snapshot = c.cart.getSummary();
  fetch.mockResponseOnce(JSON.stringify(summary(3)));
  await c.cart.get();
  expect(c.cart.getSummary()).toBe(snapshot);
  expect(callback).toHaveBeenCalledTimes(1);
  off();
  broken();
  fetch.mockResponseOnce(JSON.stringify(summary(4)));
  await c.cart.addItem('p');
  expect(callback).toHaveBeenCalledTimes(1);
});

it('keeps a good count on a failed or incomplete read and drops it on an uncertain write', async () => {
  const c = await hydrated(seed(summary(1)));
  for (const body of [null, '', 'not JSON']) {
    fetch.mockResponseOnce(body || '', { status: body === null ? 503 : 200 });
    await expect(c.cart.get()).rejects.toThrow();
    expect(c.cart.getSummary()).toEqual(summary(1));
  }
  fetch.mockRejectOnce(new Error('lost'));
  await expect(c.cart.addItem('p')).rejects.toThrow('lost');
  expect(c.cart.getSummary()).toBeUndefined();
  expect(fetch).toHaveBeenCalledTimes(4);
});

it('uses the new session for a read queued behind a refused first add', async () => {
  const c = await hydrated(seed(null));
  fetch.mockResponseOnce('{"error":"unavailable"}', {
    status: 400,
    headers: { 'X-Session': 'new:session' },
  });
  fetch.mockResponseOnce(JSON.stringify(summary(0)));
  const add = c.cart.addItem('missing');
  const read = c.cart.get();
  await expect(add).rejects.toThrow('unavailable');
  await read;
  expect(fetch.mock.calls[1][1].headers['X-Session']).toBe('new:session');
  expect(c.cart.getSummary()).toEqual(summary(0));
});

it('observes shipping, recovery and another add after an order without exposing the order', async () => {
  const c = await hydrated(seed(null));
  const seen = [];
  c.cart.subscribe(() => seen.push(c.cart.getSummary()));
  fetch.mockResponseOnce(
    JSON.stringify({ ...summary(0), shipment_rating: [] }),
  );
  await c.cart.getShippingRates();
  fetch.mockResponseOnce(JSON.stringify(summary(2)));
  await c.cart.recover('checkout');
  fetch.mockResponseOnce(JSON.stringify({ id: 'order', item_quantity: 9 }));
  await c.cart.submitOrder();
  fetch.mockResponseOnce(JSON.stringify({ id: 'next', item_quantity: 1 }));
  await c.cart.addItem('p');
  expect(seen).toEqual([
    summary(0),
    undefined,
    summary(2),
    undefined,
    { id: 'next', item_quantity: 1 },
  ]);
});

it.each(['account', 'restore', 'external', 'session', 'reinit'])(
  'discards late replies across %s',
  async (which) => {
    const c = await hydrated(seed(summary(1)));
    let finish;
    fetch.mockResponseOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const read = c.cart.get();
    const queued = c.cart.addItem('p');
    await tick();
    if (which === 'account') await c.account.logout();
    if (which === 'restore') events.pageshow({ persisted: true });
    if (which === 'external') events.storage({ key: null });
    if (which === 'session') cookies['swell-session'] = 'another:session';
    if (which === 'reinit')
      c.init('store', 'other-environment-key', {
        ...opt,
        initialCart: undefined,
      });
    finish({
      body: JSON.stringify(summary(9)),
      headers: { 'X-Session': 'late:session' },
    });
    await read;
    await expect(queued).rejects.toMatchObject({
      code: 'cart_session_changed',
    });
    expect(c.cart.getSummary()).toBeUndefined();
    expect(cookies['swell-session']).not.toBe('late:session');
  },
);

it.each(['store', 'environment', 'session', 'hidden', 'data', 'changed cart'])(
  'rejects a seed for a different %s',
  async (which) => {
    const initial = seed(summary(2), 'a:session');
    cookies['swell-session'] = 'a:session';
    const extra = {};
    if (which === 'environment')
      extra.headers = { 'Swell-Storefront-Id': 'other' };
    if (which === 'session') extra.session = 'b:session';
    if (which === 'hidden') delete cookies['swell-session'];
    if (which === 'data')
      cookies['swell-data'] = '{"swell-session":"b:session"}';
    if (which === 'changed cart') initial.cart = summary(3);
    const c =
      which === 'store'
        ? swell.create('other', 'pk', {
            ...opt,
            url: origin,
            initialCart: initial,
          })
        : client(initial, extra);
    await expect(c.cart.addItem('p')).rejects.toMatchObject({
      code: 'cart_session_changed',
    });
    expect(c.cart.getSummary()).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  },
);

it('uses a same-origin swell-data session and invalidates a second client on a write', async () => {
  cookies['swell-data'] = '{"swell-session":"one:session"}';
  const a = await hydrated(seed(summary(2), 'one:session'));
  const b = await hydrated(seed(summary(2), 'one:session'));
  fetch.mockResponseOnce(JSON.stringify(summary(3)));
  await a.cart.addItem('p');
  expect(a.cart.getSummary()).toEqual(summary(3));
  expect(b.cart.getSummary()).toBeUndefined();
});

it('notifies a subscriber when a shopper session is explicitly replaced', async () => {
  const c = await hydrated(seed(summary(2)));
  const listener = jest.fn();
  c.cart.subscribe(listener);
  c.session.setCookie('other:session');
  expect(listener).toHaveBeenCalledTimes(1);
  expect(c.cart.getSummary()).toBeUndefined();
});

it('keeps an unreadable cross-origin session or a changed page from supplying a seed', async () => {
  cookies['swell-data'] = '{"swell-session":"one:session"}';
  const initial = seed(summary(2), 'one:session');
  const url = 'https://other.example';
  const c = client({ ...initial, apiUrl: url }, { url });
  await expect(c.cart.addItem('p')).rejects.toMatchObject({
    code: 'cart_session_changed',
  });
  expect(fetch).not.toHaveBeenCalled();
});

it('tracks writes when a view subscribes without a server seed', async () => {
  const c = swell.create('store', 'pk', opt);
  const listener = jest.fn();
  const off = c.cart.subscribe(listener);
  fetch.mockResponseOnce(JSON.stringify(summary(3)));
  await c.cart.addItem('p');
  expect(c.cart.getSummary()).toEqual(summary(3));
  expect(listener).toHaveBeenCalledTimes(1);
  off();
});

it('isolates a cart read with per-call credentials from this client and its storage', async () => {
  const c = await hydrated(seed(summary(2)));
  fetch.mockResponseOnce(JSON.stringify({ id: 'other', item_quantity: 7 }), {
    headers: { 'X-Session': 'other:reply' },
  });
  await c.request('get', '/cart', undefined, undefined, {
    headers: { 'X-Session': 'other:session' },
  });
  expect(c.cart.getSummary()).toEqual(summary(2));
  expect(cookies['swell-session']).toBeUndefined();
});

it('keeps an acknowledged write with an empty body successful and drops the count', async () => {
  const c = await hydrated(seed(summary(2)));
  fetch.mockResponseOnce('', { status: 200 });
  await expect(c.cart.addItem('p')).resolves.toBe('');
  expect(c.cart.getSummary()).toBeUndefined();
  expect(fetch).toHaveBeenCalledTimes(1);
});

it.each(['expired', 'HTTP preview'])(
  'keeps a %s count unknown and conditions the first add on the observed cart',
  async (mode) => {
    const initial = seed(summary(2));
    if (mode === 'expired') initial.expiresAt = Date.now() - 60000;
    else
      Object.defineProperty(globalThis, 'crypto', {
        value: {},
        configurable: true,
      });
    const c = client(initial);
    const seen = [];
    c.cart.subscribe(() => seen.push(c.cart.getSummary()));
    fetch.mockResponseOnce(JSON.stringify(summary(3)));
    await c.cart.addItem('p');
    expect(seen).toEqual([summary(3)]);
    expect(fetch.mock.calls[0][1].headers['Swell-Cart-If-Match']).toBe('cart');
  },
);

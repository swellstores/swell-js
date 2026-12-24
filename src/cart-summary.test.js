import { createHash, webcrypto } from 'node:crypto';
import swell from './api';
import { createClient } from './storefront';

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

it('hydrates a fixed client and retires its snapshot and subscription on disposal', async () => {
  const c = createClient(
    { storeId: 'store', publicKey: 'pk', headers: opt.headers },
    {
      transport: {
        type: 'swell-js-5',
        getCookie: opt.getCookie,
        setCookie: opt.setCookie,
      },
      initialCart: seed(summary(2)),
      attribution: 'off',
    },
  );
  const snapshots = [];
  await new Promise((resolve) =>
    c.cart.subscribe(() => {
      snapshots.push(c.cart.getSummary());
      resolve();
    }),
  );
  c.dispose();
  c.dispose();
  expect(snapshots).toEqual([summary(2), undefined]);
  expect(fetch).not.toHaveBeenCalled();
});

it.each(['native add', 'provider update', 'logout'])(
  'invalidates a peer at disposal and when a pending %s settles',
  async (kind) => {
    let finish;
    const pending = new Promise((resolve) => {
      finish = resolve;
    });
    const writer = createClient(
      { storeId: 'store', publicKey: 'pk' },
      {
        transport: {
          type: 'swell-js-5',
          getCookie: opt.getCookie,
          setCookie: opt.setCookie,
          updateCart: () => pending,
        },
        attribution: 'off',
      },
    );
    let saved = summary(1);
    const peer = client(undefined, { getCart: async () => saved });
    await peer.cart.get();
    fetch.mockResponseOnce(async () => {
      await pending;
      return {
        body: JSON.stringify(saved),
        headers: { 'X-Session': 'retired' },
      };
    });
    const write =
      kind === 'native add'
        ? writer.cart.addItem('p')
        : kind === 'logout'
          ? writer.account.logout()
          : writer.cart.update({});
    writer.dispose();
    expect(peer.cart.getSummary()).toBeUndefined();
    await peer.cart.get();
    expect(peer.cart.getSummary()).toEqual(summary(1));

    saved = summary(2);
    finish(saved);
    await expect(write).rejects.toThrow('disposed');
    expect(peer.cart.getSummary()).toBeUndefined();
    await peer.cart.get();
    expect(peer.cart.getSummary()).toEqual(saved);
    expect(cookies['swell-session']).toBeUndefined();
    expect(writer.cart.getSummary()).toBeUndefined();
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

// A request the previous page started can issue the first session after this
// page was requested without one.
describe('when the first session arrives after the page was requested', () => {
  const calls = () =>
    fetch.mock.calls.map(([, r]) => [
      r.method,
      r.headers['X-Session'],
      r.headers['Swell-Cart-If-Match'],
    ]);

  it.each(['swell-session', 'swell-data'])(
    'sends the first add once, on the condition that the session has no cart (%s)',
    async (name) => {
      cookies[name] =
        name === 'swell-data'
          ? '{"swell-session":"late:session"}'
          : 'late:session';
      const c = client(seed(null));
      fetch.mockResponseOnce(JSON.stringify(summary(1)));
      await expect(c.cart.addItem('p')).resolves.toEqual(summary(1));
      // The gateway reads the packed cookie itself.
      const sent = name === 'swell-data' ? undefined : 'late:session';
      expect(calls()).toEqual([['post', sent, 'none']]);
      expect(c.cart.getSummary()).toEqual(summary(1));
    },
  );

  it('leaves the count unknown and makes no request before an action', async () => {
    cookies['swell-session'] = 'late:session';
    const c = client(seed(null));
    const listener = jest.fn();
    c.cart.subscribe(listener);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(c.cart.getSummary()).toBeUndefined();
    expect(listener).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not replay an add the gateway refuses because that session has a cart', async () => {
    cookies['swell-session'] = 'late:session';
    const c = client(seed(null));
    fetch.mockResponseOnce(
      '{"error":{"code":"cart_session_changed","message":"changed"}}',
      { status: 409 },
    );
    await expect(c.cart.addItem('p')).rejects.toMatchObject({
      code: 'cart_session_changed',
    });
    expect(calls()).toEqual([['post', 'late:session', 'none']]);
    expect(c.cart.getSummary()).toBeUndefined();
    fetch.mockResponseOnce(JSON.stringify(summary(2)));
    await c.cart.get();
    fetch.mockResponseOnce(JSON.stringify(summary(3)));
    await c.cart.addItem('p');
    expect(calls().slice(1)).toEqual([
      ['get', 'late:session', undefined],
      ['post', 'late:session', 'cart'],
    ]);
  });

  it.each(['another session', 'another store'])(
    'still refuses an empty seed bound to %s without a request',
    async (which) => {
      cookies['swell-session'] = 'late:session';
      const c =
        which === 'another store'
          ? swell.create('other', 'pk', {
              ...opt,
              url: origin,
              initialCart: seed(null),
            })
          : client(seed(null, 'previous:session'));
      await expect(c.cart.addItem('p')).rejects.toMatchObject({
        code: 'cart_session_changed',
      });
      expect(fetch).not.toHaveBeenCalled();
    },
  );
});

it('uses a same-origin swell-data session and invalidates a second client on a write', async () => {
  cookies['swell-data'] = '{"swell-session":"one:session"}';
  const a = await hydrated(seed(summary(2), 'one:session'));
  const b = await hydrated(seed(summary(2), 'one:session'));
  fetch.mockResponseOnce(JSON.stringify(summary(3)));
  await a.cart.addItem('p');
  expect(a.cart.getSummary()).toEqual(summary(3));
  expect(b.cart.getSummary()).toBeUndefined();
});

it.each([
  ['custom update', 'before'],
  ['custom update', 'during'],
  ['native add', 'before'],
  ['native add', 'during'],
])(
  'keeps a pending %s across a peer signal when subscribed %s the write',
  async (kind, subscribeWhen) => {
    cookies['swell-session'] = 'same:shopper';
    let saved = summary(1);
    let finish;
    const pending = new Promise((resolve) => {
      finish = resolve;
    });
    const getCart = async () => saved;
    const a = swell.create('store', 'pk', {
      ...opt,
      getCart,
      updateCart: () => pending,
    });
    const b = client(undefined, {
      getCart,
      updateCart: async () => (saved = summary(2)),
    });
    b.cart.subscribe(() => {});
    if (subscribeWhen === 'before') a.cart.subscribe(() => {});
    if (kind === 'native add')
      fetch.mockResponseOnce(async () => JSON.stringify(await pending));
    const write =
      kind === 'native add' ? a.cart.addItem('p') : a.cart.update({});
    if (subscribeWhen === 'during') a.cart.subscribe(() => {});

    await b.cart.update({});
    expect(b.cart.getSummary()).toEqual(summary(2));
    await expect(a.cart.get()).resolves.toEqual(summary(2));
    const during = a.cart.getSummary();
    saved = summary(3);
    finish(saved);
    await expect(write).resolves.toEqual(saved);
    expect(during).toBeUndefined();
    expect(a.cart.getSummary()).toBeUndefined();
    expect(b.cart.getSummary()).toBeUndefined();
    for (const c of [a, b]) {
      await c.cart.get();
      expect(c.cart.getSummary()).toEqual(saved);
    }
  },
);

it('preserves the new shopper’s summary when an old write settles after a peer signal', async () => {
  cookies['swell-session'] = 'old:shopper';
  let finish;
  const a = client(undefined, {
    getCart: async () => summary(4),
    updateCart: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  const b = client(undefined, { updateCart: async () => summary(4) });
  a.cart.subscribe(() => {});
  b.cart.subscribe(() => {});
  const old = a.cart.update({});
  cookies['swell-session'] = 'new:shopper';
  await b.cart.update({});
  await a.cart.get();
  finish(summary(1));
  await old;
  expect(a.cart.getSummary()).toEqual(summary(4));
  expect(b.cart.getSummary()).toEqual(summary(4));
});

it.each([0, 1])(
  'discards both native counts across a peer signal when write %i finishes first',
  async (first) => {
    const a = await hydrated(seed(summary(1)));
    const b = client(undefined, { updateCart: async () => summary(2) });
    const finish = [];
    for (let i = 0; i < 2; i++)
      fetch.mockResponseOnce(
        () => new Promise((resolve) => finish.push(resolve)),
      );
    const before = a.cart.addItem('p');
    await b.cart.update({});
    const after = a.put('/cart', { comments: 'updated' });
    await tick();
    const requests = [before, after];
    for (const i of [first, 1 - first]) {
      finish[i](JSON.stringify(summary(i + 3)));
      await expect(requests[i]).resolves.toEqual(summary(i + 3));
      expect(a.cart.getSummary()).toBeUndefined();
    }
    fetch.mockResponseOnce(JSON.stringify(summary(5)));
    await a.cart.get();
    expect(a.cart.getSummary()).toEqual(summary(5));
  },
);

it('opens the current full browser cart after another tab adds to a hydrated empty cart', async () => {
  const isCartAbsent = jest.fn(() => true);
  const first = await hydrated(seed(null), { isCartAbsent });
  const other = await hydrated(seed(null));
  const cart = { ...summary(1), items: [{ product_id: 'p', quantity: 1 }] };
  fetch.mockResponseOnce(JSON.stringify(cart));
  await other.cart.addItem('p');
  fetch.mockResponseOnce(JSON.stringify(cart));
  await expect(first.cart.get()).resolves.toEqual(cart);
  expect(isCartAbsent).not.toHaveBeenCalled();
  expect(fetch.mock.calls.map(([, req]) => req.method)).toEqual([
    'post',
    'get',
  ]);
});

it('reads a browser cart even when JavaScript sees no cookie or change signal', async () => {
  const client = await hydrated(seed(null));
  const cart = { ...summary(2), checkout_url: '/checkout/current' };
  fetch.mockResponseOnce(JSON.stringify(cart));
  await expect(client.cart.get()).resolves.toEqual(cart);
  expect(fetch.mock.calls[0][1].headers['X-Session']).toBeUndefined();
  expect(fetch.mock.calls[0][1].credentials).toBe('include');
  expect(client.cart.getSummary()).toEqual(summary(2));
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

it.each(['before add', 'during add', 'after add'])(
  'keeps the first cart on reload when settings issues a session %s',
  async (order) => {
    const c = await hydrated(seed(null));
    let settingsReply;
    fetch.mockResponseOnce(
      () =>
        new Promise((resolve) => {
          settingsReply = resolve;
        }),
    );
    const settings = c.get('/settings');
    const finishSettings = () =>
      settingsReply({ body: '{}', headers: { 'X-Session': 'empty:session' } });
    if (order === 'before add') {
      finishSettings();
      await settings;
    }
    let addReply;
    fetch.mockResponseOnce(
      () =>
        new Promise((resolve) => {
          addReply = resolve;
        }),
    );
    const add = c.cart.addItem('p');
    await tick();
    if (order === 'during add') {
      finishSettings();
      await settings;
    }
    addReply({
      body: JSON.stringify(summary(1)),
      headers: { 'X-Session': 'cart:session' },
    });
    await add;
    if (order === 'after add') {
      finishSettings();
      await settings;
    }
    const next = await hydrated(seed(summary(1), 'cart:session'));
    expect(next.cart.getSummary()).toEqual(summary(1));
    expect(fetch).toHaveBeenCalledTimes(2);
  },
);

it('uses a locale rotation for the next guarded add', async () => {
  const c = await hydrated(seed(summary(2)));
  fetch.mockResponseOnce('{}', { headers: { 'X-Session': 'locale:session' } });
  await c.put('/session', { locale: 'de' });
  fetch.mockResponseOnce(JSON.stringify(summary(3)));
  await c.cart.addItem('p');
  expect(fetch.mock.calls[1][1].headers).toMatchObject({
    'X-Session': 'locale:session',
    'Swell-Cart-If-Match': 'cart',
  });
});

it.each([false, true])(
  'rotates a packed cookie with a matching standalone cookie present = %s',
  async (direct) => {
    const packed = { 'swell-session': 'old:session', 'swell-currency': 'EUR' };
    cookies['swell-data'] = JSON.stringify(packed);
    if (direct) cookies['swell-session'] = 'old:session';
    const c = await hydrated(seed(summary(1), 'old:session'));
    fetch.mockResponseOnce(JSON.stringify(summary(2)), {
      headers: { 'X-Session': 'new:session' },
    });
    await c.cart.addItem('p');
    expect(JSON.parse(cookies['swell-data'])).toEqual({
      ...packed,
      'swell-session': 'new:session',
    });
    expect(cookies['swell-session']).toBe(direct ? 'new:session' : undefined);
    const next = await hydrated(seed(summary(2), 'new:session'));
    fetch.mockResponseOnce(JSON.stringify(summary(3)));
    await next.cart.addItem('next');
    expect(next.cart.getSummary()).toEqual(summary(3));
  },
);

it.each(['queued', 'next click'])(
  'reads the cart created by a refused add before a %s add',
  async (when) => {
    const c = await hydrated(seed(null));
    fetch.mockResponseOnce('{"error":"sold out"}', {
      status: 400,
      headers: { 'X-Session': 'cart:session' },
    });
    fetch.mockResponseOnce(JSON.stringify(summary(0)));
    fetch.mockResponseOnce(JSON.stringify(summary(1)));
    const bad = c.cart.addItem('sold-out');
    const next = when === 'queued' ? c.cart.addItem('available') : undefined;
    await expect(bad).rejects.toThrow('sold out');
    await (next || c.cart.addItem('available'));
    expect(
      fetch.mock.calls.map(([url, opts]) => [
        opts.method,
        new URL(url).pathname,
      ]),
    ).toEqual([
      ['post', '/api/cart/items'],
      ['get', '/api/cart'],
      ['post', '/api/cart/items'],
    ]);
    expect(fetch.mock.calls[2][1].headers).toMatchObject({
      'X-Session': 'cart:session',
      'Swell-Cart-If-Match': 'cart',
    });
    expect(c.cart.getSummary()).toEqual(summary(1));
  },
);

it.each(['navigation', 'restoration', 'storage'])(
  'uses a cart precondition on the first click after %s',
  async (mode) => {
    const initial = seed(summary(2));
    if (mode === 'navigation')
      window.performance = {
        getEntriesByType: () => [{ type: 'back_forward' }],
      };
    const c = mode === 'navigation' ? client(initial) : await hydrated(initial);
    if (mode === 'restoration') {
      events.pagehide({});
      events.pageshow({ persisted: true });
    }
    if (mode === 'storage') events.storage({ key: null });
    expect(c.cart.getSummary()).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockResponseOnce(JSON.stringify(summary(3)));
    await c.cart.addItem('p');
    expect(fetch.mock.calls[0][1].headers['Swell-Cart-If-Match']).toBe('cart');
    expect(c.cart.getSummary()).toEqual(summary(3));
  },
);

it.each(['split', 'slashes', 'query'])(
  'does not publish an order submitted with %s',
  async (mode) => {
    const c = await hydrated(seed(summary(1)));
    fetch.mockResponseOnce(JSON.stringify({ id: 'order', item_quantity: 3 }));
    if (mode === 'split') await c.request('post', '/cart', 'order');
    if (mode === 'slashes') await c.post('/cart/order/');
    if (mode === 'query') await c.post('cart/order/?option=1');
    expect(c.cart.getSummary()).toBeUndefined();
    fetch.mockResponseOnce(JSON.stringify(summary(1)));
    await c.post('cart/items', { product_id: 'p' });
    expect(c.cart.getSummary()).toEqual(summary(1));
    expect(fetch).toHaveBeenCalledTimes(2);
  },
);

it.each(['before', 'after'])(
  'discards an overlapping read that completes %s an uncertain write',
  async (when) => {
    const c = await hydrated(seed(summary(2)));
    let fail, finish;
    fetch.mockResponseOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    );
    fetch.mockResponseOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const add = c.cart.addItem('p');
    const read = c.get('cart/');
    await tick();
    if (when === 'before') {
      finish(JSON.stringify(summary(2)));
      await read;
    }
    fail(new Error('lost'));
    await expect(add).rejects.toThrow('lost');
    if (when === 'after') {
      finish(JSON.stringify(summary(2)));
      await read;
    }
    expect(c.cart.getSummary()).toBeUndefined();
    fetch.mockResponseOnce(JSON.stringify(summary(3)));
    await c.cart.get();
    expect(c.cart.getSummary()).toEqual(summary(3));
  },
);

it('keeps the first cart when a second client gets a settings token during the add', async () => {
  const a = await hydrated(seed(null));
  const b = await hydrated(seed(null));
  let finish;
  fetch.mockResponseOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const add = a.cart.addItem('p');
  await tick();
  fetch.mockResponseOnce('{}', { headers: { 'X-Session': 'empty:session' } });
  await b.get('settings');
  finish({
    body: JSON.stringify(summary(1)),
    headers: { 'X-Session': 'cart:session' },
  });
  await add;
  expect(cookies['swell-session']).toBe('cart:session');
  expect(a.cart.getSummary()).toEqual(summary(1));
});

it.each(['ignored', 'throws'])(
  'returns the add result and drops the count when cookie writeback is %s',
  async (mode) => {
    const c = await hydrated(seed(null), {
      setCookie() {
        if (mode === 'throws') throw new Error('storage');
      },
    });
    fetch.mockResponseOnce(JSON.stringify(summary(1)), {
      headers: { 'X-Session': 'cart:session' },
    });
    await expect(c.cart.addItem('p')).resolves.toEqual(summary(1));
    expect(c.cart.getSummary()).toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);

it('isolates an explicitly cleared per-call session', async () => {
  const c = await hydrated(seed(summary(1), 'fixed:session'), {
    session: 'fixed:session',
  });
  fetch.mockResponseOnce(JSON.stringify({ id: 'other', item_quantity: 9 }));
  await c.request('get', 'cart', undefined, undefined, { session: undefined });
  expect(fetch.mock.calls[0][1].headers['X-Session']).toBeUndefined();
  expect(c.cart.getSummary()).toEqual(summary(1));
});

it('does not republish the old cart while recovery is running', async () => {
  const c = await hydrated(seed(summary(1)));
  const seen = [];
  c.cart.subscribe(() => seen.push(c.cart.getSummary()));
  let finish;
  fetch.mockResponseOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const recovered = c.cart.recover('checkout');
  await tick();
  fetch.mockResponseOnce(JSON.stringify(summary(1)));
  await expect(c.get('/cart')).resolves.toEqual(summary(1));
  const next = { id: 'recovered', item_quantity: 3 };
  finish(JSON.stringify(next));
  await recovered;
  expect(seen).toEqual([undefined, next]);
});

it('drops the old observation when an account read changes the signed-in session', async () => {
  cookies['swell-session'] = 'guest:session';
  const c = await hydrated(seed(summary(3), 'guest:session'));
  fetch.mockResponseOnce('{}', { headers: { 'X-Session': 'account:session' } });
  await c.account.get();
  expect(c.cart.getSummary()).toBeUndefined();
  await expect(c.cart.addItem('p')).rejects.toMatchObject({
    code: 'cart_session_changed',
  });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it.each(['same', 'other'])(
  'reconciles a rotated credential on Back before writing to the %s cart',
  async (which) => {
    cookies['swell-session'] = 'one:session';
    const c = await hydrated(seed(summary(1), 'one:session'));
    c.cart.subscribe(() => {});
    events.pagehide({});
    cookies['swell-session'] = 'two:session';
    events.pageshow({ persisted: true });
    events.storage({ key: null });
    const now = { ...summary(2), id: which === 'same' ? 'cart' : 'different' };
    fetch.mockResponseOnce(JSON.stringify(now));
    fetch.mockResponseOnce(JSON.stringify({ ...now, item_quantity: 3 }));
    const failure = await c.cart.addItem('p').then(
      () => null,
      (error) => error.code,
    );
    expect(failure).toBe(which === 'other' ? 'cart_session_changed' : null);
    expect(fetch.mock.calls.length).toBe(which === 'other' ? 1 : 2);
    expect(c.cart.getSummary()).toEqual(
      which === 'other' ? now : { ...now, item_quantity: 3 },
    );
    if (failure) await c.cart.addItem('p');
    expect(fetch.mock.calls.map(([, r]) => r.method)).toEqual(['get', 'post']);
    expect(fetch.mock.calls[1][1].headers['Swell-Cart-If-Match']).toBe(now.id);
  },
);

it('allows a new action after a guarded 409 without replaying the refused add', async () => {
  const c = await hydrated(seed(summary(2)));
  fetch.mockResponseOnce(
    '{"error":{"code":"cart_session_changed","message":"changed"}}',
    { status: 409 },
  );
  await expect(c.cart.addItem('first')).rejects.toMatchObject({ status: 409 });
  expect(fetch).toHaveBeenCalledTimes(1);
  fetch.mockResponseOnce('null');
  fetch.mockResponseOnce(JSON.stringify({ id: 'next', item_quantity: 1 }));
  await c.cart.addItem('second');
  expect(fetch.mock.calls[2][1].headers['Swell-Cart-If-Match']).toBe('none');
  expect(JSON.parse(fetch.mock.calls[2][1].body).product_id).toBe('second');
});

it('keeps login session ownership when settings answers first, then reconciles on the next action', async () => {
  const c = await hydrated(seed(null));
  let finish;
  fetch.mockResponseOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const login = c.post('account/login', { email: 'fixture@example.test' });
  fetch.mockResponseOnce('{}', {
    headers: { 'X-Session': 'settings:session' },
  });
  await c.get('settings');
  finish({ body: '{}', headers: { 'X-Session': 'account:session' } });
  await login;
  fetch.mockResponseOnce(JSON.stringify(summary(1)));
  fetch.mockResponseOnce(JSON.stringify(summary(2)));
  await c.cart.addItem('p');
  expect(fetch.mock.calls[2][1].headers['X-Session']).toBe('account:session');
  expect(fetch.mock.calls[3][1].headers['Swell-Cart-If-Match']).toBe('cart');
});

it('dispatches a cart-named app function without observing its body', async () => {
  const c = await hydrated(seed(null));
  fetch.mockResponseOnce(JSON.stringify(summary(9)), {
    headers: { 'X-Session': 'function:session' },
  });
  await expect(
    c.functions.post('my-app', 'cart', { x: true }),
  ).resolves.toEqual(summary(9));
  expect(fetch.mock.calls[0][0]).toBe(origin + '/functions/my-app/cart');
  expect(fetch.mock.calls[0][1].headers['Swell-Cart-If-Match']).toBeUndefined();
  expect(cookies['swell-session']).toBe('function:session');
  expect(c.cart.getSummary()).toBe(null);
});

it.each(['subscribe', 'reinit'])(
  'fences the session from an unobserved first add on %s',
  async (which) => {
    const c = swell.create('store', 'pk', opt);
    let finish;
    fetch.mockResponseOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const pending = c.cart.addItem('p');
    if (which === 'reinit') c.init('store', 'pk', opt);
    const off = c.cart.subscribe(() => {});
    finish({
      body: JSON.stringify(summary(1)),
      headers: { 'X-Session': 'cart:session' },
    });
    await pending;
    expect(cookies['swell-session']).toBe(
      which === 'subscribe' ? 'cart:session' : undefined,
    );
    off();
  },
);

it.each(['packed', 'settings'])(
  'preserves the first add across a mid-flight subscription with %s',
  async (which) => {
    if (which === 'packed')
      cookies['swell-data'] = '{"swell-session":"old:token","currency":"EUR"}';
    const c = swell.create('store', 'pk', opt);
    let finish;
    fetch.mockResponseOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const add = c.cart.addItem('p');
    const off = c.cart.subscribe(() => {});
    if (which === 'settings') {
      fetch.mockResponseOnce('{}', {
        headers: { 'X-Session': 'settings:session' },
      });
      await c.get('settings');
    }
    finish({
      body: JSON.stringify(summary(1)),
      headers: { 'X-Session': 'cart:session' },
    });
    await add;
    expect(cookies['swell-session']).toBe(
      which === 'packed' ? undefined : 'cart:session',
    );
    expect(JSON.parse(cookies['swell-data'] || 'null')).toEqual(
      which === 'packed'
        ? { 'swell-session': 'cart:session', currency: 'EUR' }
        : null,
    );
    off();
  },
);

it('does not adopt a foreign per-call credential when the first subscriber mounts', async () => {
  const c = swell.create('store', 'pk', opt);
  let finish;
  fetch.mockResponseOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const read = c.request('get', 'cart', undefined, undefined, {
    headers: { 'X-Session': 'other:shopper' },
  });
  const off = c.cart.subscribe(() => {});
  finish({
    body: JSON.stringify(summary(9)),
    headers: { 'X-Session': 'other:reply' },
  });
  await read;
  expect(cookies['swell-session']).toBeUndefined();
  expect(c.cart.getSummary()).toBeUndefined();
  off();
});

it('stops the next action if reconciliation of a refused coupon finds a different cart', async () => {
  const c = await hydrated(seed(summary(1)));
  fetch.mockResponseOnce('{"error":"invalid coupon"}', { status: 400 });
  await expect(c.cart.applyCoupon('invalid')).rejects.toThrow('invalid coupon');
  const current = { id: 'replacement', item_quantity: 2 };
  fetch.mockResponseOnce(JSON.stringify(current));
  await expect(c.cart.addItem('p')).rejects.toMatchObject({
    code: 'cart_session_changed',
  });
  expect(c.cart.getSummary()).toEqual(current);
  expect(fetch.mock.calls.map(([, r]) => r.method)).toEqual(['put', 'get']);
});

it('keeps the first cart when settings responds before the component starts observing', async () => {
  const c = swell.create('store', 'pk', opt);
  let settingsReply, addReply;
  fetch.mockResponseOnce(
    () =>
      new Promise((resolve) => {
        settingsReply = resolve;
      }),
  );
  fetch.mockResponseOnce(
    () =>
      new Promise((resolve) => {
        addReply = resolve;
      }),
  );
  const settings = c.get('settings');
  const add = c.cart.addItem('p');
  settingsReply({ body: '{}', headers: { 'X-Session': 'settings:session' } });
  await settings;
  const off = c.cart.subscribe(() => {});
  addReply({
    body: JSON.stringify(summary(1)),
    headers: { 'X-Session': 'cart:session' },
  });
  await add;
  expect(cookies['swell-session']).toBe('cart:session');
  off();
});

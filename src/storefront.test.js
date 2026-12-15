import { createClient } from './storefront';
import { withPayments } from './payments';
import StripeCardPayment from './payment/card/stripe';
import { getConvesioPaymentSettings } from './payment/convesiopay';

const config = { storeId: 'store', publicKey: 'pk_test' };
const transport = { type: 'swell-js-5' };
const cart = (quantity) => ({
  id: 'cart',
  item_quantity: quantity,
  settings: { name: 'store' },
});

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it('shares native ordering, full state and counts with the attached payment controller', async () => {
  const client = createClient(config, { transport });
  expect(client.payment).toBeUndefined();
  expect(withPayments(client)).toBe(client);
  const controller = client.payment;
  expect(withPayments(client).payment).toBe(controller);
  const pending = deferred();
  fetch.mockResponseOnce(async () => pending.promise);
  fetch.mockResponseOnce(JSON.stringify(cart(2)));
  fetch.mockResponseOnce(JSON.stringify(cart(3)));
  const add = client.cart.addItem('p');
  const read = controller.payment.getCart();
  const update = controller.payment.updateCart({ comments: 'checkout' });
  expect(fetch).toHaveBeenCalledTimes(1);
  pending.resolve(JSON.stringify(cart(2)));
  await expect(add).resolves.toEqual(cart(2));
  await expect(read).resolves.toEqual(cart(2));
  await expect(update).resolves.toEqual(cart(3));
  expect(client.cart.state).toEqual(cart(3));
  expect(client.cart.getSummary()).toEqual({ id: 'cart', item_quantity: 3 });
  expect(fetch.mock.calls.map(([, options]) => options.method)).toEqual([
    'post',
    'get',
    'put',
  ]);
});

it('finishes the guest check and payment update before a later native read', async () => {
  const c = withPayments(createClient(config, { transport }));
  const pending = deferred();
  fetch.mockResponseOnce(async () => pending.promise);
  fetch.mockResponseOnce(JSON.stringify(cart(2)));
  fetch.mockResponseOnce(JSON.stringify(cart(2)));
  const update = c.payment.payment.updateCart({
    account: { email: 'guest@test.com' },
    billing: {},
  });
  const read = c.cart.get();
  pending.resolve(JSON.stringify({ ...cart(1), guest: false }));
  await Promise.all([update, read]);
  expect(fetch.mock.calls.map(([, opt]) => opt.method)).toEqual([
    'get',
    'put',
    'get',
  ]);
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ billing: {} });
});

it('preserves reentrant checkout hooks and independent reads', async () => {
  const pending = deferred();
  const getCart = jest.fn(async () => cart(1));
  const updateCart = jest.fn(async () => {
    await pending.promise;
    return client.cart.get();
  });
  const client = withPayments(
    createClient(config, { transport: { ...transport, getCart, updateCart } }),
  );
  const update = client.payment.payment.updateCart({});
  await expect(client.cart.get()).resolves.toEqual(cart(1));
  expect(client.cart.getSummary()).toBeUndefined();
  pending.resolve();
  await expect(update).resolves.toEqual(cart(1));
  expect(getCart).toHaveBeenCalledTimes(2);
  expect(updateCart).toHaveBeenCalledTimes(1);
  expect(fetch).not.toHaveBeenCalled();
});

it('retires a queued operation, an in-flight reply and its cookie writer on replacement', async () => {
  const pending = deferred();
  const writes = jest.fn();
  const options = { transport: { ...transport, setCookie: writes } };
  const old = createClient(config, options);
  fetch.mockResponseOnce(async () => {
    await pending.promise;
    return { body: JSON.stringify(cart(1)), headers: { 'X-Session': 'old' } };
  });
  const add = old.cart.addItem('a');
  const queued = old.cart.addItem('b');
  old.dispose();
  const current = createClient(config, options);
  fetch.mockResponseOnce(JSON.stringify(cart(2)), {
    headers: { 'X-Session': 'current' },
  });
  await current.cart.get();
  pending.resolve();
  await expect(add).rejects.toThrow('disposed');
  await expect(queued).rejects.toThrow();
  expect(writes.mock.calls).toEqual([['swell-session', 'current']]);
  expect(old.cart.getSummary()).toBeUndefined();
  expect(() => old.setCookie('swell-locale', 'en')).toThrow('disposed');
  await expect(old.get('/settings')).rejects.toThrow('disposed');
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('drops an old custom provider reply without publishing or writing through the replacement', async () => {
  const pending = deferred();
  pending.promise.cancel = jest.fn();
  const first = createClient(config, {
    transport: { ...transport, getCart: () => pending.promise },
  });
  const read = first.cart.get();
  read.cancel();
  expect(pending.promise.cancel).toHaveBeenCalledTimes(1);
  first.dispose();
  pending.resolve(cart(3));
  await expect(read).rejects.toThrow('disposed');
  expect(first.cart.getSummary()).toBeUndefined();
});

it('keeps concurrent SSR clients and individual function calls in their own store, session and case', async () => {
  const clients = ['one', 'two'].map((storeId, i) => {
    const jar = {};
    return createClient(
      { storeId, publicKey: storeId },
      {
        transport: {
          ...transport,
          session: storeId,
          getCookie: (key) => jar[key],
          setCookie: (key, value) => {
            jar[key] = value;
          },
        },
        useCamelCase: i === 1,
      },
    );
  });
  fetch.mockResponse(async (req) => ({
    body: JSON.stringify({ item_quantity: 3 }),
    headers: { 'X-Session': req.headers.get('X-Session') + '-next' },
  }));
  expect(await Promise.all(clients.map((c) => c.get('/products')))).toEqual([
    { item_quantity: 3 },
    { itemQuantity: 3 },
  ]);
  await Promise.all(
    clients.map((c) =>
      c.functions.post(
        'app',
        'cart',
        { some_field: 1 },
        { locale: 'fr', headers: { 'X-Trace': 'one' } },
      ),
    ),
  );
  expect(
    fetch.mock.calls
      .slice(2)
      .map(([url, opt]) => [
        url,
        opt.headers['X-Session'],
        opt.headers['X-Locale'],
        opt.headers['X-Trace'],
        opt.body,
      ]),
  ).toEqual(
    ['one', 'two'].map((name) => [
      `https://${name}.swell.store/functions/app/cart`,
      name + '-next',
      'fr',
      'one',
      '{"some_field":1}',
    ]),
  );
  expect(clients.map((c) => c.getCookie('swell-session'))).toEqual([
    'one-next-next',
    'two-next-next',
  ]);
});

it('sends the CAPTCHA token but keeps a late order out of the next session', async () => {
  const client = createClient(config, { transport, useCamelCase: true });
  const pending = deferred();
  fetch.mockResponseOnce(async () => pending.promise);
  const order = client.cart.submitOrder({ captchaToken: 'token' });
  fetch.mockResponseOnce('{}');
  await client.account.logout();
  pending.resolve(JSON.stringify({ id: 'order' }));
  await order;

  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
    captcha_token: 'token',
  });
  expect(client.cart.order).toBeNull();
  expect(client.cart.state).toBeNull();
  expect(client.cart.getSummary()).toBeUndefined();
});

it('invalidates an in-flight cart observation across account logout', async () => {
  const client = createClient(config, { transport });
  const pending = deferred();
  fetch.mockResponseOnce(async () => pending.promise);
  const read = client.cart.get();
  fetch.mockResponseOnce('{}');
  await client.account.logout();
  pending.resolve(JSON.stringify(cart(9)));
  await read;
  expect(client.cart.state).toBeNull();
  expect(client.cart.getSummary()).toBeUndefined();
});

it('accepts only public configuration and snapshots its headers', async () => {
  const headers = { 'Swell-Storefront-Id': 'original' };
  const c = createClient({ ...config, headers }, { transport });
  headers['Swell-Storefront-Id'] = 'changed';
  for (const extra of [
    { session: 'token' },
    { headers: { Cookie: 'swell-session=s' } },
    { getCaptchaToken: jest.fn() },
    { url: 'https://user:pass@store.test' },
  ]) {
    expect(() =>
      createClient({ ...config, ...extra }, { transport }),
    ).toThrow();
  }
  expect(() => createClient(config)).toThrow('transport');
  expect(() => createClient(config, { transport: { type: 'direct' } })).toThrow(
    'transport',
  );
  expect(() =>
    createClient(config, { transport: { ...transport, credentials: 'omit' } }),
  ).toThrow('transport field');
  expect(c.init).toBeUndefined();
  expect(c.auth).toBeUndefined();
  for (const opt of [
    { fullUrl: 'https://other.test' },
    { session: 's' },
    { headers: { 'X-Session': 'other' } },
  ])
    await expect(
      c.request('get', '/settings', undefined, undefined, opt),
    ).rejects.toThrow('fixed-client');
  fetch.mockResponseOnce('{}');
  await c.get('/settings');
  expect(fetch.mock.calls[0][1].headers['Swell-Storefront-Id']).toBe(
    'original',
  );
});

it('never sends a pending cookie read as a session token', async () => {
  const client = createClient(config, {
    transport: { ...transport, getCookie: () => Promise.resolve('s') },
  });
  await expect(client.get('/products')).rejects.toThrow('synchronous');
  expect(fetch).not.toHaveBeenCalled();
});

it.each(['native', 'provider'])(
  'rejects a %s cart result when a subscriber disposes the client during publication',
  async (source) => {
    const fullCart = { ...cart(1), checkout_url: '/old-checkout' };
    const getCart = source === 'provider' ? async () => fullCart : undefined;
    const c = createClient(config, { transport: { ...transport, getCart } });
    fetch.mockResponseOnce(JSON.stringify(fullCart));
    c.cart.subscribe(() => c.dispose());
    await expect(c.cart.get()).rejects.toThrow('disposed');
    expect(c.cart.getSummary()).toBeUndefined();
    expect(c.cart.state).toBeNull();
  },
);

it('uses the rotated session after a lazy catalog request', async () => {
  const jar = { 'swell-session': 'before' };
  const c = createClient(config, {
    transport: {
      ...transport,
      getCookie: (key) => jar[key],
      setCookie: (key, value) => {
        jar[key] = value;
      },
    },
  });
  const headers = { 'sWeLl-SeSsIoN-mOdE': 'lazy' };
  fetch.mockResponseOnce('{}', { headers: { 'X-Session': 'after' } });
  await c.request('get', '/products', undefined, undefined, { headers });
  await c.get('/settings');
  expect(fetch.mock.calls.map(([, req]) => req.headers['X-Session'])).toEqual([
    'before',
    'after',
  ]);
  for (const opt of [
    { headers: { ...headers, 'Swell-Storefront-Id': 'other' } },
    { headers, url: 'https://other.example' },
  ]) {
    await expect(
      c.request('get', '/products', undefined, undefined, opt),
    ).rejects.toThrow('fixed-client');
  }
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('warns once when a cookie adapter returns a promise after the API has answered', async () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const c = createClient(config, {
    transport: {
      ...transport,
      setCookie: () => Promise.reject(new Error('adapter failed')),
    },
  });
  fetch.mockResponseOnce(JSON.stringify(cart(1)), {
    headers: { 'X-Session': 'rotated' },
  });
  await expect(c.cart.addItem('p')).resolves.toEqual(cart(1));
  expect(warn).toHaveBeenCalledWith(
    'swell-js-5 requires synchronous cookie writes',
  );
  expect(() => c.setCookie('swell-session', 'next')).toThrow('synchronous');
  expect(warn).toHaveBeenCalledTimes(1);
});

it('stops ConvesioPay before tokenization when the client is disposed during IP lookup', async () => {
  const original = global.window;
  global.window = {
    location: new URL('https://store.swell.store'),
    document: { cookie: '' },
  };
  try {
    const c = withPayments(
      createClient(config, { transport, attribution: 'off' }),
    );
    const reached = deferred();
    const release = deferred();
    fetch.mockResponseOnce(
      JSON.stringify({
        card: { gateway: 'convesiopay', mode: 'test', public_key: 'pk' },
      }),
    );
    fetch.mockResponseOnce(async () => {
      reached.resolve();
      await release.promise;
      return JSON.stringify({ ip: '127.0.0.1' });
    });
    const onError = jest.fn();
    const pending = c.payment.tokenize({
      card: {
        number: '4242424242424242',
        exp: '01/30',
        cvc: '000',
        name: 'Fixture',
        onError,
      },
    });
    await reached.promise;
    c.dispose();
    release.resolve();
    await pending;
    expect(onError.mock.calls[0][0].message).toContain('disposed');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1][0]).toContain('api.ipify.org');
  } finally {
    global.window = original;
  }
});

it('isolates merchant settings and shares mounted Stripe elements only with the same client', async () => {
  const make = (name) =>
    createClient({ storeId: name, publicKey: name }, { transport });
  const a = make('a');
  const b = make('b');
  const stripe = (client) =>
    new StripeCardPayment(
      client,
      client.options,
      {},
      { card: { publishable_key: client.options.key } },
    );
  stripe(a).stripeElements = { mounted: 'a' };
  expect(stripe(a).stripeElements).toEqual({ mounted: 'a' });
  expect(stripe(b).stripeElements).toBeUndefined();
  fetch.mockResponse(async (req) =>
    JSON.stringify({ name: req.headers.get('X-Api-Key') }),
  );
  await expect(
    Promise.all(
      ['a', 'b'].map((key) =>
        getConvesioPaymentSettings('test', {
          integration: key,
          public_key: key,
        }),
      ),
    ),
  ).resolves.toEqual([{ name: 'a' }, { name: 'b' }]);
});

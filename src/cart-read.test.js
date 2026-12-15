import swell from './api';

const fullCart = {
  id: 'cart',
  item_quantity: 2,
  items: [{ product_id: 'p', quantity: 2 }],
  checkout_url: '/checkout/cart',
};
const create = (options = {}) =>
  swell.create('store', 'pk', { attribution: 'off', ...options });

it('checks request-local proof on each read and retains the full provider result', async () => {
  const isCartAbsent = jest
    .fn()
    .mockReturnValueOnce(true)
    .mockReturnValueOnce(false);
  const client = create({ isCartAbsent });
  await expect(client.cart.get()).resolves.toBeNull();
  expect(client.cart.getSummary()).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
  fetch.mockResponseOnce(JSON.stringify(fullCart));
  await expect(client.cart.get()).resolves.toEqual(fullCart);
  expect(client.cart.state).toEqual(fullCart);
  expect(isCartAbsent).toHaveBeenCalledTimes(2);
});

it('always honors a custom provider', async () => {
  const isCartAbsent = jest.fn(() => true);
  const getCart = jest.fn().mockResolvedValue(fullCart);
  await expect(create({ isCartAbsent, getCart }).cart.get()).resolves.toBe(
    fullCart,
  );
  expect(isCartAbsent).not.toHaveBeenCalled();
  expect(getCart).toHaveBeenCalledTimes(1);
  expect(fetch).not.toHaveBeenCalled();
});

it('preserves custom provider failures and rejects an unconfirmed missing cart', async () => {
  const getCart = jest
    .fn()
    .mockRejectedValueOnce(new Error('provider offline'))
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(null);
  const client = create({ initialCart: undefined, getCart });
  await expect(client.cart.get()).rejects.toThrow('provider offline');
  await expect(client.cart.get()).rejects.toThrow('Invalid cart response');
  expect(client.cart.getSummary()).toBeUndefined();
  await expect(client.cart.get()).resolves.toBeNull();
  expect(client.cart.getSummary()).toBeNull();
});

it('isolates proof between server clients and retires it on client replacement', async () => {
  const isCartAbsent = jest.fn(() => true);
  const first = create({ isCartAbsent });
  const second = create({ initialCart: undefined });
  fetch.mockResponseOnce(JSON.stringify(fullCart));
  const [absent, found] = await Promise.all([
    first.cart.get(),
    second.cart.get(),
  ]);
  expect(absent).toBeNull();
  expect(found).toEqual(fullCart);
  first.init('other', 'other-key', { isCartAbsent, attribution: 'off' });
  fetch.mockResponseOnce(JSON.stringify(fullCart));
  await expect(first.cart.get()).resolves.toEqual(fullCart);
  expect(isCartAbsent).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    'https://store.swell.store/api/cart',
    'https://other.swell.store/api/cart',
  ]);
});

it('forces a fresh provider read even with current absence proof', async () => {
  const client = create({ isCartAbsent: () => true });
  client.cart.clearCache();
  fetch.mockResponseOnce(JSON.stringify(fullCart));
  await expect(client.cart.get()).resolves.toEqual(fullCart);
  expect(fetch.mock.calls[0][0]).toMatch(/%24cache=false$/);
});

it.each(['explicit session', 'session added'])(
  'consults the provider with a %s',
  async (mode) => {
    const jar = {};
    const isCartAbsent = jest.fn(() => true);
    const client = create({
      isCartAbsent,
      session: mode === 'explicit session' ? 'current' : undefined,
      getCookie: (name) => jar[name],
    });
    if (mode === 'session added') jar['swell-session'] = 'current';
    fetch.mockResponseOnce(JSON.stringify(fullCart));
    await expect(client.cart.get()).resolves.toEqual(fullCart);
    expect(isCartAbsent).not.toHaveBeenCalled();
    expect(fetch.mock.calls[0][1].headers['X-Session']).toBe('current');
  },
);

it('falls back to the provider when the adapter cannot establish absence', async () => {
  const client = create({
    isCartAbsent() {
      throw new Error('unavailable');
    },
  });
  fetch.mockResponseOnce(JSON.stringify(fullCart));
  await expect(client.cart.get()).resolves.toEqual(fullCart);
});

it.each(['added', 'refused', 'lost'])(
  'reads the provider after a queued first add (%s), even without a saved token',
  async (outcome) => {
    const isCartAbsent = jest.fn(() => true);
    const jar = {};
    const client = create({
      isCartAbsent,
      getCookie: (name) => jar[name],
      setCookie: (name, value) => {
        jar[name] = value;
      },
    });
    await expect(client.cart.get()).resolves.toBeNull();
    const saved =
      outcome === 'refused'
        ? { ...fullCart, items: [], item_quantity: 0 }
        : fullCart;
    if (outcome === 'lost') fetch.mockRejectOnce(new Error('lost'));
    else if (outcome === 'refused')
      fetch.mockResponseOnce('{"error":"unavailable"}', {
        status: 400,
        headers: { 'X-Session': 'issued' },
      });
    else fetch.mockResponseOnce(JSON.stringify(saved));
    fetch.mockResponseOnce(JSON.stringify(saved));
    const add = client.cart.addItem('p').catch((error) => error.message);
    const read = client.cart.get();
    const expected = { added: saved, lost: 'lost', refused: 'unavailable' };
    await expect(add).resolves.toEqual(expected[outcome]);
    await expect(read).resolves.toEqual(saved);
    expect(isCartAbsent).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls.map(([, req]) => req.method)).toEqual([
      'post',
      'get',
    ]);
    expect(fetch.mock.calls[1][1].headers['X-Session']).toBe(
      outcome === 'refused' ? 'issued' : undefined,
    );
  },
);

it('queues an observed custom read behind its custom update', async () => {
  let finish;
  const updateCart = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  const getCart = jest.fn().mockResolvedValue(fullCart);
  const client = create({ getCart, updateCart, initialCart: undefined });
  const update = client.cart.update({ comments: 'test' });
  const read = client.cart.get();
  expect(getCart).not.toHaveBeenCalled();
  finish(fullCart);
  await update;
  await expect(read).resolves.toEqual(fullCart);
  expect(getCart).toHaveBeenCalledTimes(1);
  expect(fetch).not.toHaveBeenCalled();
});

it.each(['', ' ', '{', '"text"', 'false', '0', '[]', '{}', '{"id":" "}'])(
  'rejects invalid full-cart body %j and preserves the last cart',
  async (body) => {
    const client = create({ initialCart: undefined });
    fetch.mockResponseOnce(JSON.stringify(fullCart));
    await client.cart.get();
    const snapshot = client.cart.getSummary();
    fetch.mockResponseOnce(body);
    await expect(client.cart.get()).rejects.toThrow('Invalid cart response');
    expect(client.cart.state).toEqual(fullCart);
    expect(client.cart.getSummary()).toBe(snapshot);
  },
);

it('propagates a failed body read after saving its session, and accepts an explicit JSON null', async () => {
  const jar = {};
  const client = create({
    initialCart: undefined,
    getCookie: (key) => jar[key],
    setCookie: (key, value) => {
      jar[key] = value;
    },
  });
  fetch.mockImplementationOnce(async () => ({
    ok: true,
    status: 200,
    headers: new Headers({ 'X-Session': 'current' }),
    text: async () => {
      throw new Error('disconnected');
    },
  }));
  await expect(client.cart.get()).rejects.toThrow('disconnected');
  expect(client.cart.getSummary()).toBeUndefined();
  fetch.mockResponseOnce('null');
  await expect(client.cart.get()).resolves.toBeNull();
  expect(fetch.mock.calls[1][1].headers['X-Session']).toBe('current');
  expect(client.cart.getSummary()).toBeNull();
});

it('retains the HTTP status when an error body cannot be parsed', async () => {
  const client = create({ initialCart: undefined });
  fetch.mockResponseOnce('unavailable', { status: 503 });
  await expect(client.cart.get()).rejects.toMatchObject({ status: 503 });
});

it('propagates an invalid body from an explicitly scoped cart read', async () => {
  const client = create({ initialCart: undefined });
  fetch.mockResponseOnce('');
  await expect(
    client.request('get', '/cart', undefined, undefined, { session: 'other' }),
  ).rejects.toThrow('Invalid cart response');
  expect(client.cart.getSummary()).toBeUndefined();
  expect(fetch.mock.calls[0][1].headers['X-Session']).toBe('other');
});

it('preserves legacy cart bodies and unrelated text on the observed client', async () => {
  fetch.mockResponseOnce('legacy text');
  await expect(create().cart.get()).resolves.toBe('legacy text');
  fetch.mockResponseOnce('other text');
  await expect(
    create({ initialCart: undefined }).get('/content'),
  ).resolves.toBe('other text');
});

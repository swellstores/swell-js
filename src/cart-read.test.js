import swell from './api';

const fullCart = {
  id: 'cart',
  item_quantity: 2,
  items: [{ product_id: 'p', quantity: 2 }],
  checkout_url: '/checkout/cart',
};
const create = (options = {}) =>
  swell.create('store', 'pk', { attribution: 'off', ...options });

function deferred() {
  let resolve, reject;
  const promise = new Promise((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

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

it('returns a custom cart without an id and drops the previous summary', async () => {
  const unsaved = { items: [], item_quantity: 0 };
  const getCart = jest
    .fn()
    .mockResolvedValueOnce(fullCart)
    .mockResolvedValueOnce(unsaved);
  const client = create({ initialCart: undefined, getCart });
  await client.cart.get();
  expect(client.cart.getSummary()?.id).toBe(fullCart.id);
  await expect(client.cart.get()).resolves.toBe(unsaved);
  expect(client.cart.getSummary()).toBeUndefined();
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

it('allows a legacy update hook to call cart.get after saving', async () => {
  const client = create({
    async updateCart() {
      await Promise.resolve();
      return client.cart.get();
    },
  });
  const off = client.cart.subscribe(() => {});
  fetch.mockResponseOnce(JSON.stringify(fullCart));
  await expect(client.cart.update({ comments: 'test' })).resolves.toEqual(
    fullCart,
  );
  fetch.mockResponseOnce(JSON.stringify(fullCart));
  await expect(client.cart.get()).resolves.toEqual(fullCart);
  off();
}, 1000);

it('drops an early observation when a legacy write started before subscription', async () => {
  let saved = null,
    finish;
  const client = create({
    getCart: async () => saved,
    updateCart: () =>
      new Promise((resolve) => {
        finish = () => {
          saved = fullCart;
          resolve(saved);
        };
      }),
  });
  const write = client.cart.update({});
  const off = client.cart.subscribe(() => {});
  await expect(client.cart.get()).resolves.toBeNull();
  expect(client.cart.getSummary()).toBeUndefined();
  finish();
  await write;
  expect(client.cart.getSummary()).toBeUndefined();
  await expect(client.cart.get()).resolves.toEqual(fullCart);
  expect(client.cart.getSummary()?.item_quantity).toBe(2);
  off();
});

it.each([
  [0, 1],
  [1, 0],
])(
  'leaves concurrent custom writes unknown when %i settles before %i',
  async (first, last) => {
    const pending = [deferred(), deferred()];
    const updateCart = jest.fn(({ index }) => pending[index].promise);
    const client = create({ getCart: async () => fullCart, updateCart });
    const off = client.cart.subscribe(() => {});
    await client.cart.get();
    const writes = [
      client.cart.update({ index: 0 }),
      client.cart.update({ index: 1 }),
    ];
    expect(updateCart).toHaveBeenCalledTimes(2);
    expect(writes).toEqual(pending.map((update) => update.promise));
    expect(client.cart.getSummary()).toBeUndefined();
    for (const index of [first, last]) {
      const reply = { ...fullCart, item_quantity: index };
      pending[index].resolve(reply);
      await expect(writes[index]).resolves.toBe(reply);
      expect(client.cart.getSummary()).toBeUndefined();
    }
    await client.cart.get();
    expect(client.cart.getSummary()?.item_quantity).toBe(2);
    off();
  },
);

it('preserves legacy hook errors and lets the next explicit update run', async () => {
  const failure = new Error('reply lost');
  const failed = deferred();
  const updateCart = jest
    .fn()
    .mockReturnValueOnce(failed.promise)
    .mockResolvedValueOnce(fullCart);
  const client = create({ getCart: async () => fullCart, updateCart });
  client.cart.getSummary();
  await client.cart.get();
  const first = client.cart.update({});
  expect(first).toBe(failed.promise);
  failed.reject(failure);
  await expect(first).rejects.toBe(failure);
  expect(client.cart.getSummary()).toBeUndefined();
  await expect(client.cart.update({})).resolves.toBe(fullCart);
  expect(updateCart).toHaveBeenCalledTimes(2);
});

it('keeps the original hook behavior when only a summary subscriber is added', async () => {
  const failure = new Error('adapter failed');
  const getCart = jest
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(undefined);
  const client = create({
    getCart,
    updateCart() {
      throw failure;
    },
  });
  await expect(client.cart.get()).resolves.toBeUndefined();
  const off = client.cart.subscribe(() => {});
  await expect(client.cart.get()).resolves.toBeUndefined();
  expect(() => client.cart.update({})).toThrow(failure);
  expect(client.cart.getSummary()).toBeUndefined();
  off();
});

it.each(['before', 'after'])(
  'returns the cancellable request from a legacy hook %s subscription',
  async (when) => {
    class CartRequest extends Promise {
      cancel() {
        this.reject(new Error('cancelled'));
      }
    }
    let request;
    const hook = () => {
      let rejectRequest;
      request = new CartRequest((_, reject) => {
        rejectRequest = reject;
      });
      request.reject = rejectRequest;
      return request;
    };
    const c = create({ getCart: hook, updateCart: hook });
    if (when === 'after') c.cart.subscribe(() => {});
    for (const call of [() => c.cart.get(), () => c.cart.update({})]) {
      const returned = call();
      expect(returned).toBe(request);
      returned.cancel();
      await expect(returned).rejects.toThrow('cancelled');
    }
  },
);

it('executes a lazy update thenable once when observing its result', async () => {
  const then = jest.fn((resolve) => resolve(fullCart));
  const c = create({ updateCart: () => ({ then }) });
  c.cart.subscribe(() => {});
  await expect(c.cart.update({})).resolves.toBe(fullCart);
  expect(then).toHaveBeenCalledTimes(1);
  expect(c.cart.getSummary()?.item_quantity).toBe(2);
});

it('does not replace a confirmed provider update with an older native read', async () => {
  const old = deferred();
  const client = create({ updateCart: async () => fullCart });
  client.cart.getSummary();
  fetch.mockResponseOnce(() => old.promise);
  const pending = client.cart.get();
  await client.cart.update({});
  old.resolve({ body: 'null' });
  await expect(pending).resolves.toBeNull();
  expect(client.cart.getSummary()?.item_quantity).toBe(2);
});

it('calls a custom read during a native write and discards its late count', async () => {
  const old = deferred(),
    saved = deferred();
  const getCart = jest.fn(() => old.promise);
  const client = create({ getCart });
  client.cart.getSummary();
  fetch.mockResponseOnce(() => saved.promise);
  const write = client.cart.addItem('p');
  const read = client.cart.get();
  expect(getCart).toHaveBeenCalledTimes(1);
  saved.resolve({ body: JSON.stringify(fullCart) });
  await write;
  old.resolve(null);
  await expect(read).resolves.toBeNull();
  expect(client.cart.getSummary()?.item_quantity).toBe(2);
});

it('keeps custom reads from publishing when observation begins during a native write', async () => {
  const saved = deferred();
  const getCart = jest
    .fn()
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(fullCart);
  const client = create({ getCart });
  fetch.mockResponseOnce(() => saved.promise);
  const write = client.cart.addItem('p');
  const off = client.cart.subscribe(() => {});
  await expect(client.cart.get()).resolves.toBeNull();
  const duringWrite = client.cart.getSummary();
  saved.resolve({ body: JSON.stringify(fullCart) });
  await write;
  expect(duringWrite).toBeUndefined();
  expect(client.cart.getSummary()).toBeUndefined();
  await client.cart.get();
  expect(client.cart.getSummary()?.item_quantity).toBe(2);
  off();
});

it('lets custom updates delegate to the native API without blocking a second write', async () => {
  const client = create({ updateCart: (input) => client.put('/cart', input) });
  client.cart.getSummary();
  for (const value of ['one', 'two']) {
    fetch.mockResponseOnce(JSON.stringify({ ...fullCart, comments: value }));
    await expect(
      client.cart.update({ comments: value }),
    ).resolves.toMatchObject({ comments: value });
  }
  expect(fetch.mock.calls.map(([, request]) => request.method)).toEqual([
    'put',
    'put',
  ]);
});

it('reconciles an uncertain native write after an explicit custom read', async () => {
  const client = create({
    initialCart: undefined,
    getCart: async () => ({ ...fullCart, id: 'provider' }),
    updateCart: (input) => client.put('/cart', input),
  });
  fetch.mockRejectOnce(new Error('lost'));
  await expect(client.cart.addItem('p')).rejects.toThrow('lost');
  await expect(client.cart.get()).resolves.toMatchObject({ id: 'provider' });
  fetch.mockResponseOnce(JSON.stringify(fullCart));
  fetch.mockResponseOnce(JSON.stringify(fullCart));
  await expect(client.cart.update({ comments: 'new action' })).resolves.toEqual(
    fullCart,
  );
  expect(fetch.mock.calls.map(([, request]) => request.method)).toEqual([
    'post',
    'get',
    'put',
  ]);
  expect(fetch.mock.calls[2][1].headers['Swell-Cart-If-Match']).toBe(
    fullCart.id,
  );
});

it('observes a pending checkout hook when subscription starts on the main cart', async () => {
  const saving = deferred();
  const checkoutCart = { ...fullCart, settings: { store: {} } };
  const getCart = jest
    .fn()
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(checkoutCart);
  const client = create({ getCart, updateCart: () => saving.promise });
  const write = client.payment.payment.updateCart({ comments: 'test' });
  const off = client.cart.subscribe(() => {});
  await expect(client.cart.get()).resolves.toBeNull();
  saving.resolve(checkoutCart);
  await write;
  expect(client.cart.getSummary()).toBeUndefined();
  await client.cart.get();
  expect(client.cart.getSummary()?.item_quantity).toBe(2);
  off();
});

it('preserves a replacement shopper’s count when an old hook settles', async () => {
  const saving = deferred();
  const client = create({ updateCart: () => saving.promise });
  const off = client.cart.subscribe(() => {});
  const write = client.cart.update({});
  client.init('other', 'pk', {
    attribution: 'off',
    getCart: async () => fullCart,
  });
  await client.cart.get();
  const current = client.cart.getSummary();
  saving.resolve({ id: 'old', item_quantity: 0 });
  await write;
  expect(client.cart.getSummary()).toBe(current);
  off();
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

it.each([
  { items: {} },
  { item_quantity: '2' },
  { itemQuantity: -1 },
  { item_quantity: null },
])(
  'rejects invalid cart fields %j before replacing cart state',
  async (fields) => {
    const client = create({ initialCart: undefined });
    fetch.mockResponseOnce(JSON.stringify(fullCart));
    await client.cart.get();
    const snapshot = client.cart.getSummary();
    fetch.mockResponseOnce(JSON.stringify({ id: 'cart', ...fields }));
    await expect(client.cart.get()).rejects.toThrow('Invalid cart response');
    expect(client.cart.state).toEqual(fullCart);
    expect(client.cart.getSummary()).toBe(snapshot);
  },
);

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

import api from './api';

const CART = { id: 'c1', item_quantity: 1, items: [{ id: 'i1' }] };
const KEY = 'swell-coupon-test';

let page = 0;
let stored;

/** Opens a new page at the address, as the link in an email does. */
function open(search) {
  page += 1;
  const location = new URL(`https://shop.example.com/page-${page}${search}`);
  global.document = { cookie: '', querySelector: () => null };
  global.window = {
    document: global.document,
    location,
    top: {},
    localStorage: {
      getItem: (key) => stored.get(key) ?? null,
      setItem: (key, value) => stored.set(key, value),
      removeItem: (key) => stored.delete(key),
    },
    sessionStorage: { getItem: () => null, setItem: () => undefined },
    performance: { getEntriesByType: () => [] },
  };
  api.init('test', 'pk_test', { attribution: 'off', analytics: false });
}

/** Answers the calls in order, each with a body and maybe a status. */
function answer(...bodies) {
  for (const [body, status = 200] of bodies) {
    fetch.mockResponseOnce(JSON.stringify(body), { status });
  }
}

const REFUSED = [
  { error: { message: 'Not valid', code: 'invalid_coupon_code' } },
  400,
];

const calls = () =>
  fetch.mock.calls.map(
    ([url, { method, body }]) =>
      `${method} ${new URL(url).pathname}${body ? ` ${body}` : ''}`,
  );
const PUT = 'put /api/cart/coupon {"code":"SAVE10"}';

describe('coupon links', () => {
  beforeEach(() => {
    stored = new Map();
    fetch.resetMocks();
    api.cart.state = null;
  });

  afterEach(() => {
    delete global.window;
    delete global.document;
  });

  it('puts the code of the address in the cart, once', async () => {
    open('?coupon=SAVE10&utm_source=swell');
    answer([CART], [{ ...CART, coupon_code: 'SAVE10' }], [CART]);

    const cart = await api.cart.get();

    expect(cart.coupon_code).toEqual('SAVE10');
    expect(api.cart.state).toEqual(cart);
    expect(calls()).toEqual(['get /api/cart', PUT]);

    // Taken out by the shopper, it stays out, a new init() too
    api.init('test', 'pk_test', { attribution: 'off', analytics: false });
    await api.cart.removeCoupon();
    expect(calls()).toHaveLength(3);
  });

  it('waits for a cart with something in it, on another page too', async () => {
    open('?coupon=SAVE10');
    answer([null]);
    expect(await api.cart.get()).toEqual(null);

    open('');
    answer([CART], [{ ...CART, coupon_code: 'SAVE10' }]);
    const cart = await api.cart.addItem({ product_id: 'p1' });

    expect(cart.coupon_code).toEqual('SAVE10');
    expect(calls().at(-1)).toEqual(PUT);
  });

  it('keeps the code the cart has', async () => {
    open('?coupon=SAVE10');
    answer([{ ...CART, coupon_code: 'OTHER' }]);

    expect((await api.cart.get()).coupon_code).toEqual('OTHER');
    expect(calls()).toEqual(['get /api/cart']);
    expect(stored.has(KEY)).toEqual(false);
  });

  it('answers with the cart when the code is refused, and tries it again only with a customer', async () => {
    open('?coupon=SAVE10');
    answer([CART], REFUSED, [CART]);
    expect(await api.cart.get()).toEqual(CART);
    await api.cart.get();
    expect(calls()).toEqual(['get /api/cart', PUT, 'get /api/cart']);

    const signedIn = { ...CART, account_id: 'a1' };
    answer([signedIn], REFUSED);
    expect(await api.cart.get()).toEqual(signedIn);
    expect(calls().at(-1)).toEqual(PUT);
    expect(stored.has(KEY)).toEqual(false);
  });

  it('keeps the code when it could not be asked', async () => {
    open('?coupon=SAVE10');
    answer([CART], [{}, 500]);

    expect(await api.cart.get()).toEqual(CART);
    expect(stored.has(KEY)).toEqual(true);
  });

  it('never touches an order that was placed', async () => {
    open('?coupon=SAVE10');
    answer([{ ...CART, id: 'o1', number: '100' }]);

    await api.cart.submitOrder();
    expect(calls()).toEqual(['post /api/cart/order']);
  });

  it('forgets a code after a week, and never takes what is not one', async () => {
    open('?coupon=SAVE10');
    const waiting = JSON.parse(stored.get(KEY));
    stored.set(
      KEY,
      JSON.stringify({ ...waiting, at: waiting.at - 8 * 24 * 60 * 60 * 1000 }),
    );
    answer([CART]);
    await api.cart.get();
    expect(calls()).toEqual(['get /api/cart']);

    stored.clear();
    open('?coupon=%3Cscript%3E');
    expect(stored.size).toEqual(0);
  });

  it('works without storage and with camelCase', async () => {
    open('?coupon=SAVE10');
    window.localStorage.getItem = () => {
      throw new Error('denied');
    };
    answer([CART]);
    expect(await api.cart.get()).toEqual(CART);

    stored.clear();
    open('?coupon=SAVE10');
    api.init('test', 'pk_test', {
      attribution: 'off',
      analytics: false,
      useCamelCase: true,
    });
    answer([CART], [{ ...CART, coupon_code: 'SAVE10' }]);
    expect((await api.cart.get()).couponCode).toEqual('SAVE10');
  });
});

'use strict';

const SWELL_STORE_ID = 'test';
const SWELL_PUBLIC_KEY = '...';

describe('swell-js cjs', () => {
  /** @type {import('../types')} */
  let swell;

  beforeAll(() => {
    swell = require('../dist/swell.cjs');
  });

  it('invalidates a standalone client when the storefront entry changes its cart in the same window', async () => {
    const { createClient } = require('../dist/storefront.cjs');
    global.window = {
      document: { cookie: '' },
      addEventListener: jest.fn(),
      localStorage: { setItem: jest.fn() },
    };
    try {
      const legacy = swell.create('store', 'pk', {
        attribution: 'off',
        initialCart: undefined,
      });
      const current = createClient(
        { storeId: 'store', publicKey: 'pk' },
        {
          attribution: 'off',
          transport: { type: 'swell-js-5' },
        },
      );
      const cart = { id: 'cart', item_quantity: 1 };
      fetch.mockResponseOnce(JSON.stringify(cart));
      await legacy.cart.get();
      expect(legacy.cart.getSummary()).toEqual(cart);
      fetch.mockResponseOnce(JSON.stringify({ ...cart, item_quantity: 2 }));
      await current.cart.addItem('p');
      expect(legacy.cart.getSummary()).toBeUndefined();
      current.dispose();
    } finally {
      delete global.window;
    }
  });

  it('should initialize and work without errors', async () => {
    swell.init(SWELL_STORE_ID, SWELL_PUBLIC_KEY, { useCamelCase: true });

    await swell.products.list({ price: { $gt: 0 } });

    expect(swell.utils.round(10.1234, 3)).toStrictEqual(10.123);

    expect(
      swell.utils.stringifyQuery({ a: '1', b: [2, 3], c: { d: true } }),
    ).toStrictEqual('a=1&b%5B0%5D=2&b%5B1%5D=3&c%5Bd%5D=true');
  });
});

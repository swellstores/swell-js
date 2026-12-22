import { createHash, webcrypto } from 'node:crypto';
import api from './api';
import { createClient } from './storefront';
import { resetVisitsForTests } from './visits';

const VISITS = 'https://test.swell.store/api/visits';

let listeners;

/**
 * A browser page at `href`
 */
function setPage(
  href = 'https://shop.example.com/products/tee?utm_source=x',
  {
    visibilityState = 'visible',
    prerendering = false,
    framed = false,
    wave = false,
    readyState = 'complete',
  } = {},
) {
  listeners = { window: {}, document: {} };
  const on = (target) => (type, fn) => {
    (listeners[target][type] ||= []).push(fn);
  };
  const off = (target) => (type, fn) => {
    listeners[target][type] = (listeners[target][type] || []).filter(
      (f) => f !== fn,
    );
  };
  const location = new URL(href);
  global.document = {
    cookie: '',
    referrer: 'https://www.google.com/',
    visibilityState,
    prerendering,
    readyState,
    addEventListener: on('document'),
    removeEventListener: off('document'),
    querySelector: (selector) =>
      wave && selector === 'script[data-site-key]' ? {} : null,
  };
  const win = {
    document: global.document,
    location,
    addEventListener: on('window'),
    removeEventListener: off('window'),
    history: {
      pushState(state, title, next) {
        win.location = new URL(next, win.location.href);
        location.href = win.location.href;
      },
    },
    performance: { getEntriesByType: () => [] },
    sessionStorage: { getItem: () => null, setItem: () => undefined },
  };
  win.top = framed ? {} : win;
  win.self = win;
  global.window = win;
  return win;
}

const fire = (target, type) =>
  (listeners[target][type] || []).slice().forEach((fn) => fn());

const reports = () =>
  fetch.mock.calls
    .filter(([url]) => url === VISITS)
    .map(([, init]) => ({ init, body: JSON.parse(init.body) }));

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  resetVisitsForTests();
});

afterEach(() => {
  delete global.window;
  delete global.document;
});

describe('visit counts', () => {
  it('reports the page once it is shown, with the public key and no cookies', async () => {
    setPage();
    api.create('test', 'pk_test');
    await tick();
    const [report, ...rest] = reports();
    expect(rest).toHaveLength(0);
    expect(report.body).toEqual({
      url: 'https://shop.example.com/products/tee?utm_source=x',
      referrer: 'https://www.google.com/',
      cart: false,
    });
    expect(report.init).toMatchObject({
      method: 'POST',
      credentials: 'omit',
      headers: { Authorization: `Basic ${btoa('pk_test')}` },
    });
  });

  it('reports a single-page app\u2019s change of address, back and forward, never the same page twice', async () => {
    const win = setPage('https://shop.example.com/');
    const client = api.create('test', 'pk_test');
    client.init('test', 'pk_test');
    await tick();
    expect(reports()).toHaveLength(1);
    win.history.pushState({}, '', '/products/tee');
    await tick();
    win.history.pushState({}, '', '/products/tee?color=red');
    await tick();
    expect(reports().map((r) => [r.body.url, r.body.referrer])).toEqual([
      ['https://shop.example.com/', 'https://www.google.com/'],
      ['https://shop.example.com/products/tee', 'https://shop.example.com/'],
    ]);
    win.location = new URL('https://shop.example.com/');
    fire('window', 'popstate');
    await tick();
    expect(reports()).toHaveLength(3);
    expect(reports()[2].body.url).toBe('https://shop.example.com/');
  });

  it('a page opened in the background or prerendered reports once shown, after its load', async () => {
    const win = setPage(undefined, {
      prerendering: true,
      visibilityState: 'hidden',
      readyState: 'interactive',
    });
    api.create('test', 'pk_test');
    await tick();
    document.prerendering = false;
    fire('document', 'prerenderingchange');
    document.visibilityState = 'visible';
    fire('document', 'visibilitychange');
    fire('document', 'visibilitychange');
    win.history.pushState({}, '', '/products/other');
    await tick();
    expect(reports().map((r) => r.body.url)).toEqual([
      'https://shop.example.com/products/other',
    ]);
    fire('window', 'load');
    await tick();
    expect(reports().map((r) => r.body.url)).toEqual([
      'https://shop.example.com/products/other',
      'https://shop.example.com/products/tee?utm_source=x',
    ]);
  });

  it('says whether the shopper has items in the page\u2019s cart', async () => {
    // The page's cart summary, as Swell's page seeds it (cart-summary.test.js)
    const previousCrypto = globalThis.crypto;
    Object.defineProperty(globalThis, 'crypto', {
      value: webcrypto,
      configurable: true,
    });
    try {
      const origin = 'https://store.swell.store';
      setPage(`${origin}/cart`, { readyState: 'loading' });
      const nonce = 'n'.repeat(22);
      const cart = { id: 'cart', item_quantity: 2 };
      const scope = [
        nonce,
        'store',
        'pk',
        'front',
        origin,
        'store.swell.store',
        null,
        cart,
      ];
      const client = api.create('store', 'pk', {
        headers: { 'Swell-Storefront-Id': 'front' },
        attribution: 'off',
        getCookie: () => undefined,
        setCookie: () => undefined,
        initialCart: {
          nonce,
          cart,
          binding: createHash('sha256')
            .update(JSON.stringify(scope))
            .digest('base64url'),
          apiUrl: origin,
          issuedAt: Date.now(),
          expiresAt: Date.now() + 60000,
        },
      });
      await new Promise((resolve) => {
        const off = client.cart.subscribe(() => {
          off();
          resolve();
        });
      });
      fire('window', 'load');
      await tick();
      const sent = fetch.mock.calls.filter(
        ([url]) => url === `${origin}/api/visits`,
      );
      expect(sent.map(([, init]) => JSON.parse(init.body).cart)).toEqual([
        true,
      ]);
    } finally {
      Object.defineProperty(globalThis, 'crypto', {
        value: previousCrypto,
        configurable: true,
      });
    }
  });

  it('says the shopper has a cart from the cart the page read, without the cart summary', async () => {
    const win = setPage();
    const client = api.create('test', 'pk_test');
    await tick();
    fetch.mockResponseOnce(JSON.stringify({ id: 'cart', item_quantity: 1 }));
    await client.cart.get();
    win.history.pushState({}, '', '/cart');
    await tick();
    expect(reports().map((r) => r.body.cart)).toEqual([false, true]);
  });

  it('lets a storefront client turn reporting off', async () => {
    const transport = { type: 'swell-js-5' };
    const config = { storeId: 'test', publicKey: 'pk_test' };
    setPage();
    createClient(config, { transport, analytics: false });
    await tick();
    expect(reports()).toHaveLength(0);

    resetVisitsForTests();
    setPage();
    createClient(config, { transport });
    await tick();
    expect(reports()).toHaveLength(1);
  });

  it('sends nothing with analytics: false, in a frame, on a page Wave serves, or on the server', async () => {
    const win = setPage();
    api.create('test', 'pk_test', { analytics: false });
    win.history.pushState({}, '', '/products/tee');
    await tick();
    expect(reports()).toHaveLength(0);

    for (const page of [{ framed: true }, { wave: true }]) {
      resetVisitsForTests();
      setPage(undefined, page);
      api.create('test', 'pk_test');
      await tick();
    }
    resetVisitsForTests();
    delete global.window;
    delete global.document;
    api.create('test', 'pk_test');
    await tick();
    expect(reports()).toHaveLength(0);
  });
});

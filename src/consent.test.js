import api from './api';

const API = 'https://test.swell.store';
const PAGE = 'https://shop.example.com';
const API_CONSENT = `${API}/api/session/consent`;
const API_RULE = `${API}/api/session/attribution`;
const PAGE_CONSENT = `${PAGE}/api/session/consent`;
const RULE_KEY = `swell-attribution:${JSON.stringify(['headless', 'test', API, 'pk_test'])}`;
const TOKEN = 'T'.repeat(43);
const HOSTED_TOKEN = 'L'.repeat(43);
// The page's ad cookies, and one that isn't
const AD_COOKIES = { _fbp: 'fb.1.secret', _ttp: 'ttp-secret', other: 'x' };
const VISITOR_COOKIE = {
  path: '/',
  'max-age': 7776000,
  samesite: 'lax',
  secure: true,
};

/**
 * @returns {object} Swell's answer to a consent call
 */
function consentAnswer(effective = {}, extra = {}) {
  return {
    analytics: effective.analytics ?? null,
    marketing: effective.marketing ?? null,
    sale_of_data: null,
    gpc: false,
    rule: 'opt_in',
    effective: {
      analytics: Boolean(effective.analytics),
      marketing: Boolean(effective.marketing),
      sale_of_data: false,
    },
    ...extra,
  };
}

const rule = (value, extra = {}) => ({
  capture: true,
  rule: value,
  ...extra,
});
const OFF = { capture: false, rule: null };

function reply(value) {
  if (typeof value === 'function') {
    return value();
  }

  return typeof value === 'string' ? value : JSON.stringify(value);
}

/**
 * Swell's answers: `rule` to GET /session/attribution, `known` to GET
 * /session/consent, `put` to PUT /session/consent, by default the answers
 * of the call as they are
 */
function serve({
  rule: ruleAnswer = rule('opt_out'),
  known = { capture: true, found: false, rule: 'opt_out' },
  put = (body) => consentAnswer(body),
} = {}) {
  fetch.mockResponse(async (req) => {
    const { pathname } = new URL(req.url);

    if (pathname === '/api/session/attribution') {
      return reply(ruleAnswer);
    }

    if (pathname === '/api/session/consent' && req.method === 'GET') {
      return reply(known);
    }

    if (pathname === '/api/session/consent') {
      const body = JSON.parse(await req.text());
      const consent = typeof put === 'function' ? put(body) : put;
      if (body.landing || !consent?.effective) return reply(consent);
      if (consent.capture === false)
        return JSON.stringify({ ...consent, saved: false });
      return JSON.stringify({
        saved: true,
        landing: {
          analytics: consent.analytics === true,
          marketing: consent.marketing === true,
        },
        ...(body.direct && !req.headers.get('X-Visitor') && { visitor: TOKEN }),
        ...consent,
      });
    }

    return '{}';
  });
}

// The calls swell-js made
function calls() {
  return fetch.mock.calls.map(([url, init]) => ({
    url,
    method: init.method.toUpperCase(),
    headers: init.headers,
    body: init.body === undefined ? undefined : JSON.parse(init.body),
    init,
  }));
}

const urls = () => calls().map(({ method, url }) => `${method} ${url}`);
// Everything that left the browser
const sent = () => JSON.stringify(fetch.mock.calls);

async function settle() {
  for (let i = 0; i < 20; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

// A response that waits for the test
function later() {
  let resolve;
  const response = () =>
    new Promise((done) => {
      resolve = done;
    });
  return { response, resolve: (value) => resolve(reply(value)) };
}

/**
 * Swell's answers, but the matching request to `url` hangs as a browser's fetch does until
 * its signal aborts: before the response or, with `body`, while the body is
 * read
 */
function hang(
  url,
  { body = false, match = (init) => init.method === 'GET' } = {},
) {
  const served = fetch.getMockImplementation();

  fetch.mockImplementation((input, init) => {
    if (input !== url || !match(init)) {
      return served(input, init);
    }

    const aborted = () =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () =>
          reject(new DOMException('The operation was aborted.', 'AbortError')),
        );
      });

    return body
      ? Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers(),
          text: aborted,
        })
      : aborted();
  });
}

// The promise, or nothing after a while: a call that hangs fails the test
async function within(promise, ms = 500) {
  let timer;

  try {
    return await Promise.race([
      promise,
      new Promise((resolve) => {
        timer = setTimeout(resolve, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// swell-js sends each landing of a page once: every test lands anew
let landings = 0;
let page;

/**
 * A page of the storefront, by default an ad landing with a parameter of
 * the shop's, a fragment and a referrer with a query
 */
function setPage({
  landing,
  origin = PAGE,
  referrer = 'https://www.tiktok.com/ads/path?secret=1',
  cookies = AD_COOKIES,
  storage = new Map(),
  // The gateway's mark on a page Swell serves: 'on' or 'off'
  mark,
} = {}) {
  landings += 1;
  const click = `click${landings}`;
  const url =
    landing ||
    `${origin}/products/tee?TTCLID=${click}&utm_source=tiktok&email=a%40b.c&utm_campaign=c1&utm_id=9#frag`;
  global.document = { cookie: '', referrer };
  global.window = {
    document: global.document,
    navigator: {
      locks: { request: (_name, _options, run) => Promise.resolve().then(run) },
    },
    location: {
      origin,
      href: `${origin}/cart`,
      protocol: 'https:',
      hostname: new URL(origin).hostname,
      port: new URL(origin).port,
    },
    performance: {
      getEntriesByType: () => [
        {
          name: url,
          // After the app's own entries, as the gateway adds it
          serverTiming: mark
            ? [
                { name: 'cache', description: 'hit' },
                { name: 'swell-attribution', description: mark },
              ]
            : [],
        },
      ],
    },
    sessionStorage: {
      getItem: jest.fn((key) => storage.get(key) ?? null),
      setItem: jest.fn((key, value) => storage.set(key, String(value))),
    },
  };
  const jar = { 'swell-session': 'session1', ...cookies };
  page = {
    url,
    click,
    jar,
    storage,
    getCookie: jest.fn((name) => jar[name]),
    setCookie: jest.fn((name, value) => {
      jar[name] = value;
    }),
  };
  return page;
}

// A client of the page, as a storefront creates it
function create(options = {}, store = 'test', key = 'pk_test') {
  return api.create(store, key, {
    getCookie: page.getCookie,
    setCookie: page.setCookie,
    ...options,
  });
}

afterEach(() => {
  delete global.window;
  delete global.document;
});

describe('consent.set', () => {
  beforeEach(() => {
    setPage({
      landing: `${PAGE}/products`,
      storage: new Map([
        [RULE_KEY, JSON.stringify({ ...rule('opt_out'), at: Date.now() })],
      ]),
    });
    serve();
  });

  it('should send the answers only, with the session', async () => {
    const client = create();

    await client.consent.set({ marketing: true, analytics: false, other: 1 });

    const [call] = calls();
    expect(urls()).toEqual([`PUT ${API_CONSENT}`]);
    expect(call.body).toEqual({
      marketing: true,
      analytics: false,
      direct: true,
    });
    expect(call.headers['X-Session']).toBe('session1');
    expect(call.init.credentials).toBe('omit');
    expect(call.init.referrerPolicy).toBe('strict-origin');
  });

  it('should accept saleOfData', async () => {
    await create().consent.set({ saleOfData: false });

    expect(calls()[0].body).toMatchObject({ sale_of_data: false });
  });

  it('should give a camelCase client the result in camelCase', async () => {
    serve({
      put: consentAnswer({ marketing: true }, { visitor: TOKEN }),
    });

    const result = await create({ useCamelCase: true }).consent.set({
      saleOfData: true,
    });

    expect(calls()[0].body).toMatchObject({ sale_of_data: true });
    expect(result).toEqual({
      analytics: null,
      marketing: true,
      saleOfData: null,
      saved: true,
      gpc: false,
      rule: 'opt_in',
      effective: { analytics: false, marketing: true, saleOfData: false },
    });
  });

  it('should keep the visitor cookie of the store when the answer gives it', async () => {
    serve({ put: consentAnswer({}, { visitor: TOKEN }) });
    const client = create();

    const result = await client.consent.set({ marketing: false });
    await client.consent.set({ analytics: false });

    expect(result).not.toHaveProperty('visitor');
    expect(page.setCookie).toHaveBeenCalledTimes(2);
    expect(page.setCookie).toHaveBeenCalledWith(
      'swell-visitor-test',
      TOKEN,
      VISITOR_COOKIE,
    );
    expect(calls()[0].headers).not.toHaveProperty('X-Visitor');
    expect(calls()[1].headers['X-Visitor']).toBe(TOKEN);
  });

  it('should not write the cookie when the answer has no token', async () => {
    page.jar['swell-visitor-test'] = TOKEN;
    await create().consent.set({ marketing: false });

    expect(page.setCookie).not.toHaveBeenCalled();
  });

  it('should send calls one after another', async () => {
    const first = later();
    let count = 0;
    serve({
      put: (body) => {
        count += 1;
        return count === 1 ? first.response : consentAnswer(body);
      },
    });
    const client = create();

    const one = client.consent.set({ marketing: true });
    const two = client.consent.set({ analytics: true });
    await settle();

    // The second waits for the first, which may set the visitor cookie
    expect(fetch.mock.calls.length).toBe(1);

    first.resolve(consentAnswer({}, { saved: true, visitor: TOKEN }));
    await Promise.all([one, two]);

    expect(calls().map(({ body }) => body)).toEqual([
      { marketing: true, direct: true },
      { analytics: true, direct: true },
    ]);
  });

  it('should send the next call after a failed one', async () => {
    const client = create();
    fetch.mockRejectOnce(new Error('offline'));

    await expect(client.consent.set({ marketing: true })).rejects.toThrow(
      'offline',
    );
    await client.consent.set({ marketing: true });

    expect(fetch.mock.calls.length).toBe(2);
  });

  it('lets the banner retry when another tab holds the visitor lock past the timeout', async () => {
    const locks = window.navigator.locks;
    window.navigator.locks = {
      request: (_name, { signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason));
        }),
    };
    const client = create({ timeout: 20 });
    await expect(
      client.consent.set({ marketing: false }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).not.toHaveBeenCalled();
    window.navigator.locks = locks;
    await expect(
      client.consent.set({ marketing: false }),
    ).resolves.toMatchObject({ saved: true });
  });

  it('should resolve when the cookie adapter fails: Swell recorded the call', async () => {
    serve({ put: consentAnswer({}, { visitor: TOKEN }) });
    const client = create({
      setCookie: () => {
        throw new Error('read-only');
      },
    });

    const result = await client.consent.set({ marketing: false });
    expect(result.saved).toBe(true);
    await client.cart.get();
    await client.request('get', '/cart', undefined, undefined, {
      getCookie: () => undefined,
    });
    delete global.window;
    await client.cart.get();
    expect(
      calls()
        .slice(1)
        .map((call) => call.headers['X-Visitor']),
    ).toEqual([TOKEN, undefined, undefined]);
  });

  it('should fail on an answer that is not Swell’s', async () => {
    serve({ put: '<html></html>' });

    await expect(create().consent.set({ marketing: true })).rejects.toThrow(
      'did not answer',
    );
  });

  it('should only run in the browser', async () => {
    const client = create();
    delete global.window;

    await expect(client.consent.set({ marketing: true })).rejects.toThrow(
      'browser',
    );
    expect(fetch.mock.calls.length).toBe(0);
  });
});

describe('attribution on a headless storefront', () => {
  it('should send nothing from a page that is no ad landing', async () => {
    setPage({
      landing: `${PAGE}/?q=shoes&utm_id=1&utm_source=&gclid=${'x'.repeat(2049)}`,
    });
    serve();

    const client = create();
    await settle();

    expect(fetch.mock.calls.length).toBe(0);
    expect(window.sessionStorage.setItem).not.toHaveBeenCalled();

    // The untagged page sends only the shopper’s explicit choice.
    await client.consent.set({ analytics: true, marketing: true });
    await settle();

    expect(urls()).toEqual([`PUT ${API_CONSENT}`]);
  });

  it('should only ask for the rule when the store records nothing, and read no cookie', async () => {
    setPage({
      cookies: {
        ...AD_COOKIES,
        'swell-visitor': HOSTED_TOKEN,
        'swell-visitor-test': TOKEN,
      },
    });
    serve({ rule: OFF });

    const client = create();
    await settle();

    expect(urls()).toEqual([`GET ${API_RULE}`]);
    expect(page.getCookie).not.toHaveBeenCalled();
    expect(page.setCookie).not.toHaveBeenCalled();
    expect(JSON.parse(page.storage.get(RULE_KEY))).toMatchObject(OFF);

    await client.cart.get();

    expect(calls()[1].headers).not.toHaveProperty('X-Visitor');
    expect(page.getCookie.mock.calls.map(([name]) => name)).not.toContain(
      'swell-visitor-test',
    );
    expect(page.getCookie.mock.calls.map(([name]) => name)).not.toContain(
      'swell-visitor',
    );
    expect(page.getCookie.mock.calls.map(([name]) => name)).not.toContain(
      '_fbp',
    );
  });

  it('should send the answer alone when the store records nothing', async () => {
    setPage();
    serve({ rule: OFF, put: (body) => ({ ...consentAnswer(body), ...OFF }) });
    const client = create();
    await settle();

    const result = await client.consent.set({
      analytics: true,
      marketing: true,
    });
    await settle();

    expect(result.capture).toBe(false);
    expect(urls()).toEqual([`GET ${API_RULE}`, `PUT ${API_CONSENT}`]);
    expect(calls()[1].body).toEqual({
      analytics: true,
      marketing: true,
      direct: true,
    });
    expect(calls()[1].init.referrerPolicy).toBe('strict-origin');
    expect(sent()).not.toContain(page.click);
    expect(sent()).not.toContain('secret');
  });

  it('uses a newly confirmed choice when capture was previously disabled', async () => {
    setPage();
    serve({ rule: OFF });
    const client = create();
    await settle();

    await client.consent.set({ analytics: true, marketing: true });
    await settle();

    expect(urls()).toEqual([
      `GET ${API_RULE}`,
      `PUT ${API_CONSENT}`,
      `PUT ${API_CONSENT}`,
    ]);
    await client.cart.get();
    expect(calls().at(-1).headers['X-Visitor']).toBe(TOKEN);
  });

  it('should pause when the visitor cookie can’t be read', async () => {
    setPage();
    page.getCookie.mockImplementation((name) => {
      if (name === 'swell-visitor-test') throw new Error('No cookies here');
      return page.jar[name];
    });
    serve();
    create();
    await settle();

    // Under opt_out, no visitor would send the landing
    expect(urls()).toEqual([`GET ${API_RULE}`]);
  });

  it('reads the first visitor under the lock after another tab publishes its refusal', async () => {
    setPage();
    const held = later();
    window.navigator.locks.request = async (_name, _options, enter) => {
      await held.response();
      return enter();
    };
    serve({ known: { capture: true, found: true, ...consentAnswer() } });
    create();
    await settle();
    expect(urls()).toEqual([`GET ${API_RULE}`]);
    expect(page.getCookie).not.toHaveBeenCalled();
    page.jar['swell-visitor-test'] = TOKEN;
    held.resolve({});
    await settle();
    expect(urls()).toEqual([`GET ${API_RULE}`, `GET ${API_CONSENT}`]);
    expect(calls()[1].headers['X-Visitor']).toBe(TOKEN);
    expect(page.getCookie.mock.calls.flat()).not.toContain('_fbp');
  });

  it('skips an anonymous opt-out landing without Web Locks and still saves the banner choice', async () => {
    setPage();
    delete window.navigator.locks;
    serve();
    const client = create();
    await settle();
    expect(urls()).toEqual([`GET ${API_RULE}`]);
    expect(page.getCookie).not.toHaveBeenCalled();
    expect((await client.consent.set({ marketing: true })).saved).toBe(true);
    expect(urls()).toEqual([`GET ${API_RULE}`, `PUT ${API_CONSENT}`]);
    expect(page.getCookie.mock.calls.flat()).not.toContain('_fbp');
  });

  it('should send the landing under opt_out, as much as it allows and nothing else', async () => {
    setPage();
    serve({ put: consentAnswer({}, { visitor: TOKEN }) });

    create();
    await settle();

    expect(urls()).toEqual([`GET ${API_RULE}`, `PUT ${API_CONSENT}`]);
    const [, landing] = calls();
    expect(landing.body).toEqual({
      landing: {
        url: `${PAGE}/products/tee?utm_source=tiktok&utm_campaign=c1&ttclid=${page.click}`,
        referrer: 'https://www.tiktok.com/ads/path',
        click_ids: ['ttclid'],
      },
      cookies: { _fbp: 'fb.1.secret', _ttp: 'ttp-secret' },
      direct: true,
    });
    expect(landing.headers['X-Session']).toBe('session1');
    expect(landing.headers).not.toHaveProperty('X-Visitor');
    expect(landing.init.credentials).toBe('omit');
    expect(landing.init.referrerPolicy).toBe('strict-origin');
    expect(sent()).not.toContain('email');
    expect(sent()).not.toContain('utm_id');
    expect(sent()).not.toContain('frag');
    expect(sent()).not.toContain('secret=1');
    expect(page.setCookie).toHaveBeenCalledWith(
      'swell-visitor-test',
      TOKEN,
      VISITOR_COOKIE,
    );
  });

  it('should send no landing when nothing of it is allowed', async () => {
    setPage({ landing: `${PAGE}/?utm_source=tiktok` });
    serve({ rule: rule('opt_in') });
    const client = create();
    await settle();

    await client.consent.set({ analytics: false, marketing: true });

    expect(urls()).toEqual([`GET ${API_RULE}`, `PUT ${API_CONSENT}`]);
  });

  it('should wait for the answer under opt_in, then send the landing it allows', async () => {
    setPage();
    serve({
      rule: rule('opt_in'),
      put: (body) => consentAnswer(body, { visitor: TOKEN }),
    });
    const client = create();
    await settle();

    expect(urls()).toEqual([`GET ${API_RULE}`]);

    await client.consent.set({ analytics: true, marketing: true });

    expect(urls()).toEqual([
      `GET ${API_RULE}`,
      `PUT ${API_CONSENT}`,
      `PUT ${API_CONSENT}`,
    ]);
    const [, choice, landing] = calls();
    expect(choice.body).toEqual({
      analytics: true,
      marketing: true,
      direct: true,
    });
    expect(landing.body.landing.url).toContain(`ttclid=${page.click}`);
    expect(landing.body.cookies).toEqual({
      _fbp: 'fb.1.secret',
      _ttp: 'ttp-secret',
    });
    expect(landing.headers['X-Visitor']).toBe(TOKEN);
  });

  it('should send neither click id values nor ad cookies with analytics alone', async () => {
    setPage();
    serve({ rule: rule('opt_in') });
    const client = create();
    await settle();

    await client.consent.set({ analytics: true, marketing: false });

    const [, , landing] = calls();
    expect(landing.body).toEqual({
      landing: {
        url: `${PAGE}/products/tee?utm_source=tiktok&utm_campaign=c1`,
        referrer: 'https://www.tiktok.com/ads/path',
        click_ids: ['ttclid'],
      },
      direct: true,
    });
    expect(sent()).not.toContain(page.click);
    expect(sent()).not.toContain('secret');
    expect(page.getCookie.mock.calls.map(([name]) => name)).not.toContain(
      '_fbp',
    );
  });

  it('should send the click ids alone with marketing alone', async () => {
    setPage();
    serve({ rule: rule('opt_in') });
    const client = create();
    await settle();

    await client.consent.set({ analytics: false, marketing: true });

    expect(calls()[2].body).toEqual({
      landing: {
        url: `${PAGE}/?ttclid=${page.click}`,
        referrer: '',
        analytics: false,
      },
      cookies: { _fbp: 'fb.1.secret', _ttp: 'ttp-secret' },
      direct: true,
    });
  });

  it('should send each newly allowed part, including after a revocation', async () => {
    setPage();
    let effective = {};
    serve({
      rule: rule('opt_in'),
      put: (body) => {
        if (!body.landing)
          effective = { analytics: body.analytics, marketing: body.marketing };
        return consentAnswer(effective);
      },
    });
    const client = create();
    await settle();

    await client.consent.set({ analytics: true, marketing: false });
    await client.consent.set({ analytics: true, marketing: false });
    await client.consent.set({ analytics: true, marketing: true });
    await client.consent.set({ analytics: true, marketing: false });

    await client.consent.set({ analytics: true, marketing: true });
    await client.consent.set({ analytics: false, marketing: false });
    await client.consent.set({ analytics: true, marketing: true });

    expect(calls().map(({ body }) => body?.landing?.url)).toEqual([
      undefined,
      undefined,
      `${PAGE}/products/tee?utm_source=tiktok&utm_campaign=c1`,
      undefined,
      undefined,
      `${PAGE}/products/tee?utm_source=tiktok&utm_campaign=c1&ttclid=${page.click}`,
      undefined,
      undefined,
      `${PAGE}/products/tee?utm_source=tiktok&utm_campaign=c1&ttclid=${page.click}`,
      undefined,
      undefined,
      `${PAGE}/products/tee?utm_source=tiktok&utm_campaign=c1&ttclid=${page.click}`,
    ]);
  });

  it('should ask for the rule with nothing of the page', async () => {
    setPage({
      cookies: {
        ...AD_COOKIES,
        'swell-currency': 'EUR',
        'swell-visitor-test': TOKEN,
      },
    });
    serve({ known: { capture: true, found: false, rule: 'opt_out' } });

    create({ headers: { 'X-Custom': '1' }, locale: 'en-US', currency: 'EUR' });
    await settle();

    const [ruleCall, knownCall] = calls();
    const authorization = `Basic ${Buffer.from('pk_test').toString('base64')}`;

    for (const call of [ruleCall, knownCall]) {
      expect(call.method).toBe('GET');
      expect(call.body).toBeUndefined();
      expect(call.init).toMatchObject({
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
      });
    }

    expect(ruleCall.url).toBe(API_RULE);
    expect(ruleCall.headers).toEqual({
      Accept: 'application/json',
      Authorization: authorization,
    });
    expect(knownCall.url).toBe(API_CONSENT);
    expect(knownCall.headers).toEqual({
      Accept: 'application/json',
      Authorization: authorization,
      'X-Visitor': TOKEN,
    });
  });

  it('should keep the rule for the tab five minutes', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1e12);
    const storage = new Map();
    setPage({ storage });
    serve();
    create();
    await settle();

    // The next landing in the tab
    setPage({ storage });
    create();
    await settle();

    now.mockReturnValue(1e12 + 5 * 60 * 1000);
    setPage({ storage });
    create();
    await settle();

    expect(urls().filter((url) => url.startsWith('GET'))).toEqual([
      `GET ${API_RULE}`,
      `GET ${API_RULE}`,
    ]);
    expect(urls().filter((url) => url.startsWith('PUT')).length).toBe(3);
  });

  it('should keep the rule for each store and key', async () => {
    const storage = new Map();
    setPage({ storage });
    serve();
    create();
    await settle();

    setPage({ storage });
    create({}, 'test', 'pk_live');
    create({}, 'other', 'pk_test');
    await settle();

    expect(urls().filter((url) => url.startsWith('GET'))).toEqual([
      `GET ${API_RULE}`,
      `GET ${API_RULE}`,
      'GET https://other.swell.store/api/session/attribution',
    ]);
  });

  it('should skip the landing when the rule fails, and keep nothing', async () => {
    setPage();
    // A gateway without the rule
    serve({ rule: () => ({ body: 'Not found', status: 404 }) });
    const client = create();
    await settle();

    expect(urls()).toEqual([`GET ${API_RULE}`]);
    expect(window.sessionStorage.setItem).not.toHaveBeenCalled();

    // An older gateway cannot confirm that it saved the choice.
    fetch.mockResponseOnce(JSON.stringify(consentAnswer({ marketing: true })));
    await expect(
      client.consent.set({ analytics: true, marketing: true }),
    ).rejects.toThrow('confirm');
    expect(urls()).toEqual([`GET ${API_RULE}`, `PUT ${API_CONSENT}`]);
    expect(sent()).not.toContain(page.click);
  });

  it('should skip the landing on a rule that is no answer', async () => {
    setPage();
    serve({ rule: { rule: 'opt_out' } });
    create();
    await settle();

    expect(urls()).toEqual([`GET ${API_RULE}`]);
  });

  it('should give up on a rule that doesn’t come in time, and send the answer after it', async () => {
    setPage();
    serve();
    hang(API_RULE);
    const client = create({ timeout: 20 });
    await settle();

    await within(client.consent.set({ analytics: true, marketing: true }));

    expect(urls()).toEqual([
      `GET ${API_RULE}`,
      `PUT ${API_CONSENT}`,
      `PUT ${API_CONSENT}`,
    ]);
    expect(window.sessionStorage.setItem).not.toHaveBeenCalled();
  });

  it('should wait for the page to load, when the ad pixels have set their cookies', async () => {
    setPage();
    const listeners = {};
    global.document.readyState = 'interactive';
    global.window.addEventListener = (type, listener) => {
      listeners[type] = listener;
    };
    serve();

    create();
    await settle();
    expect(fetch.mock.calls.length).toBe(0);

    listeners.load();
    await settle();
    expect(urls()).toEqual([`GET ${API_RULE}`, `PUT ${API_CONSENT}`]);
  });

  it('should send the landing once, also on another init', async () => {
    setPage();
    serve();

    const client = create();
    client.init('test', 'pk_test', {
      getCookie: page.getCookie,
    });
    await settle();
    client.init('test', 'pk_test', {
      getCookie: page.getCookie,
    });
    await settle();

    expect(urls()).toEqual([`GET ${API_RULE}`, `PUT ${API_CONSENT}`]);
  });

  it('should send the landing for each store of the page', async () => {
    setPage();
    serve();

    create();
    create({}, 'other', 'pk_other');
    await settle();

    expect(urls().filter((url) => url.startsWith('PUT'))).toEqual([
      `PUT ${API_CONSENT}`,
      'PUT https://other.swell.store/api/session/consent',
    ]);
  });

  it('should not break init when the calls fail', async () => {
    setPage();
    fetch.mockReject(new Error('offline'));

    expect(() => create()).not.toThrow();
    await settle();
  });

  describe('with the visitor of the store', () => {
    beforeEach(() => {
      setPage({ cookies: { ...AD_COOKIES, 'swell-visitor-test': TOKEN } });
    });

    it('should send nothing of the landing after a stored refusal', async () => {
      serve({
        known: {
          capture: true,
          found: true,
          ...consentAnswer({ analytics: false, marketing: false }),
        },
      });

      create();
      await settle();

      expect(urls()).toEqual([`GET ${API_RULE}`, `GET ${API_CONSENT}`]);
      expect(calls()[1].headers['X-Visitor']).toBe(TOKEN);
      expect(page.getCookie.mock.calls.map(([name]) => name)).not.toContain(
        '_fbp',
      );
    });

    it('should send the landing a stored choice allows', async () => {
      serve({
        known: {
          capture: true,
          found: true,
          ...consentAnswer({ analytics: true, marketing: false }),
        },
      });

      create();
      await settle();

      expect(urls()).toEqual([
        `GET ${API_RULE}`,
        `GET ${API_CONSENT}`,
        `PUT ${API_CONSENT}`,
      ]);
      const landing = calls()[2];
      expect(landing.headers['X-Visitor']).toBe(TOKEN);
      expect(landing.body).not.toHaveProperty('cookies');
      expect(sent()).not.toContain(page.click);
      // The answer has no token: the cookie isn't extended
      expect(page.setCookie).not.toHaveBeenCalled();
    });

    it('should pause while the record of the token is gone, and keep the token as it is', async () => {
      const storage = new Map();
      setPage({
        storage,
        cookies: { ...AD_COOKIES, 'swell-visitor-test': TOKEN },
      });
      serve({ known: { capture: true, found: false, rule: 'opt_out' } });

      create();
      await settle();

      // The next landing in the tab
      setPage({
        storage,
        cookies: { ...AD_COOKIES, 'swell-visitor-test': TOKEN },
      });
      create();
      await settle();

      expect(urls()).toEqual([
        `GET ${API_RULE}`,
        `GET ${API_CONSENT}`,
        `GET ${API_CONSENT}`,
      ]);
      expect(page.setCookie).not.toHaveBeenCalled();
    });

    it('should resume on an answer while paused', async () => {
      serve({ known: { capture: true, found: false, rule: 'opt_out' } });
      const client = create();
      await settle();

      await client.consent.set({ analytics: true, marketing: true });

      expect(urls()).toEqual([
        `GET ${API_RULE}`,
        `GET ${API_CONSENT}`,
        `PUT ${API_CONSENT}`,
        `PUT ${API_CONSENT}`,
      ]);
      expect(calls()[2].headers['X-Visitor']).toBe(TOKEN);
      expect(calls()[3].body.landing.url).toContain(page.click);
    });

    it('should skip the landing when the stored choice can’t be read', async () => {
      serve({ known: () => ({ body: 'Bad gateway', status: 502 }) });

      create();
      await settle();

      expect(urls()).toEqual([`GET ${API_RULE}`, `GET ${API_CONSENT}`]);
      expect(page.setCookie).not.toHaveBeenCalled();
    });

    it('should give up on a stored choice that doesn’t come in time', async () => {
      serve();
      hang(API_CONSENT, { body: true });
      const client = create({ timeout: 20 });
      await settle();

      await within(client.consent.set({ analytics: true, marketing: true }));

      expect(urls()).toEqual([
        `GET ${API_RULE}`,
        `GET ${API_CONSENT}`,
        `PUT ${API_CONSENT}`,
        `PUT ${API_CONSENT}`,
      ]);
    });

    it('should stop when the store records nothing', async () => {
      serve({ known: { capture: false } });

      const client = create();
      await settle();
      await client.cart.get();

      expect(urls()).toEqual([
        `GET ${API_RULE}`,
        `GET ${API_CONSENT}`,
        `GET ${API}/api/cart`,
      ]);
      expect(calls()[2].headers).not.toHaveProperty('X-Visitor');
      expect(JSON.parse(page.storage.get(RULE_KEY))).toMatchObject(OFF);
    });
  });

  describe('with an answer on the page', () => {
    it('should stop the automatic step before its next call', async () => {
      setPage();
      const slow = later();
      serve({ rule: slow.response });
      const client = create();
      await settle();

      // A consent tool restores a refusal while the rule is on its way
      const refusal = client.consent.set({
        analytics: false,
        marketing: false,
      });
      await settle();
      slow.resolve(rule('opt_out'));
      await refusal;
      await settle();

      expect(urls()).toEqual([`GET ${API_RULE}`, `PUT ${API_CONSENT}`]);
      expect(calls()[1].body).toEqual({
        analytics: false,
        marketing: false,
        direct: true,
      });
    });

    it('should leave the landing to the answer given before the load', async () => {
      setPage();
      const listeners = {};
      global.document.readyState = 'loading';
      global.window.addEventListener = (type, listener) => {
        listeners[type] = listener;
      };
      serve({ rule: rule('opt_in') });
      const client = create();

      await client.consent.set({ analytics: true, marketing: true });
      listeners.load();
      await settle();

      expect(urls()).toEqual([`PUT ${API_CONSENT}`, `PUT ${API_CONSENT}`]);
    });

    it('should not stop for a call without a choice', async () => {
      setPage();
      const listeners = {};
      global.document.readyState = 'loading';
      global.window.addEventListener = (type, listener) => {
        listeners[type] = listener;
      };
      serve();
      const client = create();

      await expect(client.consent.set({})).rejects.toThrow(TypeError);
      expect(fetch).not.toHaveBeenCalled();
      expect(page.getCookie).not.toHaveBeenCalled();
      listeners.load();
      await settle();

      expect(urls()).toEqual([`GET ${API_RULE}`, `PUT ${API_CONSENT}`]);
      expect(calls()[1].body.landing.url).toContain(page.click);
    });
  });
});

describe("attribution with `attribution: 'wait'`", () => {
  beforeEach(() => {
    setPage();
    serve({ rule: rule('opt_out') });
  });

  it('should send nothing before the answer, then the landing it allows', async () => {
    const client = create({ attribution: 'wait' });
    await settle();

    expect(fetch.mock.calls.length).toBe(0);
    expect(window.sessionStorage.setItem).not.toHaveBeenCalled();

    await client.consent.set({ analytics: true, marketing: true });

    expect(urls()).toEqual([`PUT ${API_CONSENT}`, `PUT ${API_CONSENT}`]);
    expect(calls()[0].body).toEqual({
      analytics: true,
      marketing: true,
      direct: true,
    });
    expect(calls()[1].body.landing.url).toContain(page.click);
  });

  it('should send no landing after a refusal', async () => {
    const client = create({ attribution: 'wait' });

    await client.consent.set({ analytics: false, marketing: false });
    await settle();

    expect(urls()).toEqual([`PUT ${API_CONSENT}`]);
    expect(sent()).not.toContain(page.click);
  });

  it.each(['wait', 'off'])(
    'rejects empty choices locally in %s mode',
    async (attribution) => {
      setPage({ cookies: { 'swell-visitor-test': TOKEN } });
      const client = create({ attribution });
      for (const input of [
        undefined,
        {},
        null,
        { analytics: 'yes', other: true },
      ]) {
        await expect(client.consent.set(input)).rejects.toThrow(TypeError);
      }
      expect(fetch).not.toHaveBeenCalled();
      expect(page.getCookie).not.toHaveBeenCalled();
      await client.consent.set({ marketing: true });
      expect(calls()[0].body).toEqual({ direct: true, marketing: true });
      expect(calls()[0].headers['X-Visitor']).toBe(TOKEN);
      expect(Boolean(calls().at(-1).body.landing)).toBe(attribution === 'wait');
    },
  );

  it('confirms the choice and saves the next refusal while the landing body is still pending', async () => {
    hang(API_CONSENT, {
      body: true,
      match: (init) => Boolean(init.body && JSON.parse(init.body).landing),
    });
    const client = create({ attribution: 'wait', timeout: 30 });
    await expect(
      client.consent.set({ marketing: true }),
    ).resolves.toMatchObject({ saved: true });
    await expect(
      client.consent.set({ marketing: false }),
    ).resolves.toMatchObject({ saved: true });

    expect(calls()[1].body.landing).toBeDefined();
    expect(calls()[1].init.signal.aborted).toBe(false);
    expect(calls()[2].body).toEqual({ marketing: false, direct: true });
  });

  it('should let a refusal win over an answer before it, while the grant is in flight', async () => {
    const slow = later();
    fetch.mockResponseOnce(slow.response);
    const client = create({ attribution: 'wait' });

    const accept = client.consent.set({ analytics: true, marketing: true });
    await settle();
    const refusal = client.consent.set({ analytics: false, marketing: false });
    slow.resolve(
      consentAnswer(
        { marketing: true, analytics: true },
        {
          saved: true,
          visitor: TOKEN,
          landing: { analytics: true, marketing: true },
        },
      ),
    );
    await Promise.all([accept, refusal]);
    await settle();

    expect(urls()).toEqual([`PUT ${API_CONSENT}`, `PUT ${API_CONSENT}`]);
    expect(calls().map(({ body }) => body)).toEqual([
      { analytics: true, marketing: true, direct: true },
      { analytics: false, marketing: false, direct: true },
    ]);
  });
});

describe("attribution with `attribution: 'off'`", () => {
  beforeEach(() => {
    setPage({ cookies: { ...AD_COOKIES, 'swell-visitor': HOSTED_TOKEN } });
    serve({ put: (body) => ({ ...consentAnswer(body), ...OFF }) });
  });

  it('should send and keep nothing by itself', async () => {
    const client = create({ attribution: 'off' });
    await settle();

    expect(fetch.mock.calls.length).toBe(0);
    expect(window.sessionStorage.setItem).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem).not.toHaveBeenCalled();

    await client.cart.get();

    expect(calls()[0].headers).not.toHaveProperty('X-Visitor');
  });

  it('should send the answer alone, and no landing after it', async () => {
    const client = create({ attribution: 'off' });

    await client.consent.set({ analytics: true, marketing: true });
    await settle();

    expect(urls()).toEqual([`PUT ${API_CONSENT}`]);
    expect(calls()[0].body).toEqual({
      analytics: true,
      marketing: true,
      direct: true,
    });
    // The choice is for the visitor the browser has, the gateway's too
    expect(calls()[0].headers['X-Visitor']).toBe(HOSTED_TOKEN);
    expect(window.sessionStorage.setItem).not.toHaveBeenCalled();
    expect(page.getCookie.mock.calls.map(([name]) => name)).not.toContain(
      '_fbp',
    );
  });

  it('should send a partial answer as it is without a visitor cookie', async () => {
    setPage();
    await create({ attribution: 'off' }).consent.set({ analytics: true });

    expect(calls()[0].body).toEqual({ analytics: true, direct: true });
  });

  it('should take a value it doesn’t know for off', async () => {
    const client = create({ attribution: false });
    await settle();
    await client.cart.get();

    expect(urls()).toEqual([`GET ${API}/api/cart`]);
    expect(calls()[0].headers).not.toHaveProperty('X-Visitor');
  });

  it('should send no X-Visitor from a server either', async () => {
    const client = create({ attribution: 'off' });
    delete global.window;

    await client.cart.get();

    expect(calls()[0].headers).not.toHaveProperty('X-Visitor');
  });
});

describe('attribution on a storefront Swell serves', () => {
  const ORIGIN = 'https://test--sf1.swell.store';
  const ORIGIN_CONSENT = `${ORIGIN}/api/session/consent`;

  it('should send the landing to the page’s origin, with its cookies, and never ask the API host', async () => {
    setPage({ origin: ORIGIN });
    serve({ put: consentAnswer({ analytics: true, marketing: true }) });

    const client = create();
    await settle();
    await client.consent.set({ analytics: true, marketing: true });

    expect(urls()).toEqual([`PUT ${ORIGIN_CONSENT}`, `PUT ${ORIGIN_CONSENT}`]);
    const [landing, choice] = calls();
    expect(landing.body).toEqual({
      landing: {
        url: `${ORIGIN}/products/tee?utm_source=tiktok&utm_campaign=c1&ttclid=${page.click}`,
        referrer: 'https://www.tiktok.com/ads/path',
        click_ids: ['ttclid'],
      },
    });
    expect(landing.init.credentials).toBe('include');
    expect(landing.init.referrerPolicy).toBe('strict-origin');
    // Recorded with these permissions already
    expect(choice.body).toEqual({ analytics: true, marketing: true });
    expect(page.getCookie.mock.calls.map(([name]) => name)).not.toContain(
      '_fbp',
    );
  });

  it('should send the landing again once the shopper allows it', async () => {
    setPage({ origin: ORIGIN });
    serve();

    const client = create();
    await settle();
    await client.consent.set({ analytics: true, marketing: true });

    expect(urls()).toEqual([
      `PUT ${ORIGIN_CONSENT}`,
      `PUT ${ORIGIN_CONSENT}`,
      `PUT ${ORIGIN_CONSENT}`,
    ]);
    expect(calls()[2].body.landing.url).toContain(page.click);
  });

  it('should send no more landings in the tab once the store records nothing', async () => {
    const storage = new Map();
    setPage({
      origin: ORIGIN,
      storage,
      cookies: { 'swell-visitor': HOSTED_TOKEN },
    });
    serve({ put: (body) => ({ ...consentAnswer(body), ...OFF }) });
    create();
    await settle();

    setPage({
      origin: ORIGIN,
      storage,
      cookies: { 'swell-visitor': HOSTED_TOKEN },
    });
    const client = create();
    await settle();
    await client.cart.get();

    expect(urls()).toEqual([`PUT ${ORIGIN_CONSENT}`, `GET ${API}/api/cart`]);
    // The gateway's cookie of the page's domain
    expect(calls()[1].headers['X-Visitor']).toBe(HOSTED_TOKEN);
  });
});

describe('the page Swell serves and the visitor cookie', () => {
  const cookies = {
    'swell-visitor': HOSTED_TOKEN,
    'swell-visitor-test': TOKEN,
  };

  it.each([
    ['a page with the gateway’s mark', 'on', PAGE_CONSENT, 'include'],
    ['a page of another site', undefined, API_CONSENT, 'omit'],
  ])(
    'uses the same visitor for browser carts, SSR carts and refusal on %s',
    async (_name, mark, endpoint, credentials) => {
      setPage({ landing: PAGE, cookies, mark });
      serve();
      const browser = create();
      await browser.cart.get();
      await browser.consent.set({ analytics: false, marketing: false });
      expect(calls()[1]).toMatchObject({
        url: endpoint,
        init: { credentials },
      });

      delete global.window;
      delete global.document;
      await create().cart.get();
      // The store's cookie comes first everywhere
      expect(calls().map(({ headers }) => headers['X-Visitor'])).toEqual([
        TOKEN,
        TOKEN,
        TOKEN,
      ]);
      expect(calls().map(({ method }) => method)).toEqual([
        'GET',
        'PUT',
        'GET',
      ]);
    },
  );

  it.each([
    ['a page with the gateway’s mark', 'on'],
    ['a page of another site', undefined],
  ])(
    'takes the gateway’s cookie when the store has none on %s',
    async (_name, mark) => {
      setPage({
        landing: PAGE,
        cookies: { 'swell-visitor': HOSTED_TOKEN },
        mark,
      });
      serve();
      const client = create();
      await client.cart.get();
      await client.consent.set({ marketing: false });

      delete global.window;
      delete global.document;
      await create().cart.get();
      expect(calls().map(({ headers }) => headers['X-Visitor'])).toEqual([
        HOSTED_TOKEN,
        HOSTED_TOKEN,
        HOSTED_TOKEN,
      ]);
    },
  );

  it('should call the page’s origin on a custom domain the gateway marks', async () => {
    setPage({ mark: 'on' });
    serve({ put: consentAnswer({ analytics: true, marketing: true }) });

    const client = create();
    await settle();
    await client.consent.set({ analytics: true });

    // No rule GET: the gateway applies the store's rule on its own origin
    expect(urls()).toEqual([`PUT ${PAGE_CONSENT}`, `PUT ${PAGE_CONSENT}`]);
    expect(calls()[0].body).not.toHaveProperty('direct');
    expect(calls()[0].init.credentials).toBe('include');
    expect(page.setCookie).not.toHaveBeenCalled();
  });

  it.each([
    ['the API’s own origin', API],
    [
      'the store’s other host beside the API’s',
      'https://test--sf1.swell.store',
    ],
  ])('should know %s without the mark', async (_name, origin) => {
    setPage({ origin, landing: origin });
    serve();

    await create().consent.set({ marketing: false });

    expect(calls()[0]).toMatchObject({
      url: `${origin}/api/session/consent`,
      init: { credentials: 'include' },
    });
    expect(calls()[0].body).toEqual({ marketing: false });
  });

  it.each([
    ['another store’s host', 'https://other--sf1.swell.store'],
    ['a host of another domain', 'https://test--sf1.example.com'],
    ['a host below the store’s', 'https://test--sf1.shop.swell.store'],
  ])(
    'should call the API from %s as another site does',
    async (_name, origin) => {
      setPage({ origin, landing: origin });
      serve();

      await create().consent.set({ marketing: false });

      expect(calls()[0]).toMatchObject({
        url: API_CONSENT,
        init: { credentials: 'omit' },
      });
      expect(calls()[0].body).toEqual({ marketing: false, direct: true });
    },
  );

  it('should not take a proxy under a path of the page’s origin for Swell', async () => {
    setPage({ landing: PAGE });
    fetch.mockResponse(
      JSON.stringify(
        consentAnswer({ marketing: false }, { saved: true, visitor: TOKEN }),
      ),
    );

    await create({ url: `${PAGE}/swell` }).consent.set({ marketing: false });

    // The storefront's own /api/session/consent gets nothing
    expect(urls()).toEqual([`PUT ${PAGE}/swell/api/session/consent`]);
    expect(calls()[0].init.credentials).toBe('omit');
    expect(calls()[0].body).toEqual({ marketing: false, direct: true });
  });

  describe('when the mark says the store captures nothing', () => {
    it('should make no call of its own and send no visitor', async () => {
      setPage({ mark: 'off', cookies });
      serve();

      const client = create();
      await settle();
      await client.cart.get();

      expect(urls()).toEqual([`GET ${API}/api/cart`]);
      expect(calls()[0].headers).not.toHaveProperty('X-Visitor');
      expect(page.getCookie.mock.calls.flat()).not.toContain('swell-visitor');
      expect(page.storage.size).toBe(0);
    });

    it('should send the banner’s choice, and nothing after an answer without capture', async () => {
      setPage({ mark: 'off', cookies: { 'swell-visitor': HOSTED_TOKEN } });
      serve({ put: (body) => ({ ...consentAnswer(body), ...OFF }) });

      const client = create();
      const result = await client.consent.set({ marketing: true });
      await settle();
      await client.cart.get();

      expect(result).toMatchObject({ saved: false, capture: false });
      expect(urls()).toEqual([`PUT ${PAGE_CONSENT}`, `GET ${API}/api/cart`]);
      expect(calls()[0].body).toEqual({ marketing: true });
      expect(calls()[1].headers).not.toHaveProperty('X-Visitor');
    });

    it('should follow a saved choice: the store captures since the page was built', async () => {
      setPage({ mark: 'off', cookies: { 'swell-visitor': HOSTED_TOKEN } });
      serve();

      const client = create();
      await settle();
      await client.consent.set({ analytics: true, marketing: true });
      await settle();
      await client.cart.get();

      expect(urls()).toEqual([
        `PUT ${PAGE_CONSENT}`,
        `PUT ${PAGE_CONSENT}`,
        `GET ${API}/api/cart`,
      ]);
      expect(calls()[1].body.landing.url).toContain(page.click);
      expect(calls()[2].headers['X-Visitor']).toBe(HOSTED_TOKEN);
    });
  });

  it('should ignore the store’s capture state with attribution off, and still send a choice to the page’s origin', async () => {
    setPage({ mark: 'on', cookies });
    serve();

    const client = create({ attribution: 'off' });
    await settle();
    await client.cart.get();
    await client.consent.set({ analytics: true, marketing: true });
    await settle();

    expect(urls()).toEqual([`GET ${API}/api/cart`, `PUT ${PAGE_CONSENT}`]);
    expect(calls()[0].headers).not.toHaveProperty('X-Visitor');
  });

  it('should take the gateway’s entry, the last one, over an app’s of the same name', async () => {
    setPage({ mark: 'off' });
    const [entry] = window.performance.getEntriesByType('navigation');
    entry.serverTiming.unshift({
      name: 'swell-attribution',
      description: 'on',
    });
    window.performance.getEntriesByType = () => [entry];
    serve();

    create();
    await settle();

    expect(urls()).toEqual([]);
  });

  it('should read the cookies of a call through its own adapter, for its store', async () => {
    const client = api.create('test', 'pk_test', {
      getCookie: (name) =>
        ({ 'swell-visitor': HOSTED_TOKEN, 'swell-visitor-test': TOKEN })[name],
    });
    // A server's cookies of one request
    const cookies = {
      'swell-visitor': 'S'.repeat(43),
      'swell-visitor-test': 'R'.repeat(43),
      'swell-visitor-other': 'O'.repeat(43),
    };
    const getCookie = (name) => cookies[name];
    const get = (opt) =>
      client.request('get', '/cart', undefined, undefined, opt);

    await get({ getCookie });
    await get({ getCookie, store: 'other' });
    await get({ getCookie, key: 'pk_other' });
    await get({ getCookie, url: 'https://other.swell.store' });
    await get({ getCookie, fullUrl: 'https://other.swell.store/api/cart' });
    delete cookies['swell-visitor-test'];
    await get({ getCookie });
    await get({ getCookie: () => undefined });

    expect(calls().map(({ headers }) => headers['X-Visitor'])).toEqual([
      'R'.repeat(43),
      undefined,
      undefined,
      undefined,
      undefined,
      // Without the store's cookie, the gateway's
      'S'.repeat(43),
      undefined,
    ]);
  });

  it('restricts a visitor to the configured API path on a shared host', async () => {
    const client = api.create('test', 'pk_test', {
      url: 'https://api.example/shops/test',
      getCookie: (name) => (name === 'swell-visitor-test' ? TOKEN : undefined),
    });
    const get = (fullUrl) =>
      client.request('get', '/cart', undefined, undefined, { fullUrl });
    await get('https://api.example/shops/test-copy/api/cart');
    await get('https://api.example/shops/test/api/cart');
    expect(calls().map(({ headers }) => headers['X-Visitor'])).toEqual([
      undefined,
      TOKEN,
    ]);
  });

  it('should call the cookie adapter as a method of the options, as before', async () => {
    const jars = { test: { 'swell-visitor-test': TOKEN } };

    await api
      .create('test', 'pk_test', {
        getCookie(name) {
          return jars[this.store][name];
        },
      })
      .cart.get();

    expect(calls()[0].headers['X-Visitor']).toBe(TOKEN);
  });

  it('should send no X-Visitor without the cookie', async () => {
    await api
      .create('test', 'pk_test', { getCookie: () => undefined })
      .cart.get();

    expect(calls()[0].headers).not.toHaveProperty('X-Visitor');
  });
});

describe('the lifetime of a storefront client', () => {
  it('uses the scoped visitor for a choice and its allowed landing after a failed policy read', async () => {
    setPage({
      cookies: { 'swell-visitor-test': TOKEN, 'swell-visitor': HOSTED_TOKEN },
    });
    serve({ rule: () => ({ status: 503, body: 'unavailable' }) });
    const client = create();
    await settle();
    serve();
    await client.consent.set({ analytics: true });

    expect(urls()).toEqual([
      `GET ${API_RULE}`,
      `PUT ${API_CONSENT}`,
      `PUT ${API_CONSENT}`,
    ]);
    expect(
      calls()
        .filter((call) => call.method === 'PUT')
        .map((call) => call.headers['X-Visitor']),
    ).toEqual([TOKEN, TOKEN]);
    expect(sent()).not.toContain(HOSTED_TOKEN);
  });

  it('honors a refusal from another client while the automatic visitor lookup is pending', async () => {
    setPage({ cookies: { 'swell-visitor-test': TOKEN } });
    const lookup = later();
    serve({ known: lookup.response });
    create();
    await settle();
    const banner = create({ attribution: 'wait' });
    const choice = banner.consent.set({ analytics: false, marketing: false });
    lookup.resolve({
      ...consentAnswer({ analytics: true, marketing: true }),
      capture: true,
      found: true,
    });
    await choice;
    expect(urls()).toEqual([
      `GET ${API_RULE}`,
      `GET ${API_CONSENT}`,
      `PUT ${API_CONSENT}`,
    ]);
    expect(sent()).not.toContain(page.click);
  });

  it('keeps an in-flight refusal for the next partial choice after same-store init', async () => {
    setPage();
    const refusal = later();
    fetch.mockResponseOnce(refusal.response);
    const client = create({ attribution: 'wait' });
    const first = client.consent.set({ analytics: false, marketing: false });
    await settle();
    expect(calls()).toHaveLength(1);
    client.init('test', 'pk_test', {
      attribution: 'wait',
      getCookie: page.getCookie,
      setCookie: page.setCookie,
    });
    serve({ put: consentAnswer({ analytics: true, marketing: false }) });
    const next = client.consent.set({ analytics: true });
    refusal.resolve(
      consentAnswer({ marketing: false }, { saved: true, visitor: TOKEN }),
    );
    await Promise.all([first, next]);
    expect(calls()[1].headers['X-Visitor']).toBe(TOKEN);
    expect(calls().at(-1).body.landing.click_ids).toEqual(['ttclid']);
    expect(sent()).not.toContain(page.click);
  });

  it.each([false, true])(
    'returns the visit date only for the same document (camelCase %s)',
    async (useCamelCase) => {
      const date = '2026-12-01T10:00:00.123Z';
      setPage();
      const put = (body) => {
        if (body.landing)
          return consentAnswer({ analytics: true }, { visit_date: date });
        return consentAnswer({ analytics: true, marketing: body.marketing });
      };
      serve({ put });
      const client = create({ attribution: 'wait', useCamelCase });
      await client.consent.set({ marketing: false });
      await client.consent.set({ marketing: true });
      setPage();
      await create({ attribution: 'wait', useCamelCase }).consent.set({
        marketing: true,
      });
      const visits = calls().filter((call) => call.body?.landing);
      expect(visits.map((call) => call.body.landing.previous_visit)).toEqual([
        undefined,
        date,
        undefined,
      ]);
    },
  );

  it('discards a late rule after reinitialization in off mode', async () => {
    setPage();
    const ruleRequest = later();
    serve({ rule: ruleRequest.response });
    const client = create();
    await settle();
    client.init('test', 'pk_test', {
      attribution: 'off',
      getCookie: page.getCookie,
    });
    ruleRequest.resolve(rule('opt_out'));
    await settle();
    expect(page.storage.size).toBe(0);
    expect(urls()).toEqual([`GET ${API_RULE}`]);
  });

  it('rejects a queued choice if the client switches stores before dispatch', async () => {
    setPage();
    const client = create({ attribution: 'wait' });
    const pending = client.consent.set({ marketing: false });
    client.init('other', 'pk_other', {
      attribution: 'off',
      session: 'other-session',
    });
    await expect(pending).rejects.toThrow('reinitialized');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('checks a cached denial at the time of a later grant on the same document', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1e12);
    setPage();
    serve({ rule: OFF });
    const client = create();
    await settle();
    now.mockReturnValue(1e12 + 5 * 60 * 1000);
    serve();
    await client.consent.set({ marketing: true });
    expect(urls()).toEqual([
      `GET ${API_RULE}`,
      `PUT ${API_CONSENT}`,
      `PUT ${API_CONSENT}`,
    ]);
    expect(calls()[2].body.landing.url).toContain(page.click);
  });
});

it('keeps an in-flight consent response out of a reinitialized client', async () => {
  setPage({ landing: PAGE, cookies: { 'swell-visitor-test': TOKEN } });
  let finish;
  fetch.mockResponseOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const client = create({ session: 'initial' });
  const result = client.consent.set({ marketing: false });
  await settle();
  const nextCookie = jest.fn();
  client.init('other', 'pk_other', {
    session: 'initial',
    setCookie: nextCookie,
  });
  finish({
    body: JSON.stringify(consentAnswer({}, { saved: true, visitor: TOKEN })),
    headers: { 'X-Session': 'old-response' },
  });
  await result;
  expect(calls()[0]).toMatchObject({
    url: API_CONSENT,
    headers: { 'X-Visitor': TOKEN, 'X-Session': 'initial' },
  });
  expect(client.options.session).toBe('initial');
  expect(nextCookie).not.toHaveBeenCalled();
  expect(page.setCookie).not.toHaveBeenCalled();
});

it('respects removal of a persisted headless cookie between banner choices', async () => {
  setPage({ landing: PAGE });
  serve({ put: consentAnswer({}, { visitor: TOKEN }) });
  const client = create();
  await client.consent.set({ analytics: false });
  delete page.jar['swell-visitor-test'];
  await client.consent.set({ marketing: false });
  expect(calls()[1].headers).not.toHaveProperty('X-Visitor');
});

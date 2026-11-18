import card from './card';
import { getCookie, setCookie } from './cookie';
import cache from './cache';
import cart, { requireCartResult } from './cart';
import cartSummary from './cart-summary';
import account from './account';
import App from './app';
import products from './products';
import categories from './categories';
import attributes from './attributes';
import subscriptions from './subscriptions';
import invoices from './invoices';
import content from './content';
import settings from './settings';
import session from './session';
import locale from './locale';
import currency, { isCurrencyCode } from './currency';
import functions from './functions';
import consent from './consent';
import { readCouponLink } from './coupon-link';
import events from './events';
import { initVisits } from './visits';
import * as utils from './utils';

/**
 * @template {'snake' | 'camel'} C
 * @typedef {import('../types').InitOptions<C>} InitOptions<C>
 */

/**
 * @template {'snake' | 'camel'} C
 * @typedef {import('../types').SwellClient<C>} SwellClient<C>
 */

// The API answers 504 after 45 s: abort only a request that hangs past that
const DEFAULT_REQUEST_TIMEOUT = 60000;

function isRequestScopeHeader(name) {
  return (
    name.toLowerCase() !== 'swell-session-mode' &&
    /^(swell-|x-session$|cookie$|authorization$)/i.test(name)
  );
}

/**
 * Swell API client
 *
 * @template {'snake' | 'camel'} C
 * @param {string} [initStore] - Store name
 * @param {string} [initKey] - API key
 * @param {InitOptions<C>} [initOptions] - Options
 * @returns {SwellClient<C>} API client
 */
export default function createApi(
  initStore,
  initKey,
  initOptions = {},
  lifetime,
) {
  const signal = lifetime?.signal;
  let fixedSession = initOptions.session;
  const options = {
    store: null,
    key: null,
    url: null,
    useCamelCase: null,
    previewContent: null,
    providerStates: new Map(),
  };

  const api = {};
  const observation = cartSummary(options);
  const attribution = consent(api, options, lifetime ? request : undefined);
  let sessionWarned = false;
  let asyncCookieWarned = false;

  function checkLifetime(value) {
    signal?.throwIfAborted();
    return value;
  }

  // The provider owns hook scheduling, including reentrant cart reads.
  function observeHook(kind, hook) {
    if (!hook) return hook;
    return function (...args) {
      if (signal?.aborted) return Promise.reject(signal.reason);
      let result;
      const observed = observation.observeResult(kind, () => {
        signal?.throwIfAborted();
        const validate = kind === 'read' && observation.strictProviderReads;
        result = hook.apply(this, args);
        if (!validate) return result;
        return Promise.resolve(result).then((value) =>
          requireCartResult(value, { requireId: false }),
        );
      });
      // A subscriber may dispose the client while the observer publishes.
      const checked =
        signal && observed?.then
          ? Promise.resolve(observed).then(checkLifetime)
          : checkLifetime(observed);
      if (checked !== result && typeof result?.cancel === 'function')
        checked.cancel = result.cancel.bind(result);
      return checked;
    };
  }

  Object.assign(api, {
    version: '__VERSION__',
    options,
    request: lifetime ? storefrontRequest : request,

    /**
     * @param {string} store
     * @param {string} key
     * @param {InitOptions<C>} [opt]
     */
    init(store, key, opt = {}) {
      const url = opt.url
        ? utils.trimEnd(opt.url)
        : `https://${store}.swell.store`;
      const vaultUrl = opt.vaultUrl
        ? utils.trimEnd(opt.vaultUrl)
        : `https://vault.schema.io`;
      if (
        store !== options.store ||
        key !== options.key ||
        url !== options.url ||
        vaultUrl !== options.vaultUrl
      )
        options.providerStates.clear();
      Object.assign(options, { store, key, url, vaultUrl });
      const timeout = opt.timeout && parseInt(opt.timeout, 10);
      // The vault keeps its 20 s default
      options.timeout = timeout || 20000;
      options.requestTimeout = timeout || DEFAULT_REQUEST_TIMEOUT;
      options.useCamelCase = opt.useCamelCase || false;
      options.previewContent = opt.previewContent || false;
      options.session = opt.session;
      if (signal) options.signal = signal;
      options.locale = opt.locale;
      options.currency = opt.currency;
      options.api = api;
      options.getCookie = opt.getCookie || getCookie;
      const writeCookie = opt.setCookie || setCookie;
      options.setCookie = signal
        ? (...args) => {
            signal.throwIfAborted();
            const result = writeCookie(...args);
            if (typeof result?.then === 'function') {
              Promise.resolve(result).catch(() => {});
              const message = 'swell-js-5 requires synchronous cookie writes';
              if (!asyncCookieWarned) {
                asyncCookieWarned = true;
                console.warn(message);
              }
              throw new TypeError(message);
            }
            return result;
          }
        : writeCookie;
      options.getCart = observeHook('read', opt.getCart);
      options.updateCart = observeHook('write', opt.updateCart);
      options.headers = opt.headers || {};
      options.getCaptchaToken = opt.getCaptchaToken;
      options.onCaptchaProof = opt.onCaptchaProof;
      options.attribution = opt.attribution;

      observation.init(opt);
      attribution.init();
      readCouponLink(options);
      // Whether the shopper has items in a cart: the cart summary when it's
      // on, else the cart this page last read or changed (cart.get(),
      // cart.addItem()...)
      initVisits({ store, key, url, analytics: opt.analytics }, () => {
        const known = observation.active
          ? observation.getSummary()
          : api.cart?.state;
        return (known?.item_quantity ?? known?.itemQuantity ?? 0) > 0;
      });
    },

    // Backward compatibility
    auth(...args) {
      return this.init(...args);
    },

    get(url, query) {
      return api.request('get', url, query);
    },

    put(url, data) {
      return api.request('put', url, data);
    },

    post(url, data) {
      return api.request('post', url, data);
    },

    delete(url, data) {
      return api.request('delete', url, data);
    },

    cache: cache(options),

    card: card(options),

    cart: cart(api, options, observation),

    account: account(api, options),

    app: new App(api, options),

    products: products(api, options),

    categories: categories(api, options),

    attributes: attributes(api, options),

    subscriptions: subscriptions(api, options),

    invoices: invoices(api, options),

    content: content(api, options),

    settings: settings(api, options),

    locale: locale(api, options),

    currency: currency(api, options),

    session: session(api, options),

    functions: functions(api, options),

    consent: { set: attribution.set },

    events: events(api),

    utils,

    getCookie(name) {
      return (options.getCookie || getCookie)(name);
    },

    setCookie(name, value, cookieOptions) {
      const result = (options.setCookie || setCookie)(
        name,
        value,
        cookieOptions,
      );
      if (
        observation.active &&
        (name === 'swell-session' || name === 'swell-data')
      )
        observation.check();
      return result;
    },
  });

  // Ordinary calls may customize presentation and timing. Consent owns its
  // hosted endpoint; functions own their path within the configured origin.
  async function storefrontRequest(method, url, id, data, opt) {
    opt = { ...opt };
    for (const field of Object.keys(opt)) {
      if (field === 'visitor' && opt.visitor === null) continue;
      if (field === 'path' && /^\/functions\/[^/?#]+$/.test(opt.path)) continue;
      if (
        ![
          'locale',
          'currency',
          'timeout',
          'useCamelCase',
          'headers',
          'referrerPolicy',
        ].includes(field)
      )
        throw new TypeError(`Invalid fixed-client request option: ${field}`);
    }
    for (const name of Object.keys(opt?.headers || {})) {
      if (isRequestScopeHeader(name) || name.toLowerCase() === 'x-visitor')
        throw new TypeError(`Invalid fixed-client request header: ${name}`);
    }
    return checkLifetime(await request(method, url, id, data, opt));
  }

  async function request(method, url, id, data, opt) {
    signal?.throwIfAborted();
    observation.discardAbsenceProof();
    const verb = method.toLowerCase();
    const hasId = data !== undefined || typeof id === 'string';
    const route = utils.trimBoth(
      hasId ? [utils.trimEnd(url), utils.trimStart(id)].join('/') : url,
    );
    const body = hasId ? data : id;
    const requestUrl =
      opt?.fullUrl ||
      `${opt?.url ?? options.url}${opt?.base || ''}${opt?.path || '/api'}/${route}`;
    // Resolve the URL fetch will dispatch. App function names can be "cart".
    const prefix = new URL(options.url + '/api/', 'http://localhost').pathname;
    const pathname = new URL(requestUrl, 'http://localhost').pathname;
    const path = pathname.startsWith(prefix)
      ? utils.trimEnd(pathname.slice(prefix.length)).toLowerCase()
      : '';
    const identity =
      verb === 'post' &&
      ['account', 'account/logout', 'account/login'].includes(path);
    const cartRead = verb === 'get' && path === 'cart';
    const send = (cartHeaders, isolated, sessionAction) =>
      sendRequest(verb, requestUrl, body, opt, {
        cartRead,
        cartHeaders,
        isolated,
        sessionAction,
      });
    const cartWrite =
      (verb !== 'get' && (path === 'cart' || path.startsWith('cart/'))) ||
      (verb === 'get' && path === 'cart/shipment-rating');
    // Per-call routes and credentials belong to another transport. Never
    // adopt their replies or send a write under this client's observation.
    const isolated =
      opt &&
      (['url', 'key', 'session', 'getCookie', 'setCookie'].some(
        (field) => Object.hasOwn(opt, field) && opt[field] !== options[field],
      ) ||
        ['fullUrl', 'base', 'credentials'].some((field) => field in opt) ||
        (path && 'path' in opt) ||
        Object.keys(opt.headers || {}).some(isRequestScopeHeader));
    if (!observation.active) {
      if (isolated || (!cartWrite && !identity))
        return send(undefined, isolated);
      // A component may subscribe while this legacy mutation is in flight.
      // Keep its session ahead of ordinary replies without enabling guards.
      const finish = observation.trackSessionWrite();
      try {
        return await observation.observeResult('write', () =>
          send(undefined, false, 'write'),
        );
      } finally {
        finish();
      }
    }
    if (isolated) {
      if (cartWrite)
        throw new Error('Use a separate cart client for another request scope');
      return send(undefined, true);
    }
    if (identity) {
      const finish = observation.beginIdentity();
      try {
        return await send(undefined, false, 'transition');
      } finally {
        finish();
      }
    }
    if (verb === 'put' && path === 'session') {
      return api.cart.requestStateSync(() => send());
    }
    if (!cartRead && !cartWrite) {
      // GET/PUT account can reconcile login with the stored cart.
      return send(undefined, false, path === 'account' ? 'check' : undefined);
    }
    const kind = cartRead
      ? 'read'
      : path === 'cart/order'
        ? 'order'
        : path.startsWith('cart/recover/')
          ? 'recover'
          : 'write';
    return observation.observe(
      kind,
      (expected) => send(expected ? { 'Swell-Cart-If-Match': expected } : {}),
      () => request('get', '/cart'),
    );
  }

  async function sendRequest(
    reqMethod,
    reqUrl,
    body,
    opt,
    { cartRead, cartHeaders, isolated, sessionAction },
  ) {
    signal?.throwIfAborted();
    const observed = observation.active;
    const scope = observation.check();
    const source = observed
      ? observation.credential
      : sessionAction === 'write'
        ? observation.currentSession()
        : undefined;
    const allOptions = {
      ...options,
      ...opt,
      headers: {
        ...options.headers,
        ...(opt ? opt.headers : undefined),
      },
    };

    const session = allOptions.session || allOptions.getCookie('swell-session');
    const locale = allOptions.locale || allOptions.getCookie('swell-locale');
    const cookieCurrency = allOptions.getCookie('swell-currency');
    const currency =
      allOptions.currency ||
      (isCurrencyCode(cookieCurrency) ? cookieCurrency : undefined);
    const reqData = allOptions.useCamelCase ? utils.toSnake(body) : body;

    let reqBody;
    if (reqMethod === 'get') {
      let exQuery;
      [reqUrl, exQuery] = reqUrl.split('?');
      const fullQuery = [exQuery, utils.stringifyQuery(reqData)]
        .join('&')
        .replace(/^&/, '');
      reqUrl = `${reqUrl}${fullQuery ? `?${fullQuery}` : ''}`;
    } else {
      reqBody = JSON.stringify(reqData);
    }

    const reqHeaders = {
      ...(allOptions.headers || undefined),
      ...cartHeaders,
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: `Basic ${utils.base64Encode(String(allOptions.key))}`,
    };

    if (session) {
      reqHeaders['X-Session'] = session;
    }

    // The storefront's visitor, for attribution: the cookie is on the
    // storefront's domain and doesn't reach the store's API host. A call may
    // name its own (`visitor`), or none (`visitor: null`). Otherwise it is
    // read through the call's cookie adapter, as the session is
    const visitor =
      allOptions.visitor !== undefined
        ? allOptions.visitor
        : attribution.visitor(allOptions, reqUrl);
    if (visitor) {
      reqHeaders['X-Visitor'] = visitor;
    }

    if (locale) {
      reqHeaders['X-Locale'] = locale;
    }

    if (currency) {
      reqHeaders['X-Currency'] = currency;
    }

    // Covers the response body too: a body that stops arriving is aborted
    const timeout =
      (opt && opt.timeout && parseInt(opt.timeout, 10)) ||
      allOptions.requestTimeout ||
      DEFAULT_REQUEST_TIMEOUT;
    const abortController = new AbortController();
    const abort = () => abortController.abort();
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, timeout);

    let response;
    let result = null;
    try {
      try {
        response = await fetch(reqUrl, {
          method: reqMethod,
          headers: reqHeaders,
          body: reqBody,
          signal: abortController.signal,
          // Credentials and mode are only available in the browser
          ...(!utils.isServer()
            ? {
                credentials: allOptions.credentials || 'include',
                mode: 'cors',
                referrerPolicy: allOptions.referrerPolicy,
              }
            : undefined),
        });
      } catch (error) {
        signal?.throwIfAborted();
        throw abortController.signal.aborted
          ? utils.timeoutError(timeout)
          : error;
      }

      signal?.throwIfAborted();
      const responseSession = response.headers.get('X-Session');

      const legacy = !observed && !observation.active;
      const currentToken =
        options.session || options.getCookie('swell-session');
      const priority =
        sessionAction === 'write' ||
        sessionAction === 'transition' ||
        (sessionAction === 'check' && source) ||
        cartHeaders?.['Swell-Cart-If-Match'];
      // A settings read can answer before the first subscriber mounts. Its
      // empty session must not displace a pending or completed first add.
      const sameSource = legacy
        ? reqMethod !== 'get' ||
          priority ||
          allOptions.setCookie !== options.setCookie ||
          (!observation.busy && session === currentToken)
        : !isolated &&
          scope === observation.check() &&
          (observed || sessionAction === 'write' ? source : session || null) ===
            observation.credential &&
          (priority || !observation.busy) &&
          allOptions.getCookie === options.getCookie &&
          allOptions.setCookie === options.setCookie &&
          allOptions.key === options.key &&
          allOptions.url === options.url &&
          session === currentToken;
      if (
        sameSource &&
        (!observed || response.status !== 409) &&
        typeof responseSession === 'string' &&
        session !== responseSession
      ) {
        // The session from init() is sent instead of the cookie: follow it
        // unless the request sent another one or init() replaced it since
        if (options.session && options.session === session) {
          if (lifetime) fixedSession = responseSession;
          else options.session = responseSession;
        }

        if (observation.active) {
          observation.saveSession(
            responseSession,
            sessionAction === 'check' && !!source,
          );
        } else {
          allOptions.setCookie('swell-session', responseSession);
        }

        if (
          !sessionWarned &&
          (allOptions.setCookie === setCookie ||
            (lifetime && !initOptions.setCookie)) &&
          utils.isServer()
        ) {
          sessionWarned = true;
          console.warn(
            'swell-js: the session token from the API is not saved: the default setCookie does nothing outside a browser. Requests without the token start a new session and cart. Pass cookie handlers: swell.create(store, key, { getCookie, setCookie })',
          );
        }
      }

      // A failed full-cart read cannot confirm absence. Writes keep their
      // original return value; the observer drops an unusable reply.
      const requireCartBody = observed && cartRead && response.ok;
      try {
        result = await response.text();
      } catch (error) {
        if (requireCartBody && !abortController.signal.aborted) throw error;
      }
      if (typeof result === 'string') {
        try {
          result = JSON.parse(result);
        } catch {
          if (requireCartBody) throw new Error('Invalid cart response');
        }
      }
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }

    signal?.throwIfAborted();
    if (abortController.signal.aborted) {
      throw utils.timeoutError(timeout);
    }

    if (result && result.error) {
      const err = new Error(result.error.message || result.error);
      err.status = response.status;
      err.code = result.error.code;
      err.param = result.error.param;
      throw err;
    } else if (!response.ok) {
      const err = new Error(
        'A connection error occurred while making the request',
      );
      err.code = 'connection_error';
      err.status = response.status;
      throw err;
    }

    if (observed && cartRead) requireCartResult(result);
    return allOptions.useCamelCase ? utils.toCamel(result) : result;
  }

  if (initStore) {
    api.init(initStore, initKey, initOptions);
  }

  if (lifetime) {
    delete api.init;
    delete api.auth;
    Object.defineProperty(options, 'session', { get: () => fixedSession });
    Object.freeze(options);
    Object.defineProperty(api, 'options', {
      value: options,
      writable: false,
      configurable: false,
    });
    api.dispose = () => {
      if (signal.aborted) return;
      lifetime.abort(new Error('Storefront client disposed'));
      attribution.dispose();
      observation.dispose();
    };
  }
  return api;
}

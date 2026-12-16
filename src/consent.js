import browserState from './browser-state';
import { base64Encode, isServer } from './utils';

const PURPOSES = ['analytics', 'marketing', 'sale_of_data'];

// The click ids the gateway records, by the name each platform uses. A URL
// may carry them in any case.
const CLICK_IDS = [
  'ttclid',
  'fbclid',
  'gclid',
  'gbraid',
  'wbraid',
  'msclkid',
  'epik',
  'ScCid',
  'rdt_cid',
  'twclid',
  'li_fat_id',
];
const CLICK_ID_BY_LOWER = new Map(
  CLICK_IDS.map((name) => [name.toLowerCase(), name]),
);
// The UTM tags the gateway records, `utm_<field>` in any case
const UTM_PREFIX = 'utm_';
const UTM_FIELDS = ['source', 'medium', 'campaign', 'content', 'term'];
// The ad platforms' cookies the gateway records
const AD_COOKIES = [
  '_ttp',
  '_fbp',
  '_fbc',
  '_epik',
  '_scid',
  '_rdt_uuid',
  '_gcl_aw',
  '_gcl_gb',
  '_uetmsclkid',
];
// The gateway skips longer values: so does swell-js, it never sends them
const MAX_VALUE_LENGTH = 2048;

// The visitor's token: swell-js keeps the one the API gave it under the
// store's name, the gateway sets its own on the pages it serves
const VISITOR_COOKIE = 'swell-visitor';
const VISITOR_MAX_AGE = 90 * 24 * 60 * 60; // s

// The gateway's mark on a storefront page it serves: an entry of the page's
// Server-Timing, `on` when the store captures attribution, else `off`
const PAGE_MARK = 'swell-attribution';

const RULE_KEY_PREFIX = 'swell-attribution:';
const RULE_TTL = 5 * 60 * 1000;
// The longest a background read or landing takes of the client's timeout: a
// choice of the banner waits for them in the queue
const MAX_BACKGROUND_WAIT = 3000;
const MODES = new Set(['auto', 'wait', 'off']);
const ALL = { analytics: true, marketing: true };

// What a document knows of each storefront, by its configuration (the
// `cacheKey` of init). It lasts as long as the document.
const DOCUMENT_STATE = Symbol.for('swell-js.consent.document.v1');

/**
 * The state the clients of one storefront share in a document, so that their
 * consent calls keep one order, including answers another component restores.
 * A client initialized again with the same configuration finds it as it was.
 */
function newState() {
  return {
    // The consent calls, one after another: collection, then each choice
    queue: Promise.resolve(),
    // The number of choices made. A background step that started under an
    // earlier one gives up
    revision: 0,
    // The store's rule as sessionStorage keeps it, `{capture, rule, at}`:
    // undefined before it is read, null without one
    rule: undefined,
    // The AbortController of the background GET in progress, which a choice
    // aborts
    check: null,
    // The landing request in flight: `{analytics, marketing, done}`
    pending: null,
    // The receipt of the landing Swell answered:
    // `{token, analytics, marketing, visitDate}`
    sent: null,
    // Automatic collection has run
    collected: false,
    // True when the page's mark says the store captures nothing, false once
    // a choice is saved. Undefined before a marked page is read
    off: undefined,
    // The visitor's token for a cookie adapter that couldn't keep it, by
    // adapter: this document still sends it
    tokens: new WeakMap(),
  };
}

function documentState(key) {
  const stores = browserState(window.document, DOCUMENT_STATE, () => new Map());
  if (!stores.has(key)) {
    stores.set(key, newState());
  }
  return stores.get(key);
}

function enqueue(state, call) {
  const result = state.queue.then(call);
  state.queue = result.catch(() => undefined);
  return result;
}

/**
 * @returns {string} the first URL of this document: the shopper's landing
 */
function getLandingUrl() {
  let url = window.location.href;

  try {
    const [navigation] = window.performance.getEntriesByType('navigation');
    if (navigation?.name) {
      url = navigation.name;
    }
  } catch {
    // Navigation timing is not available
  }

  return url;
}

/**
 * The click ids and UTM tags of a landing URL, as the gateway reads them:
 * names in any case, the first value that is neither empty nor too long.
 *
 * @param {string} url
 * @returns {{
 *   page: URL,
 *   clickIds: Map<string, string>,
 *   utm: Map<string, string>,
 * } | null} null for a page that isn't an ad landing
 */
function readLanding(url) {
  let page;

  try {
    page = new URL(url);
  } catch {
    return null;
  }

  const clickIds = new Map();
  const utm = new Map();

  for (const [name, value] of page.searchParams) {
    if (!value || value.length > MAX_VALUE_LENGTH) {
      continue;
    }

    const lower = name.toLowerCase();
    const clickId = CLICK_ID_BY_LOWER.get(lower);
    const field = lower.startsWith(UTM_PREFIX)
      ? lower.slice(UTM_PREFIX.length)
      : null;

    if (clickId && !clickIds.has(clickId)) {
      clickIds.set(clickId, value);
    } else if (UTM_FIELDS.includes(field) && !utm.has(field)) {
      utm.set(field, value);
    }
  }

  return clickIds.size || utm.size ? { page, clickIds, utm } : null;
}

/**
 * @param {string} host the landing's host
 * @returns {string} the origin and path of the page the shopper came from,
 *   when it's another site's
 */
function getReferrer(host) {
  try {
    const url = new URL(window.document.referrer);

    if (['http:', 'https:'].includes(url.protocol) && url.host !== host) {
      return `${url.origin}${url.pathname}`;
    }
  } catch {
    // No referrer
  }

  return '';
}

/**
 * The landing as the permissions allow it, built before anything is
 * serialized: no other query parameter, no fragment and no referrer query
 * ever goes, whatever the shopper allowed.
 * - `analytics`: the landing's path and UTM tags, the origin and path of an
 *   external referrer, and the names of the click ids;
 * - `marketing`: the values of the click ids.
 *
 * @param {NonNullable<ReturnType<typeof readLanding>>} landing
 * @param {{analytics?: boolean, marketing?: boolean}} effective
 * @returns {{url: string, referrer: string, analytics?: boolean, click_ids?: string[], previous_visit?: string} | null}
 *   null when the permissions allow nothing of the landing
 */
function getLandingSummary(landing, { analytics, marketing }) {
  const clickIds = marketing ? [...landing.clickIds] : [];

  if (!analytics && !clickIds.length) {
    return null;
  }

  const { page } = landing;
  const query = new URLSearchParams();

  if (analytics) {
    for (const field of UTM_FIELDS) {
      if (landing.utm.has(field)) {
        query.append(`${UTM_PREFIX}${field}`, landing.utm.get(field));
      }
    }
  }

  for (const [name, value] of clickIds) {
    query.append(name, value);
  }

  const search = query.toString();
  const summary = {
    url: `${page.origin}${analytics ? page.pathname : '/'}${
      search ? `?${search}` : ''
    }`,
    referrer: analytics ? getReferrer(page.host) : '',
    ...(!analytics && { analytics: false }),
  };

  if (analytics && landing.clickIds.size) {
    summary.click_ids = [...landing.clickIds.keys()];
  }

  return summary;
}

/**
 * @param {unknown} result
 * @returns {boolean} whether a response is Swell's answer to a consent call
 */
function isConsentAnswer(result) {
  return (
    Boolean(result) &&
    typeof result === 'object' &&
    Boolean(result.effective) &&
    typeof result.effective.analytics === 'boolean' &&
    typeof result.effective.marketing === 'boolean'
  );
}

function readRule(value) {
  if (value?.capture === false) return { capture: false, rule: null };
  if (value?.capture === true && ['opt_in', 'opt_out'].includes(value.rule)) {
    return { capture: true, rule: value.rule };
  }
  return null;
}

/**
 * @param {unknown} value the `attribution` option of init()
 * @returns {'auto' | 'wait' | 'off'} `auto` by default. A value swell-js
 *   doesn't know turns attribution off: it sends the least.
 */
function getMode(value) {
  if (value === undefined || value === null) {
    return 'auto';
  }

  return MODES.has(value) ? value : 'off';
}

/**
 * @returns {'on' | 'off' | null} the gateway's mark on this page, null
 *   without one. A mark that doesn't tell of capture counts as `on`: the
 *   gateway answers the calls with the store's setting. Safari shows
 *   Server-Timing to scripts from 16.4, and some browsers only on HTTPS pages.
 */
function readPageMark() {
  try {
    const [navigation] = window.performance.getEntriesByType('navigation');
    const marks = [...(navigation?.serverTiming || [])].filter(
      (entry) => entry.name === PAGE_MARK,
    );

    // The gateway adds its entry after the app's
    return marks.length
      ? marks[marks.length - 1].description === 'off'
        ? 'off'
        : 'on'
      : null;
  } catch {
    return null;
  }
}

/**
 * Whether Swell serves this page, by its name: for a page without the
 * gateway's mark. It is the API's own origin, or the store's other host
 * beside it, `<store>--<storefront>` on the domain of `<store>`. A page of
 * any other host calls the API as another site does.
 *
 * @param {string} store
 * @param {string} apiUrl
 * @returns {boolean}
 */
function isStoreHost(store, apiUrl) {
  try {
    const page = window.location;
    const api = new URL(apiUrl, page.href);

    // Swell's API is at the root of its host. Under a path of the page's
    // origin it is the storefront's own proxy, which is no page of Swell's
    if (api.pathname.replace(/\/+$/, '')) {
      return false;
    }

    if (api.origin === page.origin) {
      return true;
    }

    const [name, ...domain] = api.hostname.split('.');
    const [pageName, ...pageDomain] = page.hostname.split('.');

    return (
      name === store &&
      pageName.startsWith(`${store}--`) &&
      pageDomain.join('.') === domain.join('.') &&
      api.protocol === page.protocol &&
      api.port === page.port
    );
  } catch {
    return false;
  }
}

/**
 * The visitor's token, read the same way in the browser and on the server:
 * the store's cookie, else the gateway's.
 *
 * @param {{cookie: string}} page
 * @param {{getCookie: (name: string) => string | undefined}} call the
 *   options of the call, whose adapter is called as their method
 * @returns {string | undefined}
 */
function readVisitorCookie(page, call) {
  return (
    call.getCookie(page.cookie) || call.getCookie(VISITOR_COOKIE) || undefined
  );
}

function methods(api, options, request = (...args) => api.request(...args)) {
  // The page of the last init()
  let current = null;

  // Whether the client is still the one this page was made for. Another
  // init() ends the page's background steps, even with the same configuration
  const isCurrent = (page) => current === page;
  // Whether the client still serves the storefront of this page: an init()
  // with the same configuration keeps the state, and the response of a call
  // already made still counts
  const servesStorefront = (page) => current?.state === page.state;

  function cachedRule(page) {
    if (page.state.rule === undefined) {
      try {
        page.state.rule = JSON.parse(
          window.sessionStorage.getItem(page.cacheKey),
        );
      } catch {
        page.state.rule = null;
      }
    }
    const saved = page.state.rule;
    const age = Date.now() - saved?.at;
    return age >= 0 && age < RULE_TTL ? readRule(saved) : null;
  }

  function keepRule(page, rule) {
    if (!isCurrent(page) || page.mode === 'off') return;
    const saved = { ...rule, at: Date.now() };
    page.state.rule = saved;
    try {
      window.sessionStorage.setItem(page.cacheKey, JSON.stringify(saved));
    } catch {
      // Storage is optional.
    }
  }

  /**
   * A GET of the store's API host that sends nothing of the page: no
   * cookies, no Referer, no session, and none of the storefront's headers.
   * The consent calls wait for it in their queue: it fails after a short
   * time, the body included, and at once when the banner has a choice to send.
   *
   * @param {object} page
   * @param {string} path
   * @param {string} [visitor] the X-Visitor token
   * @returns {Promise<object>}
   */
  async function getFromApi(page, path, visitor) {
    const headers = {
      Accept: 'application/json',
      Authorization: `Basic ${base64Encode(String(page.key))}`,
    };

    if (visitor) {
      headers['X-Visitor'] = visitor;
    }

    const controller = new AbortController();
    page.state.check = controller;
    const timer = setTimeout(
      () => controller.abort(),
      Math.min(MAX_BACKGROUND_WAIT, page.timeout),
    );
    let response;
    let result;

    try {
      response = await fetch(`${page.url}/api${path}`, {
        method: 'GET',
        headers,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
        mode: 'cors',
        signal: controller.signal,
      });
      result = JSON.parse(await response.text());
    } finally {
      clearTimeout(timer);
      if (page.state.check === controller) page.state.check = null;
    }

    if (!response.ok || !result || typeof result !== 'object' || result.error) {
      throw new Error(`Swell did not answer GET ${path}`);
    }

    return result;
  }

  async function getRule(page) {
    const cached = cachedRule(page);
    if (cached) return cached;
    const rule = readRule(await getFromApi(page, '/session/attribution'));
    if (rule) keepRule(page, rule);
    return rule;
  }

  function readToken(page, call = options) {
    return (
      readVisitorCookie(page, call) || page.state?.tokens.get(call.getCookie)
    );
  }

  // Compare the identity used for the request before accepting its response.
  function acceptVisitor(page, previous, visitor) {
    if (!page.headless) return true;
    if (!servesStorefront(page) || readToken(page) !== previous) return false;
    if (!visitor) return true;
    try {
      options.setCookie(page.cookie, visitor, {
        path: '/',
        'max-age': VISITOR_MAX_AGE,
        samesite: 'lax',
        ...(window.location.protocol === 'https:' ? { secure: true } : {}),
      });
    } catch {
      // A read-only adapter can still carry the visitor in this document.
    }
    const stored = options.getCookie(page.cookie);
    if (stored) {
      page.state.tokens.delete(options.getCookie);
      return stored === visitor;
    }
    page.state.tokens.set(options.getCookie, visitor);
    return true;
  }

  async function put(page, body, visitor, timeout = page.timeout) {
    const result = await request(
      'put',
      '/session/consent',
      page.headless ? { ...body, direct: true } : body,
      undefined,
      {
        ...(page.headless
          ? {}
          : { fullUrl: `${window.location.origin}/api/session/consent` }),
        visitor: visitor || null,
        credentials: page.headless ? 'omit' : 'include',
        referrerPolicy: 'strict-origin',
        timeout,
      },
    );

    if (
      !isConsentAnswer(result) ||
      (result.visitor != null && typeof result.visitor !== 'string')
    ) {
      const error = new Error('Swell did not answer the consent call');
      error.code = 'not_swell';
      throw error;
    }
    return result;
  }

  async function storedChoice(page, token) {
    const known = await getFromApi(page, '/session/consent', token);
    if (known.capture === false) keepRule(page, { capture: false, rule: null });
    return known.capture === true &&
      known.found === true &&
      isConsentAnswer(known)
      ? known
      : null;
  }

  function landingBody(page, effective, token) {
    const sent =
      !page.headless || page.state.sent?.token === token
        ? page.state.sent
        : null;
    if (
      sent &&
      (sent.analytics || !effective.analytics) &&
      (sent.marketing || !effective.marketing)
    ) {
      return;
    }
    const landing = getLandingSummary(page.landing, effective);
    if (!landing) return;
    if (
      sent?.analytics &&
      sent.visitDate &&
      effective.analytics &&
      effective.marketing
    ) {
      landing.previous_visit = sent.visitDate;
    }
    const body = { landing };
    if (page.headless && effective.marketing) {
      const cookies = {};
      for (const name of AD_COOKIES) {
        try {
          const value = options.getCookie(name);
          if (value && value.length <= MAX_VALUE_LENGTH) cookies[name] = value;
        } catch {
          // Other permitted signals can still be sent.
        }
      }
      if (Object.keys(cookies).length) body.cookies = cookies;
    }
    return body;
  }

  async function resumeLanding(page, revision, token, permissions) {
    await page.state.pending.done;
    if (!isCurrent(page) || page.state.revision !== revision) return;
    if (page.headless) {
      if (!token || readToken(page) !== token) return;
      const known = await storedChoice(page, token);
      permissions = {
        analytics: permissions.analytics && known?.analytics === true,
        marketing: permissions.marketing && known?.marketing === true,
      };
    }
    dispatchLanding(page, revision, token, permissions);
  }

  // Sends the landing the permissions allow, in the background: its response
  // gives the visitor and the receipt of what was sent.
  function dispatchLanding(page, revision, token, permissions) {
    const { state } = page;
    if (
      !isCurrent(page) ||
      state.revision !== revision ||
      !page.landing ||
      (page.headless && readToken(page) !== token)
    )
      return;
    const effective = {
      analytics: permissions?.analytics === true,
      marketing: permissions?.marketing === true,
    };
    if (!effective.analytics && !effective.marketing) return;
    if (state.pending) {
      // A later grant can add click values to the first analytics visit.
      // Recheck the grant once its receipt supplies the visit date.
      resumeLanding(page, revision, token, effective).catch(() => undefined);
      return;
    }
    const body = landingBody(page, effective, token);
    if (!body) return;
    const pending = {
      analytics: effective.analytics,
      marketing: effective.marketing,
    };
    state.pending = pending;
    pending.done = put(
      page,
      body,
      token,
      Math.min(MAX_BACKGROUND_WAIT, page.timeout),
    )
      .then((result) => {
        if (
          !servesStorefront(page) ||
          !acceptVisitor(page, token, result.visitor)
        )
          return;
        if (result.capture === false && state.revision === revision) {
          keepRule(page, { capture: false, rule: null });
        }
        state.sent = {
          token: result.visitor || token,
          analytics: pending.analytics && result.effective.analytics,
          marketing: pending.marketing && result.effective.marketing,
          visitDate: result.visit_date ?? result.visitDate,
        };
      })
      .catch(() => undefined)
      .finally(() => {
        state.pending = null;
      });
  }

  async function collect(page) {
    const { state } = page;
    const active = () => isCurrent(page) && state.revision === 0;
    if (!active() || state.collected || state.off) return;
    const rule = page.headless ? await getRule(page) : cachedRule(page);
    if (!active() || (page.headless ? !rule?.capture : rule?.capture === false))
      return;

    const token = readToken(page);
    let permissions = ALL;
    if (page.headless) {
      permissions = token
        ? (await storedChoice(page, token))?.effective
        : rule.rule === 'opt_out' && ALL;
    }
    dispatchLanding(page, 0, token, permissions);
    if (active()) state.collected = true;
    // A hosted first navigation can issue its identity in Set-Cookie.
    // Let the browser apply it before this document sends its first choice.
    if (!page.headless && !token) await state.pending?.done;
  }

  async function sendAnswer(page, data, revision, retry = true) {
    if (!isCurrent(page)) {
      throw new Error('Storefront was reinitialized before consent was sent');
    }
    const token = readToken(page);
    const { visitor, landing, ...result } = await put(page, data, token);
    if (result.saved === false && result.capture === false) {
      keepRule(page, { capture: false, rule: null });
      return result;
    }
    if (result.saved !== true || (page.headless && !token && !visitor)) {
      throw new Error('Swell did not confirm the saved consent');
    }
    const active = () => isCurrent(page) && revision === page.state.revision;
    if (!servesStorefront(page)) return result;
    if (!acceptVisitor(page, token, visitor)) {
      // Reapply a refusal to the active visitor. Replaying a grant could
      // override a later refusal in another tab, so let the banner retry it.
      if (retry && active() && Object.values(data).every((value) => !value)) {
        return sendAnswer(page, data, revision, false);
      }
      throw new Error('The active visitor changed. Retry the consent choice.');
    }
    // The store saves choices, whatever the page's mark said when it was built
    page.state.off = false;
    if (page.mode !== 'off' && cachedRule(page)?.capture === false) {
      // The store now saves choices. Automatic capture still needs its own GET.
      page.state.rule = null;
      try {
        window.sessionStorage.removeItem(page.cacheKey);
      } catch {
        // Storage is optional.
      }
    }

    for (const receipt of [page.state.sent, page.state.pending]) {
      if (!receipt) continue;
      if (!result.effective.analytics) receipt.analytics = false;
      if (!result.effective.marketing) receipt.marketing = false;
    }
    if (page.mode !== 'off' && landing) {
      // The write is confirmed even if the optional landing cannot be prepared.
      try {
        dispatchLanding(page, revision, visitor || token, landing);
      } catch {
        // The storefront may deny cookie access after saving the choice.
      }
    }
    return result;
  }

  return {
    dispose() {
      current = null;
    },

    set(consent) {
      if (isServer()) {
        return Promise.reject(new Error('consent.set() runs in the browser'));
      }
      const page = current;
      if (!page?.state) {
        return Promise.reject(
          new Error('Call swell.init() in the page before consent.set()'),
        );
      }
      const data = {};
      for (const purpose of PURPOSES) {
        const camel = purpose.replace(/_(\w)/g, (_m, c) => c.toUpperCase());
        const value = consent?.[purpose] ?? consent?.[camel];
        if (typeof value === 'boolean') data[purpose] = value;
      }
      if (!Object.keys(data).length) {
        return Promise.reject(
          new TypeError(
            'Consent requires a boolean choice for at least one purpose',
          ),
        );
      }
      const revision = ++page.state.revision;
      // The choice doesn't wait for a background read before it in the queue
      page.state.check?.abort();
      return enqueue(page.state, () => sendAnswer(page, data, revision));
    },

    visitor(call, requestUrl) {
      const page = current;
      if (
        !page ||
        page.mode === 'off' ||
        call.store !== page.store ||
        call.key !== page.key
      ) {
        return undefined;
      }
      try {
        const href =
          typeof window !== 'undefined' ? window.location?.href : undefined;
        const apiUrl = new URL(page.url, href);
        const target = new URL(requestUrl, href);
        if (
          target.origin !== apiUrl.origin ||
          (target.pathname !== apiUrl.pathname &&
            !target.pathname.startsWith(
              apiUrl.pathname.replace(/\/$/, '') + '/',
            ))
        ) {
          return undefined;
        }
        if (
          page.state?.off ||
          (page.headless && page.state && cachedRule(page)?.capture === false)
        ) {
          return undefined;
        }
        return page.headless &&
          !isServer() &&
          call.getCookie === options.getCookie
          ? readToken(page, call)
          : readVisitorCookie(page, call);
      } catch {
        return undefined;
      }
    },

    init() {
      const page = {
        store: options.store,
        cookie: `${VISITOR_COOKIE}-${options.store}`,
        mode: getMode(options.attribution),
        key: options.key,
        url: options.url,
        timeout: options.requestTimeout,
      };
      current = page;
      if (isServer()) return;
      try {
        // On a page Swell serves, consent goes to the page's own origin and
        // the gateway keeps the visitor's cookie. Any other page calls the
        // store's API as another site and keeps the cookie itself.
        const mark = readPageMark();
        page.headless = !mark && !isStoreHost(page.store, page.url);
        page.cacheKey =
          RULE_KEY_PREFIX +
          JSON.stringify([
            page.headless ? 'headless' : 'hosted',
            options.store,
            page.url,
            page.key,
          ]);
        page.state = documentState(page.cacheKey);
        if (page.mode === 'off') return;
        // The store captures nothing: no call and no visitor header, until a
        // choice of the banner is saved
        if (mark === 'off' && page.state.off === undefined) {
          page.state.off = true;
        }
        page.landing = readLanding(getLandingUrl());
        if (!page.landing || page.mode !== 'auto' || page.state.off) return;
        const run = () =>
          enqueue(page.state, () => collect(page)).catch(() => undefined);
        if (['loading', 'interactive'].includes(window.document.readyState)) {
          window.addEventListener('load', run, { once: true });
        } else {
          run();
        }
      } catch {
        // Attribution is optional for storefront requests.
      }
    },
  };
}

export default methods;

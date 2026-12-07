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

// The domain of the store's API host, `<store>.swell.store`, and of the
// storefronts Swell serves, `<store>--<storefront>.swell.store`
const SWELL_DOMAIN = '.swell.store';

// The visitor cookie. swell-js keeps a store's own, `swell-visitor-<store>`,
// on a headless storefront. `swell-visitor` is the gateway's cookie on the
// pages it serves, and the one swell-js 5.11 and 5.12 kept on headless
// storefronts for any store of the page.
const VISITOR_COOKIE = 'swell-visitor';
const VISITOR_MAX_AGE = 90 * 24 * 60 * 60; // s

// The store's rule, kept for the browser tab in `sessionStorage` under
// `swell-attribution:<API origin>:<public key>`: the key tells the store and
// its environment apart. Kept a short while, so that a change in the
// dashboard takes effect without a new deploy of the storefront.
const RULE_KEY_PREFIX = 'swell-attribution:';
const RULE_TTL = 5 * 60 * 1000; // ms

const MODES = new Set(['auto', 'wait', 'off']);
const ALL = { analytics: true, marketing: true };

// The landings whose automatic step has started, by any client of the page
const startedLandings = new Set();
// The permissions each landing was sent with, by any client of the page
const sentLandings = new Map();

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
 *   url: string,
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

  return clickIds.size || utm.size ? { url, page, clickIds, utm } : null;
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
 * @returns {{url: string, referrer: string, click_ids?: string[]} | null}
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
  };

  if (analytics && landing.clickIds.size) {
    summary.click_ids = [...landing.clickIds.keys()];
  }

  return summary;
}

/**
 * @param {string} key the landing's key
 * @param {{analytics?: boolean, marketing?: boolean}} effective
 * @returns {boolean} whether the landing went with these permissions, or
 *   with more
 */
function isLandingSent(key, { analytics, marketing }) {
  const sent = sentLandings.get(key);
  return (
    sent && (sent.analytics || !analytics) && (sent.marketing || !marketing)
  );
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
    typeof result.effective === 'object'
  );
}

/**
 * @param {unknown} value the gateway's answer, or what the tab kept of it
 * @returns {{capture: boolean, rule: 'opt_in' | 'opt_out' | null, route: 'origin' | 'direct'} | null}
 */
function readRule(value) {
  if (
    !value ||
    typeof value !== 'object' ||
    typeof value.capture !== 'boolean'
  ) {
    return null;
  }

  return {
    capture: value.capture,
    rule: ['opt_in', 'opt_out'].includes(value.rule) ? value.rule : null,
    route: value.route === 'origin' ? 'origin' : 'direct',
  };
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
 * Attribution: the shopper's consent and the ad landing.
 *
 * Where the calls go is decided before anything is sent:
 * - `own`, `proxy`: the API is on the page's origin, or on a host that isn't
 *   Swell's, the storefront's proxy. The calls go to the page's origin, and
 *   only from `consent.set()`.
 * - `origin`: a page Swell serves, on `*.swell.store`, or on a custom domain
 *   the store's rule names. The calls go to the page's origin with its
 *   cookies: Swell serves the page and sees them.
 * - `direct`: a headless storefront. The calls go to the store's API host,
 *   without cookies; swell-js sends the ad cookies the shopper allows and
 *   keeps the visitor cookie.
 * Until the store's rule answers, a page outside `*.swell.store` with the
 * API on it has no route yet.
 *
 * Nothing of an ad landing leaves the browser before the store's rule and
 * the shopper's known choice allow it.
 */
function methods(api, options) {
  // Calls run one after another. Consent tools fire several events for one
  // answer, and the first call may set the visitor cookie that the next one
  // has to send: in parallel, each would start a visitor of its own.
  let queue = Promise.resolve();
  // What the client knows of the page since its last init()
  let current = null;
  // The explicit answers on this page. One stops the automatic step: the
  // answer's own call sends the landing it allows.
  let answers = 0;

  function enqueue(call) {
    const result = queue.then(call);
    // A failed call doesn't hold back the next one
    queue = result.catch(() => undefined);
    return result;
  }

  /**
   * @param {string} name
   * @param {{getCookie: (name: string) => string | undefined}} [holder] the
   *   options with the cookie adapter, the client's by default. The adapter
   *   is called as their method, as `request()` always did: one may use `this`
   * @returns {string | undefined}
   */
  function readCookie(name, holder = options) {
    try {
      return holder.getCookie(name) || undefined;
    } catch {
      // The page's cookie adapter can't read here
      return undefined;
    }
  }

  /**
   * @param {{store: string}} page the page, or the options of an API call
   * @returns {string} the name of the store's visitor cookie
   */
  function getVisitorCookie(page) {
    return `${VISITOR_COOKIE}-${page.store}`;
  }

  /**
   * The cookie swell-js sends as X-Visitor on a headless storefront
   *
   * @param {object} page
   * @param {string} token
   */
  function writeVisitor(page, token) {
    try {
      options.setCookie(getVisitorCookie(page), token, {
        path: '/',
        'max-age': VISITOR_MAX_AGE,
        samesite: 'lax',
        ...(window.location.protocol === 'https:' ? { secure: true } : {}),
      });
    } catch {
      // The page's cookie adapter can't write here
    }
  }

  function getApiOrigin(page) {
    try {
      return new URL(page.url).origin;
    } catch {
      return null;
    }
  }

  function getLandingKey(page) {
    return `${page.url} ${page.key} ${page.landing.url}`;
  }

  /**
   * @param {object} page
   * @returns {'server' | 'own' | 'proxy' | 'origin' | 'direct' | null} null
   *   until the store's rule tells
   */
  function getRoute(page) {
    if (isServer()) {
      return 'server';
    }

    const apiOrigin = getApiOrigin(page);

    if (!apiOrigin || apiOrigin === window.location?.origin) {
      return 'own';
    }

    if (!new URL(apiOrigin).hostname.endsWith(SWELL_DOMAIN)) {
      return 'proxy';
    }

    try {
      const origin = new URL(window.location.href);
      const [label] = origin.hostname.split('.');
      if (
        origin.protocol === 'https:' &&
        !origin.port &&
        origin.hostname === `${label}${SWELL_DOMAIN}` &&
        label.split('--')[0] === page.store
      ) {
        return 'origin';
      }
    } catch {
      // Not a page URL
    }

    // Without the rule's answer, the calls go to the API host
    if (page.mode === 'off' || page.ruleFailed) {
      return 'direct';
    }

    return page.rule ? page.rule.route : null;
  }

  function getRuleKey(page) {
    return `${RULE_KEY_PREFIX}${getApiOrigin(page)}:${page.key}`;
  }

  function readKeptRule(page) {
    try {
      const kept = JSON.parse(
        window.sessionStorage.getItem(getRuleKey(page)) || 'null',
      );
      const age = Date.now() - kept?.at;
      return age >= 0 && age < RULE_TTL ? readRule(kept) : null;
    } catch {
      return null;
    }
  }

  /**
   * Keeps the store's answer for the page, and for the tab's next pages.
   * Off, swell-js keeps nothing.
   *
   * @param {object} page
   * @param {NonNullable<ReturnType<typeof readRule>>} rule
   */
  function keepRule(page, rule) {
    if (page.mode === 'off') {
      return;
    }

    page.rule = rule;

    // The client may have been initialized again for the same store since
    if (
      current !== page &&
      current?.mode !== 'off' &&
      current?.url === page.url &&
      current?.key === page.key
    ) {
      current.rule = rule;
    }

    try {
      window.sessionStorage.setItem(
        getRuleKey(page),
        JSON.stringify({ ...rule, at: Date.now() }),
      );
    } catch {
      // Storage is not available: the next page asks again
    }
  }

  /**
   * A GET of the store's API host that sends nothing of the page: no
   * cookies, no Referer, no session, and none of the storefront's headers.
   * It fails after the client's timeout, the body included: the consent
   * calls wait for it in their queue, and a later answer has to go.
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
    const timer = setTimeout(() => controller.abort(), options.requestTimeout);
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
    }

    if (!response.ok || !result || typeof result !== 'object' || result.error) {
      throw new Error(`Swell did not answer GET ${path}`);
    }

    return result;
  }

  /**
   * The store's rule, `GET /api/session/attribution`. A failure isn't kept:
   * this page sends no landing, the next one asks again.
   *
   * @param {object} page
   */
  async function loadRule(page) {
    try {
      const rule = readRule(await getFromApi(page, '/session/attribution'));

      if (!rule) {
        throw new Error('Swell gave no rule');
      }

      keepRule(page, rule);
    } catch {
      page.ruleFailed = true;
    }
  }

  /**
   * `PUT /api/session/consent`: on the store's API host without cookies on
   * the `direct` route, on the page's origin with its cookies on the others
   *
   * @param {object} page
   * @param {string} route
   * @param {object} body
   * @param {string} [directToken] the visitor whose permissions the call uses
   * @returns {Promise<object>} Swell's answer, including any newly issued token
   */
  async function putConsent(page, route, body, directToken) {
    const direct = route === 'direct';
    // The store's own token on a headless storefront, never another store's
    const visitor = direct ? directToken : readCookie(VISITOR_COOKIE);

    const result = await api.request(
      'put',
      '/session/consent',
      direct ? { ...body, direct: true } : body,
      undefined,
      {
        ...(direct
          ? { url: page.url }
          : { fullUrl: `${window.location.origin}/api/session/consent` }),
        // The store the call was made for, if init() changed it since
        key: page.key,
        credentials: direct ? 'omit' : 'include',
        // Not `no-referrer`: a same-origin PUT would have `Origin: null`,
        // which the gateway refuses
        referrerPolicy: 'strict-origin',
        visitor: visitor || null,
      },
    );

    if (!isConsentAnswer(result)) {
      const err = new Error('Swell did not answer the consent call');
      err.code = 'not_swell';
      throw err;
    }

    const token = result.visitor;

    // Swell gives the token once it has written the record. A cookie that
    // can't be set doesn't fail the call
    if (direct && token && typeof token === 'string') {
      page.token = token;
      writeVisitor(page, token);
    }

    if (
      result.capture === false &&
      !page.ruleFailed &&
      (direct || route === 'origin')
    ) {
      keepRule(page, { capture: false, rule: null, route });
    }

    return result;
  }

  /**
   * Sends the landing as the permissions allow it, once for each level of
   * them. The ad cookies are read here, only on the `direct` route and with
   * `marketing`: on the others they travel with the call.
   *
   * @param {object} page
   * @param {string} route
   * @param {{analytics?: boolean, marketing?: boolean}} effective
   * @param {string} [token] the visitor whose permissions allow the landing
   */
  async function sendLanding(page, route, effective, token) {
    const key = getLandingKey(page);
    const landing = getLandingSummary(page.landing, effective);

    if (!landing || isLandingSent(key, effective)) {
      return;
    }

    const body = { landing };

    if (route === 'direct' && effective.marketing) {
      const cookies = {};

      for (const name of AD_COOKIES) {
        const value = readCookie(name);
        if (value && value.length <= MAX_VALUE_LENGTH) {
          cookies[name] = value;
        }
      }

      if (Object.keys(cookies).length) {
        body.cookies = cookies;
      }
    }

    const answer = await putConsent(page, route, body, token);
    sentLandings.set(key, {
      analytics: Boolean(effective.analytics && answer.effective.analytics),
      marketing: Boolean(effective.marketing && answer.effective.marketing),
    });
  }

  /**
   * @returns {boolean} whether the automatic step stops before its next
   *   call: an explicit answer on the page, or the client is now for another
   *   store or mode
   */
  function isStopped(page) {
    return (
      answers > 0 ||
      current?.mode !== 'auto' ||
      current.url !== page.url ||
      current.key !== page.key
    );
  }

  /**
   * Resolve a direct visitor before using their choice or updating it.
   * A scoped token can go straight on a choice PUT: the gateway merges that
   * choice with its record. A legacy token must first belong to this store.
   * @param {object} page
   * @param {boolean} forAnswer
   */
  async function getDirectVisitor(page, forAnswer) {
    let token;
    let legacy;

    try {
      token = options.getCookie(getVisitorCookie(page)) || page.token;
      if (
        forAnswer &&
        (token || page.mode === 'off' || page.rule?.capture === false)
      ) {
        return { token };
      }
      if (!token) legacy = options.getCookie(VISITOR_COOKIE);
    } catch {
      return { token: page.token, unknown: !page.token };
    }

    if (!token && !legacy) {
      return { effective: page.rule?.rule === 'opt_out' ? ALL : null };
    }
    if (!page.rule?.capture || (legacy && legacy === page.missingLegacy)) {
      return { token, unknown: Boolean(legacy) };
    }

    let known;
    try {
      known = await getFromApi(page, '/session/consent', token || legacy);
    } catch {
      // The record may hold a refusal. A later explicit answer can retry.
      return { token, unknown: Boolean(legacy) };
    }

    if (known.capture === false) {
      keepRule(page, { capture: false, rule: null, route: 'direct' });
    }
    if (
      known.capture !== true ||
      known.found !== true ||
      !isConsentAnswer(known)
    ) {
      if (legacy && known.found === false) page.missingLegacy = legacy;
      return { token, unknown: Boolean(legacy) };
    }

    if (legacy) {
      page.token = legacy;
      writeVisitor(page, legacy);
    }
    return { token: token || legacy, effective: known.effective };
  }

  /**
   * The automatic step of `auto` on an ad landing, after the page's load,
   * when the ad pixels have set their cookies. Once for each landing.
   *
   * @param {object} page
   */
  async function collect(page) {
    // Another init() replaced this one: its own step runs instead
    if (page !== current) {
      return;
    }

    const key = getLandingKey(page);

    if (startedLandings.has(key) || isStopped(page)) {
      return;
    }

    startedLandings.add(key);

    if (getRoute(page) === null) {
      await loadRule(page);
    }

    const route = getRoute(page);

    // Swell serves the page and applies the rule itself
    if (route === 'origin') {
      if (page.rule?.capture !== false && !isStopped(page)) {
        await sendLanding(page, route, ALL);
      }
      return;
    }

    if (route !== 'direct' || !page.rule?.capture) {
      return;
    }

    if (isStopped(page)) return;
    const { token, effective } = await getDirectVisitor(page, false);

    if (effective && !isStopped(page)) {
      await sendLanding(page, route, effective, token);
    }
  }

  /**
   * An explicit answer: the choice alone, then the landing the answer
   * allows, in a call of its own
   *
   * @param {object} page
   * @param {object} data
   * @param {number | null} answer the answer's number on the page, null for
   *   a call without a choice: no landing follows it
   */
  async function sendAnswer(page, data, answer) {
    // A banner can change the hosted visitor's choice on an untagged page.
    if (getRoute(page) === null) {
      await loadRule(page);
    }

    const route = getRoute(page) || 'direct';
    // A choice the store couldn't find may have been a refusal: what this
    // answer leaves out is denied rather than left to the region's rule, so
    // ad data goes only for the purposes the shopper allowed now
    let visitor = {};
    if (route === 'direct') {
      visitor =
        answer === null
          ? { token: readCookie(getVisitorCookie(page)) || page.token }
          : await getDirectVisitor(page, true);
    }
    const choice = visitor.unknown
      ? {
          ...Object.fromEntries(PURPOSES.map((purpose) => [purpose, false])),
          ...data,
        }
      : data;
    const { visitor: issued, ...result } = await putConsent(
      page,
      route,
      choice,
      visitor.token,
    );
    if (page.landing && answer !== null) {
      // Revoking a purpose removes its stored data on the gateway. A later
      // grant on this document can send that part of the landing again.
      const sent = sentLandings.get(getLandingKey(page));
      if (sent) {
        if (!result.effective.analytics) sent.analytics = false;
        if (!result.effective.marketing) sent.marketing = false;
      }
    }

    if (
      page.mode !== 'off' &&
      page.landing &&
      // The store's rule decides, also when the reply leaves `capture` out,
      // as the gateway does for some callers
      !page.ruleFailed &&
      page.rule?.capture !== false &&
      result.capture !== false &&
      // A later answer sends its own landing
      answer === answers
    ) {
      try {
        await sendLanding(
          page,
          route,
          result.effective,
          issued || visitor.token,
        );
      } catch {
        // Swell has the choice: the landing is extra
      }
    }

    return result;
  }

  return {
    /**
     * Records the shopper's consent for attribution, from the storefront's
     * consent banner. Purposes left out stay as they are. Sends the choice
     * alone, then, on an ad landing, the landing the answer allows. A call
     * with no purpose as a boolean is sent too, but no landing follows it.
     *
     * @param {{analytics?: boolean, marketing?: boolean, sale_of_data?: boolean}} consent
     */
    set(consent = {}) {
      if (isServer()) {
        return Promise.reject(new Error('consent.set() runs in the browser'));
      }

      if (!current) {
        return Promise.reject(new Error('Call swell.init() first'));
      }

      const data = {};

      for (const purpose of PURPOSES) {
        // camelCase clients pass saleOfData
        const camel = purpose.replace(/_(\w)/g, (_m, c) => c.toUpperCase());
        const value = consent[purpose] ?? consent[camel];

        if (typeof value === 'boolean') {
          data[purpose] = value;
        }
      }

      const page = current;
      // Only a choice of a purpose is an answer: it stops the automatic
      // step, ends `wait` and may send the landing. A call without one still
      // goes, alone, but the gateway would read it as no answer, and under
      // opt_out allow everything
      let answer = null;

      if (Object.keys(data).length) {
        answers += 1;
        answer = answers;
      }

      return enqueue(() => sendAnswer(page, data, answer));
    },

    /**
     * The X-Visitor token of an ordinary API call:
     * - off, none;
     * - on a page Swell serves or with the API on the page's origin or a
     *   proxy, the gateway's `swell-visitor`;
     * - on a headless storefront, the store's own token, unless the tab knows
     *   that the store records nothing;
     * - on a server, the store's token, else `swell-visitor`.
     *
     * The cookies are read through the call's own adapter, for its store: a
     * server may pass one for each of its requests.
     *
     * @param {{getCookie: (name: string) => string | undefined, store: string}} [call]
     *   the options of the API call, the client's by default
     * @returns {string | undefined}
     */
    visitor(call = options) {
      const page = current;
      const read = (name) => readCookie(name, call);

      if (!page || page.mode === 'off') {
        return undefined;
      }

      let route;

      try {
        route = getRoute(page);
      } catch {
        // Attribution never breaks the storefront's calls
        return undefined;
      }

      if (route === 'server') {
        return read(getVisitorCookie(call)) || read(VISITOR_COOKIE);
      }

      if (route === 'own' || route === 'proxy' || route === 'origin') {
        return read(VISITOR_COOKIE);
      }

      return page.rule?.capture === false
        ? undefined
        : read(getVisitorCookie(call));
    },

    /**
     * On init, with `attribution: 'auto'` (the default): on an ad landing (a
     * click id or a UTM tag in the URL), records it as the store's rule and
     * the shopper's known choice allow, after the page's load. Swell records
     * a landing it serves itself: this covers a headless storefront, and a
     * page Swell served from its cache. `wait` sends nothing before
     * `consent.set()`, `off` nothing but the choices of `consent.set()`.
     */
    init() {
      const page = {
        url: options.url,
        key: options.key,
        store: options.store,
        mode: getMode(options.attribution),
        landing: null,
        rule: null,
        ruleFailed: false,
        // A confirmed visitor for this document when the cookie cannot be saved
        token: null,
      };
      current = page;

      try {
        if (isServer()) {
          return;
        }

        page.landing = readLanding(getLandingUrl());
        const route = getRoute(page);

        if (page.mode !== 'off' && (route === null || route === 'origin')) {
          page.rule = readKeptRule(page);
        }

        if (
          page.mode !== 'auto' ||
          !page.landing ||
          !['origin', 'direct', null].includes(getRoute(page))
        ) {
          return;
        }

        const run = () => {
          enqueue(() => collect(page)).catch(() => undefined);
        };

        const { readyState } = window.document;
        if (readyState === 'loading' || readyState === 'interactive') {
          window.addEventListener('load', run, { once: true });
        } else {
          run();
        }
      } catch {
        // Attribution never breaks the storefront
      }
    },
  };
}

export default methods;

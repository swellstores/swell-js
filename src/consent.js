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

const VISITOR_COOKIE = 'swell-visitor';
const VISITOR_MAX_AGE = 90 * 24 * 60 * 60; // s

const RULE_KEY_PREFIX = 'swell-attribution:';
const RULE_TTL = 5 * 60 * 1000;
const MODES = new Set(['auto', 'wait', 'off']);
const ALL = { analytics: true, marketing: true };

// Clients rendering the same storefront in one document share the order of
// consent writes, including answers restored by another component.
const documents = new WeakMap();

function documentState(key) {
  let stores = documents.get(window.document);
  if (!stores) {
    stores = new Map();
    documents.set(window.document, stores);
  }

  if (!stores.has(key)) {
    stores.set(key, { queue: Promise.resolve(), revision: 0 });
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
 * @returns {{url: string, referrer: string, click_ids?: string[], previous_visit?: string} | null}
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

function visitorCookie(hosting, store) {
  return hosting === 'hosted' ? VISITOR_COOKIE : `${VISITOR_COOKIE}-${store}`;
}

function methods(api, options) {
  let current = null;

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
    if (page !== current || page.mode === 'off') return;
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
    const timer = setTimeout(() => controller.abort(), page.timeout);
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

  async function getRule(page) {
    const cached = cachedRule(page);
    if (cached) return cached;
    const rule = readRule(await getFromApi(page, '/session/attribution'));
    if (rule) keepRule(page, rule);
    return rule;
  }

  function readToken(page) {
    return options.getCookie(page.cookie) || page.state.token;
  }

  async function put(page, body, visitor) {
    const result = await api.request(
      'put',
      '/session/consent',
      page.headless ? { ...body, direct: true } : body,
      undefined,
      {
        ...(page.headless
          ? {}
          : { fullUrl: `${window.location.origin}/api/session/consent` }),
        setCookie(name, value, attributes) {
          if (current === page) options.setCookie(name, value, attributes);
        },
        visitor: visitor || null,
        credentials: page.headless ? 'omit' : 'include',
        referrerPolicy: 'strict-origin',
      },
    );

    if (!isConsentAnswer(result)) {
      const error = new Error('Swell did not answer the consent call');
      error.code = 'not_swell';
      throw error;
    }
    // A repeat init for this document and storefront shares the visitor and
    // its write queue. The next partial choice needs the token just issued.
    if (current?.state !== page.state) return result;

    if (page.headless && typeof result.visitor === 'string' && result.visitor) {
      try {
        options.setCookie(page.cookie, result.visitor, {
          path: '/',
          'max-age': VISITOR_MAX_AGE,
          samesite: 'lax',
          ...(window.location.protocol === 'https:' ? { secure: true } : {}),
        });
        page.state.token =
          options.getCookie(page.cookie) === result.visitor
            ? undefined
            : result.visitor;
      } catch {
        page.state.token = result.visitor;
      }
    }
    if (result.capture === false) {
      keepRule(page, { capture: false, rule: null });
    }
    return result;
  }

  async function sendLanding(page, effective, token) {
    const sent = page.state.sent;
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
    const result = await put(page, body, token);
    if (current?.state === page.state) {
      page.state.sent = {
        analytics: Boolean(effective.analytics && result.effective.analytics),
        marketing: Boolean(effective.marketing && result.effective.marketing),
        visitDate: result.visit_date ?? result.visitDate,
      };
    }
  }

  async function collect(page) {
    const { state } = page;
    const active = () => current === page && state.revision === 0;
    if (!active() || state.collected) return;
    if (!page.headless) {
      if (cachedRule(page)?.capture !== false) {
        await sendLanding(page, ALL, readToken(page));
      }
    } else {
      const rule = await getRule(page);
      if (!active() || !rule?.capture) return;
      const token = readToken(page);
      let effective = rule.rule === 'opt_out' ? ALL : null;
      if (token) {
        const known = await getFromApi(page, '/session/consent', token);
        if (!active()) return;
        if (known.capture === false) {
          keepRule(page, { capture: false, rule: null });
        }
        if (
          known.capture !== true ||
          known.found !== true ||
          !isConsentAnswer(known)
        ) {
          return;
        }
        effective = known.effective;
      }
      if (effective) await sendLanding(page, effective, token);
    }
    if (active()) state.collected = true;
  }

  async function sendAnswer(page, data, revision) {
    if (current !== page) {
      throw new Error('Storefront was reinitialized before consent was sent');
    }
    const token = readToken(page);
    const { visitor, ...result } = await put(page, data, token);
    const active = () => page === current && revision === page.state.revision;
    if (current?.state !== page.state) return result;

    const { effective } = result;
    if (page.state.sent) {
      if (!effective.analytics) page.state.sent.analytics = false;
      if (!effective.marketing) page.state.sent.marketing = false;
    }
    if (
      !active() ||
      !page.landing ||
      page.mode === 'off' ||
      result.capture === false ||
      (!effective.analytics && !effective.marketing)
    ) {
      return result;
    }

    try {
      const rule = page.headless ? await getRule(page) : cachedRule(page);
      if (
        active() &&
        (page.headless ? rule?.capture : rule?.capture !== false)
      ) {
        await sendLanding(page, effective, visitor || token);
      }
    } catch {
      // The choice is already recorded. A failed check suppresses the landing.
    }
    return result;
  }

  return {
    set(consent = {}) {
      if (isServer()) {
        return Promise.reject(new Error('consent.set() runs in the browser'));
      }
      const page = current;
      if (!page?.state) {
        return Promise.reject(
          new Error(
            'Set storefrontHosting in swell.init() before calling consent.set()',
          ),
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
          page.headless &&
          page.state &&
          cachedRule(page)?.capture === false
        ) {
          return undefined;
        }
        return call.getCookie(page.cookie) || undefined;
      } catch {
        return undefined;
      }
    },

    init() {
      const hosting = options.storefrontHosting;
      current = null;
      if (hosting !== 'hosted' && hosting !== 'headless') return;
      const page = {
        store: options.store,
        headless: hosting === 'headless',
        cookie: visitorCookie(hosting, options.store),
        mode: getMode(options.attribution),
        key: options.key,
        url: options.url,
        timeout: options.requestTimeout,
      };
      current = page;
      if (isServer()) return;
      try {
        page.cacheKey =
          RULE_KEY_PREFIX +
          JSON.stringify([hosting, options.store, page.url, page.key]);
        page.state = documentState(page.cacheKey);
        if (page.mode === 'off') return;
        page.landing = readLanding(getLandingUrl());
        if (!page.landing || page.mode !== 'auto') return;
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

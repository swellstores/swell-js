import { base64Encode, isServer } from './utils';

/**
 * Visit counts: the browser reports each page view to the store's API,
 * `POST /api/visits`, so the store's dashboard can show its visits and a
 * conversion rate. One report when the page is first shown (after its load),
 * and one for each change of address a single-page app makes
 * (`history.pushState`, back and forward). The report holds the page's address, the page it came from and
 * whether the shopper has a cart; Swell keeps daily totals only and stores
 * nothing that names the shopper, so it needs no consent. Nothing is sent on
 * the server, in a frame, on a page Wave serves (it reports its own views) or
 * with `analytics: false`.
 *
 * One page reports once, whatever the number of clients: the last `init()`
 * names the store.
 */

const WAVE_PAGE = 'script[data-site-key]';
const state = { options: null, cart: null, last: null, watching: false };

function send(url, referrer) {
  const { options } = state;
  if (!options) return;
  let cart = false;
  try {
    cart = Boolean(state.cart?.());
  } catch {
    // no cart known
  }
  fetch(`${options.url}/api/visits`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${base64Encode(String(options.key))}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ url, referrer, cart }),
    credentials: 'omit',
  }).catch(() => undefined);
}

// Once the page is shown: never for a prerendered page no one opened
function whenShown(run) {
  const doc = window.document;
  if (!doc.prerendering && doc.visibilityState === 'visible') return run();
  const shown = () => {
    if (doc.prerendering || doc.visibilityState !== 'visible') return;
    doc.removeEventListener('visibilitychange', shown);
    doc.removeEventListener('prerenderingchange', shown);
    run();
  };
  doc.addEventListener('visibilitychange', shown);
  doc.addEventListener('prerenderingchange', shown);
}

// After the page's load, once the cart summary of the page's cart is known
function afterLoad(run) {
  if (['loading', 'interactive'].includes(window.document.readyState)) {
    window.addEventListener('load', () => setTimeout(run), { once: true });
  } else {
    setTimeout(run);
  }
}

// A single-page app's change of address, once its own code ran
function watch() {
  if (state.watching) return;
  state.watching = true;
  let from = window.location.href;
  const changed = () =>
    setTimeout(() => {
      const path = window.location.pathname;
      const referrer = from;
      from = window.location.href;
      if (!state.options || path === state.last) return;
      state.last = path;
      send(from, referrer);
    });
  const { history } = window;
  const pushState = history.pushState;
  history.pushState = function (...args) {
    const result = pushState.apply(this, args);
    changed();
    return result;
  };
  window.addEventListener('popstate', changed);
}

/**
 * @param {{ store: string, key: string, url: string, analytics?: boolean }} options
 * @param {() => boolean} hasCart whether the shopper has items in a cart
 */
export function initVisits(options, hasCart) {
  if (isServer()) return;
  try {
    if (options.analytics === false) {
      state.options = null;
      return;
    }
    if (window.top !== window.self || window.document.querySelector(WAVE_PAGE))
      return;
    const first = !state.options;
    state.options = {
      store: options.store,
      key: options.key,
      url: options.url,
    };
    state.cart = hasCart;
    if (first && state.last === null) {
      state.last = window.location.pathname;
      const { href } = window.location;
      const { referrer } = window.document;
      whenShown(() => afterLoad(() => send(href, referrer)));
    }
    watch();
  } catch {
    // Visit counts are optional
  }
}

export function resetVisitsForTests() {
  Object.assign(state, {
    options: null,
    cart: null,
    last: null,
    watching: false,
  });
}

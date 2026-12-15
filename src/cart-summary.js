import { getCookie } from './cookie';

// One listener per browser window. Only active subscribers retain a client.
// A client without subscribers checks the revision on its next access.
const pages = new WeakMap();
const SIGNAL = 'swell:cart-change:';

function pageChanges() {
  if (typeof window === 'undefined' || !window.addEventListener) return;
  if (pages.has(window)) return pages.get(window);
  const page = { revision: 0, stores: new Map(), listeners: new Set() };
  function change(key, source) {
    if (key) page.stores.set(key, (page.stores.get(key) || 0) + 1);
    else page.revision++;
    for (const listener of page.listeners) {
      if (listener !== source) listener();
    }
  }
  page.change = change;
  window.addEventListener('pagehide', () => change());
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) change();
  });
  window.addEventListener('storage', ({ key }) => {
    if (!key || key.startsWith(SIGNAL)) change(key);
  });
  pages.set(window, page);
  return page;
}

function project(cart) {
  if (cart === null) return null;
  const quantity = cart?.item_quantity ?? cart?.itemQuantity;
  if (
    typeof cart?.id !== 'string' ||
    !cart.id.trim() ||
    !Number.isSafeInteger(quantity) ||
    quantity < 0
  )
    return undefined;
  return Object.freeze({ id: cart.id, item_quantity: quantity });
}

function changed() {
  return Object.assign(
    new Error(
      'The cart session changed. Read the current cart before retrying.',
    ),
    {
      code: 'cart_session_changed',
    },
  );
}

export default function cartSummary(options) {
  const listeners = new Set();
  let active = false;
  let clientVersion = 0;
  let generation = 0;
  let sequence = 0;
  let snapshot;
  let expectedCart;
  let credential;
  let page;
  let key;
  let revision;
  let pendingSeed;
  let needsRead = false;
  let identityChanges = 0;

  function publish(next) {
    expectedCart = next === null ? 'none' : next?.id;
    if (
      snapshot === next ||
      (snapshot &&
        next &&
        snapshot.id === next.id &&
        snapshot.item_quantity === next.item_quantity)
    )
      return;
    snapshot = next;
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        /* A view cannot change the outcome of an API write. */
      }
    }
  }

  function currentSession() {
    try {
      if (options.getCookie === getCookie && typeof window !== 'undefined') {
        const names = (window.document?.cookie || '')
          .split(';')
          .map((part) => part.split('=')[0].trim());
        if (
          ['swell-session', 'swell-data'].some(
            (name) => names.indexOf(name) !== names.lastIndexOf(name),
          )
        )
          return undefined;
      }
      const session = options.getCookie('swell-session');
      let data = options.getCookie('swell-data');
      if (typeof data === 'string') data = JSON.parse(data);
      if (data != null && (typeof data !== 'object' || Array.isArray(data)))
        return undefined;
      const headers = options.headers || {};
      if (
        Object.keys(headers).some((name) =>
          ['x-session', 'swell-data', 'cookie'].includes(name.toLowerCase()),
        )
      )
        return undefined;
      const tokens = [options.session, session, data?.['swell-session']].filter(
        (value) => value != null,
      );
      if (tokens.some((value) => typeof value !== 'string' || !value))
        return undefined;
      if (new Set(tokens).size > 1) return undefined;
      if (
        tokens.length &&
        !options.session &&
        !session &&
        typeof window !== 'undefined' &&
        window.location &&
        new URL(options.url).origin !== window.location.origin
      )
        return undefined;
      return tokens[0] || null;
    } catch {
      return undefined;
    }
  }

  function pageRevision() {
    return page ? page.revision + (page.stores.get(key) || 0) : 0;
  }

  function invalidate(requireRead = false) {
    generation++;
    needsRead = requireRead;
    publish(undefined);
  }

  function check() {
    if (!active) return generation;
    const token = currentSession();
    const version = pageRevision();
    if (credential !== token || revision !== version) {
      credential = token;
      revision = version;
      invalidate(true);
    }
    return generation;
  }

  function signal() {
    if (!page) return;
    revision = pageRevision() + 1;
    page.change(key, check);
    try {
      window.localStorage.setItem(
        key,
        JSON.stringify([Date.now(), Math.random()]),
      );
    } catch {
      /* Storage can be disabled. */
    }
  }

  async function seed(initial, scope) {
    const cart = project(initial?.cart);
    if (cart === undefined) return;
    const location = typeof window !== 'undefined' && window.location;
    if (
      !location ||
      !options.headers ||
      credential === undefined ||
      (options.url !== initial.apiUrl && options.url !== location.origin) ||
      options.getCart ||
      options.updateCart
    )
      return;
    if (
      !Number.isFinite(initial.issuedAt) ||
      !Number.isFinite(initial.expiresAt) ||
      window.performance?.getEntriesByType?.('navigation')[0]?.type ===
        'back_forward'
    )
      return;
    try {
      const [lastChange] = JSON.parse(window.localStorage.getItem(key)) || [];
      if (
        lastChange >=
        Math.max(initial.issuedAt, window.performance?.timeOrigin || 0)
      )
        return;
    } catch {
      /* No persistent storage on this page. */
    }
    if (!globalThis.crypto?.subtle) {
      // Local HTTP previews can still make a conditional write. The gateway
      // checks the id against its own session before touching that cart.
      expectedCart = cart?.id || 'none';
      needsRead = false;
      return;
    }
    const front = new Headers(options.headers).get('Swell-Storefront-Id');
    const stamp = sequence;
    const value = JSON.stringify([
      initial.nonce,
      options.store,
      options.key,
      front,
      initial.apiUrl,
      location.host.toLowerCase(),
      credential,
      cart,
    ]);
    const bytes = await globalThis.crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(value),
    );
    const binding = btoa(String.fromCharCode(...new Uint8Array(bytes)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    if (scope !== check() || stamp !== sequence || initial.binding !== binding)
      return;
    // On another origin an unreadable cookie cannot establish which shopper the
    // API sees. A full read will resolve it on interaction.
    if (!credential && cart && new URL(options.url).origin !== location.origin)
      return;
    needsRead = false;
    if (Date.now() > initial.expiresAt + 5000) {
      expectedCart = cart?.id || 'none';
      return;
    }
    publish(cart);
  }

  function init(opt) {
    page?.listeners.delete(check);
    active = Object.hasOwn(opt, 'initialCart') || listeners.size > 0;
    identityChanges = 0;
    page = active ? pageChanges() : undefined;
    key = SIGNAL + JSON.stringify([options.store, options.key, options.url]);
    revision = pageRevision();
    credential = active ? currentSession() : undefined;
    invalidate(false);
    if (page && listeners.size) page.listeners.add(check);
    pendingSeed = undefined;
    if (active && clientVersion === 0 && opt.initialCart) {
      needsRead = true;
      pendingSeed = seed(opt.initialCart, generation).catch(() => {});
    }
    clientVersion++;
  }

  function startObserving() {
    if (!active && options.getCookie) init({ initialCart: undefined });
  }

  function subscribe(listener) {
    startObserving();
    listeners.add(listener);
    page?.listeners?.add(check);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) page?.listeners?.delete(check);
    };
  }

  async function observe(kind, work) {
    if (!active) return work();
    const scope = check();
    if (pendingSeed) await pendingSeed;
    const write = kind !== 'read';
    if (
      scope !== check() ||
      identityChanges ||
      credential === undefined ||
      (write && needsRead)
    )
      throw changed();
    const stamp = ++sequence;
    const expected = expectedCart || '*';
    if (kind === 'recover') publish(undefined);
    try {
      const result = await work(write ? expected : undefined);
      if (scope === check() && stamp === sequence) {
        if (result?.errors || result?.error) {
          if (write) {
            needsRead = true;
            publish(undefined);
          }
        } else if (kind === 'order') {
          publish(undefined);
        } else {
          const next = project(result);
          if (next !== undefined && (next !== null || !write)) {
            needsRead = false;
            publish(next);
          } else if (write || (result?.id && result.id !== snapshot?.id)) {
            needsRead = true;
            publish(undefined);
          }
        }
      }
      // Overlapping raw requests can complete in either order. An earlier
      // write may have landed after the last observation.
      if (write && scope === generation && stamp !== sequence) {
        needsRead = true;
        publish(undefined);
      }
      return result;
    } catch (error) {
      if (scope === check() && stamp === sequence && write) {
        needsRead = true;
        publish(undefined);
      }
      throw error;
    } finally {
      if (write && scope === generation) signal();
    }
  }

  return {
    init,
    check,
    observe,
    subscribe,
    get active() {
      return active;
    },
    getSummary() {
      startObserving();
      check();
      return snapshot;
    },
    assertScope(scope) {
      if (scope !== check()) throw changed();
    },
    acceptSession(fromCart) {
      credential = currentSession();
      if (!fromCart || credential === undefined) invalidate(true);
    },
    // Account changes may overlap cart requests or each other.
    beginIdentity() {
      if (!active) return;
      identityChanges++;
      invalidate(true);
      const client = clientVersion;
      return () => {
        if (active && clientVersion === client && identityChanges) {
          identityChanges--;
          invalidate(true);
          signal();
        }
      };
    },
  };
}

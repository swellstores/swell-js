import { getCookie } from './cookie';
import browserState from './browser-state';

// One listener per browser window. Only active subscribers retain a client.
// A client without subscribers checks the revision on its next access.
const PAGE = Symbol.for('swell-js.cart.page.v1');
const WRITES = Symbol.for('swell-js.cart.writes.v1');
const SIGNAL = 'swell:cart-change:';

function pageChanges() {
  if (typeof window === 'undefined' || !window.addEventListener) return;
  return browserState(window, PAGE, createPage);
}

function createPage() {
  const page = {
    revision: 0,
    stores: new Map(),
    listeners: new Set(),
  };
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
  return page;
}

export function isCartQuantity(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function project(cart) {
  if (cart === null) return null;
  const quantity = cart?.item_quantity ?? cart?.itemQuantity;
  if (
    typeof cart?.id !== 'string' ||
    !cart.id.trim() ||
    (cart.items !== undefined && !Array.isArray(cart.items)) ||
    !isCartQuantity(quantity)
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
  let disposed = false;
  let strictProviderReads = false;
  let clientVersion = 0;
  let generation = 0;
  let shopperGeneration = 0;
  let sequence = 0;
  let snapshot;
  let expectedCart;
  let credential;
  let page;
  let key;
  let revision;
  let pendingSeed;
  let isCartAbsent;
  // 'required' needs an explicit full read after a scope change. 'on-action'
  // allows the next user action to reconcile a refusal before it writes.
  let readBeforeWrite;
  let identityChanges = 0;
  let writes = 0;
  let pendingExternalWrites = 0;
  let externalSequence = 0;
  const localWrites = new Map();

  function writeCounts() {
    if (typeof window === 'undefined') return localWrites;
    return browserState(window, WRITES, () => new Map());
  }

  function trackSessionWrite() {
    const counts = writeCounts();
    const scopeKey = key;
    counts.set(scopeKey, (counts.get(scopeKey) || 0) + 1);
    return () => {
      const remaining = counts.get(scopeKey) - 1;
      if (remaining) counts.set(scopeKey, remaining);
      else counts.delete(scopeKey);
    };
  }

  function publish(next, expected = next === null ? 'none' : next?.id) {
    expectedCart = expected;
    publishSnapshot(next);
  }

  function publishSnapshot(next) {
    if (pendingExternalWrites || writes > 1) next = undefined;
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

  function invalidate(requireRead = false, keepPendingWrites = false) {
    isCartAbsent = undefined;
    generation++;
    // A peer revision retires replies, but our writes can still land in this cart.
    if (!keepPendingWrites) {
      shopperGeneration = generation;
      writes = 0;
      pendingExternalWrites = 0;
    }
    readBeforeWrite = requireRead ? 'required' : undefined;
    publish(undefined);
  }

  function check() {
    if (!active) return generation;
    const token = currentSession();
    const version = pageRevision();
    if (credential !== token || revision !== version) {
      const sameToken = credential === token;
      const previousCart = expectedCart;
      const mustRefresh = readBeforeWrite === 'on-action';
      const canRefresh =
        token !== undefined &&
        !identityChanges &&
        readBeforeWrite !== 'required';
      credential = token;
      revision = version;
      invalidate(true, sameToken);
      if (canRefresh) {
        expectedCart = previousCart;
        readBeforeWrite =
          sameToken && previousCart && !mustRefresh ? undefined : 'on-action';
      }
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
      !Number.isFinite(initial.expiresAt)
    )
      return;
    let stale =
      window.performance?.getEntriesByType?.('navigation')[0]?.type ===
      'back_forward';
    try {
      const [lastChange] = JSON.parse(window.localStorage.getItem(key)) || [];
      if (
        lastChange >=
        Math.max(initial.issuedAt, window.performance?.timeOrigin || 0)
      )
        stale = true;
    } catch {
      /* No persistent storage on this page. */
    }
    if (!globalThis.crypto?.subtle) {
      // Local HTTP previews can still make a conditional write. The gateway
      // checks the id against its own session before touching that cart.
      expectedCart = cart?.id || 'none';
      readBeforeWrite = undefined;
      return;
    }
    const front = new Headers(options.headers).get('Swell-Storefront-Id');
    const stamp = sequence;
    const isBoundTo = async (session) => {
      const value = JSON.stringify([
        initial.nonce,
        options.store,
        options.key,
        front,
        initial.apiUrl,
        location.host.toLowerCase(),
        session,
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
      return initial.binding === binding;
    };
    const matches = await isBoundTo(credential);
    // A late reply to the previous page can issue the first session after this
    // page was requested without one. The gateway refuses the write if that
    // session already has a cart.
    const isLateSession =
      !matches && cart === null && credential && (await isBoundTo(null));
    if (scope !== check() || stamp !== sequence || (!matches && !isLateSession))
      return;
    // On another origin an unreadable cookie cannot establish which shopper the
    // API sees. A full read will resolve it on interaction.
    if (!credential && cart && new URL(options.url).origin !== location.origin)
      return;
    readBeforeWrite = undefined;
    if (isLateSession || stale || Date.now() > initial.expiresAt + 5000) {
      expectedCart = cart?.id || 'none';
      return;
    }
    publish(cart);
  }

  function init(opt, enableOnly = false) {
    page?.listeners.delete(check);
    const requestProof =
      typeof window === 'undefined' && typeof opt.isCartAbsent === 'function';
    if (!enableOnly)
      strictProviderReads = requestProof || Object.hasOwn(opt, 'initialCart');
    active =
      requestProof || Object.hasOwn(opt, 'initialCart') || listeners.size > 0;
    identityChanges = 0;
    page = active ? pageChanges() : undefined;
    key = SIGNAL + JSON.stringify([options.store, options.key, options.url]);
    revision = pageRevision();
    credential = active ? currentSession() : undefined;
    if (!enableOnly) invalidate(false);
    if (
      requestProof &&
      clientVersion === 0 &&
      credential === null &&
      !options.getCart &&
      !options.updateCart
    )
      isCartAbsent = opt.isCartAbsent;
    if (page && listeners.size) page.listeners.add(check);
    pendingSeed = undefined;
    if (active && clientVersion === 0 && opt.initialCart) {
      readBeforeWrite = 'required';
      pendingSeed = seed(opt.initialCart, generation).catch(() => {});
    }
    if (!enableOnly) clientVersion++;
  }

  function startObserving() {
    if (!disposed && !active && options.getCookie)
      init({ initialCart: undefined }, true);
  }

  function subscribe(listener) {
    options.signal?.throwIfAborted();
    startObserving();
    listeners.add(listener);
    page?.listeners?.add(check);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) page?.listeners?.delete(check);
    };
  }

  function uncertain(canRefresh, expected) {
    sequence++;
    readBeforeWrite = canRefresh ? 'on-action' : 'required';
    publish(undefined, expected);
  }

  // Hooks and already-started legacy operations own their scheduling and
  // errors. A subscription can observe their result without gating dispatch.
  function observeResult(kind, work) {
    const write = kind === 'write';
    const scope = check();
    if (!write && (!active || writes || pendingExternalWrites)) return work();
    const observed = active && credential !== undefined && !identityChanges;
    const overlap = writes > 0 || pendingExternalWrites > 0;
    const nativeStamp = sequence;
    const stamp = ++externalSequence;
    if (write) {
      pendingExternalWrites++;
      if (overlap && active) publishSnapshot(undefined);
    }

    function finish(cart, failed) {
      const currentScope = scope === check();
      if (scope < shopperGeneration) {
        if (write && disposed) signal();
        return;
      }
      const current =
        currentScope &&
        observed &&
        !overlap &&
        stamp === externalSequence &&
        nativeStamp === sequence;
      if (write) {
        pendingExternalWrites--;
        externalSequence++;
      }
      if (!active) return;
      let next;
      if (current && !failed) {
        try {
          failed = !!(cart?.error || cart?.errors);
          if (!failed) next = project(cart);
        } catch {
          // A custom cart can expose computed properties that throw.
          failed = true;
        }
      }
      if (current && !failed) {
        // After an explicit provider read, the next native action can reconcile
        // against its own cart. Keep the provider's id out of that condition.
        if (!write && cart !== undefined && readBeforeWrite === 'required')
          readBeforeWrite = 'on-action';
        publishSnapshot(write && next === null ? undefined : next);
      } else if (write) {
        // A late subscription or overlapping write needs a fresh observation.
        // A provider reply cannot establish the native transport's cart id.
        publishSnapshot(undefined);
      }
      if (write) signal();
    }

    let result;
    try {
      result = work();
    } catch (error) {
      finish(undefined, true);
      throw error;
    }
    if (typeof result?.then === 'function') {
      // Observe the original request, including cancellable Promise subclasses.
      // Assimilate a bare thenable once in case subscribing starts its work.
      const promise =
        result instanceof Promise || result[Symbol.toStringTag] === 'Promise'
          ? result
          : Promise.resolve(result);
      promise.then(
        (cart) => finish(cart, false),
        () => finish(undefined, true),
      );
      return promise;
    }
    finish(result, false);
    return result;
  }

  async function observe(kind, work, readCurrent) {
    if (!active) return work();
    const scope = check();
    if (pendingSeed) await pendingSeed;
    const write = kind !== 'read';
    if (
      write &&
      readBeforeWrite === 'on-action' &&
      readCurrent &&
      scope === check()
    ) {
      const previousCart = expectedCart;
      await readCurrent();
      // A new token can still belong to the same cart. If the read found
      // another one, publish it and let the shopper choose the next action.
      if (previousCart && expectedCart !== previousCart) throw changed();
    }
    if (
      scope !== check() ||
      identityChanges ||
      credential === undefined ||
      (write && readBeforeWrite)
    )
      throw changed();
    // A raw read during a mutation can still return its full response to
    // its caller. Only the mutation can confirm the resulting count.
    if (!write && (writes || (pendingExternalWrites && !readBeforeWrite)))
      return work();
    const externalStamp = externalSequence;
    const stamp = ++sequence;
    const expected = expectedCart || '*';
    // A refused first add can create a cart. An existing id remains useful
    // when the next user action reconciles an ordinary validation error.
    const existingCart = expectedCart === 'none' ? undefined : expectedCart;
    const finish = write && trackSessionWrite();
    if (write) writes++;
    if (kind === 'recover') publish(undefined);
    try {
      const result = await work(write ? expected : undefined);
      if (scope === check() && stamp === sequence) {
        if (result?.errors || result?.error) {
          if (write) uncertain(true, existingCart);
        } else if (kind === 'order') {
          publish(undefined);
        } else {
          const next = project(result);
          if (next !== undefined && (next !== null || !write)) {
            readBeforeWrite = undefined;
            // The native reply still establishes its own next write condition.
            // A provider operation in between can supersede its displayed count.
            if (externalStamp === externalSequence) publish(next);
            else
              publish(
                write ? undefined : snapshot,
                next === null ? 'none' : next.id,
              );
          } else if (write || (result?.id && result.id !== snapshot?.id)) {
            uncertain(false);
          }
        }
      }
      // Overlapping raw requests can complete in either order. An earlier
      // write may have landed after the last observation.
      else if (write && scope === generation && stamp !== sequence) {
        uncertain(false);
      }
      return result;
    } catch (error) {
      if (scope === check() && write) {
        const refused =
          error.status >= 400 &&
          error.status < 500 &&
          ![408, 409].includes(error.status);
        const staleCart =
          error.status === 409 && error.code === 'cart_session_changed';
        uncertain(
          stamp === sequence && (refused || staleCart),
          refused ? existingCart : undefined,
        );
      }
      throw error;
    } finally {
      if (finish) finish();
      if (write && scope >= shopperGeneration) {
        writes--;
        if (scope !== generation) {
          // A peer changed this cart while the native write was in flight.
          externalSequence++;
          publishSnapshot(undefined);
        }
        signal();
      } else if (write && disposed) signal();
    }
  }

  return {
    init,
    check,
    dispose() {
      disposed = true;
      active = false;
      clientVersion++;
      page?.listeners.delete(check);
      // A dispatched mutation may still land. Peers can reread between
      // disposal and settlement, so invalidate them at both boundaries.
      const notifyPeers = writes || pendingExternalWrites || identityChanges;
      invalidate();
      listeners.clear();
      if (notifyPeers) signal();
    },
    currentSession,
    trackSessionWrite,
    // A provider request can issue a session even if its body or reply is lost.
    // Only the untouched, request-local transport may use the original proof.
    discardAbsenceProof() {
      isCartAbsent = undefined;
    },
    readProvenAbsent() {
      if (!isCartAbsent) return false;
      try {
        if (isCartAbsent() !== true) return false;
      } catch {
        return false;
      }
      readBeforeWrite = undefined;
      publish(null);
      return true;
    },
    observe,
    observeResult,
    get strictProviderReads() {
      return strictProviderReads;
    },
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
    get credential() {
      return credential;
    },
    get busy() {
      return identityChanges > 0 || writes > 0 || writeCounts().has(key);
    },
    saveSession(token, changesIdentity) {
      // Keep using the cookie that carried this session, including legacy
      // packed adapters. Read it again to retain unrelated preference updates.
      try {
        const direct = options.getCookie('swell-session');
        const raw = options.getCookie('swell-data');
        const packed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (credential && packed?.['swell-session'] === credential) {
          const next = { ...packed, 'swell-session': token };
          options.setCookie(
            'swell-data',
            typeof raw === 'string' ? JSON.stringify(next) : next,
          );
          if (direct) options.setCookie('swell-session', token);
        } else {
          options.setCookie('swell-session', token);
        }
      } catch {
        // The API already answered. A cookie adapter cannot undo the write.
      }
      credential = currentSession();
      if (credential !== token || changesIdentity) invalidate(true);
      if (changesIdentity) signal();
    },
    // Account changes may overlap cart requests or each other.
    beginIdentity() {
      if (!active) return;
      identityChanges++;
      const finish = trackSessionWrite();
      invalidate(true);
      const client = clientVersion;
      return () => {
        finish();
        if (active && clientVersion === client && identityChanges) {
          identityChanges--;
          invalidate(true);
          if (!identityChanges && credential !== undefined)
            readBeforeWrite = 'on-action';
          signal();
        } else if (disposed) signal();
      };
    },
  };
}

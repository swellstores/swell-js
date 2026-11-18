import { isServer } from './utils';

/**
 * A link with a coupon code, https://shop.example/?coupon=CODE, puts the code
 * in the shopper's cart, as on the storefronts Swell serves. The links in a
 * store's marketing emails and texts have it.
 *
 * The code waits in the browser until a cart read or change answers with
 * something in the cart, then goes in once, as if the shopper typed it. A cart
 * with another code keeps that one, and a code that's refused is dropped. The
 * cart's own request never fails for it.
 */

const PARAM = 'coupon';
const MAX_AGE = 7 * 24 * 60 * 60 * 1000;
// Longer than codes get
const CODE = /^[a-z0-9 _-]{1,64}$/i;

const storageKey = (options) => `swell-coupon-${options.store}`;

// The address read last: init() again on the same page isn't a new link
let read = null;

function save(options, waiting) {
  try {
    const key = storageKey(options);
    if (waiting) window.localStorage.setItem(key, JSON.stringify(waiting));
    else window.localStorage.removeItem(key);
  } catch {
    // Storage is off: the link goes without its code
  }
}

function getWaiting(options) {
  if (isServer()) return null;
  try {
    const waiting = JSON.parse(
      window.localStorage.getItem(storageKey(options)),
    );
    return waiting && Date.now() - waiting.at < MAX_AGE ? waiting : null;
  } catch {
    return null;
  }
}

/** Keeps the code of the page's address, if it has one. */
export function readCouponLink(options) {
  if (isServer()) return;
  const href = window.location?.href;
  if (!href || href === read) return;
  read = href;
  const code = new URL(href).searchParams.get(PARAM)?.trim();
  if (code && CODE.test(code)) save(options, { code, at: Date.now() });
}

/**
 * Puts the waiting code in a cart the API just answered with.
 *
 * @param {object} options the client's
 * @param {object} cart the answer
 * @param {(code: string) => Promise<object>} apply
 * @returns {Promise<object>} the cart, with the code when it went in
 */
export async function addLinkCoupon(options, cart, apply) {
  const waiting = getWaiting(options);
  if (!waiting || !cart?.id || cart.errors) return cart;
  if (!((cart.item_quantity ?? cart.itemQuantity) > 0)) return cart;
  if (cart.coupon_code || cart.couponCode) {
    save(options, null);
    return cart;
  }
  const hasAccount = Boolean(cart.account_id || cart.accountId);
  // Refused before without a customer, and it would be again
  if (waiting.guest && !hasAccount) return cart;
  try {
    const result = await apply(waiting.code);
    save(options, null);
    return result?.id && !result.errors ? result : cart;
  } catch (err) {
    if (err.code === 'invalid_coupon_code') {
      // It may be for some customers only: once more when the cart has one
      save(options, hasAccount ? null : { ...waiting, guest: true });
    }
    return cart;
  }
}

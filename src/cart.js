import { cloneDeep } from './utils';
import { cleanProductOptions } from './products';
import { isCartQuantity } from './cart-summary';
import { addLinkCoupon } from './coupon-link';

export function requireCartResult(cart, { requireId = true } = {}) {
  if (cart === null) return null;
  if (
    typeof cart !== 'object' ||
    Array.isArray(cart) ||
    ((requireId || cart.id !== undefined) &&
      (typeof cart.id !== 'string' || !cart.id.trim())) ||
    (cart.items !== undefined && !Array.isArray(cart.items)) ||
    (cart.item_quantity !== undefined && !isCartQuantity(cart.item_quantity)) ||
    (cart.itemQuantity !== undefined && !isCartQuantity(cart.itemQuantity)) ||
    cart.error ||
    cart.errors
  )
    throw new Error('Invalid cart response');
  return cart;
}

function methods(api, options, observation) {
  // isCart: the answer is the cart, not the order it became
  function changeState(cart, request, isCart = true) {
    return cart.requestStateSync(async (scope) => {
      let result = await request(scope);
      if (isCart) {
        result = await addLinkCoupon(options, result, (code) =>
          api.request('put', '/cart/coupon', { code }),
        );
      }
      options.signal?.throwIfAborted();
      if (
        !result?.errors &&
        (scope === undefined || scope === observation.check())
      )
        cart.state = result;
      return result;
    });
  }

  function takeReadQuery(cart) {
    if (!cart.cacheClear) return;
    cart.cacheClear = false;
    return { $cache: false };
  }

  function readNative(query) {
    if (!query && observation?.readProvenAbsent()) return null;
    return api.request('get', '/cart', query);
  }

  function updateData(cart, data) {
    return data.items?.map
      ? { ...data, items: data.items.map(cart.getItemData) }
      : data;
  }

  return {
    getSummary: () => observation?.getSummary(),
    subscribe: (listener) => observation.subscribe(listener),
    state: null,
    order: null,
    settings: null,
    requested: false,
    pendingRequests: [],
    cacheClear: false,

    requestStateChange(method, url, id, data) {
      return changeState(
        this,
        () => api.request(method, url, id, data),
        url !== '/cart/order',
      );
    },

    nextRequest() {
      if (this.pendingRequests.length <= 0) {
        this.requested = false;
        return;
      }

      const { handler, resolve, reject } = this.pendingRequests.shift();

      return Promise.resolve()
        .then(handler)
        .then(resolve, reject)
        .finally(() => {
          this.nextRequest();
        });
    },

    async requestStateSync(handler) {
      const scope = observation?.active ? observation.check() : undefined;
      const run = () => {
        if (scope !== undefined) observation.assertScope(scope);
        return handler(scope);
      };
      if (this.requested) {
        return new Promise((resolve, reject) => {
          this.pendingRequests.push({ handler: run, resolve, reject });
        });
      }

      this.requested = true;

      try {
        const result = await run();

        return result;
      } finally {
        this.nextRequest();
      }
    },

    get() {
      if (options.getCart) return options.getCart();
      const query = takeReadQuery(this);
      return changeState(this, () => readNative(query));
    },

    clearCache() {
      this.cacheClear = true;
    },

    getItemData(item, data = {}) {
      let result = cloneDeep(item);
      if (typeof item === 'string') {
        result = {
          ...(data || {}),
          product_id: item,
        };
      }
      if (result && result.options) {
        result.options = cleanProductOptions(result.options);
      }
      return result;
    },

    addItem(item, data) {
      return this.requestStateChange(
        'post',
        '/cart/items',
        this.getItemData(item, data),
      );
    },

    updateItem(id, item) {
      return this.requestStateChange(
        'put',
        `/cart/items/${id}`,
        this.getItemData(item),
      );
    },

    setItems(input) {
      let items = input;
      if (items && items.map) {
        items = items.map(this.getItemData);
      }
      return this.requestStateChange('put', '/cart/items', items);
    },

    removeItem(id) {
      return this.requestStateChange('delete', `/cart/items/${id}`);
    },

    recover(checkoutId) {
      return this.requestStateChange('put', `/cart/recover/${checkoutId}`);
    },

    update(input) {
      if (options.updateCart) return options.updateCart(input);
      return this.requestStateChange('put', '/cart', updateData(this, input));
    },

    // Checkout needs the current guest/account before setting billing data.
    // The native read and its dependent write occupy one queue position.
    async updateAfterRead(prepare) {
      if (options.getCart || options.updateCart) {
        const scope = options.signal ? observation.check() : undefined;
        const current = await this.get();
        if (scope !== undefined) observation.assertScope(scope);
        return this.update(prepare(current));
      }
      const query = takeReadQuery(this);
      return changeState(this, async (scope) => {
        const current = await readNative(query);
        if (scope !== undefined) observation.assertScope(scope);
        return api.request('put', '/cart', updateData(this, prepare(current)));
      });
    },

    // Markets: moves the cart to another market (its currency, prices and
    // items follow), answered with `$market_changes: { market, changes,
    // message }` to show the shopper. With `preview`, the API answers the
    // changes alone and saves nothing, so the cart's state stays as it is.
    changeMarket(id, { preview = false } = {}) {
      const input = { $change_market: id };
      if (preview) input.$preview = true;
      if (options.updateCart || !preview) return this.update(input);
      return this.requestStateSync(() => api.request('put', '/cart', input));
    },

    // Markets: a payment intent locks the cart's market and currency until
    // the payment ends. A shopper who abandons the payment ends the lock
    // with this, so they can change the address or currency again.
    cancelPayment() {
      return this.update({ $cancel_payment: true });
    },

    applyCoupon(code) {
      return this.requestStateChange('put', '/cart/coupon', { code });
    },

    removeCoupon() {
      return this.requestStateChange('delete', '/cart/coupon');
    },

    applyGiftcard(code) {
      return this.requestStateChange('post', '/cart/giftcards', { code });
    },

    removeGiftcard(id) {
      return this.requestStateChange('delete', `/cart/giftcards/${id}`);
    },

    async getShippingRates() {
      const result = await this.requestStateChange(
        'get',
        '/cart/shipment-rating',
      );
      const current = observation?.active ? result : this.state;
      return current[
        options.useCamelCase ? 'shipmentRating' : 'shipment_rating'
      ];
    },

    // input: { captcha_token } or { captcha_proof } when the store requires a CAPTCHA to submit orders
    async submitOrder(input = undefined) {
      const scope = observation?.active ? observation.check() : undefined;
      const result = await this.requestStateChange(
        'post',
        '/cart/order',
        undefined,
        input,
      );
      if (
        result.errors ||
        (scope !== undefined && scope !== observation.check())
      ) {
        return result;
      }
      this.state = null;
      this.order = result;
      return result;
    },

    async getOrder(checkoutId = undefined) {
      let result;
      if (checkoutId) {
        result = await api.request('get', '/cart/order', {
          checkout_id: checkoutId,
        });
      } else {
        result = await api.request('get', '/cart/order');
      }
      this.order = result;
      return result;
    },

    async getSettings() {
      this.settings = await api.request('get', '/cart/settings');
      return this.settings;
    },
  };
}

export default methods;

import { cloneDeep } from './utils';
import { cleanProductOptions } from './products';

function methods(api, options, observation) {
  return {
    getSummary: () => observation?.getSummary(),
    subscribe: (listener) => observation.subscribe(listener),
    state: null,
    order: null,
    settings: null,
    requested: false,
    pendingRequests: [],
    cacheClear: false,

    async requestStateChange(method, url, id, data) {
      const scope = observation?.active ? observation.check() : undefined;
      return this.requestStateSync(async () => {
        if (scope !== undefined) observation.assertScope(scope);
        const result = await api.request(method, url, id, data);

        if (result && result.errors) {
          return result;
        }

        if (scope === undefined || scope === observation.check())
          this.state = result;
        return result;
      });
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
      if (this.requested) {
        return new Promise((resolve, reject) => {
          this.pendingRequests.push({ handler, resolve, reject });
        });
      }

      this.requested = true;

      try {
        const result = await handler();

        return result;
      } finally {
        this.nextRequest();
      }
    },

    get() {
      if (options.getCart) {
        return observation?.active
          ? observation.observe('read', () => options.getCart())
          : options.getCart();
      }
      let data;
      if (this.cacheClear) {
        this.cacheClear = false;
        data = { $cache: false };
      }
      return this.requestStateChange('get', '/cart', undefined, data);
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
      let data = input;
      if (data.items && data.items.map) {
        data = {
          ...data,
          items: data.items.map(this.getItemData),
        };
      }
      if (options.updateCart) {
        return observation?.active
          ? observation.observe('write', () => options.updateCart(input))
          : options.updateCart(input);
      }
      return this.requestStateChange('put', '/cart', data);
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

    // input: { captcha_token } when the store requires a CAPTCHA to submit orders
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

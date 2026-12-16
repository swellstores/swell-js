import {
  get,
  pick,
  vaultRequest,
  isFunction,
  toSnake,
  cloneDeep,
  base64Encode,
} from '../utils';
import settingsApi from '../settings';
import loadScripts from '../utils/script-loader';
import {
  DomElementNotFoundError,
  PaymentElementNotCreatedError,
} from '../utils/errors';

/** @typedef {import('../../types').SwellClient} SwellClient */
/** @typedef {import('../../types').Cart} Cart */

// The latest createElements call for an element id owns it
const containerOwners = new Map();
// A container shows one payment element: the last one mounted into it
const mountedPayments = new WeakMap();

export default class Payment {
  _element = null;
  _elementContainer = null;

  /**
   * @param {SwellClient} api
   * @param {object} options
   * @param {object} params
   * @param {object} method
   */
  constructor(api, options, params, method) {
    this.api = api;
    this.options = options;
    this.params = params;
    this.method = method;
    // The controller creates new payment objects for mounting and tokenizing.
    // Share their handles only within this client and payment implementation.
    const states = options.providerStates;
    if (states && !states.has(new.target)) states.set(new.target, {});
    this.providerState = states?.get(new.target) || {};
  }

  /**
   * Returns a payment element.
   *
   * @returns {HTMLElement}
   */
  get element() {
    if (!this._element) {
      throw new PaymentElementNotCreatedError(this.method.name);
    }

    return this._element;
  }

  /**
   * Sets a payment element.
   *
   * @param {HTMLElement} element
   */
  set element(element) {
    this._element = element;
  }

  /**
   * Returns a HTMLElement container of the payment element.
   *
   * @returns {HTMLElement}
   */
  get elementContainer() {
    return this._elementContainer;
  }

  /**
   * Sets a HTMLElement container of the payment element.
   *
   * @param {string} elementId
   */
  setElementContainer(elementId) {
    this._elementContainer = document.getElementById(elementId);

    if (!this.elementContainer) {
      throw new DomElementNotFoundError(elementId);
    }

    containerOwners.set(elementId, this);
  }

  /**
   * Points this payment at the element that has its id now, while it is the latest call for that id.
   *
   * @returns {boolean} whether it may mount: always without a container
   */
  claimElementContainer() {
    if (!this.elementContainer) {
      return true;
    }

    const { id } = this.elementContainer;
    const container = document.getElementById(id);

    if (!container || containerOwners.get(id) !== this) {
      return false;
    }

    this._elementContainer = container;

    return true;
  }

  /**
   * Makes this payment the one its container shows.
   *
   * @returns {Payment | undefined} the payment it replaces there
   */
  replaceMountedPayment() {
    const previous = mountedPayments.get(this.elementContainer);

    mountedPayments.set(this.elementContainer, this);

    return previous;
  }

  /**
   * Loads payment scripts.
   *
   * @param {Array<string | object>} scripts
   */
  async loadScripts(scripts) {
    await this._populateScriptsParams(scripts);
    this.options.signal?.throwIfAborted();
    if (this.options.signal) {
      // PayPal configures its JS global for one merchant, currency and intent.
      for (const script of scripts || []) {
        if (!['paypal-sdk', 'braintree-paypal-sdk'].includes(script.id))
          continue;
        const config = encodeURIComponent(
          JSON.stringify([script.id, script.params]),
        );
        this.paypalNamespace =
          'swellPayPal' +
          base64Encode(config)
            .replace(/=/g, '')
            .replace(/\+/g, '$')
            .replace(/\//g, '_');
        script.params.namespace = this.paypalNamespace;
      }
    }
    await loadScripts(scripts);
    this.options.signal?.throwIfAborted();
  }

  /**
   * Returns a cart.
   *
   * @returns {Promise<Cart>}
   */
  async getCart() {
    const cart = await this.api.cart.get();

    if (!cart) {
      throw new Error('Cart not found');
    }

    this._cartId = cart.id;

    return this._adjustCart(cart);
  }

  /**
   * Updates a cart.
   *
   * @param {object} data
   * @returns {Promise<Cart>}
   */
  async updateCart(data) {
    const updateData = cloneDeep(data);

    const cart = this.api.cart;
    const updatedCart = data.account
      ? await cart.updateAfterRead((current) => {
          if (!current) throw new Error('Cart not found');
          if (!current.guest || get(current, 'account.email'))
            delete updateData.account;
          return updateData;
        })
      : await cart.update(updateData);

    if (updatedCart?.id) {
      this._cartId = updatedCart.id;
    }

    return this._adjustCart(updatedCart);
  }

  /**
   * Returns the store settings.
   *
   * @returns {Promise<object>}
   */
  async getSettings() {
    return settingsApi(this.api, this.options).get();
  }

  /**
   * Creates a payment intent.
   *
   * @param {object} data
   * @returns {Promise<object>}
   */
  async createIntent(data) {
    return vaultRequest('post', '/intent', this.withCartId(data), this.options);
  }

  /**
   * Updates a payment intent.
   *
   * @param {object} data
   * @returns {Promise<object>}
   */
  async updateIntent(data) {
    return vaultRequest('put', '/intent', this.withCartId(data), this.options);
  }

  /**
   * Authorizes a payment gateway.
   *
   * @param {object} data
   * @returns {Promise<object>}
   */
  async authorizeGateway(data) {
    return vaultRequest(
      'post',
      '/authorization',
      this.withCartId(data),
      this.options,
    );
  }

  /**
   * Names the cart a vault request is for (`cart_id`), so a store selling
   * through several business entities pays through the account of the cart's
   * market. The cart this payment read last, else the session cart the
   * storefront loaded; none when neither is known. A request that names its
   * own cart keeps it.
   *
   * @param {object} data
   * @returns {object}
   */
  withCartId(data) {
    if (!data || data.cart_id) {
      return data;
    }

    const cartId = this._cartId || get(this.api, 'cart.state.id');

    return cartId ? { ...data, cart_id: cartId } : data;
  }

  /**
   * Reset the payment timer to update the payment status faster
   *
   * @param {string} id
   * @returns {Promise<object>}
   */
  resetAsyncPayment(id) {
    return this.api.request('put', '/payments', id, {
      $reset_async_payment: true,
    });
  }

  /**
   * Calls the onSuccess handler.
   *
   * @param {unknown} [data]
   * @returns {unknown}
   */
  onSuccess(data) {
    const successHandler = get(this.params, 'onSuccess');

    if (isFunction(successHandler)) {
      return successHandler(data);
    }
  }

  /**
   * Calls the onCancel handler.
   *
   * @returns {unknown}
   */
  onCancel() {
    const cancelHandler = get(this.params, 'onCancel');

    if (isFunction(cancelHandler)) {
      return cancelHandler();
    }
  }

  /**
   * Calls the onError handler.
   *
   * @param {Error} error
   * @returns {unknown}
   */
  onError(error) {
    const errorHandler = get(this.params, 'onError');

    if (isFunction(errorHandler)) {
      return errorHandler(error);
    }

    console.error(error.message);
  }

  /**
   * Adjusts cart data.
   *
   * @param {Cart} cart
   * @returns {Promise<Cart>}
   */
  async _adjustCart(cart) {
    return this._ensureCartSettings(cart).then(toSnake);
  }

  /**
   * Sets the store settings to cart.
   *
   * @param {Cart} cart
   * @returns {Promise<Cart>}
   */
  async _ensureCartSettings(cart) {
    if (cart.settings) {
      return cart;
    }

    const settings = await this.getSettings();

    return { ...cart, settings: { ...settings.store } };
  }

  /**
   * Sets values for payment scripts.
   *
   * @param {Array<string | object>} scripts
   */
  async _populateScriptsParams(scripts = []) {
    for (const script of scripts) {
      await this._populateScriptWithCartParams(script);
    }
  }

  /**
   * Sets the cart values to the payment script params.
   *
   * @param {string | object} script
   */
  async _populateScriptWithCartParams(script) {
    const cartParams = get(script, 'params.cart');

    if (!cartParams) {
      return;
    }

    const cart = await this.getCart();

    script.params = {
      ...script.params,
      ...pick(cart, cartParams),
    };

    delete script.params.cart;
  }
}

import cartApi from '../cart';
import settingsApi from '../settings';
import {
  get,
  pick,
  vaultRequest,
  isFunction,
  toSnake,
  cloneDeep,
} from '../utils';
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
    await loadScripts(scripts);
  }

  /**
   * Returns a cart.
   *
   * @returns {Promise<Cart>}
   */
  async getCart() {
    const cart = await cartApi(this.api, this.options).get();

    if (!cart) {
      throw new Error('Cart not found');
    }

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

    // account data should only be updated when the user is a guest and no email is present
    if (data.account) {
      const cart = await this.getCart();
      const shouldUpdateAccount = cart.guest && !get(cart, 'account.email');

      if (!shouldUpdateAccount) {
        delete updateData.account;
      }
    }

    const updatedCart = await cartApi(this.api, this.options).update(
      updateData,
    );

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
    return vaultRequest('post', '/intent', data, this.options);
  }

  /**
   * Updates a payment intent.
   *
   * @param {object} data
   * @returns {Promise<object>}
   */
  async updateIntent(data) {
    return vaultRequest('put', '/intent', data, this.options);
  }

  /**
   * Authorizes a payment gateway.
   *
   * @param {object} data
   * @returns {Promise<object>}
   */
  async authorizeGateway(data) {
    return vaultRequest('post', '/authorization', data, this.options);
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

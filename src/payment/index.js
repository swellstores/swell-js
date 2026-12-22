import Payment from './payment';
import StripeCardPayment from './card/stripe';
import StripeIDealPayment from './ideal/stripe';
import StripeBancontactPayment from './bancontact/stripe';
import StripeKlarnaPayment from './klarna/stripe';
import StripeGooglePayment from './google/stripe';
import StripeApplePayment from './apple/stripe';
import BraintreePaypalPayment from './paypal/braintree';
import BraintreeGooglePayment from './google/braintree';
import BraintreeApplePayment from './apple/braintree';
import AuthorizeNetGooglePayment from './google/authorizenet';
import AuthorizeNetApplePayment from './apple/authorizenet';
import QuickpayCardPayment from './card/quickpay';
import SaferpayCardPayment from './card/saferpay';
import SaferpayTwintPayment from './twint/saferpay';
import ConvesioCardPayment from './card/convesiopay';
import ConvesioPayApplePayment from './apple/convesiopay';
import ConvesioPayGooglePayment from './google/convesiopay';
import PaysafecardDirectPayment from './paysafecard/paysafecard';
import KlarnaDirectPayment from './klarna/klarna';
import PaypalDirectPayment from './paypal/paypal';
import AmazonDirectPayment from './amazon/amazon';
import SezzleDirectPayment from './sezzle/sezzle';
import { adjustParams, adjustMethodParams } from './utils';
import {
  PaymentMethodDisabledError,
  UnsupportedPaymentGatewayError,
  UnsupportedPaymentMethodError,
} from '../utils/errors';
import settingsApi from '../settings';
import {
  vaultRequest,
  getLocationParams,
  removeUrlParams,
  toSnake,
  toCamel,
  pick,
  get,
} from '../utils';

export default class PaymentController {
  constructor(api, options) {
    this.api = api;
    this.options = options;
    this.payment = new Payment(this.api, this.options);
  }

  get(id) {
    return this.api.request('get', '/payments', id);
  }

  /**
   * Sends the shopper to the gateway when a submitted order waits for an
   * asynchronous payment; resolves `true` after starting the redirect.
   *
   * @param {object} order the result of `cart.submitOrder()`
   * @returns {Promise<boolean>}
   */
  async handleAsyncRedirect(order) {
    const paymentId =
      order?.authorized_payment_id ?? order?.authorizedPaymentId;

    if (order?.status !== 'payment_pending' || !paymentId) {
      return false;
    }

    const payment = await this.get(paymentId);
    const url = payment?.async_data?.url ?? payment?.asyncData?.url;

    if (!payment || payment.captured || !url) {
      return false;
    }

    window.location.replace(url);

    return true;
  }

  async methods() {
    if (this.methodSettings) {
      return this.methodSettings;
    }

    this.methodSettings = await this.api.request('get', '/payment/methods');

    return this.methodSettings;
  }

  async createElements(params) {
    this.params = params;

    if (!params) {
      throw new Error('Payment element parameters are not provided');
    }

    const cart = await this.payment.getCart();
    const paymentInstances = await this._createPaymentInstances(
      params,
      this._cartMarket(cart),
    );

    await this._performPaymentAction(
      paymentInstances,
      'createElements',
      cart,
    ).then((paymentInstances) =>
      this._performPaymentAction(
        paymentInstances.filter((instance) => instance.claimElementContainer()),
        'mountElements',
      ),
    );
  }

  async tokenize(params = this.params) {
    this.params = params;

    if (!this.params) {
      throw new Error('Tokenization parameters are not provided');
    }

    const paymentInstances = await this._createPaymentInstances(
      params,
      this._cartMarket(),
    );

    await this._performPaymentAction(paymentInstances, 'tokenize');
  }

  /**
   * Saves a card without a cart. Stripe mounts its fields and `confirm()` confirms
   * the host's SetupIntent; any other card gateway takes the host's fields in
   * `confirm(fields)` through `card.createToken`. `destroy()` removes the mounted fields.
   *
   * @param {{ card: object }} params
   * @returns {Promise<{ confirm: (fields?: object) => Promise<object>, destroy: () => void }>}
   */
  async setupPaymentMethod({ card } = {}) {
    const paymentMethods = await this._getPaymentMethods();

    if (!paymentMethods.card) {
      throw new PaymentMethodDisabledError('card');
    }

    // The gateway's own card class, as createElements picks it
    const { gateway } = paymentMethods.card;
    const PaymentClass = this._getCardPaymentClass(gateway);

    if (!PaymentClass) {
      return {
        confirm: async (fields) => {
          const token = await this.api.card.createToken(fields);

          // the vault's gateway, when it names one, wins
          return pick({ gateway, ...token }, [
            'gateway',
            'token',
            'brand',
            'last4',
            'exp_month',
            'exp_year',
          ]);
        },
        // the host's own fields: nothing mounted to remove
        destroy() {},
      };
    }

    // Gateways with a card class tokenize through the cart unless they can set up without one
    if (!PaymentClass.prototype.setup) {
      throw new UnsupportedPaymentGatewayError(gateway);
    }

    const paymentInstance = new PaymentClass(
      this.api,
      this.options,
      adjustMethodParams(card),
      paymentMethods,
    );

    return paymentInstance.setup();
  }

  async handleRedirect(params = this.params) {
    const queryParams = getLocationParams(window.location);

    if (!queryParams || !queryParams.gateway) {
      return;
    }

    this.params = params;

    if (!params) {
      throw new Error('Redirect parameters are not provided');
    }

    removeUrlParams();

    const paymentInstances = await this._createPaymentInstances(
      params,
      this._cartMarket(),
    );

    await this._performPaymentAction(
      paymentInstances,
      'handleRedirect',
      queryParams,
    );
  }

  async authenticate(id) {
    try {
      const payment = await this.get(id);

      if (!payment) {
        throw new Error('Payment not found');
      }

      const { method, gateway } = payment;
      const PaymentClass = this._getPaymentClass(method, gateway);

      if (!PaymentClass) {
        throw new UnsupportedPaymentMethodError(method, gateway);
      }

      const paymentMethods = await this._getPaymentMethods(
        payment.market_id || this._cartMarket(),
      );
      const methodSettings = paymentMethods[method];

      if (!methodSettings) {
        throw new PaymentMethodDisabledError(method);
      }

      const paymentInstance = new PaymentClass(
        this.api,
        this.options,
        null,
        paymentMethods,
      );

      await paymentInstance.loadScripts(paymentInstance.scripts);

      const result = await paymentInstance.authenticate(payment);

      return result;
    } catch (error) {
      return { error };
    }
  }

  /**
   * Reset the payment timer to update the payment status faster
   *
   * @param {string} id
   * @returns {Promise<object>}
   */
  resetAsyncPayment(id) {
    return this.payment.resetAsyncPayment(id);
  }

  // The vault reads the payment account of the cart (`cart_id`), as the
  // payment classes send it
  async createIntent(data) {
    return this._vaultRequest('post', '/intent', this.payment.withCartId(data));
  }

  async updateIntent(data) {
    return this._vaultRequest('put', '/intent', this.payment.withCartId(data));
  }

  async authorizeGateway(data) {
    return this._vaultRequest(
      'post',
      '/authorization',
      this.payment.withCartId(data),
    );
  }

  // A cart is only in a market when the markets gate is on. Payment settings
  // are read in the cart's market, so a cart in another market than the
  // page's pays through its own business entity's accounts. Falling back to
  // the last market read keeps tokenize and handleRedirect on the account
  // that createElements mounted.
  _cartMarket(cart = get(this.api, 'cart.state')) {
    const id = get(cart, 'market_id') || get(cart, 'marketId');

    return id || this._paymentsMarket || undefined;
  }

  async _getPaymentMethods(market) {
    const settings = settingsApi(this.api, this.options);
    const paymentMethods = market
      ? settings.decodeLocale(
          await this.api.request('get', '/settings/payments', {
            $market: market,
          }),
        )
      : await settings.payments();

    if (paymentMethods.error) {
      throw new Error(paymentMethods.error);
    }

    // Markets: a Stripe set up for another market's account isn't reused
    const loaded = market || null;

    if (this._paymentsMarket !== undefined && this._paymentsMarket !== loaded) {
      this.options.providerStates?.clear();
    }

    this._paymentsMarket = loaded;

    return toSnake(paymentMethods);
  }

  async _vaultRequest(method, url, data) {
    const response = await vaultRequest(method, url, data, this.options);

    if (this.options.useCamelCase) {
      return toCamel(response);
    }

    return response;
  }

  /**
   * @returns {Promise<Payment[]>}
   */
  // Takes the caller's params: this.params can change while the methods load (two createElements at once)
  async _createPaymentInstances(callParams, market) {
    const paymentMethods = await this._getPaymentMethods(market);
    const params = adjustParams(callParams);

    return Object.entries(params).reduce((acc, [method, params]) => {
      const methodSettings = paymentMethods[method];

      if (!methodSettings) {
        console.error(new PaymentMethodDisabledError(method));

        return acc;
      }

      const PaymentClass = this._getPaymentClass(
        method,
        methodSettings.gateway,
      );

      if (!PaymentClass) {
        console.error(
          new UnsupportedPaymentMethodError(method, methodSettings.gateway),
        );

        return acc;
      }

      const methodParams = adjustMethodParams(params);

      try {
        const paymentInstance = new PaymentClass(
          this.api,
          this.options,
          methodParams,
          paymentMethods,
        );

        acc.push(paymentInstance);
      } catch (error) {
        console.error(error);
      }

      return acc;
    }, []);
  }

  /**
   * @param {Payment[]} paymentInstances
   * @param {string} action
   * @param  {...unknown} args
   * @returns {Promise<Payment[]>}
   */
  async _performPaymentAction(paymentInstances, action, ...args) {
    const actions = paymentInstances.reduce((acc, instance) => {
      const paymentAction = instance[action];

      if (paymentAction) {
        acc.set(instance, paymentAction.call(instance, ...args));
      }

      return acc;
    }, new Map());

    await Promise.allSettled(actions.values());

    const nextPaymentInstances = [];

    for (const [instance, resultPromise] of actions.entries()) {
      try {
        await resultPromise;
        nextPaymentInstances.push(instance);
      } catch (error) {
        instance.onError(error);
      }
    }

    return nextPaymentInstances;
  }

  _getPaymentClass(method, gateway) {
    switch (method) {
      case 'card':
        return this._getCardPaymentClass(gateway);
      case 'ideal':
        return this._getIDealPaymentClass(gateway);
      case 'bancontact':
        return this._getBancontactPaymentClass(gateway);
      case 'klarna':
        return this._getKlarnaPaymentClass(gateway);
      case 'paysafecard':
        return this._getPaysafecardPaymentClass(gateway);
      case 'paypal':
        return this._getPaypalPaymentClass(gateway);
      case 'google':
        return this._getGooglePaymentClass(gateway);
      case 'apple':
        return this._getApplePaymentClass(gateway);
      case 'amazon':
        return this._getAmazonPaymentClass(gateway);
      case 'sezzle':
        return this._getSezzlePaymentClass(gateway);
      case 'twint':
        return this._getTwintPaymentClass(gateway);
      default:
        return null;
    }
  }

  _getCardPaymentClass(gateway) {
    switch (gateway) {
      case 'stripe':
        return StripeCardPayment;
      case 'quickpay':
        return QuickpayCardPayment;
      case 'convesiopay':
        return ConvesioCardPayment;
      case 'saferpay':
        return SaferpayCardPayment;
      default:
        return null;
    }
  }

  _getTwintPaymentClass(gateway) {
    switch (gateway) {
      case 'saferpay':
        return SaferpayTwintPayment;
      default:
        return null;
    }
  }

  _getIDealPaymentClass(gateway) {
    switch (gateway) {
      case 'stripe':
        return StripeIDealPayment;
      default:
        return null;
    }
  }

  _getBancontactPaymentClass(gateway) {
    switch (gateway) {
      case 'stripe':
        return StripeBancontactPayment;
      default:
        return null;
    }
  }

  _getKlarnaPaymentClass(gateway) {
    switch (gateway) {
      case 'stripe':
        return StripeKlarnaPayment;
      case 'klarna':
        return KlarnaDirectPayment;
      default:
        return null;
    }
  }

  _getPaysafecardPaymentClass(gateway) {
    switch (gateway) {
      default:
        return PaysafecardDirectPayment;
    }
  }

  _getPaypalPaymentClass(gateway) {
    switch (gateway) {
      case 'braintree':
        return BraintreePaypalPayment;
      default:
        return PaypalDirectPayment;
    }
  }

  _getGooglePaymentClass(gateway) {
    switch (gateway) {
      case 'stripe':
        return StripeGooglePayment;
      case 'braintree':
        return BraintreeGooglePayment;
      case 'authorizenet':
        return AuthorizeNetGooglePayment;
      case 'convesiopay':
        return ConvesioPayGooglePayment;
      default:
        return null;
    }
  }

  _getApplePaymentClass(gateway) {
    switch (gateway) {
      case 'stripe':
        return StripeApplePayment;
      case 'braintree':
        return BraintreeApplePayment;
      case 'authorizenet':
        return AuthorizeNetApplePayment;
      case 'convesiopay':
        return ConvesioPayApplePayment;
      default:
        return null;
    }
  }

  _getAmazonPaymentClass(gateway) {
    switch (gateway) {
      default:
        return AmazonDirectPayment;
    }
  }

  _getSezzlePaymentClass(gateway) {
    switch (gateway) {
      default:
        return SezzleDirectPayment;
    }
  }
}

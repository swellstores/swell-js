import { isFunction, isLiveMode, pick } from '../../utils';
import { LibraryNotLoadedError } from '../../utils/errors';

import {
  createCardPaymentMethodFromElements,
  createElement,
  createPaymentElements,
  createPaymentMethod,
  createPaymentMethodFromElements,
  getCardElementsOptions,
  isStripeChargeableAmount,
  stripeAmountByCurrency,
  STRIPE_API_VERSION,
} from '../../utils/stripe';

import Payment from '../payment';

// The cart keeps what checkout v1 keeps, so the next tokenize can retrieve and reuse
// the intent; the vault cancels the replaced ones when the order is paid
const cartIntent = (cart, intent) => {
  const exIntent = cart.billing?.intent?.stripe;

  return {
    id: intent.id,
    client_secret: intent.client_secret,
    amount: intent.amount,
    currency: intent.currency,
    ...(Boolean(cart.auth_total) && { auth_amount: cart.auth_total }),
    ...(exIntent?.id &&
      exIntent.id !== intent.id && {
        canceled: [...(exIntent.canceled || []), exIntent.id],
      }),
  };
};

const intentAmount = ({ currency, capture_total, auth_total }) =>
  stripeAmountByCurrency(currency, capture_total + auth_total);

const intentCurrency = ({ currency }) => (currency || 'USD').toLowerCase();

const SETUP_ELEMENTS_OPTIONS = { mode: 'setup', paymentMethodTypes: ['card'] };

// Keeps what tells a closed 3-D Secure window from a decline
const stripeError = (error) =>
  Object.assign(
    new Error(error.message),
    pick(error, ['code', 'type', 'decline_code']),
  );

/** @typedef {import('@stripe/stripe-js').Stripe} Stripe */
/** @typedef {import('@stripe/stripe-js').StripeCardElement} StripeCardElement */
/** @typedef {import('@stripe/stripe-js').StripeCardNumberElement} StripeCardNumberElement */

export default class StripeCardPayment extends Payment {
  constructor(api, options, params, methods) {
    super(api, options, params, methods.card);
  }

  get scripts() {
    return ['stripe-js'];
  }

  /** @returns {Stripe} */
  get stripe() {
    if (!this.providerState.stripe) {
      if (window.Stripe) {
        this.stripe = window.Stripe(this.method.publishable_key, {
          apiVersion: STRIPE_API_VERSION,
        });
      }

      if (!this.providerState.stripe) {
        throw new LibraryNotLoadedError('Stripe');
      }
    }

    return this.providerState.stripe;
  }

  /** @param {Stripe} stripe */
  set stripe(stripe) {
    this.providerState.stripe = stripe;
  }

  /** @returns {StripeCardElement | StripeCardNumberElement} */
  get stripeElement() {
    return this.providerState.stripeElement;
  }

  /** @param {StripeCardElement | StripeCardNumberElement} stripeElement */
  set stripeElement(stripeElement) {
    this.providerState.stripeElement = stripeElement;
  }

  /** @returns {import('@stripe/stripe-js').StripeElements} */
  get stripeElements() {
    return this.providerState.stripeElements;
  }

  /** @param {import('@stripe/stripe-js').StripeElements} stripeElements */
  set stripeElements(stripeElements) {
    this.providerState.stripeElements = stripeElements;
  }

  /** @param {import('../../../types').Cart} cart */
  async createElements(cart) {
    await this.loadScripts(this.scripts);

    if (this.params.paymentElement) {
      this.stripeElements = createPaymentElements(
        this.stripe,
        getCardElementsOptions(cart),
        this.params,
      );

      return;
    }

    const elements = this.stripe.elements(this.params.config);

    if (this.params.separateElements) {
      this.stripeElement = createElement('cardNumber', elements, this.params);
      createElement('cardExpiry', elements, this.params);
      createElement('cardCvc', elements, this.params);
    } else {
      this.stripeElement = createElement('card', elements, this.params);
    }
  }

  async tokenize() {
    const { paymentElement, paymentMethod: token } = this.params;

    if (token) {
      return this._authorizePaymentMethod(token);
    }

    if (!(paymentElement ? this.stripeElements : this.stripeElement)) {
      throw new Error('Stripe payment element is not defined');
    }

    await this.loadScripts(this.scripts);

    const cart = await this.getCart();
    const paymentMethod = paymentElement
      ? await createCardPaymentMethodFromElements(
          this.stripe,
          this.stripeElements,
          cart,
        )
      : await createPaymentMethod(this.stripe, this.stripeElement, cart);

    if (paymentMethod.error) {
      throw new Error(paymentMethod.error.message);
    }

    if (!isLiveMode(this.method.mode)) {
      paymentMethod.test = true;
    }

    // should save payment method data when payment amount is not chargeable,
    // or when the host collects the card without authorizing it now
    if (
      !isStripeChargeableAmount(cart.capture_total, cart.currency) ||
      this.params.createIntent === false
    ) {
      await this.updateCart({
        billing: {
          method: 'card',
          card: paymentMethod,
        },
      });

      return this.onSuccess();
    }

    const intent = await this._authorizeIntent(cart, paymentMethod.token);

    await this.updateCart({
      billing: {
        method: 'card',
        card: paymentMethod,
        intent: { stripe: cartIntent(cart, intent) },
      },
    });

    this.onSuccess();
  }

  // A card the shopper already has (a saved card, a wallet's payment method) gets
  // the intent and 3-D Secure of a new one; other cards are authorized with the order
  async _authorizePaymentMethod(token) {
    const cart = await this.getCart();

    if (
      token.startsWith('pm_') &&
      isStripeChargeableAmount(cart.capture_total, cart.currency) &&
      this.params.createIntent !== false
    ) {
      await this.loadScripts(this.scripts);

      const intent = await this._authorizeIntent(cart, token);

      if (intent.id !== cart.billing?.intent?.stripe?.id) {
        await this.updateCart({
          billing: {
            method: 'card',
            intent: { stripe: cartIntent(cart, intent) },
          },
        });
      }
    }

    this.onSuccess();
  }

  // Reuses the cart's intent while Stripe still has it for this card and amount
  async _authorizeIntent(cart, token) {
    const exIntent = cart.billing?.intent?.stripe;
    const intent =
      (exIntent?.client_secret &&
        (await this._retrieveIntent(cart, exIntent, token))) ||
      (await this._createIntent(cart, token));

    switch (intent.status) {
      case 'requires_capture':
        break;

      case 'requires_confirmation':
        await this._confirmCardPayment(intent);
        break;

      case 'requires_action':
      case 'requires_source_action': {
        const actionResult = await this.stripe.handleCardAction(
          intent.client_secret,
        );

        if (actionResult.error) {
          throw new Error(actionResult.error.message);
        }

        break;
      }

      default:
        throw new Error(`Unsupported intent status: ${intent.status}`);
    }

    return intent;
  }

  async _retrieveIntent(cart, exIntent, token) {
    const { paymentIntent: intent, error } =
      await this.stripe.retrievePaymentIntent(exIntent.client_secret);

    const matches =
      !error &&
      intent.amount === intentAmount(cart) &&
      intent.currency === intentCurrency(cart) &&
      intent.payment_method === token &&
      !['canceled', 'requires_source', 'requires_payment_method'].includes(
        intent.status,
      );

    return matches ? intent : null;
  }

  /**
   * The Stripe a card is saved with. A business entity (a company the store
   * sells through) can have its own Stripe account, and a payment method and
   * the SetupIntent that saves it must be on the same account. The host names
   * that account's key as `publishableKey`; else it's the store's Stripe.
   *
   * @returns {{ stripe: Stripe, publishableKey: string }}
   */
  _setupStripe() {
    return this._stripeFor(this.params.publishableKey);
  }

  /**
   * The Stripe of the account a publishable key names: the store's when it's
   * missing or the store's own key
   *
   * @param {string} [publishableKey]
   * @returns {{ stripe: Stripe, publishableKey: string }}
   */
  _stripeFor(publishableKey) {
    const storeKey = this.method.publishable_key;

    if (!publishableKey || publishableKey === storeKey) {
      return { stripe: this.stripe, publishableKey: storeKey };
    }

    if (!window.Stripe) {
      throw new LibraryNotLoadedError('Stripe');
    }

    // Not kept in the provider state, which a checkout on the page shares
    return {
      stripe: window.Stripe(publishableKey, {
        apiVersion: STRIPE_API_VERSION,
      }),
      publishableKey,
    };
  }

  /**
   * Saves a card without a cart: mounts the Payment Element in setup mode;
   * `confirm()` confirms the host's SetupIntent, 3-D Secure in Stripe's window.
   * The elements stay out of the class fields a checkout's tokenize reads.
   */
  async setup() {
    if (!isFunction(this.params.getSetupIntent)) {
      throw new Error(
        'Stripe setup needs card.getSetupIntent() resolving { client_secret }',
      );
    }

    await this.loadScripts(this.scripts);

    const { store } = await this.getSettings();
    const { signal } = this.options;
    signal?.throwIfAborted();
    const { stripe, publishableKey } = this._setupStripe();
    // A business entity's account is in the mode its key names
    const live =
      publishableKey === this.method.publishable_key
        ? isLiveMode(this.method.mode)
        : publishableKey.startsWith('pk_live_');
    // Stripe needs the currency for the Payment Element in setup mode too
    const elementsOptions = {
      ...SETUP_ELEMENTS_OPTIONS,
      currency: intentCurrency(store || {}),
    };
    const elements = createPaymentElements(
      stripe,
      elementsOptions,
      this.params,
    );
    let element = elements.getElement('payment');

    return {
      confirm: async () => {
        signal?.throwIfAborted();
        // no cart: the billing details Stripe needs with the element's `never` stay empty
        const { paymentMethod, error } = await createPaymentMethodFromElements(
          stripe,
          elements,
          elementsOptions,
          { billing: {} },
          signal,
        );
        signal?.throwIfAborted();

        if (error) {
          throw stripeError(error);
        }

        const { client_secret, publishable_key } =
          await this.params.getSetupIntent();
        signal?.throwIfAborted();

        // A SetupIntent made on another Stripe account (a business entity's)
        // can't save the card these fields made, and Stripe would only answer
        // that it can't find the intent
        if (publishable_key && publishable_key !== publishableKey) {
          throw new Error(
            'The SetupIntent is on another Stripe account than the card fields: pass its publishable_key as card.publishableKey',
          );
        }

        const result = await stripe.confirmCardSetup(client_secret, {
          payment_method: paymentMethod.id,
        });

        signal?.throwIfAborted();
        if (result.error) {
          throw stripeError(result.error);
        }

        if (result.setupIntent?.status !== 'succeeded') {
          throw new Error(
            `Unsupported setup intent status: ${result.setupIntent?.status}`,
          );
        }

        const { brand, last4, exp_month, exp_year } = paymentMethod.card;

        return {
          gateway: 'stripe',
          token: paymentMethod.id,
          brand,
          last4,
          exp_month,
          exp_year,
          ...(!live && { test: true }),
        };
      },

      // the host removes the fields, e.g. when its effect re-runs and mounts them again
      destroy: () => {
        element?.destroy();
        element = null;
      },
    };
  }

  async authenticate(payment) {
    const { transaction_id: id, card: { token } = {} } = payment;

    // The payment is re-queried whatever happens here: an intent the shopper
    // already confirmed can't be updated, and the payment must still learn it
    try {
      // The vault updates the intent on the payment's account, which can be
      // a business entity's, and answers that account's publishable key
      const intent = await this.updateIntent({
        gateway: 'stripe',
        intent: { id, payment_method: token },
        payment_id: payment.id,
      });

      if (intent.error) {
        throw new Error(intent.error.message);
      }

      await this.loadScripts(this.scripts);

      return await this._confirmCardPayment(
        intent,
        this._stripeFor(intent.publishable_key).stripe,
      );
    } finally {
      await this.resetAsyncPayment(payment.id);
    }
  }

  async _createIntent(cart, token) {
    const stripeCustomer = cart.account && cart.account.stripe_customer;
    const intent = await this.createIntent({
      gateway: 'stripe',
      intent: {
        amount: intentAmount(cart),
        currency: intentCurrency(cart),
        payment_method: token,
        capture_method: 'manual',
        setup_future_usage: 'off_session',
        ...(stripeCustomer ? { customer: stripeCustomer } : {}),
      },
    });

    if (!intent) {
      throw new Error('Stripe payment intent is not defined');
    }

    return intent;
  }

  async _confirmCardPayment(intent, stripe = this.stripe) {
    const actionResult = await stripe.confirmCardPayment(intent.client_secret);

    if (actionResult.error) {
      throw new Error(actionResult.error.message);
    }

    return { status: actionResult.paymentIntent.status };
  }
}

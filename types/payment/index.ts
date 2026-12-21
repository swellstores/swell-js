import type { MakeCase } from '../utils.js';

import type { Payment } from './snake.js';
import type { PaymentCamel } from './camel.js';

export type PaymentCase = MakeCase<Payment, PaymentCamel>;

export interface InputPaymentElementBase {
  elementId?: string;
  /** May be required for some payment gateways */
  returnUrl?: string;
  /** @optional called when the Element value changes */
  onChange?: (event: unknown) => void;
  /** @optional called when the Element is fully rendered */
  onReady?: (event: unknown) => void;
  /** @optional called when the Element gains focus */
  onFocus?: (event: unknown) => void;
  /** @optional called when the Element loses focus */
  onBlur?: (event: unknown) => void;
  /** @optional */
  onEscape?: (event: unknown) => void;
  /** @optional optional, called when the Element is clicked */
  onClick?: (event: unknown) => void;
  /** @optional called on card payment success */
  onSuccess?: (data?: unknown) => void;
  /** @optional called on card payment error */
  onError?: (error: Error) => void;
}

/**
 * Stripe: draw the form with the Payment Element instead of the split elements.
 * The element mounts into `#payment-element` unless `elementId` is set.
 */
export interface InputPaymentStripePaymentElement {
  paymentElement?: boolean;
  /**
   * Payment Element only: Stripe Appearance API object (`theme`, `variables`, `rules`, `labels`).
   *
   * @see {@link https://docs.stripe.com/elements/appearance-api}
   */
  appearance?: Record<string, unknown>;
}

export interface InputPaymentElementCard
  extends InputPaymentElementBase,
    InputPaymentStripePaymentElement {
  /**
   * Split elements: {@link https://docs.stripe.com/js/elements_object/create_element?type=card#elements_create-options}.
   * Payment Element: {@link https://docs.stripe.com/js/elements_object/create_payment_element#payment_element_create-options},
   * merged over `{ layout: 'tabs', fields: { billingDetails: 'never' }, wallets: { applePay: 'never', googlePay: 'never' } }`.
   */
  options?: object;
  separateElements?: boolean;
  cardNumber?: {
    /** @default "#card-element" */
    elementId?: string;
    /** @see {@link https://docs.stripe.com/js/elements_object/create_element?type=cardNumber#elements_create-options} */
    options?: object;
  };
  cardExpiry?: {
    /** @default "#cardExpiry-element" */
    elementId?: string;
  };
  cardCvc?: {
    /** @default "#cardCvc-element" */
    elementId?: string;
  };
}

export interface InputPaymentElementIdeal
  extends InputPaymentElementBase,
    InputPaymentStripePaymentElement {
  /** Payment Element: the same options and defaults as the card one */
  options?: {
    style?: unknown;
    [key: string]: unknown;
  };
}

export interface InputPaymentElementPaypal extends InputPaymentElementBase {
  /** @see {@link https://developer.paypal.com/docs/checkout/integration-features/customize-button} */
  style?: unknown;
}

export interface InputPaymentElementApple extends InputPaymentElementBase {
  style?: unknown;
  require?: {
    shipping?: boolean;
    name?: boolean;
    email?: boolean;
    phone?: boolean;
  };
  classes?: {
    base?: string;
    complete?: string;
    empty?: string;
    focus?: string;
    invalid?: string;
    webkitAutofill?: string;
  };
  /**
   * Link to the page where the customer can manage subscriptions (mainly cancel them).
   *
   * @see {@link https://developer.apple.com/documentation/applepayontheweb/applepayrecurringpaymentrequest/managementurl}
   */
  managementUrl?: string;
}

export interface InputPaymentElementGoogle extends InputPaymentElementBase {
  locale?: string;
  style?: unknown;
  require?: {
    email?: boolean;
    shipping?: boolean;
    phone?: boolean;
  };
  classes?: {
    base?: string;
  };
}

export interface InputPaymentElementSezzle extends InputPaymentElementBase {
  /** @see {@link https://docs.sezzle.com/docs/guides/express/express-checkout#options-2} */
  style?: {
    /** @default "Checkout with %%logo%%" */
    templateText?: string;
    borderType?: 'square' | 'semi-rounded';
    customClass?: string;
    /** @default "1px" */
    paddingTop?: string;
    /** @default "7px" */
    paddingBottom?: string;
    /** @default "30px" */
    paddingLeft?: string;
    /** @default "30px" */
    paddingRight?: string;
    /** @default "84px" */
    sezzleImageWidth?: string;
    sezzleImagePositionTop?: string;
    sezzleImagePositionBottom?: string;
    sezzleImagePositionLeft?: string;
    sezzleImagePositionRight?: string;
    letterSpacing?: string;
    width?: string;
    /** @default "4.2em" */
    height?: string;
  };

  classes?: {
    base?: string;
  };
}

export interface InputPaymentTokenizeCard
  extends InputPaymentRedirect,
    Pick<InputPaymentStripePaymentElement, 'paymentElement'> {
  /** Stripe: `false` stores the card without a payment intent (default `true`) */
  createIntent?: boolean;
  /**
   * Stripe: the `pm_` id of a card the shopper already has (a saved card, a
   * wallet's payment method), authorized with an intent and 3-D Secure instead
   * of an element's card
   */
  paymentMethod?: string;
  /** Saferpay: register a new card even when the cart already has one */
  replace?: boolean;
}

/** `payment.setupPaymentMethod({ card })`: saves a card without a cart */
export interface InputPaymentSetupCard
  extends Omit<InputPaymentElementBase, 'returnUrl' | 'onSuccess' | 'onError'>,
    Pick<InputPaymentStripePaymentElement, 'appearance'> {
  /** Stripe: Payment Element options, over the same defaults as `createElements` */
  options?: object;
  /**
   * Stripe: the publishable key of the account the host's SetupIntent is made
   * on, when it isn't the store's Stripe (a business entity's own account).
   * The fields are mounted with it, so it's needed before `confirm()`
   */
  publishableKey?: string;
  /**
   * Stripe, required: called by `confirm()` once the fields are valid; the
   * host starts the setup for its account. A `publishable_key` other than the
   * fields' account rejects: pass it as `publishableKey` instead
   */
  getSetupIntent?: () => Promise<{
    client_secret: string;
    publishable_key?: string;
  }>;
}

/** The card `setupPaymentMethod` saved, for the host to store on the account */
export interface PaymentSetupCard {
  gateway?: string;
  token: string;
  brand?: string;
  last4?: string;
  exp_month?: number;
  exp_year?: number;
  /** Stripe: the card was saved outside live mode */
  test?: boolean;
}

export interface InputPaymentRedirect {
  /** @optional called on card payment success */
  onSuccess?: (event: unknown) => void;
  /** @optional called on card payment error */
  onError?: (event: unknown) => void;
}

export type { Payment, PaymentCamel };

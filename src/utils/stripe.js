import { isEmpty } from './index';

/** @typedef {import('@stripe/stripe-js').Stripe} Stripe */
/** @typedef {import('@stripe/stripe-js').StripeCardElement} StripeCardElement */
/** @typedef {import('@stripe/stripe-js').StripeCardNumberElement} StripeCardNumberElement */
/** @typedef {import('@stripe/stripe-js').CreateSourceData} CreateSourceData */

/** @typedef {import('../../types').Cart} Cart */

// Stripe.js otherwise falls back to the account's default API version
export const STRIPE_API_VERSION = '2025-02-24.acacia';

// https://stripe.com/docs/currencies#minimum-and-maximum-charge-amounts
const MINIMUM_CHARGE_AMOUNT = {
  USD: 0.5,
  AED: 2,
  AUD: 0.5,
  BGN: 1,
  BRL: 0.5,
  CAD: 0.5,
  CHF: 0.5,
  CZK: 15,
  DKK: 2.5,
  EUR: 0.5,
  GBP: 0.3,
  HKD: 4,
  HRK: 0.5,
  HUF: 175,
  INR: 0.5,
  JPY: 50,
  MXN: 10,
  MYR: 2,
  NOK: 3,
  NZD: 0.5,
  PLN: 2,
  RON: 2,
  SEK: 3,
  SGD: 0.5,
  THB: 10,
};

const addressFieldsMap = {
  city: 'city',
  country: 'country',
  line1: 'address1',
  line2: 'address2',
  postal_code: 'zip',
  state: 'state',
};

const billingFieldsMap = {
  name: 'name',
  phone: 'phone',
};

function mapValues(fieldsMap, data) {
  const result = {};
  for (const [destinationKey, sourceKey] of Object.entries(fieldsMap)) {
    const value = data[sourceKey];
    if (value) {
      result[destinationKey] = value;
    }
  }
  return result;
}

/**
 * @param {Cart} cart
 * @returns {object}
 */
function getBillingDetails(cart) {
  const details = {
    ...mapValues(billingFieldsMap, cart.billing),
  };

  if (cart.account && cart.account.email) {
    details.email = cart.account.email;
  }

  const address = mapValues(addressFieldsMap, cart.billing);
  if (!isEmpty(address)) {
    details.address = address;
  }

  return details;
}

/**
 * @param {string} type
 * @param {import('@stripe/stripe-js').StripeElements} elements
 * @param {object} params
 * @returns {import('@stripe/stripe-js').StripeElement}
 */
export function createElement(type, elements, params) {
  const elementParams = params[type] || params;
  const elementOptions = elementParams.options || {};
  const elementId = elementParams.elementId || `${type}-element`;
  const element = elements.create(type, elementOptions);

  elementParams.onChange && element.on('change', elementParams.onChange);
  elementParams.onReady && element.on('ready', elementParams.onReady);
  elementParams.onFocus && element.on('focus', elementParams.onFocus);
  elementParams.onBlur && element.on('blur', elementParams.onBlur);
  elementParams.onEscape && element.on('escape', elementParams.onEscape);
  elementParams.onClick && element.on('click', elementParams.onClick);

  element.mount(`#${elementId}`);

  return element;
}

/**
 * @param {Stripe} stripe
 * @param {StripeCardElement | StripeCardNumberElement} cardElement
 * @param {Cart} cart
 */
export async function createPaymentMethod(stripe, cardElement, cart) {
  const billingDetails = getBillingDetails(cart);
  const { paymentMethod, error } = await stripe.createPaymentMethod({
    type: 'card',
    card: cardElement,
    billing_details: billingDetails,
  });

  return error ? { error } : mapCardPaymentMethod(paymentMethod);
}

/**
 * Elements group options of the card Payment Element for the cart amount,
 * matching the intent StripeCardPayment#_createIntent creates.
 *
 * @param {Cart} cart
 * @returns {import('@stripe/stripe-js').StripeElementsOptionsMode}
 */
export function getCardElementsOptions(cart) {
  const { capture_total, auth_total } = cart;
  const currency = cart.currency || 'USD';
  const stripeCurrency = currency.toLowerCase();

  // the card is only stored when the amount is not chargeable, no intent is created
  if (!isStripeChargeableAmount(capture_total, cart.currency)) {
    return {
      mode: 'setup',
      currency: stripeCurrency,
      paymentMethodTypes: ['card'],
    };
  }

  return {
    mode: 'payment',
    amount: stripeAmountByCurrency(currency, capture_total + (auth_total || 0)),
    currency: stripeCurrency,
    captureMethod: 'manual',
    setupFutureUsage: 'off_session',
    paymentMethodTypes: ['card'],
  };
}

/**
 * Elements group options of the iDEAL Payment Element,
 * matching the intent StripeIDealPayment#_createIntent creates.
 *
 * @param {Cart} cart
 * @returns {import('@stripe/stripe-js').StripeElementsOptionsMode}
 */
export function getIDealElementsOptions(cart) {
  const { capture_total } = cart;
  const currency = cart.currency || 'EUR';

  return {
    mode: 'payment',
    amount: stripeAmountByCurrency(currency, capture_total),
    currency: currency.toLowerCase(),
    paymentMethodTypes: ['ideal'],
  };
}

/**
 * Creates an Elements group without an intent and mounts the Payment Element
 * into `#${params.elementId || 'payment-element'}`.
 *
 * @param {Stripe} stripe
 * @param {import('@stripe/stripe-js').StripeElementsOptionsMode} elementsOptions
 * @param {object} params
 * @returns {import('@stripe/stripe-js').StripeElements}
 */
export function createPaymentElements(stripe, elementsOptions, params) {
  const elements = stripe.elements({
    ...params.config,
    ...elementsOptions,
    // lets stripe.createPaymentMethod read the Payment Element
    paymentMethodCreation: 'manual',
    ...(params.appearance && { appearance: params.appearance }),
  });

  createElement('payment', elements, {
    ...params,
    options: {
      layout: 'tabs',
      fields: { billingDetails: 'never' },
      // wallets are separate express buttons
      wallets: { applePay: 'never', googlePay: 'never' },
      ...params.options,
    },
  });

  return elements;
}

/**
 * Creates a PaymentMethod from the Payment Element.
 * Brings the Elements amount up to date with the cart first.
 *
 * @param {Stripe} stripe
 * @param {import('@stripe/stripe-js').StripeElements} elements
 * @param {import('@stripe/stripe-js').StripeElementsOptionsMode} elementsOptions
 * @param {Cart} cart
 * @param {AbortSignal} [signal]
 * @returns {Promise<import('@stripe/stripe-js').PaymentMethodResult>}
 */
export async function createPaymentMethodFromElements(
  stripe,
  elements,
  elementsOptions,
  cart,
  signal,
) {
  // setup mode stores the card without an intent, there is no amount to update
  if (elementsOptions.mode === 'payment') {
    await elements.update(elementsOptions);
    signal?.throwIfAborted();
  }

  const { error } = await elements.submit();
  signal?.throwIfAborted();

  if (error) {
    return { error };
  }

  const { address, ...details } = getBillingDetails(cart);

  // fields the Payment Element does not collect must all be passed, null when unknown
  return stripe.createPaymentMethod({
    elements,
    params: {
      billing_details: {
        name: null,
        email: null,
        phone: null,
        ...details,
        address: {
          line1: null,
          line2: null,
          city: null,
          state: null,
          postal_code: null,
          country: null,
          ...address,
        },
      },
    },
  });
}

/**
 * @param {Stripe} stripe
 * @param {import('@stripe/stripe-js').StripeElements} elements
 * @param {Cart} cart
 */
export async function createCardPaymentMethodFromElements(
  stripe,
  elements,
  cart,
) {
  const { paymentMethod, error } = await createPaymentMethodFromElements(
    stripe,
    elements,
    getCardElementsOptions(cart),
    cart,
  );

  return error ? { error } : mapCardPaymentMethod(paymentMethod);
}

/**
 * @param {import('@stripe/stripe-js').PaymentMethod} paymentMethod
 */
function mapCardPaymentMethod(paymentMethod) {
  return {
    gateway: 'stripe',
    token: paymentMethod.id,
    last4: paymentMethod.card.last4,
    exp_month: paymentMethod.card.exp_month,
    exp_year: paymentMethod.card.exp_year,
    brand: paymentMethod.card.brand,
    display_brand: paymentMethod.card.display_brand,
    address_check: paymentMethod.card.checks.address_line1_check,
    cvc_check: paymentMethod.card.checks.cvc_check,
    zip_check: paymentMethod.card.checks.address_postal_code_check,
  };
}

/**
 * @param {Stripe} stripe
 * @param {import('@stripe/stripe-js').StripeIdealBankElement | {}} element `{}` when there is no idealBank element
 * @param {Cart} cart
 */
export async function createIDealPaymentMethod(stripe, element, cart) {
  const billingDetails = getBillingDetails(cart);
  return stripe.createPaymentMethod({
    type: 'ideal',
    ideal: element,
    ...(billingDetails ? { billing_details: billingDetails } : undefined),
  });
}

/**
 * @param {Cart} cart
 * @returns {object}
 */
export function getKlarnaIntentDetails(cart) {
  const { account, currency, capture_total } = cart;
  const stripeCustomer = account && account.stripe_customer;
  const stripeCurrency = (currency || 'USD').toLowerCase();
  const stripeAmount = stripeAmountByCurrency(currency, capture_total);
  const details = {
    payment_method_types: 'klarna',
    amount: stripeAmount,
    currency: stripeCurrency,
    capture_method: 'manual',
  };

  if (stripeCustomer) {
    details.customer = stripeCustomer;
  }

  return details;
}

/**
 * @param {Cart} cart
 * @returns {import('@stripe/stripe-js').ConfirmKlarnaPaymentData}
 */
export function getKlarnaConfirmationDetails(cart) {
  const billingDetails = getBillingDetails(cart);
  const returnUrl = `${
    window.location.origin + window.location.pathname
  }?gateway=stripe`;

  return {
    payment_method: {
      billing_details: billingDetails,
    },
    return_url: returnUrl,
  };
}

/**
 * Returns Bancontact Setup Intent confirmation details.
 *
 * @param {Cart} cart
 * @returns {import('@stripe/stripe-js').ConfirmBancontactPaymentData}
 */
export function getBancontactConfirmationDetails(cart) {
  const billingDetails = getBillingDetails(cart);
  const returnUrl = `${
    window.location.origin + window.location.pathname
  }?gateway=stripe`;

  return {
    payment_method: {
      billing_details: billingDetails,
    },
    return_url: returnUrl,
  };
}

/**
 * @param {Cart} cart
 * @param {object} params
 * @returns {import('@stripe/stripe-js').PaymentRequestOptions}
 */
export function getPaymentRequestData(cart, params) {
  const {
    currency,
    shipping,
    items,
    capture_total,
    shipment_rating,
    shipment_total,
    tax_included_total,
    settings,
  } = cart;
  const { price: shippingPrice, service, service_name } = shipping || {};
  const { country, name } = settings || {};
  const { require: { shipping: requireShipping } = {} } = params;

  const stripeCurrency = currency.toLowerCase();
  const displayItems = items.map((item) => ({
    label: item.product_name || item.product?.name || 'Unknown product',
    amount: stripeAmountByCurrency(
      currency,
      item.price_total - item.discount_total,
    ),
  }));

  if (tax_included_total) {
    displayItems.push({
      label: 'Taxes',
      amount: stripeAmountByCurrency(currency, tax_included_total),
    });
  }

  if (shippingPrice && shipment_total) {
    displayItems.push({
      label: service_name,
      amount: stripeAmountByCurrency(currency, shipment_total),
    });
  }

  let shippingOptions;
  const services = shipment_rating?.services;
  if (requireShipping && Array.isArray(services) && services.length > 0) {
    shippingOptions = services.map((service) => ({
      id: service.id,
      label: service.name,
      detail: service.description,
      amount: stripeAmountByCurrency(currency, service.price),
    }));

    const index = shippingOptions.findIndex((item) => item.id === service);

    if (index > 0) {
      // Move selected shipping option to the top
      shippingOptions.unshift(...shippingOptions.splice(index, 1));
    }
  }

  return {
    country: country || 'US',
    currency: stripeCurrency,
    total: {
      label: name || 'Swell store',
      amount: stripeAmountByCurrency(currency, capture_total),
      pending: true,
    },
    displayItems,
    ...(shippingOptions && { shippingOptions }),
  };
}

const zeroDecimalCurrencies = new Set([
  'BIF', // Burundian Franc
  'DJF', // Djiboutian Franc,
  'JPY', // Japanese Yen
  'KRW', // South Korean Won
  'PYG', // Paraguayan Guaraní
  'VND', // Vietnamese Đồng
  'XAF', // Central African Cfa Franc
  'XPF', // Cfp Franc
  'CLP', // Chilean Peso
  'GNF', // Guinean Franc
  'KMF', // Comorian Franc
  'MGA', // Malagasy Ariary
  'RWF', // Rwandan Franc
  'VUV', // Vanuatu Vatu
  'XOF', // West African Cfa Franc
]);

/**
 * @param {string} currency
 * @param {number} amount
 * @returns {number}
 */
export function stripeAmountByCurrency(currency, amount) {
  if (zeroDecimalCurrencies.has(currency.toUpperCase())) {
    return amount;
  }

  return Math.round(amount * 100);
}

/**
 * @param {number} amount
 * @param {string} currency
 * @returns {boolean}
 */
export function isStripeChargeableAmount(amount, currency) {
  const minAmount = MINIMUM_CHARGE_AMOUNT[currency];
  return !minAmount || amount >= minAmount;
}

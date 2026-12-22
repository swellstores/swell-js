import { loadScript, isObject, isFunction } from './index';

const SCRIPT_HANDLERS = {
  'stripe-js': loadStripe,
  'paypal-sdk': loadPaypal,
  'google-pay': loadGoogle,
  'apple-pay': loadApple,
  'braintree-web': loadBraintree,
  'braintree-paypal-sdk': loadBraintreePaypal,
  'braintree-web-paypal-checkout': loadBraintreePaypalCheckout,
  'braintree-google-payment': loadBraintreeGoogle,
  'braintree-apple-payment': loadBraintreeApple,
  'amazon-checkout': loadAmazonCheckout,
  'sezzle-sdk': loadSezzleCheckout,
};

const BRAINTREE_VERSION = '3.91.0';

async function loadStripe() {
  if (!window.Stripe || window.Stripe.version !== 3) {
    await loadScript('stripe-js', 'https://js.stripe.com/v3/');
  }

  if (!window.Stripe) {
    throw new Error('Stripe was not loaded');
  }

  if (window.Stripe.StripeV3) {
    window.Stripe = window.Stripe.StripeV3;
  }

  if (window.Stripe.version !== 3) {
    console.error('Warning: Stripe V3 was not loaded');
  }
}

// The PayPal account and currency the SDK was loaded for, by script id
const PAYPAL_SETUPS = {};

async function loadPaypal(params) {
  const { vault, currency, client_id, merchant_id } = params;
  const scriptId = params.namespace || 'paypal-sdk';
  const setup = [client_id, merchant_id || '', currency || ''].join(':');

  // Markets: a cart in another market pays through that market's PayPal
  // merchant and in its currency, and the SDK takes one of each per load. An
  // SDK swell-js loaded for another account or currency is loaded again
  if (PAYPAL_SETUPS[scriptId] && PAYPAL_SETUPS[scriptId] !== setup) {
    document.getElementById(scriptId)?.remove();
    delete window[params.namespace || 'paypal'];
    delete PAYPAL_SETUPS[scriptId];
  }

  if (!window[params.namespace || 'paypal']) {
    const paypalParams = {
      currency,
      'client-id': client_id,
      commit: false,
    };

    if (vault) {
      paypalParams.vault = vault;
    }

    if (merchant_id) {
      // paypal express and ppcp onboarded
      paypalParams['merchant-id'] = merchant_id;
      paypalParams.intent = 'authorize';
    } else {
      // ppcp progressive
      paypalParams.intent = 'capture';
    }

    const urlSearchParams = new URLSearchParams(paypalParams).toString();

    await loadScript(
      scriptId,
      `https://www.paypal.com/sdk/js?${urlSearchParams}`,
      {
        'data-partner-attribution-id': 'SwellCommerce_SP',
        ...(params.namespace && { 'data-namespace': params.namespace }),
      },
    );
    PAYPAL_SETUPS[scriptId] = setup;
  }

  if (!window[params.namespace || 'paypal']) {
    console.error('Warning: PayPal was not loaded');
  }
}

async function loadApple() {
  if (!window.ApplePaySession) {
    await loadScript(
      'apple-pay',
      'https://applepay.cdn-apple.com/jsapi/1.latest/apple-pay-sdk.js',
    );
  }

  if (!window.ApplePaySession) {
    console.error('Warning: Apple Pay was not loaded');
  }
}

async function loadGoogle() {
  if (!window.google) {
    await loadScript('google-pay', 'https://pay.google.com/gp/p/js/pay.js');
  }

  if (!window.google) {
    console.error('Warning: Google was not loaded');
  }
}

async function loadBraintree() {
  if (!window.braintree) {
    await loadScript(
      'braintree-web',
      `https://js.braintreegateway.com/web/${BRAINTREE_VERSION}/js/client.min.js`,
    );
  }

  if (!window.braintree) {
    console.error('Warning: Braintree was not loaded');
  }
}

async function loadBraintreePaypal(params) {
  if (!window[params.namespace || 'paypal']) {
    const { currency, client_id, merchant_id } = params;
    const paypalParams = {
      currency,
      'client-id': client_id,
      'merchant-id': merchant_id,
      commit: false,
      vault: true,
    };
    const urlSearchParams = new URLSearchParams(paypalParams).toString();

    await loadScript(
      params.namespace || 'braintree-paypal-sdk',
      `https://www.paypal.com/sdk/js?${urlSearchParams}`,
      params.namespace ? { 'data-namespace': params.namespace } : {},
    );
  }

  if (!window[params.namespace || 'paypal']) {
    console.error('Warning: Braintree PayPal was not loaded');
  }
}

async function loadBraintreePaypalCheckout() {
  if (window.braintree && !window.braintree.paypalCheckout) {
    await loadScript(
      'braintree-web-paypal-checkout',
      `https://js.braintreegateway.com/web/${BRAINTREE_VERSION}/js/paypal-checkout.min.js`,
    );
  }

  if (window.braintree && !window.braintree.paypalCheckout) {
    console.error('Warning: Braintree PayPal Checkout was not loaded');
  }
}

async function loadBraintreeGoogle() {
  if (window.braintree && !window.braintree.googlePayment) {
    await loadScript(
      'braintree-google-payment',
      `https://js.braintreegateway.com/web/${BRAINTREE_VERSION}/js/google-payment.min.js`,
    );
  }

  if (window.braintree && !window.braintree.googlePayment) {
    console.error('Warning: Braintree Google Payment was not loaded');
  }
}

async function loadBraintreeApple() {
  if (window.braintree && !window.braintree.applePay) {
    await loadScript(
      'braintree-apple-payment',
      `https://js.braintreegateway.com/web/${BRAINTREE_VERSION}/js/apple-pay.min.js`,
    );
  }

  if (window.braintree && !window.braintree.applePay) {
    console.error('Warning: Braintree Apple Payment was not loaded');
  }
}

async function loadAmazonCheckout() {
  if (!window.amazon) {
    await loadScript(
      'amazon-checkout',
      'https://static-na.payments-amazon.com/checkout.js',
    );
  }

  if (!window.amazon) {
    console.error('Warning: Amazon Checkout was not loaded');
  }
}

async function loadSezzleCheckout() {
  if (!window.Checkout) {
    await loadScript(
      'sezzle-sdk',
      'https://checkout-sdk.sezzle.com/express_checkout.min.js',
    );
  }

  if (!window.Checkout) {
    console.error('Warning: Sezzle Checkout was not loaded');
  }
}

export default async function loadScripts(scripts) {
  if (!scripts) {
    return;
  }

  for (const script of scripts) {
    let scriptId = script;
    let scriptParams;

    if (isObject(script)) {
      scriptId = script.id;
      scriptParams = script.params;
    }

    const scriptHandler = SCRIPT_HANDLERS[scriptId];

    if (!isFunction(scriptHandler)) {
      console.error(`Unknown script ID: ${scriptId}`);
      continue;
    }

    await scriptHandler(scriptParams);
  }

  // Wait until the scripts are fully loaded.
  // Some scripts don't work correctly in Safari without this.
  await new Promise((resolve) => setTimeout(resolve, 1000));
}

import swell from 'swell-js';
import type {
  Cart,
  Consent,
  ConsentCamel,
  Product,
  PublicConfig,
  ShipmentRating,
  ShipmentService,
  SwellClient,
} from 'swell-js';

swell.init('store', 'pk_test');

export const client: SwellClient = swell.create('store', 'pk_test');
export const product: Product | null = null;
export const cart: Cart | null = null;
export const price: string = swell.currency.format(10);
export const removed: Promise<object> = client.functions.delete('app', 'fn');

// @ts-expect-error A missing product resolves to null.
export const found: Promise<Product> = client.products.get('id');
export const services: Promise<ShipmentService[] | undefined> = client.cart
  .getShippingRates()
  .then((rating) => rating?.services);
// @ts-expect-error A cart without a shipping country or shippable items has a null rating.
export const rated: Promise<ShipmentRating | undefined> =
  client.cart.getShippingRates();
// @ts-expect-error A cart response may omit the rating.
export const rating: Promise<ShipmentRating | null> =
  client.cart.getShippingRates();

const config: PublicConfig = {
  storeId: 'store',
  publicKey: 'pk_test',
  headers: { 'Swell-Storefront-Id': 'storefront' },
  locale: 'en-US',
  attribution: 'wait',
};
// @ts-expect-error attribution is 'auto', 'wait' or 'off'.
swell.init('store', 'pk_test', { attribution: false });
swell.create(config.storeId, config.publicKey, {
  ...config,
  setCookie(_name, _value, options) {
    const expires: string | number | boolean | Date | undefined = options?.expires;
    void expires;
  },
});
client.setCookie('swell-session', 'value', { secure: true, 'max-age': 60, expires: new Date() });
// @ts-expect-error Public config cannot contain callbacks.
const invalidConfig: PublicConfig = { ...config, getCookie: () => undefined };
void invalidConfig;
const serverCart = swell.create('store', 'pk_test', { isCartAbsent: () => true }).cart;
serverCart.clearCache();
export const refreshed: Promise<Cart | null> = serverCart.get();
// @ts-expect-error Request-local proof stays out of serializable config.
const leakedProof: PublicConfig = { ...config, isCartAbsent: () => true };
void leakedProof;

// Consent: answers and the result follow the client's case
export const consent: Promise<Consent> = client.consent.set({
  marketing: true,
  sale_of_data: false,
});
// @ts-expect-error A choice is required.
void client.consent.set();
// @ts-expect-error An empty object contains no choices.
void client.consent.set({});
// @ts-expect-error A snake_case client passes sale_of_data.
void client.consent.set({ saleOfData: false });
const camelClient: SwellClient<'camel'> = swell.create('store', 'pk_test', {
  useCamelCase: true,
});
export const consentCamel: Promise<ConsentCamel> = camelClient.consent.set({
  saleOfData: false,
});
// @ts-expect-error A camelCase client also requires a choice.
void camelClient.consent.set({});
export const saleOfData: Promise<boolean> = camelClient.consent
  .set({ analytics: false })
  .then((result) => result.effective.saleOfData && result.saleOfData !== null);
// @ts-expect-error A camelCase client gets saleOfData back.
void camelClient.consent.set({ analytics: false }).then((result) => result.sale_of_data);
export const taxCode: Promise<string | undefined> = camelClient.cart
  .getShippingRates()
  .then((rating) => rating?.services?.[0]?.taxCode);

export const variantStock: Promise<Product['stock_status']> = client.products
  .get('id')
  .then((item) => item?.variants?.results[0]?.stock_status);
export const variantStockCamel: Promise<Product['stock_status']> = camelClient.products
  .get('id')
  .then((item) => item?.variants?.results[0]?.stockStatus);

// A Turnstile token goes with the order, in the client's case
void client.cart.submitOrder({ captcha_token: 'token' });
void camelClient.cart.submitOrder({ captchaToken: 'token' });
void client.cart.submitOrder();
// @ts-expect-error A snake_case client passes captcha_token.
void client.cart.submitOrder({ captchaToken: 'token' });

// Markets: moving the cart answers its changes, in the client's case
export const marketMessage: Promise<string | undefined> = client.cart
  .changeMarket('ca', { preview: true })
  .then((result) => result?.$market_changes?.message);
export const marketChangesCamel: Promise<object[] | undefined> = camelClient.cart
  .changeMarket('ca')
  .then((result) => result?.$marketChanges?.changes);
void client.cart.cancelPayment();

import { createClient } from 'swell-js/storefront';
import { withPayments } from 'swell-js/payments';

// Same static type as the public projection from @swell/apps-sdk.
declare const projected: PublicConfig;
const fixed = createClient(projected, { transport: { type: 'swell-js-5' } });
export const fixedCart: Promise<Cart | null> = fixed.cart.get();
// @ts-expect-error A fixed client is replaced by disposing it.
fixed.init('other', 'pk');
// @ts-expect-error Providers are imported separately.
fixed.payment.methods();
const camel = createClient(projected, { transport: { type: 'swell-js-5' }, useCamelCase: true });
export const camelPayments = withPayments(camel);
export const camelResult: Promise<ConsentCamel> = camelPayments.consent.set({ saleOfData: false });
camelPayments.payment.createElements({});
// Markets: a card saved on a business entity's own Stripe account
void camelPayments.payment.setupPaymentMethod({
  card: {
    publishableKey: 'pk_test_ca',
    getSetupIntent: async () => ({ client_secret: 'seti', publishable_key: 'pk_test_ca' }),
  },
});
// @ts-expect-error The camelCase client only accepts the camelCase input name.
camelPayments.consent.set({ sale_of_data: false });
// @ts-expect-error The factory requires a transport.
createClient(projected, {});
// @ts-expect-error A shopper credential belongs on the transport.
createClient({ ...projected, session: 'shopper' }, { transport: { type: 'swell-js-5' } });

// @ts-expect-error Public headers carry the storefront ID only.
createClient({ ...projected, headers: { 'X-Session': 'private' } }, { transport: { type: 'swell-js-5' } });

declare const saveCookie: (key: string, value: string) => void;
createClient(projected, { transport: { type: 'swell-js-5', setCookie: saveCookie } });
// @ts-expect-error The compatible transport reads its own writes synchronously.
createClient(projected, { transport: { type: 'swell-js-5', setCookie: async () => {} } });

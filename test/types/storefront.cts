import sf = require('swell-js/storefront');
import payments = require('swell-js/payments');
import type { Cart, StorefrontCartSeed } from 'swell-js';

declare const initialCart: StorefrontCartSeed | undefined;
const client = sf.createClient({ storeId: 'store', publicKey: 'pk' }, {
  transport: { type: 'swell-js-5' },
  initialCart,
});
const cart: Promise<Cart | null> = payments.withPayments(client).cart.get();
client.dispose();
void cart;

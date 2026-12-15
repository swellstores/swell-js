import sf = require('swell-js/storefront');
import payments = require('swell-js/payments');
import type { Cart } from 'swell-js';

const client = sf.createClient({ storeId: 'store', publicKey: 'pk' }, {
  transport: { type: 'swell-js-5' },
});
const cart: Promise<Cart | null> = payments.withPayments(client).cart.get();
client.dispose();
void cart;

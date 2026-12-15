// A storefront Worker using the built swell-js.
import swell from '../../dist/index.mjs';
import { createClient } from '../../dist/storefront.mjs';

export default {
  async fetch() {
    const warnings = [];
    console.warn = (...args) => warnings.push(args.join(' '));

    const client = swell.create('test', 'pk_test', { session: 'session-1' });
    const products = await client.products.list({ limit: 1 });
    await client.session.get();

    // In workerd, a request that outlasts the timeout rejects with the
    // timeout error
    const hanging = swell.create('test', 'pk_test', { timeout: 50 });
    const timeout = await hanging.get('/hang').then(
      () => null,
      (err) => ({ message: err.message, code: err.code }),
    );

    const storefront = createClient({ storeId: 'test', publicKey: 'pk_test' }, {
      transport: { type: 'swell-js-5', session: 'worker-session' },
    });
    const isolated = await storefront.products.list({ limit: 1 });
    storefront.dispose();
    return Response.json({ products, warnings, timeout, isolated });

  },
};

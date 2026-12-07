// A storefront Worker using the built swell-js.
import swell from '../../dist/index.mjs';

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

    return Response.json({ products, warnings, timeout });
  },
};

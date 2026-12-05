// A storefront Worker using the built swell-js.
import swell from '../../dist/index.mjs';

export default {
  async fetch() {
    const client = swell.create('test', 'pk_test');

    return Response.json(await client.products.list({ limit: 1 }));
  },
};

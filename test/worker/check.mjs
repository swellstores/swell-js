// Bundles a Worker that uses the built swell-js and runs it in workerd
// (Miniflare) without Node.js compatibility, with the store API stubbed.
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import commonjs from '@rollup/plugin-commonjs';
import resolve from '@rollup/plugin-node-resolve';
import { Miniflare } from 'miniflare';
import { rollup } from 'rollup';

const here = dirname(fileURLToPath(import.meta.url));

const bundle = await rollup({
  input: join(here, 'worker.mjs'),
  plugins: [resolve(), commonjs()],
});
const { output } = await bundle.generate({ format: 'es' });

const requests = [];
const mf = new Miniflare({
  modules: true,
  script: output[0].code,
  compatibilityDate: '2026-04-26',
  outboundService(request) {
    // Answers long after the client's timeout, so the check fails instead of
    // hanging when the timeout is missing. It doesn't show that workerd
    // aborts the fetch: src/api.test.js covers the abort.
    if (new URL(request.url).pathname === '/api/hang') {
      return new Promise((resolve) =>
        setTimeout(() => resolve(Response.json({})), 2000),
      );
    }

    requests.push(request);
    return Response.json(
      { results: [{ id: 'product' }], count: 1 },
      { headers: { 'X-Session': `session-${requests.length + 1}` } },
    );
  },
});

try {
  const response = await mf.dispatchFetch('https://storefront.test/');
  const body = await response.text();

  assert.equal(response.status, 200, body);

  const { products, warnings, timeout, isolated } = JSON.parse(body);

  assert.deepEqual(products.results, [{ id: 'product' }]);
  assert.deepEqual(isolated, products);
  assert.equal(requests.length, 3);
  assert.equal(
    requests[0].url,
    'https://test.swell.store/api/products?limit=1',
  );
  assert.equal(
    requests[0].headers.get('Authorization'),
    `Basic ${btoa('pk_test')}`,
  );
  // The token from the API replaces the session passed to create()
  assert.deepEqual(
    requests.map((request) => request.headers.get('X-Session')),
    ['session-1', 'session-2', 'worker-session'],
  );
  // The default setCookie can't keep the token outside a browser
  assert.equal(warnings.length, 2);
  assert.deepEqual(timeout, {
    message: 'Request timed out after 0.05 seconds',
    code: 'timeout',
  });

  console.log('swell-js works in workerd');
} finally {
  await mf.dispose();
}

import type { SwellClient } from './index.js';
import type { StorefrontClient } from './storefront.js';

/** Attaches payment providers to this client and returns the same object. */
export function withPayments<C extends 'snake' | 'camel'>(
  client: StorefrontClient<C>,
): StorefrontClient<C> & Pick<SwellClient<C>, 'payment'>;

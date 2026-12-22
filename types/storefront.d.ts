import type {
  InitOptions,
  PublicConfig,
  StorefrontCartSeed,
  SwellClient,
} from './index.js';

/** The serializable projection returned by getStorefrontConfig. */
export type StorefrontConfig = Pick<
  PublicConfig,
  'storeId' | 'publicKey' | 'url' | 'vaultUrl'
> & { headers?: { 'Swell-Storefront-Id'?: string } };

export type StorefrontTransport<C extends 'snake' | 'camel' = 'snake'> = Pick<
  InitOptions<C>,
  | 'session'
  | 'getCookie'
  | 'getCaptchaToken'
  | 'getCart'
  | 'updateCart'
  | 'isCartAbsent'
> & {
  type: 'swell-js-5';
  /** Synchronous persistence. The next read must see this write. */
  setCookie?: (
    ...args: Parameters<NonNullable<InitOptions<C>['setCookie']>>
  ) => void | undefined;
};

export type StorefrontOptions<C extends 'snake' | 'camel'> = Pick<
  InitOptions<C>,
  | 'locale'
  | 'currency'
  | 'attribution'
  | 'timeout'
  | 'previewContent'
  | 'analytics'
> & {
  transport: StorefrontTransport<C>;
  initialCart?: StorefrontCartSeed | undefined;
  useCamelCase?: boolean;
};

export type StorefrontClient<C extends 'snake' | 'camel' = 'snake'> = Omit<
  SwellClient<C>,
  'init' | 'auth' | 'payment'
> & { dispose(): void };

export function createClient(
  config: StorefrontConfig,
  options: StorefrontOptions<'camel'> & { useCamelCase: true },
): StorefrontClient<'camel'>;
export function createClient(
  config: StorefrontConfig,
  options: StorefrontOptions<'snake'> & { useCamelCase?: false },
): StorefrontClient<'snake'>;
export function createClient(
  config: StorefrontConfig,
  options: StorefrontOptions<'snake' | 'camel'>,
): StorefrontClient<'snake' | 'camel'>;

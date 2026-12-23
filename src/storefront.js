import createApi from './client';
import { getCookie, setCookie } from './cookie';

function checkFields(value, allowed, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new TypeError(`Expected ${label}`);
  for (const field of Object.keys(value)) {
    if (!allowed.includes(field))
      throw new TypeError(`Invalid ${label} field: ${field}`);
  }
}

function publicConfig(config) {
  checkFields(
    config,
    ['storeId', 'publicKey', 'url', 'vaultUrl', 'headers'],
    'public config',
  );
  for (const field of ['storeId', 'publicKey']) {
    if (typeof config[field] !== 'string' || !config[field].trim())
      throw new TypeError(`Invalid ${field}`);
  }
  if (config.url === undefined && /[\s/@:?#\\]/.test(config.storeId))
    throw new TypeError('Invalid storeId for the default store URL');
  for (const field of ['url', 'vaultUrl']) {
    if (config[field] === undefined) continue;
    const url = new URL(config[field]);
    if (
      typeof config[field] !== 'string' ||
      !['https:', 'http:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw new TypeError(`Invalid public config URL: ${field}`);
  }
  const headers = {};
  if (config.headers !== undefined) {
    if (
      !config.headers ||
      Object.prototype.toString.call(config.headers) !== '[object Object]'
    )
      throw new TypeError('Expected public storefront headers');
    for (const [name, value] of Object.entries(config.headers)) {
      if (
        name.toLowerCase() !== 'swell-storefront-id' ||
        typeof value !== 'string' ||
        !value.trim() ||
        /[\r\n]/.test(value)
      )
        throw new TypeError(`Invalid public config header: ${name}`);
      headers['Swell-Storefront-Id'] = value;
    }
  }
  return {
    url: config.url,
    vaultUrl: config.vaultUrl,
    headers: Object.freeze(headers),
  };
}

export function createClient(config, options = {}) {
  checkFields(
    options,
    [
      'transport',
      'initialCart',
      'useCamelCase',
      'attribution',
      'timeout',
      'locale',
      'currency',
      'previewContent',
      'analytics',
    ],
    'storefront options',
  );
  const { transport, ...clientOptions } = options;
  if (transport?.type !== 'swell-js-5')
    throw new TypeError('An explicit swell-js-5 transport is required');
  checkFields(
    transport,
    [
      'type',
      'getCookie',
      'setCookie',
      'session',
      'getCart',
      'updateCart',
      'getCaptchaToken',
      'isCartAbsent',
    ],
    'swell-js-5 transport',
  );
  const projected = publicConfig(config);
  const {
    getCookie: read = getCookie,
    setCookie: write = setCookie,
    session,
    getCart,
    updateCart,
    getCaptchaToken,
    isCartAbsent,
  } = transport;
  if (
    typeof read !== 'function' ||
    typeof write !== 'function' ||
    read.constructor?.name === 'AsyncFunction' ||
    write.constructor?.name === 'AsyncFunction'
  )
    throw new TypeError('swell-js-5 requires synchronous cookie handlers');

  if (session !== undefined && typeof session !== 'string')
    throw new TypeError('Invalid session');
  for (const hook of [getCart, updateCart, getCaptchaToken, isCartAbsent]) {
    if (hook !== undefined && typeof hook !== 'function')
      throw new TypeError('Expected a transport callback');
  }

  const lifetime = new AbortController();
  return createApi(
    config.storeId,
    config.publicKey,
    {
      ...projected,
      initialCart: undefined,
      ...clientOptions,
      session,
      getCart,
      updateCart,
      getCaptchaToken,
      isCartAbsent,
      getCookie:
        read === getCookie
          ? read
          : (name) => {
              const value = read(name);
              if (typeof value?.then === 'function') {
                Promise.resolve(value).catch(() => {});
                throw new TypeError(
                  'swell-js-5 requires synchronous cookie reads',
                );
              }
              return value;
            },
      setCookie: write === setCookie ? undefined : write,
    },
    lifetime,
  );
}

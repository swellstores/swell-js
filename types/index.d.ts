// Type definitions for swell-js
// Project: https://github.com/swellstores/swell-js#readme
// Thanks to contributor Gus Fune <https://github.com/gusfune>
// Credit Stackoverflow user ford04 for SnakeToCamelCase function
// https://stackoverflow.com/questions/60269936/typescript-convert-generic-object-from-snake-to-camel-case

import type {
  AccountCase,
  AddressCase,
  PasswordTokenInputCase,
} from './account/index.js';
import type { AttributeCase } from './attribute/index.js';
import type {
  CardCase,
  InputCreateTokenCase,
  TokenResponseCase,
} from './card/index.js';
import type { CartCase, CartItemCase } from './cart/index.js';
import type { CategoryCase } from './category/index.js';
import type { ConsentCase, ConsentInputCase } from './consent/index.js';
import type { ContentCase } from './content/index.js';
import type {
  SelectCurrencyReturnCase,
  EnabledCurrencyCase,
  FormatInputCase,
} from './currency/index.js';
import type { InvoiceCase } from './invoice/index.js';
import type { Locale } from './locale/index.js';
import type { OrderCase } from './order/index.js';
import type {
  ProductCase,
  FlexibleProductInputCase,
  PriceRange,
} from './product/index.js';

import type {
  InputPaymentElementCard,
  InputPaymentElementIdeal,
  InputPaymentElementPaypal,
  InputPaymentElementGoogle,
  InputPaymentElementApple,
  InputPaymentElementSezzle,
  InputPaymentRedirect,
  InputPaymentSetupCard,
  InputPaymentTokenizeCard,
  PaymentCase,
  PaymentSetupCard,
} from './payment/index.js';

import type { Settings } from './settings/index.js';
import type { ShipmentRatingCase } from './shipment_rating/index.js';
import type { SubscriptionCase } from './subscription/index.js';
import type { MakeCase } from './utils.js';

export type * from './account/index.js';
export type * from './attribute/index.js';
export type * from './billing/index.js';
export type * from './card/index.js';
export type * from './cart/index.js';
export type * from './category/index.js';
export type * from './consent/index.js';
export type * from './content/index.js';
export type * from './coupon/index.js';
export type * from './currency/index.js';
export type * from './discount/index.js';
export type * from './giftcard/index.js';
export type * from './invoice/index.js';
export type * from './locale/index.js';
export type * from './order/index.js';
export type * from './payment/index.js';
export type * from './product/index.js';
export type * from './promotion/index.js';
export type * from './purchase_link/index.js';
export type * from './refund/index.js';
export type * from './settings/index.js';
export type * from './shipment_rating/index.js';
export type * from './subscription/index.js';

export type SnakeToCamelCase<S> = S extends `${infer T}_${infer U}`
  ? `${T}${Capitalize<SnakeToCamelCase<U>>}`
  : S;

export type ConvertSnakeToCamelCase<T> = {
  [K in keyof T as SnakeToCamelCase<K>]: T[K];
};

export interface BaseModel {
  id?: string;
  date_created?: string;
  date_updated?: string;
}

export interface Query {
  limit?: number;
  page?: number;
  where?: Record<string, unknown>;
  expand?: string[] | string;
  search?: string;
  [key: string]: unknown;
}

export interface IncludeQuery {
  [key: string]: {
    url: string;
    data?: Query;
    params?: Query;
  };
}

export interface CartSummary {
  readonly id: string;
  readonly item_quantity: number;
}

/** From getStorefrontCartSeed on the request serving this document. */
export interface StorefrontCartSeed {
  readonly cart: CartSummary | null;
  readonly nonce: string;
  readonly binding: string;
  readonly apiUrl: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
}

export interface InitOptions<C extends 'snake' | 'camel' = 'snake'> {
  /** Hydrate a fresh client from this page's verified seed. Pass undefined to start unknown.
   * Validation runs asynchronously. A different shopper or destination requires a fresh cart read. */
  initialCart?: StorefrontCartSeed | undefined;
  /** For a fresh server client bound to one read-only request. Return true only
   * when its trusted adapter can prove this shopper has no cart access. Checked
   * in the cart queue. Any outgoing API request retires this proof.
   * Pass an explicit request token in `session`. A raw `headers['X-Session']`
   * makes the shopper ambiguous to the cart observer. */
  isCartAbsent?: () => boolean;
  currency?: string;
  key?: string;
  locale?: string;
  previewContent?: boolean;
  session?: string;
  store?: string;
  /**
   * Milliseconds before a request is aborted with a `timeout` error.
   * Defaults to 60000 for API requests and 20000 for card tokenization.
   */
  timeout?: number;
  useCamelCase?: boolean;
  url?: string;
  vaultUrl?: string;
  setCookie?: (
    key: string,
    value: string,
    options?: Record<string, string | number | boolean | Date>,
  ) => void;
  getCookie?: (key: string) => string | undefined;
  headers?: Record<string, string>;
  /** Read from the adapter's cart backend. A cart without an id has an unknown summary. */
  getCart?: () => Promise<CartCase[C] | null>;
  /**
   * The adapter owns operation ordering and may call client.cart.get().
   * When overriding `updateCart` you should throw an exception
   * if the server returns an error, instead of silently returning the error.
   * This is necessary for the correct processing of payment forms
   * and payment integrations such as Google Pay and Apple Pay.
   */
  updateCart?: (input: object) => Promise<CartCase[C] | null>;
  /**
   * Returns a captcha token to attach to create-intent requests. The host
   * owns the captcha widget and the token's lifecycle; swell-js only forwards
   * the resolved token. Reject (or throw) to abort the intent, e.g. when the
   * challenge times out or fails.
   */
  getCaptchaToken?: () => Promise<string | null | undefined>;
  /**
   * Called with the proof (`captcha_proof`) a create-intent request returns
   * when its captcha passed. Send it as `captcha_proof` with the order, for a
   * store that requires a CAPTCHA on orders, so the order needs no second
   * token. The proof is for one order of the same cart and expires in
   * minutes.
   */
  onCaptchaProof?: (proof: string) => void;
  /** Ad attribution, when the store captures it. Auto collects permitted
   * tagged landings after load. Wait defers collection until consent.set().
   * Off sends only explicit choices and omits the visitor header on ordinary
   * requests, whatever the store's setting. On a storefront Swell serves the
   * browser calls the page's origin, on any other page the store's API.
   */
  attribution?: 'auto' | 'wait' | 'off';
  /** Visit counts: the browser reports each page view (the first, and each
   * change of address of a single-page app) to the store's API, for the
   * store's visits and conversion rate. Swell keeps daily totals only and
   * nothing that names the shopper. `false` turns it off. Default `true`.
   */
  analytics?: boolean;
}

export interface InitOptionsCamel extends InitOptions<'camel'> {
  useCamelCase: true;
}

/** Serializable initialization options; applications expose only public values. */
export type PublicConfig<C extends 'snake' | 'camel' = 'snake'> = Omit<
  InitOptions<C>,
  | 'setCookie'
  | 'getCookie'
  | 'getCart'
  | 'updateCart'
  | 'initialCart'
  | 'isCartAbsent'
> & {
  storeId: string;
  publicKey: string;
};

export interface ResultsResponse<T> {
  count: number;
  limit: number;
  page: number;
  pages?: Record<
    number,
    {
      start: number;
      end: number;
    }
  >;
  page_count?: number;
  results: T[];
}

export type ResultsResponseCamel<T> = ConvertSnakeToCamelCase<
  ResultsResponse<T>
>;

// A Turnstile token, or the proof an intent with a passed CAPTCHA returned
// (see `onCaptchaProof`), for a store that requires a CAPTCHA to submit orders
type CaptchaInputCase = MakeCase<
  { captcha_token?: string; captcha_proof?: string },
  { captchaToken?: string; captchaProof?: string }
>;

// The proof an intent with a passed CAPTCHA carries
type CaptchaProofCase = MakeCase<
  { captcha_proof?: string },
  { captchaProof?: string }
>;

// Markets: what moving a cart to another market changed, for the shopper
type MarketChangesCase = MakeCase<
  {
    $market_changes: { market: string; changes: object[]; message?: string };
  },
  { $marketChanges: { market: string; changes: object[]; message?: string } }
>;

type ResultsResponseCase<T> = MakeCase<
  ResultsResponse<T>,
  ResultsResponseCamel<T>
>;

export interface Tax {
  id?: string;
  name?: string;
  amount?: number;
  priority?: number;
  rate?: number;
}

export interface ItemDiscount {
  id?: string;
  amount?: number;
}

export interface Image {
  caption?: string;
  file?: {
    content_type?: string;
    date_uploaded?: string;
    filename?: string;
    height?: number;
    length?: number;
    metadata?: object;
    md5?: string;
    private?: boolean;
    url?: string;
    width?: number;
  };
  id?: string;
}

export type ImageCamel = ConvertSnakeToCamelCase<Image>;

export interface SwellError {
  code: string;
  message: string;
}

export interface ServerError {
  error: SwellError;
}

export interface ErrorResponse {
  errors: Record<string, SwellError | undefined>;
}

export interface ProductQuery extends Query {
  category?: string;
  categories?: string[];
  $filters?: unknown;
}

export interface SwellClient<C extends 'snake' | 'camel' = 'snake'> {
  version: string;

  init(storeId: string, publicKey: string, options?: InitOptions<C>): void;

  account: {
    create(input: AccountCase[C]): Promise<AccountCase[C] | ErrorResponse>;

    login(
      user: string,
      password: string | PasswordTokenInputCase[C],
    ): Promise<AccountCase[C] | null>;

    logout(): Promise<unknown>;
    recover(input: object): Promise<AccountCase[C] | ErrorResponse>;

    /**
     * Emails the customer a link to the account portal of the hosted
     * checkout. Answers `{ success: true }` whether the account exists or not.
     */
    sendPortalLink(input: {
      email: string;
    }): Promise<{ success: boolean } | ErrorResponse>;

    update(input: AccountCase[C]): Promise<AccountCase[C] | ErrorResponse>;
    get(query?: object): Promise<AccountCase[C] | null>;

    listAddresses(
      input?: object,
    ): Promise<ResultsResponseCase<AddressCase[C]>[C]>;

    /** @deprecated use `listAddresses` instead */
    getAddresses(
      input?: object,
    ): Promise<ResultsResponseCase<AddressCase[C]>[C]>;

    createAddress(
      input: AddressCase[C],
    ): Promise<AddressCase[C] | ErrorResponse>;

    updateAddress(
      id: string,
      input: AddressCase[C],
    ): Promise<AddressCase[C] | ErrorResponse>;

    deleteAddress(id: string): Promise<AddressCase[C] | null>;

    listCards(query?: object): Promise<ResultsResponseCase<CardCase[C]>[C]>;
    /** @deprecated use `listCards` instead */
    getCards(query?: object): Promise<ResultsResponseCase<CardCase[C]>[C]>;
    createCard(input: CardCase[C]): Promise<CardCase[C] | ErrorResponse>;

    updateCard(
      id: string,
      input: CardCase[C],
    ): Promise<CardCase[C] | ErrorResponse>;

    deleteCard(id: string): Promise<CardCase[C] | null>;

    listOrders(query?: object): Promise<ResultsResponseCase<OrderCase[C]>[C]>;
    /** @deprecated use `listOrders` instead */
    getOrders(query?: object): Promise<ResultsResponseCase<OrderCase[C]>[C]>;
    getOrder(id: string): Promise<OrderCase[C] | null>;
  };

  attributes: {
    get(id: string, query?: object): Promise<AttributeCase[C] | null>;
    list(query?: object): Promise<ResultsResponseCase<AttributeCase[C]>[C]>;
  };

  card: {
    createToken(input: InputCreateTokenCase[C]): Promise<TokenResponseCase[C]>;
    validateCVC(code: string): boolean;
    validateExpiry(month: string, year: string): boolean;
    validateNumber(cardNumber: string): boolean;
  };

  cart: {
    /** Stable snapshot of unit count. Undefined is unknown, null is observed absence. */
    getSummary(): CartSummary | null | undefined;
    /** Fires on snapshot changes. The returned function unsubscribes. */
    subscribe(listener: () => void): () => void;
    /** Force the next built-in cart read to refresh the provider's cache. */
    clearCache(): void;
    get(): Promise<CartCase[C] | null>;
    update(input: object): Promise<CartCase[C] | null>;
    recover(input: string): Promise<CartCase[C]>;

    getSettings(): Promise<Settings>;
    getShippingRates(): Promise<ShipmentRatingCase[C] | null | undefined>;

    addItem(
      input: Partial<CartItemCase[C]>,
    ): Promise<CartCase[C] | ErrorResponse>;

    setItems(
      input: Partial<CartItemCase[C]>[],
    ): Promise<CartCase[C] | ErrorResponse>;

    removeItem(id: string): Promise<CartCase[C] | ErrorResponse>;

    updateItem(
      id: string,
      input: Partial<CartItemCase[C]>,
    ): Promise<CartCase[C] | ErrorResponse>;

    /**
     * Markets: moves the cart to another market; its currency, prices and
     * items follow. The answer carries `$market_changes` to show the shopper.
     * With `preview`, the API answers only `{ $market_changes }`, saves
     * nothing and the cart's state stays as it is
     */
    changeMarket(
      id: string,
      options?: { preview?: boolean },
    ): Promise<
      | (CartCase[C] & Partial<MarketChangesCase[C]>)
      | MarketChangesCase[C]
      | null
    >;

    /**
     * Markets: ends the lock a started payment puts on the cart's market and
     * currency, when the shopper abandons that payment
     */
    cancelPayment(): Promise<CartCase[C] | null>;

    applyCoupon(code: string): Promise<CartCase[C]>;
    removeCoupon(): Promise<CartCase[C]>;

    applyGiftcard(code: string): Promise<CartCase[C]>;
    removeGiftcard(id: string): Promise<CartCase[C]>;

    submitOrder(input?: CaptchaInputCase[C]): Promise<OrderCase[C]>;
    getOrder(checkoutId?: string): Promise<OrderCase[C]>;
  };

  categories: {
    get(id: string, query?: object): Promise<CategoryCase[C] | null>;
    list(query?: object): Promise<ResultsResponseCase<CategoryCase[C]>[C]>;
  };

  content: {
    get(
      type: string,
      id: string,
      query?: Query,
    ): Promise<ContentCase[C] | ResultsResponseCase<ContentCase[C]>[C]>;

    list(
      type: string,
      query?: Query,
    ): Promise<ResultsResponseCase<ContentCase[C]>[C]>;
  };

  currency: {
    format(amount: number, format?: FormatInputCase[C]): string;
    set(code?: string): EnabledCurrencyCase[C];
    get(): EnabledCurrencyCase[C];
    list(): EnabledCurrencyCase[C][] | Promise<EnabledCurrencyCase[C][]>;
    select(currency: string): Promise<SelectCurrencyReturnCase[C]>;
    selected(): string;
  };

  locale: {
    get(): Locale;
    set(code: string): Locale;
    list(): Locale[] | Promise<Locale[]>;
    select(locale: string): Promise<{ locale: string }>;
    selected(): string;
  };

  payment: {
    get(id: string): Promise<PaymentCase[C]>;
    methods(): Promise<object>;

    createElements(input: {
      card?: InputPaymentElementCard;
      ideal?: InputPaymentElementIdeal;
      paypal?: InputPaymentElementPaypal;
      google?: InputPaymentElementGoogle;
      apple?: InputPaymentElementApple;
      sezzle?: InputPaymentElementSezzle;
    }): Promise<void>;

    tokenize(input?: {
      card?: InputPaymentTokenizeCard;
      /** Without `createElements` iDEAL needs no element: the shopper picks the bank on the iDEAL page */
      ideal?: object;
      klarna?: object;
      bancontact?: object;
      paysafecard?: object;
      amazon?: object;
      /** Saferpay payment page; has no element, `tokenize` redirects */
      twint?: InputPaymentRedirect;
    }): Promise<void>;

    handleRedirect(input?: {
      card?: InputPaymentRedirect;
      ideal?: InputPaymentRedirect;
      paysafecard?: InputPaymentRedirect;
      klarna?: InputPaymentRedirect;
      bancontact?: InputPaymentRedirect;
      amazon?: InputPaymentRedirect;
      twint?: InputPaymentRedirect;
    }): Promise<void>;

    /**
     * Saves a card without a cart. Stripe mounts the Payment Element, and
     * `confirm()` confirms the SetupIntent from `getSetupIntent` with 3-D Secure
     * in Stripe's window. Any other card gateway has no fields to mount:
     * `confirm(fields)` tokenizes the host's fields through `card.createToken`.
     * Quickpay, Saferpay and ConvesioPay reject with `code: 'unsupported_gateway'`.
     * `destroy()` removes the mounted fields; it does nothing for the host's own fields.
     */
    setupPaymentMethod(input: { card: InputPaymentSetupCard }): Promise<{
      confirm(fields?: InputCreateTokenCase[C]): Promise<PaymentSetupCard>;
      destroy(): void;
    }>;

    authenticate(id: string): Promise<object | { error: Error }>;
    resetAsyncPayment(id: string): Promise<object>;

    /**
     * Redirects to the gateway when a submitted order waits for an
     * asynchronous payment; resolves `true` after starting the redirect
     */
    handleAsyncRedirect(order: object): Promise<boolean>;

    /**
     * The gateway's intent, with `captcha_proof` (`captchaProof` in camel
     * case) when its captcha passed; see `onCaptchaProof`
     */
    createIntent(input: {
      gateway: string;
      intent: object;
    }): Promise<object & CaptchaProofCase[C]>;

    updateIntent(input: { gateway: string; intent: object }): Promise<object>;

    authorizeGateway(input: {
      gateway: string;
      params?: object;
    }): Promise<object>;
  };

  products: {
    categories(products: FlexibleProductInputCase[C]): CategoryCase[C][];

    filters(products: FlexibleProductInputCase[C], options?: object): object[];

    filterableAttributeFilters(
      products: ProductCase[C][],
      options?: object,
    ): Promise<object[]>;

    get(id: string, query?: ProductQuery): Promise<ProductCase[C] | null>;
    list(query?: ProductQuery): Promise<ResultsResponseCase<ProductCase[C]>[C]>;
    priceRange(product: FlexibleProductInputCase[C]): PriceRange;

    attributes(products: FlexibleProductInputCase[C]): AttributeCase[C][];

    variation(
      product: ProductCase[C],
      options: object,
      purchaseOption?: object,
    ): ProductCase[C];
  };

  settings: {
    get(
      id?: string,
      defaultValue?: string | number | Settings,
    ): Settings | Promise<Settings>;

    refresh(): Promise<Settings>;
    getCurrentLocale(): string;
    getStoreLocale(): string;
    getStoreLocales(): Locale[];
    load(): Promise<void>;

    menus(id?: string, defaultValue?: unknown): Settings | Promise<Settings>;

    payments(
      id?: string,
      defaultValue?: string | number | Settings,
    ): Settings | Promise<Settings>;

    subscriptions(
      id?: string,
      defaultValue?: string | number | Settings,
    ): Settings | Promise<Settings>;

    session(
      id?: string,
      defaultValue?: string | number | Settings,
    ): Settings | Promise<Settings>;
  };

  subscriptions: {
    create(input: object): Promise<SubscriptionCase[C] | ErrorResponse>;

    update(
      id: string,
      input: object,
    ): Promise<SubscriptionCase[C] | ErrorResponse>;

    list(query?: object): Promise<ResultsResponseCase<SubscriptionCase[C]>[C]>;
    get(id: string, query?: object): Promise<SubscriptionCase[C] | null>;

    addItem(
      id: string,
      input: object,
    ): Promise<SubscriptionCase[C] | ErrorResponse>;

    setItems(
      id: string,
      input: object[],
    ): Promise<SubscriptionCase[C] | ErrorResponse>;

    updateItem(
      id: string,
      itemId: string,
      input: object,
    ): Promise<SubscriptionCase[C] | ErrorResponse>;

    removeItem(
      id: string,
      itemId: string,
    ): Promise<SubscriptionCase[C] | ErrorResponse>;
  };

  invoices: {
    get(id: string, query?: object): Promise<InvoiceCase[C] | null>;
    list(query?: object): Promise<ResultsResponseCase<InvoiceCase[C]>[C]>;
  };

  session: {
    get(): Promise<Record<string, unknown>>;
    getCookie(): string | undefined;
    setCookie(value: string): void;
  };

  events: {
    /**
     * Reports what the shopper looks at, for the store's own marketing: a
     * product (`product_id`, `variant_id`), a category (`category_id`), a
     * search (`query`) or anything else (`custom`, with a `name` and `data`),
     * with the page's `url` (the current page by default).
     * The store keeps it only when the shopper's consent allows marketing.
     */
    track(
      type: 'product_viewed' | 'category_viewed' | 'searched' | 'custom',
      data?: Record<string, unknown>,
    ): Promise<{ success: boolean } | ErrorResponse>;
  };

  consent: {
    /**
     * Records the shopper's consent for attribution. Call it from the
     * storefront's consent banner. Supply at least one boolean purpose.
     * Purposes left out stay as they are.
     * Sends the choice alone, then, on an ad landing, the landing the answer
     * allows (not with `attribution: 'off'`). Browser only: it calls the
     * storefront's own origin when Swell serves it, or the store's API host
     * on a headless storefront. Resolves with `saved: false` when Swell
     * records nothing for the request, and rejects when the write isn't
     * confirmed.
     */
    set(consent: ConsentInputCase[C]): Promise<ConsentCase[C]>;
  };

  functions: {
    request<T>(
      method: string,
      appId: string,
      functionName: string,
      data?: unknown,
      options?: unknown,
    ): Promise<T>;

    get(
      appId: string,
      functionName: string,
      data?: unknown,
      options?: unknown,
    ): Promise<object | null>;

    put(
      appId: string,
      functionName: string,
      data?: unknown,
      options?: unknown,
    ): Promise<object>;

    post(
      appId: string,
      functionName: string,
      data?: unknown,
      options?: unknown,
    ): Promise<object>;

    delete(
      appId: string,
      functionName: string,
      data?: unknown,
      options?: unknown,
    ): Promise<object>;
  };

  utils: {
    get: typeof import('lodash-es').get;
    set: typeof import('lodash-es').set;
    uniq: typeof import('lodash-es').uniq;
    find: typeof import('lodash-es').find;
    round: typeof import('lodash-es').round;
    pick: typeof import('lodash-es').pick;
    findIndex: typeof import('lodash-es').findIndex;
    cloneDeep: typeof import('lodash-es').cloneDeep;
    toNumber: typeof import('lodash-es').toNumber;
    toLower: typeof import('lodash-es').toLower;
    isEqual: typeof import('lodash-es').isEqual;
    isEmpty: typeof import('lodash-es').isEmpty;
    merge: typeof import('deepmerge');

    map<T, R>(arr: T[], mapper: (item: T) => R): R[];

    reduce<T, R>(
      arr: T[],
      reducer: (acc: R, item: T, index: number) => R,
      init: R,
    ): R;

    toSnake<T, R>(obj: T): R;
    toCamel<T, R>(obj: T): R;
    snakeCase(str: string): string;
    camelCase(str: string): string;
    trimStart(str: string): string;
    trimBoth(str: string): string;
    trimEnd(str: string): string;
    stringifyQuery(query: object): string;
    base64Encode(input: string): string;
  };

  // Backward compatible functions

  auth: SwellClient<C>['init'];

  request<T>(
    method: string,
    url: string,
    id?: string,
    data?: unknown,
    options?: unknown,
  ): Promise<T>;

  get<T>(url: string, query?: Query): Promise<T>;
  put<T>(url: string, data?: unknown): Promise<T>;
  post<T>(url: string, data?: unknown): Promise<T>;

  delete<T>(url: string, data?: unknown): Promise<T>;

  getCookie(key: string): string | undefined;
  setCookie(
    key: string,
    value: string,
    options?: Record<string, string | number | boolean | Date>,
  ): void;
}

export interface SwellClientDefault<C extends 'snake' | 'camel'>
  extends SwellClient<C> {
  create<C extends 'snake' | 'camel' = 'snake'>(
    store?: string,
    key?: string,
    options?: InitOptions<C>,
  ): SwellClient<C>;

  create(
    store?: string,
    key?: string,
    options?: InitOptionsCamel,
  ): SwellClient<'camel'>;

  default: SwellClientDefault<'snake'>;
}

declare const swell: SwellClientDefault<'snake'>;

export default swell;

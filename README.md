# Swell.js - Headless ecommerce storefront SDK

Universal JavaScript client for Swell's Frontend API, providing client-safe access to store and customer data. You can use it in JAMstack or SSR apps to:

- Fetch products, categories, store settings, nav menus, and custom content
- Create, recover, and update shopping carts
- Build custom checkout and subscription flows
- Authenticate customers and allow them to edit account details, orders, and subscriptions
- Resolve linked content to dynamically generate page URLs
- Format prices in the store's currency

> This SDK implements a subset of operations available in Swell's [Backend API](https://developers.swell.is/backend-api/) and is authorized with a public key + session token, making it safe to use in any context. You should only use the Backend API server-side, and keep your secret keys stored as environment variables.

**About Swell**

[Swell](https://www.swell.is) is an ecommerce platform with subscriptions and B2B pricing built in. Run your store on a Swell theme, or [go headless](https://www.swell.is/headless-commerce) with its APIs.

## On a server

`swell.init()` sets up one client for the whole process, so on a server all requests would share one shopper's session and cart. Create a client for each request with `swell.create()` and give it that request's cookies:

```js
import swell from 'swell-js';

// `cookies` is the framework's cookie store for the current request
const client = swell.create('<store-id>', '<public-key>', {
  getCookie: (name) => cookies.get(name)?.value,
  setCookie: (name, value) =>
    cookies.set(name, value, { path: '/', sameSite: 'lax', maxAge: 604800 }),
});
```

Without these handlers the client can't save the session token the API returns, so every call starts a new session with an empty cart, and the client warns once. Catalog reads need no session. Rules for render passes, caching and static pages: [Clients and sessions](https://github.com/swellstores/skills/blob/main/skills/swell-frontend-api/references/clients-sessions.md).

For observed reads through the built-in Storefront API on the server, pass an explicit shopper token in the `session` option. Supplying `X-Session` through `headers` makes the credential source ambiguous to the observer and the read rejects with `cart_session_changed`. A read-only adapter can pass `isCartAbsent()` on a fresh client to confirm that the current request has no cart access.

## A client for one storefront

Import `createClient` from `swell-js/storefront`. Pass the public configuration from `getStorefrontConfig(verified)` in `@swell/apps-sdk`. Its fields are `storeId`, `publicKey`, optional `url` and `vaultUrl`, and the optional `Swell-Storefront-Id` header. Pass the current page's cart seed and runtime options separately.

```js
import { createClient } from 'swell-js/storefront';

const client = createClient(config, {
  transport: { type: 'swell-js-5' },
  initialCart,
});

// Load payment providers when the shopper opens a payment form.
const { withPayments } = await import('swell-js/payments');
const checkout = withPayments(client);
```

The 5.x transport uses the existing Storefront API and browser cookie behavior. On the server create a client per request and supply synchronous `getCookie` and `setCookie` handlers on the transport. An explicit `session`, cart hooks, CAPTCHA callback and request-local `isCartAbsent` proof also belong on the transport. A setter must finish persistence before returning. Options such as `useCamelCase`, `locale` and `attribution` belong alongside `transport`. Per-call options can override locale, currency, case, timeout and ordinary request headers.

Both imports use the same cart. Native payment reads wait for preceding native cart writes. Call `client.dispose()` before replacing a client when switching store, environment or shopper. This retires queued SDK requests, drops late results and fences the SDK's cookie writer. A write already received by the store can still complete. Custom hooks own the work they dispatch to their provider.

Use `client.cart.getSummary()` to render the item count and `client.cart.subscribe(listener)` to update it. Neither call fetches the cart. A verified `initialCart` can supply the first count. A summary of `null` means there is no cart. When it is `undefined`, the count is unknown. If a write loses its response, call `await client.cart.get()` to check what the store saved before offering a retry. Repeating the write automatically can add the item twice.

## Custom cart providers

`getCart` and `updateCart` use the adapter's own ordering. An `updateCart` hook can call `client.cart.get()` after saving. A read from another component may finish while the update is pending. Subscribing to the cart count preserves this behavior. When overlapping operations leave the resulting count uncertain, `cart.getSummary()` returns `undefined` until a later cart response confirms it.

## Checkout payments

Besides `createElements`, `tokenize` and `handleRedirect` (see the documentation), `swell.payment` offers helpers a checkout page needs:

- `tokenize({ card: { createIntent: false } })` stores a Stripe card without authorizing it now. `tokenize({ card: { paymentMethod: 'pm_…' } })` authorizes a Stripe card the shopper already has (a saved card, a wallet's payment method) with an intent and 3-D Secure, like a new card, before the order is submitted. Both reuse the cart's intent while it still matches the card and amount.
- Saferpay card and TWINT (`twint`) redirect to the Saferpay payment page from `tokenize` and come back through `handleRedirect`; iDEAL returns through `handleRedirect({ ideal })` too.
- Stripe iDEAL needs no element: `tokenize({ ideal: {} })` without `createElements` redirects to the iDEAL page, where the shopper picks the bank, and returns through `handleRedirect({ ideal })`.
- `handleAsyncRedirect(order)` sends the shopper to the gateway when a submitted order waits for an asynchronous payment.
- `setupPaymentMethod({ card })` saves a card without a cart, e.g. for an account page. On Stripe it mounts the Payment Element in setup mode with the store currency, and `confirm()` calls the host's required `getSetupIntent()` for `{ client_secret }` and confirms that SetupIntent with 3-D Secure. Any other card gateway mounts nothing: `confirm(fields)` tokenizes the host's own card fields through `card.createToken`. Both resolve `{ gateway, token, brand, last4, exp_month, exp_year }` for the host to save (Stripe adds `test: true` outside live mode); a Stripe error keeps its `code`, `type` and `decline_code`. `destroy()` removes the mounted fields, e.g. when the host's effect re-runs; it does nothing for the host's own fields. Quickpay, Saferpay and ConvesioPay reject with `code: 'unsupported_gateway'`.
- Stripe card and iDEAL can render through the Stripe [Payment Element](https://docs.stripe.com/payments/payment-element) instead of the split elements: pass `paymentElement: true` to both `createElements` and `tokenize`. Stripe draws the whole form (fields, labels, errors) and takes its look from `appearance` ([Appearance API](https://docs.stripe.com/elements/appearance-api)). The element mounts into `#payment-element` unless `elementId` is set; `options` go to `elements.create('payment')` over the defaults `layout: 'tabs'`, `fields.billingDetails: 'never'` (billing details come from the cart) and no Apple Pay / Google Pay. `tokenize` re-reads the cart and updates the amount before `elements.submit()`, so a changed cart total needs no extra call.

```js
const card = {
  paymentElement: true,
  appearance: {
    theme: 'stripe',
    labels: 'floating',
    variables: { colorPrimary: '#111' },
  },
  elementId: 'card-payment-element',
  onChange: (event) => setComplete(event.complete),
  onSuccess: () => submitOrder(),
  onError: (error) => showError(error.message),
};

await swell.payment.createElements({ card });
// on "Pay": validates, creates the PaymentMethod and the intent, stores them on the cart
await swell.payment.tokenize({ card });

// iDEAL: the same flag; tokenize redirects to the bank and returns through handleRedirect({ ideal })
await swell.payment.createElements({
  ideal: {
    paymentElement: true,
    appearance,
    elementId: 'ideal-payment-element',
  },
});
```

## Ad attribution

Ad attribution needs no option in `init()`: the merchant turns it on in the dashboard, and swell-js follows the store's setting. Use the same swell-js release in the browser and on the server. On the server, supply cookie adapters for each shopper's request, so cart requests carry the shopper's visitor.

```js
const browser = swell.create(storeId, publicKey);
const server = swell.create(storeId, publicKey, { getCookie, setCookie });
```

Where the browser sends consent depends on who serves the page.

| Page | Visitor cookie | Browser consent endpoint |
| --- | --- | --- |
| A storefront Swell serves | `swell-visitor`, set by Swell | `/api/session/consent` on the page’s origin |
| Any other page (a headless storefront) | `swell-visitor-<store>`, set by swell-js after the API issues a token | `/api/session/consent` on the store’s public API, with browser credentials omitted |

swell-js knows a page Swell serves by the `swell-attribution` entry Swell adds to the page's `Server-Timing`. Where the browser hides the entry from scripts (Safari before 16.4, some browsers over plain HTTP), it still recognizes the API's own origin and the store's `<store>--<storefront>` hosts; a custom domain is then treated as a headless page. The entry also says whether the store captures attribution: with `swell-attribution;desc=off`, swell-js makes no attribution request and sends no `X-Visitor` header until Swell saves a choice of the banner. The entry describes the store, never the shopper, and can stay behind the store's setting for a few minutes, or for as long as a cache keeps the page.

Call `browser.consent.set({ analytics, marketing, sale_of_data })` from the banner, with at least one boolean choice. Omitted purposes keep their stored values. The promise:

- resolves with `saved: true` when Swell stored the choice, an unchanged choice included;
- resolves with `saved: false, capture: false` when Swell records nothing for the request: the store has disabled capture, the page is on the store's custom domain, or the request comes from a crawler;
- rejects when the write isn't confirmed: let the shopper retry the choice. An empty choice rejects with a `TypeError` before any request.

After a saved choice, swell-js sends the landing that the choice allows by itself, in the background. Browser tabs are not coordinated: a landing sent while another tab saves a refusal can reach Swell before the refusal does.

The optional `attribution` setting controls collection.

- **`auto`** (default) collects after page load, on pages with an ad tag only. On a headless page, swell-js first asks for the store's capture and consent rule, without cookies, session, visitor or referrer, and for the stored choice of a known visitor. A failed check or a missing visitor record pauses collection. On a page Swell serves, Swell applies the rule at the page's origin.
- **`wait`** defers collection until the banner supplies an explicit choice on this document. Use this when the banner restores a saved preference.
- **`off`** sends explicit choices only, whatever the store's setting: no landing, no rule request and no `X-Visitor` header on regular requests.

A headless landing with analytics permission includes the origin, path, five standard UTM tags, origin and path of an external referrer, and click ID names. Marketing permission adds click ID values and supported advertising cookies. The headless visitor cookie lasts 90 days after a write.

## Visit counts

In the browser, swell-js reports each page view to the store's API, so the store's dashboard can show its visits, top pages, traffic sources and conversion rate. It reports the first page once it is shown, and each change of address a single-page app makes with `history.pushState` or back and forward. A change of the query alone, such as a filter, is not a new view.

A report holds the page's address, the previous page and whether the shopper has items in a cart. Swell adds it to daily totals per storefront and keeps nothing that names the shopper, so no cookie or consent is involved. Nothing is sent on the server, inside a frame, or on a page Wave serves, which reports its own views.

To turn it off, for example when the storefront counts visits with its own analytics:

```js
swell.init(storeId, publicKey, { analytics: false });
// or, per storefront or request:
createClient(config, { transport, analytics: false });
```

## Deprecated

- `swell.app` (app components rendered by swell-js) is deprecated and will be removed in the next major version. Apps render their components through [`@swell/apps-sdk/components`](https://www.npmjs.com/package/@swell/apps-sdk) instead; hosted checkout mounts payment components at the place `checkout.payment.methods`.

## Documentation

📖 [**View Swell.js Documentation**](https://developers.swell.is/frontend-api/)

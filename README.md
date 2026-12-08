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

Swell marks each storefront page it serves with a `Server-Timing` entry: `swell-attribution;desc=on` when the store captures attribution, `swell-attribution;desc=off` when it doesn't. swell-js reads the entry from the page's navigation timing. With `off` it makes no attribution request of its own and sends no `X-Visitor` header until the gateway saves a choice of the banner. The entry can come without `desc`, when the gateway serves the page before it has read the store's setting: swell-js then acts as with `on`, and the gateway answers its call with the setting. The entry describes the store, never the shopper, and a cached page can carry it for a few minutes after the merchant changes the setting.

Safari exposes `Server-Timing` to scripts from 16.4, and some browsers only on HTTPS pages. Without the entry, swell-js still recognizes the API's own origin and the store's `<store>--<storefront>` hosts beside it. On any other page, a custom domain included, it calls the store's API as a headless storefront does, with the visitor of Swell's cookie.

The browser and the server read the visitor token the same way: `swell-visitor-<store>` first, otherwise `swell-visitor`. A headless storefront upgraded from swell-js 5.11 or 5.12 therefore keeps its `swell-visitor` cookie until the API issues a token for the store. A token the store doesn't know pauses automatic collection until the shopper makes a choice.

Two stores on one origin each keep their own `swell-visitor-<store>` cookie, but share the name `swell-visitor`. A store without its own cookie sends that token in `X-Visitor` with its consent calls and, unless `attribution: 'off'`, with cart requests. The other store's record is never read or changed: the token names a visitor in each store apart. A choice of the shopper starts this store's own record under the token, with the purposes it leaves out denied.

Call `browser.consent.set({ analytics, marketing, sale_of_data })` from the banner. Pass at least one boolean choice. An empty choice rejects locally with a `TypeError`. The promise resolves with `saved: true` when the gateway confirms the choice, including an unchanged choice. A pending landing response does not delay this confirmation. It resolves with `saved: false, capture: false` when Swell records nothing for the request: the store has disabled capture, the page is on the store's custom domain, or the request comes from a crawler. If the gateway cannot confirm the write, the promise rejects: show the shopper that they can retry the choice.

The first request carries only the explicit choices. Omitted purposes keep their stored values. On a tagged page the same response authorizes the optional landing for each purpose explicitly granted on the visitor. When an earlier landing is still in flight, the SDK waits for its visit date and rechecks the headless visitor’s explicit grants before sending any additional fields. A choice never waits for a background read: `consent.set()` aborts the policy or stored-choice request in progress, and these requests and the landing give up after three seconds, or the client's `timeout` if shorter. A regional default alone does not authorize this follow-up. If the browser cannot write the visitor cookie, this document uses the issued token for consent and ordinary requests to the same storefront API.

Tabs are not coordinated, so a landing sent while another tab saves a refusal can still reach Swell. For a visitor Swell already knows, it applies the stored choice and records nothing of that landing. On a first visit, the landing and the refusal can each start a visitor, and the landing is recorded before the refusal is saved. The cookie keeps one of the two. When it keeps the landing's visitor, swell-js sends the refusal again for that visitor, which removes the visit and its ad data. Otherwise the landing stays with a visitor the browser no longer uses.

The optional `attribution` setting controls collection.

- **`auto`** (default) collects after page load. On a tagged headless page, the SDK requests the store’s capture and regional consent policy without cookies, session, visitor or referrer. With an existing visitor it then checks the stored choice. A failed check or missing visitor record pauses collection. On a page Swell serves, Swell applies the policy at the page’s origin. Untagged pages make no automatic attribution requests.
- **`wait`** defers collection until the banner supplies an explicit choice on this document. Use this when the banner restores a saved preference.
- **`off`** sends explicit choices only, whatever the store's setting. It skips landing collection, the policy request and its cache, and automatic `X-Visitor` headers on regular requests.

A headless landing with analytics permission includes the origin, path, five standard UTM tags, origin and path of an external referrer, and click ID names. Marketing permission allows click ID values and supported advertising cookies. The headless visitor cookie lasts 90 days after a write. The browser caches the capture rule for up to five minutes per storefront and API configuration.

## Deprecated

- `swell.app` (app components rendered by swell-js) is deprecated and will be removed in the next major version. Apps render their components through [`@swell/apps-sdk/components`](https://www.npmjs.com/package/@swell/apps-sdk) instead; hosted checkout mounts payment components at the place `checkout.payment.methods`.

## Documentation

📖 [**View Swell.js Documentation**](https://developers.swell.is/frontend-api/)

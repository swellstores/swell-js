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

When a store turns on Ad attribution in the dashboard, Swell attaches the ad click that brought the shopper (a click id such as `gclid` or `ttclid`, or UTM tags) to the order. Swell records it itself on the pages it serves. On a headless storefront swell-js sends it from the browser, only as far as the store's rule and the shopper's choice allow.

Call `swell.consent.set({ analytics, marketing, sale_of_data })` from the consent banner. It sends the shopper's choice alone, whatever the store's setting. On an ad landing, the landing the answer allows follows in a call of its own.

The `attribution` option of `init()` sets what swell-js sends by itself:

- `'auto'` (default): on a page whose URL has a click id or a UTM tag, after the page's load, swell-js asks for the store's rule (`GET /api/session/attribution`), a request with nothing of the page: no URL, referrer, cookies, session or visitor. If the store records no attribution, or the request fails, that is all. With a visitor cookie it then reads the shopper's stored choice (`GET /api/session/consent`). It sends the landing (`PUT /api/session/consent`) as far as the rule and the choice allow, and under an opt-in rule waits for `consent.set()`. Initializing an untagged page sends no attribution request. An explicit choice on that page still resolves the route if it is unknown.
- `'wait'`: nothing before `consent.set()` on the page, then the landing the answer allows. For a consent tool that restores a stored choice. The SDK waits until the tool answers.
- `'off'`: no rule check, nothing in `sessionStorage`, no `X-Visitor` on other calls. `consent.set()` sends the choice alone, and no landing follows. On a Swell-hosted custom domain, pass the page origin as the API `url` in this mode so the choice updates the hosted visitor.

A landing carries, with `analytics`, the origin and path of the page, the five tags `utm_source`, `utm_medium`, `utm_campaign`, `utm_content` and `utm_term`, the origin and path of an external referrer, and the names of the click ids. The click id values and, on a headless storefront, the ad platforms' cookies (`_fbp`, `_ttp` and others, read through `getCookie`) need `marketing`. No other query parameter, fragment or referrer query is sent.

On a headless storefront swell-js keeps the visitor token in the cookie `swell-visitor-<store>` (`Max-Age` 90 days, `SameSite=Lax`, `Secure` on https, written through `setCookie`) and sends it as `X-Visitor`. A legacy `swell-visitor` token is used on a direct write only after the store confirms it belongs to that shopper's record. If the record is missing, a partial choice grants only the purposes it explicitly allows. Swell keeps the visitor's record 90 days from its last update. The store's rule is kept for the browser tab five minutes, in `sessionStorage` under `swell-attribution:<API origin>:<public key>`. On pages Swell serves (`*.swell.store`, or a custom domain the store's rule names) the calls go to the page's own origin, where Swell sees the page's cookies and sets its `swell-visitor` cookie itself. With `url` on the page's origin or on a proxy, only `consent.set()` and its landing go, to the page's origin.

## Deprecated

- `swell.app` (app components rendered by swell-js) is deprecated and will be removed in the next major version. Apps render their components through [`@swell/apps-sdk/components`](https://www.npmjs.com/package/@swell/apps-sdk) instead; hosted checkout mounts payment components at the place `checkout.payment.methods`.

## Documentation

📖 [**View Swell.js Documentation**](https://developers.swell.is/frontend-api/)

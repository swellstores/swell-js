# Changelog

## Unreleased

### Added

- `init()` option `attribution: 'auto' | 'wait' | 'off'`, what swell-js sends for ad attribution by itself. `'auto'` (default) sends an ad landing as far as the store's rule and the shopper's known choice allow; `'wait'` sends nothing before `consent.set()` on the page; `'off'` never checks the rule, keeps nothing in `sessionStorage` and sends no `X-Visitor`, and `consent.set()` then sends the choice alone. See the README.
- `request()` takes per-call `credentials`, `referrerPolicy` and `visitor` (the `X-Visitor` token, `null` for none).

### Changed

- Ad attribution on a headless storefront asks before it sends. On a page with a click id or one of the five UTM tags, swell-js first asks for the store's rule (`GET /api/session/attribution`), without the page's URL, referrer, cookies, session or visitor; the answer is kept for the tab five minutes. Then, with a visitor cookie, it reads the shopper's stored choice (`GET /api/session/consent`). It sends the landing only as far as both allow, and nothing when the store records no attribution or a check fails. Initializing an untagged page sends no attribution request. An explicit choice resolves an unknown route even on that page. The gateway needs these two endpoints: with an older one, swell-js records no landing by itself.
- The route of consent calls is decided before anything is sent: the page's origin for pages Swell serves (`*.swell.store`, or a custom domain the store's rule names), for an API on the page's origin and for a proxy; the store's API host, without cookies, for a headless storefront. There is no trial call to the storefront's origin and no switch from it to the API host.
- `consent.set()` sends the choice alone, without the landing, referrer, click ids or ad cookies, whatever the store's setting. The landing the answer allows follows in a call of its own, including after a revoked purpose is granted again, and not when the store records no attribution.
- A landing is reduced in the browser before it is sent: with `analytics`, the page's origin and path, the five UTM tags, the origin and path of an external referrer and the click id names (`landing.click_ids`); with `marketing`, the click id values and, on a headless storefront, the ad cookies. No other query parameter, fragment or referrer query goes. Ad cookies are read only then.
- The visitor cookie of a headless storefront is the store's own, `swell-visitor-<store>`, written only when Swell's answer gives the token (90 days). A `swell-visitor` cookie of swell-js 5.11 or 5.12 becomes the store's once the store finds its record, and is otherwise not sent to the API host. While the record of a token is gone, landings pause; the token is neither removed nor extended.
- `X-Visitor` on other calls: the store's token on a headless storefront, none once the tab knows the store records no attribution, none with `attribution: 'off'`; `swell-visitor` on pages Swell serves, with the API on the page's origin, and on a proxy.
- Consent and landing calls go with `referrerPolicy: 'strict-origin'`. The `sessionStorage` flags `swell-consent-direct:` and `swell-consent-off:` of 5.12 are no longer read or written.

### Fixed

- API requests honor the `timeout` option of `init()` and `create()`: a request that doesn't complete in time, response body included, rejects with `Request timed out after N seconds` (`code: 'timeout'`) instead of waiting forever. Without the option, API requests time out after 60 seconds; card tokenization keeps its 20 seconds. A `timeout` already set for card tokenization now applies to API requests too. The vault's timeout error also gets `code: 'timeout'`.
- `currency.format()` without an amount returns the currency symbol in locales that put it after the number, such as `de-DE`, instead of `0`.
- `locale.get()` called before store settings load no longer keeps an empty locale after they load.
- `dist/swell.umd.min.js`, the package's `browser` entry, is minified again: about 140 KB instead of 410 KB.
- `engines.node` is `>=18` instead of `>=16`: the library uses the global `fetch`, which Node 16 doesn't have.
- A `session` passed to `swell.create()` or `init()` is replaced by the new token when the API returns one for it, so the next request no longer sends the old session.
- Outside a browser, with the default `setCookie`, the client warns once when the API returns a session token it can't save, instead of dropping it silently: requests without the token start a new session and cart. Pass `getCookie` and `setCookie` to `swell.create()` to keep it.
- A payment script that fails to load, or doesn't load within 30 seconds, is reported with an error naming the script — through the payment method's `onError`, or `{ error }` from `authenticate()` — instead of leaving checkout waiting forever. A retry starts a new request after a load error. After a timeout, a retry waits for the original request if it is still pending. Stripe.js missing after its script loaded is reported as `Stripe was not loaded` instead of a `TypeError`.
- Types: `products.get()` resolves `Product | null`; a product that does not exist comes back as `null`.
- Types: `cart.getShippingRates()` resolves the cart's `ShipmentRating` instead of the cart. While the cart cannot be rated yet, for example without a shipping country, it resolves `null`, or `undefined` if the cart response omits the rating.

## 5.12.1 - 2026-11-24

### Changed

- Stripe.js is created with API version `2025-02-24.acacia` instead of the Stripe account's default version.

## 5.12.0 - 2026-11-16

### Added

- `account.sendPortalLink({ email })` emails the customer a link to the account portal of the hosted checkout (`POST /account/portal-link`).
- `payment.setupPaymentMethod({ card })` saves a card without a cart and resolves `{ gateway, token, brand, last4, exp_month, exp_year }` from `confirm()`; `destroy()` removes the mounted fields. Stripe mounts the Payment Element in setup mode and confirms the host's SetupIntent (`getSetupIntent`) with 3-D Secure; any other card gateway tokenizes the host's fields in `confirm(fields)` through `card.createToken`. Quickpay, Saferpay and ConvesioPay reject with `code: 'unsupported_gateway'`.

## 5.11.0 - 2026-11-12

### Added

- `consent.set()` and ad landings on headless storefronts: when the page's origin doesn't answer as Swell, swell-js calls the store's API host directly and keeps the returned visitor token in the `swell-visitor` cookie.

### Changed

- Connection errors carry the response's `status`.

## 5.10.0 - 2026-11-12

### Added

- Saferpay card and TWINT payments through the Saferpay payment page: `tokenize({ card })` / `tokenize({ twint })` redirect, `handleRedirect({ card, twint })` stores the registered card or the TWINT transaction. `tokenize({ card: { replace: true } })` registers a new card when the cart already has one.
- `handleRedirect({ ideal })`: the iDEAL return URL now carries `gateway=stripe`, and the handler checks the payment intent.
- Stripe iDEAL without an element: `tokenize({ ideal: {} })` without `createElements` creates the payment method and redirects to the iDEAL page, where the shopper picks the bank. The Payment Element and `idealBank` paths are unchanged.
- `tokenize({ card: { createIntent: false } })` stores a Stripe card without a payment intent.
- `tokenize({ card: { paymentMethod: 'pm_…' } })` authorizes a Stripe card the shopper already has (a saved card, a wallet's payment method) with a payment intent and 3-D Secure in the page, without an element.
- Stripe card `tokenize` reuses the cart's payment intent while Stripe still has it for the same card, amount and currency, handles a pending 3-D Secure action, and records a replaced intent in `billing.intent.stripe.canceled`; the cart intent keeps `client_secret`, `amount` and `currency`.
- Stripe Google Pay and Apple Pay fill the billing name with the payer's name when the card's address has none and the host asks for the name (`require: { name: true }`).
- `payment.handleAsyncRedirect(order)`: redirects to the gateway when a submitted order waits for an asynchronous payment.
- Stripe card and iDEAL: `createElements({ card: { paymentElement: true, appearance } })` / `{ ideal: ... }` render the Stripe Payment Element styled through the Appearance API; `tokenize` with the same flag submits it and runs the existing intent flow. The split elements stay the default.

### Deprecated

- `swell.app`: app components are rendered by `@swell/apps-sdk/components`. The module warns once on `load()` and will be removed in the next major version.

# Changelog

## Unreleased

### Added

- `storefrontHosting: 'hosted' | 'headless'` configures attribution for browser and server clients. Hosted clients use the gateway’s `swell-visitor` cookie. Headless clients use `swell-visitor-<store>`. Omit the option for a client without SDK attribution.
- `attribution: 'auto' | 'wait' | 'off'` controls automatic collection on a configured storefront. The banner can submit an explicit choice in all three modes.
- `request()` accepts per-call `credentials`, `referrerPolicy` and `visitor` overrides.

### Changed

- Headless collection checks the store rule on tagged pages and checks stored consent when the visitor is known. The browser filters each landing before transmission. Untagged pages make no automatic attribution requests.
- A banner must supply at least one boolean purpose. Empty choices reject locally with a `TypeError`. A banner choice is sent before any permitted landing. The banner receives confirmation as soon as the choice and its visitor are available. Background landing responses can finish later. Headless collection requires Web Locks, including on the first page before a visitor cookie exists.
- Configure both the SSR and browser clients before first enabling attribution. A store can then change its capture policy from the dashboard.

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

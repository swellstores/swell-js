# Changelog

## 5.15.0 - 2026-12-28

### Added

- Visit counts: in the browser, swell-js reports each page view to the store's API (`POST /api/visits`): the first page once it is shown, and each change of address of a single-page app (`history.pushState`, back and forward). The report holds the page's address, the previous page and whether the shopper has items in a cart. Swell keeps daily totals per storefront, for the store's visits and conversion rate, and nothing that names the shopper. The cart flag comes from the cart summary when it's on, else from the cart the page last read or changed. Pass `analytics: false` to `init()`, `create()` or `createClient()` to turn it off. Pages Wave serves report their own views, so swell-js sends nothing there.
- Markets: payment settings are read for the cart's market when the cart has one, and Stripe and PayPal are set up again when that market changes, so a company's own account is used. Card tokens send the cart (`cart_id`), and card setup uses the setup intent's publishable key when it has one. `cart.changeMarket()` and `cart.cancelPayment()` are new; PayPal's cancel and error end a cart's payment lock.

### Changed

- `currency.select()` goes back to the session's currency when the session refuses the one chosen.
- PayPal's SDK loads again when the currency or the merchant changes.

### Fixed

- The first cart change works when the shopper's first session arrives after the page was requested, such as from a search the previous page started. swell-js sends the change on the condition that the session has no cart yet, and the gateway refuses it with `cart_session_changed` otherwise. Before, the change was refused with `cart_session_changed` and no request.

## 5.13.0 to 5.14.1

### Added

- `swell-js/storefront` creates a client per storefront or server request. Load `swell-js/payments` on demand to use the same cart at checkout.
- `cart.getSummary()` and `cart.subscribe()` let a storefront show an item count from `initialCart` without fetching the full cart.
- `cart.submitOrder()` takes an optional input, sent as the body of `POST /cart/order`. A store whose custom checkout requires a CAPTCHA for Frontend API orders needs `{ captcha_token }` (`{ captchaToken }` with `useCamelCase`), a Cloudflare Turnstile token.

- `attribution: 'auto' | 'wait' | 'off'` controls automatic collection of ad attribution. The banner can submit an explicit choice in all three modes. `off` makes no attribution request and sends no `X-Visitor` header, whatever the store's setting.
- `consent.set()` resolves with `saved`: `true` when the gateway stored the choice, `false` together with `capture: false` when Swell records nothing for the request (capture is disabled, the page is on the store's custom domain, or the request comes from a crawler).

### Changed

- Ad attribution needs no option. On a storefront Swell serves, the gateway marks the page with a `Server-Timing` entry (`swell-attribution;desc=on` or `off`), and the browser sends consent to the page's origin. With `off` it makes no attribution request and sends no `X-Visitor` header until a choice is saved. An entry without `desc` counts as `on`. On any other page the browser calls the store's API and keeps the visitor in `swell-visitor-<store>`. Without the entry (Safari before 16.4, some browsers over plain HTTP), the API's own origin and the store's `<store>--<storefront>` hosts are recognized by name; a custom domain is treated as a headless page.
- The browser and the server read the visitor token as `swell-visitor-<store>` first, otherwise `swell-visitor`. A headless storefront keeps a `swell-visitor` cookie of swell-js 5.11 or 5.12 until the API issues a token for the store.
- Headless collection checks the store rule on tagged pages and checks stored consent when the visitor is known. The browser filters each landing before transmission. Untagged pages make no automatic attribution requests.
- **Breaking:** `consent.set()` needs at least one boolean purpose. `consent.set()` and `consent.set({})` reject locally with a `TypeError` and no longer compile in TypeScript. In 5.11 and 5.12 they sent the landing alone, which swell-js now sends by itself.
- A banner choice is sent before any permitted landing, and doesn't wait for a background request: `consent.set()` aborts the policy or stored-choice read in progress, and these reads and the landing give up after three seconds. The banner receives confirmation as soon as the choice and its visitor are available, and the promise rejects when the gateway doesn't confirm the write. Background landing responses can finish later.
- Requires a gateway that answers `saved` to a consent choice.

### Fixed

- API requests honor the `timeout` option of `init()` and `create()`: a request that doesn't complete in time, response body included, rejects with `Request timed out after N seconds` (`code: 'timeout'`) instead of waiting forever. Without the option, API requests time out after 60 seconds; card tokenization keeps its 20 seconds. A `timeout` already set for card tokenization now applies to API requests too. The vault's timeout error also gets `code: 'timeout'`.
- `currency.format()` without an amount returns the currency symbol in locales that put it after the number, such as `de-DE`, instead of `0`.
- `locale.get()` called before store settings load no longer keeps an empty locale after they load.
- `dist/swell.umd.min.js`, the package's `browser` entry, is minified again: about 140 KB instead of 410 KB.
- `engines.node` is `>=18` instead of `>=16`: the library uses the global `fetch`, which Node 16 doesn't have.
- A `session` passed to `swell.create()` or `init()` is replaced by the new token when the API returns one for it, so the next request no longer sends the old session.
- Outside a browser, with the default `setCookie`, the client warns once when the API returns a session token it can't save, instead of dropping it silently: requests without the token start a new session and cart. Pass `getCookie` and `setCookie` to `swell.create()` to keep it.
- A payment script that fails to load, or doesn't load within 30 seconds, is reported with an error naming the script — through the payment method's `onError`, or `{ error }` from `authenticate()` — instead of leaving checkout waiting forever. A retry starts a new request after a load error. After a timeout, a retry waits for the original request if it is still pending. Stripe.js missing after its script loaded is reported as `Stripe was not loaded` instead of a `TypeError`.
- `payment.createElements()` called again for the same element ids, during or after an earlier call, shows each wallet button once instead of adding another: the latest call for an id renders, into the element that has the id when its button mounts, and earlier calls render nothing. The earlier button is closed (PayPal, direct and through Braintree) or removed (Apple Pay and Google Pay through Authorize.Net, Braintree and ConvesioPay, and Sezzle).
- Types: `products.get()` resolves `Product | null`; a product that does not exist comes back as `null`.
- Product variants now include the optional `stock_status` field in TypeScript (`stockStatus` with `useCamelCase`).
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

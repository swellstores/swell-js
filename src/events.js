/**
 * What a shopper looks at on the storefront, for the store's own marketing:
 * products, categories, searches and custom events (POST /api/events). The
 * store keeps an event only when the shopper's consent allows marketing
 * (`consent.set`).
 */
function methods(api) {
  return {
    /**
     * @param {'product_viewed' | 'category_viewed' | 'searched' | 'custom'} type
     * @param {object} [data] `product_id` and `variant_id`, `category_id`,
     *   `query`, or a custom event's `name` and `data`, and optionally the
     *   page's `url` (the current page by default)
     */
    track(type, data = {}) {
      const url =
        typeof window !== 'undefined' && window.location
          ? window.location.href
          : undefined;
      return api.request('post', '/events', { type, url, ...data });
    },
  };
}

export default methods;

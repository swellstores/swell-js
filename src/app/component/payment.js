import AppComponent from './component';
import { vaultRequest } from '../../utils';

/**
 * @deprecated Payment components are mounted by `@swell/apps-sdk/components`
 * at the host place `checkout.payment.methods`.
 */
export default class AppPaymentComponent extends AppComponent {
  constructor(app, component, api, options) {
    super(app, component, api, options);
  }

  get #accountId() {
    return this.props.cart?.account_id;
  }

  get #gateway() {
    return `app_${this.app.id}_${this.extension}`;
  }

  render(containerId, props = {}) {
    return super.render(containerId, {
      ...props,
      updateCart: this.updateCart.bind(this),
      getIntent: this.#getIntent.bind(this),
      createIntent: this.#createIntent.bind(this),
    });
  }

  #getIntent(data) {
    return vaultRequest(
      'GET',
      '/intent',
      {
        gateway: this.#gateway,
        account_id: this.#accountId,
        ...this.#cart,
        intent: data,
      },
      this.options,
    );
  }

  // The vault reads the payment account of the cart's market
  get #cart() {
    const id = this.props.cart?.id;
    return id ? { cart_id: id } : undefined;
  }

  #createIntent(data) {
    return vaultRequest(
      'POST',
      '/intent',
      {
        gateway: this.#gateway,
        account_id: this.#accountId,
        ...this.#cart,
        intent: data,
      },
      this.options,
    );
  }
}

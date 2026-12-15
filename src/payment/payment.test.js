import Payment from './payment';
import PaymentController from './index';
import { vaultRequest } from '../utils';

jest.mock('../utils', () => ({
  ...jest.requireActual('../utils'),
  vaultRequest: jest.fn(() => Promise.resolve({ id: 'pi_1' })),
}));

// Markets: the vault pays through the account of the cart's market
describe('payment vault requests', () => {
  const request = (cart) =>
    jest.fn((method, url) => {
      if (method === 'get' && url === '/cart') {
        return Promise.resolve(cart);
      }
      return Promise.resolve({});
    });

  it('names the cart the payment read', async () => {
    // A cart with its settings: no settings request
    const api = { request: request({ id: 'cart-1', settings: {} }) };
    const payment = new Payment(api, {}, {}, {});

    await payment.getCart();
    await payment.createIntent({ gateway: 'stripe', intent: {} });
    await payment.updateIntent({ gateway: 'stripe', intent: {} });
    await payment.authorizeGateway({ gateway: 'braintree', params: {} });

    expect(vaultRequest.mock.calls.map((call) => call[2].cart_id)).toEqual([
      'cart-1',
      'cart-1',
      'cart-1',
    ]);
  });

  it('names the session cart the storefront loaded', async () => {
    const api = { request: jest.fn(), cart: { state: { id: 'cart-2' } } };
    const controller = new PaymentController(api, {});

    await controller.createIntent({ gateway: 'stripe', intent: {} });

    expect(vaultRequest).toHaveBeenCalledWith(
      'post',
      '/intent',
      { gateway: 'stripe', intent: {}, cart_id: 'cart-2' },
      {},
    );
  });

  it('keeps a cart the request names, and names none it does not know', async () => {
    const api = { request: jest.fn(), cart: { state: null } };
    const payment = new Payment(api, {}, {}, {});

    await payment.createIntent({ gateway: 'stripe', cart_id: 'cart-3' });
    await payment.createIntent({ gateway: 'stripe' });

    expect(vaultRequest.mock.calls[0][2]).toEqual({
      gateway: 'stripe',
      cart_id: 'cart-3',
    });
    expect(vaultRequest.mock.calls[1][2]).toEqual({ gateway: 'stripe' });
  });
});

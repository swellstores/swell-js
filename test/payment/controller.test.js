import { describePayment } from './utils';
import PaymentController from '../../src/payment';

describePayment('payment#createElements', (_request, options) => {
  it('should build each call from its own params when two run at once', async () => {
    const payment = new PaymentController({ request: jest.fn() }, options);
    const created = [];

    class FakePayment {
      constructor(_api, _options, params) {
        this.params = params;
      }

      createElements() {
        created.push(this.params.name);
      }

      claimElementContainer() {
        return true;
      }

      mountElements() {}
    }

    // The methods load slowly, so the second call starts before the first builds its instances
    payment._getPaymentMethods = () =>
      new Promise((resolve) =>
        setTimeout(() => resolve({ card: {}, ideal: {} }), 10),
      );
    payment._getPaymentClass = () => FakePayment;
    payment.payment.getCart = async () => ({});

    await Promise.all([
      payment.createElements({ card: { name: 'card' } }),
      payment.createElements({ ideal: { name: 'ideal' } }),
    ]);

    expect(created.sort()).toEqual(['card', 'ideal']);
  });

  describe('in a market', () => {
    class FakePayment {
      createElements() {}
      claimElementContainer() {
        return true;
      }
      mountElements() {}
      tokenize() {}
    }

    function setupController(carts) {
      const request = jest.fn(async () => ({ card: {} }));
      const opts = {
        api: { locale: { selected: () => 'en' } },
        providerStates: new Map([['sentinel', {}]]),
      };
      const payment = new PaymentController({ request, cart: {} }, opts);

      payment._getPaymentClass = () => FakePayment;
      payment.payment.getCart = async () => carts.shift();

      return { payment, request, opts };
    }

    it('should read payment settings in the cart market', async () => {
      const { payment, request } = setupController([{ market_id: 'ca' }]);

      await payment.createElements({ card: {} });
      // no cart state: stays on the market createElements read
      await payment.tokenize();

      expect(request).toHaveBeenCalledTimes(2);
      for (const call of request.mock.calls) {
        expect(call).toEqual(['get', '/settings/payments', { $market: 'ca' }]);
      }
    });

    it('should send the same request for a cart without a market', async () => {
      const { payment, request, opts } = setupController([{}, {}]);

      await payment.createElements({ card: {} });
      await payment.createElements({ card: {} });

      expect(request).toHaveBeenCalledWith('get', '/settings/payments');
      expect(request.mock.calls.map((call) => call.length)).toEqual([2, 2]);
      expect(opts.providerStates.has('sentinel')).toBe(true);
    });

    it('should drop provider state when the market changes', async () => {
      const { payment, opts } = setupController([
        { market_id: 'us' },
        { market_id: 'us' },
        { market_id: 'ca' },
      ]);

      await payment.createElements({ card: {} });
      await payment.createElements({ card: {} });
      expect(opts.providerStates.has('sentinel')).toBe(true);

      await payment.createElements({ card: {} });
      expect(opts.providerStates.has('sentinel')).toBe(false);
    });
  });
});

import { loadScript, vaultRequest } from './index';
import loadScripts from './script-loader';

describe('utils/index', () => {
  describe('#loadScript', () => {
    beforeEach(() => {
      // Mock document: a script fires `global.scriptEvent` after 100 ms
      global.scriptEvent = 'load';
      global.headScripts = [];
      global.document = {
        head: {
          appendChild: (script) => global.headScripts.push(script),
        },
        createElement: (_tag) => {
          const script = {
            addEventListener(eventName, handler) {
              if (eventName === global.scriptEvent) {
                setTimeout(handler, 100);
              }
            },
            setAttribute(key, value) {
              script[key] = value;
            },
            remove() {
              script.removed = true;
            },
          };
          return script;
        },
      };
    });

    afterEach(() => {
      jest.useRealTimers();
      delete global.window;
    });

    it('should load script without attributes', async () => {
      await loadScript(
        'paypal-sdk',
        'https://www.paypal.com/sdk/js?currency=USD&client-id=clientId&merchant-id=merchantId&intent=authorize&commit=false',
      );
      const script = global.headScripts.find(
        (script) => script.id === 'paypal-sdk',
      );
      expect(script).toBeDefined();
      expect(script.id).toEqual('paypal-sdk');
      expect(script.src).toEqual(
        'https://www.paypal.com/sdk/js?currency=USD&client-id=clientId&merchant-id=merchantId&intent=authorize&commit=false',
      );
    });

    it('should load script with attributes', async () => {
      await loadScript(
        'paypal-sdk',
        'https://www.paypal.com/sdk/js?currency=USD&client-id=clientId&merchant-id=merchantId&intent=authorize&commit=false',
        {
          'data-partner-attribution-id': 'SwellCommerce_SP',
        },
      );
      const script = global.headScripts.find(
        (script) => script.id === 'paypal-sdk',
      );
      expect(script).toBeDefined();
      expect(script.id).toEqual('paypal-sdk');
      expect(script.src).toEqual(
        'https://www.paypal.com/sdk/js?currency=USD&client-id=clientId&merchant-id=merchantId&intent=authorize&commit=false',
      );
      expect(script).toHaveProperty(
        'data-partner-attribution-id',
        'SwellCommerce_SP',
      );
    });

    it('should reject on a load error and load again on retry', async () => {
      const src = 'https://example.com/error.js';

      global.scriptEvent = 'error';
      await expect(loadScript('error-script', src)).rejects.toThrow(src);
      expect(global.headScripts[0].removed).toBe(true);

      global.scriptEvent = 'load';
      await loadScript('error-script', src);
      expect(global.headScripts).toHaveLength(2);
    });

    it('should time out without adding a second copy on retry', async () => {
      jest.useFakeTimers();
      global.scriptEvent = null;
      const src = 'https://example.com/timeout.js';

      const loading = loadScript('timeout-script', src);
      jest.advanceTimersByTime(30000);
      await expect(loading).rejects.toThrow(src);

      const retry = loadScript('timeout-script', src);
      jest.advanceTimersByTime(30000);
      await expect(retry).rejects.toThrow(src);
      expect(global.headScripts).toHaveLength(1);
    });

    it('should reject when Stripe.js fails to load', async () => {
      global.window = {};
      global.scriptEvent = 'error';

      await expect(loadScripts(['stripe-js'])).rejects.toThrow(
        'https://js.stripe.com/v3/',
      );
    });

    it('should reject when Stripe.js loads without window.Stripe', async () => {
      global.window = {};

      await expect(loadScripts(['stripe-js'])).rejects.toThrow('not loaded');
    });

    it('should load PayPal again for another merchant or currency only', async () => {
      // Every load waits a second at its end
      jest.useFakeTimers();
      global.window = {};
      global.document.getElementById = (id) =>
        global.headScripts.find(
          (script) => script.id === id && !script.removed,
        );
      const appendChild = global.document.head.appendChild;
      global.document.head.appendChild = (script) => {
        global.window.paypal = { merchant: script.src };
        appendChild(script);
      };
      const load = async (merchant_id, currency = 'USD') => {
        const loading = loadScripts([
          {
            id: 'paypal-sdk',
            params: { client_id: 'clientId', merchant_id, currency },
          },
        ]);
        await jest.advanceTimersByTimeAsync(1200);
        await loading;
      };

      await load('us_merchant');
      await load('us_merchant');
      expect(global.headScripts).toHaveLength(1);

      // Markets: a cart that moved to another market pays its merchant
      await load('ca_merchant');
      expect(global.headScripts).toHaveLength(2);
      expect(global.headScripts[0].removed).toBe(true);
      expect(global.window.paypal.merchant).toContain(
        'merchant-id=ca_merchant',
      );

      // The same merchant in another market's currency
      await load('ca_merchant', 'CAD');
      await load('ca_merchant', 'CAD');
      expect(global.headScripts).toHaveLength(3);
      expect(global.headScripts[1].removed).toBe(true);
      expect(global.window.paypal.merchant).toContain('currency=CAD');
    });
  });

  describe('#vaultRequest', () => {
    const options = {
      vaultUrl: 'https://vault.schema.io',
      timeout: 10000,
      key: 'pk_test',
    };

    beforeEach(() => {
      fetch.mockResponse(
        JSON.stringify({
          $data: { test: 'test-field' },
          $status: 200,
        }),
      );
    });

    it('should send vault request', async () => {
      const result = await vaultRequest(
        'post',
        '/intent',
        {
          gateway: 'stripe',
          intent: { amount: 100, payment_method: 'pm_test' },
        },
        options,
      );

      expect(result).toEqual({ test: 'test-field' });
      expect(fetch).toHaveBeenCalledWith(
        'https://vault.schema.io/intent?%24jsonp%5Bmethod%5D=post&%24jsonp%5Bcallback%5D=none&%24data%5Bgateway%5D=stripe&%24data%5Bintent%5D%5Bamount%5D=100&%24data%5Bintent%5D%5Bpayment_method%5D=pm_test&%24key=pk_test',
        expect.objectContaining({
          signal: expect.any(Object),
        }),
      );
    });

    it('should throw an error when the response is empty', async () => {
      fetch.mockResponse(JSON.stringify(''));

      await expect(() =>
        vaultRequest(
          'post',
          '/intent',
          {
            gateway: 'stripe',
            intent: { amount: 100, payment_method: 'pm_test' },
          },
          options,
        ),
      ).rejects.toThrow('A connection error occurred while making the request');
    });

    it('should throw an error when the response status is >= 300', async () => {
      fetch.mockResponse(
        JSON.stringify({
          $status: 400,
        }),
      );

      await expect(() =>
        vaultRequest(
          'post',
          '/intent',
          {
            gateway: 'stripe',
            intent: { amount: 100, payment_method: 'pm_test' },
          },
          options,
        ),
      ).rejects.toThrow('A connection error occurred while making the request');
    });

    it('should throw an error when the response contains $error', async () => {
      fetch.mockResponse(
        JSON.stringify({
          $status: 200,
          $error: 'Test Error',
        }),
      );

      await expect(() =>
        vaultRequest(
          'post',
          '/intent',
          {
            gateway: 'stripe',
            intent: { amount: 100, payment_method: 'pm_test' },
          },
          options,
        ),
      ).rejects.toThrow('Test Error');
    });

    it('attaches a captcha token to create-intent requests', async () => {
      const getCaptchaToken = jest.fn().mockResolvedValue('tok-123');

      await vaultRequest(
        'post',
        '/intent',
        { gateway: 'stripe' },
        { ...options, getCaptchaToken },
      );

      expect(getCaptchaToken).toHaveBeenCalledTimes(1);
      expect(fetch).toHaveBeenCalledWith(
        expect.stringContaining('%24data%5Bcaptcha_token%5D=tok-123'),
        expect.anything(),
      );
    });

    it('attaches a captcha token regardless of method case and path form', async () => {
      const getCaptchaToken = jest.fn().mockResolvedValue('tok-123');

      for (const [method, url] of [
        ['POST', '/intent'],
        ['post', '/intent/'],
        ['post', 'intent'],
      ]) {
        await vaultRequest(
          method,
          url,
          { gateway: 'stripe' },
          { ...options, getCaptchaToken },
        );
      }

      expect(getCaptchaToken).toHaveBeenCalledTimes(3);
    });

    it('does not request a captcha token for non-create-intent requests', async () => {
      const getCaptchaToken = jest.fn().mockResolvedValue('tok-123');

      await vaultRequest(
        'put',
        '/intent',
        { gateway: 'stripe' },
        { ...options, getCaptchaToken },
      );
      await vaultRequest(
        'post',
        '/authorization',
        { gateway: 'stripe' },
        { ...options, getCaptchaToken },
      );
      await vaultRequest(
        'post',
        '/intent/pi_123',
        { gateway: 'stripe' },
        { ...options, getCaptchaToken },
      );

      expect(getCaptchaToken).not.toHaveBeenCalled();
    });

    describe('captcha proof', () => {
      const answer = (data) =>
        fetch.mockResponse(JSON.stringify({ $status: 200, $data: data }));

      it('hands the proof of a create-intent answer to the host', async () => {
        const onCaptchaProof = jest.fn();
        answer({ id: 'pi_1', captcha_proof: 'proof-1' });

        const result = await vaultRequest(
          'post',
          '/intent',
          { gateway: 'stripe' },
          { ...options, onCaptchaProof },
        );

        expect(onCaptchaProof).toHaveBeenCalledTimes(1);
        expect(onCaptchaProof).toHaveBeenCalledWith('proof-1');
        expect(result).toEqual({ id: 'pi_1', captcha_proof: 'proof-1' });
      });

      it('has nothing to hand over when the answer has no proof', async () => {
        const onCaptchaProof = jest.fn();
        answer({ id: 'pi_1' });

        await vaultRequest(
          'post',
          '/intent',
          { gateway: 'stripe' },
          { ...options, onCaptchaProof },
        );

        expect(onCaptchaProof).not.toHaveBeenCalled();
      });

      it('ignores a proof in the answer to other requests', async () => {
        const onCaptchaProof = jest.fn();
        answer({ id: 'pi_1', captcha_proof: 'proof-1' });

        await vaultRequest(
          'put',
          '/intent',
          { gateway: 'stripe' },
          { ...options, onCaptchaProof },
        );

        expect(onCaptchaProof).not.toHaveBeenCalled();
      });

      it('works without a host callback', async () => {
        answer({ id: 'pi_1', captcha_proof: 'proof-1' });

        await expect(
          vaultRequest('post', '/intent', { gateway: 'stripe' }, options),
        ).resolves.toEqual({ id: 'pi_1', captcha_proof: 'proof-1' });
      });

      it('still creates the intent when the host callback throws', async () => {
        const onCaptchaProof = jest.fn(() => {
          throw new Error('host bug');
        });
        answer({ id: 'pi_1', captcha_proof: 'proof-1' });

        await expect(
          vaultRequest(
            'post',
            '/intent',
            { gateway: 'stripe' },
            { ...options, onCaptchaProof },
          ),
        ).resolves.toEqual({ id: 'pi_1', captcha_proof: 'proof-1' });
      });
    });

    it('aborts the request when the captcha provider rejects', async () => {
      const getCaptchaToken = jest
        .fn()
        .mockRejectedValue(new Error('Captcha failed'));

      await expect(() =>
        vaultRequest(
          'post',
          '/intent',
          { gateway: 'stripe' },
          { ...options, getCaptchaToken },
        ),
      ).rejects.toThrow('Captcha failed');

      expect(fetch).not.toHaveBeenCalled();
    });
  });
});

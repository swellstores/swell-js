import api from './api';

describe('api', () => {
  beforeEach(() => {
    api.init('test', 'pk_test');
  });

  describe('auth', () => {
    it('should call init() for backward compatibility', () => {
      api.auth('test1', 'pk_test1');
      expect(api.options.previewContent).toEqual(false);
      expect(api.options.store).toEqual('test1');
      expect(api.options.key).toEqual('pk_test1');
      expect(api.options.timeout).toEqual(20000);
      expect(api.options.url).toEqual('https://test1.swell.store');
      expect(api.options.vaultUrl).toEqual('https://vault.schema.io');
      expect(api.options.useCamelCase).toEqual(false);
      expect(api.options.api).toBeDefined();
      expect(api.options.setCookie).toBeDefined();
      expect(api.options.getCookie).toBeDefined();
    });
  });

  describe('init', () => {
    it('should set options', () => {
      api.init('test1', 'pk_test1');
      expect(api.options.previewContent).toEqual(false);
      expect(api.options.store).toEqual('test1');
      expect(api.options.key).toEqual('pk_test1');
      expect(api.options.timeout).toEqual(20000);
      expect(api.options.requestTimeout).toEqual(60000);
      expect(api.options.url).toEqual('https://test1.swell.store');
      expect(api.options.vaultUrl).toEqual('https://vault.schema.io');
      expect(api.options.useCamelCase).toEqual(false);
      expect(api.options.api).toBeDefined();
      expect(api.options.setCookie).toBeDefined();
      expect(api.options.getCookie).toBeDefined();
    });

    it('should use the timeout option for the vault and API requests', () => {
      api.init('test1', 'pk_test1', { timeout: '5000' });
      expect(api.options.timeout).toEqual(5000);
      expect(api.options.requestTimeout).toEqual(5000);
    });

    it('should set url from options', () => {
      api.init('test2', 'pk_test2', {
        url: 'https://www.test2.com',
      });
      expect(api.options.store).toEqual('test2');
      expect(api.options.key).toEqual('pk_test2');
      expect(api.options.url).toEqual('https://www.test2.com');
    });
  });

  describe('request', () => {
    it('should make a fetch request with headers', async () => {
      await api.request('get', '/test');

      expect(fetch.mock.calls.length).toEqual(1);
      expect(fetch.mock.calls[0][1]).toHaveProperty('headers', {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Basic ${Buffer.from('pk_test').toString('base64')}`,
      });
    });

    it('should make a fetch request with custom header options', async () => {
      api.init('test', 'pk_test', {
        headers: {
          'X-Test-1a': 'foo',
          'X-Test-2a': 'bar',
        },
      });
      await api.request('get', '/test', undefined, undefined, {
        headers: {
          'X-Test-1b': 'foo',
          'X-Test-2b': 'bar',
        },
      });

      expect(fetch.mock.calls.length).toEqual(1);
      expect(fetch.mock.calls[0][1].headers).toMatchObject({
        'X-Test-1a': 'foo',
        'X-Test-2a': 'bar',
        'X-Test-1b': 'foo',
        'X-Test-2b': 'bar',
      });
    });

    it('should make a fetch request without credentials', async () => {
      await api.request('get', '/test');

      expect(fetch.mock.calls.length).toEqual(1);
      expect(fetch.mock.calls[0][1]).not.toHaveProperty(
        'credentials',
        'include',
      );
    });

    it('should make a fetch request without cors', async () => {
      await api.request('get', '/test');

      expect(fetch.mock.calls.length).toEqual(1);
      expect(fetch.mock.calls[0][1]).not.toHaveProperty('mode', 'cors');
    });

    describe('when making a request from the browser', () => {
      beforeEach(() => {
        // simulate browser
        global.window = { document: {} };
      });

      afterEach(() => {
        delete global.window;
      });

      it('should make a fetch request with credentials', async () => {
        await api.request('get', '/test');

        expect(fetch.mock.calls.length).toEqual(1);
        expect(fetch.mock.calls[0][1]).toHaveProperty('credentials', 'include');
      });

      it('should make a fetch request with cors', async () => {
        await api.request('get', '/test');

        expect(fetch.mock.calls.length).toEqual(1);
        expect(fetch.mock.calls[0][1]).toHaveProperty('mode', 'cors');
      });

      it('should take the credentials and referrer policy of the call', async () => {
        await api.request('put', '/test', {}, undefined, {
          credentials: 'omit',
          referrerPolicy: 'strict-origin',
        });

        expect(fetch.mock.calls[0][1]).toMatchObject({
          credentials: 'omit',
          referrerPolicy: 'strict-origin',
        });
      });
    }); // describe: when making a request from the browser

    it('should trim url', async () => {
      await api.request('get', '///test///');

      expect(fetch.mock.calls.length).toEqual(1);
      expect(fetch.mock.calls[0][0]).toEqual(
        'https://test.swell.store/api/test',
      );
    });

    it('should parse json response', async () => {
      fetch.mockResponseOnce(JSON.stringify({ data: '123' }));

      const result = await api.request('get', '/test');

      expect(result).toEqual({ data: '123' });
    });

    it('should handle text response', async () => {
      fetch.mockResponseOnce('foo');

      const result = await api.request('get', '/test');

      expect(result).toEqual('foo');
    });

    it('should handle empty response', async () => {
      fetch.mockResponseOnce('');

      const result = await api.request('get', '/test');

      expect(result).toEqual('');
    });

    it('should encode json body by method', async () => {
      await api.request('get', '/test', { data: '123' });
      expect(fetch.mock.calls[0][1]).toHaveProperty('body', undefined);

      await api.request('put', '/test', { data: '123' });
      expect(fetch.mock.calls[1][1]).toHaveProperty(
        'body',
        JSON.stringify({ data: '123' }),
      );

      await api.request('post', '/test', { data: '123' });
      expect(fetch.mock.calls[2][1]).toHaveProperty(
        'body',
        JSON.stringify({ data: '123' }),
      );

      await api.request('delete', '/test', { data: '123' });
      expect(fetch.mock.calls[3][1]).toHaveProperty(
        'body',
        JSON.stringify({ data: '123' }),
      );
    });

    it('updates session cookies', async () => {
      const setCookieSpy = jest.spyOn(api.options, 'setCookie');

      fetch.mockResponseOnce(JSON.stringify({ data: '123' }), {
        headers: { 'X-Session': 'new-session' },
      });

      await api.request('get', '/test');
      expect(setCookieSpy).toHaveBeenCalledWith('swell-session', 'new-session');
    });

    it('should allow custom cookie handler', async () => {
      const cookies = {};

      const handlers = {
        getCookie(name) {
          return cookies[name];
        },
        setCookie(name, value) {
          cookies[name] = value;
        },
      };

      const setCookieSpy = jest.spyOn(handlers, 'setCookie');

      api.init('test', 'pk_test', {
        getCookie: handlers.getCookie,
        setCookie: handlers.setCookie,
      });

      fetch.mockResponseOnce(JSON.stringify({ data: '123' }), {
        headers: { 'X-Session': 'new-session' },
      });

      await api.request('get', '/test');
      expect(setCookieSpy).toHaveBeenCalledWith('swell-session', 'new-session');
    });

    it('should send the new token of the session from init', async () => {
      const client = api.create('test', 'pk_test', {
        session: 'old-session',
        setCookie: () => {},
      });

      fetch.mockResponseOnce(JSON.stringify({}), {
        headers: { 'X-Session': 'new-session' },
      });
      fetch.mockResponseOnce(JSON.stringify({}), {
        headers: { 'X-Session': 'new-other-session' },
      });

      await client.request('get', '/test');
      await client.request('get', '/test', undefined, undefined, {
        session: 'other-session',
      });
      await client.request('get', '/test');

      expect(fetch.mock.calls[2][1].headers).toHaveProperty(
        'X-Session',
        'new-session',
      );
    });

    it('should warn once per instance when the default setCookie drops a new session on the server', async () => {
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      fetch.mockResponse(JSON.stringify({}), {
        headers: { 'X-Session': 'new-session' },
      });

      const client = api.create('test', 'pk_test');
      await client.request('get', '/test');
      await client.request('get', '/test');
      expect(warn).toHaveBeenCalledTimes(1);

      await api.create('test', 'pk_test').request('get', '/test');
      expect(warn).toHaveBeenCalledTimes(2);

      await api
        .create('test', 'pk_test', { setCookie: () => {} })
        .request('get', '/test');
      expect(warn).toHaveBeenCalledTimes(2);
    });

    it('should send the visitor the call names, or none', async () => {
      const cookies = { 'swell-visitor': 'cookie-token' };
      api.init('test', 'pk_test', { getCookie: (name) => cookies[name] });

      await api.request('get', '/test');
      await api.request('get', '/test', undefined, undefined, {
        visitor: 'call-token',
      });
      await api.request('get', '/test', undefined, undefined, {
        visitor: null,
      });

      expect(fetch.mock.calls[0][1].headers['X-Visitor']).toBe('cookie-token');
      expect(fetch.mock.calls[1][1].headers['X-Visitor']).toBe('call-token');
      expect(fetch.mock.calls[2][1].headers).not.toHaveProperty('X-Visitor');
    });

    it('should send no session when the call says so', async () => {
      const cookies = { 'swell-session': 'session1' };
      api.init('test', 'pk_test', { getCookie: (name) => cookies[name] });

      await api.request('get', '/test', undefined, undefined, {
        sendSession: false,
      });

      expect(fetch.mock.calls[0][1].headers).not.toHaveProperty('X-Session');
    });

    it('should send the currency cookie as X-Currency', async () => {
      const cookies = { 'swell-currency': 'EUR' };
      api.init('test', 'pk_test', { getCookie: (name) => cookies[name] });

      await api.request('get', '/test');
      expect(fetch.mock.calls[0][1].headers).toHaveProperty(
        'X-Currency',
        'EUR',
      );
    });

    it('should not send an invalid currency cookie as X-Currency', async () => {
      const cookies = { 'swell-currency': '[object Promise]' };
      api.init('test', 'pk_test', { getCookie: (name) => cookies[name] });

      await api.request('get', '/test');
      expect(fetch.mock.calls[0][1].headers).not.toHaveProperty('X-Currency');
    });

    it('should throw on response error', async () => {
      // Error as string
      await expect(async () => {
        fetch.mockResponseOnce(
          JSON.stringify({ error: 'something went wrong' }),
        );
        await api.request('get', '/test');
        throw new Error('failed');
      }).rejects.toThrow('something went wrong');

      // Error as object
      await expect(async () => {
        fetch.mockResponseOnce(
          JSON.stringify({ error: { message: 'something went wrong' } }),
        );
        await api.request('get', '/test');
        throw new Error('failed');
      }).rejects.toThrow('something went wrong');
    });
  });

  describe('request timeout', () => {
    // A request that never answers: rejects only when its signal aborts
    const hang = (signal) =>
      new Promise((resolve, reject) => {
        signal.addEventListener('abort', () =>
          reject(new DOMException('The operation was aborted.', 'AbortError')),
        );
      });

    const settled = async (promise) => {
      let state = 'pending';
      promise.then(
        () => (state = 'resolved'),
        () => (state = 'rejected'),
      );
      await Promise.resolve();
      await Promise.resolve();
      return state;
    };

    afterEach(() => {
      jest.useRealTimers();
    });

    it('should pass an abort signal to fetch', async () => {
      await api.request('get', '/test');

      expect(fetch.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
      expect(fetch.mock.calls[0][1].signal.aborted).toBe(false);
    });

    it('should reject a request that hangs after the timeout option', async () => {
      api.init('test', 'pk_test', { timeout: 10 });
      fetch.mockImplementationOnce((url, init) => hang(init.signal));

      const error = await api.request('get', '/test').catch((err) => err);

      expect(error).toBeInstanceOf(Error);
      expect(error.message).toEqual('Request timed out after 0.01 seconds');
      expect(error.code).toEqual('timeout');
      expect(error.status).toEqual(500);
    });

    it('should time out after 60 seconds by default', async () => {
      jest.useFakeTimers();
      fetch.mockImplementationOnce((url, init) => hang(init.signal));

      const request = api.request('get', '/test');
      request.catch(() => {});

      jest.advanceTimersByTime(59999);
      expect(await settled(request)).toEqual('pending');

      jest.advanceTimersByTime(1);
      await expect(request).rejects.toThrow(
        'Request timed out after 60 seconds',
      );
    });

    it('should reject when the response body stops arriving', async () => {
      api.init('test', 'pk_test', { timeout: 10 });
      fetch.mockImplementationOnce(async (url, init) => ({
        ok: true,
        status: 200,
        headers: new Headers(),
        text: () => hang(init.signal),
      }));

      await expect(api.request('get', '/test')).rejects.toMatchObject({
        code: 'timeout',
      });
    });

    it('should take a timeout for one request', async () => {
      fetch.mockImplementationOnce((url, init) => hang(init.signal));

      await expect(
        api.request('get', '/test', undefined, undefined, { timeout: 10 }),
      ).rejects.toThrow('Request timed out after 0.01 seconds');
    });

    it('should time out after 60 seconds without init()', async () => {
      jest.useFakeTimers();
      fetch.mockImplementationOnce((url, init) => hang(init.signal));

      const client = api.create();
      const request = client.request('get', '/test', undefined, undefined, {
        url: 'https://test.swell.store',
        key: 'pk_test',
        getCookie: () => undefined,
        setCookie: () => {},
      });
      request.catch(() => {});

      jest.advanceTimersByTime(59999);
      expect(await settled(request)).toEqual('pending');

      jest.advanceTimersByTime(1);
      await expect(request).rejects.toThrow(
        'Request timed out after 60 seconds',
      );
    });

    it('should clear the timer when setCookie throws', async () => {
      jest.useFakeTimers();
      api.init('test', 'pk_test', {
        getCookie: () => undefined,
        setCookie: () => {
          throw new Error('cookie failed');
        },
      });
      fetch.mockResponseOnce(JSON.stringify({}), {
        headers: { 'X-Session': 'session-1' },
      });

      await expect(api.request('get', '/test')).rejects.toThrow(
        'cookie failed',
      );
      expect(jest.getTimerCount()).toEqual(0);
    });

    it('should clear the timer once the request completes', async () => {
      jest.useFakeTimers();
      fetch.mockResponseOnce(JSON.stringify({ data: '123' }));

      await expect(api.request('get', '/test')).resolves.toEqual({
        data: '123',
      });
      expect(jest.getTimerCount()).toEqual(0);
    });

    it('should clear the timer when the request fails', async () => {
      jest.useFakeTimers();
      fetch.mockRejectOnce(new TypeError('Failed to fetch'));

      await expect(api.request('get', '/test')).rejects.toThrow(
        'Failed to fetch',
      );
      expect(jest.getTimerCount()).toEqual(0);
    });
  });

  describe('get', () => {
    it('should make a GET request', async () => {
      await api.get('/test');

      expect(fetch.mock.calls.length).toEqual(1);
      expect(fetch.mock.calls[0][0]).toEqual(
        'https://test.swell.store/api/test',
      );
      expect(fetch.mock.calls[0][1]).toHaveProperty('method', 'get');
    });

    it('should make a GET request with query string', async () => {
      await api.get('/test', { foo: 'bar' });

      expect(fetch.mock.calls.length).toEqual(1);
      expect(fetch.mock.calls[0][0]).toEqual(
        'https://test.swell.store/api/test?foo=bar',
      );
    });

    it('should make a GET request with ID', async () => {
      await api.get('/test', '12345');

      expect(fetch.mock.calls.length).toEqual(1);
      expect(fetch.mock.calls[0][0]).toEqual(
        'https://test.swell.store/api/test/12345',
      );
    });

    it('should make a GET request with merged query string', async () => {
      await api.get('/test?one=two', { foo: 'bar' });

      expect(fetch.mock.calls.length).toEqual(1);
      expect(fetch.mock.calls[0][0]).toEqual(
        'https://test.swell.store/api/test?one=two&foo=bar',
      );
    });

    it('should make a GET request with complex query string', async () => {
      await api.get('/test?one=two', { foo: [{ id: 1 }, { id: 2 }] });

      expect(fetch.mock.calls.length).toEqual(1);
      expect(fetch.mock.calls[0][0]).toEqual(
        'https://test.swell.store/api/test?one=two&foo%5B0%5D%5Bid%5D=1&foo%5B1%5D%5Bid%5D=2',
      );
    });
  });

  describe('put', () => {
    it('should make a PUT request', async () => {
      await api.put('/test', { foo: 'bar' });

      expect(fetch.mock.calls.length).toEqual(1);
      expect(fetch.mock.calls[0][0]).toEqual(
        'https://test.swell.store/api/test',
      );
      expect(fetch.mock.calls[0][1]).toHaveProperty('method', 'put');
    });
  });

  describe('post', () => {
    it('should make a POST request', async () => {
      await api.post('/test', { foo: 'bar' });

      expect(fetch.mock.calls.length).toEqual(1);
      expect(fetch.mock.calls[0][0]).toEqual(
        'https://test.swell.store/api/test',
      );
      expect(fetch.mock.calls[0][1]).toHaveProperty('method', 'post');
    });
  });

  describe('delete', () => {
    it('should make a POST request', async () => {
      await api.delete('/test', { foo: 'bar' });

      expect(fetch.mock.calls.length).toEqual(1);
      expect(fetch.mock.calls[0][0]).toEqual(
        'https://test.swell.store/api/test',
      );
      expect(fetch.mock.calls[0][1]).toHaveProperty('method', 'delete');
    });
  });

  // Test standard models
  describe.each(['products', 'categories'])('%s', (model) => {
    describe('get', () => {
      it(`should make request to GET /${model}`, async () => {
        await api[model].get();

        expect(fetch.mock.calls.length).toEqual(1);
        expect(fetch.mock.calls[0][0]).toEqual(
          `https://test.swell.store/api/${model}`,
        );
        expect(fetch.mock.calls[0][1]).toHaveProperty('method', 'get');
      });

      it(`should make request to GET /${model} with query`, async () => {
        await api[model].get({ limit: 10, page: 1 });

        expect(fetch.mock.calls.length).toEqual(1);
        expect(fetch.mock.calls[0][0]).toEqual(
          `https://test.swell.store/api/${model}?limit=10&page=1`,
        );
      });

      it(`should make request to GET /${model}/id`, async () => {
        await api[model].get('12345');

        expect(fetch.mock.calls.length).toEqual(1);
        expect(fetch.mock.calls[0][0]).toEqual(
          `https://test.swell.store/api/${model}/12345`,
        );
      });

      it(`should make request to GET /${model}/id?query`, async () => {
        await api[model].get('12345', { query: '123' });

        expect(fetch.mock.calls.length).toEqual(1);
        expect(fetch.mock.calls[0][0]).toEqual(
          `https://test.swell.store/api/${model}/12345?query=123`,
        );
      });
    });
  });

  describe('options.useCamelCase', () => {
    it('should convert response keys to camcel case', async () => {
      fetch.resetMocks();
      fetch.mockResponse(JSON.stringify({ test_one: true, test_two: true }));
      api.init('test', 'pk_test', { useCamelCase: true });

      const response = await api.account.get();
      expect(response).toEqual({ testOne: true, testTwo: true });
    });

    it('should not mutate request data object', async () => {
      fetch.resetMocks();
      fetch.mockResponse(JSON.stringify({ test_one: true, test_two: true }));
      api.init('test', 'pk_test', { useCamelCase: true });

      const data = { query_test: true };
      await api.account.get(data);
      expect(data).toEqual({ query_test: true });
    });
  });

  describe('getCookie/setCookie', () => {
    it('should use the configured cookie handlers', () => {
      const cookies = { 'swell-session': 'session-a' };
      const setCookie = jest.fn();
      const client = api.create('test', 'pk_test', {
        getCookie: (name) => cookies[name],
        setCookie,
      });

      expect(client.getCookie('swell-session')).toBe('session-a');
      expect(client.getCookie('swell-session')).toBe(
        client.session.getCookie(),
      );

      client.setCookie('swell-locale', 'en-US', { path: '/shop' });

      expect(setCookie).toHaveBeenCalledWith('swell-locale', 'en-US', {
        path: '/shop',
      });
    });

    it('should fall back to the default cookie handlers before init', () => {
      const client = api.create();

      expect(client.getCookie('swell-session')).toBeUndefined();
      expect(() => client.setCookie('swell-session', 'x')).not.toThrow();
    });
  });
});

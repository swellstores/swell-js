import api from './api';

describe('events', () => {
  beforeEach(() => {
    api.init('test', 'pk_test');
  });

  describe('track', () => {
    it('should make request to POST /api/events', async () => {
      await api.events.track('product_viewed', {
        product_id: 'p1',
        variant_id: 'v1',
        url: 'https://test.example/products/mug',
      });

      expect(fetch.mock.calls.length).toEqual(1);
      expect(fetch.mock.calls[0][0]).toEqual(
        'https://test.swell.store/api/events',
      );
      expect(fetch.mock.calls[0][1]).toHaveProperty('method', 'post');
      expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
        type: 'product_viewed',
        product_id: 'p1',
        variant_id: 'v1',
        url: 'https://test.example/products/mug',
      });
    });
  });
});

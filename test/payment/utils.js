import mockPayment from '../../mocks/payment';

// The real Payment with its requests mocked
jest.mock('../../src/payment/payment.js', () => {
  const { default: Payment } = jest.requireActual(
    '../../src/payment/payment.js',
  );

  return class extends Payment {
    constructor(...args) {
      super(...args);

      Object.assign(this, mockPayment);
    }
  };
});

function mockWindow() {
  global.window = {
    location: {
      origin: 'http://test.swell.test',
      pathname: '/checkout',
      replace: jest.fn(),
    },
  };
}

function clearGlobal() {
  global.window = undefined;
  global.document = undefined;
}

export function describePayment(description, callback) {
  const request = jest.fn();
  const options = {};

  // eslint-disable-next-line jest/valid-title
  describe(description, () => {
    beforeEach(() => {
      mockWindow();
    });

    afterEach(() => {
      clearGlobal();
    });

    callback({ request }, options, mockPayment);
  });
}

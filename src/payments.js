import PaymentController from './payment';

export function withPayments(client) {
  client.options.signal?.throwIfAborted();
  if (!client.payment)
    client.payment = new PaymentController(client, client.options);
  return client;
}

import createApi from './client';
import { withPayments } from './payments';

function create(store, key, options) {
  const client = withPayments(createApi());
  if (store) client.init(store, key, options);
  return client;
}

const instance = create();
instance.create = create;

export default instance;

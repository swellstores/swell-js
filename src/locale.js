import { find } from './utils';

function methods(api, opt) {
  return {
    code: null,
    state: null,

    list() {
      return opt.api.settings.get('store.locales', []);
    },

    async select(locale) {
      this.set(locale);
      opt.setCookie('swell-locale', locale);
      opt.api.settings.locale = locale;
      return await api.request('put', '/session', { locale });
    },

    selected() {
      if (this.code) {
        return this.code;
      }
      const storeLocale = opt.api.settings.getStoreLocale();
      const cookieLocale = opt.getCookie('swell-locale');
      opt.api.settings.locale = cookieLocale || storeLocale;
      return cookieLocale || storeLocale;
    },

    get() {
      if (!this.code) {
        this.code = this.selected();
      }
      if (!this.state) {
        return this.set(this.code);
      }
      return this.state;
    },

    set(code) {
      this.code = code;

      const list = this.list();

      // Until settings load, the list is a pending Promise: cache nothing
      if (list && typeof list.then === 'function') {
        list.catch(() => {}); // callers that await settings report the error
        this.state = null;
        return {};
      }

      this.state = find(list, { code }) || {};
      return this.state;
    },
  };
}

export default methods;

/**
 * Served by the session zone as `/_shell/sw-stub.js`, and put first in the HTML pages of a
 * Service whose Sharer switched "Pretend its service worker is installed" on.
 *
 * WHY. A session's origin has PeerShare's own worker, which controls every page and answers
 * every request. The app's page cannot register one of its own: the request for its script is
 * not carried, and `register()` rejects. An app that treats that as fatal never starts.
 *
 * WHAT IT DOES. `register()` resolves with a registration that does nothing, and
 * `getRegistration(s)` return what was registered. Nothing else changes: `ready` and
 * `controller` are still PeerShare's own worker's, which is why an app that merely waits for
 * them already works. The app's worker never runs: nothing is cached or intercepted, no push
 * arrives, and a message the app sends to "its" worker is answered by no one.
 *
 * WHAT IT IS NOT FOR. Apps that work when `register()` fails: leave this off. Apps that need
 * their worker to DO something (an offline cache, a request mock) cannot be helped by this.
 */

interface StubRegistration {
  scope: string;
  installing: null;
  waiting: null;
  active: null;
  navigationPreload: Record<string, unknown>;
  onupdatefound: null;
  update(): Promise<StubRegistration>;
  unregister(): Promise<boolean>;
  addEventListener(): void;
  removeEventListener(): void;
  dispatchEvent(): boolean;
}

const container = navigator.serviceWorker;
if (container != null) {
  const registrations = new Map<string, StubRegistration>();
  const register = async (
    script: string | URL,
    options?: { scope?: string },
  ): Promise<StubRegistration> => {
    const scriptUrl = new URL(String(script), location.href);
    const scope = new URL(options?.scope ?? "./", scriptUrl).href;
    const existing = registrations.get(scope);
    if (existing != null) return existing;
    const registration: StubRegistration = {
      scope,
      installing: null,
      waiting: null,
      active: null,
      navigationPreload: {
        enable: async () => {},
        disable: async () => {},
        setHeaderValue: async () => {},
        getState: async () => ({ enabled: false, headerValue: "true" }),
      },
      onupdatefound: null,
      update: async () => registration,
      unregister: async () => registrations.delete(scope),
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    };
    registrations.set(scope, registration);
    return registration;
  };

  Object.defineProperties(container, {
    register: { value: register, configurable: true },
    getRegistration: {
      value: async (url?: string | URL) => {
        const at = new URL(String(url ?? "./"), location.href).href;
        return [...registrations.values()].find((r) => at.startsWith(r.scope));
      },
      configurable: true,
    },
    getRegistrations: { value: async () => [...registrations.values()], configurable: true },
  });
}

/**
 * The Sharer's page, the hub: `/` (and `/peer-share`). Sharing starts as soon
 * as the page is open, and stops with the tab (ADR 0001). Services without
 * CORS go through the local proxy, which is checked only when it is in use:
 * after its settings are saved or come from a link, or on its first request.
 */

import type { ExtensionRelay } from "@statewalker/peershare.share";
import { createRuntime, StartSharing, sharedAcrossTabs } from "@statewalker/peershare.share";
import {
  browserMesh,
  findExtension,
  idbGuestStore,
  idbSharerStore,
  watchForExtension,
} from "@statewalker/peershare.share/browser";
import {
  AcceptedInvitations,
  PeerShareProvider,
  ProxyCard,
  SharerScreen,
} from "@statewalker/peershare.share-react";
import { useEffect, useRef, useState } from "react";
import { type BridgeDiagnosis, diagnoseBridge } from "./bridge-diagnosis.js";
import { BUILD } from "./build.js";
import type { PeerShareConfig } from "./config.js";
import { pageLog } from "./diagnostics.js";
import { forgetInvitation, INVITATIONS_KEY, loadInvitations } from "./invitations.js";
import {
  loadPreferProxy,
  loadProxySettings,
  PREFER_PROXY_KEY,
  KEY as PROXY_SETTINGS_KEY,
  proxySupported,
  type ProxySettings as Settings,
  savePreferProxy,
  saveProxySettings,
} from "./proxy-settings.js";

/** The published launcher: copies of the page elsewhere (`local/serve.mjs`) do not serve `/proxy/`. */
const PROXY_COMMAND = "curl -fsSL https://peershare.sandclaw.ai/proxy/peershare-proxy.sh | sh";

export function SharerApp({ config }: { config: PeerShareConfig }) {
  const fromLink = location.hash.includes("localUrl=");
  const [settings, setSettings] = useState(() => loadProxySettings(window));
  const current = useRef(settings);
  current.current = settings;
  const [diagnosis, setDiagnosis] = useState<BridgeDiagnosis | "checking">();
  const checked = useRef(false);
  // The browser extension, once found: it stands in for the local proxy.
  const extension = useRef<ExtensionRelay | undefined>(undefined);
  const [extensionVersion, setExtensionVersion] = useState<string>();
  // The extension carries the guests' cookies (0.5.0 on); the proxy is still needed for live
  // connections that check the cookie or origin. When both are there, the extension is used unless
  // the Sharer says otherwise.
  const [preferProxy, setPreferProxy] = useState(() => loadPreferProxy(window));
  const preferred = useRef(preferProxy);
  preferred.current = preferProxy;
  const latest = useRef(0);
  // The invitations this browser accepted: a receiver who opens the home page sees whom to go back to.
  const [accepted, setAccepted] = useState(() => loadInvitations(localStorage));

  const [log] = useState(() =>
    pageLog("hub", () => ({
      proxy: current.current.url,
      extension:
        extension.current != null
          ? `${extension.current.version} (${extension.current.commit ?? "unknown"})`
          : "none",
    })),
  );

  const check = async () => {
    checked.current = true;
    // Only the latest check may report: an older one (a filtered port hangs) must not overwrite it.
    const run = ++latest.current;
    setDiagnosis("checking");
    const { url, key } = current.current;
    const result = await diagnoseBridge({
      localUrl: url,
      token: key,
      onProxy: (which) => log.info("proxy: answered", `${url}: PeerShare Proxy ${which}`),
    });
    log[result === "ok" ? "info" : "warn"]("proxy: checked", `${url} → ${result}`);
    if (run === latest.current) setDiagnosis(result);
  };

  const [rt] = useState(() => {
    const runtime = createRuntime();
    // One hub for all of this browser's PeerShare tabs: the others show it and act on it.
    sharedAcrossTabs({
      log,
      store: idbSharerStore(),
      extension: () => (preferred.current ? undefined : extension.current),
      // Read per request; the first request through the proxy checks it.
      bridge: () => {
        if (!checked.current) void check();
        return { base: current.current.url, token: current.current.key };
      },
      mesh: browserMesh({
        relayAddrs: config.relayAddrs,
        invitePage: config.invitePage ?? `${location.origin}/invite`,
        dev: config.dev ?? false,
      }),
    }).contribute(runtime);
    return runtime;
  });
  useEffect(() => {
    void rt.commands.call(StartSharing, undefined).promise;
    if (fromLink) void check();
    const useExtension = (found: Awaited<ReturnType<typeof findExtension>>) => {
      log.info(
        "extension:",
        found != null ? `found, ${found.version} (${found.commit ?? "unknown"})` : "not installed",
      );
      extension.current = found;
      setExtensionVersion(found?.version);
    };
    void findExtension().then(useExtension);
    // Installed or updated while this page is open: found without a reload.
    const stopWatching = watchForExtension(useExtension);
    // Settings saved in another tab: whichever tab runs the hub uses them from now on.
    const onStorage = (event: StorageEvent) => {
      // Accepted in another tab, or deleted there.
      if (event.key === INVITATIONS_KEY) setAccepted(loadInvitations(localStorage));
      if (event.key === PREFER_PROXY_KEY) setPreferProxy(loadPreferProxy(window));
      if (event.key !== PROXY_SETTINGS_KEY) return;
      const next = loadProxySettings(window);
      current.current = next;
      setSettings(next);
    };
    window.addEventListener("storage", onStorage);
    return () => {
      stopWatching();
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const save = (next: Settings) => {
    saveProxySettings(window, next);
    current.current = next;
    setSettings(next);
    void check();
  };

  return (
    <PeerShareProvider rt={rt}>
      <SharerScreen
        version={BUILD.version}
        invitations={
          <AcceptedInvitations
            invitations={accepted.map((i) => ({
              sharerPeerId: i.sharerPeerId,
              sharerName: i.sharerName,
              href: i.link,
              lastOpened: new Date(i.lastOpenedAt),
            }))}
            onForget={async (sharerPeerId) => {
              // The key first: an entry gone from the list must not leave a way back in. This
              // page runs the hub, not a Guest, so the Guest's identity is deleted where it
              // is kept. A session open in another tab ends with that tab.
              try {
                await idbGuestStore().clear(sharerPeerId);
                setAccepted(forgetInvitation(localStorage, sharerPeerId));
              } catch (error) {
                log.error("invitation: could not be deleted", error);
              }
            }}
          />
        }
        proxy={
          <ProxyCard
            status={
              extensionVersion != null && !preferProxy ? "extension" : (diagnosis ?? "unchecked")
            }
            extensionVersion={extensionVersion}
            preferProxy={preferProxy}
            onPreferProxy={(on) => {
              savePreferProxy(window, on);
              setPreferProxy(on);
              // The proxy is used from now on: is it there?
              if (on) void check();
            }}
            extensionLatest={BUILD.extension}
            settings={settings}
            command={PROXY_COMMAND}
            supported={proxySupported(navigator.userAgent)}
            onSave={save}
            onCheck={() => void check()}
          />
        }
      />
    </PeerShareProvider>
  );
}

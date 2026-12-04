/**
 * The extension's background worker: relays the PeerShare page's requests
 * (forwarded by the content script) to local Services.
 */

import { COMMIT } from "./build.js";
import { chromeExchange, watchAnswers } from "./exchange.js";
import { pageAllowed, relay } from "./relay.js";
import { anyWebsite } from "./settings.js";
import { serveSockets } from "./sockets.js";
import { type JsonRequest, requestFromJson, responseToJson } from "./wire.js";

const version = chrome.runtime.getManifest().version;
const exchange = chromeExchange();
watchAnswers();
serveSockets();

/**
 * A content script runs only in pages loaded after the extension, so the PeerShare tabs that are
 * already open would need a reload to find it. Started in them here, when the extension is
 * installed or updated (or Chrome restarts it): the script announces itself to the page
 * (`ready`), and takes over from a copy left by an earlier version.
 */
async function startInOpenTabs(): Promise<void> {
  const matches = chrome.runtime.getManifest().content_scripts?.flatMap((c) => c.matches ?? []);
  if (matches == null || matches.length === 0) return;
  for (const tab of await chrome.tabs.query({ url: matches })) {
    if (tab.id == null) continue;
    // A tab that cannot be scripted (a discarded one, a page that went away): left as it is.
    await chrome.scripting
      .executeScript({ target: { tabId: tab.id }, files: ["content.js"] })
      .catch(() => {});
  }
}
chrome.runtime.onInstalled.addListener(() => void startInOpenTabs());

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "relay") return false;
  // Defense in depth: the content script runs only on these pages anyway.
  if (sender.id !== chrome.runtime.id || !pageAllowed(sender.url)) {
    sendResponse({ error: "This page may not use the PeerShare extension." });
    return false;
  }
  // Read per request: the popup's switch applies at once.
  anyWebsite()
    .then((on) =>
      relay(requestFromJson(message.request as JsonRequest), {
        version,
        commit: COMMIT,
        anyWebsite: on,
        exchange,
      }),
    )
    .then(responseToJson)
    .then(sendResponse, (error: unknown) => sendResponse({ error: String(error) }));
  // The answer comes later: keep the channel open.
  return true;
});

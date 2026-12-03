#!/usr/bin/env tsx
/**
 * `pnpm --filter @statewalker/difficult.app start [--features a,b|all] [--shop-port N] [--auth-port N]`
 *
 * The app on its own, for sharing by hand: add the shop's address in PeerShare, list the auth
 * address under "Other addresses of this app", and flip features at `/__difficult`.
 */

import { parseArgs } from "node:util";
import { startDifficultApp } from "./app.ts";
import { FEATURE_NAMES, FEATURES, isFeature } from "./features.ts";

const { values } = parseArgs({
  options: {
    features: { type: "string", default: "" },
    "shop-port": { type: "string", default: "0" },
    "auth-port": { type: "string", default: "0" },
  },
});
const wanted =
  values.features === "all" ? FEATURE_NAMES : (values.features ?? "").split(",").filter(Boolean);
const unknown = wanted.filter((f) => !isFeature(f));
if (unknown.length > 0) {
  console.error(`unknown features: ${unknown.join(", ")}\nknown: ${FEATURE_NAMES.join(", ")}`);
  process.exit(1);
}
const app = await startDifficultApp({
  features: wanted.filter(isFeature),
  shopPort: Number(values["shop-port"]),
  authPort: Number(values["auth-port"]),
});
console.log(`Difficult App
  shop   ${app.shopOrigin}     share this address
  auth   ${app.authOrigin}     list it under "Other addresses of this app"
  api    ${app.apiOrigin}     a backend: leave it out, and ask for it as a Guest (feature api-host)
  admin  ${app.shopOrigin}/__difficult   switch features on and off

features on: ${app.features().join(", ") || "none"}
${FEATURE_NAMES.map((f) => `  ${f.padEnd(15)} ${FEATURES[f].title}`).join("\n")}`);

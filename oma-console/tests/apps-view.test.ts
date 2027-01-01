import assert from "node:assert/strict";
import { test } from "node:test";
import { readAppsSelection, appState, appCardActions, campaignsNeeding, campaignsUsing, nameList } from "../lib/apps/apps-view";

test("campaign handoffs accept one valid app and intent, and generate a fixed internal return route", () => {
  assert.deepEqual(readAppsSelection({ app: "wordpress", intent: "start", campaign: "my-campaign" }), {
    appId: "wordpress", intent: "start", backHref: "/campaigns/my-campaign?view=tools", invalid: false,
  });
  assert.deepEqual(readAppsSelection({ app: ["wordpress", "ghost"], intent: "remove", campaign: "//other.test" }), {
    appId: undefined, intent: undefined, backHref: undefined, invalid: true,
  });
  assert.equal(readAppsSelection({ campaign: "a%2Fb" }).backHref, undefined);
});

test("installed states offer appropriate lifecycle actions without treating degraded apps as uninstalled", () => {
  assert.deepEqual(appCardActions("stopped"), ["start", "remove"]);
  assert.deepEqual(appCardActions("healthy"), ["stop", "restart", "remove"]);
  assert.deepEqual(appCardActions("degraded"), ["stop", "restart", "remove"]);
  assert.deepEqual(appCardActions("starting"), []);
  assert.deepEqual(appCardActions("new-state"), ["remove"]);
  assert.equal(appState("running").label, "Running");
  assert.equal(appState("healthy").label, "Healthy");
  assert.equal(appState("degraded").label, "Degraded");
  assert.equal(appState("stopped").label, "Stopped");
});

test("an app counts as unused only when every campaign could be read", () => {
  const blog = { id: "seo", name: "SEO Blog Engine" }, posts = { id: "posts", name: "Founder Posts" };
  const usage = { apps: { wordpress: [blog] }, waiting: { wordpress: [posts], ghost: [posts] }, unread: [] };
  assert.deepEqual(campaignsUsing(usage, "wordpress"), [blog], "Founder Posts only waits for it");
  assert.deepEqual(campaignsUsing(usage, "ghost"), []);
  assert.deepEqual(campaignsNeeding(usage, "wordpress"), [blog, posts]);
  assert.deepEqual(campaignsNeeding(usage, "ghost"), [posts]);
  assert.deepEqual(campaignsNeeding(usage, "umami"), []);
  const some = { ...usage, waiting: {}, unread: [posts] };
  assert.deepEqual(campaignsUsing(some, "wordpress"), [blog]);
  assert.equal(campaignsUsing(some, "umami"), undefined, "Founder Posts may use it");
  assert.equal(campaignsNeeding(some, "umami"), undefined);
  assert.equal(campaignsUsing(undefined, "wordpress"), undefined);
  assert.equal(nameList([blog, posts]), "SEO Blog Engine and Founder Posts");
});

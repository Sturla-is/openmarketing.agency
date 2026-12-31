/** Settings → Passwords: the accounts listed without a password, and one password fetched only when the owner asks. */

import assert from "node:assert/strict";
import { createServer } from "node:http";
import Module, { createRequire } from "node:module";
import { test, type TestContext } from "node:test";
import { NextRequest } from "next/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { PasswordSettings } from "../components/settings/password-settings";
import { SettingsNavigation } from "../components/settings/settings-navigation";
import { productAccountHref, readSavedAccounts, revealPasswordResponse } from "../lib/server/settings/saved-accounts";
import { RevealError, revealPassword, type SavedAccounts } from "../lib/settings/saved-accounts";
import { copyText, CopyError } from "../lib/shared/copy-text";
import { routeShape } from "../lib/shared/product-analytics";
import { allTools } from "../lib/server/mcp/tools";

// The sign-in proxy reaches `server-only` modules, which load only on the server under Next.js.
const require = createRequire(import.meta.url);
const serverOnly = new Module(require.resolve("server-only"));
serverOnly.exports = {};
serverOnly.loaded = true;
require.cache[require.resolve("server-only")] = serverOnly;

const origin = "http://localhost:3000";
const secret = "dummy-Pass-1";
const oldSecret = "dummy-Old-0";
const owner = async () => ({ id: "owner" });
const row = (more: object = {}) => ({
  id: "oma_account_1", kind: "directory", name: "Toolhub", site: "https://www.toolhub.example/", identifier: "me@acme.example",
  made_by: "oma", created_at: "2026-11-02T08:00:00Z", changed_at: "2026-12-03T08:00:00+00:00", reset_pending: false, has_previous: false,
  revealable: true, ...more,
});

/** A Workspace that answers as the plan's contract says, and what it was asked. */
async function workspace(t: TestContext, answer: (path: string, method: string) => [number, unknown]) {
  const calls: { path: string; method: string; body: string }[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; }).on("end", () => {
      calls.push({ path: request.url!, method: request.method!, body });
      const [status, value] = answer(request.url!, request.method!);
      response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(value));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const saved = { ...process.env };
  const address = server.address();
  process.env.OMA_WORKSPACE_URL = `http://127.0.0.1:${typeof address === "object" && address?.port}`;
  process.env.OMA_WORKSPACE_API_KEY = "a".repeat(64);
  delete process.env.OMA_WORKSPACE_API_KEY_FILE;
  t.after(() => { process.env = saved; server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); });
  return calls;
}

const ask = (id = "oma_account_1", { body = "{}", headers = {}, search = "" }: { body?: string; headers?: Record<string, string>; search?: string } = {}) =>
  new Request(`${origin}/api/settings/passwords/${id}${search}`, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: origin, "Sec-Fetch-Site": "same-origin", ...headers }, body,
  });
const draw = (saved: Partial<SavedAccounts>) =>
  renderToStaticMarkup(createElement(PasswordSettings, { saved: { accounts: [], unavailable: [], skipped: 0, ...saved } }));

test("the list keeps no password, unsafe link or unreadable account the Workspace sends", async (t) => {
  await workspace(t, () => [200, { accounts: [
    row({ password: secret, previous_password: oldSecret }), row({ id: "two", site: "javascript:alert(1)", changed_at: "soon" }),
    row({ id: "../two" }), row({ kind: "database" }), row({ id: "three", kind: "product", revealable: true }),
  ], unavailable: [{ source: "apps", message: "The app manager didn’t answer." }] }]);
  const saved = await readSavedAccounts();
  assert.doesNotMatch(JSON.stringify(saved), /dummy/);
  assert.deepEqual(saved.accounts.map(({ id }) => id), ["oma_account_1", "two", "three"]);
  assert.equal(saved.skipped, 2);
  assert.deepEqual([saved.accounts[1].site, saved.accounts[1].changedAt], [null, null]);
  assert.equal(saved.accounts[2].revealable, false, "a product password is never offered, whatever the Workspace says");
  assert.deepEqual(saved.unavailable, [{ source: "apps", message: "The app manager didn’t answer." }]);
});

test("a vault that can't be opened, an older OMA and a broken answer each say so", async (t) => {
  let answer: [number, unknown] = [503, { message: "OMA can’t open its password vault." }];
  await workspace(t, () => answer);
  assert.equal((await readSavedAccounts()).error, "OMA can’t open its password vault.");
  answer = [404, { message: "Unknown workspace request." }];
  assert.match((await readSavedAccounts()).error ?? "", /Update OMA/);
  answer = [200, { password: secret }];
  assert.match((await readSavedAccounts()).error ?? "", /^Couldn’t read the accounts/);
  assert.match(draw({ error: "OMA can’t open its password vault." }), /role="alert">OMA can’t open its password vault\.</);
});

test("a password needs the owner's session, the Console's own page and a valid request before OMA is asked", async (t) => {
  const calls = await workspace(t, () => [200, { password: secret, previous_password: null }]);
  const status = async (request: Request, id = "oma_account_1", who: Parameters<typeof revealPasswordResponse>[2] = owner) => {
    const response = await revealPasswordResponse(request, id, who);
    assert.match(response.headers.get("cache-control") ?? "", /no-store/);
    assert.doesNotMatch(await response.text(), /dummy/);
    return response.status;
  };
  assert.equal(await status(ask(), undefined, async () => null), 401);
  assert.equal(await status(ask(undefined, { headers: { Origin: "https://other.example" } })), 403);
  assert.equal(await status(ask(undefined, { headers: { "Sec-Fetch-Site": "cross-site" } })), 403);
  assert.equal(await status(new Request(`${origin}/api/settings/passwords/x`, { method: "POST", body: "{}" })), 403);
  assert.equal(await status(ask(undefined, { headers: { "Content-Type": "text/plain" } })), 415);
  assert.equal(await status(ask(undefined, { search: "?id=1" })), 422);
  assert.equal(await status(ask(undefined, { body: '{"all":true}' })), 422);
  assert.equal(await status(ask(undefined, { body: "{" })), 400);
  for (const id of ["..", "a/b", "a%2Fb", "", "a?b", "x".repeat(201)]) assert.equal(await status(ask(), id), 404, id);
  assert.equal(calls.length, 0);
});

test("the owner gets the password and the old one, uncached; a failure never carries what the vault said", async (t) => {
  let answer: [number, unknown] = [200, { password: secret, previous_password: oldSecret }];
  const calls = await workspace(t, () => answer);
  const logged = t.mock.method(console, "error", () => {});
  const good = await revealPasswordResponse(ask(), "oma_account_1", owner);
  assert.equal(good.status, 200);
  assert.match(good.headers.get("cache-control") ?? "", /no-store/);
  assert.deepEqual(await good.json(), { password: secret, previousPassword: oldSecret });
  assert.deepEqual(calls, [{ path: "/workspace/accounts/oma_account_1/reveal", method: "POST", body: "{}" }]);
  for (const [status, value, expected] of [
    [404, { message: `no ${secret}` }, 404], [403, { message: `no ${secret}` }, 403], [503, { message: `no ${secret}` }, 503],
    [500, { message: `no ${secret}` }, 503], [200, { password: "", previous_password: secret }, 503], [200, { password: secret }, 503],
  ] as const) {
    answer = [status, value];
    const response = await revealPasswordResponse(ask(), "oma_account_1", owner);
    assert.equal(response.status, expected);
    assert.doesNotMatch(await response.text(), /dummy/);
  }
  assert.equal(logged.mock.callCount(), 0);
});

test("signed out, the page goes to sign-in and the password route answers its own 401", async () => {
  const { proxy } = await import("../proxy");
  const page = await proxy(new NextRequest(`${origin}/settings/passwords`));
  assert.match(page.headers.get("location") ?? "", /\/login\?next=%2Fsettings%2Fpasswords$/);
  const route = await proxy(new NextRequest(`${origin}/api/settings/passwords/oma_account_1`, { method: "POST" }));
  assert.equal(route.headers.get("location"), null);
});

test("each account shows who made its password, when it changed and what to know about it", async (t) => {
  await workspace(t, () => [200, { accounts: [
    row({ made_by: "oma-reset", reset_pending: true, has_previous: true }),
    row({ id: "inbox", kind: "mailbox", name: "listings@acme.example", site: null, made_by: "you", changed_at: null }),
    row({ id: "umami", kind: "app", name: "Umami", identifier: "admin", made_by: "install", created_at: null, changed_at: null }),
    row({ id: "product", kind: "product", name: "app.acme.example", revealable: false }),
  ], unavailable: [] }]);
  const saved = await readSavedAccounts();
  const html = draw(saved);
  const titles = [...html.matchAll(/<h3[^>]*>([^<]+)</g)].map(([, title]) => title);
  assert.deepEqual(titles, ["Online accounts", "Listing inbox", "Apps on this server", "Your product’s test account"]);
  assert.match(html, /Reset waiting/);
  assert.match(html, /hasn’t confirmed this reset yet\. If the new password doesn’t work, use the old one\./);
  assert.match(html, /OMA reset the password through the listing inbox · <time[^>]*>Last changed Dec 3, 2026</);
  assert.match(html, /You gave OMA the password · <time[^>]*>Saved Nov 2, 2026</);
  assert.match(html, /href="https:\/\/www\.toolhub\.example\/"[^>]*>toolhub\.example</);
  assert.match(html, /from when the app was installed\. If you changed it inside the app, OMA doesn’t know the new one\./);
  assert.equal(html.match(/>Show</g)?.length, 3, "every account but the product's");
  assert.match(html, /can’t be shown\..*href="\/campaigns"/);
  assert.match(draw({ accounts: [{ ...saved.accounts[3], changeHref: "/campaigns/launch?view=settings#app-sign-in" }] }),
    /href="\/campaigns\/launch\?view=settings#app-sign-in">Change it in the campaign’s Setup</);
});

test("an empty list says what will show there; a part that can't be read isn't called empty", () => {
  assert.match(draw({}), /No passwords yet/);
  const partly = draw({ unavailable: [{ source: "apps", message: "The app manager didn’t answer." }] });
  assert.match(partly, /Apps on this server.*The app manager didn’t answer\./);
  assert.doesNotMatch(partly, /No passwords yet/);
  assert.match(draw({ skipped: 1 }), /1 account has data OMA couldn’t read/);
});

test("the desktop app has no hosted apps, so nothing about them shows; a server says when they can't be reached", async (t) => {
  const message = "OMA can't reach your apps right now, so their sign-ins may be missing or out of date.";
  const unread = { source: "product", message: "OMA can't read the test accounts for your product right now." };
  let answer: object = { accounts: [row(), row({ id: "umami", kind: "app", name: "Umami", made_by: "install" }), { kind: "app" }],
    unavailable: [{ source: "apps", message }, unread] };
  await workspace(t, () => [200, answer]); // puts the environment back afterwards
  delete process.env.OMA_DESKTOP;
  const server = await readSavedAccounts();
  assert.deepEqual([server.accounts.length, server.unavailable.length, server.skipped], [2, 2, 1]);
  assert.match(draw(server), /Apps on this server.*can&#x27;t reach your apps/);
  process.env.OMA_DESKTOP = "1";
  const desktop = await readSavedAccounts();
  assert.deepEqual(desktop.accounts.map(({ id }) => id), ["oma_account_1"]);
  assert.deepEqual([desktop.unavailable, desktop.skipped], [[unread], 0], "what else can't be read is still said");
  assert.doesNotMatch(draw(desktop), /Apps on this server|your apps/);
  answer = { accounts: [], unavailable: [{ source: "apps", message }] };
  const empty = renderToStaticMarkup(createElement(PasswordSettings, { saved: await readSavedAccounts(), desktop: true }));
  assert.match(empty, /No passwords yet/);
  assert.doesNotMatch(empty, /app/i);
  assert.match(draw({}), /connects your listing inbox or installs an app, its password shows here\./);
});

test("a product's test account links to the campaign that signs in with it", () => {
  const account = { id: "x", kind: "product", site: "https://app.acme.example/", identifier: "qa@acme.example" } as SavedAccounts["accounts"][number];
  const login = { url: "", why: "", noSignIn: false, saved: { id: "vault_1", origin: "https://app.acme.example", identifier: "qa@acme.example", state: "works" as const, note: "" } };
  assert.equal(productAccountHref(account, [{ id: "launch", installationState: "installed", appLogin: login }]), "/campaigns/launch?view=settings#app-sign-in");
  assert.equal(productAccountHref(account, [{ id: "launch", appLogin: login }]), "/campaigns/launch/connect");
  assert.equal(productAccountHref({ ...account, identifier: "other" }, [{ id: "launch", appLogin: login }]), undefined);
});

test("the browser posts for a password, and says when the session is over", async (t) => {
  let response = Response.json({ password: secret, previousPassword: null });
  const fetched = t.mock.method(globalThis, "fetch", async () => response);
  const signal = new AbortController().signal;
  assert.deepEqual(await revealPassword("oma_account_1", signal), { password: secret, previousPassword: null });
  const [url, init] = fetched.mock.calls[0].arguments as unknown as [string, RequestInit];
  assert.deepEqual([url, init.method, init.cache], ["/api/settings/passwords/oma_account_1", "POST", "no-store"]);
  response = Response.json({ error: "Sign in" }, { status: 401 });
  await assert.rejects(revealPassword("oma_account_1", signal), (error) => error instanceof RevealError && error.signIn);
  response = Response.json({ error: "This password can’t be shown." }, { status: 403 });
  await assert.rejects(revealPassword("oma_account_1", signal), /can’t be shown/);
});

test("a copy waits for its text, reports a failed fetch as such, and fetches nothing without a clipboard", async (t) => {
  const real = Object.getOwnPropertyDescriptor(globalThis, "navigator")!;
  const clipboard = (value: unknown) => Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: value } });
  t.after(() => Object.defineProperty(globalThis, "navigator", real));
  const written: string[] = [];
  clipboard({ writeText: async (value: string) => { written.push(value); } });
  await copyText(async () => secret);
  await copyText(oldSecret);
  assert.deepEqual(written, [secret, oldSecret]);
  await assert.rejects(copyText(async () => { throw new RevealError("Gone."); }), /Gone\./);
  clipboard({ writeText: async () => { throw new Error("denied"); } });
  await assert.rejects(copyText(secret), CopyError);
  clipboard(undefined);
  await assert.rejects(copyText(async () => assert.fail("must not fetch")), CopyError);
});

test("Passwords is a Settings tab, a plain route word, and no MCP tool", () => {
  assert.match(renderToStaticMarkup(createElement(SettingsNavigation, { current: "passwords" })),
    /aria-current="page" href="\/settings\/passwords">Passwords</);
  assert.equal(routeShape("/settings/passwords"), "/settings/passwords");
  assert.equal(routeShape("/api/settings/passwords/oma_account_1"), "/api/settings/passwords/:id");
  assert.deepEqual(allTools().filter(({ covers }) => covers.some((id) => id.includes("settings/passwords"))), []);
});

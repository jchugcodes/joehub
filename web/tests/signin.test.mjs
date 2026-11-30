import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { decide } from "../lib/gate.mjs";
import { installExpiredFetch, isExpiredApiResponse } from "../lib/expired-fetch.mjs";
import { beginOidc } from "../lib/oidc.mjs";
import { seal } from "../lib/seal.mjs";
import { renewed, safeNext, SESSION_TTL_MS, shouldRenew } from "../lib/session-ttl.mjs";
import { createStore } from "../lib/sessions.mjs";
import { loginHref, signinHref } from "../lib/signin.mjs";
import { createUpstashStore } from "../lib/store-upstash.mjs";
import { startFakeUpstash } from "./support/fakes.mjs";

const DAY = 24 * 60 * 60 * 1000;
const SECRET = "signin-test-secret";

test("a session renews at most once a day and never once it has ended", () => {
  const now = Date.parse("2026-06-01T00:00:00Z");
  const fresh = { createdAt: now, expiresAt: now + SESSION_TTL_MS, revoked: false };
  assert.equal(SESSION_TTL_MS, 180 * DAY);
  assert.equal(shouldRenew(fresh, now + DAY - 1), false);
  assert.equal(shouldRenew(fresh, now + DAY), true);
  assert.equal(renewed(fresh, now + 10 * DAY).expiresAt, now + 10 * DAY + SESSION_TTL_MS);
  assert.equal(renewed(fresh, now + 10 * DAY).createdAt, now);
  assert.equal(shouldRenew({ ...fresh, revoked: true }, now + 2 * DAY), false);
  assert.equal(shouldRenew(fresh, fresh.expiresAt), false);
  assert.equal(shouldRenew(null, now), false);
});

test("only a same-site page path is a place to come back to", () => {
  assert.equal(safeNext("/finance/spending?month=2026-05"), "/finance/spending?month=2026-05");
  for (const bad of ["", null, "https://evil.example/", "//evil.example", "/\\evil.example", "/api/finance/accounts", "/signin", "/signin?e=owner", "/x\nSet-Cookie:", `/${"a".repeat(600)}`]) {
    assert.equal(safeNext(bad), "/", String(bad));
  }
});

test("the sign-in page links keep where you were and ask for the chooser after a wrong account", () => {
  assert.equal(signinHref("expired", "/grocery"), "/signin?e=expired&next=%2Fgrocery");
  assert.equal(signinHref("made-up", "https://evil.example"), "/signin");
  assert.equal(loginHref("", "/grocery"), "/api/auth/login?next=%2Fgrocery");
  assert.equal(loginHref("owner", "/"), "/api/auth/login?pick=1");
  assert.equal(loginHref("expired", "//evil.example"), "/api/auth/login");
});

test("the Google request names the owner and keeps the destination in the transaction", async () => {
  const store = createStore();
  const config = { issuer: "https://issuer.example", clientId: "client-test", ownerEmail: "owner@example.com" };
  const fetchImpl = async () => ({
    ok: true,
    json: async () => ({
      issuer: config.issuer,
      authorization_endpoint: `${config.issuer}/authorize`,
      token_endpoint: `${config.issuer}/token`,
      jwks_uri: `${config.issuer}/jwks`,
    }),
  });
  const plain = await beginOidc(config, store, "http://127.0.0.1/api/auth/callback", 1, fetchImpl, { next: "/grocery" });
  const url = new URL(plain.url);
  assert.equal(url.searchParams.get("login_hint"), "owner@example.com");
  assert.equal(url.searchParams.get("prompt"), null);
  const txn = [...store.txns.values()][0];
  assert.equal(txn.next, "/grocery");
  const picked = await beginOidc(config, store, "http://127.0.0.1/api/auth/callback", 1, fetchImpl, { pick: true, next: "https://evil.example" });
  assert.equal(new URL(picked.url).searchParams.get("prompt"), "select_account");
  assert.equal([...store.txns.values()][1].next, "/");
});

test("middleware renews an older session once and leaves a fresh one alone", async () => {
  const fake = await startFakeUpstash();
  try {
    const env = {
      NODE_ENV: "production",
      JOEHUB_SESSION_SECRET: SECRET,
      JOEHUB_OIDC_ISSUER: "https://issuer.example",
      JOEHUB_OIDC_CLIENT_ID: "client-test",
      JOEHUB_OIDC_CLIENT_SECRET: "client-secret-test",
      JOEHUB_OWNER_SUB: "owner-subject",
      UPSTASH_REDIS_REST_URL: fake.url,
      UPSTASH_REDIS_REST_TOKEN: fake.token,
    };
    const store = createUpstashStore({ url: fake.url, token: fake.token });
    const now = Date.now();
    const session = {
      id: randomBytes(32).toString("hex"),
      deviceId: "device-1",
      createdAt: now - 30 * DAY,
      expiresAt: now + 2 * DAY,
      revoked: false,
      owner: "owner-subject",
      label: "browser",
    };
    await store.putSession(session, now);
    const cookie = await seal(SECRET, session.id);
    const request = () => new Request("http://127.0.0.1/finance", { headers: { cookie: `joehub_session=${cookie}` } });
    const first = await decide(request(), env, now);
    assert.equal(first.type, "next");
    assert.equal(first.refresh, cookie);
    assert.equal((await store.getSession(session.id, now)).expiresAt, now + SESSION_TTL_MS);
    const second = await decide(request(), env, now + 1000);
    assert.equal(second.type, "next");
    assert.equal(second.refresh, undefined);
    // Sign out everywhere still ends a renewed session.
    await store.revokeAll(session.owner, now + 2000);
    const after = await decide(request(), env, now + 3000);
    assert.equal(after.type, "redirect");
    assert.equal(after.location, "/signin?next=%2Ffinance");
  } finally {
    fake.stop();
  }
});

test("an ended session sends the page to sign-in once, and only for its own API", async () => {
  const origin = "https://joehub.example";
  const expired = { status: 401 };
  assert.equal(isExpiredApiResponse("/api/finance/accounts", expired, origin), true);
  assert.equal(isExpiredApiResponse("/api/finance/accounts", { status: 500 }, origin), false);
  assert.equal(isExpiredApiResponse("/api/session/logout", expired, origin), false);
  assert.equal(isExpiredApiResponse("/api/auth/login", expired, origin), false);
  assert.equal(isExpiredApiResponse("https://other.example/api/x", expired, origin), false);
  assert.equal(isExpiredApiResponse("/tasks", expired, origin), false);
  const visits = [];
  const win = {
    location: { origin, pathname: "/grocery", search: "?list=home", assign: (to) => visits.push(to) },
    fetch: async () => expired,
  };
  const undo = installExpiredFetch(win);
  await win.fetch("/api/grocery");
  await win.fetch("/api/grocery");
  assert.deepEqual(visits, ["/signin?next=%2Fgrocery%3Flist%3Dhome"]);
  undo();
  await win.fetch("/api/grocery");
  assert.equal(visits.length, 1);
});

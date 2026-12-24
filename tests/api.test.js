import test from "node:test";
import assert from "node:assert/strict";
import { ApiError, createClient } from "../js/api.js";

const KEY = "boomsky-session";
const DID = "did:plc:me";

const tokens = (n, did = DID) => ({ accessJwt: `a${n}`, refreshJwt: `r${n}`, did, handle: "me.test" });

const memory = () => {
  const map = new Map();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
};
const saved = (storage) => JSON.parse(storage.getItem(KEY));

const reply = (status, body) =>
  new Response(body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body), { status });
const expired = () => reply(400, { error: "ExpiredToken" });

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};
const tick = () => new Promise((resolve) => setImmediate(resolve));

const setup = ({ handler, stored = tokens(1), local = memory(), session = memory() } = {}) => {
  const calls = [];
  const signedOut = { count: 0 };
  const fetch = async (url, init) => {
    const call = {
      nsid: new URL(url).pathname.split("/").pop(),
      url,
      token: init.headers.Authorization?.slice(7),
      ...init,
    };
    calls.push(call);
    return handler(call);
  };
  if (stored) local.setItem(KEY, JSON.stringify(stored));
  const client = createClient({ fetch, local, session, onSignedOut: () => signedOut.count++ });
  client.restore();
  const count = (name) => calls.filter((call) => call.nsid.endsWith(name)).length;
  return { client, calls, count, local, session, signedOut };
};

// a1 is expired; refresh is answered by `onRefresh`.
const expiring = (onRefresh) => (call) => {
  if (call.nsid.endsWith("refreshSession")) return onRefresh(call);
  return call.token === "a1" ? expired() : reply(200, { ok: call.token });
};

test("signIn normalizes the identifier and persists by remember without the password", async () => {
  for (const remember of [true, false]) {
    const { client, calls, local, session } = setup({
      handler: () => reply(200, { ...tokens(2), email: "x@y.z" }),
    });
    await client.signIn({ identifier: "  @me.test ", password: "hunter2", remember });
    assert.equal(JSON.parse(calls[0].body).identifier, "me.test");
    const [used, unused] = remember ? [local, session] : [session, local];
    assert.deepEqual(saved(used), tokens(2));
    assert.equal(unused.getItem(KEY), null);
  }
});

test("signIn error messages", async () => {
  const cases = [
    [401, { error: "AuthenticationRequired" }, /Check your handle and app password/],
    [429, { error: "RateLimitExceeded" }, /rate limiting/],
    [401, { error: "AuthFactorTokenRequired" }, /app password instead/],
  ];
  for (const [status, body, message] of cases) {
    const { client } = setup({ handler: () => reply(status, body), stored: null });
    await assert.rejects(client.signIn({ identifier: "a", password: "b" }), { name: "ApiError", status, message });
  }
});

test("restore prefers session storage and tolerates corrupt or throwing storage", () => {
  const session = memory();
  session.setItem(KEY, JSON.stringify(tokens(7)));
  assert.equal(setup({ session }).client.session.accessJwt, "a7");

  const corrupt = memory();
  corrupt.setItem(KEY, "{nope");
  assert.equal(setup({ session: corrupt }).client.session.accessJwt, "a1");

  const boom = () => {
    throw new Error("denied");
  };
  const broken = { getItem: boom, setItem: boom, removeItem: boom };
  assert.equal(setup({ local: broken, session: broken, stored: null }).client.session, null);
});

test("sign in works when storage throws", async () => {
  const boom = () => {
    throw new Error("denied");
  };
  const broken = { getItem: boom, setItem: boom, removeItem: boom };
  const { client } = setup({
    local: broken,
    session: broken,
    stored: null,
    handler: (call) => {
      if (call.nsid.endsWith("createSession")) return reply(200, tokens(1));
      return expiring(() => reply(200, tokens(2)))(call);
    },
  });
  await client.signIn({ identifier: "a", password: "b", remember: true });
  assert.deepEqual(await client.getTimeline(), { ok: "a2" });
});

test("expiry refreshes once, retries once and keeps the location", async () => {
  for (const first of [expired, () => reply(401), () => reply(400, { error: "InvalidToken" })]) {
    const { client, calls, local, session, signedOut } = setup({
      handler: (call) => {
        if (call.nsid.endsWith("refreshSession")) return reply(200, tokens(2));
        return call.token === "a1" ? first() : reply(200, { ok: true });
      },
    });
    assert.deepEqual(await client.getTimeline({ limit: 5 }), { ok: true });
    assert.deepEqual(calls.map((call) => call.token), ["a1", "r1", "a2"]);
    assert.equal(calls[1].method, "POST");
    assert.deepEqual(saved(local), tokens(2));
    assert.equal(session.getItem(KEY), null);
    assert.equal(signedOut.count, 0);
  }
});

test("a second expiry after the retry is not refreshed again", async () => {
  const { client, count } = setup({
    handler: (call) => (call.nsid.endsWith("refreshSession") ? reply(200, tokens(2)) : expired()),
  });
  await assert.rejects(client.getTimeline(), ApiError);
  assert.equal(count("refreshSession"), 1);
  assert.equal(count("getTimeline"), 2);
});

test("concurrent expiries share one refresh", async () => {
  const gate = deferred();
  const { client, count } = setup({ handler: expiring(() => gate.promise) });
  const all = Promise.all([client.getTimeline(), client.getProfile("a"), client.listNotifications()]);
  await tick();
  gate.resolve(reply(200, tokens(2)));
  assert.deepEqual(await all, [{ ok: "a2" }, { ok: "a2" }, { ok: "a2" }]);
  assert.equal(count("refreshSession"), 1);
});

test("a late expiry after another request refreshed just retries", async () => {
  const slow = deferred();
  const handler = expiring(() => reply(200, tokens(2)));
  const { client, count } = setup({
    handler: (call) => (call.nsid.endsWith("getProfile") && call.token === "a1" ? slow.promise : handler(call)),
  });
  const late = client.getProfile("a");
  await client.getTimeline();
  slow.resolve(expired());
  assert.deepEqual(await late, { ok: "a2" });
  assert.equal(count("refreshSession"), 1);
});

test("adopts tokens another tab stored instead of refreshing", async () => {
  const { client, local, count } = setup({ handler: expiring(() => assert.fail("refreshed")) });
  local.setItem(KEY, JSON.stringify(tokens(5)));
  assert.deepEqual(await client.getTimeline(), { ok: "a5" });
  assert.equal(count("refreshSession"), 0);
});

test("adopts another tab's tokens when the refresh is refused", async () => {
  const { client, local, signedOut } = setup({
    handler: expiring(() => {
      local.setItem(KEY, JSON.stringify(tokens(5)));
      return expired();
    }),
  });
  assert.deepEqual(await client.getTimeline(), { ok: "a5" });
  assert.equal(signedOut.count, 0);
});

test("never adopts or overwrites a different account", async () => {
  const other = tokens(9, "did:plc:other");
  const { client, local, calls } = setup({ handler: expiring(() => reply(200, tokens(2))) });
  local.setItem(KEY, JSON.stringify(other));
  assert.deepEqual(await client.getTimeline(), { ok: "a2" });
  assert.equal(calls[1].token, "r1");
  assert.deepEqual(saved(local), other);
});

test("refused refresh signs out once", async () => {
  for (const status of [400, 401]) {
    const { client, local, signedOut } = setup({
      handler: expiring(() => reply(status, { error: "ExpiredToken" })),
    });
    const results = await Promise.allSettled([client.getTimeline(), client.getProfile("a")]);
    for (const result of results) {
      assert.equal(result.reason.message, "Your session expired. Please sign in again.");
    }
    assert.equal(client.session, null);
    assert.equal(local.getItem(KEY), null);
    assert.equal(signedOut.count, 1);
  }
});

test("network errors, 5xx and 429 during refresh keep the session", async () => {
  const failures = [
    () => Promise.reject(new TypeError("fetch failed")),
    () => reply(503, "<html>"),
    () => reply(429, { error: "RateLimitExceeded" }),
  ];
  for (const failureReply of failures) {
    let fail = true;
    const { client, local, signedOut } = setup({
      handler: expiring(() => (fail ? failureReply() : reply(200, tokens(2)))),
    });
    await assert.rejects(client.getTimeline(), ApiError);
    assert.deepEqual(saved(local), tokens(1));
    assert.equal(signedOut.count, 0);
    fail = false;
    assert.deepEqual(await client.getTimeline(), { ok: "a2" });
  }
});

test("sign-out during a refresh is not undone", async () => {
  for (const outcome of [() => reply(200, tokens(2)), expired]) {
    const gate = deferred();
    const { client, local, session, calls, signedOut } = setup({ handler: expiring(() => gate.promise) });
    const pending = assert.rejects(client.getTimeline(), ApiError);
    await tick();
    const out = client.signOut();
    assert.equal(client.session, null);
    gate.resolve(outcome());
    await Promise.all([pending, out]);
    assert.equal(client.session, null);
    assert.equal(local.getItem(KEY), null);
    assert.equal(session.getItem(KEY), null);
    assert.equal(signedOut.count, 0);
    assert.equal(calls.filter((call) => call.nsid.endsWith("getTimeline")).length, 1);
  }
});

test("a new sign-in during a refresh is not overwritten", async () => {
  for (const outcome of [() => reply(200, tokens(2)), expired]) {
    const gate = deferred();
    const next = tokens(8, "did:plc:next");
    const handler = expiring(() => gate.promise);
    const { client, local, session, signedOut } = setup({
      handler: (call) => (call.nsid.endsWith("createSession") ? reply(200, next) : handler(call)),
    });
    const pending = assert.rejects(client.getTimeline(), ApiError);
    await tick();
    await client.signIn({ identifier: "n", password: "p", remember: false });
    gate.resolve(outcome());
    await pending;
    assert.deepEqual(client.session, next);
    assert.deepEqual(saved(session), next);
    assert.equal(local.getItem(KEY), null);
    assert.equal(signedOut.count, 0);
  }
});

test("a failed stored write is not later mistaken for another tab's tokens", async () => {
  const local = memory();
  const { client, count } = setup({
    local,
    handler: (call) => {
      if (call.nsid.endsWith("refreshSession")) return reply(200, tokens(call.token === "r1" ? 2 : 3));
      return call.token === "a3" ? reply(200, { ok: true }) : expired();
    },
  });
  local.setItem = () => {
    throw new Error("quota");
  };
  await assert.rejects(client.getTimeline(), ApiError);
  assert.deepEqual(await client.getTimeline(), { ok: true });
  assert.equal(count("refreshSession"), 2);
});

test("signOut uses the refresh token, ignores failures and stays silent", async () => {
  const { client, calls, local, signedOut } = setup({ handler: () => Promise.reject(new Error("offline")) });
  await client.signOut();
  assert.equal(calls[0].nsid, "com.atproto.server.deleteSession");
  assert.equal(calls[0].token, "r1");
  assert.equal(local.getItem(KEY), null);
  assert.equal(signedOut.count, 0);
});

test("requests are shaped correctly", async () => {
  const { client, calls } = setup({
    handler: (call) => {
      if (call.nsid.endsWith("uploadBlob")) return reply(200, { blob: { ref: 1 } });
      if (call.nsid.endsWith("resolveHandle")) return reply(200, { did: "did:plc:x" });
      if (call.nsid.endsWith("updateSeen")) return reply(200);
      return reply(200, {});
    },
  });
  await client.getThread("at://x/y/z");
  const thread = new URL(calls.at(-1).url);
  assert.equal(thread.searchParams.get("uri"), "at://x/y/z");
  assert.equal(thread.searchParams.get("depth"), "6");
  assert.equal(thread.searchParams.get("parentHeight"), "20");
  await client.getTimeline({ limit: 3 });
  assert.equal(new URL(calls.at(-1).url).search, "?limit=3");
  assert.equal(await client.updateSeen("2026-01-01T00:00:00Z"), undefined);
  assert.equal(await client.resolveHandle("x.test"), "did:plc:x");
  assert.deepEqual(await client.uploadBlob(new Blob(["x"], { type: "image/png" })), { ref: 1 });
  assert.equal(calls.at(-1).headers["Content-Type"], "image/png");
  await client.createRecord("c", { a: 1 });
  assert.deepEqual(JSON.parse(calls.at(-1).body), { repo: DID, collection: "c", record: { a: 1 } });
  await client.deleteRecord("c", "k");
  assert.deepEqual(JSON.parse(calls.at(-1).body), { repo: DID, collection: "c", rkey: "k" });
});

test("fetch rejection and server errors are friendly", async () => {
  const offline = setup({ handler: () => Promise.reject(new TypeError("x")) });
  await assert.rejects(offline.client.getTimeline(), { message: "Can't reach Bluesky. Check your connection." });
  const down = setup({ handler: () => reply(500, "oops") });
  await assert.rejects(down.client.getTimeline(), { status: 500, message: /timeline/ });
});

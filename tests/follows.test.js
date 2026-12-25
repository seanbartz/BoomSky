import test from "node:test";
import assert from "node:assert/strict";
import { classifyAccount, emptyScan, isScanDue, scanFollows } from "../js/follows.js";
import { createShield } from "../js/shield.js";

const HOUR = 3600_000;
const TIP = Date.now() - 48 * HOUR;
const profile = { did: "did:a", handle: "a.test", displayName: "A" };
const make = (text, time = TIP - 20 * HOUR) => ({
  author: profile,
  indexedAt: new Date(time).toISOString(),
  record: { text },
});
const many = (count, text, time) => Array.from({ length: count }, () => make(text, time));
const classify = (posts, extra = {}) =>
  classifyAccount({ profile: { ...profile, ...extra }, posts, games: [TIP] });

test("accounts that mostly post about the Pacers are creators", () => {
  assert.equal(classify([...many(8, "Pacers film breakdown"), ...many(8, "lunch")]), "creator");
  assert.equal(classify([...many(5, "Pacers"), ...many(15, "lunch")]), null);
  assert.equal(classify([...many(5, "Pacers"), ...many(15, "lunch")], { description: "Pacers writer" }), "creator");
  assert.equal(classify(many(20, "lunch"), { description: "Pacers fan" }), null);
  assert.equal(classify(many(20, "Smith and Jackson")), null);
  assert.equal(classify(many(3, "Pacers")), null);
});

test("occasional posts during games make a game-time account", () => {
  const noise = many(40, "lunch");
  assert.equal(classify([...noise, ...many(2, "HALI!!! Pacers", TIP + HOUR)]), "game");
  assert.equal(classify([...noise, ...many(1, "Pacers", TIP + HOUR)]), null);
  assert.equal(classify([...noise, ...many(3, "Pacers", TIP - 10 * HOUR)]), null);
});

test("game-time accounts are hidden only around unseen games", () => {
  const options = { gameTimeHandles: ["a.test"], games: [TIP] };
  const shield = createShield(options);
  assert.equal(shield.isPostSpoiler(make("wow", TIP + HOUR)), true);
  assert.equal(shield.isPostSpoiler(make("wow", TIP - 0.4 * HOUR)), true);
  assert.equal(shield.isPostSpoiler(make("wow", TIP + 6 * HOUR)), false);
  assert.equal(shield.isPostSpoiler(make("wow", TIP - HOUR)), false);
  assert.equal(shield.isPostSpoiler({ ...make("wow", TIP + HOUR), author: { handle: "b.test" } }), false);
  const seen = createShield({ ...options, caughtUpAt: TIP + 3 * HOUR });
  assert.equal(seen.isPostSpoiler(make("wow", TIP + 4 * HOUR)), false);
  const old = { ...make("wow", TIP - 30 * HOUR), author: { handle: "b.test" } };
  const reason = { by: { handle: "a.test" }, indexedAt: new Date(TIP + HOUR).toISOString() };
  assert.equal(shield.isFeedItemSpoiler({ post: old, reason }), true);
});

const fakeClient = (feeds) => ({
  getFollows: async () => ({ follows: Object.keys(feeds).map((did) => ({ did, handle: `${did}.test` })) }),
  getAuthorFeed: async (did) => {
    if (feeds[did] instanceof Error) {
      throw feeds[did];
    }
    return { feed: feeds[did].map((post) => ({ post: { ...post, author: { did } } })) };
  },
});
const run = (client, scan, extra = {}) =>
  scanFollows({ client, scan, games: [TIP], isActive: () => true, onUpdate: () => {}, pause: 0, ...extra });

test("a check classifies follows, skips broken accounts and isn't due again", async () => {
  const scan = emptyScan("me");
  const gone = Object.assign(new Error("gone"), { status: 400 });
  await run(fakeClient({ a: many(20, "Pacers"), b: gone, c: many(20, "lunch") }), scan);
  assert.equal(scan.accounts.a.kind, "creator");
  assert.ok(scan.accounts.b.checkedAt && scan.accounts.c.checkedAt);
  assert.equal(scan.accounts.c.kind, null);
  assert.equal(isScanDue(scan), false);
});

test("connection trouble stops the check but keeps earlier results", async () => {
  const scan = emptyScan("me");
  scan.accounts = { a: { handle: "a.test", kind: "creator", checkedAt: 1 } };
  const down = Object.assign(new Error("limit"), { status: 429 });
  await assert.rejects(run(fakeClient({ a: down, b: down }), scan));
  assert.equal(scan.accounts.a.kind, "creator");
  assert.equal(isScanDue(scan), true);
});

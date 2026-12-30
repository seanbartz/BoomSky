import test from "node:test";
import assert from "node:assert/strict";
import { fetchGamePosts, gameWindow } from "../js/games.js";
import { caughtUpThrough, createShield, hasSeenGame } from "../js/shield.js";

const HOUR = 3600_000;
const MIN = 60_000;
const UTAH = Date.parse("2026-12-26T22:00:00Z");
const DENVER = Date.parse("2026-12-28T01:00:00Z");
const CLIPPERS = Date.parse("2026-12-30T00:00:00Z");
const games = [UTAH, DENVER, CLIPPERS];
const item = (id, time, text = "Pacers", extra = {}) => ({
  post: {
    uri: `at://${id}`,
    author: { handle: "ipacers.bsky.social" },
    indexedAt: new Date(time).toISOString(),
    record: { text },
  },
  ...extra,
});

test("having seen a game shows posts until just before the next one", () => {
  const caughtUpAt = caughtUpThrough(games, UTAH);
  assert.equal(caughtUpAt, DENVER - 30 * MIN);
  const shield = createShield({ gameNights: true, games, caughtUpAt });
  const hidden = (time, text) => shield.isFeedItemSpoiler(item("a", time, text));
  assert.equal(hidden(UTAH + 3 * HOUR, "Pacers win 112-109"), false);
  assert.equal(hidden(DENVER - HOUR), false);
  assert.equal(hidden(DENVER - 10 * MIN), true);
  assert.equal(hidden(DENVER + 2 * HOUR, "112-109"), true);
  assert.equal(hidden(CLIPPERS + HOUR), true);
  assert.deepEqual(games.map((start) => hasSeenGame(start, caughtUpAt)), [true, false, false]);
});

test("the cutoff follows the schedule and stays cautious without one", () => {
  assert.equal(caughtUpThrough([UTAH, DENVER - 4 * HOUR], UTAH), DENVER - 4.5 * HOUR);
  assert.equal(caughtUpThrough(null, UTAH), UTAH + 2 * HOUR);
  assert.equal(caughtUpThrough(games, CLIPPERS), CLIPPERS + 24 * HOUR);
  assert.equal(hasSeenGame(UTAH, null), false);
});

test("a game's posts stop at the next game or after a day", () => {
  assert.deepEqual(gameWindow(games, UTAH), { from: UTAH - 30 * MIN, to: UTAH + 24 * HOUR });
  assert.equal(gameWindow([UTAH, UTAH + 20 * HOUR], UTAH).to, UTAH + 19.5 * HOUR);
});

test("collects a game's posts across accounts, oldest first", async () => {
  const window = gameWindow(games, UTAH);
  const calls = [];
  const pages = {
    writer: [
      { feed: [item("late", DENVER + HOUR), item("recap", UTAH + 4 * HOUR, "Film thread")], cursor: "2" },
      {
        feed: [
          item("shared", UTAH + 2 * HOUR, "Pacers", { reason: { indexedAt: new Date(UTAH + 2 * HOUR).toISOString() } }),
          item("tip", UTAH, "Here we go"),
          item("early", UTAH - 5 * HOUR),
        ],
        cursor: "3",
      },
    ],
    fan: [{ feed: [item("lunch", UTAH + 3 * HOUR, "lunch"), item("yell", UTAH + HOUR, "PACERS")] }],
  };
  const client = {
    getAuthorFeed: async (actor, { cursor }) => {
      calls.push(`${actor}${cursor || ""}`);
      if (actor === "gone") throw Object.assign(new Error("gone"), { status: 400 });
      return pages[actor][cursor ? Number(cursor) - 1 : 0];
    },
  };
  const accounts = [
    { actor: "writer", everything: true },
    { actor: "gone", everything: true },
    { actor: "fan", everything: false },
  ];
  const { items, complete } = await fetchGamePosts({ client, accounts, ...window });
  assert.deepEqual(items.map(({ post }) => post.uri), ["at://tip", "at://yell", "at://recap"]);
  assert.equal(complete, true);
  assert.deepEqual(calls.sort(), ["fan", "gone", "writer", "writer2"]);
});

test("reports connection trouble, and feeds too long to reach the game", async () => {
  const accounts = [{ actor: "a", everything: true }];
  const window = gameWindow(games, UTAH);
  const down = { getAuthorFeed: async () => { throw new Error("offline"); } };
  await assert.rejects(fetchGamePosts({ client: down, accounts, ...window }), /offline/);
  let page = 0;
  const busy = { getAuthorFeed: async () => ({ feed: [item("x", CLIPPERS)], cursor: String((page += 1)) }) };
  assert.deepEqual(await fetchGamePosts({ client: busy, accounts, ...window }), { items: [], complete: false });
});

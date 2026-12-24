import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_KEYWORDS,
  DEFAULT_BLOCKED_HANDLES,
  parseList,
  createMatcher,
  collectVisible,
  createShield,
} from "../js/shield.js";

const match = createMatcher(DEFAULT_KEYWORDS);
const shield = createShield({ on: true, keywords: DEFAULT_KEYWORDS, blockedHandles: DEFAULT_BLOCKED_HANDLES, caughtUpAt: null });
const author = { handle: "someone.bsky.social", displayName: "Someone" };
const post = (extra = {}, record = {}) => ({
  author,
  indexedAt: "2026-01-10T12:00:00Z",
  record: { text: "hello", createdAt: "2026-01-10T12:00:00Z", ...record },
  ...extra,
});

test("matches spoilers", () => {
  for (const text of [
    "PACERS win",
    "the Pacers' night",
    "Haliburton\u2019s shot",
    "https://x.com/pacers-beat-knicks",
    "Braden\n  Smith",
    "H\u00e1libürton",
    "Ｐａｃｅｒｓ",
    "#PacersWin",
    "#GoPacers",
    "@ipacers",
    "#BradenSmith",
    "#go_pacers",
    "YES CERS",
    "yescers!",
    "Hali!",
    "Gainbridge",
    "T.J. McConnell",
  ]) {
    assert.ok(match(text), text);
  }
});

test("avoids false positives", () => {
  for (const text of ["Tina Turner", "a returner", "Halifax", "#Halifax", "spacer", "#pace", "yes, certainly", ""]) {
    assert.equal(match(text), false, text);
  }
});

test("custom keywords are escaped; empty list matches nothing", () => {
  assert.ok(createMatcher(["c++"])("I love C++."));
  assert.equal(createMatcher(["a.c"])("abc"), false);
  assert.ok(createMatcher(["can\u2019t stop"])("Can't   stop"));
  assert.equal(createMatcher([])("pacers"), false);
  assert.equal(createMatcher(["", "  "])("pacers"), false);
});

test("parseList", () => {
  assert.deepEqual(parseList(" @Foo.bsky.social, #Pacers\nfoo.bsky.social,,\r\n  "), ["foo.bsky.social", "pacers"]);
  assert.deepEqual(parseList(""), []);
});

test("defaults", () => {
  assert.ok(!DEFAULT_KEYWORDS.includes("turner"));
  assert.ok(DEFAULT_KEYWORDS.includes("braden smith"));
  assert.equal(DEFAULT_BLOCKED_HANDLES.length, 3);
});

test("collectVisible", () => {
  const cyclic = {
    text: "a",
    uri: "at://did/pacers",
    viewer: { text: "no" },
    labels: [{ name: "no" }],
    tags: ["b"],
    features: [{ tag: "c" }],
    author: { handle: "Big.Example", associated: { name: "no" } },
    link: { uri: "https://e.com/x" },
    nil: null,
  };
  cyclic.self = cyclic;
  assert.deepEqual(collectVisible(cyclic), {
    text: "a\n#b\n#c\n@Big.Example\nhttps://e.com/x",
    handles: ["big.example"],
  });
  assert.deepEqual(collectVisible(null), { text: "", handles: [] });
});

test("link card, image alt, tags", () => {
  assert.ok(shield.isPostSpoiler(post({ embed: { external: { title: "Pacers stun Knicks", uri: "https://e.com" } } })));
  assert.ok(shield.isPostSpoiler(post({ embed: { images: [{ alt: "Siakam dunking" }] } })));
  assert.ok(shield.isPostSpoiler(post({}, { tags: ["PacersNation"] })));
  assert.equal(shield.isPostSpoiler(post()), false);
});

test("recordWithMedia nested quotes and quoted blocked handle", () => {
  const embed = (inner) => ({
    $type: "app.bsky.embed.recordWithMedia#view",
    media: { images: [{ alt: "" }] },
    record: { record: inner },
  });
  const deep = { author, value: { text: "x" }, embeds: [embed({ author, value: { text: "Nembhard!" } })] };
  assert.ok(shield.isPostSpoiler(post({ embed: embed(deep) })));
  const quoted = { author: { handle: "IPacers.bsky.social" }, value: { text: "x" } };
  assert.ok(createShield({ keywords: [] }).isPostSpoiler(post({ embed: embed(quoted) })));
});

test("feed item walks parent, root and reposter", () => {
  const bad = { author, record: { text: "pacers" } };
  assert.ok(shield.isFeedItemSpoiler({ post: post(), reply: { parent: bad } }));
  assert.ok(shield.isFeedItemSpoiler({ post: post(), reason: { by: { handle: "tonyreast.bsky.social" } } }));
  assert.ok(shield.isFeedItemSpoiler({ post: post(), reply: { root: bad } }));
  assert.equal(shield.isFeedItemSpoiler({ post: post(), reply: { grandparentAuthor: { displayName: "Pacers" } } }), false);
});

test("notifications", () => {
  const n = (record) => ({ author, indexedAt: "2026-01-10T12:00:00Z", record });
  assert.ok(shield.isNotificationSpoiler(n({ text: "go pacers" })));
  assert.ok(shield.isNotificationSpoiler(n({ embed: { external: { title: "Pacers stun Knicks" } } })));
  assert.ok(shield.isNotificationSpoiler(n({ embed: { images: [{ alt: "Toppin" }] } })));
  assert.ok(shield.isNotificationSpoiler(n({ embed: { media: { alt: "Zubac" } } })));
  assert.equal(shield.isNotificationSpoiler(n({ text: "nice" })), false);
  assert.equal(shield.isNotificationSpoiler(n()), false);
});

test("off and caught-up boundaries", () => {
  const at = Date.parse("2026-01-10T12:00:00Z");
  const spoil = post({}, { text: "pacers" });
  const check = (options, value = spoil) => createShield(options).isPostSpoiler(value);
  assert.equal(check({ on: false }), false);
  assert.equal(check({ caughtUpAt: at }), false);
  assert.equal(check({ caughtUpAt: at - 1 }), true);
  assert.equal(check({ caughtUpAt: at }, { ...spoil, indexedAt: undefined }), false);
  assert.equal(check({ caughtUpAt: at }, { author, record: { text: "pacers" } }), true);
  const s = createShield({ caughtUpAt: at });
  assert.equal(s.isNotificationSpoiler({ indexedAt: "2026-01-10T12:00:00Z", record: { text: "pacers" } }), false);
  assert.equal(s.isNotificationSpoiler({ indexedAt: "2026-01-10T12:00:00.001Z", record: { text: "pacers" } }), true);
  assert.equal(s.isFeedItemSpoiler({ post: spoil, reason: { indexedAt: "2027-01-01T00:00:00Z" } }), false);
});

test("an author's profile bio does not trigger the shield", () => {
  const shield = createShield({ on: true });
  const author = { did: "did:plc:x", handle: "x.test", displayName: "X", description: "Pacers fan" };
  assert.equal(shield.isNotificationSpoiler({ author, record: {} }), false);
});

test("common ways of writing the team are caught", () => {
  const matches = createMatcher(DEFAULT_KEYWORDS);
  [
    "YES 'CERS!", "Yes \u2019Cers", "yes\u2019cers", "LetsGoPacers", "PacersNation",
    "https://x.com/IndianaPacers", "indianapacers.com", "PACERSSSS", "Pacers112Knicks109",
    "#HaliMVP", "#HaliForThree", "a Pacer win",
  ].forEach((text) => assert.equal(matches(text), true, text));
  ["Halifax", "returner", "Tina Turner", "a space race"].forEach((text) =>
    assert.equal(matches(text), false, text),
  );
});

test("a reply under a spoiler root is a spoiler", () => {
  const shield = createShield({ on: true });
  const item = {
    post: { record: { text: "WHAT A FINISH" } },
    reply: { parent: { record: { text: "112-109" } }, root: { record: { text: "Pacers game thread" } } },
  };
  assert.equal(shield.isFeedItemSpoiler(item), true);
});

test("every player on the current roster is caught", () => {
  [
    "Tyrese Haliburton", "Andrew Nembhard", "Braden Smith", "Quenton Jackson", "T.J. McConnell",
    "Ben Sheppard", "Johnny Furphy", "Pascal Siakam", "Kelly Oubre Jr.", "Aaron Nesmith",
    "Larry Nance Jr.", "Obi Toppin", "Jalen Slawson", "Kobe Brown", "Jay Huff", "Ivica Zubac",
    "Jarace Walker", "Blake Wesley",
  ].forEach((name) => assert.equal(match(`${name} with the dunk`), true, name));
});

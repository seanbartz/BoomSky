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
    text: "a\n#b\n#c\nhttps://e.com/x\n@Big.Example",
    written: "a\n#b\n#c\nhttps://e.com/x",
    handles: ["big.example"],
  });
  assert.deepEqual(collectVisible(null), { text: "", written: "", handles: [] });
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

const TIP = Date.parse("2026-12-26T22:00:00Z");
const HOUR = 3600_000;
const gameNight = (options = {}) => createShield({ on: true, gameNights: true, games: [TIP], ...options });
const at = (hours, text, extra = {}) => ({
  author,
  indexedAt: new Date(TIP + hours * HOUR).toISOString(),
  record: { text },
  ...extra,
});

test("game nights hide scores and NBA talk only after tip-off", () => {
  const strict = gameNight();
  [
    "112-109, wow!", "112 – 109", "112 to 109", "55-48 at half", "Knicks 109, Us 112", "NYK 109 IND 112",
    "what a finish", "The Knicks are done", "NBA scores", "LET\u2019S GO",
  ].forEach((text) => assert.equal(strict.isPostSpoiler(at(1, text)), true, text));
  ["nice walk", "call 555-1234", "2026-27 budget", "10-12 people", "12-25-2026", "open 9-5", "Room 101"].forEach(
    (text) => assert.equal(strict.isPostSpoiler(at(1, text)), false, text),
  );
  assert.equal(strict.isPostSpoiler(at(-1, "112-109")), false);
  assert.equal(strict.isPostSpoiler(at(25, "112-109")), false);
  assert.equal(strict.isPostSpoiler(at(-1, "Pacers")), true);
});

test("game nights hide media without a description", () => {
  const strict = gameNight();
  const images = (alt) => ({ embed: { $type: "app.bsky.embed.images#view", images: [{ thumb: "x", alt }] } });
  const video = (alt) => ({ embed: { $type: "app.bsky.embed.video#view", playlist: "x", alt } });
  assert.equal(strict.isPostSpoiler(at(1, "", images(""))), true);
  assert.equal(strict.isPostSpoiler(at(1, "", images("A cat"))), false);
  assert.equal(strict.isPostSpoiler(at(1, "", video())), true);
  assert.equal(strict.isPostSpoiler(at(1, "", video("A cat"))), false);
  assert.equal(strict.isPostSpoiler(at(-1, "", images(""))), false);
});

test("catching up ends a game night only once the game could be over", () => {
  assert.equal(gameNight({ caughtUpAt: TIP + HOUR }).isPostSpoiler(at(1.5, "112-109")), true);
  assert.equal(gameNight({ caughtUpAt: TIP + 3 * HOUR }).isPostSpoiler(at(4, "112-109")), false);
  assert.equal(gameNight({ caughtUpAt: TIP + 3 * HOUR }).isPostSpoiler(at(4, "Pacers trade")), true);
});

test("an unknown schedule stays strict, and the setting turns it off", () => {
  assert.equal(gameNight({ games: null }).isPostSpoiler(at(-100, "112-109")), true);
  assert.equal(gameNight({ gameNights: false, games: null }).isPostSpoiler(at(1, "112-109")), false);
});

test("game nights catch the usual ways of giving a result away", () => {
  const strict = gameNight();
  [
    "Indiana wins!", "INDIANA!!!!", "We win!", "Jarace with the dunk", "Huff with the block", "#INDvsNYK",
    "#NYKatIND", "Up 20 at the half", "112/109", "112:109", "112-109/OT", "112-109F", "Final:112-109",
    "NYK 109 @ IND 112", "NYK 109 \u{1F19A} BOS 112", "NYK 112 (F) BOS 109", "Us 112\nNew York 109",
    "1st 28, us 112 them 109",
  ].forEach((text) => assert.equal(strict.isPostSpoiler(at(1, text)), true, text));
  ["meet at 10:30", "12/30/2026", "$100 or $120", "16:9 screen", "page 12 of 80", "50% to 60%"].forEach((text) =>
    assert.equal(strict.isPostSpoiler(at(1, text)), false, text),
  );
});

test("a later reply or quote can't expose a game-night post", () => {
  const strict = gameNight();
  const during = at(3, "112-109 wow");
  const later = at(30, "ha");
  assert.equal(strict.isFeedItemSpoiler({ post: later, reply: { parent: during } }), true);
  const quote = { embed: { record: { author, indexedAt: during.indexedAt, value: { text: "112-109" } } } };
  assert.equal(strict.isPostSpoiler(at(30, "ha", quote)), true);
  assert.equal(strict.isFeedItemSpoiler({ post: later, reply: { parent: at(29, "112-109") } }), false);
});

test("each player's first and last name is caught on its own", () => {
  const names =
    "Tyrese Haliburton Andrew Nembhard Braden Smith Quenton Jackson T.J. TJ McConnell Ben Sheppard " +
    "Johnny Furphy Pascal Siakam Kelly Oubre Aaron Nesmith Larry Nance Obi Toppin Jalen Slawson " +
    "Kobe Brown Jay Huff Ivica Zubac Jarace Walker Blake Wesley";
  names.split(" ").forEach((name) => {
    assert.equal(shield.isPostSpoiler(post({}, { text: `${name} for three` })), true, name);
    assert.equal(shield.isPostSpoiler(post({}, { text: `wow, ${name.toLowerCase()}!` })), true, name);
  });
  ["brownies", "#brownies", "Benjamin", "blacksmith", "#smithsonian", "Jacksonville"].forEach((text) =>
    assert.equal(shield.isPostSpoiler(post({}, { text })), false, text),
  );
});

test("sharing a player's common name doesn't hide an account", () => {
  const ben = { handle: "ben-smith.bsky.social", displayName: "Ben Smith" };
  assert.equal(shield.isPostSpoiler({ ...post({}, { text: "nice walk" }), author: ben }), false);
  assert.equal(shield.isProfileTextSpoiler("Ben Smith"), false);
  assert.equal(shield.isPostSpoiler({ ...post({}, { text: "Smith!" }), author: ben }), true);
});

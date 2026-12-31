import test from "node:test";
import assert from "node:assert/strict";
import { segmentText, graphemeLength, detectFacets, timeAgo } from "../js/richtext.js";

const type = (name) => `app.bsky.richtext.facet#${name}`;
const bytes = (s) => new TextEncoder().encode(s).length;
const facet = (text, part, feature) => {
  const byteStart = bytes(text.slice(0, text.indexOf(part)));
  return { index: { byteStart, byteEnd: byteStart + bytes(part) }, features: [feature] };
};
const joined = (segments) => segments.map((s) => s.text).join("");

test("segments link, mention and tag facets with emoji", () => {
  const text = "🏀 héllo @a.com #go see site";
  const out = segmentText(text, [
    facet(text, "site", { $type: type("link"), uri: "https://e.com" }),
    facet(text, "@a.com", { $type: type("mention"), did: "did:plc:1" }),
    facet(text, "#go", { $type: type("tag"), tag: "gö" }),
  ]);
  assert.equal(joined(out), text);
  assert.deepEqual(out.filter((s) => s.href), [
    { text: "@a.com", href: "https://bsky.app/profile/did:plc:1" },
    { text: "#go", href: "https://bsky.app/hashtag/g%C3%B6" },
    { text: "site", href: "https://e.com" },
  ]);
});

test("skips bad facets", () => {
  const text = "é abc";
  const link = { $type: type("link"), uri: "https://e.com" };
  const out = segmentText(text, [
    { index: { byteStart: 1, byteEnd: 3 }, features: [link] },
    { index: { byteStart: 0, byteEnd: 99 }, features: [link] },
    { index: { byteStart: 3, byteEnd: 3 }, features: [link] },
    facet(text, "abc", link),
    facet(text, "bc", link),
    facet(text, "é", { $type: type("link"), uri: "javascript:alert(1)" }),
    null,
  ]);
  assert.equal(joined(out), text);
  assert.deepEqual(out.filter((s) => s.href).map((s) => s.text), ["abc"]);
});

test("linkifies bare URLs without trailing punctuation", () => {
  const text = "see (https://e.com/a_(b)). and https://e.com/x?y=1!";
  const out = segmentText(text);
  assert.equal(joined(out), text);
  assert.deepEqual(out.filter((s) => s.href).map((s) => s.href), ["https://e.com/a_(b)", "https://e.com/x?y=1"]);
  assert.deepEqual(segmentText(""), []);
});

test("graphemeLength", () => {
  assert.equal(graphemeLength("a👨‍👩‍👧é"), 3);
});

test("detectFacets", async () => {
  const text = "🏀 @a.com @no.com @err.com #Go! #123 (https://e.com/a_(b)#frag), #é x@y.com #" + "a".repeat(65);
  const facets = await detectFacets(text, async (handle) => {
    if (handle === "err.com") {
      throw new Error("x");
    }
    return handle === "a.com" ? "did:plc:a" : null;
  });
  const buffer = new TextEncoder().encode(text);
  const slice = (f) => new TextDecoder().decode(buffer.slice(f.index.byteStart, f.index.byteEnd));
  assert.deepEqual(facets.map(slice), ["@a.com", "#Go", "https://e.com/a_(b)#frag", "#é"]);
  assert.deepEqual(facets.map((f) => f.features[0]), [
    { $type: type("mention"), did: "did:plc:a" },
    { $type: type("tag"), tag: "Go" },
    { $type: type("link"), uri: "https://e.com/a_(b)#frag" },
    { $type: type("tag"), tag: "é" },
  ]);
});

test("timeAgo", () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  const ago = (ms) => timeAgo(now - ms, now);
  assert.equal(ago(-5000), "now");
  assert.equal(ago(59999), "now");
  assert.equal(ago(5 * 60000), "5m");
  assert.equal(ago(2 * 3600000), "2h");
  assert.equal(ago(3 * 86400000), "3d");
  assert.ok(!ago(8 * 86400000).includes("2026"));
  assert.ok(ago(400 * 86400000).includes("2025"));
  assert.equal(timeAgo("nope", now), "");
  assert.equal(timeAgo(null, now), "");
});

test("bsky.app links map to pages in the app", async () => {
  const { internalHref, isBlueskyUrl } = await import("../js/richtext.js");
  assert.equal(internalHref("https://bsky.app/profile/a.com"), "#/profile/a.com");
  assert.equal(
    internalHref("https://bsky.app/profile/a.com/post/3k"),
    `#/thread/${encodeURIComponent("at://a.com/app.bsky.feed.post/3k")}`,
  );
  ["https://bsky.app/hashtag/x", "https://bsky.app/profile/a.com/feed/x", "https://bsky.app.evil.com/profile/a", "nope"].forEach(
    (url) => assert.equal(internalHref(url), null, url),
  );
  assert.equal(isBlueskyUrl("https://bsky.app/hashtag/x"), true);
  assert.equal(isBlueskyUrl("https://go.bsky.app/x"), true);
  assert.equal(isBlueskyUrl("https://bsky.app/settings/app-passwords"), false);
  assert.equal(isBlueskyUrl("https://notbsky.app/"), false);
});

test("links to Bluesky keep the colons in account IDs", async () => {
  const { postUrl, profileUrl } = await import("../js/richtext.js");
  const author = { did: "did:plc:abc", handle: "a.com" };
  assert.equal(profileUrl(author), "https://bsky.app/profile/did:plc:abc");
  assert.equal(profileUrl({ handle: "a.com" }), "https://bsky.app/profile/a.com");
  assert.equal(
    postUrl({ author, uri: "at://did:plc:abc/app.bsky.feed.post/3k" }),
    "https://bsky.app/profile/did:plc:abc/post/3k",
  );
});

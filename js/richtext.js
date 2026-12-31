const encoder = new TextEncoder();

export const threadHref = (uri) => `#/thread/${encodeURIComponent(uri)}`;
export const profileHref = (actor) => `#/profile/${encodeURIComponent(actor)}`;

// The Bluesky app doesn't decode "did%3Aplc%3A...", so the colons must stay as they are.
export const profileUrl = (author) =>
  `https://bsky.app/profile/${encodeURIComponent(author?.did || author?.handle || "").replaceAll("%3A", ":")}`;
export const postUrl = (post) => `${profileUrl(post.author)}/post/${post.uri.split("/").pop()}`;

// Where a bsky.app link opens inside BoomSky, or null if it has no page here.
export const internalHref = (value) => {
  try {
    const url = new URL(value);
    if (!/^(www\.)?bsky\.app$/.test(url.hostname)) {
      return null;
    }
    const [section, actor, kind, rkey, ...rest] = url.pathname
      .split("/")
      .filter(Boolean)
      .map(decodeURIComponent);
    if (section !== "profile" || !actor || rest.length) {
      return null;
    }
    if (!kind) {
      return profileHref(actor);
    }
    return kind === "post" && rkey ? threadHref(`at://${actor}/app.bsky.feed.post/${rkey}`) : null;
  } catch {
    return null;
  }
};

export const isBlueskyUrl = (value) => {
  try {
    const { hostname, pathname } = new URL(value);
    return /(^|\.)bsky\.(app|social)$/.test(hostname) && !pathname.startsWith("/settings");
  } catch {
    return false;
  }
};

const isWebUrl = (url) => {
  if (typeof url !== "string") {
    return false;
  }
  try {
    const { protocol } = new URL(url);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
};

const featureHref = (feature) => {
  switch (feature?.$type) {
    case "app.bsky.richtext.facet#link":
      return isWebUrl(feature.uri) ? feature.uri : null;
    case "app.bsky.richtext.facet#mention":
      return typeof feature.did === "string" && feature.did.startsWith("did:")
        ? `https://bsky.app/profile/${feature.did}`
        : null;
    case "app.bsky.richtext.facet#tag":
      return typeof feature.tag === "string" && feature.tag
        ? `https://bsky.app/hashtag/${encodeURIComponent(feature.tag.toWellFormed?.() ?? feature.tag)}`
        : null;
    default:
      return null;
  }
};

// Maps each UTF-8 offset that falls on a character boundary to its string index.
const byteIndexMap = (text) => {
  const map = new Map([[0, 0]]);
  let byte = 0;
  let index = 0;
  for (const char of text) {
    byte += encoder.encode(char).length;
    index += char.length;
    map.set(byte, index);
  }
  return map;
};

const trimUrl = (url) => {
  const pairs = { ")": "(", "]": "[", "}": "{" };
  let end = url.length;
  while (end > 0) {
    const last = url[end - 1];
    if (/[.,;:!?'"\u2018\u2019\u201C\u201D\u00BB\u2026\u3001\u3002*]/.test(last)) {
      end -= 1;
      continue;
    }
    const open = pairs[last];
    if (open) {
      const head = url.slice(0, end);
      if (head.split(last).length > head.split(open).length) {
        end -= 1;
        continue;
      }
    }
    break;
  }
  return url.slice(0, end);
};

const findUrls = (text) => {
  const found = [];
  for (const match of text.matchAll(/(?<![a-z0-9])https?:\/\/[^\s<>"]+/gi)) {
    const url = trimUrl(match[0]);
    if (isWebUrl(url)) {
      found.push({ start: match.index, end: match.index + url.length, url });
    }
  }
  return found;
};

const facetRanges = (text, facets) => {
  if (!Array.isArray(facets) || !facets.length) {
    return [];
  }
  const map = byteIndexMap(text);
  const ranges = facets
    .map((facet) => {
      const start = map.get(facet?.index?.byteStart);
      const end = map.get(facet?.index?.byteEnd);
      const href = Array.isArray(facet?.features)
        ? facet.features.map(featureHref).find(Boolean)
        : null;
      return start !== undefined && end > start && href ? { start, end, href } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.start - b.start);

  let cursor = 0;
  return ranges.filter((range) => {
    if (range.start < cursor) {
      return false;
    }
    cursor = range.end;
    return true;
  });
};

export const segmentText = (text, facets) => {
  const source = String(text ?? "");
  let ranges = facetRanges(source, facets);
  if (!ranges.length) {
    ranges = findUrls(source).map(({ start, end, url }) => ({ start, end, href: url }));
  }
  const segments = [];
  let cursor = 0;
  for (const { start, end, href } of ranges) {
    if (start > cursor) {
      segments.push({ text: source.slice(cursor, start) });
    }
    segments.push({ text: source.slice(start, end), href });
    cursor = end;
  }
  if (cursor < source.length) {
    segments.push({ text: source.slice(cursor) });
  }
  return segments;
};

export const graphemeLength = (text) => {
  const source = String(text ?? "");
  if (typeof Intl !== "undefined" && Intl.Segmenter) {
    return [...new Intl.Segmenter().segment(source)].length;
  }
  return [...source].length;
};

const MENTION =
  /(?<![a-zA-Z0-9_@./-])@((?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)(?![a-zA-Z0-9_@])/g;
const HASHTAG = /(?<![^\s([{"'\u2018\u201C])[#\uFF03](?!\uFE0F)([^\s\u00AD\u2060\u200B-\u200D\u20E2]+)/g;

export const detectFacets = async (text, resolveHandle) => {
  const source = String(text ?? "");
  const found = [];
  const add = (start, end, feature) => {
    if (!found.some((other) => start < other.end && end > other.start)) {
      found.push({ start, end, feature });
    }
  };

  for (const { start, end, url } of findUrls(source)) {
    add(start, end, { $type: "app.bsky.richtext.facet#link", uri: url });
  }

  const mentions = await Promise.all(
    [...source.matchAll(MENTION)].map(async (match) => {
      try {
        const did = await resolveHandle(match[1]);
        return did ? { start: match.index, end: match.index + match[0].length, did } : null;
      } catch {
        return null;
      }
    }),
  );
  for (const mention of mentions.filter(Boolean)) {
    add(mention.start, mention.end, { $type: "app.bsky.richtext.facet#mention", did: mention.did });
  }

  for (const match of source.matchAll(HASHTAG)) {
    const tag = match[1].replace(/\p{P}+$/u, "");
    if (tag && !/^\p{Nd}+$/u.test(tag) && graphemeLength(tag) <= 64) {
      add(match.index, match.index + 1 + tag.length, { $type: "app.bsky.richtext.facet#tag", tag });
    }
  }

  const byteOffset = (index) => encoder.encode(source.slice(0, index)).length;
  return found
    .sort((a, b) => a.start - b.start)
    .map(({ start, end, feature }) => ({
      index: { byteStart: byteOffset(start), byteEnd: byteOffset(end) },
      features: [feature],
    }));
};

export const timeAgo = (value, now = Date.now()) => {
  if (value === null || value === undefined || value === "") {
    return "";
  }
  const date = new Date(value);
  const time = date.getTime();
  if (Number.isNaN(time)) {
    return "";
  }
  const minutes = Math.floor((now - time) / 60000);
  if (minutes < 1) {
    return "now";
  }
  if (minutes < 60) {
    return `${minutes}m`;
  }
  if (minutes < 1440) {
    return `${Math.floor(minutes / 60)}h`;
  }
  if (minutes < 10080) {
    return `${Math.floor(minutes / 1440)}d`;
  }
  const options = { month: "short", day: "numeric" };
  if (date.getFullYear() !== new Date(now).getFullYear()) {
    options.year = "numeric";
  }
  return date.toLocaleDateString(undefined, options);
};

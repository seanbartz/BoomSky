// Roster as of December 24, 2026. Distinctive surnames stand alone; common ones need the full name.
export const DEFAULT_KEYWORDS = [
  "pacers",
  "pacer",
  "haliburton",
  "hali",
  "tyrese",
  "siakam",
  "carlisle",
  "fieldhouse",
  "gainbridge",
  "nesmith",
  "nembhard",
  "mcconnell",
  "toppin",
  "zubac",
  "furphy",
  "oubre",
  "slawson",
  "yes cers",
  "yes 'cers",
  "yes'cers",
  "yescers",
  "ben sheppard",
  "blake wesley",
  "braden smith",
  "jarace walker",
  "jay huff",
  "kobe brown",
  "larry nance",
  "quenton jackson",
];

export const DEFAULT_BLOCKED_HANDLES = [
  "tonyreast.bsky.social",
  "ipacers.bsky.social",
  "caitlinmaycooper.bsky.social",
];

export const parseList = (text) => {
  const entries = String(text ?? "")
    .split(/[\n\r,]+/)
    .map((entry) => entry.trim().toLowerCase().replace(/^[@#]+/, "").trim())
    .filter(Boolean);
  return [...new Set(entries)];
};

const normalize = (text) =>
  String(text ?? "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[\u2018\u2019\u201B\u02BC\u2032]/g, "'")
    .toLowerCase();

// Distinctive enough to match inside any word: "indianapacers.com", "PACERSSSS".
const ANYWHERE = "pacers";

const splitCamelCase = (text) =>
  String(text ?? "").replace(/(\p{Ll}|\p{N})(?=\p{Lu})|(\p{L})(?=\p{N})|(\p{N})(?=\p{L})/gu, "$& ");

const squash = (text) => text.replace(/[^\p{L}\p{N}]/gu, "");

const escapeRegex = (text) => text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");

export const createMatcher = (keywords) => {
  const list = [...(keywords ?? [])].map((word) => normalize(word).trim()).filter(Boolean);
  if (!list.length) {
    return () => false;
  }
  const alternatives = list.map((word) => word.split(/\s+/).map(escapeRegex).join("\\s+"));
  const wholeWord = new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives.join("|")})(?![\\p{L}\\p{N}])`, "u");
  // Short stems would hit unrelated words if matched inside tags and mentions.
  const stems = list.map(squash).filter((stem) => [...stem].length >= 5);

  const matchAnywhere = list.includes(ANYWHERE);

  return (text) => {
    const haystack = normalize(text);
    if (wholeWord.test(haystack) || wholeWord.test(normalize(splitCamelCase(text)))) {
      return true;
    }
    if (matchAnywhere && haystack.includes(ANYWHERE)) {
      return true;
    }
    const tokens = haystack.match(/#[\p{L}\p{N}_-]+|@[\p{L}\p{N}_.-]+/gu) ?? [];
    return tokens.some((token) => {
      const joined = squash(token);
      return stems.some((stem) => joined.includes(stem));
    });
  };
};

const TEXT_KEYS = new Set(["text", "title", "description", "alt", "displayName", "name"]);
const SKIP_KEYS = new Set(["viewer", "labels", "associated", "verification"]);

export const collectVisible = (value) => {
  const texts = [];
  const handles = [];
  const seen = new WeakSet();

  const walk = (node) => {
    if (!node || typeof node !== "object" || seen.has(node)) {
      return;
    }
    seen.add(node);
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    for (const [key, child] of Object.entries(node)) {
      // Profile bios (objects with a handle) are never displayed.
      if (SKIP_KEYS.has(key) || (key === "description" && "handle" in node)) {
        continue;
      }
      if (typeof child === "string") {
        if (key === "handle") {
          handles.push(child.toLowerCase());
          texts.push(`@${child}`);
        } else if (key === "tag") {
          texts.push(`#${child}`);
        } else if (TEXT_KEYS.has(key) || (key === "uri" && /^https?:/i.test(child))) {
          texts.push(child);
        }
      } else if (key === "tags" && Array.isArray(child)) {
        child.filter((tag) => typeof tag === "string").forEach((tag) => texts.push(`#${tag}`));
      } else {
        walk(child);
      }
    }
  };

  walk(value);
  return { text: texts.join("\n"), handles };
};

const toTime = (value) => (typeof value === "string" ? Date.parse(value) : NaN);

export const createShield = ({
  on = true,
  keywords = DEFAULT_KEYWORDS,
  blockedHandles = DEFAULT_BLOCKED_HANDLES,
  caughtUpAt = null,
} = {}) => {
  const matches = createMatcher(keywords);
  const blocked = new Set([...(blockedHandles ?? [])].map((h) => h.toLowerCase().replace(/^@/, "")));

  const isSpoiler = (time, content) => {
    if (!on) {
      return false;
    }
    if (Number.isFinite(caughtUpAt) && time <= caughtUpAt) {
      return false;
    }
    const { text, handles } = collectVisible(content);
    return matches(text) || handles.some((handle) => blocked.has(handle));
  };

  const postTime = (post) => {
    const indexed = toTime(post?.indexedAt);
    return Number.isNaN(indexed) ? toTime(post?.record?.createdAt) : indexed;
  };

  return {
    isPostSpoiler: (post) => isSpoiler(postTime(post), post),
    isFeedItemSpoiler: (item) =>
      isSpoiler(postTime(item?.post), [
        item?.post,
        item?.reply?.parent,
        // Never displayed, but a reply in a game thread can spoil without naming the team.
        item?.reply?.root,
        item?.reason?.by,
      ]),
    isNotificationSpoiler: (notification) =>
      isSpoiler(toTime(notification?.indexedAt), [notification?.author, notification?.record]),
  };
};

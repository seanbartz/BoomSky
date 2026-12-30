// Player names plenty of other people share. They hide posts that say them, but not every
// post by an account called Ben or Smith.
const COMMON_NAMES = [
  "aaron", "andrew", "ben", "blake", "braden", "brown", "huff", "jackson", "jalen", "jay",
  "johnny", "kelly", "kobe", "larry", "nance", "obi", "pascal", "quenton", "sheppard", "smith",
  "t.j.", "tj", "walker", "wesley",
];

// Roster as of December 24, 2026: every player's first name and last name on its own. The
// full names also catch run-together hashtags like #bradensmith.
export const DEFAULT_KEYWORDS = [
  ...COMMON_NAMES,
  "ivica",
  "jarace",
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
  const stems = list
    .filter((word) => !COMMON_NAMES.includes(word))
    .map(squash)
    .filter((stem) => [...stem].length >= 5);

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

// Extra words hidden on game nights. Broad on purpose: "heat" and "magic" cost a few
// harmless posts for one evening.
const GAME_NIGHT_KEYWORDS = [
  "nba", "wnba", "basketball", "hoops", "buzzer", "buzzer beater", "overtime", "double overtime",
  "2ot", "triple double", "double double", "game winner", "game winning", "tip off", "tipoff",
  "halftime", "4th quarter", "fourth quarter", "4q", "final score", "refs", "free throw",
  "free throws", "turnovers", "blowout", "comeback", "choke job", "what a game", "what a win",
  "what a finish", "what a shot", "what a loss", "what a comeback", "this team", "this game",
  "that game", "we won", "we lost", "let's go", "lets go", "eastern conference", "western conference",
  "playoffs", "play in", "nba cup", "at the half", "we win", "indiana", "indy", "ind",
  "hawks", "celtics", "nets", "hornets", "bulls", "cavaliers", "cavs", "mavericks", "mavs",
  "nuggets", "pistons", "warriors", "dubs", "rockets", "clippers", "lakers", "grizzlies", "heat",
  "bucks", "timberwolves", "wolves", "pelicans", "knicks", "thunder", "okc", "magic", "76ers",
  "sixers", "suns", "trail blazers", "blazers", "kings", "spurs", "raptors", "jazz", "wizards",
];

const isGameScore = (value, low) => value >= low && value <= 199;

// "112-109", "112/109", "112 to 109F", or two nearby totals: "NYK 109 @ IND 112".
const hasScore = (text) => {
  const plain = normalize(text);
  const pairs = plain.matchAll(
    /(?<!\p{N}|\p{N}[.:/-]|\$)(\d{2,3})\s*(?:[-\u2010-\u2015\u2212/:]|to)\s*(\d{2,3})(?!\p{N}|%|[./:-]\d)/gu,
  );
  for (const [, a, b] of pairs) {
    if (isGameScore(Number(a), 30) && isGameScore(Number(b), 30)) {
      return true;
    }
  }
  const totals = [...plain.matchAll(/(?<!\p{N}|\p{N}[.,:/-]|\$)\d{2,3}(?!\p{N}|%|[.,]\d)/gu)];
  return totals.slice(1).some((match, index) => {
    const previous = totals[index];
    const gap = plain.slice(previous.index + previous[0].length, match.index);
    return (
      gap.length <= 20 &&
      /[^\d\s]/.test(gap) &&
      match[0] !== previous[0] &&
      isGameScore(Number(match[0]), 60) &&
      isGameScore(Number(previous[0]), 60)
    );
  });
};

// #INDvsNYK, #NYKatIND
const TEAM_TAG = /#(?:ind(?:vs?|at)\p{L}|\p{L}+(?:vs?|at)ind(?!\p{L}))/iu;

// Photos and videos nobody described could show anything, including a scoreboard.
const hasUndescribedMedia = (value) => {
  const seen = new WeakSet();
  const walk = (node) => {
    if (!node || typeof node !== "object" || seen.has(node)) {
      return false;
    }
    seen.add(node);
    if (Array.isArray(node)) {
      return node.some(walk);
    }
    if (Array.isArray(node.images) && node.images.some((image) => !image?.alt?.trim())) {
      return true;
    }
    if ((node.playlist || node.$type?.startsWith("app.bsky.embed.video")) && !node.alt?.trim()) {
      return true;
    }
    return Object.entries(node).some(([key, child]) => !SKIP_KEYS.has(key) && walk(child));
  };
  return walk(value);
};

export const GAME_NIGHT_MS = 24 * 60 * 60 * 1000;
export const GAME_TIME_BEFORE_MS = 30 * 60 * 1000;
const GAME_TIME_AFTER_MS = 5 * 60 * 60 * 1000;
const GAME_LENGTH_MS = 2 * 60 * 60 * 1000;

// Whether being caught up to `caughtUpAt` covers the game that started at `start`.
export const hasSeenGame = (start, caughtUpAt) =>
  Number.isFinite(caughtUpAt) && caughtUpAt >= start + GAME_LENGTH_MS;

// How far someone whose last game was `start` is caught up: until just before the next one.
export const caughtUpThrough = (games, start) => {
  if (games === null) {
    return start + GAME_LENGTH_MS;
  }
  const next = games.find((other) => other > start);
  return next === undefined ? start + GAME_NIGHT_MS : next - GAME_TIME_BEFORE_MS;
};

// The tip-off whose spoilers could reach something posted at `time`, or null.
// Being caught up only counts once the game could be over.
export const gameNightAt = (games, time, caughtUpAt) =>
  games.findLast(
    (start) =>
      time >= start &&
      time < start + GAME_NIGHT_MS &&
      !hasSeenGame(start, caughtUpAt),
  ) ?? null;

const TEXT_KEYS = new Set(["text", "title", "description", "alt", "displayName", "name"]);
const SKIP_KEYS = new Set(["viewer", "labels", "associated", "verification"]);

export const collectVisible = (value) => {
  const texts = [];
  const accountNames = [];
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
      // Profile bios (objects with a handle) never show beside a post.
      if (SKIP_KEYS.has(key) || (key === "description" && "handle" in node)) {
        continue;
      }
      if (typeof child === "string") {
        if (key === "handle") {
          handles.push(child.toLowerCase());
          accountNames.push(`@${child}`);
        } else if (key === "tag") {
          texts.push(`#${child}`);
        } else if (key === "displayName") {
          accountNames.push(child);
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
  return {
    text: [...texts, ...accountNames].join("\n"),
    written: texts.join("\n"), // without the names of the accounts involved
    handles,
  };
};

const toTime = (value) => (typeof value === "string" ? Date.parse(value) : NaN);

// Who posted each post inside `value` (quotes and reply parents too), and when.
const collectPosts = (value) => {
  const posts = [];
  const walk = (node) => {
    if (!node || typeof node !== "object") {
      return;
    }
    if (node.author && node.indexedAt) {
      posts.push({ handle: node.author.handle, time: toTime(node.indexedAt) });
    }
    Object.entries(node).forEach(([key, child]) => {
      if (key !== "author" && !SKIP_KEYS.has(key)) {
        walk(child);
      }
    });
  };
  walk(value);
  return posts;
};

export const createShield = ({
  on = true,
  keywords = DEFAULT_KEYWORDS,
  blockedHandles = DEFAULT_BLOCKED_HANDLES,
  caughtUpAt = null,
  gameNights = false,
  gameTimeHandles = [], // accounts hidden only around games
  games = [], // tip-off times in ms, or null while unknown
} = {}) => {
  const matchesWritten = createMatcher(keywords);
  const matches = createMatcher(
    [...(keywords ?? [])].filter((word) => !COMMON_NAMES.includes(word)),
  );
  const matchesGameNight = createMatcher(gameNights ? GAME_NIGHT_KEYWORDS : []);
  const blocked = new Set([...(blockedHandles ?? [])].map((h) => h.toLowerCase().replace(/^@/, "")));

  const gameTimers = new Set(gameTimeHandles.map((handle) => handle.toLowerCase()));
  const isAroundUnseenGame = (time) =>
    games === null ||
    games.some(
      (start) =>
        time >= start - GAME_TIME_BEFORE_MS &&
        time <= start + GAME_TIME_AFTER_MS &&
        !hasSeenGame(start, caughtUpAt),
    );
  const isGameTimePost = ({ handle, time }) =>
    gameTimers.has(handle?.toLowerCase()) && isAroundUnseenGame(time);

  const isStrictAt = (time) =>
    gameNights &&
    (games === null || gameNightAt(games, Number.isNaN(time) ? Date.now() : time, caughtUpAt) !== null);

  const isTextSpoiler = (text, strict) =>
    matches(text) || (strict && (matchesGameNight(text) || hasScore(text) || TEAM_TAG.test(text)));

  const isSpoiler = (time, content, sharedBy = []) => {
    if (!on) {
      return false;
    }
    if (Number.isFinite(caughtUpAt) && time <= caughtUpAt) {
      return false;
    }
    const { text, written, handles } = collectVisible(content);
    // A reply or quote the next day still shows the game-night post it is about.
    const posts = collectPosts(content);
    const strict = [time, ...posts.map((post) => post.time)].some(isStrictAt);
    return (
      matchesWritten(written) ||
      isTextSpoiler(text, strict) ||
      handles.some((handle) => blocked.has(handle)) ||
      [...posts, ...sharedBy].some(isGameTimePost) ||
      (strict && hasUndescribedMedia(content))
    );
  };

  const postTime = (post) => {
    const indexed = toTime(post?.indexedAt);
    return Number.isNaN(indexed) ? toTime(post?.record?.createdAt) : indexed;
  };

  return {
    // For names and bios, which have no time of their own.
    isProfileTextSpoiler: (text) => on && isTextSpoiler(text || "", isStrictAt(Date.now())),
    isPostSpoiler: (post) => isSpoiler(postTime(post), post),
    isFeedItemSpoiler: (item) =>
      isSpoiler(
        postTime(item?.post),
        [
          item?.post,
          item?.reply?.parent,
          // Never displayed, but a reply in a game thread can spoil without naming the team.
          item?.reply?.root,
          item?.reason?.by,
        ],
        [{ handle: item?.reason?.by?.handle, time: toTime(item?.reason?.indexedAt) }],
      ),
    isNotificationSpoiler: (notification) =>
      isSpoiler(
        toTime(notification?.indexedAt),
        [notification?.author, notification?.record],
        // Likes and follows say nothing about a game.
        notification?.record?.text
          ? [{ handle: notification.author?.handle, time: toTime(notification.indexedAt) }]
          : [],
      ),
  };
};

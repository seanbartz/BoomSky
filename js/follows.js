import { createMatcher } from "./shield.js";

// Unmistakable signs only. "Smith" or "Tyrese" could be about anyone.
export const mentionsPacers = createMatcher([
  "pacers", "haliburton", "hali", "nembhard", "nesmith", "siakam", "mcconnell", "toppin",
  "furphy", "zubac", "oubre", "slawson", "jarace", "yes cers", "yes 'cers", "yes'cers", "yescers",
]);

const DAY_MS = 24 * 60 * 60 * 1000;
export const RECHECK_MS = 7 * DAY_MS;
const FOLLOWS_MAX_AGE_MS = DAY_MS;
const ENOUGH_HISTORY_MS = 21 * DAY_MS;
const MAX_PAGES = 3;
const WORKERS = 2;
const PAUSE_MS = 400; // stays far below Bluesky's request limits

const MIN_POSTS = 10;
const CREATOR_SHARE = 0.4;
const CREATOR_SHARE_WITH_BIO = 0.2;
const MIN_GAME_POSTS = 2;

// "Around a game": what an account posts then is likely to be about it.
export const isAroundGame = (games, time) =>
  games.some((start) => time >= start - 30 * 60 * 1000 && time <= start + 5 * 60 * 60 * 1000);

export const visibleText = ({ record = {} }) =>
  [
    record.text,
    record.embed?.external?.title,
    ...(record.embed?.images || record.embed?.media?.images || []).map((image) => image?.alt),
  ]
    .filter(Boolean)
    .join("\n");

export const postedAt = (post) => Date.parse(post.indexedAt || post.record?.createdAt);

// "creator": mostly posts about the Pacers. "game": sometimes does, during games.
export const classifyAccount = ({ profile, posts, games }) => {
  const about = posts.filter((post) => mentionsPacers(visibleText(post)));
  const share = posts.length ? about.length / posts.length : 0;
  const saysSo = mentionsPacers(
    `${profile.displayName || ""}\n@${profile.handle}\n${profile.description || ""}`,
  );
  if (posts.length >= MIN_POSTS && share >= (saysSo ? CREATOR_SHARE_WITH_BIO : CREATOR_SHARE)) {
    return "creator";
  }
  const duringGames = about.filter((post) => isAroundGame(games, postedAt(post)));
  return duringGames.length >= MIN_GAME_POSTS ? "game" : null;
};

const fetchPosts = async (client, did) => {
  const posts = [];
  let cursor;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await client.getAuthorFeed(did, { limit: 100, cursor, filter: "posts_with_replies" });
    const own = (result.feed || [])
      .filter((item) => !item.reason && item.post?.author?.did === did)
      .map((item) => item.post);
    posts.push(...own);
    cursor = result.cursor;
    const oldest = own.length ? Math.min(...own.map(postedAt)) : 0;
    // Busy accounts need more pages to reach a few games, but only if they mention the team.
    if (
      !cursor ||
      Date.now() - oldest >= ENOUGH_HISTORY_MS ||
      !posts.some((post) => mentionsPacers(visibleText(post)))
    ) {
      break;
    }
  }
  return posts;
};

const fetchFollows = async (client, did) => {
  const follows = [];
  let cursor;
  do {
    const page = await client.getFollows(did, { limit: 100, cursor });
    follows.push(...(page.follows || []));
    cursor = page.cursor !== cursor ? page.cursor : undefined;
  } while (cursor);
  return follows;
};

export const emptyScan = (did) => ({ did, listedAt: 0, accounts: {} });

const isDue = (account) => Date.now() - (account.checkedAt || 0) >= RECHECK_MS;

export const isScanDue = (scan) =>
  Date.now() - scan.listedAt >= FOLLOWS_MAX_AGE_MS || Object.values(scan.accounts).some(isDue);

// Updates `scan` in place, so an interrupted check picks up where it stopped.
export const scanFollows = async ({
  client,
  scan,
  games,
  isActive,
  onUpdate,
  force = false,
  pause = PAUSE_MS,
}) => {
  const follows = await fetchFollows(client, scan.did);
  if (!isActive()) {
    return;
  }
  const previous = scan.accounts;
  const profiles = new Map(follows.map((profile) => [profile.did, profile]));
  scan.accounts = Object.fromEntries(
    follows.map(({ did, handle }) => [
      did,
      { ...previous[did], handle, checkedAt: force ? 0 : previous[did]?.checkedAt || 0 },
    ]),
  );
  scan.listedAt = Date.now();
  onUpdate();

  const queue = Object.entries(scan.accounts)
    .filter(([, account]) => isDue(account))
    .sort(([, a], [, b]) => a.checkedAt - b.checkedAt);
  let failure = null;
  const work = async () => {
    while (queue.length && !failure && isActive()) {
      const [did, account] = queue.shift();
      try {
        const posts = await fetchPosts(client, did);
        account.kind = classifyAccount({ profile: profiles.get(did), posts, games });
      } catch (error) {
        // One unavailable account shouldn't stop the rest; connection or limit trouble should.
        if (![400, 403, 404].includes(error.status)) {
          failure = error;
          return;
        }
      }
      if (!isActive()) {
        return;
      }
      account.checkedAt = Date.now();
      onUpdate();
      await new Promise((resolve) => setTimeout(resolve, pause));
    }
  };
  await Promise.all(Array.from({ length: WORKERS }, work));
  if (failure) {
    throw failure;
  }
};

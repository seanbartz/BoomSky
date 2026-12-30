import { mentionsPacers, postedAt, visibleText } from "./follows.js";
import { GAME_NIGHT_MS, GAME_TIME_BEFORE_MS, caughtUpThrough } from "./shield.js";

const PAGE_SIZE = 100;
const MAX_PAGES = 10;
const WORKERS = 4;

// Posts "about" a game run from just before tip-off until the next day or the next game.
export const gameWindow = (games, start) => ({
  from: start - GAME_TIME_BEFORE_MS,
  to: Math.min(caughtUpThrough(games, start), start + GAME_NIGHT_MS),
});

const feedTime = (item) =>
  item.reason?.indexedAt ? Date.parse(item.reason.indexedAt) : postedAt(item.post);

// `accounts` are { actor, everything }: Pacers writers give every post, others only the
// ones that name the team. Returns feed items, oldest first.
export const fetchGamePosts = async ({ client, accounts, from, to, isActive = () => true }) => {
  const found = new Map();
  let complete = true;
  let failure = null;

  const collect = async ({ actor, everything }) => {
    let cursor;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const result = await client.getAuthorFeed(actor, { limit: PAGE_SIZE, cursor });
      if (!isActive()) {
        return;
      }
      const feed = (result.feed || []).filter((item) => item.post?.uri);
      feed.forEach((item) => {
        const time = postedAt(item.post);
        if (
          !item.reason &&
          time >= from &&
          time <= to &&
          (everything || mentionsPacers(visibleText(item.post)))
        ) {
          found.set(item.post.uri, item);
        }
      });
      if (!result.cursor || result.cursor === cursor || (feed.length && feedTime(feed.at(-1)) < from)) {
        return;
      }
      cursor = result.cursor;
    }
    complete = false; // too far back to reach
  };

  const queue = [...accounts];
  const work = async () => {
    while (queue.length && !failure && isActive()) {
      try {
        await collect(queue.shift());
      } catch (error) {
        // An account that is gone or blocked shouldn't stop the rest.
        if (![400, 403, 404].includes(error.status)) {
          failure = error;
        }
      }
    }
  };
  await Promise.all(Array.from({ length: WORKERS }, work));
  if (failure) {
    throw failure;
  }
  return {
    items: [...found.values()].sort((a, b) => postedAt(a.post) - postedAt(b.post)),
    complete,
  };
};

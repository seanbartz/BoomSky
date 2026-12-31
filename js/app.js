import { createClient } from "./api.js";
import { createComposer } from "./composer.js";
import { $, el, external, safeUrl, toast } from "./dom.js";
import { avatar, createPostRenderer, nameOf, profileLink, richText, timestamp } from "./posts.js";
import { emptyScan, isScanDue, scanFollows } from "./follows.js";
import { fetchGamePosts, gameWindow } from "./games.js";
import { detectFacets, isBlueskyUrl, profileHref, profileUrl, threadHref } from "./richtext.js";
import {
  DEFAULT_BLOCKED_HANDLES,
  DEFAULT_KEYWORDS,
  caughtUpThrough,
  createShield,
  gameNightAt,
  hasSeenGame,
  parseList,
} from "./shield.js";
import { readPref, safeStorage, writePref } from "./storage.js";

const PAGE_SIZE = 50;
const MAX_EMPTY_PAGES = 5;
const GAMES_LISTED = 15;
const REACTION_GRACE_MS = 60_000; // Bluesky can take a moment to report a new like back
const SHIELD_OFF_LIMIT_MS = 3 * 60 * 60 * 1000;
const DEFAULT_HANDLE = "excitedstate.bsky.social";

const readGames = (games) => {
  const starts = Array.isArray(games) ? games.map((start) => Date.parse(start)).filter(Number.isFinite) : [];
  return starts.length ? starts.sort((a, b) => a - b) : null;
};

// "vs. Jazz" by tip-off time. Only regular season games have one.
const readOpponents = (opponents) =>
  new Map(
    Object.entries(opponents ?? {})
      .filter(([, name]) => typeof name === "string")
      .map(([start, name]) => [Date.parse(start), name]),
  );

let opponents = readOpponents(readPref("boomsky-opponents", null));

const prefs = {
  on: true, // always on when the app opens, however it was left
  keywords: readPref("boomsky-keywords", null) ?? DEFAULT_KEYWORDS,
  blockedHandles: readPref("boomsky-blocked", null) ?? DEFAULT_BLOCKED_HANDLES,
  caughtUpAt: readPref("boomsky-caught-up", null),
  seenGame: readPref("boomsky-seen-game", null), // tip-off of the last game seen; sets caughtUpAt
  keepShowing: readPref("boomsky-keep-showing", []),
  gameNights: readPref("boomsky-game-nights", true) !== false,
  games: null, // tip-off times; strict until this visit's schedule check finishes
};

const freshState = () => ({
  cursor: null,
  loading: false,
  emptyPages: 0,
  seen: new Set(),
  stats: new Map(),
  pending: new Set(),
  touched: new Map(),
  deleted: new Set(),
  notifications: [],
  notificationsCursor: null,
  threadUri: null,
  profileActor: null,
  profileCursor: null,
  gameStart: null,
});

let state = freshState();
let generation = 0; // bumped on refresh and sign-out so late responses are ignored
let threadRequest = 0;
let profileRequest = 0;
let gameRequest = 0;
let shieldOffAt = null;
let scheduleChecked = false;
let shield = createShield(prefs);
let scan = emptyScan("");
let scanning = false;
let currentRoute = "#/";
const scrollPositions = new Map();

/* Shield: a slot shows its content, or nothing at all. There is no per-post reveal. */

const pauseVideos = (root) => root.querySelectorAll("video").forEach((video) => video.pause());

const createSlot = ({ isSpoiler, build }) => {
  const slot = el("div", { class: "slot" });
  let content = null;
  let hidden = null;
  // Unfinished replies survive in here while the shield hides the post.
  slot.hiddenContent = () => (hidden ? content : null);
  slot.updateShield = () => {
    const next = isSpoiler();
    if (next === hidden) {
      return;
    }
    hidden = next;
    slot.hidden = hidden;
    if (hidden) {
      pauseVideos(slot);
      slot.replaceChildren();
      return;
    }
    content ??= build();
    slot.replaceChildren(content);
    syncContent(slot);
    updateSlots(slot);
  };
  slot.updateShield();
  return slot;
};

// Content removed by the shield misses likes and deletions made elsewhere.
const syncContent = (root) =>
  root.querySelectorAll("[data-post]").forEach((node) => {
    const uri = node.dataset.post;
    if (state.deleted.has(uri)) {
      node.replaceWith(el("div", { class: "card muted" }, "Post deleted"));
    } else {
      syncButtons(node, uri);
    }
  });

const updateSlots = (root = document) =>
  root.querySelectorAll(".slot").forEach((slot) => slot.updateShield());

const EMPTY_NOTES = {
  timeline: "Nothing to show right now.",
  notifications: "Nothing to show right now.",
  thread: "This thread is hidden while the shield is on.",
  "profile-feed": "Nothing to show right now.",
  "game-feed": "Nothing to show right now.",
};

const updateNotes = () =>
  Object.entries(EMPTY_NOTES).forEach(([id, message]) => {
    const container = $(id);
    container.querySelector(":scope > .shield-note")?.remove();
    if (container.querySelector(".slot") && !container.querySelector(".slot:not([hidden])")) {
      container.append(el("div", { class: "card empty shield-note" }, message));
    }
  });

const formatTime = (ms) => {
  const date = new Date(ms);
  const today = date.toDateString() === new Date().toDateString();
  return date.toLocaleString([], {
    ...(today ? {} : { month: "short", day: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  });
};

const formatDay = (start) =>
  new Date(start).toLocaleString([], {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

const formatGame = (start) => [formatDay(start), opponents.get(start)].filter(Boolean).join(" ");

const shieldText = () => {
  const { on, caughtUpAt, gameNights, games } = prefs;
  if (!on) {
    return "Shield off. It turns back on in 3 hours, or when you reopen BoomSky.";
  }
  if (gameNights && games === null) {
    return scheduleChecked
      ? "Couldn't check the game schedule, so scores and NBA talk are hidden too."
      : "Checking the game schedule…";
  }
  const tipOff = gameNights ? gameNightAt(games, Date.now(), caughtUpAt) : null;
  if (tipOff !== null) {
    return `Game night since ${formatTime(tipOff)}. Scores and NBA talk are hidden too.`;
  }
  if (caughtUpAt > Date.now()) {
    return `Caught up until the next game. Spoilers after ${formatTime(caughtUpAt)} are hidden.`;
  }
  return caughtUpAt
    ? `Caught up to ${formatTime(caughtUpAt)}. Newer spoilers are hidden.`
    : "Hiding possible Pacers spoilers.";
};

// Accounts found by the follow check, minus any the user chose to keep showing.
const foundAccounts = (kind) =>
  Object.entries(scan.accounts)
    .filter(([did, account]) => account.kind === kind && !prefs.keepShowing.includes(did))
    .map(([, account]) => account.handle);

const applyShield = () => {
  if (prefs.seenGame !== null) {
    // Worked out each time, in case the next game moves.
    prefs.caughtUpAt = caughtUpThrough(prefs.games, prefs.seenGame);
  }
  shield = createShield({
    ...prefs,
    blockedHandles: [...prefs.blockedHandles, ...foundAccounts("creator")],
    gameTimeHandles: foundAccounts("game"),
  });
  const { on, caughtUpAt } = prefs;
  $("shield-toggle").setAttribute("aria-checked", String(on));
  document.body.classList.toggle("theme-navy", !on);
  $("favicon").href = on ? "favicon-orange.svg" : "favicon-navy.svg";
  $("shield-text").textContent = shieldText();
  $("caught-up").hidden = !on || caughtUpAt > Date.now();
  $("undo-caught-up")?.remove();
  if (on && caughtUpAt) {
    $("shield-bar").append(
      el("button", { id: "undo-caught-up", class: "small", type: "button", onclick: () => setCaughtUp(null) }, "Hide again"),
    );
  }
  updateSlots();
  updateNotes();
  updateUnread();
  renderGames();
  syncGame();
  if (client.session && !state.loading) {
    watchForMore();
  }
};

const setShield = (on) => {
  prefs.on = on;
  shieldOffAt = on ? null : Date.now();
  if (on) {
    $("lightbox").close();
  }
  applyShield();
};

const checkClock = () => {
  if (!prefs.on && Date.now() - shieldOffAt >= SHIELD_OFF_LIMIT_MS) {
    setShield(true);
    toast("The shield is back on.");
  }
  $("shield-text").textContent = shieldText();
  $("caught-up").hidden = !prefs.on || prefs.caughtUpAt > Date.now();
  checkFollows();
};

const loadSchedule = async () => {
  try {
    const response = await fetch("schedule.json", {
      cache: "no-cache",
      signal: AbortSignal.timeout(10_000),
    });
    const { games, opponents: names } = response.ok ? await response.json() : {};
    const starts = readGames(games);
    if (starts) {
      prefs.games = starts;
      opponents = readOpponents(names);
      writePref("boomsky-games", games);
      writePref("boomsky-opponents", names ?? null);
    }
  } catch {
    // Fall back to the last known schedule below, or stay strict without one.
  }
  prefs.games ??= readGames(readPref("boomsky-games", null));
  scheduleChecked = true;
  applyShield();
  checkFollows();
};

const setCaughtUp = (value) => {
  prefs.caughtUpAt = value;
  prefs.seenGame = null;
  writePref("boomsky-caught-up", value);
  writePref("boomsky-seen-game", null);
  applyShield();
};

const setSeenGame = (start) => {
  const cutoff = caughtUpThrough(prefs.games, start);
  if (
    prefs.on &&
    cutoff > (prefs.caughtUpAt ?? 0) &&
    !window.confirm(`Is ${formatGame(start)} the last game you saw? Spoilers posted before ${formatTime(cutoff)} will show right away.`)
  ) {
    return;
  }
  prefs.seenGame = start;
  writePref("boomsky-seen-game", start);
  writePref("boomsky-caught-up", null);
  applyShield();
  toast("Saved. Posts after that are still shielded.");
};

/* Session */

const client = createClient({
  local: safeStorage("localStorage"),
  session: safeStorage("sessionStorage"),
  onSignedOut: () => showSignIn("Your session expired. Please sign in again."),
});

const showSignIn = (message = "") => {
  generation += 1;
  state = freshState();
  ["timeline", "notifications", "thread", "profile-head", "profile-feed", "game-feed", "main-composer"].forEach((id) => $(id).replaceChildren());
  scrollPositions.clear();
  $("app").hidden = true;
  $("signin").hidden = false;
  $("sign-out").hidden = true;
  $("signin-error").textContent = message;
  const form = $("signin-form");
  form.elements.handle.value ||= readPref("boomsky-handle", DEFAULT_HANDLE);
  form.elements.remember.checked = readPref("boomsky-remember", false) === true;
};

const showApp = async () => {
  $("signin").hidden = true;
  $("app").hidden = false;
  $("sign-out").hidden = false;
  const saved = readPref("boomsky-follows", null);
  scan = saved?.did === client.session.did && saved.accounts ? saved : emptyScan(client.session.did);
  applyShield();
  $("main-composer").replaceChildren(
    createComposer({ label: "What's up?", submitLabel: "Post", onSubmit: submitPost }),
  );
  route();
  await Promise.all([refreshTimeline(), refreshNotifications()]);
  checkFollows();
};

/* Follow check: looks for Pacers accounts among the people you follow. */

const checkFollows = async ({ force = false } = {}) => {
  // Without tip-off times there's no telling who posts during games.
  if (scanning || !client.session || !prefs.games || (!force && !isScanDue(scan))) {
    return;
  }
  const session = state;
  const current = scan;
  const isActive = () => session === state && current === scan;
  let hidden = "";
  scanning = true;
  try {
    await scanFollows({
      client,
      scan: current,
      games: prefs.games,
      force,
      isActive,
      onUpdate: () => {
        writePref("boomsky-follows", current);
        const next = [...foundAccounts("creator"), "|", ...foundAccounts("game")].join();
        if (next !== hidden) {
          hidden = next;
          applyShield();
        }
        updateScanStatus();
      },
    });
  } catch (error) {
    if (force && isActive()) {
      toast(error.message);
    }
  } finally {
    scanning = false;
    updateScanStatus();
  }
};

const updateScanStatus = () => {
  const accounts = Object.values(scan.accounts);
  const checked = accounts.filter((account) => account.checkedAt).length;
  $("scan-now").disabled = scanning || !client.session;
  $("scan-status").textContent = !accounts.length
    ? scanning
      ? "Checking…"
      : "Not checked yet."
    : `${scanning ? "Checking… " : ""}${checked} of ${accounts.length} accounts checked.`;
};

$("signin-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const { handle, appPassword, remember } = form.elements;
  const button = form.querySelector("[type=submit]");
  if (button.disabled) {
    return;
  }
  button.disabled = true;
  button.textContent = "Signing in…";
  $("signin-error").textContent = "";
  try {
    await client.signIn({
      identifier: handle.value,
      password: appPassword.value,
      remember: remember.checked,
    });
    appPassword.value = "";
    writePref("boomsky-handle", handle.value.trim());
    writePref("boomsky-remember", remember.checked);
    showApp();
  } catch (error) {
    $("signin-error").textContent = error.message;
  } finally {
    button.disabled = false;
    button.textContent = "Sign in";
  }
});

/* Posting and reacting */

const writePost = async ({ text, image }, extra = {}) => {
  const facets = await detectFacets(text, client.resolveHandle);
  const record = { $type: "app.bsky.feed.post", text, createdAt: new Date().toISOString() };
  if (facets.length) {
    record.facets = facets;
  }
  if (extra.reply) {
    record.reply = extra.reply;
  }
  let media = null;
  if (image) {
    media = {
      $type: "app.bsky.embed.images",
      images: [
        {
          alt: image.alt,
          image: await client.uploadBlob(image.blob),
          aspectRatio: { width: image.width, height: image.height },
        },
      ],
    };
  }
  const quote = extra.quote
    ? { $type: "app.bsky.embed.record", record: { uri: extra.quote.uri, cid: extra.quote.cid } }
    : null;
  if (media && quote) {
    record.embed = { $type: "app.bsky.embed.recordWithMedia", media, record: quote };
  } else if (media || quote) {
    record.embed = media || quote;
  }
  return client.createRecord("app.bsky.feed.post", record);
};

const hasDraftIn = (root) =>
  Boolean(root.querySelector(".composer[data-dirty=true]")) ||
  [...root.querySelectorAll(".slot")].some((slot) => {
    const content = slot.hiddenContent();
    return content !== null && hasDraftIn(content);
  });

const hasDraft = (id) => hasDraftIn($(id));

const submitPost = async (draft) => {
  await writePost(draft);
  toast("Posted");
  refreshTimeline();
};

const ingest = (post) => {
  if (!post?.uri || state.pending.has(post.uri)) {
    return;
  }
  const local = state.stats.get(post.uri);
  if (local && Date.now() - (state.touched.get(post.uri) || 0) < REACTION_GRACE_MS) {
    local.replyCount = Math.max(local.replyCount, post.replyCount || 0);
    syncButtons(document, post.uri);
    return;
  }
  state.stats.set(post.uri, {
    like: post.viewer?.like,
    repost: post.viewer?.repost,
    likeCount: post.likeCount || 0,
    repostCount: post.repostCount || 0,
    replyCount: post.replyCount || 0,
  });
  syncButtons(document, post.uri);
};

const toggleReaction = async (post, kind) => {
  const { uri, cid } = post;
  const session = state;
  if (session.pending.has(uri)) {
    return;
  }
  session.pending.add(uri);
  const before = session.stats.get(uri);
  const undo = before[kind];
  const update = (value, count) => {
    session.stats.set(uri, { ...before, [kind]: value, [`${kind}Count`]: count });
    if (session === state) {
      syncButtons(document, uri);
    }
  };
  const count = before[`${kind}Count`];
  update(undo ? undefined : "pending", Math.max(0, count + (undo ? -1 : 1)));
  try {
    const collection = `app.bsky.feed.${kind}`;
    if (undo) {
      await client.deleteRecord(collection, undo.split("/").pop());
    } else {
      const created = await client.createRecord(collection, {
        $type: collection,
        subject: { uri, cid },
        createdAt: new Date().toISOString(),
      });
      update(created.uri, count + 1);
    }
    session.touched.set(uri, Date.now());
  } catch (error) {
    update(undo, count);
    toast(error.message);
  } finally {
    session.pending.delete(uri);
  }
};

const replyTo = async (post, draft) => {
  const parent = { uri: post.uri, cid: post.cid };
  const root = post.record?.reply?.root;
  await writePost(draft, {
    reply: { root: root ? { uri: root.uri, cid: root.cid } : parent, parent },
  });
  const stats = state.stats.get(post.uri);
  if (stats) {
    stats.replyCount += 1;
    syncButtons(document, post.uri);
  }
  toast("Reply posted");
};

const removePost = async (post) => {
  if (!window.confirm("Delete this post?")) {
    return;
  }
  try {
    await client.deleteRecord("app.bsky.feed.post", post.uri.split("/").pop());
    state.deleted.add(post.uri);
    syncContent(document);
    toast("Post deleted");
  } catch (error) {
    toast(error.message);
  }
};

const { renderPost, syncButtons } = createPostRenderer({
  stats: (uri) => state.stats.get(uri) || {},
  toggle: toggleReaction,
  reply: replyTo,
  quote: async (post, draft) => {
    await writePost(draft, { quote: post });
    toast("Quote posted");
  },
  remove: removePost,
  myDid: () => client.session?.did,
});

/* Timeline */

const showMessage = (container, message, retry) =>
  container.replaceChildren(
    el(
      "div",
      { class: "card empty" },
      el("p", {}, message),
      retry ? el("button", { type: "button", onclick: retry }, "Try again") : null,
    ),
  );

// Replies only show when you'd know who is being replied to.
const isRelevant = (item) => {
  const parent = item.reply?.parent;
  const me = client.session?.did;
  if (!parent || item.post.author?.did === me) {
    return true;
  }
  if (item.reason?.by?.viewer?.following || item.reason?.by?.did === me) {
    return true;
  }
  return parent.author?.did === me || Boolean(parent.author?.viewer?.following);
};

const timelineSlot = (item) =>
  createSlot({
    isSpoiler: () => shield.isFeedItemSpoiler(item),
    build: () => renderPost(item.post, { item }),
  });

const appendFeed = (feed) => {
  const slots = [];
  feed.forEach((item) => {
    if (!item.post?.uri) {
      return;
    }
    const key = `${item.post.uri}|${item.reason?.by?.did || ""}`;
    if (state.seen.has(key) || state.deleted.has(item.post.uri)) {
      return;
    }
    state.seen.add(key);
    ingest(item.post);
    if (isRelevant(item)) {
      slots.push(timelineSlot(item));
    }
  });
  $("timeline").append(...slots);
  updateNotes();
  return slots.filter((slot) => !slot.hidden).length;
};

const moreObserver = new IntersectionObserver(
  (entries) => {
    if (entries.some((entry) => entry.isIntersecting)) {
      loadMore();
    }
  },
  { rootMargin: "800px" },
);

const watchForMore = () => {
  moreObserver.disconnect();
  $("load-more").hidden = !state.cursor;
  $("load-more").textContent = "Load more";
  if (state.cursor && state.emptyPages < MAX_EMPTY_PAGES) {
    moreObserver.observe($("more"));
  }
};

const loadMore = async () => {
  if (state.loading || !state.cursor) {
    return;
  }
  const mine = generation;
  state.loading = true;
  $("load-more").textContent = "Loading…";
  try {
    const { feed = [], cursor } = await client.getTimeline({ limit: PAGE_SIZE, cursor: state.cursor });
    if (mine !== generation) {
      return;
    }
    state.cursor = cursor && cursor !== state.cursor ? cursor : null;
    state.emptyPages = appendFeed(feed) ? 0 : state.emptyPages + 1;
    state.loading = false;
    watchForMore();
  } catch (error) {
    if (mine !== generation) {
      return;
    }
    state.loading = false;
    moreObserver.disconnect();
    $("load-more").textContent = "Try again";
    toast(error.message);
  }
};

// Keeps the current posts if a reply is being written, unless discarding was confirmed.
const refreshTimeline = async ({ discard = false } = {}) => {
  generation += 1;
  const mine = generation;
  state.loading = true;
  moreObserver.disconnect();
  if (!$("timeline").children.length) {
    showMessage($("timeline"), "Loading your timeline…");
  }
  try {
    const { feed = [], cursor } = await client.getTimeline({ limit: PAGE_SIZE });
    if (mine !== generation) {
      return;
    }
    if (!discard && hasDraft("timeline")) {
      state.loading = false;
      watchForMore();
      return;
    }
    $("timeline").replaceChildren();
    state.seen.clear();
    state.cursor = cursor || null;
    const count = appendFeed(feed);
    state.emptyPages = count ? 0 : 1;
    if (!$("timeline").children.length && !cursor) {
      showMessage($("timeline"), "Nothing here yet. Follow some people on Bluesky to fill it up.");
    }
  } catch (error) {
    if (mine !== generation) {
      return;
    }
    if ($("timeline").querySelector(".slot")) {
      toast(error.message);
    } else {
      showMessage($("timeline"), error.message, () => refreshTimeline());
    }
  }
  state.loading = false;
  watchForMore();
};

/* Notifications */

const REASONS = {
  like: "liked your post",
  repost: "reposted your post",
  reply: "replied",
  mention: "mentioned you",
  quote: "quoted you",
  follow: "followed you",
  "like-via-repost": "liked your repost",
  "repost-via-repost": "reposted your repost",
  "subscribed-post": "posted",
};
const OWN_POST_REASONS = new Set(["reply", "mention", "quote", "subscribed-post"]);

const renderNotification = (notification) => {
  const { author, reason, record } = notification;
  const target = OWN_POST_REASONS.has(reason) ? notification.uri : notification.reasonSubject;
  const link = target?.includes("/app.bsky.feed.post/")
    ? el("a", { href: threadHref(target) }, "View post")
    : el("a", { href: profileLink(author) }, "View profile");
  return el(
    "article",
    { class: `card notification ${notification.isRead === false ? "is-unread" : ""}` },
    avatar(author),
    el(
      "div",
      {},
      el("p", {}, el("strong", {}, nameOf(author)), ` ${REASONS[reason] || "sent you an update"} · `, timestamp(notification.indexedAt)),
      OWN_POST_REASONS.has(reason) && record?.text ? el("p", { class: "post-text" }, record.text) : null,
      link,
    ),
  );
};

const updateUnread = () => {
  const count = state.notifications.filter(
    (item) => item.isRead === false && !shield.isNotificationSpoiler(item),
  ).length;
  $("unread").textContent = count;
  $("unread").hidden = count === 0;
};

const appendNotifications = (notifications) => {
  $("notifications").append(
    ...notifications.map((notification) =>
      createSlot({
        isSpoiler: () => shield.isNotificationSpoiler(notification),
        build: () => renderNotification(notification),
      }),
    ),
  );
  updateNotes();
};

const refreshNotifications = async () => {
  const session = state;
  const container = $("notifications");
  try {
    const { notifications = [], cursor } = await client.listNotifications();
    if (session !== state) {
      return;
    }
    state.notifications = notifications;
    state.notificationsCursor = cursor || null;
    container.replaceChildren();
    if (notifications.length) {
      appendNotifications(notifications);
    } else {
      showMessage(container, "No notifications yet.");
    }
    $("more-notifications").hidden = !cursor;
    updateUnread();
  } catch (error) {
    if (session !== state) {
      return;
    }
    if (!container.querySelector(".slot")) {
      showMessage(container, error.message, refreshNotifications);
    }
    if (currentRoute === "#/notifications") {
      toast(error.message);
    }
  }
};

$("more-notifications").addEventListener("click", async (event) => {
  const session = state;
  const button = event.currentTarget;
  const cursor = state.notificationsCursor;
  button.disabled = true;
  try {
    const page = await client.listNotifications({ cursor });
    if (session !== state || cursor !== state.notificationsCursor) {
      return;
    }
    state.notifications = [...state.notifications, ...(page.notifications || [])];
    state.notificationsCursor = page.cursor || null;
    appendNotifications(page.notifications || []);
    button.hidden = !page.cursor;
    updateUnread();
  } catch (error) {
    toast(error.message);
  } finally {
    button.disabled = false;
  }
});

$("mark-read").addEventListener("click", async () => {
  const session = state;
  try {
    await client.updateSeen(state.notifications[0]?.indexedAt || new Date().toISOString());
    if (session !== state) {
      return;
    }
    // Mutate in place: shielded slots build their content later from these objects.
    state.notifications.forEach((notification) => {
      notification.isRead = true;
    });
    document.querySelectorAll(".is-unread").forEach((node) => node.classList.remove("is-unread"));
    updateUnread();
  } catch (error) {
    toast(error.message);
  }
});

/* Thread */

const threadBranch = (node, { depth = 0, ancestors = [] } = {}) => {
  if (!node?.post) {
    return el("div", { class: "card muted" }, node?.blocked ? "Post blocked." : "Post unavailable.");
  }
  ingest(node.post);
  const replies = node.replies || [];
  return createSlot({
    isSpoiler: () => [node.post, ...ancestors].some(shield.isPostSpoiler),
    build: () =>
      el(
        "div",
        { class: "list" },
        renderPost(node.post, { focused: depth === 0 }),
        replies.length
          ? el(
              "div",
              { class: `list ${depth < 4 ? "replies" : ""}` },
              replies.map((reply) => threadBranch(reply, { depth: depth + 1 })),
            )
          : null,
      ),
  });
};

const loadThread = async (uri, { discard = true } = {}) => {
  threadRequest += 1;
  const mine = threadRequest;
  const container = $("thread");
  state.threadUri = uri;
  if (discard) {
    showMessage(container, "Loading thread…");
  }
  try {
    const { thread } = await client.getThread(uri);
    if (mine !== threadRequest || state.threadUri !== uri) {
      return;
    }
    if (!discard && hasDraft("thread")) {
      return;
    }
    const parentNodes = [];
    for (let node = thread?.parent; node; node = node.parent) {
      parentNodes.unshift(node);
    }
    const posts = parentNodes.map((node) => node.post);
    const parents = parentNodes.map((node, index) =>
      threadBranch(
        { ...node, replies: [] },
        { depth: 1, ancestors: posts.slice(0, index).filter(Boolean) },
      ),
    );
    const focus = threadBranch(thread, { ancestors: posts.filter(Boolean) });
    container.replaceChildren(...parents, focus);
    updateNotes();
    if (parents.length && currentRoute === threadHref(uri)) {
      focus.scrollIntoView();
    }
  } catch (error) {
    if (mine === threadRequest && state.threadUri === uri) {
      showMessage(container, error.message, () => loadThread(uri));
    }
  }
};

/* Profile */

const renderProfile = (profile) => {
  const textSlot = (text, build) =>
    createSlot({ isSpoiler: () => shield.isProfileTextSpoiler(text), build });
  $("profile-head").replaceChildren(
    el(
      "div",
      { class: "card profile" },
      el(
        "div",
        { class: "post-head" },
        avatar(profile),
        el(
          "div",
          { class: "post-who" },
          profile.displayName
            ? textSlot(profile.displayName, () => el("h1", {}, profile.displayName))
            : null,
          el("span", { class: "muted" }, `@${profile.handle}`),
        ),
      ),
      profile.description
        ? textSlot(profile.description, () => richText(profile.description))
        : null,
      el(
        "p",
        { class: "muted" },
        `${(profile.followersCount || 0).toLocaleString()} followers · ${(profile.followsCount || 0).toLocaleString()} following`,
      ),
      el("a", { href: safeUrl(profileUrl(profile)), ...external }, "Open in Bluesky"),
    ),
  );
};

const appendProfileFeed = (feed) => {
  const items = feed.filter((item) => item.post?.uri && !state.deleted.has(item.post.uri));
  items.forEach((item) => ingest(item.post));
  const slots = items.map(timelineSlot);
  $("profile-feed").append(...slots);
  updateNotes();
  return slots.some((slot) => !slot.hidden);
};

// Loads older posts until one can be shown, so a writer's shielded posts don't have to be
// paged through by hand.
const loadOlderProfile = async (isCurrent) => {
  for (let page = 0; page < MAX_EMPTY_PAGES && state.profileCursor; page += 1) {
    const { feed = [], cursor } = await client.getAuthorFeed(state.profileActor, {
      cursor: state.profileCursor,
      limit: 100,
    });
    if (!isCurrent()) {
      return;
    }
    state.profileCursor = cursor && cursor !== state.profileCursor ? cursor : null;
    $("more-profile").hidden = !state.profileCursor;
    if (appendProfileFeed(feed)) {
      return;
    }
  }
};

const loadProfile = async (actor, { discard = true } = {}) => {
  profileRequest += 1;
  const mine = profileRequest;
  const container = $("profile-feed");
  const isCurrent = () => mine === profileRequest && state.profileActor === actor;
  state.profileActor = actor;
  if (discard) {
    state.profileCursor = null;
    $("more-profile").hidden = true;
    $("profile-head").replaceChildren();
    showMessage(container, "Loading profile…");
  }
  try {
    const [profile, { feed = [], cursor }] = await Promise.all([
      client.getProfile(actor),
      client.getAuthorFeed(actor),
    ]);
    if (!isCurrent() || (!discard && hasDraft("profile-feed"))) {
      return;
    }
    renderProfile(profile);
    container.replaceChildren();
    state.profileCursor = cursor || null;
    $("more-profile").hidden = !cursor;
    if (!feed.length) {
      showMessage(container, "No posts yet.");
    } else if (!appendProfileFeed(feed)) {
      await loadOlderProfile(isCurrent);
    }
  } catch (error) {
    if (!isCurrent()) {
      return;
    }
    if (discard || !container.querySelector(".slot")) {
      showMessage(container, error.message, () => loadProfile(actor));
    } else {
      toast(error.message);
    }
  }
};

$("more-profile").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  const mine = profileRequest;
  const session = state;
  button.disabled = true;
  try {
    await loadOlderProfile(() => mine === profileRequest && session === state);
  } catch (error) {
    toast(error.message);
  } finally {
    button.disabled = false;
  }
});

/* Games */

const gameHref = (start) => `#/game/${start}`;

const gameName = (start) =>
  opponents.has(start)
    ? [el("strong", {}, opponents.get(start)), " ", el("span", {}, formatDay(start))]
    : [el("strong", {}, formatDay(start))];

const renderGames = () => {
  const container = $("games");
  const { on, games, caughtUpAt, seenGame } = prefs;
  if (games === null) {
    showMessage(container, scheduleChecked ? "Couldn't load the game schedule." : "Loading games…");
    return;
  }
  const started = games.filter((start) => start <= Date.now()).slice(-GAMES_LISTED).reverse();
  if (!started.length) {
    showMessage(container, "No games yet this season.");
    return;
  }
  container.replaceChildren(
    ...started.map((start) =>
      el(
        "div",
        { class: "card game-row" },
        el("div", { class: "game-name" }, gameName(start)),
        !on || hasSeenGame(start, caughtUpAt) ? el("a", { href: gameHref(start) }, "Read posts") : null,
        start === seenGame
          ? el("span", { class: "pill" }, "Last one I saw")
          : el(
              "button",
              {
                class: "small",
                type: "button",
                "aria-label": `${formatGame(start)} is the last game I saw`,
                onclick: () => setSeenGame(start),
              },
              "Last one I saw",
            ),
      ),
    ),
  );
};

const gameAccounts = () => {
  const accounts = new Map(
    prefs.blockedHandles.map((handle) => [handle, { actor: handle, everything: true }]),
  );
  Object.entries(scan.accounts).forEach(([did, { handle, kind }]) => {
    if (kind && !accounts.has(handle)) {
      accounts.set(handle, { actor: did, everything: kind === "creator" });
    }
  });
  return [...accounts.values()];
};

const loadGame = async (start, { discard = true } = {}) => {
  gameRequest += 1;
  const mine = gameRequest;
  const session = state;
  const container = $("game-feed");
  const isActive = () => mine === gameRequest && session === state;
  const accounts = gameAccounts();
  state.gameStart = start;
  if (discard) {
    $("game-note").textContent = "";
    showMessage(container, "Gathering posts…");
  }
  try {
    const { items, complete } = await fetchGamePosts({
      client,
      accounts,
      ...gameWindow(prefs.games, start),
      isActive,
    });
    if (!isActive() || (!discard && hasDraft("game-feed"))) {
      return;
    }
    const shown = items.filter((item) => !state.deleted.has(item.post.uri));
    shown.forEach((item) => ingest(item.post));
    $("game-note").textContent = `Oldest first, from ${accounts.length} accounts that post about the Pacers.${
      complete ? "" : " Some accounts post too much to reach back this far."
    }`;
    if (shown.length) {
      container.replaceChildren(...shown.map(timelineSlot));
      updateNotes();
    } else {
      showMessage(container, "No posts found for this game.");
    }
  } catch (error) {
    if (!isActive()) {
      return;
    }
    if (discard || !container.querySelector(".slot")) {
      showMessage(container, error.message, () => loadGame(start));
    } else {
      toast(error.message);
    }
  }
};

// Loads the open game page once the schedule is known and the game has been seen.
const syncGame = () => {
  const start = Number(routeParam(currentRoute, "#/game/"));
  if (!start || !client.session || start === state.gameStart) {
    return;
  }
  const { on, games, caughtUpAt } = prefs;
  gameRequest += 1; // drop whatever another game was loading
  state.gameStart = null;
  $("game-title").textContent = "Game";
  $("game-note").textContent = "";
  if (games === null) {
    showMessage($("game-feed"), scheduleChecked ? "Couldn't load the game schedule." : "Loading…");
  } else if (!games.includes(start) || start > Date.now()) {
    showMessage($("game-feed"), "No game to show here.");
  } else {
    $("game-title").replaceChildren(...gameName(start));
    if (on && !hasSeenGame(start, caughtUpAt)) {
      showMessage($("game-feed"), "You haven't marked this game as seen.");
    } else {
      loadGame(start);
    }
  }
};

/* Navigation */

const routeParam = (hash, prefix) => {
  if (!hash.startsWith(prefix)) {
    return null;
  }
  try {
    return decodeURIComponent(hash.slice(prefix.length)) || null;
  } catch {
    return null;
  }
};

const route = () => {
  if (!client.session) {
    return;
  }
  const hash = window.location.hash || "#/";
  const threadUri = routeParam(hash, "#/thread/");
  const profileActor = routeParam(hash, "#/profile/");
  const gameParam = routeParam(hash, "#/game/");
  let view = { "#/notifications": "notifications", "#/games": "games" }[hash] || "timeline";
  let draftHref = null; // the page whose half-written reply this would replace
  if (threadUri) {
    view = "thread";
    if (state.threadUri && threadUri !== state.threadUri && hasDraft("thread")) {
      draftHref = threadHref(state.threadUri);
    }
  } else if (profileActor) {
    view = "profile";
    if (state.profileActor && profileActor !== state.profileActor && hasDraft("profile-feed")) {
      draftHref = profileHref(state.profileActor);
    }
  } else if (gameParam) {
    view = "game";
    if (state.gameStart && Number(gameParam) !== state.gameStart && hasDraft("game-feed")) {
      draftHref = gameHref(state.gameStart);
    }
  }
  if (draftHref && !window.confirm("Discard your unfinished reply?")) {
    window.location.hash = draftHref;
    return;
  }
  scrollPositions.set(currentRoute, window.scrollY);
  currentRoute = hash;
  document.querySelectorAll("[open].menu").forEach((menu) => {
    menu.open = false;
  });
  pauseVideos(document);
  ["timeline", "notifications", "games", "game", "thread", "profile"].forEach((name) => {
    $(`view-${name}`).hidden = name !== view;
    const tab = $(`tab-${name}`);
    if (tab) {
      if (name === view) {
        tab.setAttribute("aria-current", "page");
      } else {
        tab.removeAttribute("aria-current");
      }
    }
  });
  if (threadUri && threadUri !== state.threadUri) {
    window.scrollTo(0, 0);
    loadThread(threadUri);
  } else if (profileActor && profileActor !== state.profileActor) {
    window.scrollTo(0, 0);
    loadProfile(profileActor);
  } else if (gameParam && Number(gameParam) !== state.gameStart) {
    window.scrollTo(0, 0);
    syncGame();
  } else {
    if (view === "games") {
      renderGames();
    }
    window.scrollTo(0, scrollPositions.get(hash) || 0);
  }
};

window.history.scrollRestoration = "manual";
window.addEventListener("hashchange", route);
const goBack = () => {
  if (window.history.length > 1) {
    window.history.back();
  } else {
    window.location.hash = "#/";
  }
};
$("thread-back").addEventListener("click", goBack);
$("profile-back").addEventListener("click", goBack);
$("game-back").addEventListener("click", goBack);

// Bluesky itself has no shield, so nothing leads there without a warning.
const guardBlueskyLink = (event) => {
  const link = event.target.closest?.("a[href]");
  if (
    link &&
    prefs.on &&
    event.button !== 2 &&
    isBlueskyUrl(link.href) &&
    !window.confirm("Open Bluesky? The shield doesn't work there, so you may see spoilers.")
  ) {
    event.preventDefault();
  }
};
document.addEventListener("click", guardBlueskyLink);
document.addEventListener("auxclick", guardBlueskyLink);

$("refresh").addEventListener("click", async (event) => {
  const onThread = currentRoute.startsWith("#/thread/") && state.threadUri;
  const onProfile = currentRoute.startsWith("#/profile/") && state.profileActor;
  const onGame = currentRoute.startsWith("#/game/") && state.gameStart;
  const discard =
    hasDraft("timeline") ||
    Boolean(onGame && hasDraft("game-feed")) ||
    Boolean(onThread && hasDraft("thread")) ||
    Boolean(onProfile && hasDraft("profile-feed"));
  if (discard && !window.confirm("Refresh and discard your unfinished reply?")) {
    return;
  }
  const button = event.currentTarget;
  button.disabled = true;
  const tasks = [refreshTimeline({ discard }), refreshNotifications()];
  if (onThread) {
    tasks.push(loadThread(state.threadUri, { discard }));
  } else {
    window.scrollTo(0, 0);
  }
  if (onProfile) {
    tasks.push(loadProfile(state.profileActor, { discard }));
  }
  if (onGame) {
    tasks.push(loadGame(state.gameStart, { discard }));
  }
  await Promise.all(tasks);
  button.disabled = false;
});

$("load-more").addEventListener("click", () => {
  state.emptyPages = 0;
  loadMore();
});

/* Shield controls and settings */

$("shield-toggle").addEventListener("click", () => {
  if (prefs.on && !window.confirm("Turn off the shield? Spoilers will show right away.")) {
    return;
  }
  setShield(!prefs.on);
});

$("caught-up").addEventListener("click", () => {
  if (!window.confirm("Are you caught up? Spoilers posted up to now will show right away.")) {
    return;
  }
  setCaughtUp(Date.now());
  toast("Caught up. New spoilers will still be hidden.");
});

const settingsForm = $("settings-form");
const toLocalInput = (ms) =>
  ms ? new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : "";
let openedCaughtUp = "";

const fillLists = (keywords, blocked) => {
  settingsForm.elements.keywords.value = keywords.join("\n");
  settingsForm.elements.blocked.value = blocked.join("\n");
};

$("settings-button").addEventListener("click", () => {
  fillLists(prefs.keywords, prefs.blockedHandles);
  openedCaughtUp = toLocalInput(prefs.caughtUpAt);
  settingsForm.elements.caughtUp.value = openedCaughtUp;
  settingsForm.elements.gameNights.checked = prefs.gameNights;
  renderFound();
  updateScanStatus();
  $("settings").showModal();
});
const FOUND_GROUPS = [
  ["creator", "Pacers accounts, always hidden"],
  ["game", "Hidden only around games"],
];

const renderFound = () => {
  const groups = FOUND_GROUPS.map(([kind, title]) => {
    const found = Object.entries(scan.accounts).filter(([, account]) => account.kind === kind);
    return found.length
      ? el(
          "div",
          {},
          el("strong", {}, title),
          found.map(([did, { handle }]) =>
            el(
              "label",
              { class: "check" },
              el("input", { type: "checkbox", value: did, checked: !prefs.keepShowing.includes(did) }),
              el("span", {}, `@${handle}`),
            ),
          ),
        )
      : null;
  });
  $("found-accounts").replaceChildren(...groups.filter(Boolean));
};

$("scan-now").addEventListener("click", async () => {
  const done = checkFollows({ force: true });
  updateScanStatus();
  await done;
  // Don't undo boxes that were changed while the check ran.
  if (![...$("found-accounts").querySelectorAll("input")].some((box) => box.checked !== box.defaultChecked)) {
    renderFound();
  }
});

$("cancel-settings").addEventListener("click", () => $("settings").close());
$("reset-lists").addEventListener("click", () => fillLists(DEFAULT_KEYWORDS, DEFAULT_BLOCKED_HANDLES));

// Lists that match the defaults aren't stored, so roster updates still reach them.
const saveList = (key, list, defaults) => {
  const isDefault = [...list].sort().join("\n") === [...defaults].sort().join("\n");
  writePref(key, isDefault ? null : list);
  return isDefault ? defaults : list;
};

settingsForm.addEventListener("submit", () => {
  const { keywords, blocked, caughtUp, gameNights } = settingsForm.elements;
  prefs.gameNights = gameNights.checked;
  const boxes = [...$("found-accounts").querySelectorAll("input")];
  const listed = new Set(boxes.map((box) => box.value));
  prefs.keepShowing = [
    ...prefs.keepShowing.filter((did) => !listed.has(did)),
    ...boxes.filter((box) => !box.checked).map((box) => box.value),
  ];
  writePref("boomsky-keep-showing", prefs.keepShowing);
  writePref("boomsky-game-nights", prefs.gameNights);
  prefs.keywords = saveList("boomsky-keywords", parseList(keywords.value), DEFAULT_KEYWORDS);
  prefs.blockedHandles = saveList("boomsky-blocked", parseList(blocked.value), DEFAULT_BLOCKED_HANDLES);
  if (caughtUp.value !== openedCaughtUp) {
    setCaughtUp(caughtUp.value ? new Date(caughtUp.value).getTime() : null);
  } else {
    applyShield();
  }
});

$("sign-out").addEventListener("click", () => {
  $("settings").close();
  client.signOut();
  showSignIn();
  window.location.hash = "#/";
});

document.addEventListener("click", (event) => {
  document.querySelectorAll("[open].menu").forEach((menu) => {
    if (!menu.contains(event.target)) {
      menu.open = false;
    }
  });
});
document.addEventListener("keydown", (event) => {
  const menu = event.key === "Escape" && document.querySelector("[open].menu");
  if (menu) {
    menu.open = false;
    menu.querySelector("summary").focus();
  }
});
$("lightbox").addEventListener("click", (event) => {
  if (event.target === event.currentTarget) {
    event.currentTarget.close();
  }
});

/* Start */

applyShield();
loadSchedule();
writePref("boomsky-hide-pacers", null); // older versions remembered the shield being off
setInterval(checkClock, 60_000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    checkClock();
    loadSchedule();
  }
});
if (client.restore()) {
  showApp();
} else {
  showSignIn();
}

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}

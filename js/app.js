import { createClient } from "./api.js";
import { createComposer } from "./composer.js";
import { $, el, toast } from "./dom.js";
import { avatar, createPostRenderer, nameOf, profileUrl, threadHref, timestamp } from "./posts.js";
import { detectFacets } from "./richtext.js";
import { DEFAULT_BLOCKED_HANDLES, DEFAULT_KEYWORDS, createShield, parseList } from "./shield.js";
import { readPref, safeStorage, writePref } from "./storage.js";

const PAGE_SIZE = 50;
const MAX_EMPTY_PAGES = 5;
const REACTION_GRACE_MS = 60_000; // Bluesky can take a moment to report a new like back
const DEFAULT_HANDLE = "excitedstate.bsky.social";

const prefs = {
  on: readPref("boomsky-hide-pacers", true) !== false,
  keywords: readPref("boomsky-keywords", null) ?? DEFAULT_KEYWORDS,
  blockedHandles: readPref("boomsky-blocked", null) ?? DEFAULT_BLOCKED_HANDLES,
  caughtUpAt: readPref("boomsky-caught-up", null),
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
  revealed: new Set(),
  notifications: [],
  notificationsCursor: null,
  threadUri: null,
});

let state = freshState();
let generation = 0; // bumped on refresh and sign-out so late responses are ignored
let threadRequest = 0;
let shield = createShield(prefs);
let currentRoute = "#/";
const scrollPositions = new Map();

/* Shield: a slot shows either its content or a tap-to-reveal card. */

const pauseVideos = (root) => root.querySelectorAll("video").forEach((video) => video.pause());

const createSlot = ({ key, label, isSpoiler, build }) => {
  const slot = el("div", { class: "slot" });
  let content = null;
  let hidden = null;
  slot.updateShield = () => {
    const next = isSpoiler() && !state.revealed.has(key);
    if (next === hidden) {
      return;
    }
    hidden = next;
    if (hidden) {
      pauseVideos(slot);
      slot.replaceChildren(
        el(
          "button",
          {
            type: "button",
            class: "spoiler",
            onclick: () => {
              state.revealed.add(key);
              updateSlots();
              slot.querySelector("a, button")?.focus({ preventScroll: true });
            },
          },
          el("strong", {}, "Possible spoiler"),
          el("span", {}, `${label} · Tap to reveal`),
        ),
      );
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

// Content kept behind a card misses likes and deletions made elsewhere.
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

const formatTime = (ms) => {
  const date = new Date(ms);
  const today = date.toDateString() === new Date().toDateString();
  return date.toLocaleString([], {
    ...(today ? {} : { month: "short", day: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  });
};

const applyShield = () => {
  shield = createShield(prefs);
  const { on, caughtUpAt } = prefs;
  $("shield-toggle").setAttribute("aria-checked", String(on));
  document.body.classList.toggle("theme-navy", !on);
  $("favicon").href = on ? "favicon-orange.svg" : "favicon-navy.svg";
  $("shield-text").textContent = !on
    ? "Shield off. Everything is showing."
    : caughtUpAt
      ? `Caught up to ${formatTime(caughtUpAt)}. Newer spoilers are hidden.`
      : "Hiding possible Pacers spoilers.";
  $("caught-up").hidden = !on;
  $("undo-caught-up")?.remove();
  if (on && caughtUpAt) {
    $("shield-bar").append(
      el("button", { id: "undo-caught-up", class: "small", type: "button", onclick: () => setCaughtUp(null) }, "Hide again"),
    );
  }
  updateSlots();
};

const setCaughtUp = (value) => {
  prefs.caughtUpAt = value;
  writePref("boomsky-caught-up", value);
  if (value === null) {
    state.revealed.clear();
  }
  applyShield();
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
  ["timeline", "notifications", "thread", "main-composer"].forEach((id) => $(id).replaceChildren());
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
  $("main-composer").replaceChildren(
    createComposer({ label: "What's up?", submitLabel: "Post", onSubmit: submitPost }),
  );
  route();
  await Promise.all([refreshTimeline(), refreshNotifications()]);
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

const hasDraft = (id) => Boolean($(id).querySelector(".composer[data-dirty=true]"));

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
    key: item.post.uri,
    label: `Post from ${item.post.author?.handle ? `@${item.post.author.handle}` : "someone"}`,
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
  return slots.length;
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
    if (!count && !cursor) {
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
    : el("a", { href: profileUrl(author), target: "_blank", rel: "noopener noreferrer" }, "View profile");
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
  const count = state.notifications.filter((item) => item.isRead === false).length;
  $("unread").textContent = count;
  $("unread").hidden = count === 0;
};

const appendNotifications = (notifications) =>
  $("notifications").append(
    ...notifications.map((notification) =>
      createSlot({
        key: notification.uri,
        label: `${nameOf(notification.author) === notification.author?.handle ? "Activity" : "Notification"} from @${notification.author?.handle || "someone"}`,
        isSpoiler: () => shield.isNotificationSpoiler(notification),
        build: () => renderNotification(notification),
      }),
    ),
  );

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
    key: node.post.uri,
    label: `Post from @${node.post.author?.handle || "someone"}${replies.length ? " and its replies" : ""}`,
    isSpoiler: () =>
      shield.isPostSpoiler(node.post) ||
      ancestors.some((post) => shield.isPostSpoiler(post) && !state.revealed.has(post.uri)),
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
    if (parents.length && currentRoute === threadHref(uri)) {
      focus.scrollIntoView();
    }
  } catch (error) {
    if (mine === threadRequest && state.threadUri === uri) {
      showMessage(container, error.message, () => loadThread(uri));
    }
  }
};

/* Navigation */

const route = () => {
  if (!client.session) {
    return;
  }
  const hash = window.location.hash || "#/";
  let view = hash === "#/notifications" ? "notifications" : "timeline";
  let threadUri = null;
  if (hash.startsWith("#/thread/")) {
    try {
      threadUri = decodeURIComponent(hash.slice("#/thread/".length));
      view = "thread";
    } catch {
      threadUri = null;
    }
  }
  if (
    threadUri &&
    state.threadUri &&
    threadUri !== state.threadUri &&
    hasDraft("thread") &&
    !window.confirm("Discard your unfinished reply?")
  ) {
    window.location.hash = threadHref(state.threadUri);
    return;
  }
  scrollPositions.set(currentRoute, window.scrollY);
  currentRoute = hash;
  document.querySelectorAll("[open].menu").forEach((menu) => {
    menu.open = false;
  });
  pauseVideos(document);
  ["timeline", "notifications", "thread"].forEach((name) => {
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
  } else {
    window.scrollTo(0, scrollPositions.get(hash) || 0);
  }
};

window.history.scrollRestoration = "manual";
window.addEventListener("hashchange", route);
$("thread-back").addEventListener("click", () => {
  if (window.history.length > 1) {
    window.history.back();
  } else {
    window.location.hash = "#/";
  }
});

$("refresh").addEventListener("click", async (event) => {
  const onThread = currentRoute.startsWith("#/thread/") && state.threadUri;
  const discard = hasDraft("timeline") || (onThread && hasDraft("thread"));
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
  await Promise.all(tasks);
  button.disabled = false;
});

$("load-more").addEventListener("click", () => {
  state.emptyPages = 0;
  loadMore();
});

/* Shield controls and settings */

$("shield-toggle").addEventListener("click", () => {
  prefs.on = !prefs.on;
  writePref("boomsky-hide-pacers", prefs.on);
  if (prefs.on) {
    state.revealed.clear();
  }
  applyShield();
});

$("caught-up").addEventListener("click", () => {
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
  $("settings").showModal();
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
  const { keywords, blocked, caughtUp } = settingsForm.elements;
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
if (client.restore()) {
  showApp();
} else {
  showSignIn();
}

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}

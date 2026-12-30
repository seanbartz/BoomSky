import { el, external, linkProps, safeUrl, toast } from "./dom.js";
import { createComposer } from "./composer.js";
import { openLightbox, videoPlayer } from "./media.js";
import { profileHref, segmentText, threadHref, timeAgo } from "./richtext.js";

const DEFAULT_AVATAR = `data:image/svg+xml;utf8,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><rect width="80" height="80" fill="#dbe2f8"/><path d="M40 42c8.8 0 16-7.2 16-16S48.8 10 40 10s-16 7.2-16 16 7.2 16 16 16zm0 8c-13.3 0-24 10.7-24 24h48c0-13.3-10.7-24-24-24z" fill="#8aa0d6"/></svg>',
)}`;

// 3584 becomes "3.6K", so big numbers fit on a phone.
const compactNumber = new Intl.NumberFormat("en", { notation: "compact" });
const formatCount = (count) => (count ? compactNumber.format(count) : "");

const isType = (view, name) => Boolean(view?.$type?.includes(name));

export const nameOf = (author) => author?.displayName || author?.handle || "Unknown";
export const profileUrl = (author) =>
  `https://bsky.app/profile/${encodeURIComponent(author?.did || author?.handle || "")}`;
export const profileLink = (author) => profileHref(author?.did || author?.handle || "");
const postUrl = (post) => `${profileUrl(post.author)}/post/${post.uri.split("/").pop()}`;

export const avatar = (author, size = "") =>
  el("img", {
    class: `avatar ${size}`,
    src: safeUrl(author?.avatar) || DEFAULT_AVATAR,
    alt: "",
    loading: "lazy",
  });

export const timestamp = (value) => {
  const date = new Date(value);
  return el(
    "time",
    Number.isNaN(date.getTime())
      ? {}
      : { datetime: date.toISOString(), title: date.toLocaleString() },
    timeAgo(value),
  );
};

export const richText = (text, facets) =>
  el(
    "div",
    { class: "post-text" },
    segmentText(text || "", facets || []).map((segment) =>
      segment.href ? el("a", linkProps(segment.href), segment.text) : segment.text,
    ),
  );

const imageGrid = (images) => {
  const items = images
    .map((image) => ({
      thumb: safeUrl(image.thumb),
      full: safeUrl(image.fullsize) || safeUrl(image.thumb),
      alt: image.alt,
    }))
    .filter((image) => image.thumb);
  return el(
    "div",
    { class: `media media-${items.length}` },
    items.map((image) =>
      el(
        "button",
        {
          type: "button",
          "aria-label": image.alt ? `Enlarge photo: ${image.alt}` : "Enlarge photo",
          onclick: () => openLightbox(image.full, image.alt),
        },
        el("img", { src: image.thumb, alt: "", loading: "lazy" }),
      ),
    ),
  );
};

const linkCard = (link) => {
  const href = safeUrl(link.uri);
  if (!href) {
    return null;
  }
  const thumb = safeUrl(link.thumb);
  return el(
    "a",
    { class: "link-card", ...linkProps(href) },
    thumb ? el("img", { src: thumb, alt: "", loading: "lazy" }) : null,
    el(
      "div",
      {},
      el("strong", {}, link.title || href),
      link.description ? el("p", {}, link.description) : null,
      el("small", {}, new URL(href).hostname),
    ),
  );
};

const quoteCard = (record) => {
  if (!record?.author || !record.value) {
    const message = isType(record, "viewBlocked")
      ? "Quoted post blocked."
      : isType(record, "viewNotFound") || isType(record, "viewDetached")
        ? "Quoted post unavailable."
        : record?.displayName || record?.name || record?.record?.name || "Shared content";
    return el("div", { class: "quote muted" }, message);
  }
  return el(
    "div",
    { class: "quote" },
    el(
      "div",
      { class: "post-meta" },
      avatar(record.author, "tiny"),
      el("strong", {}, nameOf(record.author)),
      el("a", { class: "muted", href: threadHref(record.uri) }, timestamp(record.value.createdAt)),
    ),
    record.value.text ? richText(record.value.text, record.value.facets) : null,
    (record.embeds || []).map(renderEmbed),
  );
};

const renderEmbed = (embed) => {
  if (!embed) {
    return null;
  }
  if (isType(embed, "recordWithMedia")) {
    return el("div", { class: "embeds" }, renderEmbed(embed.media), quoteCard(embed.record?.record));
  }
  if (embed.images?.length) {
    return imageGrid(embed.images);
  }
  if (embed.external) {
    return linkCard(embed.external);
  }
  if (isType(embed, "video") && safeUrl(embed.playlist)) {
    return videoPlayer(embed);
  }
  if (embed.record) {
    return quoteCard(embed.record);
  }
  return null;
};

const replyContext = (parent) => {
  if (!parent) {
    return null;
  }
  if (!parent.record) {
    return el("div", { class: "reply-context muted" }, "Replying to an unavailable post");
  }
  return el(
    "a",
    { class: "reply-context", href: threadHref(parent.uri) },
    `Replying to ${nameOf(parent.author)}: ${parent.record.text || ""}`,
  );
};

// `actions` supplies { stats, toggle, reply, quote, remove, myDid }
export const createPostRenderer = (actions) => {
  const syncButtons = (root, uri) => {
    const stats = actions.stats(uri);
    root.querySelectorAll("[data-kind]").forEach((button) => {
      if (button.dataset.uri !== uri) {
        return;
      }
      const { kind } = button.dataset;
      button.querySelector(".count").textContent = formatCount(stats[`${kind}Count`]);
      if (kind !== "reply") {
        button.setAttribute("aria-pressed", String(Boolean(stats[kind])));
      }
    });
  };

  const renderPost = (post, { item, focused = false } = {}) => {
    const record = post.record || {};
    const composerSlot = el("div");
    let composerMode = null;

    const closeComposer = () => {
      composerMode = null;
      composerSlot.replaceChildren();
    };
    const openComposer = (mode) => {
      if (composerMode === mode) {
        composerSlot.firstChild.focusText();
        return;
      }
      if (
        composerSlot.firstChild?.dataset.dirty === "true" &&
        !window.confirm("Discard what you've written?")
      ) {
        return;
      }
      composerMode = mode;
      const composer = createComposer({
        label: mode === "reply" ? `Reply to ${nameOf(post.author)}` : "Add your thoughts",
        submitLabel: mode === "reply" ? "Reply" : "Quote",
        onCancel: closeComposer,
        onSubmit: async (draft) => {
          await actions[mode](post, draft);
          closeComposer();
        },
      });
      composerSlot.replaceChildren(composer);
      composer.focusText();
    };

    const actionButton = (kind, icon, label, onclick, disabled = false) =>
      el(
        "button",
        { type: "button", class: `action action-${kind}`, "data-kind": kind, "data-uri": post.uri, "aria-label": label, title: label, onclick, disabled },
        el("span", { "aria-hidden": "true" }, icon),
        el("span", { class: "count" }),
      );

    const menu = el("details", { class: "menu" }, el("summary", { "aria-label": "More options" }, "•••"));
    const menuItem = (label, run, cls) =>
      el(
        "button",
        {
          type: "button",
          class: cls,
          onclick: () => {
            menu.open = false;
            run();
          },
        },
        label,
      );
    menu.append(
      el(
        "div",
        { class: "menu-panel" },
        post.viewer?.embeddingDisabled ? null : menuItem("Quote", () => openComposer("quote")),
        menuItem("Copy link", async () => {
          try {
            await navigator.clipboard.writeText(postUrl(post));
            toast("Link copied");
          } catch {
            toast("Couldn't copy the link");
          }
        }),
        el("a", { href: postUrl(post), ...external }, "Open in Bluesky"),
        post.author?.did === actions.myDid()
          ? menuItem("Delete", () => actions.remove(post), "danger")
          : null,
      ),
    );

    const article = el(
      "article",
      { class: `post card ${focused ? "is-focused" : ""}`, "data-post": post.uri },
      isType(item?.reason, "reasonRepost")
        ? el("div", { class: "reposted muted" }, `🔁 Reposted by ${nameOf(item.reason.by)}`)
        : null,
      el(
        "div",
        { class: "post-head" },
        el("a", { href: profileLink(post.author), "aria-label": `${nameOf(post.author)}'s profile` }, avatar(post.author)),
        el(
          "div",
          { class: "post-who" },
          el("strong", {}, nameOf(post.author)),
          el("span", { class: "muted" }, `@${post.author?.handle || "unknown"}`),
        ),
        el("a", { class: "muted when", href: threadHref(post.uri) }, timestamp(post.indexedAt || record.createdAt)),
        menu,
      ),
      replyContext(item?.reply?.parent),
      record.text ? richText(record.text, record.facets) : null,
      renderEmbed(post.embed),
      el(
        "div",
        { class: "actions" },
        actionButton("reply", "💬", post.viewer?.replyDisabled ? "Replies are limited" : "Reply", () => openComposer("reply"), post.viewer?.replyDisabled),
        actionButton("repost", "⟲", "Repost", () => actions.toggle(post, "repost")),
        actionButton("like", "♥", "Like", () => actions.toggle(post, "like")),
        focused ? null : el("a", { class: "action", href: threadHref(post.uri) }, "Thread"),
      ),
      composerSlot,
    );
    syncButtons(article, post.uri);
    return article;
  };

  return { renderPost, syncButtons };
};

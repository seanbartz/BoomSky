import { internalHref } from "./richtext.js";

export const $ = (id) => document.getElementById(id);

export const el = (tag, props = {}, ...children) => {
  const node = document.createElement(tag);
  Object.entries(props).forEach(([key, value]) => {
    if (value === undefined || value === null || value === false) {
      return;
    }
    if (key.startsWith("on")) {
      node.addEventListener(key.slice(2), value);
    } else if (key === "class") {
      node.className = value;
    } else {
      node.setAttribute(key, value === true ? "" : value);
    }
  });
  node.append(...children.flat().filter((child) => child !== null && child !== undefined));
  return node;
};

let toastTimer;
export const toast = (message) => {
  const node = $("toast");
  node.textContent = message;
  node.classList.add("is-visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove("is-visible"), 4000);
};

export const safeUrl = (value) => {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
};

export const external = { target: "_blank", rel: "noopener noreferrer" };

// Bluesky links stay in BoomSky, behind the shield, whenever there's a page for them.
export const linkProps = (url) => {
  const internal = internalHref(url);
  return internal ? { href: internal } : { href: url, ...external };
};

// Browsers can block storage entirely; the app still works, it just forgets.
export const safeStorage = (name) => {
  try {
    return window[name];
  } catch {
    return { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  }
};

const local = safeStorage("localStorage");

export const readPref = (key, fallback) => {
  try {
    const raw = local.getItem(key);
    return raw === null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
};

export const writePref = (key, value) => {
  try {
    if (value === null) {
      local.removeItem(key);
    } else {
      local.setItem(key, JSON.stringify(value));
    }
  } catch {
    // Not saved; the change still applies until the page closes.
  }
};

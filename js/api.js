const KEY = "boomsky-session";

const EXPIRED = "Your session expired. Please sign in again.";
const OFFLINE = "Can't reach Bluesky. Check your connection.";
const RATE_LIMITED = "Bluesky is rate limiting requests. Please wait a moment and try again.";
const BAD_SIGN_IN = "Unable to sign in. Check your handle and app password.";

export class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

const isSession = (value) =>
  ["accessJwt", "refreshJwt", "did"].every((key) => typeof value?.[key] === "string" && value[key]);

const toSession = ({ accessJwt, refreshJwt, did, handle }) => ({ accessJwt, refreshJwt, did, handle });

const read = (storage) => {
  try {
    const value = JSON.parse(storage.getItem(KEY));
    return isSession(value) ? toSession(value) : null;
  } catch {
    return null;
  }
};

const remove = (storage) => {
  try {
    storage.removeItem(KEY);
  } catch {}
};

const write = (storage, value) => {
  try {
    storage.setItem(KEY, JSON.stringify(value));
  } catch {
    // A stale copy left behind would later be mistaken for another tab's refresh.
    remove(storage);
  }
};

const isExpired = ({ status, data }) =>
  status === 401 || (status === 400 && ["ExpiredToken", "InvalidToken"].includes(data?.error));

const failure = ({ status, data }, message) =>
  new ApiError(status === 429 ? RATE_LIMITED : message, status, data?.error);

export const createClient = ({
  fetch = globalThis.fetch.bind(globalThis),
  local,
  session,
  onSignedOut = () => {},
  base = "https://bsky.social/xrpc",
}) => {
  let current = null;
  let store = session;
  // Bumped whenever the signed-in identity changes, so late results are discarded.
  let generation = 0;
  let signInAttempt = 0;
  let pending = null;

  // Resolves to { ok, status, data }; data is null if the body is not JSON.
  const send = async (nsid, { method = "GET", query, headers = {}, body, token } = {}) => {
    const params = new URLSearchParams(
      Object.entries(query || {}).filter(([, value]) => value !== undefined && value !== null && value !== ""),
    ).toString();
    let response;
    let text;
    try {
      response = await fetch(`${base}/${nsid}${params ? `?${params}` : ""}`, {
        method,
        headers: token ? { ...headers, Authorization: `Bearer ${token}` } : headers,
        body,
      });
      text = await response.text();
    } catch {
      throw new ApiError(OFFLINE);
    }
    let data = null;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {}
    return { ok: response.ok, status: response.status, data };
  };

  const changed = () => new ApiError("You're no longer signed in to that account.", 401, "SessionChanged");

  const refresh = async (startGeneration) => {
    const before = current;
    const storage = store;
    const adopt = () => {
      const stored = read(storage);
      if (stored?.did !== before.did || stored.accessJwt === before.accessJwt) return false;
      current = stored;
      return true;
    };
    if (adopt()) return;

    const result = await send("com.atproto.server.refreshSession", {
      method: "POST",
      token: before.refreshJwt,
    }).catch((error) => {
      if (startGeneration !== generation) throw changed();
      throw error;
    });
    if (startGeneration !== generation) throw changed();

    if (result.ok && result.data?.accessJwt && result.data.refreshJwt) {
      const { accessJwt, refreshJwt, handle = before.handle } = result.data;
      current = { accessJwt, refreshJwt, did: before.did, handle };
      const stored = read(storage);
      if (!stored || stored.did === before.did) write(storage, current);
      return;
    }
    if (result.status === 400 || result.status === 401) {
      if (adopt()) return;
      if (read(storage)?.did === before.did) remove(storage);
      current = null;
      generation += 1;
      try {
        onSignedOut();
      } catch {}
      throw new ApiError(EXPIRED, result.status, result.data?.error);
    }
    throw failure(result, "Couldn't renew your session. Please try again.");
  };

  const renew = async (usedToken, startGeneration) => {
    if (startGeneration !== generation) throw changed();
    if (current.accessJwt !== usedToken) return;
    if (pending?.generation !== startGeneration) {
      const entry = { generation: startGeneration };
      entry.promise = refresh(startGeneration).finally(() => {
        if (pending === entry) pending = null;
      });
      pending = entry;
    }
    await pending.promise;
  };

  const request = async (nsid, message, options = {}) => {
    if (!current) throw new ApiError("Please sign in first.", 401);
    const startGeneration = generation;
    const token = current.accessJwt;
    let result = await send(nsid, { ...options, token });
    if (isExpired(result)) {
      await renew(token, startGeneration);
      if (startGeneration !== generation) throw changed();
      result = await send(nsid, { ...options, token: current.accessJwt });
    }
    if (!result.ok || result.data === null) throw failure(result, message);
    return result.data;
  };

  const post = (body) => ({
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  const repo = () => current?.did;

  return {
    get session() {
      return current ? { ...current } : null;
    },

    restore() {
      const fromSession = read(session);
      const found = fromSession || read(local);
      if (found?.accessJwt !== current?.accessJwt) generation += 1;
      current = found;
      store = fromSession ? session : local;
      return found ? { ...found } : null;
    },

    async signIn({ identifier, password, remember }) {
      const attempt = ++signInAttempt;
      const result = await send("com.atproto.server.createSession", post({
        identifier: String(identifier).trim().replace(/^@+/, "").trim(),
        password,
      }));
      if (attempt !== signInAttempt) throw new ApiError("Sign-in was cancelled.");
      if (result.data?.error === "AuthFactorTokenRequired") {
        throw new ApiError(
          "This account uses two-factor sign-in. Please use an app password instead.",
          result.status,
          result.data.error,
        );
      }
      if (!result.ok || !isSession(result.data)) {
        throw failure(result, result.status === 401 ? BAD_SIGN_IN : "Unable to sign in. Please try again.");
      }
      generation += 1;
      remove(local);
      remove(session);
      current = toSession(result.data);
      store = remember ? local : session;
      write(store, current);
      return { ...current };
    },

    async signOut() {
      const old = current;
      const stored = old && read(store);
      current = null;
      generation += 1;
      signInAttempt += 1;
      remove(local);
      remove(session);
      if (!old) return;
      try {
        await send("com.atproto.server.deleteSession", {
          method: "POST",
          token: stored?.did === old.did ? stored.refreshJwt : old.refreshJwt,
        });
      } catch {}
    },

    getTimeline({ limit, cursor } = {}) {
      return request("app.bsky.feed.getTimeline", "Unable to load your timeline. Please try again.", {
        query: { limit, cursor },
      });
    },

    getThread(uri) {
      return request("app.bsky.feed.getPostThread", "Unable to load the thread. Please try again.", {
        query: { uri, depth: 6, parentHeight: 20 },
      });
    },

    getProfile(actor) {
      return request("app.bsky.actor.getProfile", "Unable to load profile details.", {
        query: { actor },
      });
    },

    getAuthorFeed(actor, { limit = 30, cursor, filter = "posts_and_author_threads" } = {}) {
      return request("app.bsky.feed.getAuthorFeed", "Unable to load this person's posts. Please try again.", {
        query: { actor, limit, cursor, filter },
      });
    },

    getFollows(actor, { limit = 100, cursor } = {}) {
      return request("app.bsky.graph.getFollows", "Unable to load the accounts you follow.", {
        query: { actor, limit, cursor },
      });
    },

    listNotifications({ cursor } = {}) {
      return request("app.bsky.notification.listNotifications", "Unable to load notifications. Please try again.", {
        query: { cursor },
      });
    },

    async updateSeen(isoDate) {
      await request(
        "app.bsky.notification.updateSeen",
        "Unable to mark notifications as read.",
        post({ seenAt: isoDate }),
      );
    },

    async resolveHandle(handle) {
      const data = await request("com.atproto.identity.resolveHandle", "Unable to find that handle.", {
        query: { handle },
      });
      return data.did;
    },

    async uploadBlob(blob) {
      const data = await request("com.atproto.repo.uploadBlob", "Unable to upload the image.", {
        method: "POST",
        headers: { "Content-Type": blob.type || "application/octet-stream" },
        body: blob,
      });
      return data.blob;
    },

    createRecord(collection, record) {
      return request(
        "com.atproto.repo.createRecord",
        "Unable to save that. Please try again.",
        post({ repo: repo(), collection, record }),
      );
    },

    deleteRecord(collection, rkey) {
      return request(
        "com.atproto.repo.deleteRecord",
        "Unable to delete that. Please try again.",
        post({ repo: repo(), collection, rkey }),
      );
    },
  };
};

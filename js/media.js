import { $, el, toast } from "./dom.js";

const MAX_IMAGE_BYTES = 1_000_000; // Bluesky's documented limit for post images
const MAX_IMAGE_EDGE = 2000;

export const openLightbox = (src, alt) => {
  const dialog = $("lightbox");
  const image = dialog.querySelector("img");
  image.src = src;
  image.alt = alt || "";
  dialog.querySelector("p").textContent = alt || "";
  dialog.showModal();
};

// Re-encoding shrinks phone photos to fit and drops embedded location data.
export const prepareImage = async (file) => {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("That photo can't be opened here. Try a JPEG or PNG.");
  }
  let scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  for (let attempt = 0; attempt < 6; attempt += 1) {
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const quality = attempt === 0 ? 0.9 : 0.8;
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (blob && blob.size <= MAX_IMAGE_BYTES) {
      bitmap.close();
      return { blob, width: canvas.width, height: canvas.height };
    }
    scale *= 0.8;
  }
  bitmap.close();
  throw new Error("That photo is too large to post.");
};

let hlsLoading;
const loadHls = () => {
  hlsLoading ??= new Promise((resolve, reject) => {
    const script = el("script", { src: "vendor/hls.light.min.js" });
    script.onload = () => resolve(window.Hls);
    script.onerror = () => {
      hlsLoading = undefined;
      reject(new Error("Couldn't load the video player."));
    };
    document.head.append(script);
  });
  return hlsLoading;
};

export const videoPlayer = (video) => {
  const player = el("video", {
    controls: true,
    playsinline: true,
    preload: "none",
    poster: video.thumbnail,
    "aria-label": video.alt || "Video",
  });
  if (player.canPlayType("application/vnd.apple.mpegurl")) {
    player.src = video.playlist;
    return player;
  }
  player.controls = false;
  const start = el("button", { type: "button", class: "play", "aria-label": "Play video" }, "▶");
  start.addEventListener("click", async () => {
    start.disabled = true;
    try {
      const Hls = await loadHls();
      if (!Hls?.isSupported()) {
        throw new Error("This browser can't play the video.");
      }
      const hls = new Hls();
      hls.on(Hls.Events.ERROR, (event, data) => {
        if (data.fatal) {
          hls.destroy();
          player.controls = false;
          start.hidden = false;
          start.disabled = false;
          toast("The video couldn't be played.");
        }
      });
      hls.loadSource(video.playlist);
      hls.attachMedia(player);
      player.controls = true;
      start.hidden = true;
      await player.play().catch(() => {});
    } catch (error) {
      start.disabled = false;
      toast(error.message);
    }
  });
  return el("div", { class: "video-wrap" }, player, start);
};

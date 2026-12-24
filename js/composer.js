import { el, toast } from "./dom.js";
import { prepareImage } from "./media.js";
import { graphemeLength } from "./richtext.js";

const MAX_LENGTH = 300;

// onSubmit receives { text, image: { blob, width, height, alt } | null }
export const createComposer = ({ label, submitLabel, onSubmit, onCancel }) => {
  let image = null;
  let preview = null;
  let busy = false;

  const textarea = el("textarea", { rows: 3, placeholder: label, "aria-label": label });
  const counter = el("span", { class: "counter" }, String(MAX_LENGTH));
  const submit = el("button", { type: "submit", class: "primary", disabled: true }, submitLabel);
  const fileInput = el("input", { type: "file", accept: "image/*", hidden: true });
  const photoButton = el("button", { type: "button", onclick: () => fileInput.click() }, "Photo");
  const photoArea = el("div", { class: "photo-area" });
  const form = el(
    "form",
    { class: "composer" },
    textarea,
    photoArea,
    el(
      "div",
      { class: "composer-actions" },
      fileInput,
      photoButton,
      el("span", { class: "spacer" }),
      counter,
      onCancel ? el("button", { type: "button", onclick: onCancel }, "Cancel") : null,
      submit,
    ),
  );

  const update = () => {
    const left = MAX_LENGTH - graphemeLength(textarea.value.trim());
    counter.textContent = left;
    counter.classList.toggle("is-over", left < 0);
    submit.disabled = busy || left < 0 || (!textarea.value.trim() && !image);
    form.dataset.dirty = String(Boolean(textarea.value.trim() || image));
  };

  const clearPhoto = () => {
    if (preview) {
      URL.revokeObjectURL(preview);
    }
    image = null;
    preview = null;
    fileInput.value = "";
    photoArea.replaceChildren();
    photoButton.textContent = "Photo";
    update();
  };

  fileInput.addEventListener("change", async () => {
    const [file] = fileInput.files;
    if (!file) {
      return;
    }
    busy = true;
    update();
    try {
      const prepared = await prepareImage(file);
      clearPhoto();
      image = { ...prepared, alt: "" };
      preview = URL.createObjectURL(prepared.blob);
      const alt = el("input", {
        type: "text",
        placeholder: "Describe this photo for people who can't see it",
        "aria-label": "Photo description",
        maxlength: 1000,
      });
      alt.addEventListener("input", () => {
        image.alt = alt.value.trim();
      });
      photoArea.replaceChildren(
        el("img", { src: preview, alt: "Photo to post" }),
        alt,
        el("button", { type: "button", onclick: clearPhoto }, "Remove"),
      );
      photoButton.textContent = "Change";
    } catch (error) {
      fileInput.value = "";
      toast(error.message);
    } finally {
      busy = false;
      update();
    }
  });

  textarea.addEventListener("input", update);
  textarea.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submit.disabled) {
      return;
    }
    busy = true;
    form.inert = true;
    submit.textContent = "Posting…";
    update();
    try {
      await onSubmit({ text: textarea.value.trim(), image });
      textarea.value = "";
      clearPhoto();
    } catch (error) {
      toast(error.message);
    } finally {
      busy = false;
      form.inert = false;
      submit.textContent = submitLabel;
      update();
    }
  });

  update();
  form.focusText = () => textarea.focus();
  return form;
};

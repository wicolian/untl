let keyAt = -1;
let pointerAt = -1;
let installed = false;

function install() {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.addEventListener(
    "keydown",
    (event) => {
      if (!event.isComposing) keyAt = performance.now();
    },
    true,
  );
  window.addEventListener(
    "pointerdown",
    () => {
      pointerAt = performance.now();
    },
    true,
  );
}

function coarsePointer() {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches
  );
}

export type FocusMode = "keyboard" | "touch" | "pointer";

export function focusMode(): FocusMode {
  install();
  if (coarsePointer()) return "touch";
  return keyAt > pointerAt ? "keyboard" : "pointer";
}

// Focus a text field only after keyboard use on a fine pointer device. Touch
// devices get the non-text fallback, including after Enter on a soft keyboard.
// Pointer input leaves focus where it is.
export function autoFocus(
  field: HTMLElement | null | undefined,
  fallback: HTMLElement | null | undefined,
) {
  const mode = focusMode();
  if (mode === "pointer") return;
  (mode === "keyboard" ? (field ?? fallback) : fallback)?.focus();
}

install();

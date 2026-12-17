export function openDialog(d: HTMLDialogElement | null | undefined) {
  if (!d) return;
  if (typeof d.showModal === "function") {
    try {
      if (!d.open) d.showModal();
      return;
    } catch {
      // Fall back below when showModal is refused.
    }
  }
  d.setAttribute("open", "");
  d.classList.add("dialog-fallback");
}

export function closeDialog(d: HTMLDialogElement | null | undefined) {
  if (!d) return;
  if (typeof d.close === "function") {
    try {
      if (d.open) d.close();
      return;
    } catch {
      // Fall back below when close is refused.
    }
  }
  d.removeAttribute("open");
  d.classList.remove("dialog-fallback");
}

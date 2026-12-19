import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { ChevronDown, MoreHorizontal, type LucideIcon } from "lucide-react";

export type MenuItem =
  | {
      label: string;
      icon?: LucideIcon;
      onSelect: () => void;
      disabled?: boolean;
      danger?: boolean;
      // Shown only at phone width, where the top bar hides the view tabs.
      phoneOnly?: boolean;
    }
  | { heading: string; phoneOnly?: boolean };

// One "More" button for everything rare. Arrow keys move, Escape closes and
// returns focus to the button.
export function MoreMenu({
  items,
  label = "More",
  disabled,
  labelled,
}: {
  items: MenuItem[];
  label?: string;
  disabled?: boolean;
  // Show the word on the button, not only an icon.
  labelled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        button.current?.focus();
      }
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key);
    window.requestAnimationFrame(() =>
      box.current
        ?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')
        ?.focus(),
    );
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  const move = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    const list = Array.from(
      e.currentTarget.querySelectorAll<HTMLButtonElement>(
        '[role="menuitem"]:not(:disabled)',
      ),
    ).filter((el) => el.getClientRects().length > 0);
    if (!list.length) return;
    e.preventDefault();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? list.length - 1
          : e.key === "ArrowDown"
            ? (at + 1) % list.length
            : (at - 1 + list.length) % list.length;
    list[next]?.focus();
  };
  return (
    <div className="ed-more" ref={box}>
      <button
        ref={button}
        type="button"
        className={labelled ? "ed-more-btn" : "ed-icon"}
        aria-label={labelled ? undefined : label}
        title={labelled ? undefined : label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
      >
        {labelled ? (
          <>
            {label}
            <ChevronDown size={15} aria-hidden="true" />
          </>
        ) : (
          <MoreHorizontal size={18} />
        )}
      </button>
      {open && (
        <div
          className="ed-menu"
          role="menu"
          id={id}
          aria-label={label}
          onKeyDown={move}
        >
          {items.map((item, i) =>
            "heading" in item ? (
              <div
                key={"h" + i}
                className={"ed-menu-head" + (item.phoneOnly ? " ed-phone-only" : "")}
                role="presentation"
              >
                {item.heading}
              </div>
            ) : (
              <button
                key={item.label}
                type="button"
                role="menuitem"
                disabled={item.disabled}
                className={
                  (item.danger ? "is-danger" : "") +
                  (item.phoneOnly ? " ed-phone-only" : "")
                }
                onClick={() => {
                  setOpen(false);
                  item.onSelect();
                }}
              >
                {item.icon ? <item.icon size={15} aria-hidden="true" /> : null}
                {item.label}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}

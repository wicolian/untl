import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronDown, KeyRound, Settings2, Sparkles } from "lucide-react";
import type { ProviderConfig } from "../v2types";
import "./modelMenu.css";

type Provider = ProviderConfig["provider"];

type Row = {
  id: string;
  group: "included" | "keys" | "footer";
  name: string;
  detail: string;
  config?: ProviderConfig;
  disabled?: boolean;
  side?: string;
};

// The model choice in place: a combobox trigger and a small grouped list.
// Only "Manage keys" leaves the page.
export function ModelMenu({
  config,
  names,
  enabled,
  keyed,
  disabled,
  onPick,
  onManage,
}: {
  config: ProviderConfig;
  names: Record<Provider, string>;
  // Nexus Auto runs on this workspace.
  enabled: boolean;
  // The provider with a saved key and model, if any.
  keyed: ProviderConfig | null;
  disabled?: boolean;
  onPick: (config: ProviderConfig) => void;
  onManage: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [up, setUp] = useState(false);
  const [room, setRoom] = useState<number | undefined>();
  const wrap = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();

  const ready = (c: ProviderConfig) =>
    c.provider === "nexus" ? enabled : !!c.key.trim() && !!c.model.trim();
  const current = ready(config) ? config.provider : null;
  const label =
    current === "nexus"
      ? names.nexus
      : current
        ? config.model.split("/").pop() || names[current]
        : "Add API key";

  const rows: Row[] = [
    {
      id: "nexus",
      group: "included",
      name: names.nexus,
      detail: enabled ? "No key needed" : "Not on this workspace",
      config: { provider: "nexus", model: "", key: "" },
      disabled: !enabled,
    },
    ...(Object.keys(names) as Provider[])
      .filter((p) => p !== "nexus")
      .map((p): Row => {
        const saved = keyed?.provider === p && ready(keyed) ? keyed : null;
        return {
          id: p,
          group: "keys",
          name: names[p],
          detail: saved ? saved.model : "",
          config: saved ?? undefined,
          disabled: !saved,
          side: saved ? undefined : "Add key",
        };
      }),
    {
      id: "manage",
      group: "footer",
      name: "Manage keys",
      detail: "",
    },
  ];
  const usable = rows.map((r, i) => (r.disabled ? -1 : i)).filter((i) => i >= 0);

  function show() {
    const at = rows.findIndex((r) => r.id === current);
    setActive(at >= 0 && !rows[at].disabled ? at : usable[0]);
    setUp(false);
    setRoom(undefined);
    setOpen(true);
  }
  function close(refocus = true) {
    setOpen(false);
    if (refocus) trigger.current?.focus();
  }
  function choose(index: number) {
    const row = rows[index];
    if (!row || row.disabled) return;
    close();
    if (row.id === "manage") onManage();
    else if (row.config) onPick(row.config);
  }
  function move(step: number) {
    const at = usable.indexOf(active);
    const next = usable[(at + step + usable.length) % usable.length];
    setActive(next);
  }

  useLayoutEffect(() => {
    if (!open || !list.current) return;
    // Open upward when the list does not fit below and there is more room
    // above; either way it never runs past the window.
    const box = list.current.getBoundingClientRect();
    const at = trigger.current?.getBoundingClientRect();
    if (at && window.innerWidth > 480) {
      const below = window.innerHeight - at.bottom - 14;
      const above = at.top - 14;
      const flip = box.height > below && above > below;
      setUp(flip);
      setRoom(Math.max(160, flip ? above : below));
    }
    list.current.focus({ preventScroll: true });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    list.current
      ?.querySelector<HTMLElement>(`[data-index="${active}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [open, active]);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) close(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  const optionId = (i: number) => `${listId}-o${i}`;
  const group = (g: Row["group"], heading?: string) => {
    const items = rows.map((r, i) => [r, i] as const).filter(([r]) => r.group === g);
    return (
      <div role="group" aria-label={heading} className={"ed-models-group is-" + g}>
        {heading && (
          <div className="ed-models-heading" aria-hidden="true">
            {heading}
          </div>
        )}
        {items.map(([row, i]) => {
          const selected = row.id === current;
          const Icon = row.id === "nexus" ? Sparkles : row.id === "manage" ? Settings2 : KeyRound;
          return (
            <div
              key={row.id}
              id={optionId(i)}
              data-index={i}
              role="option"
              aria-selected={selected}
              aria-disabled={row.disabled || undefined}
              className={"ed-models-row" + (i === active ? " is-active" : "")}
              onPointerMove={() => !row.disabled && setActive(i)}
              onClick={() => choose(i)}
            >
              <Icon size={15} aria-hidden="true" />
              <span className="ed-models-text">
                <span className="ed-models-name">{row.name}</span>
                {row.detail && <span className="ed-models-detail">{row.detail}</span>}
              </span>
              {selected ? (
                <Check size={15} className="ed-models-check" aria-hidden="true" />
              ) : row.side ? (
                <span className="ed-models-side">{row.side}</span>
              ) : null}
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <span className="ed-models" ref={wrap}>
      <button
        ref={trigger}
        type="button"
        className="studio-provider"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={"Model: " + label}
        title={current && current !== "nexus" ? names[current] + " · " + config.model : label}
        disabled={disabled}
        onClick={() => (open ? close() : show())}
        onKeyDown={(e) => {
          if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            show();
          }
        }}
      >
        <Sparkles size={15} aria-hidden="true" />
        <span className="ed-models-label">{label}</span>
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      {open && (
        <div
          ref={list}
          id={listId}
          role="listbox"
          aria-label="Model"
          tabIndex={-1}
          aria-activedescendant={optionId(active)}
          className={"ed-models-pop" + (up ? " is-up" : "")}
          style={room ? { maxHeight: room } : undefined}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              move(1);
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              move(-1);
            } else if (e.key === "Home") {
              e.preventDefault();
              setActive(usable[0]);
            } else if (e.key === "End") {
              e.preventDefault();
              setActive(usable[usable.length - 1]);
            } else if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              choose(active);
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              close();
            } else if (e.key === "Tab") {
              close(false);
            }
          }}
        >
          {group("included", "Included")}
          {group("keys", "Your keys")}
          {group("footer")}
        </div>
      )}
    </span>
  );
}

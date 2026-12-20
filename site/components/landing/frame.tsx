import { cn } from "@/lib/utils";

/** A plain product window: a thin top bar with a label, then the content. No fake traffic lights. */
export function Frame({
  label,
  right,
  children,
  className,
  bodyClassName,
}: {
  label?: React.ReactNode;
  right?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <div className={cn("overflow-hidden rounded-[14px] border border-line-strong bg-paper shadow-lift", className)}>
      {label || right ? (
        <div className="flex h-9 items-center gap-3 border-b border-line bg-panel px-3.5">
          <span className="min-w-0 truncate font-mono text-[11px] text-quiet">{label}</span>
          <span className="ml-auto flex items-center gap-2">{right}</span>
        </div>
      ) : null}
      <div className={bodyClassName}>{children}</div>
    </div>
  );
}

/** The Studio status dot with its word, as in the app ledger. */
export function Status({ state }: { state: "live" | "ended" }) {
  return state === "live" ? (
    <span className="inline-flex items-center gap-1.5 text-[12px] text-verified">
      <span className="size-1.5 rounded-full bg-verified" />
      Live
    </span>
  ) : (
    <span className="inline-flex items-center gap-1.5 text-[12px] text-quiet">
      <span className="size-1.5 rounded-full bg-graphite" />
      Ended
    </span>
  );
}

/** A section heading block: one short line and at most one sentence under it. */
export function Heading({ title, line, className }: { title: React.ReactNode; line?: React.ReactNode; className?: string }) {
  return (
    <div className={cn("max-w-[640px]", className)}>
      <h2 className="text-[32px] leading-[1.08] font-semibold tracking-[-0.035em] text-balance text-ink sm:text-[44px]">{title}</h2>
      {line ? <p className="mt-4 text-[17px] leading-7 text-pretty text-body">{line}</p> : null}
    </div>
  );
}

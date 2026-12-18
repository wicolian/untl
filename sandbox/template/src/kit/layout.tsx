// Untl kit: page structure. AppHeader on every app, Section for grouped lists (needs you,
// waiting, done), ListDetail for review screens, StatusDot for a state in one word.
import * as React from "react";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** The top bar: app name, one line of context, and the main action on the right. */
export function AppHeader({ title, description, icon, actions, className }: { title: string; description?: string; icon?: React.ReactNode; actions?: React.ReactNode; className?: string }) {
  return (
    <header className={cn("sticky top-0 z-20 border-b bg-background/85 backdrop-blur", className)}>
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 sm:px-6">
        {icon && <div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground [&_svg]:size-4">{icon}</div>}
        <div className="min-w-40 flex-1">
          <h1 className="truncate text-base font-semibold leading-tight">{title}</h1>
          {description && <p className="truncate text-xs text-muted-foreground">{description}</p>}
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </header>
  );
}

/** The page body under AppHeader: centred, padded, with room between sections. */
export function PageBody({ children, className }: { children: React.ReactNode; className?: string }) {
  return <main className={cn("mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-6 sm:px-6 sm:py-8", className)}>{children}</main>;
}

/** A titled group with a count, e.g. "Needs your review 3", and optional actions. */
export function Section({ title, count, description, actions, children, className }: { title: string; count?: number; description?: string; actions?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("flex flex-col gap-3", className)}>
      <div className="flex items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            {title}
            {count !== undefined && <span className="rounded-full bg-muted px-1.5 text-xs font-medium tabular-nums text-muted-foreground">{count}</span>}
          </h2>
          {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

const TONES = {
  success: "bg-[var(--success)]",
  warning: "bg-[var(--warning)]",
  danger: "bg-destructive",
  primary: "bg-primary",
  neutral: "bg-muted-foreground/50",
} as const;

/** A coloured dot and a word: "Open", "Low stock", "P0". Colour is never the only signal. */
export function StatusDot({ tone = "neutral", children, className }: { tone?: keyof typeof TONES; children: React.ReactNode; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-xs font-medium", className)}>
      <span className={cn("size-1.5 shrink-0 rounded-full", TONES[tone])} />
      {children}
    </span>
  );
}

/**
 * A list on the left and the selected item on the right. On a phone it shows one at a time:
 * the list, then the detail with a Back button. Pass selected=false when nothing is chosen.
 */
export function ListDetail({ list, detail, selected, onBack, empty, className }: { list: React.ReactNode; detail: React.ReactNode; selected: boolean; onBack: () => void; empty?: React.ReactNode; className?: string }) {
  return (
    <div className={cn("grid min-h-[60vh] gap-4 md:grid-cols-[minmax(260px,360px)_1fr] md:gap-0 md:overflow-hidden md:rounded-xl md:border", className)}>
      <div className={cn("min-w-0 md:overflow-y-auto md:border-r", selected && "hidden md:block")}>{list}</div>
      <div className={cn("min-w-0 md:overflow-y-auto", !selected && "hidden md:block")}>
        {selected ? (
          <div className="flex flex-col gap-4 md:p-6">
            <Button variant="ghost" size="sm" className="self-start md:hidden" onClick={onBack}>
              <ArrowLeft />
              Back
            </Button>
            {detail}
          </div>
        ) : (
          <div className="flex h-full items-center justify-center p-8 text-sm text-muted-foreground">{empty ?? "Choose an item to see it here."}</div>
        )}
      </div>
    </div>
  );
}

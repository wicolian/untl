// Untl kit: page structure. AppHeader on every app, Section for grouped lists (needs you,
// waiting, done), ListDetail for review screens, StatusDot for a state in one word.
import * as React from "react";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import "./fonts.css";

/** The top bar: app name, one line of context, and the main action on the right. */
export function AppHeader({ title, description, icon, actions, className }: { title: string; description?: string; icon?: React.ReactNode; actions?: React.ReactNode; className?: string }) {
  return (
    <header className={cn("kit-header mx-auto w-full max-w-6xl px-4 pt-8 sm:px-8 sm:pt-14", className)}>
      <div className="flex flex-wrap items-end justify-between gap-4 border-b pb-6 sm:pb-8">
        <div className="min-w-0 flex-auto basis-64 wrap-anywhere">
          <div className="flex items-center gap-3">
            {icon && <span className="shrink-0 text-primary [&_svg]:size-6 sm:[&_svg]:size-8">{icon}</span>}
            <h1 className="kit-title min-w-0 font-semibold">{title}</h1>
          </div>
          {description && <p className="mt-2 max-w-prose text-base text-muted-foreground">{description}</p>}
        </div>
        {actions && <div className="flex max-w-full flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </header>
  );
}

/** The page body under AppHeader: centred, padded, with room between sections. */
export function PageBody({ children, className }: { children: React.ReactNode; className?: string }) {
  return <main className={cn("kit-page mx-auto flex w-full min-w-0 max-w-6xl flex-col gap-8 px-4 py-6 sm:gap-10 sm:p-8 [&>*]:min-w-0", className)}>{children}</main>;
}

/** A titled group with a count, e.g. "Needs your review 3", and optional actions. */
export function Section({ title, count, description, actions, children, className }: { title: string; count?: number; description?: string; actions?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("kit-section flex min-w-0 flex-col gap-4", className)}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex flex-wrap items-center gap-2 text-xl font-semibold tracking-tight wrap-anywhere">
            {title}
            {count !== undefined && <span className="rounded-full bg-muted px-1.5 text-xs font-medium tabular-nums text-muted-foreground">{count}</span>}
          </h2>
          {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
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
 * the list, then the detail with a Back button. Open the first relevant row on load (for
 * example the first at-risk or oldest item) instead of an empty panel. Pass selected=false
 * only when the user clears the choice.
 */
export function ListDetail({ list, detail, selected = true, onBack, empty, className }: { list: React.ReactNode; detail: React.ReactNode; selected?: boolean; onBack: () => void; empty?: React.ReactNode; className?: string }) {
  return (
    <div className={cn("kit-listdetail grid min-h-[60vh] gap-4 md:grid-cols-[minmax(260px,360px)_1fr] md:gap-0 md:overflow-hidden md:rounded-xl md:bg-card md:border", className)}>
      <div className={cn("min-w-0 md:overflow-y-auto md:border-r", selected && "hidden md:block")}>{list}</div>
      <div className={cn("min-w-0 md:overflow-y-auto", !selected && "hidden md:block")}>
        {selected ? (
          <div className="kit-detail flex flex-col gap-4 md:p-6">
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

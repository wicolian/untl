import { cn } from "@/lib/utils";

/** shadcn new-york button classes, on Untl tokens. Apply to <a> or <button>. */
const variants = {
  default: "bg-btn text-on shadow-soft hover:opacity-90",
  outline: "border border-line-strong bg-panel text-ink hover:bg-hover",
  ghost: "text-ink hover:bg-hover",
  link: "text-accent underline-offset-4 hover:underline px-0",
} as const;

const sizes = {
  default: "h-9 px-4 text-sm",
  sm: "h-8 px-3 text-[13px]",
  lg: "h-11 px-5 text-[15px]",
  icon: "size-9",
} as const;

export type ButtonVariant = keyof typeof variants;
export type ButtonSize = keyof typeof sizes;

export function buttonVariants({
  variant = "default",
  size = "default",
  className,
}: { variant?: ButtonVariant; size?: ButtonSize; className?: string } = {}) {
  return cn(
    "inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-[9px] font-medium transition-[color,background-color,opacity] outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-paper [&_svg]:size-4 [&_svg]:shrink-0",
    variants[variant],
    sizes[size],
    className,
  );
}

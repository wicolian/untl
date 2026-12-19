import { cn } from "@/lib/utils";

export function Badge({ className, tone = "default", ...props }: React.ComponentProps<"span"> & { tone?: "default" | "positive" | "quiet" }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap",
        tone === "default" && "border-line bg-tint text-accent",
        tone === "positive" && "border-transparent bg-positive text-green",
        tone === "quiet" && "border-line bg-well text-quiet",
        className,
      )}
      {...props}
    />
  );
}

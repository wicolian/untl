import { cn } from "@/lib/utils";

export function Card({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("rounded-ui border border-line bg-panel shadow-soft", className)} {...props} />;
}

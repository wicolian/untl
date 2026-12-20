import { useSyncExternalStore, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { datasetNames } from "@/lib/untl";

// One page, one dismissal. Going back to a tab cannot resurrect examples.
// Never write to a workspace, a visitor's records or browser storage.
let dismissed = false;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function clear() {
  dismissed = true;
  for (const listener of listeners) listener();
}

export function SampleData({ empty, children, fallback = null }: {
  /** True only after a successful read of an empty, unfiltered collection. */
  empty: boolean;
  children: ReactNode;
  fallback?: ReactNode;
}) {
  const cleared = useSyncExternalStore(subscribe, () => dismissed);
  if (!empty || cleared || datasetNames().length) return fallback;
  return (
    <section aria-label="Sample data" className="kit-feature space-y-4 p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3">
        <div>
          <h2 className="font-semibold">Sample data</h2>
          <p className="text-sm text-muted-foreground">Preview only. Clear for this visit.</p>
        </div>
        <Button type="button" variant="outline" onClick={clear}>Clear sample</Button>
      </div>
      {children}
    </section>
  );
}

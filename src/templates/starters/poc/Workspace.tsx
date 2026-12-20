import { useEffect, useState, type ReactNode } from "react";
import { AppHeader, PageBody } from "@/kit/layout";
import { ErrorState, ListSkeleton } from "@/kit/states";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  bridge,
  call,
  tablesAvailable,
  type TableRow as Row,
} from "@/lib/untl";
import settings from "./untl-poc.json";

type Column = { name: string; type: string };
type Config = {
  intro: string;
  prospect: string;
  cols: Column[];
  label: string;
  key: string;
  sample: boolean;
  bound: boolean;
};

// The prebuilt page receives its public settings on creation. A standalone
// Vite build gets the same settings directly from the project.
const inline = document.getElementById("untl-poc")?.textContent;
const defaults: Config = {
  intro: "",
  prospect: "",
  cols: [],
  label: "",
  key: "",
  sample: false,
  bound: false,
};
export const config: Config = {
  ...defaults,
  ...settings,
  ...(inline ? JSON.parse(inline) : {}),
};
export const words = (key: string) =>
  key[0].toUpperCase() + key.slice(1).replaceAll("_", " ");

type Controls = {
  manager: boolean;
  run: (
    action: string,
    input: Record<string, unknown>,
    message: string | ((result: Record<string, number>) => string),
  ) => Promise<boolean>;
};

export function Workspace<T>({
  load,
  children,
}: {
  load: () => Promise<T>;
  children: (data: T, controls: Controls) => ReactNode;
}) {
  const [data, setData] = useState<T>();
  const [manager, setManager] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");

  async function refresh() {
    setError("");
    try {
      setData(await load());
    } catch (e) {
      setData(undefined);
      setError((e as Error).message);
    }
  }

  useEffect(() => {
    if (!tablesAvailable()) return;
    void call("can_manage").then(
      () => setManager(true),
      () => setManager(false),
    );
    void refresh();
  }, []);

  const run: Controls["run"] = async (action, input, message) => {
    if (busy) return false;
    setBusy(true);
    setNote("");
    setError("");
    try {
      const result = await call<Record<string, number>>(action, {
        ...input,
        at: new Date().toISOString().slice(0, 16),
      });
      setNote(typeof message === "string" ? message : message(result));
      await refresh();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-dvh bg-muted/40 text-sm wrap-anywhere max-sm:[&_button]:min-h-12 max-sm:[&_input]:min-h-12">
      <AppHeader
        className="max-w-5xl sm:pt-10"
        title={document.title}
        description={config.intro}
      />
      <PageBody className="max-w-5xl sm:gap-6">
        {error && (
          <ErrorState message={error} onRetry={data ? undefined : refresh} />
        )}
        {(busy || note) && (
          <p role="status">{busy ? "Saving changes..." : note}</p>
        )}
        {!tablesAvailable() ? (
          <p>Publish this app from Studio to open its tables.</p>
        ) : data ? (
          <fieldset
            disabled={busy}
            className="grid min-w-0 gap-6 [&>*]:min-w-0"
          >
            {children(data, { manager, run })}
          </fieldset>
        ) : (
          !error && <ListSkeleton />
        )}
      </PageBody>
    </div>
  );
}

export function Empty({
  title,
  manager,
  action,
  onLoad,
  hint,
}: {
  title: string;
  manager: boolean;
  action: string;
  onLoad?: () => void;
  hint: string;
}) {
  const viewer = bridge() as
    { rowsScoped?: boolean; signInAt?: string } | undefined;
  const scoped = !manager && viewer?.rowsScoped;
  return (
    <div className="space-y-3 rounded-xl border bg-card p-8 text-center">
      <h2 className="text-lg font-semibold">{title}</h2>
      {scoped ? (
        viewer.signInAt ? (
          <p>
            <a className="underline" href={viewer.signInAt}>
              Sign in
            </a>{" "}
            to see your rows.
          </p>
        ) : (
          <p>
            You are not signed in, so you see no rows. Each person sees only
            their own rows after they sign in.
          </p>
        )
      ) : manager && onLoad ? (
        <Button onClick={onLoad}>{action}</Button>
      ) : (
        <p className="text-muted-foreground">{hint}</p>
      )}
    </div>
  );
}

export function Records({ rows }: { rows: readonly Row[] }) {
  return (
    <div className="overflow-hidden rounded-xl border bg-card">
      <Table>
        <TableHeader className="bg-muted/60">
          <TableRow>
            {config.cols.map((c) => (
              <TableHead
                className={c.type === "number" ? "text-right" : ""}
                key={c.name}
              >
                {words(c.name)}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.id}>
              {config.cols.map((c) => (
                <TableCell
                  className={
                    c.type === "number" ? "text-right tabular-nums" : ""
                  }
                  key={c.name}
                >
                  {row[c.name]?.toLocaleString()}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

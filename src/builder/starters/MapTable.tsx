import { useState } from "react";
import { Database } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { ErrorState, ListSkeleton } from "@/kit/states";
import type { Row } from "@/lib/untl";
import { matches, text } from "@/lib/map";

export type Column = { key: string; label: string; align?: "right" };

export function MapTable({
  rows,
  columns,
  emptyTitle,
  emptyHint,
  loading = false,
  error = "",
  onRetry,
}: {
  rows: readonly Row[];
  columns: Column[];
  emptyTitle: string;
  emptyHint: string;
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
}) {
  const [query, setQuery] = useState("");
  if (loading) return <ListSkeleton rows={5} />;
  if (error) return <ErrorState message={error} onRetry={onRetry} />;
  if (!rows.length) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Database />
          </EmptyMedia>
          <EmptyTitle>{emptyTitle}</EmptyTitle>
          <EmptyDescription>{emptyHint}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  const shown = rows.filter((row) => matches(row, columns.map((column) => column.key), query));
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <Input
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Search rows"
        aria-label="Search rows"
        className="max-w-xs"
      />
      {shown.length ? (
        <div className="min-w-0 overflow-x-auto rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                {columns.map((column) => (
                  <TableHead key={column.key} className={column.align === "right" ? "text-right" : ""}>
                    {column.label}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((row, index) => (
                <TableRow key={index}>
                  {columns.map((column) => (
                    <TableCell
                      key={column.key}
                      className={column.align === "right" ? "text-right tabular-nums" : "max-w-64 truncate"}
                    >
                      {text(row, column.key)}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">No rows match "{query}". Clear the search to see all rows.</p>
      )}
    </div>
  );
}
